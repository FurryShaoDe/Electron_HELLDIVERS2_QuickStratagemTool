'use strict';
/**
 * 全局钩子（uiohook-napi）：监听键盘/鼠标/滚轮事件。
 *
 * 职责：
 *  - 命中 loadout 绑定键 -> 触发宏（宏运行中再次触发 -> 取消，对齐原版交互）；
 *  - 悬浮窗可见时：鼠标中键执行选中项（滚轮选择已移除：游戏内滚轮切枪会误触）；
 *  - 绑定录制：captureNextKey 捕获下一个按下的键。
 *
 * 自触发抑制：宏运行期间只忽略宏自身注入且仍按住的键（input.pressedKeys），
 * 真实按键（含再次触发绑定键）正常放行——再次触发时取消当前宏（对齐原版交互），
 * 避免“宏运行窗口内按键被静默吞掉、按了没反应”的问题。
 */

const { uIOhook } = require('uiohook-napi');
const keymap = require('./keymap');
const input = require('./input');

// 诊断日志：默认关闭，设置环境变量 HD2_DEBUG=1 开启（避免 app.log 噪声）
const DEBUG = !!process.env.HD2_DEBUG;

// scancode -> 键名 反向表
const SCANCODE_TO_KEY_NAME = (() => {
  const map = {};
  for (const [name, sc] of Object.entries(keymap.KEY_NAME_TO_SCANCODE)) {
    if (!(sc in map)) map[sc] = name;
  }
  return map;
})();

// 鼠标按钮位标志 -> 键名
const MOUSE_BUTTON_TO_KEY_NAME = {
  [keymap.UIOHOOK_MOUSE_BUTTON.Left]: 'MouseLeft',
  [keymap.UIOHOOK_MOUSE_BUTTON.Right]: 'MouseRight',
  [keymap.UIOHOOK_MOUSE_BUTTON.Middle]: 'MouseMiddle',
  [keymap.UIOHOOK_MOUSE_BUTTON.Side1]: 'MouseSide1',
  [keymap.UIOHOOK_MOUSE_BUTTON.Side2]: 'MouseSide2',
};

let state = {
  getBindings: () => [],
  getHotkeys: () => [],
  getGameSettings: () => ({}),
  getOverlay: () => ({ visible: false, selected: 0 }),
  onTrigger: () => {},
  onOverlayExec: () => {},
  onOverlayNavigate: () => {}, // 悬浮窗滚轮选择切换（可在设置中关闭）
  onKeyChange: () => {}, // 所有键按下/松开状态变化（悬浮窗接触键检测等）
  isTriggerAllowed: () => true, // 触发门控（如"仅游戏运行时触发"防误触）；录制/状态维护不受影响
};

let captureCallback = null;
let started = false;

// 当前物理按住的键（组合键匹配用：hotkey 支持 'ControlLeft+KeyA' 格式）
const pressed = new Set();

// 修饰键（可作组合前缀）：Ctrl/Shift/Alt/Win
function isModifierKey(name) {
  return ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(name);
}

// 组合键匹配：hotkey 最后一段为触发键，前面为需按住的修饰键
function matchBinding(hotkey, triggerName) {
  const parts = hotkey.split('+');
  if (parts[parts.length - 1] !== triggerName) return false;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!pressed.has(parts[i])) return false;
  }
  return true;
}

// 查找命中的槽位：组合绑定优先于单键绑定（按 Ctrl+1 时不触发单键 1）
function findBinding(name) {
  const hotkeys = state.getHotkeys();
  for (let i = 0; i < hotkeys.length; i++) {
    const hk = hotkeys[i];
    if (hk && hk.includes('+') && matchBinding(hk, name)) return i;
  }
  for (let i = 0; i < hotkeys.length; i++) {
    if (hotkeys[i] === name) return i;
  }
  return -1;
}

function suppressInjected(name) {
  // 仅忽略宏注入且仍按住的键；真实按键（含宏运行中再次触发）一律放行
  return input.isRunning() && input.pressedKeys.has(name);
}

function keyNameFromEvent(e) {
  return SCANCODE_TO_KEY_NAME[e.keycode] ?? null;
}

// ---------- 键盘 ----------
function onKeyDown(e) {
  const name = keyNameFromEvent(e);
  if (!name) return;
  if (suppressInjected(name)) return;

  pressed.add(name); // 组合键匹配/录制需要（宏注入键已被上方抑制，不会污染）
  state.onKeyChange(name, true);

  // 绑定录制：Esc = 取消录制（不绑定 Esc 本身）
  if (captureCallback && name === 'Escape') {
    const cb = captureCallback;
    captureCallback = null;
    cb(null);
    return;
  }
  if (handleCapture(name)) return;

  // 悬浮窗执行键（键盘键/组合键，matchBinding 支持；触发门控同触发键）
  if (overlayExecMatch(name)) return;

  const slot = findBinding(name);
  if (slot >= 0 && state.isTriggerAllowed()) {
    if (DEBUG) console.log(`[hooks] 触发槽位 ${slot}（${name}）`);
    state.onTrigger(slot);
  }
}

function onKeyUp(e) {
  // 触发键执行采用"按下即触发"（原版行为）；此处仅维护组合键按住状态
  const name = keyNameFromEvent(e);
  if (name) {
    pressed.delete(name);
    state.onKeyChange(name, false);
  }
}

// 悬浮窗执行键匹配：可见且门控放行时按下执行键触发执行选中战备（支持组合键如 'ControlLeft+KeyH'）
function overlayExecMatch(name) {
  const overlay = state.getOverlay();
  const execKey = state.getGameSettings().execKey;
  if (!overlay.visible || !execKey || !state.isTriggerAllowed()) return false;
  if (matchBinding(execKey, name)) {
    state.onOverlayExec();
    return true;
  }
  return false;
}

// ---------- 鼠标 ----------
function onMouseDown(e) {
  const name = MOUSE_BUTTON_TO_KEY_NAME[e.button];
  if (!name) return;
  if (suppressInjected(name)) return;

  pressed.add(name);
  state.onKeyChange(name, true);

  if (handleCapture(name)) return;

  // 悬浮窗执行键（鼠标键/组合键）
  if (overlayExecMatch(name)) return;

  const slot = findBinding(name);
  if (slot >= 0 && state.isTriggerAllowed()) {
    if (DEBUG) console.log(`[hooks] 触发槽位 ${slot}（${name}）`);
    state.onTrigger(slot);
  }
}

// 绑定录制（键盘/鼠标共用）：捕获当前键，
// 组合键 = 当前按住的修饰键（Ctrl/Alt/Shift/Win）+ 新按键，如 'ControlLeft+KeyA'。
// 返回 true 表示该键已被录制消费（不再走触发匹配）。
function handleCapture(name) {
  if (!captureCallback) return false;
  const cb = captureCallback;
  captureCallback = null;
  const mods = [...pressed].filter((k) => k !== name && isModifierKey(k)).sort();
  cb(mods.length ? [...mods, name].join('+') : name);
  return true;
}

function onMouseUp(e) {
  const name = MOUSE_BUTTON_TO_KEY_NAME[e.button];
  if (name) {
    pressed.delete(name);
    state.onKeyChange(name, false);
  }
}

// ---------- 滚轮（悬浮窗选择切换） ----------
function onWheel(e) {
  const overlay = state.getOverlay();
  // 悬浮窗可见且设置开启时响应；锁定穿透不影响——钩子是全局的，不依赖窗口焦点，
  // 锁定状态下滚轮切换选择与执行键（中键）照常工作（鼠标点击才穿透给游戏）
  if (!overlay.visible) return;
  if (!state.getGameSettings().wheelSelect) return;
  // Windows 实测：uiohook rotation 符号与 SendInput delta 相反（delta=-120 下滚 -> rotation>0），
  // 因此 rotation>0 = 下滚 = 下一个（dir=1），rotation<0 = 上滚 = 上一个（dir=-1）
  state.onOverlayNavigate(e.rotation > 0 ? 1 : -1);
}

// ---------- 对外 API ----------
function init(opts) {
  state = { ...state, ...opts };
}

function start() {
  if (started) return;
  // 注册事件监听（幂等：start 前调用；重复 start 不重复注册）
  uIOhook.on('keydown', onKeyDown);
  uIOhook.on('keyup', onKeyUp);
  uIOhook.on('mousedown', onMouseDown);
  uIOhook.on('mouseup', onMouseUp);
  uIOhook.on('wheel', onWheel);
  uIOhook.start();
  started = true;
}

function stop() {
  if (!started) return;
  uIOhook.stop();
  started = false;
}

/**
 * 捕获下一个按键（键盘/鼠标/滚轮），返回键名。
 * 返回 true 表示已进入录制态；已处于录制态时再次调用会取消上一次。
 */
function captureNextKey(cb) {
  captureCallback = cb;
  return true;
}

module.exports = {
  init,
  start,
  stop,
  captureNextKey,
};

'use strict';
/**
 * 全局钩子（uiohook-napi）：监听键盘/鼠标/滚轮事件。
 *
 * 职责：
 *  - 命中 loadout 绑定键 -> 触发宏（宏运行中再次触发 -> 取消，对齐原版交互）；
 *  - 悬浮窗可见时：滚轮上/下切换选择、鼠标中键执行选中项；
 *  - 绑定录制：captureNextKey 捕获下一个按下的键。
 *
 * 自触发抑制：宏运行期间（input.isRunning()）忽略全部钩子事件，
 * 避免 SendInput 注入的按键被当作再次触发（对应原版 SYNTHETIC_INPUT_MARKER 的作用）。
 */

const { uIOhook } = require('uiohook-napi');
const keymap = require('./keymap');
const input = require('./input');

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
  [keymap.UIOHOOK_MOUSE_BUTTON.Middle]: 'MouseMiddle',
  [keymap.UIOHOOK_MOUSE_BUTTON.Side1]: 'MouseSide1',
  [keymap.UIOHOOK_MOUSE_BUTTON.Side2]: 'MouseSide2',
};

let state = {
  getBindings: () => [],
  getGameSettings: () => ({}),
  getOverlay: () => ({ visible: false, selected: 0 }),
  onTrigger: () => {},
  onOverlayNavigate: () => {},
  onOverlayExec: () => {},
  onInput: () => {}, // 所有键按下（主界面绑定录制等通用用途）
};

let captureCallback = null;
let started = false;

function suppressInjected() {
  return input.isRunning();
}

function keyNameFromEvent(e) {
  return SCANCODE_TO_KEY_NAME[e.keycode] ?? null;
}

// ---------- 键盘 ----------
function onKeyDown(e) {
  if (suppressInjected()) return;
  const name = keyNameFromEvent(e);
  if (!name) return;

  state.onInput(name);

  // 绑定录制
  if (captureCallback) {
    const cb = captureCallback;
    if (name === 'Escape') {
      // Esc = 取消录制（不绑定 Esc 本身）
      captureCallback = null;
      cb(null);
      return;
    }
    captureCallback = null;
    cb(name);
    return;
  }

  const slot = state.getBindings().findIndex((b) => b && b.hotkey === name);
  if (slot >= 0) state.onTrigger(slot);
}

function onKeyUp() {
  // 触发键执行采用"按下即触发"（原版行为），keyup 无需处理
}

// ---------- 鼠标 ----------
function onMouseDown(e) {
  if (suppressInjected()) return;
  const name = MOUSE_BUTTON_TO_KEY_NAME[e.button];
  if (!name) return;

  state.onInput(name);

  if (captureCallback) {
    const cb = captureCallback;
    if (name === 'Escape') {
      captureCallback = null;
      cb(null);
      return;
    }
    captureCallback = null;
    cb(name);
    return;
  }

  // 悬浮窗执行键
  const overlay = state.getOverlay();
  const execKey = state.getGameSettings().overlayExecKey;
  if (overlay.visible && name === execKey) {
    state.onOverlayExec();
    return;
  }

  const slot = state.getBindings().findIndex((b) => b && b.hotkey === name);
  if (slot >= 0) state.onTrigger(slot);
}

function onMouseUp() { /* 按下即触发，无需处理 */ }

function onWheel(e) {
  if (suppressInjected()) return;
  const overlay = state.getOverlay();
  if (!overlay.visible) return;

  if (e.direction === 4 /* HORIZONTAL */) return;
  const rotation = e.rotation ?? (e.amount ?? 0);
  if (rotation === 0) return;

  const { upKey = 'WheelUp', downKey = 'WheelDown' } = state.getGameSettings();
  if (rotation > 0 && upKey === 'WheelUp') state.onOverlayNavigate(1);
  else if (rotation < 0 && downKey === 'WheelDown') state.onOverlayNavigate(-1);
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

function isStarted() {
  return started;
}

/**
 * 捕获下一个按键（键盘/鼠标/滚轮），返回键名。
 * 返回 true 表示已进入录制态；已处于录制态时再次调用会取消上一次。
 */
function captureNextKey(cb) {
  captureCallback = cb;
  return true;
}

function cancelCapture() {
  captureCallback = null;
}

module.exports = {
  init,
  start,
  stop,
  isStarted,
  captureNextKey,
  cancelCapture,
  SCANCODE_TO_KEY_NAME,
};

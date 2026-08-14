'use strict';
/**
 * 按键模拟（koffi + user32.SendInput）与宏执行器。
 *
 * 关键点（对齐原版 input.rs）：
 * - 键盘事件一律走 KEYEVENTF_SCANCODE（按物理 scancode 发送，HD2 才能识别）；
 *   扩展键（方向键/右Ctrl/Home 等）scancode 带 0xE000 前缀，
 *   拆为低 8 位 wScan + KEYEVENTF_EXTENDEDKEY 标志，与数字小键盘区分。
 * - 宏互斥：运行中再次触发 -> 取消当前宏；取消时恢复所有按住的键。
 * - 总时长上限 300s，序列为空直接拒绝。
 */

const koffi = require('koffi');
const { isKeyboardKey, isMouseKey, keyNameToScanCode, MOUSE_KEYS, EXTENDED_PREFIX } = require('./keymap');

// ---------- Win32 常量 ----------
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_SCANCODE = 0x0008;

const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_XDOWN = 0x0080;
const MOUSEEVENTF_XUP = 0x0100;
const MOUSEEVENTF_WHEEL = 0x0800;

const MAX_MACRO_DURATION_MS = 300_000;
const MAX_DELAY_MS = 60_000;
// 投掷键（如鼠标左键）按下保持的最短时长：过短的点击（<100ms）游戏可能不识别为投掷，
// 用 max(pressDelay, 该值) 保证战备球一定出手
const THROW_MIN_HOLD_MS = 100;

// ---------- koffi 绑定 ----------
const user32 = koffi.load('user32.dll');

koffi.struct('KEYBDINPUT', {
  wVk: 'ushort',
  wScan: 'ushort',
  dwFlags: 'uint',
  time: 'uint',
  dwExtraInfo: 'size_t',
});
koffi.struct('MOUSEINPUT', {
  dx: 'long',
  dy: 'long',
  mouseData: 'uint',
  dwFlags: 'uint',
  time: 'uint',
  dwExtraInfo: 'size_t',
});
koffi.union('INPUT_UNION', {
  ki: 'KEYBDINPUT',
  mi: 'MOUSEINPUT',
});
koffi.struct('INPUT', {
  type: 'uint',
  u: 'INPUT_UNION',
});

const SendInput = user32.func('uint __stdcall SendInput(uint cInputs, INPUT *pInputs, int cbSize)');
const INPUT_SIZE = koffi.sizeof('INPUT');

function sendInput(input) {
  const sent = SendInput(1, input, INPUT_SIZE);
  if (sent !== 1) {
    let errText = '';
    try { errText = ` (error ${koffi.getLastError()})`; } catch { /* 无需处理 */ }
    throw new Error(`SendInput 失败${errText}`);
  }
}

// ---------- 键盘（scancode） ----------
function keyEvent(name, keyUp) {
  const sc = keyNameToScanCode(name);
  if (sc === undefined) throw new Error(`未知键盘键名: ${name}`);
  const wScan = sc & 0xFF;
  let flags = KEYEVENTF_SCANCODE;
  if (sc >= EXTENDED_PREFIX) flags |= KEYEVENTF_EXTENDEDKEY;
  if (keyUp) flags |= KEYEVENTF_KEYUP;
  sendInput({
    type: INPUT_KEYBOARD,
    u: { ki: { wVk: 0, wScan, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
  });
  return { name, wScan, flags, keyUp };
}

function keyDown(name) {
  return keyEvent(name, false);
}

function keyUp(name) {
  return keyEvent(name, true);
}

// ---------- 鼠标 ----------
function mouseButtonEvent(kind, up) {
  const def = {
    left: [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 0],
    right: [MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, 0],
    middle: [MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, 0],
    side1: [MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, 1],
    side2: [MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, 2],
  }[kind];
  if (!def) throw new Error(`未知鼠标键类型: ${kind}`);
  const [downFlag, upFlag, mouseData] = def;
  sendInput({
    type: INPUT_MOUSE,
    u: { mi: { dx: 0, dy: 0, mouseData, dwFlags: up ? upFlag : downFlag, time: 0, dwExtraInfo: 0 } },
  });
}

function mouseWheel(delta) {
  sendInput({
    type: INPUT_MOUSE,
    u: { mi: { dx: 0, dy: 0, mouseData: delta, dwFlags: MOUSEEVENTF_WHEEL, time: 0, dwExtraInfo: 0 } },
  });
}

// ---------- 可注入原语（测试用） ----------
// 宏执行器通过 prims 间接调用发送原语；测试用 _setPrimitives 替换为记录器，
// 即可在纯 Node 环境验证宏时序（菜单/序列/投掷/取消），无需真正注入按键。
// 真实路径与重构前完全一致。
let prims = {
  keyDown,
  keyUp,
  mouseButtonEvent,
  mouseWheel,
  sleep,
};

function _setPrimitives(p) {
  prims = p;
}

// ---------- 宏执行器 ----------
let macroRunning = false;
let macroCancelled = false;
let macroTimer = null;
let sleepResolve = null; // 取消宏时唤醒 sleep（避免 clearTimeout 后 Promise 永久挂起）
const pressedKeys = new Set(); // 当前按住的原版键名（取消时恢复）

function sleep(ms) {
  return new Promise((resolve) => {
    sleepResolve = resolve;
    macroTimer = setTimeout(() => { macroTimer = null; sleepResolve = null; resolve(); }, ms);
  });
}

async function macroWait(ms) {
  if (ms > 0) await prims.sleep(ms);
  if (macroCancelled) throw new Error('CANCELLED');
}

// 宏按键步：按下 -> 保持 pressDelay -> 松开 -> 间隔 intervalDelay。
// 支持键盘键（scancode）与鼠标键（左/右/中/侧键；投掷键等场景用）
function pressKey(name, pressDelayMs, intervalDelayMs) {
  if (macroCancelled) throw new Error('CANCELLED');
  if (isMouseKey(name)) prims.mouseButtonEvent(MOUSE_KEYS[name], false);
  else prims.keyDown(name);
  pressedKeys.add(name);
  return macroWait(pressDelayMs).then(() => {
    if (macroCancelled) throw new Error('CANCELLED');
    if (isMouseKey(name)) prims.mouseButtonEvent(MOUSE_KEYS[name], true);
    else prims.keyUp(name);
    pressedKeys.delete(name);
    return macroWait(intervalDelayMs);
  });
}

function releaseAll() {
  for (const name of [...pressedKeys]) {
    try {
      if (isKeyboardKey(name)) prims.keyUp(name);
      else if (isMouseKey(name)) prims.mouseButtonEvent(MOUSE_KEYS[name], true);
    } catch { /* 恢复阶段尽力而为 */ }
  }
  pressedKeys.clear();
}

/**
 * 执行战备宏。
 * payload: {
 *   menuKey, menuMode: 'hold'|'tap', directionOnly: bool,
 *   sequence: ['W','A','S','D'],            // 已按用户方向键映射换算后的键名序列
 *   menuOpenDelay, pressDelay, intervalDelay,
 *   throwKey?: 'MouseLeft'|'MouseRight'|..., // 可选投掷键：序列输完后自动点击（丢出战备球）
 *   onStep?: (index, seqChar) => void,       // 每一步进度回调（投掷步 index = sequence.length）
 * }
 * 返回 Promise<{ok:boolean, reason?:string}>
 */
async function runMacro(payload) {
  if (macroRunning) {
    cancelMacro();
    return { ok: false, reason: 'CANCELLED_BY_RETRIGGER' };
  }
  if (!payload.sequence || payload.sequence.length === 0) return { ok: false, reason: 'EMPTY_SEQUENCE' };

  const { menuKey, menuMode = 'hold', directionOnly = false, throwKey } = payload;
  const menuOpenDelay = Math.min(payload.menuOpenDelay ?? 100, MAX_DELAY_MS);
  const pressDelay = Math.min(payload.pressDelay ?? 10, MAX_DELAY_MS);
  const intervalDelay = Math.min(payload.intervalDelay ?? 10, MAX_DELAY_MS);

  // 投掷键按下保持时长：至少 THROW_MIN_HOLD_MS（过短点击游戏可能不识别投掷）
  const throwHold = throwKey ? Math.max(pressDelay, THROW_MIN_HOLD_MS) : 0;
  const total = (directionOnly ? 0 : 1) * (menuOpenDelay + pressDelay + intervalDelay)
    + payload.sequence.length * (pressDelay + intervalDelay)
    + (throwKey ? menuOpenDelay + throwHold + intervalDelay : 0);
  if (total > MAX_MACRO_DURATION_MS) return { ok: false, reason: 'TOO_LONG' };

  macroRunning = true;
  macroCancelled = false;
  const onStep = typeof payload.onStep === 'function' ? payload.onStep : () => {};

  try {
    if (!directionOnly) {
      if (menuMode === 'tap') {
        prims.keyDown(menuKey); pressedKeys.add(menuKey);
        await macroWait(pressDelay);
        prims.keyUp(menuKey); pressedKeys.delete(menuKey);
        await macroWait(menuOpenDelay);
      } else {
        prims.keyDown(menuKey); pressedKeys.add(menuKey);
        await macroWait(menuOpenDelay);
      }
    }

    for (let i = 0; i < payload.sequence.length; i++) {
      onStep(i, payload.sequence[i]);
      await pressKey(payload.sequence[i], pressDelay, intervalDelay);
    }

    // 对齐原版 input.rs：菜单打开方式由游戏设置决定（hold 按住 / toggle 点按一次），
    // toggle 模式输入完成后游戏会自动关闭战备菜单，结尾不再按 menuKey（原版无此步骤）
    if (!directionOnly && menuMode === 'hold' && pressedKeys.has(menuKey)) {
      prims.keyUp(menuKey); pressedKeys.delete(menuKey);
    }

    // 投掷键：方向序列输完后自动点击（如鼠标左键），无需手动在游戏中丢出战备球。
    // 时序：松开呼出键（hold 模式）-> 等待 menuOpenDelay（战备球出现）-> 点击投掷键。
    // 投掷键按下保持至少 THROW_MIN_HOLD_MS，避免过短点击游戏不识别投掷。
    if (throwKey) {
      await macroWait(menuOpenDelay);
      onStep(payload.sequence.length, throwKey);
      await pressKey(throwKey, throwHold, intervalDelay);
    }

    return { ok: true };
  } catch (err) {
    releaseAll();
    return { ok: false, reason: err.message === 'CANCELLED' ? 'CANCELLED' : `ERROR:${err.message}` };
  } finally {
    macroRunning = false;
    macroCancelled = false;
    if (macroTimer) { clearTimeout(macroTimer); macroTimer = null; }
  }
}

function cancelMacro() {
  macroCancelled = true;
  if (macroTimer) { clearTimeout(macroTimer); macroTimer = null; }
  // 唤醒正在等待的 sleep：否则宏永久挂起、isRunning 卡 true、后续按键全部失效
  if (sleepResolve) { const r = sleepResolve; sleepResolve = null; r(); }
}

function isRunning() {
  return macroRunning;
}

module.exports = {
  keyDown,
  keyUp,
  mouseButtonEvent,
  mouseWheel,
  runMacro,
  cancelMacro,
  isRunning,
  pressedKeys,
  _setPrimitives, // 测试专用：替换发送原语（真实路径不受影响）
};

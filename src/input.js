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
const { isKeyboardKey, isMouseKey, keyNameToScanCode, EXTENDED_PREFIX } = require('./keymap');

// ---------- Win32 常量 ----------
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_SCANCODE = 0x0008;

const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_XDOWN = 0x0080;
const MOUSEEVENTF_XUP = 0x0100;
const MOUSEEVENTF_WHEEL = 0x0800;

const MAX_MACRO_DURATION_MS = 300_000;
const MAX_DELAY_MS = 60_000;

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
  if (ms > 0) await sleep(ms);
  if (macroCancelled) throw new Error('CANCELLED');
}

function pressKey(name, pressDelayMs, intervalDelayMs) {
  if (macroCancelled) throw new Error('CANCELLED');
  keyDown(name);
  pressedKeys.add(name);
  return macroWait(pressDelayMs).then(() => {
    if (macroCancelled) throw new Error('CANCELLED');
    keyUp(name);
    pressedKeys.delete(name);
    return macroWait(intervalDelayMs);
  });
}

function releaseAll() {
  for (const name of [...pressedKeys]) {
    try {
      if (isKeyboardKey(name)) keyUp(name);
      else if (isMouseKey(name)) {
        mouseButtonEvent({ MouseMiddle: 'middle', MouseSide1: 'side1', MouseSide2: 'side2' }[name], true);
      }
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
 *   onStep?: (index, seqChar) => void,       // 每一步进度回调
 * }
 * 返回 Promise<{ok:boolean, reason?:string}>
 */
async function runMacro(payload) {
  if (macroRunning) {
    cancelMacro();
    return { ok: false, reason: 'CANCELLED_BY_RETRIGGER' };
  }
  if (!payload.sequence || payload.sequence.length === 0) return { ok: false, reason: 'EMPTY_SEQUENCE' };

  const { menuKey, menuMode = 'hold', directionOnly = false } = payload;
  const menuOpenDelay = Math.min(payload.menuOpenDelay ?? 100, MAX_DELAY_MS);
  const pressDelay = Math.min(payload.pressDelay ?? 10, MAX_DELAY_MS);
  const intervalDelay = Math.min(payload.intervalDelay ?? 10, MAX_DELAY_MS);

  const total = (directionOnly ? 0 : 1) * (menuOpenDelay + pressDelay + intervalDelay)
    + payload.sequence.length * (pressDelay + intervalDelay);
  if (total > MAX_MACRO_DURATION_MS) return { ok: false, reason: 'TOO_LONG' };

  macroRunning = true;
  macroCancelled = false;
  const onStep = typeof payload.onStep === 'function' ? payload.onStep : () => {};

  try {
    if (!directionOnly) {
      if (menuMode === 'tap') {
        keyDown(menuKey); pressedKeys.add(menuKey);
        await macroWait(pressDelay);
        keyUp(menuKey); pressedKeys.delete(menuKey);
        await macroWait(menuOpenDelay);
      } else {
        keyDown(menuKey); pressedKeys.add(menuKey);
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
      keyUp(menuKey); pressedKeys.delete(menuKey);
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
};

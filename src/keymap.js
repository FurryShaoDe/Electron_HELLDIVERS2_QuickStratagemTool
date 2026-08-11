'use strict';
/**
 * 键名映射表：原版键名体系（KeyW / ControlLeft / MouseMiddle / WheelUp ...）
 *   -> Windows scancode（input.js 发送与 hooks.js 监听共用同一套编码）
 *
 * scancode 约定：
 *  - 普通键：0x00-0x7F（如 A=0x1E、Enter=0x1C）
 *  - 扩展键：0xE000 | scancode（如 ArrowUp=0xE048、CtrlRight=0xE01D），
 *    发送时拆为 wScan=低8位 + KEYEVENTF_EXTENDEDKEY 标志。
 * 数值与 uiohook-napi 1.5.x 的 UiohookKey 枚举逐一核对过。
 */

// ---------- Windows scancode（含扩展前缀） ----------
const SC = {
  ESCAPE: 0x01, DIGIT1: 0x02, DIGIT2: 0x03, DIGIT3: 0x04, DIGIT4: 0x05,
  DIGIT5: 0x06, DIGIT6: 0x07, DIGIT7: 0x08, DIGIT8: 0x09, DIGIT9: 0x0A,
  DIGIT0: 0x0B, MINUS: 0x0C, EQUAL: 0x0D, BACKSPACE: 0x0E, TAB: 0x0F,
  Q: 0x10, W: 0x11, E: 0x12, R: 0x13, T: 0x14, Y: 0x15, U: 0x16, I: 0x17,
  O: 0x18, P: 0x19, BRACKET_LEFT: 0x1A, BRACKET_RIGHT: 0x1B, ENTER: 0x1C,
  CONTROL_LEFT: 0x1D, A: 0x1E, S: 0x1F, D: 0x20, F: 0x21, G: 0x22, H: 0x23,
  J: 0x24, K: 0x25, L: 0x26, SEMICOLON: 0x27, QUOTE: 0x28, BACKQUOTE: 0x29,
  SHIFT_LEFT: 0x2A, BACKSLASH: 0x2B, Z: 0x2C, X: 0x2D, C: 0x2E, V: 0x2F,
  B: 0x30, N: 0x31, M: 0x32, COMMA: 0x33, PERIOD: 0x34, SLASH: 0x35,
  SHIFT_RIGHT: 0x36, NUMPAD_MULTIPLY: 0x37, ALT_LEFT: 0x38, SPACE: 0x39,
  CAPS_LOCK: 0x3A,
  F1: 0x3B, F2: 0x3C, F3: 0x3D, F4: 0x3E, F5: 0x3F, F6: 0x40, F7: 0x41,
  F8: 0x42, F9: 0x43, F10: 0x44,
  NUMPAD7: 0x47, NUMPAD8: 0x48, NUMPAD9: 0x49, NUMPAD_SUBTRACT: 0x4A,
  NUMPAD4: 0x4B, NUMPAD5: 0x4C, NUMPAD6: 0x4D, NUMPAD_ADD: 0x4E,
  NUMPAD1: 0x4F, NUMPAD2: 0x50, NUMPAD3: 0x51, NUMPAD0: 0x52,
  NUMPAD_DECIMAL: 0x53,
  F11: 0x57, F12: 0x58,
  F13: 0x5B, F14: 0x5C, F15: 0x5D, F16: 0x5E, F17: 0x5F, F18: 0x60,
  F19: 0x61, F20: 0x62, F21: 0x63, F22: 0x64, F23: 0x65, F24: 0x66,
  // 扩展键（0xE000 前缀）
  NUMPAD_ENTER: 0xE01C, CONTROL_RIGHT: 0xE01D, NUMPAD_DIVIDE: 0xE035,
  ALT_RIGHT: 0xE038, HOME: 0xE047, ARROW_UP: 0xE048, PAGE_UP: 0xE049,
  ARROW_LEFT: 0xE04B, END: 0xE04F, ARROW_DOWN: 0xE050, PAGE_DOWN: 0xE051,
  INSERT: 0xE052, DELETE: 0xE053, ARROW_RIGHT: 0xE04D,
  META_LEFT: 0xE05B, META_RIGHT: 0xE05C, CONTEXT_MENU: 0xE05D,
};

const EXTENDED_PREFIX = 0xE000;

// 键名 -> scancode（监听与发送共用）
const KEY_NAME_TO_SCANCODE = (() => {
  const map = {};
  const letters = 'QWERTYUIOPASDFGHJKLZXCVBNM';
  for (const ch of letters) map[`Key${ch}`] = SC[ch];
  for (let i = 0; i < 10; i++) map[`Digit${i}`] = SC[`DIGIT${i}`];
  for (let i = 0; i < 10; i++) map[`Numpad${i}`] = SC[`NUMPAD${i}`];
  for (let i = 1; i <= 24; i++) map[`F${i}`] = SC[`F${i}`];
  Object.assign(map, {
    ControlLeft: SC.CONTROL_LEFT, ControlRight: SC.CONTROL_RIGHT,
    ShiftLeft: SC.SHIFT_LEFT, ShiftRight: SC.SHIFT_RIGHT,
    AltLeft: SC.ALT_LEFT, AltRight: SC.ALT_RIGHT,
    MetaLeft: SC.META_LEFT, MetaRight: SC.META_RIGHT,
    ArrowUp: SC.ARROW_UP, ArrowDown: SC.ARROW_DOWN,
    ArrowLeft: SC.ARROW_LEFT, ArrowRight: SC.ARROW_RIGHT,
    NumpadAdd: SC.NUMPAD_ADD, NumpadSubtract: SC.NUMPAD_SUBTRACT,
    NumpadMultiply: SC.NUMPAD_MULTIPLY, NumpadDivide: SC.NUMPAD_DIVIDE,
    NumpadDecimal: SC.NUMPAD_DECIMAL, NumpadEnter: SC.NUMPAD_ENTER,
    Enter: SC.ENTER, Escape: SC.ESCAPE, Backspace: SC.BACKSPACE,
    Space: SC.SPACE, Tab: SC.TAB, CapsLock: SC.CAPS_LOCK,
    PageUp: SC.PAGE_UP, PageDown: SC.PAGE_DOWN, Home: SC.HOME, End: SC.END,
    Insert: SC.INSERT, Delete: SC.DELETE,
    Minus: SC.MINUS, Equal: SC.EQUAL,
    BracketLeft: SC.BRACKET_LEFT, BracketRight: SC.BRACKET_RIGHT,
    Semicolon: SC.SEMICOLON, Quote: SC.QUOTE, Backquote: SC.BACKQUOTE,
    Backslash: SC.BACKSLASH, Comma: SC.COMMA, Period: SC.PERIOD,
    Slash: SC.SLASH, ContextMenu: SC.CONTEXT_MENU,
  });
  return map;
})();

// ---------- 鼠标键（不走键盘 scancode） ----------
// kind -> 键名；input.js 用 kind 决定鼠标事件参数
const MOUSE_KEYS = {
  MouseMiddle: 'middle',
  MouseSide1: 'side1',
  MouseSide2: 'side2',
  WheelUp: 'wheelup',
  WheelDown: 'wheeldown',
};

// libuiohook 鼠标按钮枚举：MOUSE_BUTTON1-5 = 1-5 连续值（非位标志），
// uiohook-napi 1.5.x 在 Windows 捕获层原样透传（addon.c 无转换）；
// 已对照 libuiohook/include/uiohook.h 与 windows/input_hook.c 逐一核对。
const UIOHOOK_MOUSE_BUTTON = {
  Left: 1, Right: 2, Middle: 3, Side1: 4, Side2: 5,
};
const MOUSE_KEY_TO_UIOHOOK_BUTTON = {
  MouseMiddle: UIOHOOK_MOUSE_BUTTON.Middle,
  MouseSide1: UIOHOOK_MOUSE_BUTTON.Side1,
  MouseSide2: UIOHOOK_MOUSE_BUTTON.Side2,
};

function isKeyboardKey(name) {
  return Object.prototype.hasOwnProperty.call(KEY_NAME_TO_SCANCODE, name);
}

function isMouseKey(name) {
  return Object.prototype.hasOwnProperty.call(MOUSE_KEYS, name);
}

function keyNameToScanCode(name) {
  return KEY_NAME_TO_SCANCODE[name];
}

// 监听侧：键名 -> uiohook keycode（即 scancode）；ContextMenu 等 uiohook 不支持的返回 null
function keyNameToUiohook(name) {
  if (isMouseKey(name)) {
    if (name === 'WheelUp' || name === 'WheelDown') return null; // 滚轮单独处理
    return MOUSE_KEY_TO_UIOHOOK_BUTTON[name];
  }
  return KEY_NAME_TO_SCANCODE[name] ?? null;
}

// ---------- 方向序列字符 -> 方向键帽图（悬浮窗展示） ----------
// seq 使用 W/A/S/D（键盘物理键）
const DIR_CHAR_TO_ARROW = { W: 'Up', S: 'Down', A: 'Left', D: 'Right' };
function dirCharToArrow(ch) {
  return DIR_CHAR_TO_ARROW[ch] || null;
}

// 把按键名渲染成人类可读文本（绑定按钮显示用）
function formatKeyName(name) {
  const pretty = {
    ControlLeft: 'Ctrl', ControlRight: '右 Ctrl', ShiftLeft: 'Shift', ShiftRight: '右 Shift',
    AltLeft: 'Alt', AltRight: '右 Alt', MetaLeft: 'Win', MetaRight: '右 Win',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Escape: 'Esc', Space: '空格', Enter: '回车', Tab: 'Tab', CapsLock: 'CapsLock',
    Backspace: '退格', Delete: 'Del', Insert: 'Ins', ContextMenu: '菜单键',
    MouseMiddle: '鼠标中键', MouseSide1: '侧键1', MouseSide2: '侧键2',
    WheelUp: '滚轮上', WheelDown: '滚轮下', PageUp: 'PgUp', PageDown: 'PgDn',
  };
  if (pretty[name]) return pretty[name];
  if (/^Key[A-Z]$/.test(name)) return name.slice(3);
  if (/^Digit\d$/.test(name)) return name.slice(5);
  if (/^F\d+$/.test(name)) return name;
  if (/^Numpad\d$/.test(name)) return `小键盘${name.slice(6)}`;
  return name;
}

module.exports = {
  SC,
  EXTENDED_PREFIX,
  KEY_NAME_TO_SCANCODE,
  MOUSE_KEYS,
  UIOHOOK_MOUSE_BUTTON,
  isKeyboardKey,
  isMouseKey,
  keyNameToScanCode,
  keyNameToUiohook,
  dirCharToArrow,
  formatKeyName,
};

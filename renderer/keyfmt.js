'use strict';
/**
 * 渲染层共享脚本（主界面与悬浮窗共用的单一来源）。
 *
 * 为什么放在渲染层而不是 preload：Electron 沙箱化 preload 的 require 仅允许白名单
 * 内置模块（electron/events/timers/url 等），无法加载本地模块（实测 module not found）；
 * 而两个渲染窗口都可以通过 <script src="keyfmt.js"> 加载同一份实现。
 * UMD 兼容：浏览器 <script> 定义 window 全局；Node 侧 require（单元测试）同样可用。
 *
 * 内容：
 *  - formatKeyName：键名 -> 人类可读文本（绑定按钮/悬浮窗显示）
 *  - escapeHtml：HTML 转义（远程同步数据拼 innerHTML 前的纵深防御）
 *  - KEY_NAMES：完整键名清单（设置下拉等 UI 选项用）。
 *    与 src/keymap.js 的编码键表（KEY_NAME_TO_SCANCODE + MOUSE_KEYS）保持一致；
 *    test/keyfmt.test.js 断言 KEY_NAMES ⊆ keymap 键集合，新增键时忘改此处会测试失败。
 */
(function (global) {
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatKeyName(name) {
    const pretty = {
      ControlLeft: 'Ctrl', ControlRight: '右 Ctrl', ShiftLeft: 'Shift', ShiftRight: '右 Shift',
      AltLeft: 'Alt', AltRight: '右 Alt', MetaLeft: 'Win', MetaRight: '右 Win',
      ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
      Escape: 'Esc', Space: '空格', Enter: '回车', Tab: 'Tab', CapsLock: 'CapsLock',
      Backspace: '退格', Delete: 'Del', Insert: 'Ins', ContextMenu: '菜单键',
      MouseLeft: '鼠标左键', MouseRight: '鼠标右键', MouseMiddle: '鼠标中键', MouseSide1: '侧键1', MouseSide2: '侧键2',
      WheelUp: '滚轮上', WheelDown: '滚轮下', PageUp: 'PgUp', PageDown: 'PgDn',
    };
    if (pretty[name]) return pretty[name];
    if (/^Key[A-Z]$/.test(name)) return name.slice(3);
    if (/^Digit\d$/.test(name)) return name.slice(5);
    if (/^F\d+$/.test(name)) return name;
    if (/^Numpad\d$/.test(name)) return `小键盘${name.slice(6)}`;
    return name;
  }

  // 完整键名清单（与 keymap.js 键表一致；顺序按 UI 分组：字母/数字/功能/修饰/方向/符号/鼠标）
  const KEY_NAMES = [
    'KeyA','KeyB','KeyC','KeyD','KeyE','KeyF','KeyG','KeyH','KeyI','KeyJ','KeyK','KeyL','KeyM',
    'KeyN','KeyO','KeyP','KeyQ','KeyR','KeyS','KeyT','KeyU','KeyV','KeyW','KeyX','KeyY','KeyZ',
    'Digit1','Digit2','Digit3','Digit4','Digit5','Digit6','Digit7','Digit8','Digit9','Digit0',
    'F1','F2','F3','F4','F5','F6','F7','F8','F9','F10','F11','F12',
    'ControlLeft','ControlRight','ShiftLeft','ShiftRight','AltLeft','AltRight','MetaLeft','MetaRight',
    'ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','Enter','Tab','CapsLock','Escape',
    'Backquote','Minus','Equal','BracketLeft','BracketRight','Backslash','Semicolon','Quote',
    'Comma','Period','Slash','PageUp','PageDown','Home','End','Insert','Delete',
    'MouseLeft','MouseRight','MouseMiddle','MouseSide1','MouseSide2',
  ];

  if (typeof module === 'object' && module.exports) {
    module.exports = { formatKeyName, escapeHtml, KEY_NAMES };
  } else {
    global.formatKeyName = formatKeyName;
    global.escapeHtml = escapeHtml;
    global.KEY_NAMES = KEY_NAMES;
  }
})(typeof window !== 'undefined' ? window : globalThis);

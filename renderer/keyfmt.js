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

  if (typeof module === 'object' && module.exports) {
    module.exports = { formatKeyName, escapeHtml };
  } else {
    global.formatKeyName = formatKeyName;
    global.escapeHtml = escapeHtml;
  }
})(typeof window !== 'undefined' ? window : globalThis);

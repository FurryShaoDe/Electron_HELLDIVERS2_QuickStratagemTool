'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
// renderer/keyfmt.js 是 UMD：浏览器 <script> 下定义 window 全局，
// Node 侧可直接 require（主界面与悬浮窗共用的单一来源）
const keyfmt = require('../renderer/keyfmt.js');
const { formatKeyName, escapeHtml } = keyfmt;

test('keyfmt.js：浏览器 <script> 执行路径（window 全局）', () => {
  // 模拟渲染层加载：真实文件内容 + 无 module/window 的沙箱上下文
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'keyfmt.js'), 'utf8');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  assert.equal(typeof sandbox.window.formatKeyName, 'function');
  assert.equal(typeof sandbox.window.escapeHtml, 'function');
  assert.equal(sandbox.window.formatKeyName('ControlLeft'), 'Ctrl');
  assert.equal(sandbox.window.formatKeyName('KeyW'), 'W');
  assert.equal(sandbox.window.formatKeyName('ArrowUp'), '↑');
});

test('escapeHtml：HTML 特殊字符转义', () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml("a'b"), 'a&#39;b');
  assert.equal(escapeHtml('a&b'), 'a&amp;b');
  assert.equal(escapeHtml('安全文本'), '安全文本');
  assert.equal(escapeHtml(null), 'null');
});

test('formatKeyName：修饰键与常用键美化', () => {
  assert.equal(formatKeyName('ControlLeft'), 'Ctrl');
  assert.equal(formatKeyName('ControlRight'), '右 Ctrl');
  assert.equal(formatKeyName('ShiftLeft'), 'Shift');
  assert.equal(formatKeyName('AltLeft'), 'Alt');
  assert.equal(formatKeyName('MetaLeft'), 'Win');
  assert.equal(formatKeyName('Escape'), 'Esc');
  assert.equal(formatKeyName('Space'), '空格');
  assert.equal(formatKeyName('Enter'), '回车');
  assert.equal(formatKeyName('Tab'), 'Tab');
  assert.equal(formatKeyName('CapsLock'), 'CapsLock');
});

test('formatKeyName：方向键/鼠标键/滚轮', () => {
  assert.equal(formatKeyName('ArrowUp'), '↑');
  assert.equal(formatKeyName('ArrowDown'), '↓');
  assert.equal(formatKeyName('ArrowLeft'), '←');
  assert.equal(formatKeyName('ArrowRight'), '→');
  assert.equal(formatKeyName('MouseLeft'), '鼠标左键');
  assert.equal(formatKeyName('MouseRight'), '鼠标右键');
  assert.equal(formatKeyName('MouseMiddle'), '鼠标中键');
  assert.equal(formatKeyName('MouseSide1'), '侧键1');
  assert.equal(formatKeyName('MouseSide2'), '侧键2');
  assert.equal(formatKeyName('WheelUp'), '滚轮上');
  assert.equal(formatKeyName('WheelDown'), '滚轮下');
});

test('formatKeyName：命名分支（字母/数字/功能键/小键盘）', () => {
  assert.equal(formatKeyName('KeyW'), 'W');
  assert.equal(formatKeyName('Digit3'), '3');
  assert.equal(formatKeyName('F5'), 'F5');
  assert.equal(formatKeyName('Numpad2'), '小键盘2');
});

test('formatKeyName：未知键名原样返回', () => {
  assert.equal(formatKeyName('NotAKey'), 'NotAKey');
  assert.equal(formatKeyName(undefined), undefined);
  assert.equal(formatKeyName(''), '');
});

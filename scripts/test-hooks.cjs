'use strict';
/**
 * 钩子自测：纯 Node 运行。
 * 用 input.js（SendInput）注入按键，uiohook 钩子监听并回显，
 * 验证全局钩子事件链路（注册 -> 分发 -> 回调）是否正常。
 * 用法：node scripts/test-hooks.cjs
 */
const path = require('path');
const { uIOhook } = require('uiohook-napi');
const input = require(path.join(__dirname, '..', 'src', 'input.js'));

let events = [];
let startedAt = null;

uIOhook.on('keydown', (e) => {
  const t = Date.now() - startedAt;
  events.push({ type: 'keydown', keycode: e.keycode, hex: '0x' + e.keycode.toString(16), t });
  console.log(`[钩子] keydown 0x${e.keycode.toString(16)} (+${t}ms)`);
});
uIOhook.on('keyup', (e) => {
  events.push({ type: 'keyup', keycode: e.keycode, t: Date.now() - startedAt });
});
uIOhook.on('wheel', (e) => {
  console.log(`[钩子] wheel rotation=${e.rotation} (+${Date.now() - startedAt}ms)`);
});
uIOhook.on('mousedown', (e) => {
  console.log(`[钩子] mousedown button=${e.button} (+${Date.now() - startedAt}ms)`);
});

console.log('[测试] 启动钩子...');
uIOhook.start();
startedAt = Date.now();

setTimeout(() => {
  console.log('[测试] 注入按键 KeyW ...');
  input.keyDown('KeyW');
  input.keyUp('KeyW');
}, 1500);

setTimeout(() => {
  console.log('[测试] 注入扩展键 ArrowUp ...');
  input.keyDown('ArrowUp');
  input.keyUp('ArrowUp');
}, 2500);

setTimeout(() => {
  console.log('[测试] 注入鼠标滚轮 ...');
  input.mouseWheel(120);
}, 3500);

setTimeout(() => {
  uIOhook.stop();
  const keydowns = events.filter((e) => e.type === 'keydown');
  const ok = keydowns.length >= 2;
  console.log('========================================');
  console.log(`收到 keydown 事件: ${keydowns.length} 个 (期望 >= 2)`);
  console.log(`收到 keyup 事件: ${events.filter((e) => e.type === 'keyup').length} 个`);
  console.log(ok ? '【结果】钩子事件链路正常' : '【结果】钩子事件链路异常！');
  process.exit(ok ? 0 : 1);
}, 4500);

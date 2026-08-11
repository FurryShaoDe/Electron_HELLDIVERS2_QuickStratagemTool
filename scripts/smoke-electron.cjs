'use strict';
// 冒烟：验证 uiohook-napi / koffi 在 Electron 主进程可加载，并打印关键枚举
const { app } = require('electron');
app.whenReady().then(() => {
  try {
    const u = require('uiohook-napi');
    console.log('[smoke] uiohook-napi OK, UiohookKey.ArrowUp =', u.UiohookKey.ArrowUp);
    const k = require('koffi');
    const keymap = require('../src/keymap');
    console.log('[smoke] koffi OK, version =', k.version);
    console.log('[smoke] keymap: KeyW scancode =', keymap.keyNameToScanCode('KeyW').toString(16));
    console.log('[smoke] keymap: ArrowUp scancode =', keymap.keyNameToScanCode('ArrowUp').toString(16));
    // 验证 koffi 结构体 + SendInput 绑定
    const input = require('../src/input');
    console.log('[smoke] input.keyDown(KeyW):', JSON.stringify(input.keyDown('KeyW')));
    input.keyUp('KeyW');
    console.log('[smoke] SendInput 键盘 OK');
    input.keyDown('ArrowUp');
    input.keyUp('ArrowUp');
    console.log('[smoke] SendInput 扩展键 OK');
    app.quit();
  } catch (err) {
    console.error('[smoke] FAIL:', err);
    app.exit(1);
  }
});

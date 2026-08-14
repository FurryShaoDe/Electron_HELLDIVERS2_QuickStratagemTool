'use strict';
/**
 * preload：通过 contextBridge 暴露受限 API 给渲染层。
 * 渲染层通过 window.api 调用；主进程事件经 window.api.on 订阅。
 */

const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = [
  'config-changed',
  'sync-done',
  'sync-progress',
  'macro-step',
  'macro-end',
  'hotkey-captured',
  'hotkey-conflict',
  'contact-captured',
  'exec-captured',
  'menu-captured',
  'direction-captured',
  'game-state',
  'overlay-updated',
];

contextBridge.exposeInMainWorld('nativeApi', {
  // 查询
  getState: () => ipcRenderer.invoke('state:get'),
  getDB: () => ipcRenderer.invoke('db:get'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  getIcons: () => ipcRenderer.invoke('icons:get-all'),

  // 配置
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  resetConfig: () => ipcRenderer.invoke('config:reset'),
  exportConfig: () => ipcRenderer.invoke('config:export'),
  importConfig: () => ipcRenderer.invoke('config:import'),

  // 战备执行
  runStratagem: (payload) => ipcRenderer.invoke('macro:run', payload),

  // 悬浮窗
  overlayToggle: () => ipcRenderer.invoke('overlay:toggle'),
  overlayShow: () => ipcRenderer.invoke('overlay:show'),
  overlayHide: () => ipcRenderer.invoke('overlay:hide'),
  overlaySelect: (index) => ipcRenderer.invoke('overlay:select', index),
  overlayResize: (height) => ipcRenderer.invoke('overlay:resize', height),
  overlaySetLocked: (locked) => ipcRenderer.invoke('overlay:set-locked', locked),
  captureContact: () => ipcRenderer.invoke('overlay:capture-contact'),
  captureExec: () => ipcRenderer.invoke('overlay:capture-exec'),

  // 绑定录制
  captureHotkey: (slotIndex) => ipcRenderer.invoke('hotkey:capture', slotIndex),
  forceHotkey: (slotIndex, name) => ipcRenderer.invoke('hotkey:force', slotIndex, name),
  captureDirection: (keyName) => ipcRenderer.invoke('direction:capture', keyName),
  captureMenuKey: () => ipcRenderer.invoke('game:capture-menu'),

  // 应用
  hideMain: () => ipcRenderer.invoke('app:hide'),
  minimize: () => ipcRenderer.invoke('app:minimize'),
  quit: () => ipcRenderer.invoke('app:quit'),

  // 事件订阅（返回取消订阅函数）
  on: (event, callback) => {
    if (!EVENTS.includes(event)) throw new Error(`未知事件: ${event}`);
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
});

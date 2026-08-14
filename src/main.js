'use strict';
/**
 * 主进程入口：窗口管理、系统托盘、IPC 路由、全局钩子与按键模拟编排、数据同步。
 *
 * 数据路径约定：
 *  - 内置只读快照：<app>/data/（打包后位于 asar 内）
 *  - 可写同步产物：userData/data/（优先读取）
 */

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const { ConfigStore } = require('./config');
const input = require('./input');
const hooks = require('./hooks');
const keymap = require('./keymap');
const { syncData } = require('./data-sync');
const { EXTRA_ICONS } = require('./constants');

const BUILTIN_DATA_DIR = path.join(__dirname, '..', 'data');
const VERSION = app.getVersion();
// 诊断日志：默认关闭，设置环境变量 HD2_DEBUG=1 开启（避免 app.log 噪声）
const DEBUG = !!process.env.HD2_DEBUG;

// 文件日志：console 输出同时写入 userData/app.log（排查与用户反馈用）
// 轮转：超过 LOG_MAX_BYTES 时把旧日志改名为 app.log.old（覆盖上一次），防止无限膨胀
const LOG_MAX_BYTES = 1024 * 1024; // 1MB
let logStream = null;
function initFileLog() {
  try {
    const logPath = path.join(app.getPath('userData'), 'app.log');
    try {
      if (fs.statSync(logPath).size > LOG_MAX_BYTES) fs.renameSync(logPath, `${logPath}.old`);
    } catch { /* 无旧日志或轮转失败均忽略 */ }
    logStream = fs.createWriteStream(logPath, { flags: 'a' });
    for (const m of ['log', 'warn', 'error']) {
      const orig = console[m];
      console[m] = (...args) => {
        orig(...args);
        try {
          logStream.write(`[${new Date().toISOString()}] ${m.toUpperCase()} ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
        } catch { /* 日志写入失败不影响运行 */ }
      };
    }
    console.log('[main] 文件日志已开启');
  } catch (err) {
    console.warn('[main] 文件日志初始化失败:', err.message);
  }
}

let mainWindow = null;
let overlayWindow = null;
let tray = null;
let config = null;
let db = [];
let builtinIcons = new Set();
let iconCache = new Map();
let isQuitting = false;
let syncInfo = { lastCheck: null, updated: false, count: null, error: null };
let syncRunning = false; // 手动/自动同步互斥（托盘菜单同步中禁用）
let overlayVisible = false; // 悬浮窗默认隐藏，由用户手动开启
let overlaySelected = 0;
let overlayLocked = false; // 锁定：完全屏蔽鼠标接触（穿透到游戏）
// 接触键检测：锁定穿透时按住接触键可临时操作悬浮窗（组合键格式如 'ControlLeft+KeyH'）
const heldKeys = new Set();
let contactHeld = false;

// ============ 数据加载 ============

function userDataDir() {
  return app.getPath('userData');
}

function loadDefaults() {
  return JSON.parse(fs.readFileSync(path.join(BUILTIN_DATA_DIR, 'defaults.json'), 'utf8'));
}

function loadDB() {
  const userDb = path.join(userDataDir(), 'data', 'stratagems.json');
  try {
    if (fs.existsSync(userDb)) return JSON.parse(fs.readFileSync(userDb, 'utf8'));
  } catch (err) {
    console.warn('[main] userData 战备库读取失败，回退内置:', err.message);
  }
  return JSON.parse(fs.readFileSync(path.join(BUILTIN_DATA_DIR, 'stratagems.json'), 'utf8'));
}

function loadBuiltinIcons() {
  try {
    return new Set(fs.readdirSync(path.join(BUILTIN_DATA_DIR, 'icons')));
  } catch {
    return new Set();
  }
}

function iconFilePath(name) {
  if (!name) return null;
  const user = path.join(userDataDir(), 'data', 'icons', name);
  if (fs.existsSync(user)) return user;
  const builtin = path.join(BUILTIN_DATA_DIR, 'icons', name);
  return fs.existsSync(builtin) ? builtin : null;
}

function getIconDataUrl(name) {
  if (iconCache.has(name)) return iconCache.get(name);
  const file = iconFilePath(name);
  if (!file) return null;
  try {
    const buf = fs.readFileSync(file);
    const ext = path.extname(name).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.ico' ? 'image/x-icon' : 'image/svg+xml';
    const url = `data:${mime};base64,${buf.toString('base64')}`;
    iconCache.set(name, url);
    return url;
  } catch {
    return null;
  }
}

function ensureBindingsLength() {
  const slotCount = config.data.game.slotCount ?? 10;
  while (config.data.bindings.length < slotCount) config.data.bindings.push(null);
  if (config.data.bindings.length > slotCount) config.data.bindings.length = slotCount;
  // 触发键独立数组（格子绑定：清空战备不丢触发键），与槽位同长
  if (!Array.isArray(config.data.hotkeys)) config.data.hotkeys = [];
  while (config.data.hotkeys.length < slotCount) config.data.hotkeys.push(null);
  if (config.data.hotkeys.length > slotCount) config.data.hotkeys.length = slotCount;
}

// 旧配置迁移：bindings[i].hotkey -> hotkeys[i]（v0.2.x 之前触发键存在战备对象上）
function migrateHotkeys() {
  let changed = false;
  (config.data.bindings || []).forEach((b, i) => {
    if (b && b.hotkey) {
      config.data.hotkeys[i] = b.hotkey;
      delete b.hotkey;
      changed = true;
    }
  });
  if (changed) config.save();
}

// ============ 战备执行 ============

function buildSequencePayload(slotIndex) {
  const binding = config.data.bindings[slotIndex];
  if (!binding || !binding.stratagemId) return null;
  const entry = db.find((e) => e.id === binding.stratagemId);
  if (!entry || !Array.isArray(entry.seq) || entry.seq.length === 0) return null;
  const g = config.data.game;
  const dirMap = { W: g.upKey, A: g.leftKey, S: g.downKey, D: g.rightKey };
  return {
    menuKey: g.menuKey,
    menuMode: g.menuMode,
    directionOnly: !!g.directionOnly,
    sequence: entry.seq.map((ch) => dirMap[ch] || ch),
    menuOpenDelay: g.menuOpenDelay,
    pressDelay: g.pressDelay,
    intervalDelay: g.intervalDelay,
    throwKey: g.throwKey || null, // 投掷键：方向序列后自动点击（丢出战备球），null=不投掷
    entryId: entry.id,
  };
}

async function runStratagem(slotIndex) {
  const payload = buildSequencePayload(slotIndex);
  if (!payload) return { ok: false, reason: 'NO_BINDING' };
  const startedAt = Date.now();
  if (DEBUG) console.log(`[main] 执行战备 槽位${slotIndex} ${payload.entryId} 开始`);
  const result = await input.runMacro({
    ...payload,
    onStep: (index, seqChar) => {
      sendToOverlay('macro-step', { slotIndex, index, seqChar });
      sendToMain('macro-step', { slotIndex, index, seqChar });
    },
  });
  if (DEBUG) console.log(`[main] 执行战备 槽位${slotIndex} 结束 result=${JSON.stringify(result)} 耗时${Date.now() - startedAt}ms`);
  sendToOverlay('macro-end', { slotIndex, ...result });
  sendToMain('macro-end', { slotIndex, ...result });
  return result;
}

// 悬浮窗滚轮选择切换（跳过空槽，仅在有战备的槽位间移动）
function navigateOverlay(dir) {
  const len = config.data.bindings.filter((b) => b && b.stratagemId).length;
  if (len === 0) return;
  let idx = overlaySelected;
  for (let step = 0; step < config.data.bindings.length; step++) {
    idx = (idx + dir + config.data.bindings.length) % config.data.bindings.length;
    const b = config.data.bindings[idx];
    if (b && b.stratagemId) {
      overlaySelected = idx;
      pushOverlayState();
      return;
    }
  }
}

function runOverlaySelected() {
  const binding = config.data.bindings[overlaySelected];
  if (binding && binding.stratagemId) runStratagem(overlaySelected);
}

// ============ 窗口 ============

function showMainWindow() {
  if (!mainWindow) return;
  mainWindow.show();
  mainWindow.focus();
}

function hideMainWindow() {
  if (mainWindow) mainWindow.hide();
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 940,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: '#0d0d12',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  attachRenderLog(mainWindow, 'main');
  attachNavGuard(mainWindow);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      hideMainWindow(); // 关闭 = 隐藏到托盘
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

function showOverlay() {
  if (!overlayWindow) return;
  overlayVisible = true;
  overlayWindow.setOpacity(config.data.overlay.opacity / 100);
  overlayWindow.showInactive();
  pushOverlayState();
}

function hideOverlay() {
  if (!overlayWindow) return;
  overlayVisible = false;
  overlayWindow.hide();
  pushOverlayState();
}

function toggleOverlay() {
  if (overlayVisible) hideOverlay();
  else showOverlay();
}

function createOverlayWindow() {
  const ov = config.data.overlay;
  overlayWindow = new BrowserWindow({
    width: ov.width,
    height: ov.height,
    x: ov.position ? ov.position.x : undefined,
    y: ov.position ? ov.position.y : undefined,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    // 不可聚焦：点击悬浮窗不抢游戏焦点（全屏窗口模式下不会让游戏失焦脱离）
    focusable: false,
    resizable: false,
    movable: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));
  attachRenderLog(overlayWindow, 'overlay');
  attachNavGuard(overlayWindow);
  overlayWindow.on('move', () => {
    if (!overlayWindow) return;
    const [x, y] = overlayWindow.getPosition();
    config.data.overlay.position = { x, y };
    config.save();
  });
  overlayWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      hideOverlay();
    }
  });
  overlayWindow.on('closed', () => { overlayWindow = null; });
  overlayWindow.webContents.on('did-finish-load', () => {
    if (overlayVisible) showOverlay();
  });
}

function attachRenderLog(win, tag) {
  // 兼容新旧两种 console-message 参数形式（旧: 位置参数；新: details 对象）
  win.webContents.on('console-message', (e, ...args) => {
    let level, message, line, sourceId;
    if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null) {
      ({ level, message, lineNumber: line, sourceId } = args[0]);
    } else {
      [level, message, line, sourceId] = args;
    }
    if (level >= 2) console.log(`[render:${tag}] ${message} (${sourceId}:${line})`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[render:${tag}] 进程异常: ${details.reason}`);
  });
}

// 导航防御（Electron 安全基线）：渲染层只允许加载本地 file:// 页面，
// 拒绝一切外部导航与 window.open（当前页面无外部链接，属纵深防御）
function attachNavGuard(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) {
      console.warn(`[nav] 已阻止非本地导航: ${url}`);
      e.preventDefault();
    }
  });
}

function sendToMain(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}
function sendToOverlay(channel, payload) {
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.webContents.send(channel, payload);
}

function broadcastConfig() {
  const payload = { config: config.data };
  sendToMain('config-changed', payload);
  sendToOverlay('config-changed', payload);
}

function applyOverlayLock(locked) {
  overlayLocked = !!locked;
  refreshOverlayInput();
  pushOverlayState();
}

// 实际穿透 = 锁定且未按住接触键（接触键激活时临时解除穿透）
function refreshOverlayInput() {
  if (!overlayWindow) return;
  overlayWindow.setIgnoreMouseEvents(overlayLocked && !contactHeld, { forward: true });
}

function chordActive(chord) {
  if (!chord) return false;
  return chord.split('+').every((k) => heldKeys.has(k));
}

function onKeyChange(name, isDown) {
  if (isDown) heldKeys.add(name);
  else heldKeys.delete(name);
  const active = chordActive(config.data.overlay.contactKey);
  if (active !== contactHeld) {
    contactHeld = active;
    refreshOverlayInput(); // 接触键按下/松开：切换穿透状态（锁定意图不变）
  }
}

function pushOverlayState() {
  sendToOverlay('overlay-updated', {
    visible: overlayVisible,
    selected: overlaySelected,
    bindings: config.data.bindings,
    hotkeys: config.data.hotkeys,
    locked: overlayLocked,
  });
}

// ============ 托盘 ============

function createTray() {
  const ico = iconFilePath('icon.ico');
  const png = iconFilePath('icon.png');
  let image = null;
  if (ico) {
    try { image = nativeImage.createFromPath(ico); } catch { /* 忽略 */ }
  }
  if ((!image || image.isEmpty()) && png) {
    image = nativeImage.createFromPath(png).resize({ width: 16, height: 16 });
  }
  tray = new Tray(image || nativeImage.createEmpty());
  tray.setToolTip('HD2 快速战备工具');
  tray.on('double-click', showMainWindow);
  refreshTrayMenu();
}

// 托盘菜单动态刷新：同步状态/悬浮窗状态变化时重建（菜单无法原地改 enabled/label）
function refreshTrayMenu() {
  if (!tray) return;
  let syncLabel = '数据同步';
  if (syncRunning) syncLabel = '数据同步（进行中…）';
  else if (syncInfo.error) syncLabel = '数据同步（上次失败）';
  else if (syncInfo.updated) syncLabel = '数据同步（已更新）';
  else if (syncInfo.lastCheck) syncLabel = `数据同步（${new Date(syncInfo.lastCheck).toLocaleTimeString()}）`;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主界面', click: showMainWindow },
    { label: overlayVisible ? '隐藏悬浮窗' : '显示悬浮窗', click: toggleOverlay },
    { type: 'separator' },
    { label: gameRunning ? '游戏：运行中' : '游戏：未运行', enabled: false },
    { type: 'separator' },
    { label: syncLabel, enabled: !syncRunning, click: () => runDataSync() },
    { type: 'separator' },
    { label: '退出', click: () => { isQuitting = true; hooks.stop(); app.quit(); } },
  ]));
}

// ============ 数据同步 ============

// 同步失败自动重试：启动检查失败（网络/代理问题）后 30 分钟重试一次，成功即停
const SYNC_RETRY_MS = 30 * 60 * 1000;
let syncRetryTimer = null;
function scheduleSyncRetry() {
  if (syncRetryTimer) clearTimeout(syncRetryTimer);
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    runDataSync();
  }, SYNC_RETRY_MS);
  if (DEBUG) console.log(`[main] 数据同步失败，${SYNC_RETRY_MS / 60000} 分钟后自动重试`);
}

async function runDataSync() {
  if (syncRunning) return; // 同步中忽略重复触发
  syncRunning = true;
  refreshTrayMenu(); // 菜单显示“进行中…”并禁用
  let result = null;
  try {
    result = await syncData({
      userDataDir: userDataDir(),
      builtinIcons,
      onProgress: (p) => sendToMain('sync-progress', p),
    });
    syncInfo = { lastCheck: new Date().toISOString(), ...result };
    if (result.updated) {
      db = loadDB();
      iconCache.clear();
    }
    // 无论成功/失败/无更新都通知渲染层，避免界面停留在“检查中…”
    sendToMain('sync-done', syncInfo);
  } finally {
    syncRunning = false;
    refreshTrayMenu(); // 恢复可点击并更新状态 label
  }
  // 失败（网络问题）时安排自动重试；"已最新"（updated:false 无 error）不重试
  if (result && result.error) scheduleSyncRetry();
}

// ============ IPC ============

function registerIpc() {
  ipcMain.handle('state:get', () => ({
    config: config.data,
    db,
    syncInfo,
    version: VERSION,
    overlayVisible,
    gameRunning,
  }));

  ipcMain.handle('db:get', () => db);

  ipcMain.handle('icons:get-all', () => {
    // 战备图标 + 方向键帽（悬浮窗/序列预览用）+ 应用图标（标题栏/托盘用）；
    // 清单来自共享常量 src/constants.js（全量含 icon.ico，渲染层只需 PNG 子集）
    const names = new Set([...db.map((e) => e.icon).filter(Boolean), ...EXTRA_ICONS.filter((f) => f !== 'icon.ico')]);
    const out = {};
    for (const name of names) {
      const url = getIconDataUrl(name);
      if (url) out[name] = url;
    }
    return out;
  });

  ipcMain.handle('config:get', () => config.data);

  ipcMain.handle('config:set', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return config.data;
    config.set(patch);
    ensureBindingsLength();
    config.save();
    if (patch.overlay) applyOverlaySettings(patch.overlay);
    if (patch.game && patch.game.slotCount) ensureBindingsLength();
    broadcastConfig();
    pushOverlayState();
    return config.data;
  });

  ipcMain.handle('config:reset', () => {
    config.reset();
    ensureBindingsLength();
    config.save();
    applyOverlaySettings(config.data.overlay);
    broadcastConfig();
    pushOverlayState();
    return config.data;
  });

  // 配置导出：完整 config.data（LOADOUT/键位/预设/设置）保存为 JSON 文件
  ipcMain.handle('config:export', async () => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出配置',
      defaultPath: `hd2-stratagem-config-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    try {
      fs.writeFileSync(res.filePath, JSON.stringify(config.data, null, 2), 'utf8');
      return { ok: true, filePath: res.filePath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // 配置导入：读取 JSON 并整体替换当前配置（含 LOADOUT/键位/预设/设置）
  ipcMain.handle('config:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '导入配置',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'));
    } catch {
      return { ok: false, error: '文件不是有效的 JSON' };
    }
    // 基本结构校验（防导入任意文件破坏配置）
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.bindings) || !parsed.game || typeof parsed.game !== 'object') {
      return { ok: false, error: '不是有效的配置文件（缺少 bindings/game 结构）' };
    }
    config.set(parsed);
    ensureBindingsLength();
    migrateHotkeys(); // 兼容旧格式：bindings[i].hotkey -> hotkeys[i]
    config.save();
    applyOverlaySettings(config.data.overlay);
    broadcastConfig();
    pushOverlayState();
    return { ok: true };
  });

  ipcMain.handle('macro:run', (_e, slotIndex) => runStratagem(slotIndex));

  ipcMain.handle('overlay:toggle', () => { toggleOverlay(); return overlayVisible; });
  ipcMain.handle('overlay:show', () => { showOverlay(); return true; });
  ipcMain.handle('overlay:hide', () => { hideOverlay(); return true; });

  ipcMain.handle('overlay:set-locked', (_e, locked) => {
    applyOverlayLock(!!locked);
    return overlayLocked;
  });

  // 接触键录制（组合键，复用 hooks 录制能力）
  ipcMain.handle('overlay:capture-contact', () => {
    hooks.captureNextKey((name) => {
      if (name === null) {
        sendToMain('contact-captured', { name: null, cancelled: true });
        return;
      }
      config.data.overlay.contactKey = name;
      config.save();
      broadcastConfig();
      sendToMain('contact-captured', { name });
    });
    return true;
  });

  // 悬浮窗执行键录制（任意键/组合键，Esc 取消）
  ipcMain.handle('overlay:capture-exec', () => {
    hooks.captureNextKey((name) => {
      if (name === null) {
        sendToMain('exec-captured', { name: null, cancelled: true });
        return;
      }
      config.data.overlay.execKey = name;
      config.save();
      broadcastConfig();
      sendToMain('exec-captured', { name });
    });
    return true;
  });

  // 呼出战备栏键录制：仅接受单个键盘键（宏按 scancode 发送，鼠标键/组合键无法发送）
  ipcMain.handle('game:capture-menu', () => {
    hooks.captureNextKey((name) => {
      if (name === null) {
        sendToMain('menu-captured', { name: null, cancelled: true });
        return;
      }
      if (name.includes('+') || !keymap.isKeyboardKey(name)) {
        sendToMain('menu-captured', { name: null, rejected: true });
        return;
      }
      config.data.game.menuKey = name;
      config.save();
      broadcastConfig();
      sendToMain('menu-captured', { name });
    });
    return true;
  });

  ipcMain.handle('overlay:select', (_e, index) => {
    overlaySelected = index;
    pushOverlayState();
    return overlaySelected;
  });

  ipcMain.handle('overlay:resize', (_e, height) => {
    if (!overlayWindow || typeof height !== 'number') return false;
    // 高度不超出屏幕可用区域（最小值 30：支持折叠为仅标题条）
    const h = Math.max(30, Math.min(Math.round(height), screen.getPrimaryDisplay().workAreaSize.height - 40));
    // 用 setContentSize：Windows + transparent + frame:false + resizable:false 窗口
    // setSize 只能放大不能缩小（平台坑，探针实测），setContentSize 可正常缩小
    overlayWindow.setContentSize(config.data.overlay.width || 300, h);
    // 窗口底部超出屏幕时上移，保持完整可见
    const workArea = screen.getDisplayMatching(overlayWindow.getBounds()).workArea;
    const [x, y] = overlayWindow.getPosition();
    if (y + h > workArea.y + workArea.height) {
      const ny = Math.max(workArea.y, workArea.y + workArea.height - h);
      overlayWindow.setPosition(x, ny);
      config.data.overlay.position = { x, y: ny };
      config.save();
    }
    return true;
  });

  ipcMain.handle('hotkey:capture', (_e, slotIndex) => {
    // 触发键绑定在格子上（hotkeys 独立数组），空槽也可绑定/改绑
    if (typeof slotIndex !== 'number' || slotIndex < 0 || slotIndex >= config.data.hotkeys.length) return false;
    hooks.captureNextKey((name) => {
      if (name === null) {
        // Esc 取消录制
        sendToMain('hotkey-captured', { slotIndex, name: null, cancelled: true });
        return;
      }
      // 重复绑定检查：同一触发键已被其他槽位占用时，先询问用户（hotkeys 为格子独立数组）
      const conflictSlots = config.data.hotkeys
        .map((hk, i) => (i !== slotIndex && hk === name ? i : -1))
        .filter((i) => i >= 0);
      if (conflictSlots.length > 0) {
        sendToMain('hotkey-conflict', { slotIndex, name, conflictSlots });
        return;
      }
      config.data.hotkeys[slotIndex] = name;
      config.save();
      broadcastConfig();
      sendToMain('hotkey-captured', { slotIndex, name });
    });
    return true;
  });

  // 用户确认后强制绑定（跳过重复检查，原占用槽位自动解除绑定）
  ipcMain.handle('hotkey:force', (_e, slotIndex, name) => {
    if (typeof slotIndex !== 'number' || typeof name !== 'string' || slotIndex < 0 || slotIndex >= config.data.hotkeys.length) return false;
    for (let i = 0; i < config.data.hotkeys.length; i++) {
      if (config.data.hotkeys[i] === name) config.data.hotkeys[i] = null; // 解除原占用
    }
    config.data.hotkeys[slotIndex] = name;
    config.save();
    broadcastConfig();
    sendToMain('hotkey-captured', { slotIndex, name });
    return true;
  });

  // 方向键映射录制：捕获下一个按键并写入 game.upKey/downKey/leftKey/rightKey
  ipcMain.handle('direction:capture', (_e, keyName) => {
    if (!['upKey', 'downKey', 'leftKey', 'rightKey'].includes(keyName)) return false;
    hooks.captureNextKey((name) => {
      if (name === null) {
        sendToMain('direction-captured', { keyName, name: null, cancelled: true });
        return;
      }
      config.data.game[keyName] = name;
      config.save();
      broadcastConfig();
      sendToMain('direction-captured', { keyName, name });
    });
    return true;
  });

  ipcMain.handle('app:hide', () => { hideMainWindow(); return true; });
  ipcMain.handle('app:minimize', () => { if (mainWindow) mainWindow.minimize(); return true; });
  ipcMain.handle('app:quit', () => { isQuitting = true; hooks.stop(); app.quit(); return true; });
  ipcMain.handle('app:version', () => VERSION);
}

function applyOverlaySettings(ov) {
  if (!overlayWindow || !ov) return;
  // config:set 传入的是单字段补丁（如只改宽度时 ov.height 为 undefined），
  // 用当前内容尺寸补全后 setContentSize（避免 setSize 在透明无边框窗口无法缩小；
  // 用 getContentSize 而非 getSize：外框含 1px 透明边，逐次补丁会累积漂移）
  if (ov.width !== undefined || ov.height !== undefined) {
    const [cw, ch] = overlayWindow.getContentSize();
    overlayWindow.setContentSize(ov.width ?? cw, ov.height ?? ch);
  }
  if (typeof ov.opacity === 'number') overlayWindow.setOpacity(ov.opacity / 100);
  if (overlayVisible) showOverlay();
}

// ============ 游戏进程检测 ============
// 检测《绝地潜兵2》进程是否运行，供"仅游戏运行时触发"防误触门控使用。
// 用 tasklist 查询（无第三方依赖，5 秒轮询一次；状态变化时广播并刷新托盘）
const GAME_PROCESS = 'helldivers2.exe';
const GAME_CHECK_INTERVAL_MS = 5000;
let gameRunning = false;
let gameCheckTimer = null;

function checkGameRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${GAME_PROCESS}`, '/NH'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      resolve(!err && new RegExp(GAME_PROCESS, 'i').test(stdout));
    });
  });
}

async function pollGameState() {
  const running = await checkGameRunning();
  if (running !== gameRunning) {
    gameRunning = running;
    sendToMain('game-state', { running: gameRunning });
    refreshTrayMenu();
    if (DEBUG) console.log(`[main] 游戏进程: ${gameRunning ? '运行中' : '未运行'}`);
  }
}

function startGameMonitor() {
  pollGameState();
  gameCheckTimer = setInterval(pollGameState, GAME_CHECK_INTERVAL_MS);
}

// ============ 钩子 ============

function initHooks() {
  hooks.init({
    getBindings: () => config.data.bindings,
    getHotkeys: () => config.data.hotkeys,
    getGameSettings: () => ({
      execKey: config.data.overlay.execKey,
      wheelSelect: config.data.overlay.wheelSelect,
    }),
    getOverlay: () => ({ visible: overlayVisible, selected: overlaySelected, locked: overlayLocked }),
    onTrigger: (slot) => { runStratagem(slot); },
    onOverlayExec: () => { runOverlaySelected(); },
    onOverlayNavigate: (dir) => { navigateOverlay(dir); },
    onKeyChange,
    // 触发门控：开启"仅游戏运行时触发"时，未检测到游戏进程则忽略触发键/执行键（防误触）
    isTriggerAllowed: () => !config.data.game.onlyWhenGameRunning || gameRunning,
  });
  try {
    hooks.start();
    console.log('[main] 全局钩子已启动');
  } catch (err) {
    console.error('[main] 全局钩子启动失败:', err);
  }
}

// ============ 应用生命周期 ============

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showMainWindow);

  app.whenReady().then(() => {
    initFileLog();

    // 配置与数据
    const defaults = loadDefaults();
    defaults.bindings = [];
    config = new ConfigStore(path.join(userDataDir(), 'config.json'), defaults);
    config.load();
    ensureBindingsLength();
    migrateHotkeys(); // 旧配置：bindings[i].hotkey -> hotkeys[i]
    config.save();

    db = loadDB();
    builtinIcons = loadBuiltinIcons();

    createMainWindow();
    createOverlayWindow();
    createTray();
    registerIpc();
    initHooks();
    startGameMonitor(); // 游戏进程检测（防误触门控依赖；5 秒轮询）

    // 调试：HD2_SCREENSHOT=<路径> 时启动 6 秒后截图主窗口并退出；HD2_DOM_DUMP=1 时输出页面文本
    if (process.env.HD2_SCREENSHOT || process.env.HD2_DOM_DUMP) {
      console.log('[main] 调试模式已启用: screenshot=', !!process.env.HD2_SCREENSHOT, 'dom_dump=', !!process.env.HD2_DOM_DUMP);
      setTimeout(async () => {
        console.log('[main] DOM DUMP 回调触发');
        try {
          if (process.env.HD2_DOM_DUMP) {
            const text = await mainWindow.webContents.executeJavaScript('document.body.innerText.slice(0, 3000)');
            console.log('[main] DOM DUMP:\n' + text);
            try { fs.writeFileSync(path.join(app.getPath('userData'), 'dom-dump.txt'), text); } catch { /* 忽略 */ }
          }
          if (process.env.HD2_SCREENSHOT) {
            const img = await mainWindow.webContents.capturePage();
            fs.writeFileSync(process.env.HD2_SCREENSHOT, img.toPNG());
            console.log('[main] 截图已保存:', process.env.HD2_SCREENSHOT);
          }
          isQuitting = true;
          app.quit();
        } catch (err) {
          console.error('[main] 调试转储失败:', err);
          app.exit(1);
        }
      }, 6000);
    }

    // 后台数据同步（不阻塞启动）
    setTimeout(runDataSync, 3000);
  });

  app.on('window-all-closed', () => {
    // 托盘常驻：不退出
  });

  app.on('before-quit', () => {
    isQuitting = true;
    hooks.stop();
  });
}

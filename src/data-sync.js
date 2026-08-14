'use strict';
/**
 * 数据同步：启动后后台下载原版 ui/index.html，计算内容 hash 与上次记录对比，
 * 有变化则解析战备库并增量补齐图标。
 *
 * 说明：不走 GitHub contents API（未认证限流 60 次/小时，共享代理 IP 易 403），
 * 直接用 raw.githubusercontent.com（无 API 限流），hash 用内容 SHA-256。
 *
 * 写入位置：userData/data/（打包后内置 data/ 为只读，同步产物必须落可写区）。
 * 读取优先级：userData/data/stratagems.json -> 内置 data/stratagems.json。
 * 失败静默，保留旧快照；下一次启动自动重试。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseStratagemDB } = require('./parse-upstream');

const REPO = 'Ooxygen7/HELLDIVERS2_QuickStratagemTool';
const BRANCH = 'main';
const USER_AGENT = 'ShaoDe-HD2-Stratagem-Tool/0.1.0';
// 网络超时：raw 下载无响应时中止（避免 UI 长时间停留在“检查中”）
const FETCH_TIMEOUT_MS = 20000;
// 诊断日志：默认关闭，设置环境变量 HD2_DEBUG=1 开启（与 main/hooks 一致，避免 app.log 噪声）
const DEBUG = !!process.env.HD2_DEBUG;

// 主进程 fetch：优先 Electron net.fetch（Chromium 网络栈，自动走系统代理），
// 纯 Node 环境（测试/脚本）回退全局 fetch。
function getFetch() {
  try {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
  } catch { /* 非 Electron 环境 */ }
  return globalThis.fetch;
}

function rawIndexUrl() {
  return `https://raw.githubusercontent.com/${REPO}/${BRANCH}/ui/index.html`;
}

function rawIconUrl(file) {
  return `https://raw.githubusercontent.com/${REPO}/${BRANCH}/ui/${encodeURIComponent(file)}`;
}

async function fetchText(url, { json = false } = {}) {
  const res = await getFetch()(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return json ? res.json() : res.text();
}

async function downloadFile(url, destPath) {
  const res = await getFetch()(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  return buf.length;
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * @param {object} opts
 * @param {string} opts.userDataDir   可写数据目录（app.getPath('userData')）
 * @param {Set<string>} opts.builtinIcons  内置图标文件名集合
 * @param {Function} [opts.onProgress] 阶段进度回调 ({stage, text, current?, total?})
 * @returns {Promise<{updated:boolean, count?:number, icons?:number, error?:string}>}
 */
async function syncData(opts) {
  const { userDataDir, builtinIcons, onProgress } = opts;
  const progress = (p) => { if (typeof onProgress === 'function') onProgress(p); };
  const dataDir = path.join(userDataDir, 'data');
  const iconsDir = path.join(dataDir, 'icons');
  const stateFile = path.join(dataDir, '.sync-state.json');

  let state = {};
  try {
    if (fs.existsSync(stateFile)) state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch { state = {}; }

  try {
    // 1. 下载 index.html 并计算内容 hash
    progress({ stage: 'check', text: '正在检查原版仓库更新…' });
    const html = await fetchText(rawIndexUrl());
    const hash = crypto.createHash('sha256').update(html).digest('hex');
    if (state.hash === hash) return { updated: false };

    // 2. 解析战备库
    progress({ stage: 'parse', text: '发现新数据，正在解析战备…' });
    const db = parseStratagemDB(html);

    // 3. 增量补齐图标（先计算缺失清单用于进度展示）
    const localIcons = new Set(listFiles(iconsDir));
    const missingIcons = db.filter((e) => e.icon && !builtinIcons.has(e.icon) && !localIcons.has(e.icon));
    let icons = 0;
    for (const entry of missingIcons) {
      progress({ stage: 'icons', current: icons, total: missingIcons.length, text: `同步图标 ${icons + 1}/${missingIcons.length}…` });
      try {
        await downloadFile(rawIconUrl(entry.icon), path.join(iconsDir, entry.icon));
        localIcons.add(entry.icon);
        icons++;
      } catch (err) {
        if (DEBUG) console.warn(`[data-sync] 图标下载失败 ${entry.icon}: ${err.message}`);
      }
    }

    // 4. 落盘（先写状态，数据文件写失败时保留旧 hash 下次重试）
    progress({ stage: 'save', text: '写入本地数据…' });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'stratagems.json'), JSON.stringify(db, null, 2), 'utf8');
    state = { hash, updatedAt: new Date().toISOString(), count: db.length };
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');

    if (DEBUG) console.log(`[data-sync] 更新完成: ${db.length} 条战备, 新增图标 ${icons} 个`);
    return { updated: true, count: db.length, icons };
  } catch (err) {
    if (DEBUG) console.warn(`[data-sync] 检查更新失败（保留本地快照）: ${err.message}`);
    return { updated: false, error: err.message };
  }
}

module.exports = { syncData, rawIndexUrl, rawIconUrl };

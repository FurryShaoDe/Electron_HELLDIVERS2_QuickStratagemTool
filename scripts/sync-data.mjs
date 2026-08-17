#!/usr/bin/env node
/**
 * 联网同步原版仓库（Oxygen7/HELLDIVERS2_QuickStratagemTool）数据快照：
 *   - data/stratagems.json   defaultStratagemDB 数组（id/grp/name/aliases/ocr/seq/icon）
 *   - data/defaults.json     默认游戏设置（呼出战备栏键/方向键映射/延迟/悬浮窗默认值）
 *   - data/icons/*.svg       战备图标（本地已有跳过，缺失的联网下载）
 *
 * 完全脱离本地原版仓库：数据源为 raw.githubusercontent.com（与运行时 data-sync 同一来源）。
 * 用法：node scripts/sync-data.mjs   （需能访问 raw.githubusercontent.com，国内网络请开代理）
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { fetch, ProxyAgent } from 'undici';

const require = createRequire(import.meta.url);
const { parseStratagemDB, parseGameSettings } = require('../src/parse-upstream.js');
const { rawIndexUrl, rawIconUrl } = require('../src/data-sync.js');
const { EXTRA_ICONS } = require('../src/constants.js');

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const FETCH_TIMEOUT_MS = 20000;
// 镜像回退：raw.githubusercontent.com 被限流/超时后自动切换（直连失败才用镜像，保留原方案）
const RAW_MIRROR = 'https://ghproxy.net/';

function mirrorUrl(rawUrl) {
  return `${RAW_MIRROR}${rawUrl}`;
}

// 代理检测：环境变量优先（HTTPS_PROXY 等），其次 Windows 系统代理（注册表 Internet Settings）。
// Node 全局 fetch 不自动走系统代理（浏览器/Electron 会），必须显式指定 dispatcher。
function detectProxy() {
  const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (env) return env;
  try {
    // reg query 一次只能查一个值，分两次
    const q = (v) => execSync(
      `reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ${v}`,
      { encoding: 'utf8', windowsHide: true }
    );
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(q('ProxyEnable'));
    const server = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(q('ProxyServer'));
    if (enabled && server && parseInt(enabled[1], 16) === 1 && server[1]) {
      const parts = server[1].split(';').map((p) => p.trim());
      const pick = parts.find((p) => /^https?=/i.test(p)) || parts.find((p) => !p.includes('='));
      if (pick) return `http://${pick.replace(/^https?=/i, '').replace(/^https?:\/\//, '')}`;
    }
  } catch { /* 无注册表访问权限等场景忽略 */ }
  return null;
}

const proxyUrl = detectProxy();
let dispatcher;
try {
  // 必须用 undici 包自己的 fetch + ProxyAgent（Node 内置 undici 与 npm undici 实例不兼容）
  if (proxyUrl) dispatcher = new ProxyAgent(proxyUrl);
} catch (err) {
  console.warn(`[sync-data] 代理初始化失败（忽略，直连）: ${err.message}`);
}
if (proxyUrl) console.log(`[sync-data] 使用代理: ${proxyUrl}`);

async function fetchText(url) {
  const doFetch = async (u, useDispatcher = true) => {
    const headers = { 'User-Agent': 'ShaoDe-HD2-Stratagem-Tool/sync-data' };
    if (process.env.GITHUB_TOKEN) {
      headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
      headers['Accept'] = 'application/vnd.github.v3.raw';
    }
    const res = await fetch(u, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      dispatcher: useDispatcher ? dispatcher : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${u}`);
    return res.text();
  };
  // 策略1：直连（走代理），最多重试 3 次（429 限流通常是临时的）
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await doFetch(url);
    } catch (err) {
      if (attempt < 2) {
        const delay = (attempt + 1) * 3000;
        console.warn(`[sync-data] 第 ${attempt + 1} 次失败 (${err.message})，${delay / 1000}s 后重试…`);
        await new Promise((r) => setTimeout(r, delay));
      } else {
        console.warn(`[sync-data] 直连 3 次均失败，切换镜像 ghproxy.net 重试…`);
      }
    }
  }
  // 策略2：镜像（同样走代理，但通过 ghproxy 中转避免直连 GitHub 限流）
  return doFetch(mirrorUrl(url), true);
}

async function downloadTo(url, destPath) {
  const doDownload = async (u, useDispatcher = true) => {
    const headers = { 'User-Agent': 'ShaoDe-HD2-Stratagem-Tool/sync-data' };
    if (process.env.GITHUB_TOKEN) {
      headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
      headers['Accept'] = 'application/vnd.github.v3.raw';
    }
    const res = await fetch(u, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      dispatcher: useDispatcher ? dispatcher : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${u}`);
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(destPath, buf);
    return buf.length;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await doDownload(url);
    } catch (err) {
      if (attempt < 2) {
        const delay = (attempt + 1) * 3000;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  console.warn(`[sync-data] 图标下载失败，切换镜像重试: ${destPath}`);
  return doDownload(mirrorUrl(url), true);
}

// 限流并发下载（默认 8 路，避免一次性全开）
async function downloadAll(items, concurrency = 8) {
  let done = 0;
  const queue = [...items];
  async function worker() {
    while (queue.length) {
      const { url, dest } = queue.shift();
      try {
        await downloadTo(url, dest);
        done++;
      } catch (err) {
        console.warn(`[sync-data] 图标下载失败 ${dest}: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return done;
}

async function main() {
  // 1. 联网下载 index.html 并解析
  const html = await fetchText(rawIndexUrl());
  const cleanDB = parseStratagemDB(html);
  const settings = parseGameSettings(html);

  const defaults = {
    version: 1,
    game: {
      menuKey: settings.menuKey || 'ControlLeft',
      menuMode: settings.menuMode || 'hold',
      directionOnly: !!settings.directionOnly,
      upKey: settings.upKey || 'KeyW',
      downKey: settings.downKey || 'KeyS',
      leftKey: settings.leftKey || 'KeyA',
      rightKey: settings.rightKey || 'KeyD',
      menuOpenDelay: settings.menuOpenDelay ?? 100,
      pressDelay: settings.pressDelay ?? 10,
      intervalDelay: settings.intervalDelay ?? 10,
      slotCount: settings.slotCount ?? 10,
      // 投掷键/游戏门控为本工具扩展功能，上游无此配置，固定默认值
      throwKey: 'MouseLeft',
      onlyWhenGameRunning: false,
    },
    overlay: {
      opacity: settings.ovOpacity ?? 100,
      lockedOpacity: 50,
      width: settings.ovWidth ?? 300,
      height: settings.ovHeight ?? 550,
      style: settings.ovStyle || 'text',
      execKey: settings.ovExec || 'MouseMiddle',
      contactKey: null,
      wheelSelect: false,
      position: null,
    },
    presets: [],
    recent: [],
    hotkeys: [],
    schema: {
      seqChars: ['W', 'A', 'S', 'D'],
      note: 'seq 使用 W/A/S/D（键盘物理键），发送时按游戏方向键映射换算',
    },
  };

  // 2. 图标：战备图标清单 + UI 固定清单；本地已有跳过，缺失联网下载
  const iconDst = join(ROOT, 'data', 'icons');
  mkdirSync(iconDst, { recursive: true });
  const wanted = new Set(cleanDB.map((e) => e.icon).filter(Boolean));
  EXTRA_ICONS.forEach((f) => wanted.add(f));
  const missing = [...wanted].filter((f) => !existsSync(join(iconDst, f)));
  let downloaded = 0;
  if (missing.length > 0) {
    console.log(`[sync-data] 本地已有 ${wanted.size - missing.length}/${wanted.size} 个图标，下载缺失 ${missing.length} 个…`);
    downloaded = await downloadAll(missing.map((f) => ({ url: rawIconUrl(f), dest: join(iconDst, f) })));
  }

  // 3. 落盘
  const dataDir = join(ROOT, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'stratagems.json'), JSON.stringify(cleanDB, null, 2), 'utf8');
  writeFileSync(join(dataDir, 'defaults.json'), JSON.stringify(defaults, null, 2), 'utf8');

  // 4. 校验：每个条目引用的图标必须存在于 icons/
  const stillMissing = cleanDB
    .filter((e) => e.icon && !existsSync(join(iconDst, e.icon)))
    .map((e) => `${e.id} -> ${e.icon}`);

  console.log(`[sync-data] 战备条目: ${cleanDB.length}`);
  console.log(`[sync-data] SVG 图标: 已有 ${wanted.size - missing.length}，本次下载 ${downloaded}（共 ${wanted.size}）`);
  console.log(`[sync-data] 分组: ${[...new Set(cleanDB.map((e) => e.grp))].join(', ')}`);
  console.log(`[sync-data] 默认设置: menuKey=${defaults.game.menuKey} menuMode=${defaults.game.menuMode}`);
  if (stillMissing.length) {
    console.warn(`[sync-data] 警告：以下条目图标缺失（${stillMissing.length}）：`);
    stillMissing.forEach((m) => console.warn(`  - ${m}`));
  } else {
    console.log('[sync-data] 图标引用校验：全部通过');
  }
  console.log('[sync-data] 完成 -> data/stratagems.json, data/defaults.json, data/icons/');
}

main().catch((err) => {
  console.error(`[sync-data] 同步失败: ${err.message}`);
  console.error('[sync-data] 需要能访问 raw.githubusercontent.com（国内网络请开代理/VPN）');
  process.exit(1);
});

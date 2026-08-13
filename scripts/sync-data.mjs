#!/usr/bin/env node
/**
 * 从本地原版仓库（Oxygen7/HELLDIVERS2_QuickStratagemTool）提取数据快照：
 *   - data/stratagems.json   defaultStratagemDB 数组（id/grp/name/aliases/ocr/seq/icon）
 *   - data/defaults.json     默认游戏设置（呼出战备栏键/方向键映射/延迟/悬浮窗默认值）
 *   - data/icons/*.svg       战备图标 + 方向键帽（Up/Down/Left/Right）
 *
 * 用法：node scripts/sync-data.mjs [原版仓库路径]
 * 可通过环境变量 UPSTREAM_REPO 覆盖仓库路径。
 */
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseStratagemDB, parseGameSettings } = require('../src/parse-upstream.js');

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const upstream = process.env.UPSTREAM_REPO || process.argv[2] || 'C:/Users/ShaoDe/Desktop/Github_Project/HELLDIVERS2_QuickStratagemTool';
const upstreamUi = join(upstream, 'ui');
const indexHtml = join(upstreamUi, 'index.html');

function main() {
  if (!existsSync(indexHtml)) {
    console.error(`[sync-data] 找不到原版仓库 ui/index.html: ${indexHtml}`);
    console.error('[sync-data] 请先 clone 原版仓库到默认路径，或用 UPSTREAM_REPO 环境变量指定路径：');
    console.error('[sync-data]   git clone https://github.com/Ooxygen7/HELLDIVERS2_QuickStratagemTool.git <路径>');
    console.error('[sync-data]   $env:UPSTREAM_REPO="<路径>"; npm run sync-data');
    process.exit(1);
  }
  const html = readFileSync(indexHtml, 'utf8');

  // 1. 提取 defaultStratagemDB 数组字面量并求值
  const cleanDB = parseStratagemDB(html);

  // 2. 提取 gameSettings 默认值（对象字面量里引用了 DEFAULT_SLOT_COUNT）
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

  // 3. 复制 SVG 图标（战备图标 + 方向键帽）及应用图标（托盘/打包用）
  const iconSrc = upstreamUi;
  const iconDst = join(ROOT, 'data', 'icons');
  mkdirSync(iconDst, { recursive: true });
  let copied = 0;
  for (const f of readdirSync(iconSrc)) {
    if (f.endsWith('.svg')) {
      copyFileSync(join(iconSrc, f), join(iconDst, f));
      copied++;
    }
  }
  for (const f of ['icon.ico', 'icon.png']) {
    if (existsSync(join(iconSrc, f))) {
      copyFileSync(join(iconSrc, f), join(iconDst, f));
      copied++;
    }
  }

  // 4. 落盘
  const dataDir = join(ROOT, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'stratagems.json'), JSON.stringify(cleanDB, null, 2), 'utf8');
  writeFileSync(join(dataDir, 'defaults.json'), JSON.stringify(defaults, null, 2), 'utf8');

  // 5. 校验：每个条目引用的图标必须存在于 icons/
  const missing = cleanDB
    .filter((e) => !statSync(join(iconDst, e.icon), { throwIfNoEntry: false }))
    .map((e) => e.id + ' -> ' + e.icon);

  console.log(`[sync-data] 战备条目: ${cleanDB.length}`);
  console.log(`[sync-data] SVG 图标: ${copied}`);
  console.log(`[sync-data] 分组: ${[...new Set(cleanDB.map((e) => e.grp))].join(', ')}`);
  console.log(`[sync-data] 默认设置: menuKey=${defaults.game.menuKey} menuMode=${defaults.game.menuMode}`);
  if (missing.length) {
    console.warn(`[sync-data] 警告：以下条目图标缺失（${missing.length}）：`);
    missing.forEach((m) => console.warn(`  - ${m}`));
  } else {
    console.log('[sync-data] 图标引用校验：全部通过');
  }
  console.log('[sync-data] 完成 -> data/stratagems.json, data/defaults.json, data/icons/');
}

main();

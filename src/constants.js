'use strict';
/**
 * 共享常量。
 *
 * EXTRA_ICONS：非战备图标的固定清单（UI 方向键帽 + 应用图标）。
 *  - scripts/sync-data.mjs 用全量清单联网补齐缺失图标；
 *  - src/main.js 渲染层图标只取其中子集（icon.ico 仅托盘/安装包用，渲染层用 icon.png）。
 * 单一来源，避免两处清单漂移。
 */
const EXTRA_ICONS = ['Up.svg', 'Down.svg', 'Left.svg', 'Right.svg', 'icon.ico', 'icon.png'];

module.exports = { EXTRA_ICONS };

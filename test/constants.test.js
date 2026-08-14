'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EXTRA_ICONS } = require('../src/constants');

test('EXTRA_ICONS：单一来源清单完整（sync-data 全量下载、main 取子集）', () => {
  assert.deepEqual(EXTRA_ICONS, ['Up.svg', 'Down.svg', 'Left.svg', 'Right.svg', 'icon.ico', 'icon.png']);
  // main.js 渲染层子集 = 全量去掉 icon.ico（仅托盘/安装包用）
  const rendererSubset = EXTRA_ICONS.filter((f) => f !== 'icon.ico');
  assert.deepEqual(rendererSubset, ['Up.svg', 'Down.svg', 'Left.svg', 'Right.svg', 'icon.png']);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ConfigStore, deepMerge } = require('../src/config');

test('deepMerge：嵌套对象深合并', () => {
  const out = deepMerge({ a: 1, b: { c: 2 } }, { b: { d: 3 } });
  assert.deepEqual(out, { a: 1, b: { c: 2, d: 3 } });
});

test('deepMerge：数组整体替换（不按索引合并）', () => {
  assert.deepEqual(deepMerge({ a: [1, 2] }, { a: [3] }), { a: [3] });
});

test('deepMerge：标量与 null 语义', () => {
  // deepMerge 返回合并后的对象（顶层标量覆盖也包在对象里返回）
  assert.deepEqual(deepMerge({ a: 1 }, { a: 2 }), { a: 2 });
  // null 覆盖 = 保留原值（`override ?? base`：null 与 undefined 都视为“未提供”）
  assert.deepEqual(deepMerge({ a: 1 }, { a: null }), { a: 1 });
  assert.equal(deepMerge({ a: 1 }, {}).a, 1);
  assert.equal(deepMerge(null, null), null);
});

test('ConfigStore：加载默认值 -> set 持久化 -> 重载合并', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd2cfg-'));
  try {
    const file = path.join(dir, 'config.json');
    const defaults = { game: { slotCount: 10, menuKey: 'ControlLeft' }, hotkeys: [] };
    const store = new ConfigStore(file, defaults);
    store.load();
    store.set({ game: { slotCount: 14 } });
    assert.equal(store.data.game.slotCount, 14);
    assert.equal(store.data.game.menuKey, 'ControlLeft'); // 未覆盖字段保留默认值

    const reloaded = new ConfigStore(file, defaults);
    reloaded.load();
    assert.equal(reloaded.data.game.slotCount, 14);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigStore：reset 回到默认值并持久化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd2cfg-'));
  try {
    const file = path.join(dir, 'config.json');
    const defaults = { game: { slotCount: 10 } };
    const store = new ConfigStore(file, defaults);
    store.load();
    store.set({ game: { slotCount: 14 } });
    store.reset();
    assert.equal(store.data.game.slotCount, 10);
    const reloaded = new ConfigStore(file, defaults);
    reloaded.load();
    assert.equal(reloaded.data.game.slotCount, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigStore：损坏的配置文件回退默认值不抛错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd2cfg-'));
  try {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, '{ not json !!!', 'utf8');
    const store = new ConfigStore(file, { game: { slotCount: 10 } });
    store.load();
    assert.equal(store.data.game.slotCount, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

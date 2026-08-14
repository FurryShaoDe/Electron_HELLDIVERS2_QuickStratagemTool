'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLiteral, extractLiteral, parseStratagemDB, parseGameSettings } = require('../src/parse-upstream');

// 最小上游样本：与 ui/index.html 的声明形式一致（含稀疏空槽、尾逗号、DEFAULT_SLOT_COUNT 标识符）
const SAMPLE_HTML = `<!DOCTYPE html>
<script>
const defaultStratagemDB = [
  { id: 'wpn_mg', grp: 'support', name: { zh: 'MG-43 机枪', en: 'MG-43 Machine Gun' }, aliases: ['机枪'], ocr: ['机枪'], seq: ['S','A','S','W','D'], icon: 'Machine_Gun.svg' },
  ,
  { id: 'orb_precision', grp: 'orbital', name: { zh: '轨道精准攻击', en: 'Orbital Precision Strike' }, aliases: [], ocr: [], seq: ['D','D','W'], icon: 'Orbital.svg' },
];
let gameSettings = {
  menuKey: 'ControlLeft',
  menuMode: 'hold',
  directionOnly: false,
  upKey: 'KeyW', downKey: 'KeyS', leftKey: 'KeyA', rightKey: 'KeyD',
  menuOpenDelay: 100,
  pressDelay: 10,
  intervalDelay: 10,
  slotCount: DEFAULT_SLOT_COUNT,
};
</script>`;

test('parseStratagemDB：解析、跳过稀疏空槽、清洗空数组', () => {
  const db = parseStratagemDB(SAMPLE_HTML);
  assert.equal(db.length, 2);
  assert.equal(db[0].id, 'wpn_mg');
  assert.deepEqual(db[0].seq, ['S', 'A', 'S', 'W', 'D']);
  assert.deepEqual(db[0].aliases, ['机枪']);
  assert.equal(db[1].id, 'orb_precision');
  assert.deepEqual(db[1].aliases, []);
});

test('parseGameSettings：白名单标识符 DEFAULT_SLOT_COUNT 生效', () => {
  const s = parseGameSettings(SAMPLE_HTML);
  assert.equal(s.menuKey, 'ControlLeft');
  assert.equal(s.slotCount, 10);
});

test('extractLiteral：容忍 CRLF 行尾与缩进', () => {
  const text = extractLiteral(SAMPLE_HTML, 'const defaultStratagemDB = [', /\r?\n[ \t]*\];/, 't');
  assert.ok(text.includes("'wpn_mg'"));
});

test('parseLiteral：白名单字面量可解析', () => {
  assert.deepEqual(parseLiteral("'x', 1, true, null"), ['x', 1, true, null]);
  assert.deepEqual(parseLiteral("a: 1, b: 's'", { fields: true }), { a: 1, b: 's' });
  assert.deepEqual(
    parseLiteral('n: DEFAULT_SLOT_COUNT', { fields: true, identifiers: { DEFAULT_SLOT_COUNT: 10 } }),
    { n: 10 }
  );
});

test('parseLiteral：拒绝可执行代码（供应链投毒防护）', () => {
  // 函数调用 / 运算符 / 注释 / 标识符引用一律抛错，绝不执行
  assert.throws(() => parseLiteral('alert(1)'));
  assert.throws(() => parseLiteral('1 + 2'));
  assert.throws(() => parseLiteral("'a' + 'b'"));
  assert.throws(() => parseLiteral('someGlobal'));
  assert.throws(() => parseLiteral("'unclosed"));
});

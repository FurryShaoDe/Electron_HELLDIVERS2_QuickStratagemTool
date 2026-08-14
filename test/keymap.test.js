'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const keymap = require('../src/keymap');

test('keyNameToScanCode：普通键 scancode', () => {
  assert.equal(keymap.keyNameToScanCode('KeyA'), 0x1E);
  assert.equal(keymap.keyNameToScanCode('KeyW'), 0x11);
  assert.equal(keymap.keyNameToScanCode('Digit1'), 0x02);
  assert.equal(keymap.keyNameToScanCode('Enter'), 0x1C);
  assert.equal(keymap.keyNameToScanCode('Space'), 0x39);
});

test('keyNameToScanCode：扩展键带 0xE000 前缀', () => {
  assert.equal(keymap.keyNameToScanCode('ArrowUp'), 0xE048);
  assert.equal(keymap.keyNameToScanCode('ControlRight'), 0xE01D);
  assert.equal(keymap.keyNameToScanCode('MetaLeft'), 0xE05B);
});

test('keyNameToScanCode：未知键名返回 undefined', () => {
  assert.equal(keymap.keyNameToScanCode('NotAKey'), undefined);
});

test('isKeyboardKey / isMouseKey 分类', () => {
  assert.equal(keymap.isKeyboardKey('KeyZ'), true);
  assert.equal(keymap.isKeyboardKey('MouseMiddle'), false);
  assert.equal(keymap.isMouseKey('MouseMiddle'), true);
  assert.equal(keymap.isMouseKey('WheelUp'), true);
  assert.equal(keymap.isMouseKey('KeyZ'), false);
});

test('MOUSE_KEYS：键名 -> 鼠标事件 kind', () => {
  assert.equal(keymap.MOUSE_KEYS.MouseLeft, 'left');
  assert.equal(keymap.MOUSE_KEYS.MouseRight, 'right');
  assert.equal(keymap.MOUSE_KEYS.MouseMiddle, 'middle');
  assert.equal(keymap.MOUSE_KEYS.MouseSide1, 'side1');
  assert.equal(keymap.MOUSE_KEYS.MouseSide2, 'side2');
});

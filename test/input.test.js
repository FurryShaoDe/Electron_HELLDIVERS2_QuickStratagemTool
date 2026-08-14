'use strict';
/**
 * 宏执行器单测：通过 input._setPrimitives 注入记录器替换发送原语，
 * 在纯 Node 环境验证 runMacro 的完整时序（呼出/序列/投掷/取消恢复），
 * 不真正注入任何按键。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const input = require('../src/input');

// 记录器：记录所有发送原语调用。
// hang=false（默认）：sleep 立即放行，验证成功路径时序；
// hang=true：sleep 挂起直到手动 flush，用于取消/重触发路径的定点控制。
function makeRecorder(opts = {}) {
  const hang = !!opts.hang;
  const events = [];
  let pendingResolvers = [];
  const prims = {
    keyDown: (n) => events.push(['down', n]),
    keyUp: (n) => events.push(['up', n]),
    mouseButtonEvent: (kind, up) => events.push([up ? 'mup' : 'mdown', kind]),
    mouseWheel: () => events.push(['wheel']),
    sleep: (ms) => {
      events.push(['sleep', ms]);
      return new Promise((resolve) => {
        if (hang) pendingResolvers.push(resolve);
        else resolve();
      });
    },
  };
  return {
    events,
    prims,
    // 放行当前所有挂起的 sleep（按调用顺序）
    flush: () => pendingResolvers.splice(0).forEach((r) => r()),
    pendingCount: () => pendingResolvers.length,
  };
}

// 每个测试前安装 no-op 原语兜底（防止测试泄漏真实 SendInput）
test.beforeEach(() => {
  input._setPrimitives({
    keyDown: () => {},
    keyUp: () => {},
    mouseButtonEvent: () => {},
    mouseWheel: () => {},
    sleep: async () => {},
  });
});

// 让步：让被放行的宏在微任务中推进到下一个 sleep 挂起点
const tick = () => new Promise((r) => setImmediate(r));
// 放行 n 次挂起 sleep，每次放行后让步等待宏推进
async function flushAndTick(rec, n = 1) {
  for (let i = 0; i < n; i++) {
    rec.flush();
    await tick();
  }
}

function basePayload(overrides = {}) {
  return {
    menuKey: 'ControlLeft',
    menuMode: 'hold',
    directionOnly: false,
    sequence: ['KeyW', 'KeyA'],
    menuOpenDelay: 100,
    pressDelay: 10,
    intervalDelay: 20,
    ...overrides,
  };
}

test('hold 模式：呼出->序列->松开->投掷完整时序', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  const result = await input.runMacro(basePayload({ throwKey: 'MouseLeft' }));
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(rec.events, [
    ['down', 'ControlLeft'], ['sleep', 100],
    ['down', 'KeyW'], ['sleep', 10], ['up', 'KeyW'], ['sleep', 20],
    ['down', 'KeyA'], ['sleep', 10], ['up', 'KeyA'], ['sleep', 20],
    ['up', 'ControlLeft'],
    // 投掷：等 menuOpenDelay（出球）-> 点击左键（保持 max(pressDelay,100)）
    ['sleep', 100],
    ['mdown', 'left'], ['sleep', 100], ['mup', 'left'], ['sleep', 20],
  ]);
});

test('tap 模式：点按呼出，结尾不再按菜单键', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  const result = await input.runMacro(basePayload({ menuMode: 'tap' }));
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(rec.events, [
    ['down', 'ControlLeft'], ['sleep', 10], ['up', 'ControlLeft'], ['sleep', 100],
    ['down', 'KeyW'], ['sleep', 10], ['up', 'KeyW'], ['sleep', 20],
    ['down', 'KeyA'], ['sleep', 10], ['up', 'KeyA'], ['sleep', 20],
  ]);
});

test('tap + 投掷：序列后直接点击投掷键（无菜单键结尾）', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  await input.runMacro(basePayload({ menuMode: 'tap', throwKey: 'MouseRight' }));
  assert.deepEqual(rec.events.slice(-4), [
    ['mdown', 'right'], ['sleep', 100], ['mup', 'right'], ['sleep', 20],
  ]);
});

test('directionOnly：不按呼出键，仅序列（+投掷）', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  await input.runMacro(basePayload({ directionOnly: true, throwKey: 'MouseMiddle' }));
  assert.deepEqual(rec.events, [
    ['down', 'KeyW'], ['sleep', 10], ['up', 'KeyW'], ['sleep', 20],
    ['down', 'KeyA'], ['sleep', 10], ['up', 'KeyA'], ['sleep', 20],
    ['sleep', 100],
    ['mdown', 'middle'], ['sleep', 100], ['mup', 'middle'], ['sleep', 20],
  ]);
});

test('无投掷键：序列后仅松开呼出键，无鼠标事件', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  await input.runMacro(basePayload());
  assert.deepEqual(rec.events.slice(-3), [
    ['up', 'KeyA'], ['sleep', 20], ['up', 'ControlLeft'],
  ]);
  assert.equal(rec.events.some((e) => e[0] === 'mdown' || e[0] === 'mup'), false);
});

test('onStep：每步回调（投掷步 index = sequence.length）', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  const steps = [];
  await input.runMacro(basePayload({
    throwKey: 'MouseLeft',
    onStep: (i, c) => steps.push([i, c]),
  }));
  assert.deepEqual(steps, [[0, 'KeyW'], [1, 'KeyA'], [2, 'MouseLeft']]);
});

test('空序列直接拒绝，无任何按键事件', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  const result = await input.runMacro(basePayload({ sequence: [] }));
  assert.deepEqual(result, { ok: false, reason: 'EMPTY_SEQUENCE' });
  assert.equal(rec.events.length, 0);
});

test('总时长超限拒绝（含投掷步时长）', async () => {
  const rec = makeRecorder();
  input._setPrimitives(rec.prims);
  const result = await input.runMacro(basePayload({
    menuOpenDelay: 60000, pressDelay: 60000, intervalDelay: 60000,
    sequence: ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyW', 'KeyA', 'KeyS', 'KeyD'],
  }));
  assert.deepEqual(result, { ok: false, reason: 'TOO_LONG' });
  assert.equal(rec.events.length, 0);
});

test('宏运行中再次触发：取消当前宏并返回 CANCELLED_BY_RETRIGGER', async () => {
  const rec = makeRecorder({ hang: true });
  input._setPrimitives(rec.prims);
  const first = input.runMacro(basePayload());
  assert.ok(rec.pendingCount() >= 1, '第一个宏应挂起在 sleep');
  const second = await input.runMacro(basePayload());
  assert.deepEqual(second, { ok: false, reason: 'CANCELLED_BY_RETRIGGER' });
  await flushAndTick(rec);
  assert.deepEqual(await first, { ok: false, reason: 'CANCELLED' });
  // 取消时恢复按住的呼出键
  assert.ok(rec.events.some((e) => e[0] === 'up' && e[1] === 'ControlLeft'));
});

test('cancelMacro：取消进行中的宏并恢复按键', async () => {
  const rec = makeRecorder({ hang: true });
  input._setPrimitives(rec.prims);
  const p = input.runMacro(basePayload());
  input.cancelMacro();
  await flushAndTick(rec);
  assert.deepEqual(await p, { ok: false, reason: 'CANCELLED' });
  assert.ok(rec.events.some((e) => e[0] === 'up' && e[1] === 'ControlLeft'));
});

test('序列中途取消：恢复按住的序列键与呼出键', async () => {
  const rec = makeRecorder({ hang: true });
  input._setPrimitives(rec.prims);
  const p = input.runMacro(basePayload());
  await flushAndTick(rec); // 放行 menuOpenDelay，停在第一个按键的 press sleep
  assert.equal(rec.pendingCount(), 1);
  input.cancelMacro();
  await flushAndTick(rec);
  assert.deepEqual(await p, { ok: false, reason: 'CANCELLED' });
  assert.ok(rec.events.some((e) => e[0] === 'up' && e[1] === 'KeyW'));
  assert.ok(rec.events.some((e) => e[0] === 'up' && e[1] === 'ControlLeft'));
});

test('投掷中取消：恢复按住的投掷键', async () => {
  const rec = makeRecorder({ hang: true });
  input._setPrimitives(rec.prims);
  const p = input.runMacro(basePayload({ throwKey: 'MouseLeft' }));
  // 依次放行：菜单等待、KeyW 按下/间隔、KeyA 按下/间隔、投掷前等待
  // -> 停在投掷键 press sleep（此时投掷键已按下）
  await flushAndTick(rec, 5);
  await flushAndTick(rec); // 放行投掷前等待
  assert.equal(rec.pendingCount(), 1);
  input.cancelMacro();
  await flushAndTick(rec);
  assert.deepEqual(await p, { ok: false, reason: 'CANCELLED' });
  assert.ok(rec.events.some((e) => e[0] === 'mup' && e[1] === 'left'));
  assert.ok(rec.events.some((e) => e[0] === 'up' && e[1] === 'ControlLeft'));
});

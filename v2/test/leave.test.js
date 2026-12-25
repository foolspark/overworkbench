// leave.js（#104 先退場再移除）：用假元素驗證移除時機、逾時保險、減少動態、重複呼叫。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { leave } from '../web/js/leave.js';
import { leaveDeadline } from '../web/js/motion-map.js';

function fakeEl() {
  const ls = {};
  const el = {
    dataset: {}, inert: false, removed: 0, classes: new Set(),
    classList: { add: (c) => el.classes.add(c) },
    addEventListener: (t, f) => { ls[t] = f; }, removeEventListener: (t) => { delete ls[t]; },
    remove: () => { el.removed++; }, fire: (t, target = el) => ls[t]?.({ target }),
  };
  return el;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('減少動態：同步移除，不等 animationend', async () => {
  const el = fakeEl();
  const p = leave(el, 'slow', { reduced: true });
  assert.equal(el.removed, 1);
  await p;
});

test('一般：加 leaving／inert，animationend（自己的）才移除，且只移除一次', async () => {
  const el = fakeEl();
  const p = leave(el, 'slow', { reduced: false });
  assert.ok(el.classes.has('leaving') && el.inert === true && el.removed === 0);
  el.fire('animationend', { other: 1 }); // 子元素冒泡上來的不算
  assert.equal(el.removed, 0);
  el.fire('animationend');
  await p;
  assert.equal(el.removed, 1);
  leave(el, 'slow', { reduced: false }); // 重複呼叫不再處理
  await sleep(leaveDeadline('slow') + 40);
  assert.equal(el.removed, 1);
});

test('逾時保險：animationend 沒來也會在 deadline 內移除', async () => {
  const el = fakeEl();
  const t0 = Date.now();
  await leave(el, 'fast', { reduced: false });
  assert.equal(el.removed, 1);
  assert.ok(Date.now() - t0 >= leaveDeadline('fast') - 5);
});

test('守門：layer.js／util.js 不直接 remove 圖層、選單、toast（要走 leave）', () => {
  const layer = fs.readFileSync(new URL('../web/js/ui/layer.js', import.meta.url), 'utf8');
  const util = fs.readFileSync(new URL('../web/js/util.js', import.meta.url), 'utf8');
  assert.ok(!/layer\.remove\(\)|openMenu\.remove\(\)/.test(layer));
  assert.ok(!/setTimeout\(\(\) => t\.remove\(\)/.test(util));
  assert.match(layer, /leave\(layer, 'slow'\)/);
});

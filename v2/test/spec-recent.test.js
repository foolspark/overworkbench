// T-008 R2／R3：最近專案的純邏輯（core/spec/recent.js）——送出時加入、移除、釘選、取消釘選；回傳給 setPrefs 的 patch
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { touch, remove, pin, unpin, act, LIMIT } from '../core/spec/recent.js';

// 路徑用本機格式（Windows 是 C:\…、macOS 是 /…），CI 兩邊都跑；「小寫＋結尾分隔符號」版本用來驗正規化比對
const D = (s) => path.resolve('/', s);
const low = (s) => D(s).toLowerCase() + path.sep;
const R = (n) => Array.from({ length: n }, (_, i) => D(`R${i + 1}`));
const [A, B, C, N, P, P1, P2, X, Y, Z] = ['A', 'B', 'C', 'N', 'P', 'P1', 'P2', 'Proj/X', 'Y', 'Z'].map(D);

test('touch：放最前、去重（不分大小寫、忽略結尾斜線）、最多 8 筆', () => {
  assert.equal(LIMIT, 8);
  assert.deepEqual(touch({ recentProjects: [A, low('B')] }, B).recentProjects, [B, A]);
  assert.deepEqual(touch({ recentProjects: R(8) }, N).recentProjects, [N, ...R(7)]);
  assert.deepEqual(touch({}, N).recentProjects, [N], '舊檔沒有 recentProjects');
});

test('touch：已釘選的專案不加進最近清單，兩個清單都不變', () => {
  const out = touch({ recentProjects: R(8), pinnedProjects: [P1, P2] }, low('P2'));
  assert.deepEqual(out.recentProjects, R(8));
  assert.ok(!('pinnedProjects' in out) || JSON.stringify(out.pinnedProjects) === JSON.stringify([P1, P2]));
});

test('remove：兩個清單裡正規化後相符的都拿掉；不在任何清單丟 400', () => {
  assert.deepEqual(remove({ recentProjects: [A, B, C] }, B), { recentProjects: [A, C], pinnedProjects: [] });
  assert.deepEqual(remove({ recentProjects: [low('Proj/X'), Y], pinnedProjects: [X] }, X), { recentProjects: [Y], pinnedProjects: [] });
  assert.throws(() => remove({ recentProjects: [A] }, Z), (e) => e.status === 400);
});

test('pin：移到釘選清單尾端、從最近清單拿掉；已釘選不變；不在清單丟 400', () => {
  assert.deepEqual(pin({ recentProjects: [A, B, C] }, B), { recentProjects: [A, C], pinnedProjects: [B] });
  assert.deepEqual(pin({ recentProjects: [A], pinnedProjects: [P] }, A).pinnedProjects, [P, A], '釘選順序照先後');
  assert.deepEqual(pin({ recentProjects: [], pinnedProjects: [P] }, low('P')), { recentProjects: [], pinnedProjects: [P] });
  assert.throws(() => pin({ recentProjects: [A] }, Z), (e) => e.status === 400);
});

test('unpin：放回最近清單最前面並維持 8 筆上限；不在清單丟 400', () => {
  const AH = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(D);
  assert.deepEqual(unpin({ recentProjects: AH, pinnedProjects: [P] }, P), { recentProjects: [P, ...AH.slice(0, 7)], pinnedProjects: [] });
  assert.throws(() => unpin({ recentProjects: [A] }, Z), (e) => e.status === 400);
});

test('GAP-10 unpin 收到在最近清單但沒釘選的 dir：兩個清單都不動', () => {
  assert.deepEqual(unpin({ recentProjects: [A, B], pinnedProjects: [P] }, B), { recentProjects: [A, B], pinnedProjects: [P] });
});

test('act：動作不合法或沒帶 dir 丟 400', () => {
  const p = { recentProjects: [A] };
  assert.throws(() => act(p, { dir: A, action: 'foo' }), (e) => e.status === 400);
  assert.throws(() => act(p, { action: 'remove' }), (e) => e.status === 400);
  assert.throws(() => act(p, { dir: 5, action: 'remove' }), (e) => e.status === 400);
  assert.deepEqual(act(p, { dir: A, action: 'remove' }).recentProjects, []);
});

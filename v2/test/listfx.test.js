// listfx-map.js（#106，spec #99）：分頁與對話清單項目的進出場判定。純邏輯，用假時鐘驗證
// 「只有資料真的新增／移除的那幾列才播、純畫面變化（收合、更多、排序、換位、重送同一份）不播、時間窗過了就清掉」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedIds, planRows, createFxClock, placeGhost } from '../web/js/listfx-map.js';

const rows = (...keys) => keys.map((k) => ({ key: k, id: k.split('|')[1] }));

test('第一次 render（沒有上一份資料）什麼都不算新增或移除', () => {
  const r = changedIds(null, ['a|recent', 'b|recent']);
  assert.deepEqual([...r.added], []);
  assert.deepEqual([...r.removed], []);
});

test('重送同一份資料、只換順序：沒有新增也沒有移除', () => {
  const r = changedIds(['a|recent', 'b|recent'], ['b|recent', 'a|recent']);
  assert.equal(r.added.size + r.removed.size, 0);
});

test('新增一筆、刪除一筆、歸檔一筆（狀態改變的 id 兩邊都有）', () => {
  const r = changedIds(['a|recent', 'b|recent', 'c|recent'], ['n|recent', 'a|recent', 'c|archived']);
  assert.deepEqual([...r.added].sort(), ['c', 'n']);
  assert.deepEqual([...r.removed].sort(), ['b', 'c']);
});

test('planRows：只有資料有變的 id 的新列進場、舊列退場；同 id 的最愛列不動', () => {
  const added = new Set(['n', 'c']), removed = new Set(['b', 'c']);
  const oldRows = rows('p:x|a', 'p:x|b', 'p:x|c', 'pinned|c');
  const newRows = rows('p:x|n', 'p:x|a', 'archived:x|c', 'pinned|c');
  assert.deepEqual(planRows({ added, removed, oldRows, newRows }), { enter: ['p:x|n', 'archived:x|c'], leave: ['p:x|b', 'p:x|c'] });
});

test('planRows：純畫面變化（收合、更多、排序換位）資料沒變就什麼都不播', () => {
  const none = new Set();
  const oldRows = rows('p:x|a', 'p:x|b', 'p:y|c');
  // 收合 x、展開「更多」多出 d、y 排到前面
  const newRows = rows('p:y|c', 'p:y|d');
  assert.deepEqual(planRows({ added: none, removed: none, oldRows, newRows }), { enter: [], leave: [] });
});

test('planRows：一次變動超過上限（整批換清單）就整批不播', () => {
  const ids = Array.from({ length: 11 }, (_, i) => 'n' + i);
  const r = planRows({ added: new Set(ids), removed: new Set(), oldRows: [], newRows: rows(...ids.map((i) => 'p:x|' + i)) });
  assert.deepEqual(r, { enter: [], leave: [] });
  const ok = planRows({ added: new Set(ids.slice(0, 10)), removed: new Set(), oldRows: [], newRows: rows(...ids.slice(0, 10).map((i) => 'p:x|' + i)) });
  assert.equal(ok.enter.length, 10, '10 列以內照播');
});

function clock() {
  let t = 1000;
  const fx = createFxClock({ now: () => t, enterMs: 160, leaveMs: 104 });
  return { fx, tick: (ms) => { t += ms; } };
}

test('進場：回傳經過的毫秒數（給負 animation-delay），過了時間窗回 null 並清掉', () => {
  const { fx, tick } = clock();
  assert.equal(fx.entering('a'), null);
  fx.enter('a');
  assert.equal(fx.entering('a'), 0);
  tick(100); assert.equal(fx.entering('a'), 100);
  tick(60); assert.equal(fx.entering('a'), null);
  tick(-60); assert.equal(fx.entering('a'), null, '過期後已清掉，不會再回來');
});

test('退場：ghosts 帶回 payload 與經過時間，過了時間窗就不再出現', () => {
  const { fx, tick } = clock();
  fx.leave('a', { tag: 1 });
  tick(50);
  assert.deepEqual(fx.ghosts(), [{ key: 'a', payload: { tag: 1 }, elapsed: 50 }]);
  tick(54);
  assert.deepEqual(fx.ghosts(), []);
});

test('退場中又進場（關了馬上回來）：取消退場；進場中退場：取消進場', () => {
  const { fx, tick } = clock();
  fx.leave('a', {}); tick(10); fx.enter('a');
  assert.deepEqual(fx.ghosts(), []);
  assert.equal(fx.entering('a'), 0);
  fx.leave('a', {});
  assert.equal(fx.entering('a'), null);
  assert.equal(fx.ghosts().length, 1);
  fx.drop('a');
  assert.equal(fx.ghosts().length, 0);
});

test('placeGhost：前一列之後 → 後一列之前 → 都不在回 null', () => {
  const has = (k) => k === 'b' || k === 'c';
  assert.deepEqual(placeGhost({ prev: 'b', next: 'c' }, has), { key: 'b', where: 'after' });
  assert.deepEqual(placeGhost({ prev: 'x', next: 'c' }, has), { key: 'c', where: 'before' });
  assert.equal(placeGhost({ prev: 'x', next: null }, has), null);
  assert.equal(placeGhost(null, has), null);
});

// 接線守門（#106）：進場只在使用者開分頁（ws:started 新建）時標記，ws:hello 接回的不播；關分頁先複製再移除；
// 拖出（detachTab）不留複本；合併的插入點不算退場中的複本；側欄比資料而不是比畫出來的列
test('tabs.js／sidebar.js 的接線：事件源頭標記、拖出不留複本、插入點排除複本、側欄比 S.convs', async () => {
  const fs = await import('node:fs');
  const tabs = fs.readFileSync(new URL('../web/js/tabs.js', import.meta.url), 'utf8');
  const fn = (name) => tabs.slice(tabs.indexOf(name), tabs.indexOf('\n}', tabs.indexOf(name)));
  assert.match(fn('export function closeTab('), /tabFx\.leave\(liveTabEl\(id\)\)[\s\S]*removeTab\(id\)/);
  assert.doesNotMatch(fn('function detachTab('), /tabFx/);
  assert.doesNotMatch(fn('function removeTab('), /tabFx/);
  const hello = tabs.slice(tabs.indexOf("bus.on('ws:hello'"), tabs.indexOf("bus.on('ws-close'"));
  assert.doesNotMatch(hello, /tabFx\.enter/);
  const started = tabs.slice(tabs.indexOf("bus.on('ws:started'"), tabs.indexOf("bus.on('ws:replay'"));
  assert.match(started, /createTab\(m\.term\); tabFx\.enter\(t\.id\)/);
  assert.match(fn('function xMarks('), /\.tab:not\(\.leaving\)/);
  const side = fs.readFileSync(new URL('../web/js/ui/sidebar.js', import.meta.url), 'utf8');
  assert.match(side, /changedIds\(fxKeys, keys\)/);
  assert.match(side, /S\.convs\.map\(\(c\) => `\$\{c\.id\}\|\$\{c\.state\}`\)/);
});

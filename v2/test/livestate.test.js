// 分頁／側欄狀態點的判定（#146）：純函式 tabState（web/js/livestate-map.js）。
// 有可信的 live.status（#145 的 WS live 事件）時以它為準，否則照舊用 markActivity 推測的 busy／unread。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tabState, waitingTitle } from '../web/js/livestate-map.js';

test('沒有 live：與舊判定完全相同（busy > unread > idle，結束＝空字串）(#146)', () => {
  for (const live of [undefined, null]) {
    assert.equal(tabState({ alive: true, live, busy: true, unread: true }), 'busy');
    assert.equal(tabState({ alive: true, live, busy: true, unread: false }), 'busy');
    assert.equal(tabState({ alive: true, live, busy: false, unread: true }), 'unread');
    assert.equal(tabState({ alive: true, live, busy: false, unread: false }), 'idle');
    assert.equal(tabState({ alive: false, live, busy: true, unread: true }), '');
  }
});

test('live waiting：不管輸出推測成什麼都是 waiting (#146)', () => {
  const live = { status: 'waiting', raw: 'waiting', name: null, nameSource: null };
  assert.equal(tabState({ alive: true, live, busy: true, unread: true }), 'waiting');
  assert.equal(tabState({ alive: true, live, busy: false, unread: false }), 'waiting');
});

test('live busy：沒有輸出（busy＝false）也是 busy (#146)', () => {
  const live = { status: 'busy', raw: 'busy', name: null, nameSource: null };
  assert.equal(tabState({ alive: true, live, busy: false, unread: false }), 'busy');
  assert.equal(tabState({ alive: true, live, busy: false, unread: true }), 'busy');
});

test('live idle：有輸出（重繪、打字回顯）也不轉圈；有新輸出照樣顯示 unread (#146)', () => {
  const live = { status: 'idle', raw: 'idle', name: null, nameSource: null };
  assert.equal(tabState({ alive: true, live, busy: true, unread: false }), 'idle');
  assert.equal(tabState({ alive: true, live, busy: true, unread: true }), 'unread');
  assert.equal(tabState({ alive: true, live, busy: false, unread: true }), 'unread');
});

test('live.status 是 null（白名單外的狀態，例：shell）：不可信，退回舊判定 (#146)', () => {
  const live = { status: null, raw: 'shell', name: 'x', nameSource: 'user' };
  assert.equal(tabState({ alive: true, live, busy: true, unread: false }), 'busy');
  assert.equal(tabState({ alive: true, live, busy: false, unread: true }), 'unread');
  assert.equal(tabState({ alive: true, live, busy: false, unread: false }), 'idle');
});

test('alive=false：live 是什麼都不畫狀態 (#146)', () => {
  for (const status of ['idle', 'busy', 'waiting', null]) {
    assert.equal(tabState({ alive: false, live: { status, raw: status, name: null, nameSource: null }, busy: true, unread: true }), '');
  }
});

test('waiting 的提示：codex 的 waitingOnUserInput＝「等你回答」，其他（claude、waitingOnApproval、沒有 live）＝「等你授權」；分頁與側欄都用它', () => {
  const of = (raw) => ({ status: 'waiting', raw, name: null, nameSource: null });
  assert.equal(waitingTitle(of('waitingOnUserInput')), '等你回答');
  assert.equal(waitingTitle(of('waitingOnApproval')), '等你授權');
  assert.equal(waitingTitle(of('waiting')), '等你授權');
  assert.equal(waitingTitle(undefined), '等你授權');
  for (const f of ['tabs.js', 'ui/sidebar.js']) assert.match(fs.readFileSync(new URL(`../web/js/${f}`, import.meta.url), 'utf8'), /waitingTitle\((t|tab)\.live\)/, f);
});

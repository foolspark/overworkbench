// 脈絡頁籤純邏輯（web/js/inspector-tabs-map.js）：頁籤清單、區塊歸屬、各頁空狀態判定（T-040 S6）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TABS, DEFAULT_TAB, resolveTab, tabOfBlock, emptyText } from '../web/js/inspector-tabs-map.js';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'js', 'inspector-tabs-map.js');

test('AC3.1 脈絡頁籤清單、預設頁與區塊歸屬', () => {
  assert.deepEqual(TABS, [{ key: 'status', label: '狀態' }, { key: 'task', label: '任務' }, { key: 'doc', label: '文件' }]);
  assert.ok(Object.isFrozen(TABS));
  assert.equal(DEFAULT_TAB, 'status');
  for (const k of ['status', 'task', 'doc']) assert.equal(resolveTab(k), k);
  for (const v of [undefined, null, 'x', '', 0, 1, {}, ['status']]) assert.equal(resolveTab(v), 'status');
  for (const n of ['identity', 'session', 'pid', 'context', 'quota', 'actions', 'reorg']) assert.equal(tabOfBlock(n), 'status', n);
  for (const n of ['handoff', 'dirIssues']) assert.equal(tabOfBlock(n), 'task', n);
  for (const n of ['notes', 'related']) assert.equal(tabOfBlock(n), 'doc', n);
  // 邊界：未知名稱不拋例外
  assert.equal(tabOfBlock('unknown'), null);
  assert.equal(tabOfBlock(undefined), null);
  assert.equal(tabOfBlock(null), null);
  assert.equal(tabOfBlock('toString'), null);
  // 邊界：label 不帶數字（D15）
  for (const t of TABS) assert.ok(!/\d/.test(t.label), t.label);
  // 失敗：純函式，不得含 import／document／window
  const src = fs.readFileSync(file, 'utf8');
  for (const w of ['import', 'document', 'window']) assert.ok(!src.includes(w), `原始碼不得含 ${w}`);
});

test('AC4.1 脈絡各頁空狀態判定涵蓋失敗與逾時等情境', () => {
  const NO_CONV = '尚未開啟對話', TERM = 'Terminal 分頁沒有這一頁的內容', AGENT = '這個 agent 不提供這一頁的內容';
  const FAIL = '讀取失敗，稍後會自動重試', OFF = '這一頁的區塊都已在插件設定關閉';
  const ctx = (o) => ({ conv: true, kind: 'claude', blocks: [], apiError: false, ...o });
  // 有區塊就回 null
  assert.equal(emptyText('status', ctx({ blocks: ['quota'] })), null);
  assert.equal(emptyText('task', ctx({ blocks: ['handoff'] })), null);
  assert.equal(emptyText('doc', ctx({ blocks: ['related'], apiError: true })), null);
  // 無對話
  const nc = { conv: false, kind: 'claude', blocks: ['quota'], apiError: false };
  assert.equal(emptyText('status', nc), null);
  assert.equal(emptyText('task', nc), NO_CONV);
  assert.equal(emptyText('doc', nc), NO_CONV);
  // Terminal
  const tm = ctx({ kind: 'terminal', blocks: ['identity'] });
  assert.equal(emptyText('doc', tm), TERM);
  assert.equal(emptyText('task', tm), TERM);
  assert.equal(emptyText('status', tm), null);
  // codex／gemini
  for (const kind of ['codex', 'gemini']) assert.equal(emptyText('task', ctx({ kind })), AGENT, kind);
  // 區塊全被閘控關掉
  assert.equal(emptyText('doc', ctx({ blocks: ['quota'] })), OFF);
  // apiError（失敗與逾時同一句）
  for (const tab of ['status', 'task', 'doc']) assert.equal(emptyText(tab, ctx({ apiError: true })), FAIL, tab);
  // 優先序：無對話 > terminal > agent > apiError
  assert.equal(emptyText('doc', ctx({ conv: false, kind: 'terminal', apiError: true })), NO_CONV);
  assert.equal(emptyText('doc', ctx({ kind: 'terminal', apiError: true })), TERM);
  assert.equal(emptyText('doc', ctx({ kind: 'codex', apiError: true })), AGENT);
  // 失敗：壞輸入不拋例外、回非空字串
  assert.equal(emptyText('task', undefined), NO_CONV);
  assert.equal(emptyText(undefined, null), NO_CONV);
  assert.equal(emptyText('doc', { conv: true }), OFF);
  assert.equal(emptyText('nope', ctx({ blocks: ['quota'] })), OFF);
  assert.equal(emptyText('doc', ctx({ blocks: 'notes' })), OFF);
  for (const tab of [undefined, null, 'status', 'task', 'doc', 5]) for (const c of [undefined, null, {}, ctx(), nc, tm]) {
    const r = emptyText(tab, c);
    assert.ok(r === null || (typeof r === 'string' && r.length > 0));
  }
});

test('AC3.2 BLOCK_TAB 新增任務區塊鍵且舊鍵不變', () => {
  for (const n of ['triage', 'specs', 'taskActions']) assert.equal(tabOfBlock(n), 'task', n);
  for (const n of ['identity', 'session', 'pid', 'context', 'quota', 'actions', 'reorg']) assert.equal(tabOfBlock(n), 'status', n);
  for (const n of ['handoff', 'dirIssues']) assert.equal(tabOfBlock(n), 'task', n);
  for (const n of ['notes', 'related']) assert.equal(tabOfBlock(n), 'doc', n);
  assert.deepEqual(TABS, [{ key: 'status', label: '狀態' }, { key: 'task', label: '任務' }, { key: 'doc', label: '文件' }]);
  // 檢查點：未知名稱仍回 null
  for (const n of ['unknown', 'toString', undefined, null, '']) assert.equal(tabOfBlock(n), null);
});

test('AC4.1 emptyText 依 ctx.workspace 分支且舊字串不變', () => {
  const NO_CONV = '尚未開啟對話', NO_TASK = '這個工作區目前沒有任務';
  const w = (o) => ({ conv: false, workspace: '/a', blocks: [], ...o });
  assert.equal(emptyText('task', w()), NO_TASK);
  assert.equal(emptyText('task', w({ blocks: ['dirIssues'] })), null);
  assert.equal(emptyText('doc', w()), NO_CONV);
  // 沒有 workspace 欄位：照舊
  const nc = { conv: false, kind: 'claude', blocks: [], apiError: false };
  assert.equal(emptyText('task', nc), NO_CONV);
  assert.equal(emptyText('doc', nc), NO_CONV);
  // 邊界：workspace 空字串視為沒有
  assert.equal(emptyText('task', w({ workspace: '' })), NO_CONV);
  assert.equal(emptyText('doc', w({ workspace: '' })), NO_CONV);
  // 壞輸入照舊
  assert.equal(emptyText('task', undefined), NO_CONV);
  assert.equal(emptyText('task', null), NO_CONV);
  // 有對話時 workspace 不影響
  assert.equal(emptyText('task', { conv: true, kind: 'claude', blocks: [], workspace: '/a' }), '這一頁的區塊都已在插件設定關閉');
});

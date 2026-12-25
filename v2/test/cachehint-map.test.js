// CC-72：打開快取已過期、上下文又大的 claude 對話時，提示先壓縮或開新對話（純邏輯，v2/web/js/cachehint-map.js）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldCheck, hintPlan, hintText, hintActions, compactPlan, isSubmit, COMPACT_CMD } from '../web/js/cachehint-map.js';
import { BIG_CTX } from '../web/js/sendto-map.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const at = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
const expired = { id: 'a', agent: 'claude', apiTs: at(90), compact: null };
const live = { id: 'b', agent: 'claude', apiTs: at(10), compact: null };
const compacted = { id: 'c', agent: 'claude', apiTs: at(90), compact: { at: at(80), postTokens: 12000 } };
const codex = { id: 'd', agent: 'codex', apiTs: at(90), compact: null };
const big = { ok: true, tokens: BIG_CTX + 5000 };

test('shouldCheck：只有快取已過期的 claude 對話、這次執行還沒提示過才去查用量', () => {
  assert.equal(shouldCheck({ conv: expired, now: NOW }), true);
  assert.equal(shouldCheck({ conv: live, now: NOW }), false);
  assert.equal(shouldCheck({ conv: compacted, now: NOW }), false);
  assert.equal(shouldCheck({ conv: codex, now: NOW }), false);
  assert.equal(shouldCheck({ conv: { id: 'e', agent: 'claude' }, now: NOW }), false); // none：沒有 apiTs
  assert.equal(shouldCheck({ conv: null, now: NOW }), false);
  assert.equal(shouldCheck({ conv: expired, now: NOW, seen: new Set(['a']) }), false);
});

test('hintPlan：過期且上下文 ≥ 10 萬才提示；未知、pending 視為不大', () => {
  assert.deepEqual(hintPlan({ conv: expired, usage: big, now: NOW }), { show: true, reason: 'expired-big', tokens: BIG_CTX + 5000 });
  assert.equal(hintPlan({ conv: expired, usage: { ok: true, tokens: BIG_CTX }, now: NOW }).show, true); // 剛好 10 萬也算
  assert.equal(hintPlan({ conv: expired, usage: { ok: true, tokens: BIG_CTX - 1 }, now: NOW }).reason, 'small');
  assert.equal(hintPlan({ conv: expired, usage: null, now: NOW }).reason, 'small');
  assert.equal(hintPlan({ conv: expired, usage: { ok: true, tokens: null, pending: true }, now: NOW }).reason, 'small');
  assert.equal(hintPlan({ conv: expired, usage: { ok: true, tokens: 200000, pending: true }, now: NOW }).show, false);
  assert.equal(hintPlan({ conv: live, usage: big, now: NOW }).reason, 'not-expired');
  assert.equal(hintPlan({ conv: compacted, usage: big, now: NOW }).show, false);
  assert.equal(hintPlan({ conv: codex, usage: big, now: NOW }).show, false);
  assert.equal(hintPlan({ conv: expired, usage: big, now: NOW, seen: new Set(['a']) }).reason, 'seen');
});

test('hintText：寫出用量（k）與建議，註明是估計', () => {
  const s = hintText({ tokens: 154321 });
  assert.match(s, /154k/);
  assert.match(s, /快取/);
  assert.match(s, /壓縮|新對話/);
});

test('hintActions：送出 /compact、開新對話、略過；擴充選項插在略過前面（CC-73 的詳細接續）', () => {
  const ids = (a) => a.map((x) => x.id);
  assert.deepEqual(ids(hintActions()), ['compact', 'new', 'skip']);
  for (const a of hintActions()) { assert.ok(a.label); assert.match(a.icon, /^[a-z0-9-]+$/); }
  assert.deepEqual(ids(hintActions([{ id: 'handoff', icon: 'file-text', label: '用詳細接續開新對話' }])), ['compact', 'new', 'handoff', 'skip']);
});

test('compactPlan：只在 claude 停在等待輸入時送 /compact', () => {
  assert.equal(COMPACT_CMD, '/compact');
  assert.deepEqual(compactPlan({ alive: true, busy: false }), { send: true });
  const b = compactPlan({ alive: true, busy: true });
  assert.equal(b.send, false); assert.match(b.msg, /等 claude 回完再壓縮/);
  assert.equal(compactPlan({ alive: false, busy: false }).send, false);
  assert.equal(compactPlan(null).send, false);
});

test('isSubmit：使用者在終端按 Enter 送出才算送出輸入', () => {
  assert.equal(isSubmit('\r'), true);
  assert.equal(isSubmit('abc\r'), true);
  assert.equal(isSubmit('a'), false);
  assert.equal(isSubmit('\x1b[A'), false);
  assert.equal(isSubmit(''), false);
});

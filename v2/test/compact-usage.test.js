// CC-76：/compact 之後 🧠 用量要立刻反映壓縮後的值，不等下一句送出。
// 真實 jsonl 的形狀：壓縮寫一筆 { type:'system', subtype:'compact_boundary', compactMetadata:{ trigger, preTokens, postTokens? } }，
// 之後是摘要（user, isCompactSummary）與保留段重寫的 assistant（usage 全是 0）；舊版 claude 的 compactMetadata 沒有 postTokens。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lastUsage } from '../core/agents/claude/jsonl.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-compact-usage-'));
let n = 0;
const write = (rows) => { const f = path.join(dir, `s${++n}.jsonl`); fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); return f; };
const asst = (input, read = 0, create = 0, model = 'claude-opus-5-5') => ({ type: 'assistant', message: { role: 'assistant', model, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: create, output_tokens: 5 } } });
const user = (text, extra = {}) => ({ type: 'user', message: { role: 'user', content: text }, ...extra });
const boundary = (meta) => ({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: meta });

test('最後一筆 assistant 之後有 compact_boundary（含 postTokens）：用 postTokens，並標 compacted', async () => {
  const f = write([user('hi'), asst(100, 320000, 1008), boundary({ trigger: 'manual', preTokens: 321108, postTokens: 8529 }), user('summary', { isCompactSummary: true }), asst(0), { type: 'system', subtype: 'turn_duration' }]);
  const u = await lastUsage(f);
  assert.equal(u.tokens, 8529);
  assert.equal(u.compacted, true);
  assert.equal(u.model, 'claude-opus-5-5', 'model 沿用壓縮前最後一筆');
});

test('compact_boundary 沒有 postTokens（舊版 claude）：tokens 為 null，標 compacted、pending', async () => {
  const f = write([user('hi'), asst(100, 200000), boundary({ trigger: 'auto', preTokens: 206389 }), user('summary', { isCompactSummary: true })]);
  const u = await lastUsage(f);
  assert.equal(u.tokens, null);
  assert.equal(u.compacted, true);
  assert.equal(u.pending, true);
});

test('壓縮後已經送出下一句：照常用最新一筆 assistant 的用量，不帶 compacted', async () => {
  const f = write([asst(100, 320000), boundary({ trigger: 'manual', preTokens: 320100, postTokens: 8000 }), user('summary', { isCompactSummary: true }), user('next'), asst(10, 9000, 500)]);
  assert.deepEqual(await lastUsage(f), { tokens: 9510, model: 'claude-opus-5-5' });
});

test('沒有壓縮：行為不變', async () => {
  const f = write([user('hi'), asst(10, 100, 5)]);
  assert.deepEqual(await lastUsage(f), { tokens: 115, model: 'claude-opus-5-5' });
});

// 依據 T-041（R7、AC7.1）：#usage 晶片的文字與 title 改由 status-map 的摘要產生，這裡改鎖摘要；斷言數量不減
test('前端徽章：tokens 為 null 時顯示「已壓縮」、提示下一句更新，不算百分比', async () => {
  const src = fs.readFileSync(new URL('../web/js/ui/inspector.js', import.meta.url), 'utf8');
  const { statusSummary } = await import('../web/js/status-map.js');
  const s = statusSummary({ agent: 'claude', usage: { ok: true, tokens: null, contextWindow: 200000, model: 'm', compacted: true }, cache: null, quota: null });
  assert.ok(/function updateUsageChip\(u\) \{[\s\S]*?statusSummary\(\{[^}]*usage: u\b/.test(src) && s.chip === '已壓縮' && !s.rows.some((r) => r.key === 'ctx'), '晶片吃 status-map 摘要：tokens 為 null 時文字是「已壓縮」、不算百分比');
  assert.match(src, /已壓縮，下一句更新/);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

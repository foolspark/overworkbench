// node --test v2/test/spec-devrules.test.js — T-010 R3、R6、R7：只改提示詞與 spec／開發指示文案的部分（實測退路、重疊規則、暫時檔提示）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKLIST, planPrompt, reviewPrompt } from '../core/spec/flow/prompts.js';
import { PLAN } from '../core/spec/flow/schemas.js';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-rules-')); });
after(() => { delete process.env.FAKE_GAPS; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

// ── R3：實測退路 ───────────────────────────────────────────────
const FALLBACK = '要真 claude、真外部服務、要登入的 AC，要寫前置條件和做不了時的退路（暫代證據＋轉人工實測）';
const SCAN = { clarity: '模糊', costOfError: '便宜', size: 'M', impacts: [], tests: [], recentChanges: [], facts: [], docsMismatch: [] };
const fakeRun = (clarity, costOfError) => ({ input: { ticketId: 'T-9', raw: 'x', source: {} }, steps: { classify: { out: { restate: 'x', requirements: [] } }, scan: { out: { ...SCAN, clarity, costOfError } }, plan: {} }, decisions: [] });

test('AC3.1 plan 規則與審查清單要求寫實測退路', async () => {
  for (const [c, e] of [['清楚', '便宜'], ['模糊', '便宜'], ['清楚', '貴'], ['模糊', '貴']]) assert.ok(planPrompt(fakeRun(c, e), PLAN).includes(FALLBACK), `${c}/${e} 的 planPrompt`);
  assert.equal(CHECKLIST.length, 10, '改動前 7 條＋實測退路＋規模＋失敗情況');
  const item = CHECKLIST.find((x) => x.startsWith('實測前置與退路'));
  assert.match(item, /實測/); assert.match(item, /前置條件/); assert.match(item, /退路/);
  assert.ok(CHECKLIST.every((t) => /？/.test(t)) && /？$/.test(item), '句式和其他條一致（T-015：需求層級的判斷問句）');
  assert.ok(reviewPrompt({ input: {} }, '# SPEC', {}).includes(item), 'reviewPrompt 列出');
  // 第 5 步審查的執行紀錄（T-016 D7：定稿不再印審查原文附錄）
  const project = path.join(tmp, 'proj'); fs.mkdirSync(project, { recursive: true });
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js'); process.env.FAKE_DELAY = '0'; process.env.FAKE_FIX = '1';
  const store = createStore(path.join(tmp, 'data')), engine = createEngine({ store, runClaude });
  const settle = async (id) => { for (;;) { const r = store.loadRun(id); if (r && r.status !== 'running' && !engine.active.has(id)) return r; await new Promise((s) => setTimeout(s, 20)); } };
  const run = engine.start({ raw: 'x', source: {}, project, ticketId: 'T-1', mode: 'auto', model: 'haiku', owner: '' });
  let r = await settle(run.id);
  delete process.env.FAKE_FIX;
  assert.equal(r.status, 'done', r.error);
  assert.ok(r.steps.spec.review.checklist.some((c) => c.item === item), '第 5 步審查清單列出');
});

test('AC3.2 不改 PLAN schema（之後隨 AC 加失敗情況 falsify、邊界／失敗檢查點 checks 更新）', () => {
  assert.deepEqual(Object.keys(PLAN.properties.acceptance.items.properties), ['id', 'req', 'kind', 'given', 'when', 'then', 'checks', 'falsify', 'test']);
});

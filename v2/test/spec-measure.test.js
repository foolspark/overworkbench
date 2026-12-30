// node --test v2/test/spec-measure.test.js — CC-99：需求規格的量測紀錄（每次呼叫的 run.calls、每步與整份彙總、csv、回填開發結果）。
// 呼叫經真的 claude runner 跑假 claude（spec-fake-claude.js：usage 固定 input 100／快取寫入 200／快取讀取 1000／輸出 50，每步的工具呼叫照它的 TOOLS）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { usageOf } from '../core/agents/claude/runner.js';
import { callsOf, stepSummaries, runSummary, runsCsv, callsCsv, RUN_COLS, CALL_COLS, gapCount, applyOutcome, findSpecRun } from '../core/spec/report/measure.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-measure-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'docs', 'specs'), { recursive: true });
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '5';
  process.env.FAKE_EASY = '1';
});
after(() => { delete process.env.FAKE_EASY; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const head = (p) => (String(p).match(/^［步驟 (\d)／([^］]*)］/) || []).slice(1).join('／');
function setup(wrap = (o) => runClaude(o)) {
  const store = createStore(path.join(tmp, `data-${Math.random().toString(36).slice(2)}`));
  return { store, engine: createEngine({ store, runClaude: wrap }) };
}
async function settle(store, engine, id) {
  for (let i = 0; i < 3000; i++) {
    const r = store.loadRun(id);
    if (r.status === 'waiting' && r.waiting?.kind === 'questions' && !engine.active.has(id)) { engine.answer(id, { endAsk: true }); continue; }
    if (r.status === 'waiting' && r.waiting?.kind === 'continue' && !engine.active.has(id)) { engine.cont(id, {}); continue; }
    if (r.status !== 'running' && !engine.active.has(id)) return r;
    await new Promise((s) => setTimeout(s, 15));
  }
  throw new Error('run 沒有結束');
}

test('usageOf：result.usage 拆成未快取輸入、快取讀取、快取寫入、輸出；沒有 usage 回 null', () => {
  assert.deepEqual(usageOf({ input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 }), { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 });
  assert.equal(usageOf(null), null);
});

test('CC-99 每次呼叫記快取讀寫、未快取輸入、輸出、模型、effort、提示詞長度、工具呼叫、耗時、重試次數；每步與整份彙總對得上', async () => {
  const prompts = [];
  const { store, engine } = setup((o) => { prompts.push(o.prompt); return runClaude(o); });
  const run = engine.start({ raw: '加一個按鈕', project, ticketId: 'T-001', mode: 'gate' });
  const r = await settle(store, engine, run.id);
  assert.equal(r.status, 'done');
  assert.equal(r.calls.length, prompts.length, '每次呼叫都有一筆');
  for (const c of r.calls) {
    assert.deepEqual([c.input, c.cacheWrite, c.cacheRead, c.output], [100, 200, 1000, 50]);
    assert.ok(['default', 'haiku', 'sonnet'].includes(c.model), c.model); // 假 claude 沒回報模型：記要求的模型（邊界審查指定 haiku；CC-106 事實查核、補掃指定 sonnet）
    // T-033：影響分析的角度與合併明確帶 effort high；其他呼叫（沒帶 effort）照舊記 'default'
    assert.equal(c.effort, /^2／影響分析・/.test(c.kind) ? 'high' : 'default', c.kind);
    assert.ok(Number.isInteger(c.toolCalls) && Number.isInteger(c.ms) && c.at && c.attempt === 0 && !c.error);
  }
  // 並行的呼叫（邊界審查）照完成順序記，不和開始順序逐筆對：比對整組
  const sorted = (a) => [...a].sort();
  assert.deepEqual(sorted(r.calls.map((c) => `${c.kind}|${c.promptChars}`)), sorted(prompts.map((p) => `${head(p)}|${p.length}`)));
  assert.ok(r.calls.some((c) => c.toolCalls > 0), '唯讀步驟的工具呼叫有算到');
  const steps = stepSummaries(r);
  assert.equal(Object.values(steps).reduce((a, s) => a + s.calls, 0), r.calls.length);
  for (const [id, s] of Object.entries(steps)) {
    if (!s.calls) continue;
    assert.equal(s.cacheWrite, 200 * s.calls, `${id} 快取寫入加總`);
    assert.equal(s.cost, Math.round(r.steps[id].cost * 10000) / 10000, `${id} 花費和步驟合計一致`);
  }
  const sum = runSummary(r);
  assert.equal(sum.calls, r.calls.length);
  assert.equal(sum.output, 50 * r.calls.length);
  assert.ok(sum.acs > 0 && sum.questions >= 0 && sum.specRounds >= 1, 'AC 數、題數、審查輪數');
  assert.equal(sum.retries, 0);
  assert.equal(sum.gaps, null, '還沒回填');
});

test('CC-99 失敗的呼叫也記（帶 error），按重試後算一次重試、之後的呼叫標第幾次重試；重跑不會清掉 run.calls', async () => {
  let failed = false;
  const { store, engine } = setup((o) => {
    if (!failed && head(o.prompt).startsWith('1／')) { failed = true; return Promise.reject(new Error('假的失敗')); }
    return runClaude(o);
  });
  const run = engine.start({ raw: '加一個按鈕', project, ticketId: 'T-002', mode: 'auto' });
  let r = await settle(store, engine, run.id);
  assert.equal(r.status, 'error');
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].error, '假的失敗');
  assert.equal(r.calls[0].attempt, 0);
  engine.rerun(run.id, {});
  r = await settle(store, engine, run.id);
  assert.equal(r.status, 'done');
  assert.equal(r.retries.classify, 1);
  const cls = r.calls.filter((c) => c.step === 'classify');
  assert.deepEqual(cls.map((c) => [c.attempt, !!c.error]), [[0, true], [1, false]]);
  assert.equal(r.steps.classify.calls.length, 1, '步驟的 calls 照舊只留這次的');
  const s = stepSummaries(r).classify;
  assert.deepEqual([s.calls, s.failed, s.retries], [2, 1, 1]);
});

test('callsOf：CC-99 之前的紀錄從 steps.*.calls 轉成同形，不知道的欄位記 null', () => {
  const old = { steps: { scan: { calls: [{ at: '2026-01-01T00:00:00Z', ms: 10, kind: '2／掃描', tools: 'readonly', turns: 3, in: 5, out: 7, cost: 0.1 }] } } };
  const [c] = callsOf(old);
  assert.equal(c.step, 'scan');
  assert.equal(c.output, 7);
  assert.equal(c.cacheRead, null);
  assert.equal(runSummary(old).unknown, 1, '沒有快取分項的呼叫數');
});

const fakeRun = (extra = {}) => ({
  id: 'r1', createdAt: '2026-12-01', status: 'done', input: { ticketId: 'T-9', project, mode: 'gate' },
  calls: [{ at: '2026-12-01T00:00:00Z', ms: 1000, step: 'spec', kind: '5／自我審查', model: 'claude-opus-5-5', promptChars: 9, input: 1, cacheRead: 2, cacheWrite: 3, output: 4, turns: 1, toolCalls: 0, cost: 0.5, attempt: 0, error: 'a,"b"' }],
  steps: { plan: { review: { fixes: [{}, {}] }, out: { escapes: [{}] } }, spec: { rounds: [{ review: { fixes: [{ severity: 'minor' }, {}] } }, { review: { fixes: [] } }], passed: true, escapes: [{}], out: { acceptance: [{}, {}, {}], slices: [{}] } } },
  questions: [{}, {}], decisions: [{ assumed: true }, {}], backfills: 1, askRound: 2,
  ...extra,
});

test('runSummary：審查輪數、fix／escape 分級、AC 與切片數、補問次數', () => {
  const s = runSummary(fakeRun());
  assert.deepEqual([s.planFixes, s.planEscapes, s.specRounds, s.specBlockers, s.specMinor, s.specEscapes, s.passed], [2, 1, 2, 1, 1, 1, true]);
  assert.deepEqual([s.acs, s.slices, s.questions, s.assumed, s.backfills, s.askRounds, s.failed], [3, 1, 2, 1, 1, 2, 1]);
});

test('csv：BOM、欄名、逗號與引號跳脫；每步展開欄位；一列一次呼叫', () => {
  const t = runsCsv([fakeRun()]);
  assert.ok(t.startsWith('﻿'));
  const [h, row] = t.slice(1).split('\r\n');
  assert.ok(h.startsWith(RUN_COLS.join(',')) && h.includes('spec_cost'));
  assert.equal(row.split(',').length, h.split(',').length);
  const c = callsCsv([fakeRun()]).slice(1).split('\r\n');
  assert.equal(c[0], CALL_COLS.join(','));
  assert.ok(c[1].startsWith('r1,T-9,') && c[1].endsWith('"a,""b"""'));
});

test('回填：ISSUES.md 那一行 GAP- 開頭的待確認數＝規格缺口數；回歸數沒給就沿用上次', () => {
  fs.writeFileSync(path.join(project, 'ISSUES.md'), [
    '- [?] T-9 〔Claude〕〔執行〕做按鈕｜優先：中｜下一步：回覆下方 3 個待確認',
    '  - 待確認：',
    '    1. GAP-1〔切片 S1〕spec 沒寫顏色（A 紅／B 藍）',
    '    2. GAP-2〔切片 S2〕spec 沒寫大小（A 大／B 小）',
    '    3. AC1.1 按下有反應（符合／不符合／沒測到）',
  ].join('\n'));
  assert.equal(gapCount(project, 'T-9'), 2);
  assert.equal(gapCount(project, 'T-404'), null);
  const run = fakeRun();
  applyOutcome(run, { gaps: 2, regressions: 1 }, new Date('2026-12-02'));
  applyOutcome(run, { gaps: 3 });
  assert.deepEqual([run.outcome.gaps, run.outcome.regressions], [3, 1]);
  assert.deepEqual([runSummary(run).gaps, runSummary(run).regressions], [3, 1]);
  assert.equal(findSpecRun([run], 'T-9', project + path.sep), run, '路徑尾斜線不影響');
  assert.equal(findSpecRun([run], 'T-9', tmp), null);
});

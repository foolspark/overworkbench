// node --test v2/test/spec-calls.test.js — CC-62：需求規格每次 AI 呼叫各記一筆（開發者查用量用，不進一般介面）。
// 注入的 runClaude 包住假 claude（spec-fake-claude.js），把 tokens／cost 換成固定值，方便對加總。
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-calls-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'docs', 'specs'), { recursive: true });
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '5';
  process.env.FAKE_EASY = '1';
});
after(() => { delete process.env.FAKE_EASY; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const head = (p) => (String(p).match(/^［步驟 (\d)／([^］]*)］/) || []).slice(1).join('／');
function setup(tokensOf) {
  const store = createStore(path.join(tmp, `data-${Math.random().toString(36).slice(2)}`));
  const seen = [];
  const fake = async (o) => {
    const r = await runClaude(o);
    const k = head(o.prompt);
    seen.push(k);
    return { ...r, tokens: tokensOf(k), cost: 0.5, turns: 2 };
  };
  return { store, engine: createEngine({ store, runClaude: fake }), seen };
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

test('CC-62 每次 AI 呼叫各記一筆，種類取提示詞開頭，各次加總等於步驟合計', async () => {
  const { store, engine, seen } = setup(() => ({ in: 100, out: 10 }));
  const run = engine.start({ raw: '加一個按鈕', project, ticketId: 'T-001', mode: 'gate' });
  const r = await settle(store, engine, run.id);
  assert.equal(r.status, 'done');
  const all = Object.values(r.steps).flatMap((st) => st.calls || []);
  assert.equal(all.length, seen.length, '每次呼叫都有一筆');
  assert.deepEqual(all.map((c) => c.kind).sort(), [...seen].sort());
  for (const [id, st] of Object.entries(r.steps)) {
    const cs = st.calls || [];
    if (!cs.length) continue;
    assert.equal(cs.reduce((a, c) => a + c.in, 0), st.tokens.in, `${id} 輸入加總`);
    assert.equal(cs.reduce((a, c) => a + c.out, 0), st.tokens.out, `${id} 輸出加總`);
    for (const c of cs) {
      assert.equal(c.turns, 2);
      assert.equal(c.cost, 0.5);
      assert.ok(Number.isInteger(c.ms) && c.ms >= 0);
      assert.ok(c.at, '有開始時間');
    }
  }
  assert.ok(r.steps.scan.calls.length >= 2, '詳細掃描兩次呼叫各一筆');
});

test('CC-62 runner 沒回報 token 時那一筆記 null，不當成 0', async () => {
  const { store, engine } = setup((k) => (k.startsWith('1／') ? null : { in: 1, out: 1 }));
  const run = engine.start({ raw: '加一個按鈕', project, ticketId: 'T-002', mode: 'auto' });
  const r = await settle(store, engine, run.id);
  const c = r.steps.classify.calls[0];
  assert.equal(c.in, null);
  assert.equal(c.out, null);
  assert.equal(r.steps.classify.tokensUnknown, true);
});

// T-039 AC3.1：回合用完（MAX_TURNS）也花了 token，run.tokens 要跟 run.calls 那一筆一致
function maxTurnsSetup(tokens) {
  const store = createStore(path.join(tmp, `data-${Math.random().toString(36).slice(2)}`));
  let n = 0;
  const fake = async (o) => {
    if (n++ === 0) throw Object.assign(new Error('回合用完'), { code: 'MAX_TURNS', tokens, cost: 0.25, turns: 5 });
    return runClaude(o);
  };
  return { store, engine: createEngine({ store, runClaude: fake }), calls: () => n };
}
async function firstFailed(store, engine, id) {
  for (let i = 0; i < 3000; i++) {
    const r = store.loadRun(id);
    if (r.status !== 'running' && !engine.active.has(id)) return r;
    await new Promise((s) => setTimeout(s, 15));
  }
  throw new Error('run 沒有結束');
}

test('AC3.1 MAX_TURNS 時 run.tokens 補記該次 token', async () => {
  const { store, engine, calls } = maxTurnsSetup({ in: 700, out: 70 });
  const run = engine.start({ raw: '加一個按鈕', project, ticketId: 'T-003', mode: 'gate' });
  const r = await firstFailed(store, engine, run.id);
  assert.equal(calls(), 1, '只呼叫一次就停');
  assert.equal(r.calls.length, 1, '呼叫次數不變');
  assert.deepEqual(r.tokens, { in: 700, out: 70 }, 'run.tokens 含 e.tokens');
  assert.equal(r.calls[0].output, 70, '和 run.calls 那一次一致');
  assert.equal(r.cost, 0.25);
  assert.deepEqual(r.steps[r.calls[0].step].tokens, { in: 700, out: 70 }, '步驟也記一次，不重複');
});

test('AC3.1 邊界：e.tokens 是 null → run.tokens 不變、不丟例外', async () => {
  const { store, engine } = maxTurnsSetup(null);
  const run = engine.start({ raw: '加一個按鈕', project, ticketId: 'T-004', mode: 'gate' });
  const r = await firstFailed(store, engine, run.id);
  assert.equal(r.calls.length, 1);
  assert.equal(r.tokens, undefined, 'run.tokens 不變');
});

test('AC3.1 邊界：正常路徑 token 只加一次，不重複', async () => {
  const { store, engine } = setup(() => ({ in: 100, out: 10 }));
  const run = engine.start({ raw: '加一個按鈕', project, ticketId: 'T-005', mode: 'auto' });
  const r = await settle(store, engine, run.id);
  const per = Object.values(r.steps).flatMap((st) => st.calls || []).reduce((a, c) => a + c.out, 0);
  assert.equal(r.tokens.out, per, "run 合計＝每次呼叫各加一次");
});

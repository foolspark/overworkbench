// node --test v2/test/spec-brief.test.js — T-007 S7：需求規格從 brief 起跑（已決定題成為前置決策 D1…Dk、不再出題）與決策整體排序。
// 真的 spawn 假 claude（spec-fake-claude.js），拋棄式 git 專案；FAKE_BRIEF=1 讓第 2 步多回一題和已決定題同文字的題。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { normalizeBrief, orderDecisions } from '../core/brief.js';
// 和 spec-fake-claude.js 的 BRIEF_DUP_Q 同一句（不 import：那支是 CLI，載入就會監聽 stdin）
const BRIEF_DUP_Q = '匯出的檔名要不要帶日期？';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project, store, engine, promptLog;
const ENV_KEYS = ['FAKE_FAIL', 'FAKE_GAPS', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_ADJ_GAPS', 'FAKE_BRIEF', 'FAKE_GAPS_EVERY', 'FAKE_GAPS_UNTIL', 'FAKE_STALE_VER'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, o); };

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-brief-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 1;\n');
  const g = (...a) => execFileSync('git', ['-C', project, ...a], { stdio: 'ignore' });
  g('init', '-q'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  promptLog = path.join(tmp, 'prompt.log');
  process.env.FAKE_PROMPT_LOG = promptLog;
  store = createStore(path.join(tmp, 'data'));
  engine = createEngine({ store, runClaude });
});
after(() => { delete process.env.FAKE_PROMPT_LOG; setEnv(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function settle(id, ms = 20000) {
  const t0 = Date.now();
  for (;;) {
    const r = store.loadRun(id);
    // T-015：關鍵題才停會在「草案與審查」停一次給人看文件；這支測試不管那一站，自動按繼續
    // CC-54：關鍵題才停在一次問完結束前會多停一次確認目標與預設；這支測試不管那一站，直接確認
    if (r && r.status === 'waiting' && r.waiting?.confirm && !engine.active.has(id)) { engine.answer(id, {}); continue; }
    if (r && r.status === 'waiting' && r.waiting?.kind === 'continue' && r.waiting.step === 'plan' && r.input.mode === 'gate' && !engine.active.has(id)) { engine.cont(id, {}); continue; }
    if (r && r.status !== 'running' && !engine.active.has(id)) return r;
    if (Date.now() - t0 > ms) throw new Error('等太久：' + JSON.stringify({ status: r?.status, error: r?.error }));
    await new Promise((res) => setTimeout(res, 30));
  }
}
const readLog = () => (fs.existsSync(promptLog) ? fs.readFileSync(promptLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const opt = (k, t, rec = false) => ({ key: k, text: t, recommended: rec });
const item = (ref, question, decision, extra = {}) => ({ id: ref.split(':')[1], kind: '判斷', askWho: '自己', question, background: '', blocks: [], reversible: true, options: [opt('A', '甲', true), opt('B', '乙')], cost: '', default: '', resolveBy: 'human', ref, from: '', decision, ...extra });
const dec = (choice, text, by = '我') => ({ choice, text, by, basis: choice ? '改選' : '另外指定', date: '11-20' });
// 2 題已決定（grill:Q1、grill:Q3）、1 題未決定
const BRIEF = () => normalizeBrief({
  schemaVersion: 1, goal: '單月匯出不逾時、可以匯出整年', background: '', do: ['加整年選項'], dont: [], ac: ['不逾時'], proof: ['測試輸出'],
  open: [
    item('grill:Q1', BRIEF_DUP_Q, dec('B', '乙'), { from: 'vibe:O1' }),
    item('grill:Q2', '要不要寄信通知？', null),
    item('grill:Q3', '整年檔案要壓縮嗎？', dec('', '要，用 zip', '企劃')),
  ],
});
const input = (mode, extra = {}) => ({ raw: '匯出報表很慢，有時候還會失敗。\n我們想一次匯出整年的資料。', source: {}, project, ticketId: 'T-1', mode, model: 'haiku', owner: '測試者', brief: BRIEF(), ...extra });

test('AC9.1 brief 已決定題成為前置決策（引擎）', async () => {
  setEnv({ FAKE_EASY: '1' });
  const r = await settle(engine.start(input('auto', { ticketId: 'T-901' })).id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.decisions.slice(0, 2).map((d) => [d.id, d.q, d.choice, d.text, d.by]), [['D1', 'grill:Q1', 'B', '乙', '我'], ['D2', 'grill:Q3', '', '要，用 zip', '企劃']]);
  assert.equal(r.decisions[2].id, 'D3'); assert.equal(r.decisions[2].q, 'Q1', 'spec 自己的題從 D3 接著編');
  assert.equal(r.decisions[0].from, 'vibe:O1');
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(md.includes('**D1** grill:Q1 '), 'spec 檔的決策紀錄看得到 grill:Q1');
});

test('AC9.2 brief 起跑的提示詞內容', async () => {
  setEnv({ FAKE_EASY: '1' });
  fs.writeFileSync(promptLog, '');
  const r = await settle(engine.start(input('auto', { ticketId: 'T-902' })).id);
  assert.equal(r.status, 'done', r.error);
  const log = readLog(), p1 = log.find((x) => x.step === '1').prompt, p2 = log.find((x) => x.step === '2').prompt;
  assert.ok(p1.startsWith('［步驟 1／'), 'B1：標記不變');
  assert.ok(p2.startsWith('［步驟 2／'));
  assert.ok(p1.includes('單月匯出不逾時、可以匯出整年'), 'classify 提示詞有 brief');
  assert.match(p1, /確認 brief\.goal/);
  assert.match(p1, /sizeGuess/);
  assert.ok(p2.includes('已決定，不准再問'));
  assert.ok(p2.includes(`grill:Q1 ${BRIEF_DUP_Q}`) && p2.includes('grill:Q3 整年檔案要壓縮嗎？'));
  const cand = p2.slice(p2.indexOf('候選題'));
  assert.ok(cand.includes('grill:Q2 要不要寄信通知？'), '未決定題列為候選題');
});

test('AC9.3 跳過已決定的題目', async () => {
  setEnv({ FAKE_BRIEF: '1', FAKE_EASY: '1' });
  const r = await settle(engine.start(input('auto', { ticketId: 'T-903' })).id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(r.steps.scan.out.questions.some((q) => q.question === BRIEF_DUP_Q), '假 claude 真的回了重複題');
  assert.ok(!r.questions.some((q) => q.question === BRIEF_DUP_Q), '程式濾掉');
  assert.deepEqual(r.decisions.map((d) => d.id), r.decisions.map((_, i) => `D${i + 1}`), 'D1…Dn 連續');
  const qs = r.decisions.map((d) => d.question);
  assert.equal(new Set(qs).size, qs.length, '沒有重複的題目');
});

test('AC9.4 重跑時保留帶進來的決策', async () => {
  setEnv({ FAKE_EASY: '1' });
  const r0 = await settle(engine.start(input('auto', { ticketId: 'T-904' })).id);
  assert.equal(r0.status, 'done', r0.error);
  const head = r0.decisions.slice(0, 2);
  assert.deepEqual(head.map((d) => [d.id, d.q]), [['D1', 'grill:Q1'], ['D2', 'grill:Q3']]);
  for (const step of ['ask', 'classify']) {
    engine.rerun(r0.id, { step });
    const r = await settle(r0.id);
    assert.equal(r.status, 'done', r.error);
    assert.deepEqual(r.decisions.slice(0, 2).map(({ date: _d, ...x }) => x), head.map(({ date: _d, ...x }) => x), `從 ${step} 重跑後 D1、D2 內容和編號都不變`);
  }
});

test('AC9.7 決策整體排序固定', async () => {
  const one = normalizeBrief({ ...BRIEF(), open: [BRIEF().open[2]] }); // 1 題已決定
  setEnv({});
  const run = engine.start(input('gate', { ticketId: 'T-907', brief: one }));
  let r = await settle(run.id);
  assert.equal(r.waiting.step, 'ask');
  engine.answer(run.id, { answers: { Q1: { choice: 'A' }, Q2: { choice: 'B' } }, goal: '只做單月' });
  r = await settle(run.id);
  assert.equal(r.status, 'done', r.error);
  // T-015：審查不再出 GAP 題
  assert.deepEqual(r.decisions.map((d) => d.q), ['grill:Q3', 'GOAL', 'Q1', 'Q2', 'Q3'], 'brief → GOAL → Q');
  assert.deepEqual(r.decisions.map((d) => d.id), r.decisions.map((_, i) => `D${i + 1}`));
  setEnv({ FAKE_ADJ_NONE: '1' });
  engine.adjust(run.id, { text: '把逾時改成 60 秒' });
  r = await settle(run.id);
  assert.equal(r.status, 'done', r.error);
  setEnv({});
  engine.adjust(run.id, { text: '再改一次' });
  r = await settle(run.id);
  if (r.status === 'waiting') { engine.answer(run.id, { answers: { 'ADJ-1': { choice: 'A' } } }); r = await settle(run.id); }
  assert.equal(r.status, 'done', r.error);
  const qs = r.decisions.map((d) => d.q);
  assert.deepEqual(qs.slice(0, 5), ['grill:Q3', 'GOAL', 'Q1', 'Q2', 'Q3']);
  assert.ok(qs.slice(5).every((q) => /^ADJ-/.test(q)) && qs.length > 5, `再做一次調整後 ADJ 排在最後：${qs}`);
  // 排序函式本身：沒有 brief 和 GOAL 時照原順序（B3）
  const ds = [{ q: 'Q1' }, { q: 'Q2' }, { q: 'GAP-1' }];
  assert.deepEqual(orderDecisions(ds), ds);
  assert.deepEqual(orderDecisions([{ q: 'Q1' }, { q: 'GOAL' }, { q: 'GAP-1' }, { q: 'vibe:O2' }]).map((d) => d.q), ['vibe:O2', 'GOAL', 'Q1', 'GAP-1']);
});

test('AC3.9 GOAL 存在 run.goal、以最後一次為準、排在 brief 之後', async () => {
  setEnv({ FAKE_EASY: '1' });
  const run = engine.start(input('step', { ticketId: 'T-939' }));
  const toAfterPlan = async () => {
    let r = await settle(run.id);
    for (let i = 0; i < 10 && !(r.waiting?.kind === 'continue' && r.waiting.step === 'plan'); i++) {
      if (r.waiting?.kind === 'questions') engine.answer(run.id, {}); else engine.cont(run.id, {}); // 每步確認模式在 ask 停下等作答
      r = await settle(run.id);
    }
    assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  };
  await toAfterPlan();
  engine.correctGoal(run.id, { text: 'P' });
  await toAfterPlan();
  engine.correctGoal(run.id, { text: 'Q' });
  await toAfterPlan();
  engine.rerun(run.id, { step: 'ask' });
  let r = await settle(run.id);
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['questions', 'ask']);
  r = engine.answer(run.id, {}); // 這一輪的 Q 題照預設
  await settle(run.id);
  assert.equal(r.goal.text, 'Q');
  assert.deepEqual(r.decisions.slice(0, 3).map((d) => [d.id, d.q, d.text]), [['D1', 'grill:Q1', '乙'], ['D2', 'grill:Q3', '要，用 zip'], ['D3', 'GOAL', 'Q']]);
  assert.equal(r.decisions.filter((d) => d.q === 'GOAL').length, 1, 'GOAL 只有一筆');
  assert.ok(r.decisions.slice(3).every((d) => /^Q\d/.test(d.q)), '之後是這一輪的 Q 題');
  engine.cancel(run.id);
});

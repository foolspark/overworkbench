// node --test v2/test/spec-goal.test.js — T-007 S3：目標重述（goalRestated）與更正目標（run.goal、GOAL 決策）。
// 真的 spawn 假 claude（spec-fake-claude.js），在拋棄式 git 專案跑；設定與 spec-pipeline.test.js 相同。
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
import * as G from '../web/js/spec-goal.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project, store, engine, promptLog;
const ENV_KEYS = ['FAKE_FAIL', 'FAKE_GAPS', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_ADJ_GAPS', 'FAKE_BRIEF', 'FAKE_GAPS_EVERY', 'FAKE_GAPS_UNTIL', 'FAKE_STALE_VER'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, o); };

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-goal-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 1;\n');
  const g = (...a) => execFileSync('git', ['-C', project, ...a], { stdio: 'ignore' });
  g('init', '-q'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '20';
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
const input = (mode, extra = {}) => ({ raw: '匯出報表很慢，有時候還會失敗。\n我們想一次匯出整年的資料。', source: {}, project, ticketId: 'T-1', mode, model: 'haiku', owner: '測試者', ...extra });
const rejects = (fn, status, re) => assert.throws(fn, (e) => e.status === status && re.test(e.message));
const readLog = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function doneRun(extra) {
  setEnv({ FAKE_EASY: '1' });
  const r = await settle(engine.start(input('gate', extra)).id);
  assert.equal(r.status, 'done', r.error);
  return r;
}

test('AC3.1 分類輸出並顯示目標重述', async () => {
  const r = await doneRun({ ticketId: 'T-710' });
  const goal = r.steps.classify.out.goalRestated;
  assert.ok(String(goal || '').trim(), 'classify.out.goalRestated 有值');
  const md = fs.readFileSync(r.result.file, 'utf8');
  const intake = md.split('## 收件\n')[1].split('\n## ')[0];
  assert.ok(intake.includes(`- 目標重述：${goal}`), '收件區有目標重述一行');
  // 主畫面：步驟卡片上方的目標重述列＋「更正目標」按鈕
  const esc = (s) => String(s ?? '');
  const bar = G.goalBarHtml(r, esc);
  assert.ok(bar.includes(goal) && bar.includes('更正目標') && bar.includes('id="g-fix"'));
  assert.equal(G.goalBarHtml({ steps: { classify: { out: {} } } }, esc), '', '沒有 goalRestated（舊紀錄）就不顯示');
  const src = fs.readFileSync(path.join(HERE, '..', 'web', 'js', 'ui', 'spec.js'), 'utf8');
  const body = src.slice(src.indexOf('function renderRun()'), src.indexOf('function stepCard('));
  assert.ok(body.indexOf('goalBarHtml(') > 0 && body.indexOf('goalBarHtml(') < body.indexOf('stepCard(r, s, i)'), '目標重述列在步驟卡片上方');
});

test('AC3.2 第一輪作答一起更正目標寫進決策', async () => {
  setEnv();
  const run = engine.start(input('gate', { ticketId: 'T-711' }));
  await settle(run.id);
  const r = engine.answer(run.id, { answers: { Q1: { choice: 'A' }, Q2: { choice: 'B' } }, goal: '改成只做 X' });
  assert.equal(r.goal.text, '改成只做 X');
  assert.equal(r.goal.by, '我');
  assert.deepEqual(r.decisions.map((d) => [d.id, d.q]), [['D1', 'GOAL'], ['D2', 'Q1'], ['D3', 'Q2'], ['D4', 'Q3']]);
  const g = r.decisions[0];
  assert.equal(g.text, '改成只做 X'); assert.equal(g.by, '我'); assert.equal(g.basis, '另外指定');
  const done = await settle(run.id);
  assert.equal(done.status, 'done', done.error);
});

test('AC3.3 未完成的 run 更正目標從 ask 重跑', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FAIL: '4' });
  const run = engine.start(input('gate', { ticketId: 'T-712' }));
  let r = await settle(run.id);
  assert.equal(r.status, 'error');
  assert.equal(r.steps.plan.status, 'error');
  const before = { classify: r.steps.classify, scan: r.steps.scan };
  setEnv({ FAKE_EASY: '1' });
  fs.writeFileSync(promptLog, '');
  engine.correctGoal(run.id, { text: '只做單月匯出' });
  r = await settle(run.id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.steps.classify, before.classify, 'classify 不重跑');
  assert.deepEqual(r.steps.scan, before.scan, 'scan 不重跑');
  assert.equal(r.goal.text, '只做單月匯出');
  assert.deepEqual(r.decisions.map((d) => d.q), ['GOAL', 'Q1']);
  const steps = readLog(promptLog).map((x) => x.step);
  assert.ok(!steps.includes('1') && !steps.includes('2'), `不呼叫第 1、2 步：${steps}`);
  const plan = readLog(promptLog).find((x) => x.step === '4');
  assert.ok(plan.prompt.includes('"q": "GOAL"') && plan.prompt.includes('只做單月匯出'), 'plan 提示詞的決策紀錄包含 GOAL');
});

test('AC3.5 調整中或執行中更正目標回 409', async () => {
  // 情況二：正在執行
  setEnv({ FAKE_EASY: '1' });
  const run = engine.start(input('gate', { ticketId: 'T-713' }));
  rejects(() => engine.correctGoal(run.id, { text: 'Y' }), 409, /執行中/);
  const r0 = await settle(run.id);
  assert.equal(r0.status, 'done', r0.error);
  // 情況三：空白
  rejects(() => engine.correctGoal(run.id, { text: '  ' }), 400, /目標/);
  // 情況一：調整中（停在調整的 ask）
  engine.adjust(run.id, { text: '把 AC2.1 的時間改成 60 秒' });
  const r1 = await settle(run.id);
  assert.equal(r1.status, 'waiting');
  const snap = JSON.stringify(store.loadRun(run.id));
  rejects(() => engine.correctGoal(run.id, { text: 'Y' }), 409, /調整/);
  assert.equal(JSON.stringify(store.loadRun(run.id)), snap, 'run 不變');
  engine.cancel(run.id);
});

test('AC3.6 取消或重跑時 GOAL 決策的去留', async () => {
  const r0 = await doneRun({ ticketId: 'T-714' });
  const base = r0.decisions;
  engine.correctGoal(r0.id, { text: '只做單月' });
  let r = await settle(r0.id);
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['questions', 'ask']);
  assert.equal(r.adjusting.goal, '只做單月');
  assert.equal(r.decisions[base.length].q, 'GOAL');
  engine.cancel(r0.id);
  assert.deepEqual(store.loadRun(r0.id).decisions, base, '取消後和 base 相同（GOAL 消失）');
  engine.correctGoal(r0.id, { text: '只做單月' });
  await settle(r0.id);
  engine.rerun(r0.id, { step: 'ask' });
  r = await settle(r0.id);
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['questions', 'ask']);
  assert.deepEqual(r.decisions.slice(0, base.length), base);
  // T-015：關鍵題才停時這一輪可以回頭的 ADJ 題先照預設記，只看 GOAL
  assert.deepEqual(r.decisions.slice(base.length).filter((d) => !/^ADJ-/.test(d.q)).map((d) => [d.q, d.text]), [['GOAL', '只做單月']], '重跑後 GOAL 依 adjusting.goal 補回，排在 base 之後');
  assert.equal(r.decisions[base.length].q, 'GOAL');
  engine.cancel(r0.id);
});

test('AC3.7 更正目標的輸入方式', () => {
  const run = { steps: { classify: { out: { goalRestated: '讓匯出不再逾時' } } } };
  const o = G.goalAskOpts(run);
  assert.equal(o.input, '讓匯出不再逾時', '預填目前的 goalRestated');
  assert.equal(o.ok, '更正並重跑');
  assert.equal(G.GOAL_TOAST, '已更正目標，重跑中');
  // 等作答頁：題目卡上方的選填欄位，留白就不送
  assert.match(G.goalFieldHtml({ goal: '' }, String), /id="w-goal"/);
  assert.match(G.goalFieldHtml({ goal: '' }, String), /更正目標/);
  assert.deepEqual(G.answerBody({ answers: { Q1: { choice: 'A' } }, by: '我', reply: '', goal: '  ' }), { answers: { Q1: { choice: 'A' } }, by: '我', reply: '' });
  assert.deepEqual(G.answerBody({ answers: {}, by: '我', reply: '', goal: ' 只做 X ' }), { answers: {}, by: '我', reply: '', goal: '只做 X' });
  const src = fs.readFileSync(path.join(HERE, '..', 'web', 'js', 'ui', 'spec.js'), 'utf8');
  const wait = src.slice(src.indexOf('function waitPanel('), src.indexOf('function qCard('));
  assert.ok(wait.includes('goalFieldHtml(') && wait.indexOf('goalFieldHtml(') < wait.indexOf('qCard'), '欄位在題目卡上方');
  for (const k of ['goalAskOpts(', 'GOAL_TOAST', 'answerBody(', "act('goal'", 'ask(']) assert.ok(src.includes(k), `spec.js 用到 ${k}`);
});

test('AC3.8 scan 未完成時更正目標從 scan 重跑', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FAIL: '2' });
  const run = engine.start(input('gate', { ticketId: 'T-715' }));
  let r = await settle(run.id);
  assert.equal(r.status, 'error');
  assert.ok(r.steps.classify.out.goalRestated);
  assert.equal(r.steps.scan.out, undefined);
  setEnv({ FAKE_EASY: '1' });
  fs.writeFileSync(promptLog, '');
  engine.correctGoal(run.id, { text: 'Z' });
  r = await settle(run.id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(!readLog(promptLog).some((x) => x.step === '1'), 'classify 不重跑');
  assert.ok(readLog(promptLog).some((x) => x.step === '2'), '從 scan 重跑');
  assert.deepEqual(r.decisions.filter((d) => d.q === 'GOAL').map((d) => d.text), ['Z']);
});

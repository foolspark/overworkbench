// node --test v2/test/spec-adjfull.test.js — T-010 R9：含新需求的調整從步驟 1 重跑，題目文字和上次相同的沿用上次答案。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine, ymd } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project, store, engine, promptLog;
const ENV_KEYS = ['FAKE_FAIL', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_STALE_VER', 'FAKE_FOLLOWUP', 'FAKE_FIX', 'FAKE_ESCAPE'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, o); };
let hook = null; // 改掃描結果的題目文字（模擬新需求出了新題）
let hits = 0; // hook 改到合併輸出的次數（T-033：題目改從合併輸出來，比對的開頭是合併的）
const changeQ = (...ids) => async (o) => { const x = await runClaude(o); if (o.prompt.startsWith('［步驟 2／影響分析・合併］')) { hits++; for (const q of x.data.questions) if (ids.includes(q.id)) q.question += '（新需求改過）'; } return x; };

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-adjfull-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 1;\n');
  const g = (...a) => execFileSync('git', ['-C', project, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  g('init', '-q'); g('add', '.'); g('commit', '-qm', 'init');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  delete process.env.FAKE_ARGS_LOG;
  promptLog = path.join(tmp, 'prompt.log');
  process.env.FAKE_PROMPT_LOG = promptLog;
  store = createStore(path.join(tmp, 'data'));
  engine = createEngine({ store, runClaude: (o) => (hook ? hook(o) : runClaude(o)) });
});
after(() => { setEnv(); delete process.env.FAKE_PROMPT_LOG; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

async function settle(id, ms = 20000) {
  const t0 = Date.now();
  for (;;) {
    const r = store.loadRun(id);
    // T-015：關鍵題才停會在「草案與審查」停一次給人看文件；這支測試不管那一站，自動按繼續
    // CC-54：關鍵題才停在一次問完結束前會多停一次確認目標與預設；這支測試不管那一站，直接確認
    if (r && r.status === 'waiting' && r.waiting?.confirm && !engine.active.has(id)) { engine.answer(id, {}); continue; }
    if (r && r.status === 'waiting' && r.waiting?.kind === 'continue' && r.waiting.step === 'plan' && r.input.mode === 'gate' && !engine.active.has(id)) { engine.cont(id, {}); continue; }
    if (r && r.status !== 'running' && !engine.active.has(id)) return r;
    if (Date.now() - t0 > ms) throw new Error('等太久：' + JSON.stringify({ status: r?.status, waiting: r?.waiting, error: r?.error }));
    await new Promise((res) => setTimeout(res, 20));
  }
}
const input = (mode, ticketId) => ({ raw: '匯出報表很慢，有時候還會失敗。\n我們想一次匯出整年的資料。', source: {}, project, ticketId, mode, model: 'haiku', owner: '測試者' });
const NEW = '新增需求：匯出完成後也要寄一份到共用信箱';
const rejects = (fn, status, re) => assert.throws(fn, (e) => e.status === status && re.test(e.message));
// gate 跑完的 v1：Q1 選 B、Q2 選 A（必答），Q3 照預設
async function doneGate(ticketId) {
  setEnv();
  const run = engine.start(input('gate', ticketId));
  await settle(run.id);
  engine.answer(run.id, { answers: { Q1: { choice: 'B' }, Q2: { choice: 'A' } } });
  const r = await settle(run.id);
  assert.equal(r.status, 'done', r.error);
  return r;
}
const readPrompts = () => (fs.existsSync(promptLog) ? fs.readFileSync(promptLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('AC9.1 含新需求的調整從步驟 1 重跑', async () => {
  const r0 = await doneGate('T-951');
  fs.writeFileSync(promptLog, '');
  const a = engine.adjust(r0.id, { text: NEW, full: true });
  assert.equal(a.adjusting.full, true);
  assert.deepEqual(a.adjusting.carry, { questions: r0.questions, decisions: r0.decisions });
  for (const s of ['scan', 'ask', 'plan', 'spec']) assert.equal(a.steps[s].status, 'pending', s);
  assert.notEqual(a.steps.classify.status, 'done', 'classify 也重跑');
  const r = await settle(r0.id);
  const steps = readPrompts().map((p) => p.step);
  assert.ok(steps.includes('1') && steps.includes('2'), `分類與掃描重跑：${steps}`);
  const p1 = readPrompts().find((p) => p.step === '1').prompt;
  assert.ok(p1.includes('第 1 次調整新增的需求') && p1.includes(NEW), 'classifyPrompt 標成新增的需求');
  assert.equal(r.input.raw, r0.input.raw, '收件原文不變');
});

test('AC9.2 沿用的題預先選好並可一鍵照上次', async () => {
  const r0 = await doneGate('T-952');
  hits = 0; hook = changeQ('Q3');
  try { engine.adjust(r0.id, { text: NEW, full: true }); var w = await settle(r0.id); } finally { hook = null; }
  assert.equal(hits, 1, 'hook 有觸發：合併的輸出被改到');
  assert.deepEqual([w.waiting.kind, w.waiting.step], ['questions', 'ask']);
  const d0 = (q) => r0.decisions.find((d) => d.q === q);
  const carried = w.questions.filter((q) => q.carried);
  assert.deepEqual(carried.map((q) => [q.id, q.carried.choice, q.carried.id]), [['Q1', 'B', d0('Q1').id], ['Q2', 'A', d0('Q2').id]]);
  engine.answer(r0.id, { acceptPrev: true, by: '企劃' });
  const r = await settle(r0.id);
  assert.equal(r.status, 'done', r.error);
  const d = (q) => r.decisions.find((x) => x.q === q);
  assert.deepEqual([d('Q1').choice, d('Q1').by, d('Q1').assumed], ['B', '企劃', false]);
  assert.deepEqual([d('Q2').choice, d('Q2').by, d('Q2').assumed], ['A', '企劃', false]);
  assert.equal(r.result.file, r0.result.file, '覆寫同一個檔');
  assert.equal(r.result.version, 'v1.1');
  const md = fs.readFileSync(r.result.file, 'utf8');
  const log = md.split('## 變更紀錄\n')[1].split('\n\n')[0].split('\n').filter((l) => l.startsWith('- '));
  assert.equal(log.pop(), `- v1.1 ${ymd()} 調整：${NEW}（新決策 D1–D${r.decisions.length}）`, '變更紀錄列出這次所有決策');
});

test('AC9.3 新題不能用照上次帶過', async () => {
  const r0 = await doneGate('T-953');
  hits = 0; hook = changeQ('Q2');
  try { engine.adjust(r0.id, { text: NEW, full: true }); await settle(r0.id); } finally { hook = null; }
  assert.equal(hits, 1, 'hook 有觸發：合併的輸出被改到');
  rejects(() => engine.answer(r0.id, { acceptPrev: true }), 400, /^還有 1 題要你決定：Q2$/);
  assert.equal(store.loadRun(r0.id).waiting.step, 'ask');
});

test('AC9.4 取消含新需求的調整完整還原', async () => {
  const FIELDS = ['git', 'questions', 'decisions', 'askRound', 'result'];
  const same = (r, r0, label) => {
    assert.equal(r.status, 'done', label); assert.equal(r.adjusting, null, label);
    for (const s of ['classify', 'scan', 'ask', 'plan', 'spec']) assert.deepEqual(r.steps[s], r0.steps[s], `${label}：steps.${s}`);
    for (const f of FIELDS) assert.deepEqual(r[f], r0[f], `${label}：${f}`);
  };
  // 停在 ask
  let r0 = await doneGate('T-954');
  engine.adjust(r0.id, { text: NEW, full: true });
  assert.equal((await settle(r0.id)).waiting.step, 'ask');
  same(engine.cancel(r0.id), r0, 'ask'); same(store.loadRun(r0.id), r0, 'ask（存檔）');
  // 停在草案與審查（T-015：關鍵題才停在這一步停一次給人看文件）
  setEnv({ FAKE_EASY: '1' });
  const run = engine.start(input('gate', 'T-955'));
  r0 = await settle(run.id);
  assert.equal(r0.status, 'done', r0.error);
  engine.adjust(r0.id, { text: NEW, full: true });
  let r;
  for (let t = Date.now(); ; ) {
    r = store.loadRun(r0.id);
    if (r.status !== 'running' && !engine.active.has(r0.id)) {
      if (r.waiting?.kind === 'questions') { engine.answer(r0.id, { acceptPrev: true }); continue; }
      break;
    }
    assert.ok(Date.now() - t < 20000, '等太久');
    await new Promise((res) => setTimeout(res, 20));
  }
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  same(engine.cancel(r0.id), r0, 'plan');
});

test('AC9.5 含新需求的調整可從分類重跑並保留上次答案', async () => {
  const r0 = await doneGate('T-956');
  engine.adjust(r0.id, { text: NEW, full: true });
  assert.equal((await settle(r0.id)).waiting.step, 'ask');
  const re = engine.rerun(r0.id, { step: 'classify' });
  assert.deepEqual(re.questions, []); assert.deepEqual(re.decisions, []);
  assert.deepEqual(re.adjusting.carry, { questions: r0.questions, decisions: r0.decisions });
  const r = await settle(r0.id);
  assert.equal(r.waiting?.step, 'ask');
  assert.ok(r.questions.some((q) => q.carried), '重跑後 carried 照樣帶出');
  // 沒勾 full 的調整：照舊 409
  const b0 = await doneGate('T-957');
  engine.adjust(b0.id, { text: '把 AC2.1 的時間改成 60 秒' });
  assert.equal((await settle(b0.id)).waiting.step, 'ask');
  rejects(() => engine.rerun(b0.id, { step: 'classify' }), 409, /^調整中不能從分類或掃描重跑$/);
});

test('AC9.6 全自動沿用上次答案不標未確認', async () => {
  // 上一版在關鍵題才停回答過 Q1＝B；這次用全自動做含新需求的調整（T-015：全自動不停）
  const r0 = await doneGate('T-958');
  store.saveRun({ ...store.loadRun(r0.id), input: { ...r0.input, mode: 'auto' } });
  hits = 0; hook = changeQ('Q2', 'Q3');
  try { engine.adjust(r0.id, { text: NEW, full: true }); var r = await settle(r0.id); } finally { hook = null; }
  assert.equal(hits, 1, 'hook 有觸發：合併的輸出被改到');
  assert.equal(r.status, 'done', r.error);
  const d = r.decisions.find((x) => x.q === 'Q1');
  assert.deepEqual([d.choice, d.assumed], ['B', false], '沿用上次的答案、不標未確認');
  const q2 = r.decisions.find((x) => x.q === 'Q2');
  assert.deepEqual([q2.by, q2.assumed], ['AI', true], '改過的必答題照建議、標未確認');
});

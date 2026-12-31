// node --test v2/test/spec-review-gate.test.js — T-024：第 5 步細分後補細節一次、審查只擋會做錯（blocker）與程式檢查、
// 第 2 輪起只審上一輪的 blocker 與改到的條目、到上限沒過就停下讓人選（再修訂並審查一輪／照樣寫檔）、沒通過的 spec 看得出來。
// 注入的 runClaude：有 handler 的提示詞直接回假資料，其餘交給假 claude（spec-fake-claude.js）；每次呼叫都記下 tools 與提示詞。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine, roundPass, refIds, trimEdges, scopeLate, EDGE_MAX } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { CHECKLIST, reviewPrompt } from '../core/spec/flow/prompts.js';
import { upsertSpecTicket } from '../core/issues.js';
import { reviewWaitHtml, unpassed, doneToastText } from '../web/js/spec-metrics-map.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project, argsLog;
const ENV_KEYS = ['FAKE_FIX5', 'FAKE_EASY', 'FAKE_POLISH'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, { FAKE_EASY: '1' }, o); };
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-gate-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'docs', 'specs'), { recursive: true });
  argsLog = path.join(tmp, 'args.log');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '5';
  process.env.FAKE_ARGS_LOG = argsLog;
  setEnv();
});
after(() => { for (const k of ENV_KEYS) delete process.env[k]; delete process.env.FAKE_ARGS_LOG; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const head = (o) => (o.prompt.match(/^［步驟 (\d)／([^］]*)］/) || []).slice(1).join('／');
const pass = () => CHECKLIST.map((item) => ({ item, pass: true, note: '' }));
const review = (o) => ({ checklist: pass(), fixes: [], escapes: [], canStart: true, ...o });
const BLOCKER = { target: 'AC3.2', problem: '通知信寄給誰沒寫', suggestion: '寄給按下匯出的人', severity: 'blocker', again: '' };
function setup(handlers = {}) {
  const store = createStore(path.join(tmp, `data-${Math.random().toString(36).slice(2)}`));
  const calls = [], count = {};
  const fake = async (o) => {
    const h = head(o), who = o.agent || 'main', k = `${h}|${who}`;
    count[k] = (count[k] || 0) + 1;
    calls.push({ h, who, tools: o.tools, prompt: o.prompt, model: o.model });
    if (handlers[h]) return { data: await handlers[h](o, count[k]), cost: 0.01, turns: 1 };
    const { agent, ...rest } = o;
    return runClaude(rest);
  };
  return { store, engine: createEngine({ store, runClaude: fake }), calls };
}
const idle = (r) => r.status !== 'running';
async function settle(store, engine, id, stop = (r) => r.status === 'waiting' && r.waiting?.kind === 'review') {
  for (let i = 0; i < 3000; i++) {
    const r = store.loadRun(id);
    if (!engine.active.has(id)) {
      if (stop(r)) return r;
      if (r.status === 'waiting' && r.waiting?.confirm) { engine.answer(id, {}); continue; }
      if (r.status === 'waiting' && r.waiting?.kind === 'questions') { engine.answer(id, { endAsk: true }); continue; }
      if (r.status === 'waiting' && r.waiting?.kind === 'continue') { engine.cont(id, {}); continue; }
      if (idle(r)) return r;
    }
    await new Promise((s) => setTimeout(s, 15));
  }
  throw new Error('等太久');
}
const input = (ticketId, extra = {}) => ({ raw: '匯出報表很慢', source: {}, project, ticketId, mode: 'auto', model: 'haiku', owner: '', ...extra });
const readArgs = () => (fs.existsSync(argsLog) ? fs.readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const toolsArg = (c) => c.args[c.args.indexOf('--tools') + 1];
const s5 = (calls) => calls.filter((c) => c.h.startsWith('5／') && c.h !== '5／邊界審查').map((c) => c.h);
const logs = (r) => r.steps.spec.log.map((l) => l.text);

// ── S1 補細節 ─────────────────────────────────────────
test('AC1.1 細分後補細節一次', async () => {
  setEnv();
  fs.writeFileSync(argsLog, '');
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-301')).id);
  assert.equal(r.status, 'done');
  assert.deepEqual(s5(calls).slice(0, 3), ['5／細分', '5／補細節', '5／自我審查']);
  assert.equal(s5(calls).filter((h) => h === '5／補細節').length, 1);
  const pc = calls.find((c) => c.h === '5／補細節');
  assert.equal(pc.tools, 'none');
  assert.match(pc.prompt, /不准刪條目/);
  assert.match(pc.prompt, /不准改方向/);
  const a = readArgs().find((c) => c.step === '5' && c.name === '補細節');
  assert.equal(toolsArg(a), '');
  assert.ok(a.args.join(' ').includes('"removed"'));
  const vs = fs.readdirSync(path.join(store.dataDir, 'runs', r.id, 'versions'));
  const i = vs.findIndex((f) => f.endsWith('spec-detail.json'));
  assert.ok(i >= 0 && vs[i + 1].endsWith('spec-polish.json'), vs.join(','));
});

test('AC1.2 補細節不刪條目、編號對照照舊', async () => {
  setEnv({ FAKE_POLISH: 'drop' });
  let { store, engine, calls } = setup();
  let r = await settle(store, engine, engine.start(input('T-302')).id);
  assert.ok(r.steps.spec.out.acceptance.some((a) => a.id === 'AC1.1'), 'AC1.1 沒被刪');
  assert.ok(logs(r).includes('補細節不准刪條目，忽略：AC1.1'));
  setEnv({ FAKE_POLISH: 'dangle' });
  ({ store, engine, calls } = setup());
  r = await settle(store, engine, engine.start(input('T-303')).id);
  const seq = s5(calls);
  assert.equal(seq[seq.indexOf('5／補細節') + 1], '5／編號修補');
  assert.ok(logs(r).some((t) => t.startsWith('補細節後編號對照沒過')));
});

test('AC1.3 接回時不重跑補細節', async () => {
  setEnv();
  let failOnce = true;
  const { store, engine, calls } = setup({
    '5／自我審查': (o) => { if (o.agent && failOnce) { failOnce = false; throw new Error('額度用完'); } return review(); },
  });
  const run = engine.start(input('T-304', { cross: { agent: 'gemini', primary: 'claude' } }));
  let r = await settle(store, engine, run.id, (x) => x.status === 'waiting' && x.waiting?.kind === 'cross' && x.waiting.step === 'spec');
  engine.crossChoice(run.id, 'retry');
  r = await settle(store, engine, run.id);
  assert.equal(r.status, 'done');
  assert.equal(s5(calls).filter((h) => h === '5／補細節').length, 1);
});

// ── S2 審查只擋會做錯 ─────────────────────────────────
test('AC2.1 審查提示詞只要 blocker', () => {
  const run = { input: { ticketId: 'T-9', raw: 'x', source: {}, mode: 'gate' }, steps: { classify: { out: {} }, scan: { out: {} }, plan: {}, spec: {} }, decisions: [], notes: [] };
  const p = reviewPrompt(run, '# SPEC T-9', {}, { title: '［步驟 5／自我審查］', notes: 'spec', prior: [] });
  assert.match(p, /只列會讓開發做錯或卡住的問題（blocker），盡量一次列完/);
  assert.match(p, /清單有項目沒過時，必須在 fixes 列對應的 blocker/);
  assert.doesNotMatch(p, /其他值得一提的標 minor/);
});

test('AC2.2 只有小建議時直接通過', async () => {
  setEnv({ FAKE_FIX5: 'minor' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-305')).id);
  assert.equal(r.status, 'done');
  assert.equal(r.steps.spec.passed, true);
  assert.equal(r.steps.spec.rounds.length, 1);
  assert.ok(!s5(calls).includes('5／修訂'));
  assert.match(r.steps.spec.markdown, /💡/);
});

test('AC3.1 通過只看 blocker 與程式檢查', () => {
  const ok = [{ ok: true, item: 'a' }];
  const failList = pass().map((c, i) => (i ? c : { ...c, pass: false, note: 'x' }));
  assert.equal(roundPass(review({ checklist: failList, canStart: false }), ok), true);
  assert.equal(roundPass(review({ fixes: [BLOCKER] }), ok), false);
  assert.equal(roundPass(review(), [{ ok: false, item: 'b' }]), false);
  assert.equal(roundPass(review(), [{ ok: true, warn: true, item: 'c' }]), true);
});

// ── S3 第 2 輪起只審改到的 ─────────────────────────────
test('AC4.1 第 2 輪起只審改到的地方', async () => {
  setEnv({ FAKE_FIX5: '1' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-306')).id);
  assert.equal(r.status, 'done');
  const rv = calls.filter((c) => c.h === '5／自我審查');
  assert.equal(rv.length, 2);
  assert.doesNotMatch(rv[0].prompt, /上一輪的 blocker/);
  assert.doesNotMatch(rv[0].prompt, /這次改到的條目/);
  assert.match(rv[1].prompt, /上一輪的 blocker/);
  assert.match(rv[1].prompt, /通知信寄給誰沒寫/);
  assert.match(rv[1].prompt, /這次改到的條目：AC3\.2/);
  assert.match(rv[1].prompt, /只准報上一輪 blocker 沒修好的，和改到的條目本身有錯或和其他條目矛盾的；沒改到的條目不准再列/);
});

test('AC4.2 補回的條目算改到', () => {
  const run = { input: { ticketId: 'T-9', raw: 'x', source: {}, mode: 'gate' }, steps: { classify: { out: {} }, scan: { out: {} }, plan: {}, spec: {} }, decisions: [], notes: [] };
  const p = reviewPrompt(run, '# SPEC T-9', {}, { title: '［步驟 5／自我審查］', notes: 'spec', prior: [{ round: 1, severity: 'blocker', target: 'AC3.2', problem: 'p', suggestion: 's' }], touched: ['AC3.2', 'R3'] });
  assert.match(p, /這次改到的條目：AC3\.2、R3/);
});

// ── S4 到上限停下與選擇 ───────────────────────────────
test('AC5.1 到上限沒過就停', async () => {
  for (const mode of ['gate', 'auto']) {
    setEnv({ FAKE_FIX5: 'always' });
    const { store, engine } = setup();
    const r = await settle(store, engine, engine.start(input(mode === 'gate' ? 'T-307' : 'T-308', { mode })).id);
    assert.equal(r.status, 'waiting', mode);
    assert.deepEqual({ kind: r.waiting.kind, step: r.waiting.step }, { kind: 'review', step: 'spec' });
    assert.ok(!r.result, "沒有寫檔結果");
    assert.equal(fs.readdirSync(path.join(project, 'docs', 'specs')).filter((f) => f.startsWith(mode === 'gate' ? 'T-307' : 'T-308')).length, 0);
    assert.ok(logs(r).includes('已到上限 3 輪仍未通過，停下來等你選'));
    assert.equal(r.steps.spec.hold.rounds.length, 3);
    assert.ok(r.steps.spec.hold.spec.acceptance.length);
  }
});

test('AC5.2 再修訂並審查一輪', async () => {
  setEnv();
  const { store, engine, calls } = setup({ '5／自我審查': (o, n) => review({ fixes: n <= 4 ? [BLOCKER] : [] }) });
  const run = engine.start(input('T-309'));
  await settle(store, engine, run.id);
  engine.reviewChoice(run.id, { choice: 'again', note: '照建議修' });
  let r = await settle(store, engine, run.id);
  assert.equal(r.waiting?.kind, 'review', '第 4 輪還有 blocker，再停一次');
  assert.equal(r.steps.spec.hold.rounds.length, 4);
  const rev = calls.filter((c) => c.h === '5／修訂');
  assert.match(rev[rev.length - 1].prompt, /照建議修/);
  engine.reviewChoice(run.id, { choice: 'again' });
  r = await settle(store, engine, run.id);
  assert.equal(r.status, 'done');
  assert.equal(r.steps.spec.passed, true);
  assert.equal(r.steps.spec.rounds.length, 5);
  assert.match(calls.filter((c) => c.h === '5／自我審查').pop().prompt, /這次改到的條目/);
});

test('AC5.2b 再修訂沒改任何條目：不再審同一份，直接停下', async () => {
  setEnv({ FAKE_FIX5: 'always' });
  const { store, engine, calls } = setup({ '5／修訂': () => ({}) });
  const run = engine.start(input('T-313'));
  await settle(store, engine, run.id);
  const reviews = s5(calls).filter((h) => h === '5／自我審查').length;
  engine.reviewChoice(run.id, { choice: 'again' });
  const r = await settle(store, engine, run.id);
  assert.deepEqual({ kind: r.waiting?.kind, step: r.waiting?.step }, { kind: 'review', step: 'spec' });
  assert.equal(s5(calls).filter((h) => h === '5／自我審查').length, reviews, '沒有多花一輪審查');
  assert.equal(r.steps.spec.hold.rounds.length, 3);
  assert.ok(logs(r).includes('修訂沒有改任何條目，不再審同一份，停下來等你選'));
});

test('AC5.3 照樣寫檔', async () => {
  setEnv({ FAKE_FIX5: 'always' });
  const { store, engine } = setup();
  const run = engine.start(input('T-310'));
  await settle(store, engine, run.id);
  engine.reviewChoice(run.id, { choice: 'write' });
  const r = await settle(store, engine, run.id);
  assert.equal(r.status, 'done');
  assert.equal(r.steps.spec.passed, false);
  assert.equal(r.steps.spec.rounds.length, 3);
  assert.ok(fs.existsSync(r.result.file));
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /還不能只靠這份 spec 開工/);
  assert.equal(r.steps.spec.hold, undefined);
});

test('AC5.4 審查選擇的防呆', async () => {
  setEnv();
  const { store, engine } = setup();
  const run = engine.start(input('T-311'));
  const r0 = await settle(store, engine, run.id);
  assert.equal(r0.status, 'done');
  assert.throws(() => engine.reviewChoice(run.id, { choice: 'again' }), (e) => e.status === 409);
  setEnv({ FAKE_FIX5: 'always' });
  const b = setup();
  const run2 = b.engine.start(input('T-312'));
  const before = await settle(b.store, b.engine, run2.id);
  assert.throws(() => b.engine.reviewChoice(run2.id, { choice: 'nope' }), (e) => e.status === 400);
  assert.deepEqual(b.store.loadRun(run2.id).waiting, before.waiting);
});

test('AC5.5 停下時的等待卡', () => {
  const r = {
    waiting: { kind: 'review', step: 'spec' },
    steps: { spec: { hold: { rounds: [{ n: 3, review: { fixes: [BLOCKER, { target: 'AC1.1', problem: '措辭', suggestion: 'x', severity: 'minor' }] }, lint: [{ ok: false, item: '每條需求都有驗收條件', note: '沒有 AC：R3' }, { ok: true, item: 'y' }] }] } } },
  };
  const esc = (s) => String(s);
  const h = reviewWaitHtml(r, esc);
  assert.match(h, /審查跑了 3 輪還沒通過/);
  assert.match(h, /AC3\.2/); assert.match(h, /通知信寄給誰沒寫/); assert.match(h, /寄給按下匯出的人/);
  assert.doesNotMatch(h, /措辭/);
  assert.match(h, /每條需求都有驗收條件/); assert.match(h, /沒有 AC：R3/);
  assert.match(h, /<textarea id="w-note"/);
  assert.match(h, /id="w-review-again"[^>]*>再修訂並審查一輪</);
  assert.match(h, /id="w-review-write"[^>]*>照樣寫檔</);
  const src = fs.readFileSync(path.join(HERE, '..', 'web', 'js', 'ui', 'spec.js'), 'utf8');
  assert.match(src, /act\('review', \{ choice: 'again'/);
  assert.match(src, /act\('review', \{ choice: 'write'/);
  const route = fs.readFileSync(path.join(HERE, '..', '..', 'features', 'spec', 'server', 'spec.js'), 'utf8');
  assert.match(route, /action === 'review'/);
});

// ── S5 沒通過看得出來 ─────────────────────────────────
test('AC6.1 沒通過的 spec 標題與通知看得出來', () => {
  const bad = { status: 'done', steps: { spec: { passed: false } } };
  assert.equal(unpassed(bad), true);
  assert.equal(unpassed({ status: 'done', steps: { spec: { passed: true } } }), false);
  assert.equal(unpassed({ status: 'done', steps: { spec: {} } }), false);
  assert.equal(doneToastText('T-1', bad), 'T-1 的 spec 寫出了，但審查沒通過');
  // 依據 T-042（S6，R6／D16）：頂列三顆需求鈕收成一顆「需求」，通知改指它
  assert.equal(doneToastText('T-1', { status: 'done', steps: { spec: { passed: true } } }), 'T-1 的 spec 產出了，按頂列的「需求」查看');
  const src = fs.readFileSync(path.join(HERE, '..', 'web', 'js', 'ui', 'spec.js'), 'utf8');
  assert.match(src, /審查未通過/);
  assert.match(src, /規格已寫出，但審查沒通過/, '結果卡也看得出沒通過');
  assert.match(src, /doneToastText\(/);
});

test('AC6.2 沒通過的待辦標成待決定', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'iss-'));
  await upsertSpecTicket(dir, { id: 'T-1', title: 'a', spec: 'docs/specs/T-1_a.md', acCount: 3, unpassed: true });
  await upsertSpecTicket(dir, { id: 'T-2', title: 'b', spec: 'docs/specs/T-2_b.md', acCount: 3, unpassed: true, asks: ['問題一（A／B）'] });
  await upsertSpecTicket(dir, { id: 'T-3', title: 'c', spec: 'docs/specs/T-3_c.md', acCount: 3 });
  const lines = fs.readFileSync(path.join(dir, 'ISSUES.md'), 'utf8').split('\n');
  const l1 = lines.find((l) => l.includes(' T-1 ')), l2 = lines.find((l) => l.includes(' T-2 ')), l3 = lines.find((l) => l.includes(' T-3 '));
  assert.ok(l1.startsWith('- [?] T-1 '));
  assert.match(l1, /下一步：spec 審查沒通過，先用需求規格的「調整」修掉 ❌ 項目，再照 spec 從 S1 開始開發｜/);
  assert.ok(l2.startsWith('- [?] T-2 '));
  assert.match(l2, /下一步：spec 審查沒通過，先用需求規格的「調整」修掉 ❌ 項目，回覆下方 1 個待確認，再照 spec 從 S1 開始開發｜/);
  assert.equal(l3, '- [ ] T-3 〔Claude〕〔執行〕c｜優先：中｜下一步：照 spec 從 S1 開始開發｜完成：spec 的 3 條 AC 都有 commit 與驗證證據，回顧文件已寫（docs/specs/T-3_回顧.md）｜spec：docs/specs/T-3_c.md');
});

// ── CC-66 第 1 輪邊界審查 ─────────────────────────────
test('CC-66 沒開交叉審查時第 1 輪另跑邊界審查，blocker 併進第 1 輪', async () => {
  setEnv();
  const EDGE = { target: 'R1', problem: '斜線指令寫進紀錄的訊息會被當成使用者訊息', suggestion: '排除 <command-name> 開頭的訊息', severity: 'blocker', again: '' };
  const { store, engine, calls } = setup({ '5／邊界審查': (o, n) => review({ fixes: n === 1 ? [EDGE] : [] }) });
  const r = await settle(store, engine, engine.start(input('T-320', { review: 'simple' })).id);
  assert.equal(r.status, 'done');
  const edge = calls.filter((c) => c.h === '5／邊界審查');
  assert.equal(edge.length, 1, '只在第 1 輪跑');
  assert.equal(edge[0].tools, 'none');
  assert.match(edge[0].prompt, /系統或工具自動插入/);
  const [r1, r2] = r.steps.spec.rounds;
  assert.equal(r1.pass, false);
  assert.ok(r1.review.fixes.some((f) => f.problem === EDGE.problem && f.by === '邊界審查'));
  assert.equal(r2.pass, true);
});

test('CC-66 開了交叉審查也照樣跑邊界審查，blocker 併進第 1 輪', async () => {
  setEnv();
  const EDGE = { target: 'R1', problem: '交叉審查時的邊界問題', suggestion: '補', severity: 'blocker' };
  const { store, engine, calls } = setup({ '5／自我審查': () => review(), '5／邊界審查': (o, n) => review({ fixes: n === 1 ? [EDGE] : [] }) });
  const r = await settle(store, engine, engine.start(input('T-321', { cross: { agent: 'gemini', primary: 'claude' } })).id);
  assert.equal(calls.filter((c) => c.h === '5／邊界審查').length, 5, '標準 5 次');
  assert.ok(calls.some((c) => c.h === '5／自我審查' && c.who === 'gemini'), '第二家照常審');
  const r1 = (r.steps.spec.rounds || r.steps.spec.hold?.rounds)[0];
  assert.ok(r1.review.fixes.some((f) => f.problem === EDGE.problem && f.by === '邊界審查'));
});

test('CC-66 邊界審查失敗不擋，照主審查判定', async () => {
  setEnv();
  const { store, engine } = setup({ '5／邊界審查': () => { throw new Error('逾時'); } });
  const r = await settle(store, engine, engine.start(input('T-322')).id);
  assert.equal(r.status, 'done');
  assert.equal(r.steps.spec.passed, true);
  assert.ok(logs(r).some((t) => t.startsWith('邊界審查失敗，略過')));
});
// ── CC-69 審查深度三檔：邊界審查全用 haiku，簡易 1 次、標準 5 次（預設）、詳盡 10 次，同時跑 ─────
const edgeRuns = async (extra, handlers = {}) => {
  setEnv();
  const { store, engine, calls } = setup({ '5／邊界審查': () => review(), ...handlers });
  const r = await settle(store, engine, engine.start(input(`T-3${Math.floor(Math.random() * 90) + 30}`, extra)).id);
  return { r, edge: calls.filter((c) => c.h === '5／邊界審查'), calls };
};

test('CC-69 三檔的邊界審查次數：簡易 1、標準 5、詳盡 10，都用 haiku', async () => {
  for (const [review, n] of [['simple', 1], ['standard', 5], ['detail', 10]]) {
    const { r, edge, calls } = await edgeRuns({ model: 'opus', review });
    assert.equal(r.status, 'done', review);
    assert.equal(edge.length, n, review);
    assert.ok(edge.every((c) => c.model === 'haiku'), review);
    assert.equal(calls.find((c) => c.h === '5／自我審查').model, 'opus');
  }
});

test('CC-69 沒帶審查深度（舊紀錄）照標準跑 5 次，input 不多欄位', async () => {
  const { r, edge } = await edgeRuns({});
  assert.ok(!('review' in r.input));
  assert.equal(edge.length, 5);
});

test('CC-69 多次邊界審查的 blocker 全部併進第 1 輪，部分失敗不擋', async () => {
  const B = (k) => ({ target: `R${k}`, problem: `問題 ${k}`, suggestion: '補上', severity: 'blocker', again: '' });
  const { r } = await edgeRuns({ review: 'standard' }, { '5／邊界審查': (o, n) => { if (n === 2) throw new Error('逾時'); return review({ fixes: [B(n)] }); } });
  const got = r.steps.spec.rounds[0].review.fixes.filter((f) => f.by === '邊界審查').map((f) => f.problem).sort();
  assert.deepEqual(got, ['問題 1', '問題 3', '問題 4', '問題 5']);
  assert.ok(r.steps.spec.log.some((l) => l.text.startsWith('邊界審查失敗，略過')));
});

test('CC-69 表單的審查深度三檔旁邊顯示預估效果', async () => {
  const { reviewDepthOptions } = await import('../web/js/spec-metrics-map.js');
  const o = reviewDepthOptions();
  assert.deepEqual(o.map((x) => x.value), ['simple', 'standard', 'detail']);
  assert.deepEqual(o.map((x) => x.name), ['簡易', '標準', '詳盡']); // 選項本身只寫名稱
  for (const x of o) { assert.match(x.desc, /token 約 \d+(\.\d)? 倍，\S/); assert.doesNotMatch(x.desc, /%/); } // 效果寫在旁邊、只用定性說法
  const { depthDesc } = await import('../web/js/spec-metrics-map.js');
  assert.equal(depthDesc('detail'), o[2].desc); assert.equal(depthDesc(undefined), o[1].desc);
});

// ── CC-107 第 5 步在 3 輪內收斂 ───────────────────────
test('CC-107 refIds 抽出 target 裡的 R／AC／S／B／D 編號', () => {
  assert.deepEqual(refIds('S9／R12／AC12.7、AC12.9'), ['S9', 'R12', 'AC12.7', 'AC12.9']);
  assert.deepEqual(refIds('決策紀錄 D14、D20（B13 推油門）'), ['D14', 'D20', 'B13']);
  assert.deepEqual(refIds('做法摘要 斷線歸因'), []);
  assert.deepEqual(refIds('PrefR1 RS2 AC1'), ['AC1']);
});

test('CC-107 邊界審查的 blocker 依編號去重、主審查列過的不收、多數報到的排前面、最多 EDGE_MAX 條', () => {
  const f = (target, problem = target) => ({ target, problem, suggestion: 's', severity: 'blocker' });
  const main = [f('AC1.1', '主審查')];
  const edges = [f('AC12.2／S9', 'a'), f('AC1.1', '和主審查同一條'), f('S9', 'b'), f('AC12.2', 'c'), f('R3', 'd'), f('AC12.2、AC12.3', 'e'), f('S9 切片', 'g')];
  const { kept, dropped } = trimEdges(main, edges);
  assert.deepEqual(kept.map((x) => x.problem), ['a', 'b', 'd']); // AC12.2 三次、S9 兩次、R3 一次
  assert.equal(dropped, 4);
  const many = Array.from({ length: 20 }, (_, i) => f(`R${i + 1}`));
  assert.equal(trimEdges([], many).kept.length, EDGE_MAX);
  assert.deepEqual(trimEdges([], [f('', '沒有 target 一'), f('', '沒有 target 二')]).kept.length, 2);
});

test('CC-107 第 2 輪起只有上一輪 blocker、改到的條目、again 的算 blocker，其他降成 minor 標 late', () => {
  const f = (target, extra = {}) => ({ target, problem: 'p', suggestion: 's', severity: 'blocker', again: '', ...extra });
  const prior = [{ round: 1, severity: 'blocker', target: 'AC3.2／S3', problem: 'p', suggestion: 's' }, { round: 1, severity: 'blocker', target: '做法摘要 斷線歸因', problem: 'p', suggestion: 's' }];
  const fixes = [f('AC3.2'), f('S3 的擋住'), f('R5'), f('AC9.1'), f('AC7.1', { again: '第 1 輪：還沒修' }), f('假設：Relay 閒置'), f('做法摘要 斷線歸因 (2)'), f('AC8.8', { severity: 'minor' })];
  const out = scopeLate(fixes, { prior, touched: ['R5', 'H2'] });
  assert.deepEqual(out.map((x) => x.severity), ['blocker', 'blocker', 'blocker', 'minor', 'blocker', 'blocker', 'blocker', 'minor']);
  assert.equal(out[3].late, true);
  assert.equal(out[7].late, undefined, '原本就是 minor 的不標 late');
  assert.deepEqual(scopeLate(fixes, { prior, touched: null }), fixes, '第 1 輪不動');
});

test('CC-107 第 2 輪新挑的問題不擋通過，列成小建議', async () => {
  setEnv();
  const NEW = { target: 'AC1.2', problem: '第 2 輪才挑的新問題', suggestion: '補', severity: 'blocker', again: '' };
  const { store, engine } = setup({ '5／自我審查': (o, n) => review({ fixes: n === 1 ? [BLOCKER] : [NEW] }) });
  const r = await settle(store, engine, engine.start(input('T-900')).id);
  assert.equal(r.status, 'done');
  const [r1, r2] = r.steps.spec.rounds;
  assert.equal(r1.pass, false);
  assert.equal(r2.pass, true);
  assert.deepEqual(r2.review.fixes.map((x) => [x.severity, x.late]), [['minor', true]]);
  assert.ok(logs(r).includes('第 2 輪有 1 件新發現不在上一輪 blocker 與改到的條目裡，降成小建議'));
});

test('CC-107 第 1 輪的邊界審查 blocker 去重後才併進來', async () => {
  const B = { target: 'AC2.2', problem: '零筆時表頭語系沒寫', suggestion: '補', severity: 'blocker', again: '' };
  const { r } = await edgeRuns({ review: 'standard' }, { '5／邊界審查': () => review({ fixes: [B] }) });
  assert.equal(r.steps.spec.rounds[0].review.fixes.filter((f) => f.by === '邊界審查').length, 1);
  assert.ok(logs(r).includes('邊界審查 5 條 blocker 去重後留 1 條'));
});

test('CC-107 程式檢查沒過時，第 1 輪審查前先修一次、不算一輪', async () => {
  setEnv();
  const empty = () => ({ title: '', summary: '', commitExample: '', requirements: [], acceptance: [], outOfScope: [], baseline: [], impactMap: [], slices: [], assumptions: [], removed: [] });
  const AC22 = { id: 'AC2.2', req: 'R2', given: '0 筆', when: '按下匯出', then: '產出只有表頭的檔案', test: 'AC2.2 零筆只有表頭' };
  const { store, engine, calls } = setup({
    '5／補細節': () => ({ ...empty(), acceptance: [{ ...AC22, kind: '正向' }] }), // 讓 R2 缺邊界案例
    '5／檢查修補': () => ({ ...empty(), acceptance: [{ ...AC22, kind: '邊界' }] }),
  });
  const r = await settle(store, engine, engine.start(input('T-901')).id);
  assert.equal(r.status, 'done');
  assert.deepEqual(s5(calls).slice(0, 4), ['5／細分', '5／補細節', '5／檢查修補', '5／自我審查']);
  const lp = calls.find((c) => c.h === '5／檢查修補');
  assert.equal(lp.tools, 'none');
  assert.match(lp.prompt, /每條需求都有正向和邊界/);
  assert.doesNotMatch(lp.prompt, /審查結果：/);
  assert.deepEqual(r.steps.spec.lintFix.changed, ['AC2.2']);
  assert.equal(r.steps.spec.rounds.length, 1);
  assert.equal(r.steps.spec.rounds[0].pass, true);
});

// node --test v2/test/spec-cross.test.js — T-014 v2：需求規格交叉審查（第 5 步每輪兩家平行審、第 3 步每輪補題、第二家失敗暫停）
// 注入的 runClaude：要驗的那幾支提示詞直接回假資料（照 o.agent 分主 AI／第二家），其餘交給假 claude（spec-fake-claude.js）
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
import { CHECKLIST } from '../core/spec/flow/prompts.js';
import { mergeReviews } from '../core/spec/flow/cross.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cross-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'docs', 'specs'), { recursive: true });
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '5';
  process.env.FAKE_EASY = '1';
});
after(() => { delete process.env.FAKE_EASY; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const CROSS = { agent: 'gemini', primary: 'claude' };
const head = (o) => (o.prompt.match(/^［步驟 (\d)／([^］]*)］/) || []).slice(1).join('／');
const pass = () => CHECKLIST.map((item) => ({ item, pass: true, note: '' }));
// handlers：{ '5／自我審查': (o, n) => data } 之類；n＝這支提示詞第幾次（每個 agent 分開數）。回 { engine, store, calls }
function setup(handlers = {}, { costs = {} } = {}) {
  const store = createStore(path.join(tmp, `data-${Math.random().toString(36).slice(2)}`));
  const calls = [], count = {};
  const fake = async (o) => {
    const h = head(o), who = o.agent || 'main', k = `${h}|${who}`;
    count[k] = (count[k] || 0) + 1;
    const c = { h, who, start: Date.now(), hasAgent: 'agent' in o };
    calls.push(c);
    if (handlers[h]) {
      await new Promise((r) => setTimeout(r, 40));
      const data = await handlers[h](o, count[k]);
      c.end = Date.now();
      return { data, cost: who in costs ? costs[who] : 0.01, turns: 1 };
    }
    const { agent, ...rest } = o;
    const r = await runClaude(rest);
    c.end = Date.now();
    return r;
  };
  return { store, engine: createEngine({ store, runClaude: fake }), calls };
}
async function settle(store, engine, id) {
  for (let i = 0; i < 3000; i++) {
    const r = store.loadRun(id);
    if (r.status === 'waiting' && r.waiting?.confirm && !engine.active.has(id)) { engine.answer(id, {}); continue; }
    if (r.status === 'waiting' && r.waiting?.kind === 'continue' && !engine.active.has(id)) { engine.cont(id, {}); continue; }
    if (r.status === 'waiting' && r.waiting?.kind === 'questions' && !engine.active.has(id)) { engine.answer(id, { endAsk: true }); continue; } // 每步確認模式的題：結束提問帶過
    if (r.status !== 'running' && !engine.active.has(id)) return r;
    await new Promise((s) => setTimeout(s, 15));
  }
  throw new Error('等太久');
}
const input = (extra = {}) => ({ raw: '匯出報表很慢', source: {}, project, ticketId: 'T-14', mode: 'auto', model: 'haiku', owner: '', ...extra });
const review = (o) => ({ checklist: pass(), fixes: [], escapes: [], canStart: true, ...o });

// ── S2：第 5 步每輪兩家平行審並合併 ───────────────────────────────
test('AC3.1 第 5 步每輪兩家平行審並依規則合併', async () => {
  const F1 = { target: 'AC1.1', problem: 'p1', suggestion: 's1' }, F2 = { target: 'AC2.1', problem: 'p2', suggestion: 's2' }, E1 = { missing: 'm1', suggestion: 's', shouldBeAsked: 'x' };
  const { store, engine, calls } = setup({
    '5／自我審查': (o) => (o.agent === 'gemini'
      ? review({ checklist: pass().map((c, i) => (i === 0 ? { ...c, pass: false, note: 'n' } : c)), fixes: [F2], escapes: [E1], canStart: false })
      : review({ fixes: [F1] })),
    '5／修訂': () => null,
  });
  const r0 = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
  const rv = calls.filter((c) => c.h === '5／自我審查').slice(0, 2);
  assert.deepEqual(rv.map((c) => c.who).sort(), ['gemini', 'main']);
  assert.ok(Math.max(...rv.map((c) => c.start)) < Math.min(...rv.map((c) => c.end)), '第二次在第一次 resolve 前就開始');
  const rounds0 = r0.steps.spec.rounds || r0.steps.spec.hold.rounds; // T-024：每輪都有 blocker，到上限停下（rounds 在 hold）
  const first = rounds0[0].review;
  assert.equal(first.checklist[0].pass, false);
  assert.match(first.checklist[0].note, /〔gemini〕n/);
  assert.deepEqual(first.fixes.map((f) => [f.target, f.by]), [['AC1.1', 'claude'], ['AC2.1', 'gemini']]);
  assert.deepEqual(first.escapes.map((e) => e.by), ['gemini']);
  assert.equal(first.canStart, false);
  assert.equal(rounds0[0].pass, false);
  assert.deepEqual(mergeReviews({ checklist: [{ item: 'a', pass: true }] }, { checklist: [{ item: 'a', pass: true }] }, { byA: 'x', byB: 'y' }).canStart, true);
});

test('AC3.2 每一輪審查都交叉，含調整後', async () => {
  const { store, engine, calls } = setup({
    '5／自我審查': (o, n) => review(!o.agent && n === 1 ? { fixes: [{ target: 'AC1.1', problem: 'p', suggestion: 's' }] } : {}),
  });
  const id = engine.start(input({ cross: CROSS })).id;
  let r = await settle(store, engine, id);
  assert.equal(r.status, 'done', r.error);
  const s5 = calls.filter((c) => c.h.startsWith('5／'));
  assert.deepEqual(s5.filter((c) => c.h === '5／自我審查').map((c) => c.who).sort(), ['gemini', 'gemini', 'main', 'main'], '兩輪各兩家');
  assert.deepEqual(s5.filter((c) => c.h === '5／修訂').map((c) => c.who), ['main'], '修訂只有主 AI');
  calls.length = 0;
  process.env.FAKE_ADJ_NONE = '1';
  try { engine.adjust(id, { text: '改成 60 秒' }); r = await settle(store, engine, id); } finally { delete process.env.FAKE_ADJ_NONE; }
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(calls.filter((c) => c.h === '5／自我審查').map((c) => c.who).sort(), ['gemini', 'main'], '調整後的審查也交叉');
});

test('AC3.3 沒有交叉審查時每步只跑一次且參數不變', async () => {
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input()).id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(calls.length > 0 && calls.every((c) => !c.hasAgent && c.who === 'main'), '每支只呼叫一次、不帶 agent');
  assert.ok(r.questions.every((q) => !('by' in q)), '題目沒有 by');
});

test('AC3.4 第 4 步大綱不交叉', async () => {
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
  assert.equal(r.status, 'done', r.error);
  const s4 = calls.filter((c) => c.h.startsWith('4／'));
  assert.ok(s4.length >= 2 && s4.every((c) => c.who === 'main'), JSON.stringify(s4.map((c) => c.h + c.who)));
});

test('AC5.1 第二家費用併進總額', async () => {
  const { store, engine } = setup({ '5／自我審查': () => review() }, { costs: { main: 0.5, gemini: null } });
  const r = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
  assert.equal(r.status, 'done', r.error);
  const spec = r.steps.spec;
  assert.ok(spec.cost >= 0.5, `第 5 步的費用含主 AI 的 0.5：${spec.cost}`);
  assert.equal(r.costUnknown, true, '第二家費用不明');
});

// ── S3：第 3 步每輪補題與題目來源 ─────────────────────────────────
const Q = (question, extra = {}) => ({ id: 'Q1', kind: '判斷', askWho: '企劃', question, background: 'b', blocks: [], reversible: true, options: [{ key: 'A', text: '甲', recommended: true }, { key: 'B', text: '乙', recommended: false }], cost: '', default: '甲', ...extra });

test('AC6.1 第 1 輪補題併進這一輪並丟掉重複題', async () => {
  let extraPrompt = '';
  const { store, engine } = setup({ '3／補題': (o, n) => { if (n === 1) extraPrompt = o.prompt; return { questions: n === 1 ? [Q('第二家補的題 Q-c'), Q('要不要順便把格式改成 xlsx？')] : [] }; } });
  const r = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(extraPrompt.startsWith('［步驟 3／補題］'), extraPrompt.slice(0, 20));
  assert.ok(extraPrompt.includes('要不要順便把格式改成 xlsx？'), '帶這一輪主 AI 的題');
  const r1 = r.questions.filter((q) => q.round === 1);
  assert.deepEqual(r1.map((q) => [q.id, q.question, q.by]), [['Q1', '要不要順便把格式改成 xlsx？', 'claude'], ['Q2', '第二家補的題 Q-c', 'gemini']], '重複那題丟掉');
});

test('AC6.2 每輪追問後都補漏', async () => {
  process.env.FAKE_FOLLOWUP = '1';
  try {
    const { store, engine, calls } = setup({ '3／補題': (o, n) => ({ questions: n === 2 ? [Q('第 2 輪補的題')] : n === 3 ? [Q('主 AI 問完後第二家補的題')] : [] }) });
    const r = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
    assert.equal(r.status, 'done', r.error);
    const r2 = r.questions.filter((q) => q.round === 2);
    assert.deepEqual(r2.map((q) => q.by), ['claude', 'gemini'], '第 2 輪：主 AI 一題＋第二家一題');
    const r3 = r.questions.filter((q) => q.round === 3);
    assert.deepEqual(r3.map((q) => [q.question, q.by]), [['主 AI 問完後第二家補的題', 'gemini']], '主 AI 回 done 時第二家補的題照常進下一輪');
    assert.equal(calls.filter((c) => c.h === '3／補題').length, 4, '每一輪（含最後主 AI 與第二家都沒題的那輪）都補一次');
  } finally { delete process.env.FAKE_FOLLOWUP; }
});

test('AC6.3 假 claude 認得補題的步驟標頭', async () => {
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(calls.some((c) => c.h === '3／補題' && c.who === 'gemini'));
  assert.ok(r.questions.some((q) => q.by === 'gemini'), '假 claude 回的補題併進來');
});

test('AC6.4 第二家沒補出新題時照主 AI 的結果走', async () => {
  const { store, engine } = setup({ '3／補題': () => ({ questions: [Q('要不要順便把格式改成 xlsx？')] }) });
  const r = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(!r.questions.some((q) => q.by === 'gemini'), '全部重複＝不多出題');
  assert.deepEqual(r.questions.map((q) => q.round), [1]);
});

test('AC7.1 交叉審查的題目與決策都標來源', async () => {
  const { store, engine } = setup({ '3／補題': (o, n) => ({ questions: n === 1 ? [Q('第二家補的題')] : [] }) });
  const r = await settle(store, engine, engine.start(input({ cross: CROSS })).id);
  assert.ok(r.questions.every((q) => q.by));
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.match(md, /\*\*D\d+\*\* Q1〔Claude〕 要不要順便把格式改成 xlsx？/);
  assert.match(md, /\*\*D\d+\*\* Q2〔Gemini〕 第二家補的題/);
  const { askedLabel } = await import('../core/spec/flow/render.js');
  assert.equal(askedLabel({ askedBy: 'gemini' }), '〔Gemini〕');
  assert.match(fs.readFileSync(path.join(HERE, '..', '..', 'features', 'spec', 'server', 'spec.js'), 'utf8'), /askedLabel\(d\)\}\$\{d\.question\}/, '待確認的題目前綴也帶來源');
});

test('AC7.3 沒有交叉審查時題目不標來源', async () => {
  const a = setup();
  const r0 = await settle(a.store, a.engine, a.engine.start(input({ ticketId: 'T-15' })).id);
  assert.ok(!/\*\*D\d+\*\* \S+〔/.test(fs.readFileSync(r0.result.file, 'utf8')), '不帶 cross 的決策行沒有來源前綴');
  // 帶 cross、第 1 輪前就停用第二家：之後產生的題仍標主 AI，不呼叫補題
  const b = setup();
  const id = b.engine.start(input({ ticketId: 'T-16', cross: CROSS, mode: 'step' })).id;
  for (;;) { const r = b.store.loadRun(id); if (r.status === 'waiting' && !b.engine.active.has(id)) break; await new Promise((s) => setTimeout(s, 15)); }
  const run = b.store.loadRun(id); run.input.cross.off = true; b.store.saveRun(run);
  const r1 = await settle(b.store, b.engine, (b.engine.cont(id, {}), id));
  assert.equal(r1.status, 'done', r1.error);
  assert.ok(!b.calls.some((c) => c.h === '3／補題'));
  assert.ok(r1.questions.length && r1.questions.every((q) => q.by === 'claude'));
});

// ── S4：第二家失敗暫停與停用／重試 ─────────────────────────────────
const until = async (store, engine, id, pred) => { for (let i = 0; i < 3000; i++) { const r = store.loadRun(id); if (pred(r) && !engine.active.has(id)) return r; await new Promise((s) => setTimeout(s, 15)); } throw new Error('等太久'); };
const QUOTA = '額度用完，明天再試';

test('AC8.1 第二家失敗時不論模式都停在當下', async () => {
  const { store, engine, calls } = setup({ '5／自我審查': (o) => { if (o.agent) throw new Error(QUOTA); return review(); } });
  const id = engine.start(input({ cross: CROSS })).id;
  const r = await until(store, engine, id, (x) => x.status !== 'running');
  assert.equal(r.status, 'waiting');
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['cross', 'spec']);
  assert.match(r.waiting.error, /額度用完/);
  assert.ok(r.steps.spec.cross?.primary, '這一輪主 AI 的審查結果存起來');
  assert.equal(r.result, null, '不寫檔');
  assert.ok(calls.some((c) => c.h === '5／自我審查' && c.who === 'gemini'));
});

test('AC8.2 停用第二家後只用主結果繼續', async () => {
  const { store, engine, calls } = setup({ '5／自我審查': (o) => { if (o.agent) throw new Error(QUOTA); return review(); } });
  const id = engine.start(input({ cross: CROSS })).id;
  await until(store, engine, id, (x) => x.status === 'waiting');
  const before = calls.filter((c) => c.h === '5／自我審查' && c.who === 'main').length;
  engine.crossChoice(id, 'off');
  let r = await settle(store, engine, id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.input.cross.off, true);
  assert.equal(calls.filter((c) => c.h === '5／自我審查' && c.who === 'main').length, before, '用存起來的主結果判定，不重審');
  assert.equal(r.steps.spec.rounds[0].pass, true);
  calls.length = 0;
  process.env.FAKE_ADJ_NONE = '1';
  try { engine.adjust(id, { text: '改成 60 秒' }); r = await settle(store, engine, id); } finally { delete process.env.FAKE_ADJ_NONE; }
  assert.equal(r.status, 'done', r.error);
  assert.ok(!calls.some((c) => c.who === 'gemini'), '之後調整也不再呼叫第二家');
});

test('AC8.3 重試只重跑第二家', async () => {
  let fail = 2;
  const { store, engine, calls } = setup({ '5／自我審查': (o) => { if (o.agent && fail-- > 0) throw new Error(QUOTA); return review(o.agent ? { fixes: [] } : {}); } });
  const id = engine.start(input({ cross: CROSS })).id;
  await until(store, engine, id, (x) => x.status === 'waiting');
  const main0 = calls.filter((c) => c.who === 'main' && c.h === '5／自我審查').length;
  engine.crossChoice(id, 'retry');
  let r = await until(store, engine, id, (x) => x.status !== 'running');
  assert.deepEqual([r.status, r.waiting?.kind, r.waiting?.step], ['waiting', 'cross', 'spec'], 'retry 又失敗時再停在同一處');
  engine.crossChoice(id, 'retry');
  r = await settle(store, engine, id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(calls.filter((c) => c.who === 'main' && c.h === '5／自我審查').length, main0, '主 AI 的審查沒有重跑');
  assert.equal(calls.filter((c) => c.h === '5／自我審查' && c.who === 'gemini').length, 3, '第二家：失敗 2 次＋成功 1 次');
  assert.deepEqual(r.steps.spec.rounds[0].review.checklist.every((c) => c.pass), true, '照合併規則');
});

test('AC8.4 補題失敗也暫停，重啟後照舊等待', async () => {
  let fail = true;
  const a = setup({ '3／補題': () => { if (fail) throw new Error(QUOTA); return { questions: [Q('重試後補的題')] }; } });
  const id = a.engine.start(input({ cross: CROSS })).id;
  const r = await until(a.store, a.engine, id, (x) => x.status !== 'running');
  assert.deepEqual([r.status, r.waiting?.kind, r.waiting?.step], ['waiting', 'cross', 'ask']);
  assert.ok(Array.isArray(r.steps.ask.cross?.raw) && r.steps.ask.cross.raw.length, '主 AI 這一輪的題已存');
  // 重啟：用同一個 store 開新的 engine
  const b = { store: a.store, engine: createEngine({ store: a.store, runClaude: async (o) => { if (head(o) === '3／補題') return { data: { questions: [Q('重試後補的題')] }, cost: 0, turns: 1 }; const { agent, ...rest } = o; return runClaude(rest); } }) };
  b.engine.recover();
  const after = b.store.loadRun(id);
  assert.deepEqual([after.status, after.waiting?.kind], ['waiting', 'cross']);
  assert.ok(after.steps.ask.cross?.raw?.length, '重啟後主結果還在');
  fail = false;
  b.engine.crossChoice(id, 'retry');
  const done = await settle(b.store, b.engine, id);
  assert.equal(done.status, 'done', done.error);
  assert.ok(done.questions.some((q) => q.by === 'gemini' && q.question === '重試後補的題'));
});

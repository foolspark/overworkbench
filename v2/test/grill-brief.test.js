// node --test v2/test/grill-brief.test.js — T-007 S5：需求問答面板版新紀錄（format:'brief'）用共用題目格式、作答與決策；舊紀錄走舊路徑
process.env.TZ = 'Asia/Taipei'; // toMarkdown 的時間是本地時間：fixture 在 UTC+8 產生
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGrill, buildPrompt, toMarkdown, SCHEMA } from '../../features/grill/lib/grill-run.js';
import { createStore } from '../core/spec/store.js';
import { BRIEF_ROUND } from '../core/brief.js';
import { decisionLine } from '../core/spec/flow/render.js';
import { qCard, shownChoice, wordDiff } from '../web/js/ui/qcard.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-grillbrief-'));
const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(fn(), '等不到狀態'); };
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8').replace(/\r\n/g, '\n');
const opt = (k, t, rec = false) => ({ key: k, text: t, recommended: rec });
const Q = (question, extra = {}) => ({ id: 'Q?', kind: '判斷', askWho: '自己', question, background: '', blocks: [], reversible: true, options: [opt('A', '甲', true), opt('B', '乙')], cost: '', default: '甲', ...extra });
const EMPTY = { goal: '', background: '', do: [], dont: [], ac: [], proof: [] };

function fake(replies) {
  const calls = [];
  const runClaude = async (o) => { calls.push(o); return { data: replies.shift(), cost: 0.01 }; };
  return { calls, runClaude };
}

test('AC6.1 面板版新紀錄用共用題目格式', async () => {
  const { calls, runClaude } = fake([
    { done: false, questions: [Q('開關放哪？'), Q('Q2 預設跟系統嗎？', { reversible: false, default: '' })], brief: EMPTY },
    { done: false, questions: [Q('要動畫嗎？', { blocks: ['R1'] })], brief: EMPTY },
  ]);
  const store = createStore(DIR), g = createGrill({ store, runClaude });
  const run = g.start({ topic: '深色模式', project: '', model: 'haiku' });
  await until(() => store.loadRun(run.id).status === 'waiting');
  let r = store.loadRun(run.id);
  assert.equal(r.format, 'brief');
  assert.equal(r.brief, null, 'done:false 時 run.brief 沒有寫入');
  const [q1, q2] = r.rounds[0].questions;
  assert.deepEqual([q1.id, q2.id], ['Q1', 'Q2']);
  assert.deepEqual(q1.options, [opt('A', '甲', true), opt('B', '乙')]);
  assert.equal(q1.default, '甲');
  assert.equal(q2.question, '預設跟系統嗎？', 'AI 自己加的題號拿掉');
  assert.equal(q2.reversible, false); assert.equal(q2.default, '', '必答題沒有預設');
  assert.deepEqual(q1.blocks, []);
  g.answer(run.id, { Q1: { choice: 'A' } });
  await until(() => store.loadRun(run.id).rounds.length === 2 && store.loadRun(run.id).status === 'waiting');
  r = store.loadRun(run.id);
  assert.equal(r.rounds[1].questions[0].id, 'Q3', '題號跨輪連續');
  assert.deepEqual(r.rounds[1].questions[0].blocks, ['R1']);
  assert.equal(r.brief, null);
  assert.equal(calls.length, 2);
  for (const c of calls) { assert.equal(c.schema, BRIEF_ROUND, '每次呼叫的 schema 都是 BRIEF_ROUND'); assert.ok(c.prompt.startsWith('［一次問完］'), 'B14：標記不變'); }
  assert.match(calls[1].prompt, /Q1 開關放哪？[\s\S]*回答：A 甲/);
});

test('AC6.2 面板版作答走共用 decide', async () => {
  const { runClaude } = fake([{ done: false, questions: [Q('開關放哪？'), Q('預設？')], brief: EMPTY }, { done: false, questions: [Q('再一題')], brief: EMPTY }]);
  const store = createStore(DIR), g = createGrill({ store, runClaude });
  const run = g.start({ topic: 't', project: '' });
  await until(() => store.loadRun(run.id).status === 'waiting');
  const r = g.answer(run.id, { Q1: { choice: 'B' }, Q2: { choice: 'other', text: '自訂' } });
  assert.deepEqual(r.decisions.map((d) => [d.id, d.q, d.choice, d.text, d.basis]), [['D1', 'Q1', 'B', '乙', '改選'], ['D2', 'Q2', '', '自訂', '另外指定']]);
  for (const d of r.decisions) assert.match(decisionLine(d), new RegExp(`^\\*\\*${d.id}\\*\\* ${d.q} `), '欄位與 spec 的 decisionLine 相容');
  await until(() => store.loadRun(run.id).status === 'waiting' && store.loadRun(run.id).rounds.length === 2);
});

test('AC6.3 面板版沒回的題算略過、必答不擋', async () => {
  const fin = { done: true, questions: [], brief: { goal: 'g', background: 'b', do: ['d'], dont: [], ac: ['a'], proof: ['p'] } };
  const { runClaude } = fake([{ done: false, questions: [Q('必答題', { reversible: false, default: '' }), Q('可回頭')], brief: EMPTY }, fin]);
  const store = createStore(DIR), g = createGrill({ store, runClaude });
  const run = g.start({ topic: 't', project: '' });
  await until(() => store.loadRun(run.id).status === 'waiting');
  const r = g.answer(run.id, { Q2: { choice: 'A' } });
  assert.deepEqual(r.decisions.map((d) => d.q), ['Q2'], '必答題沒回不產生決策，也不回 400');
  await until(() => store.loadRun(run.id).status === 'done');
  const open = store.loadRun(run.id).brief.open;
  const must = open.find((q) => q.ref === 'grill:Q1');
  assert.ok(must, '沒回的題留在 brief.open');
  assert.equal(must.decision, null, 'decision 是空的');
  // finish：必答題沒回也照收
  const { runClaude: rc2 } = fake([{ done: false, questions: [Q('必答', { reversible: false, default: '' })], brief: EMPTY }, fin]);
  const g2 = createGrill({ store, runClaude: rc2 });
  const run2 = g2.start({ topic: 't2', project: '' });
  await until(() => store.loadRun(run2.id).status === 'waiting');
  g2.finish(run2.id);
  await until(() => store.loadRun(run2.id).status === 'done');
  assert.deepEqual(store.loadRun(run2.id).decisions, []);
});

test('AC6.4 定案寫回 brief、決策由程式合併', async () => {
  const fin = { done: true, questions: [], brief: { goal: '做深色模式', background: '晚上刺眼', do: ['加開關'], dont: ['不做排程'], ac: ['切換後立即生效'], proof: ['截圖'] } };
  const { runClaude } = fake([{ done: false, questions: [Q('開關放哪？'), Q('預設？')], brief: EMPTY }, fin]);
  const store = createStore(DIR), g = createGrill({ store, runClaude });
  const run = g.start({ topic: 't', project: '' });
  await until(() => store.loadRun(run.id).status === 'waiting');
  g.answer(run.id, { Q1: { choice: 'B' } });
  await until(() => store.loadRun(run.id).status === 'done');
  const b = store.loadRun(run.id).brief;
  assert.equal(b.schemaVersion, 1);
  for (const k of ['goal', 'background', 'do', 'dont', 'ac', 'proof']) assert.deepEqual(b[k], fin.brief[k], `${k} 來自 AI`);
  const q1 = b.open.find((q) => q.ref === 'grill:Q1'), q2 = b.open.find((q) => q.ref === 'grill:Q2');
  assert.deepEqual([q1.decision.choice, q1.decision.text, q1.decision.basis], ['B', '乙', '改選'], '已作答的題由程式填 decision');
  assert.equal(q2.decision, null, '沒答的題 decision 是空的');
  assert.ok(fs.readFileSync(g.mdFile({ id: run.id }), 'utf8').includes('做深色模式'), '紀錄 md 有定案');
});

test('AC6.6 spec 與面板版共用題目卡', () => {
  const must = { id: 'Q1', kind: '判斷', askWho: '企劃', question: '要即時還是背景？', background: 'bg', blocks: ['R3'], reversible: false, options: [opt('A', '即時'), opt('B', '背景', true)], cost: '', default: '' };
  const easy = { ...must, id: 'Q2', kind: '確認', blocks: [], reversible: true, default: '背景' };
  const esc = (s) => String(s ?? '');
  const html = qCard(must, { answers: {} });
  for (const s of ['判斷', '擋 R3', '改錯不能輕易回頭', '要你決定', '建議']) assert.ok(html.includes(s), `卡片有：${s}`);
  assert.ok(!/class="opt sel"/.test(html), '必答不預選');
  assert.equal(shownChoice(must, { answers: {} }), null);
  assert.ok(qCard(easy, { answers: {} }).includes('確認（推測）'));
  assert.deepEqual(shownChoice(easy, { answers: {} }), { choice: 'B', preset: true });
  assert.ok(qCard(easy, { answers: {} }, { skip: true }).includes('data-skip'), '面板版可以略過');
  void esc;
  const spec = fs.readFileSync(path.join(HERE, '..', 'web', 'js', 'ui', 'spec.js'), 'utf8');
  const gr = fs.readFileSync(path.join(HERE, '..', 'web', 'js', 'ui', 'grillrun.js'), 'utf8');
  assert.match(spec, /from '\.\/qcard\.js'/);
  assert.ok(!/function qCard\(/.test(spec), 'spec.js 不再有自己的題目卡');
  assert.match(gr, /from '\.\/qcard\.js'/);
  assert.match(gr, /qCard as oldCard|qCard as legacyCard/, '舊紀錄仍用 grill.js 的 DOM 卡');
  for (const s of ['直接收尾', '再問一輪', "h('button.primary'"]) assert.ok(gr.includes(s), `面板版 footer 有：${s}`);
});

test('AC6.7 對話版不受影響', () => {
  // core/grill.js 的 normalize 與 web/js/ui/grill.js 的舊 qCard 原始碼與改動前（447ae31）逐字相同
  const fnSrc = (file, name) => { const s = fs.readFileSync(path.join(HERE, '..', file), 'utf8').replace(/\r\n/g, '\n'); const i = s.indexOf(`export function ${name}(`); return s.slice(i, s.indexOf('\n}\n', i) + 3); };
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
  assert.equal(sha(fnSrc('core/grill.js', 'normalize')), NORMALIZE_SHA, 'core/grill.js normalize 不變');
  assert.equal(sha(fnSrc('web/js/ui/grill.js', 'qCard')), QCARD_SHA, 'web/js/ui/grill.js qCard 不變');
});
const NORMALIZE_SHA = '9a1c06429c2b4d5b'; // 447ae31 的 core/grill.js normalize
const QCARD_SHA = 'a019246d3b0f0b56'; // 447ae31 的 web/js/ui/grill.js qCard

test('AC11.2 舊 grill 紀錄走舊路徑', async () => {
  const old = JSON.parse(read('fixtures/grill-run-old.json'));
  assert.equal(old.format, undefined);
  assert.equal(typeof old.rounds[0].questions[0].options[0], 'string');
  assert.deepEqual(Object.keys(old.rounds[0].answers.Q1), ['v', 'how']);
  // 列表、開啟
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-grillold-'));
  const store = createStore(dir);
  store.saveRun({ ...old });
  assert.equal(store.listRuns()[0].id, old.id);
  assert.equal(store.loadRun(old.id).topic, '深色模式');
  // toMarkdown 和改動前逐字相同
  assert.equal(toMarkdown(old), read('fixtures/grill-run-old.md'));
  // retry／more 用舊的 SCHEMA 與 buildPrompt
  const calls = [];
  const runClaude = async (o) => { calls.push(o); return { data: { done: true, questions: [], summary: { text: '再整理', decisions: [], open: [] } } }; };
  const g = createGrill({ store, runClaude });
  g.more(old.id, '再問一點');
  await until(() => calls.length === 1 && store.loadRun(old.id).status === 'done');
  assert.equal(calls[0].schema, SCHEMA);
  const r = store.loadRun(old.id);
  assert.equal(calls[0].prompt, buildPrompt({ ...r, status: 'running' }, '再問一點'));
  assert.equal(r.summary.text, '再整理');
  assert.equal(r.format, undefined, '舊紀錄不會被轉成新格式');
  g.retry(old.id);
  await until(() => calls.length === 2 && store.loadRun(old.id).status === 'done');
  assert.equal(calls[1].schema, SCHEMA);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('衝突題卡上下對照舊決策與新設計，逐字詞標出刪與增；其他題卡不變', () => {
  const { before, after } = wordDiff('匯出一律即時下載', '匯出單月即時下載，整年改成背景處理');
  assert.deepEqual(before, [['same', '匯出'], ['del', '一律'], ['same', '即時下載']]);
  assert.deepEqual(after, [['same', '匯出'], ['add', '單月'], ['same', '即時下載'], ['add', '，整年改成背景處理']]);
  assert.deepEqual(wordDiff('use api v1', 'use api v2').before, [['same', 'use api '], ['del', 'v1']], '英數連成一詞比對');
  const q = { id: 'Q1', kind: '判斷', question: '要照哪一版？', background: '', blocks: ['R3'], reversible: false, options: [{ key: 'A', text: '新', recommended: true }, { key: 'B', text: '舊' }, { key: 'C', text: '融合：x' }], diff: { before: '匯出<一律>即時下載', after: '匯出即時下載', source: 'T-001 D3', req: 'R3' } };
  const html = qCard(q, { answers: {} });
  assert.ok(html.indexOf('class="old"') < html.indexOf('class="new"'), '舊在上、新在下');
  assert.ok(html.includes('舊決策（T-001 D3）') && html.includes('新設計（這次的 R3）'));
  assert.ok(html.includes('<del>&lt;一律&gt;</del>'), '差異段落標記且有跳脫');
  assert.equal((html.match(/data-k="/g) || []).length, 3, '三個選項');
  const plain = qCard({ ...q, diff: undefined }, { answers: {} });
  assert.ok(!plain.includes('qdiff'), '沒有 diff 的題卡不畫對照區');
});

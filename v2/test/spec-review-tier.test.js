// node --test v2/test/spec-review-tier.test.js — T-020：第 5 步審查判準分兩級（blocker／minor）、掃描段落自動降級、
// 第 5 步審查與修訂不給工具、送審草稿拿掉開發用段落。
// 注入的 runClaude：有 handler 的提示詞直接回假資料，其餘交給假 claude（spec-fake-claude.js）；每次呼叫都記下 tools 與提示詞。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine, roundPass, downgradeScan } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { CHECKLIST, reviewPrompt, revisePrompt, patchPrompt } from '../core/spec/flow/prompts.js';
import { renderSpec } from '../core/spec/flow/render.js';
import { roundText } from '../web/js/spec-metrics-map.js';
import * as S from '../core/spec/flow/schemas.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
let tmp, project, argsLog;
const ENV_KEYS = ['FAKE_FIX5', 'FAKE_EASY'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, { FAKE_EASY: '1' }, o); };
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-tier-'));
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
const CROSS = { agent: 'gemini', primary: 'claude' };
function setup(handlers = {}) {
  const store = createStore(path.join(tmp, `data-${Math.random().toString(36).slice(2)}`));
  const calls = [], count = {};
  const fake = async (o) => {
    const h = head(o), who = o.agent || 'main', k = `${h}|${who}`;
    count[k] = (count[k] || 0) + 1;
    calls.push({ h, who, tools: o.tools, prompt: o.prompt });
    if (handlers[h]) return { data: await handlers[h](o, count[k]), cost: 0.01, turns: 1 };
    const { agent, ...rest } = o;
    return runClaude(rest);
  };
  return { store, engine: createEngine({ store, runClaude: fake }), calls };
}
async function settle(store, engine, id) {
  for (let i = 0; i < 3000; i++) {
    const r = store.loadRun(id);
    if (r.status === 'waiting' && r.waiting?.confirm && !engine.active.has(id)) { engine.answer(id, {}); continue; }
    if (r.status === 'waiting' && r.waiting?.kind === 'continue' && !engine.active.has(id)) { engine.cont(id, {}); continue; }
    if (r.status !== 'running' && !engine.active.has(id)) return r;
    await new Promise((s) => setTimeout(s, 15));
  }
  throw new Error('等太久');
}
const until = async (store, engine, id, pred) => { for (let i = 0; i < 3000; i++) { const r = store.loadRun(id); if (pred(r) && !engine.active.has(id)) return r; await new Promise((s) => setTimeout(s, 15)); } throw new Error('等太久'); };
const input = (ticketId, extra = {}) => ({ raw: '匯出報表很慢', source: {}, project, ticketId, mode: 'auto', model: 'haiku', owner: '', ...extra });
const readArgs = () => (fs.existsSync(argsLog) ? fs.readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const toolsArg = (c) => c.args[c.args.indexOf('--tools') + 1];

// 固定的 run 與 spec：第 4 步提示詞、renderSpec 的逐字基準（雜湊取自改動前 660c2f3 的輸出）
const fixtureRun = () => ({
  id: 'r1', input: { ticketId: 'T-9', raw: '原文', source: { who: '我' }, mode: 'gate', owner: 'o', model: 'opus', project: '/p' },
  steps: { classify: { out: { title: 't', restate: 'r', type: '新功能' } }, scan: { out: { size: 'M', how: [{ area: 'a', text: '現在這樣' }], tests: [{ where: 'x.test.js', covers: 'c' }] } }, plan: {}, spec: {} },
  decisions: [{ id: 'D1', q: 'Q1', question: '問', choice: 'A', text: '答', by: '我', date: '12-03', basis: '照建議' }], notes: [],
});
const fixtureSpec = () => ({
  title: 't', summary: 's', requirements: [{ id: 'R1', text: 'a' }],
  acceptance: [{ id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: 't', test: 'AC1.1 x' }],
  outOfScope: [{ text: 'x', why: 'y' }], baseline: [{ id: 'B1', text: 'old', where: 'src/a.js:1', verify: 'v' }],
  impactMap: [{ req: 'R1', where: 'src/a.js:1', contact: 'c', risk: '低', evidence: 'e' }],
  slices: [{ id: 'S1', title: 's', acs: ['AC1.1'], blockedBy: [], isolation: '' }], assumptions: [], commitExample: 'feat: x [T-9 AC1.1]',
});
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 16);
const RV = { checklist: [{ item: 'a', pass: false, note: 'n' }], fixes: [{ target: 'AC1.1', problem: 'p', suggestion: 's' }], escapes: [] };
const golden = () => ({
  review4: sha(reviewPrompt(fixtureRun(), 'MD', { type: 'object' })), // 固定 schema：REVIEW 多了 severity（R1），只比提示詞本文
  revise4: sha(revisePrompt(fixtureRun(), fixtureSpec(), RV, [], S.OUTLINE, { outline: true })),
  revise4full: sha(revisePrompt(fixtureRun(), fixtureSpec(), RV, [], S.PLAN)),
  render: sha(renderSpec(fixtureRun(), fixtureSpec(), { meta: { version: 'v1', date: '2026-12-03', head: 'abc1234' } })),
});
const GOLDEN = { review4: '5480c0bde9f64c06', revise4: '37569418a422d3b9', revise4full: '692c5e5dccf42f98', render: '2c0cb0124aa9e1f7' }; // render 隨 T-039「守護型測試和它守的實作同片」、CC-141「證據只留本機時每片一筆、不在 main 上 commit、收尾產 PR 草稿」、「commit 每個切片兩筆、短標題＋內文寫為什麼」「證據與報告那筆 AC 標記接在標題尾端」、「只判讀文字產出的題由 AI 自驗」、「非自動測試的 AC 一律要擷取證據圖片」、驗證題「AI 自驗通過直接接 → 符合」更新；review4 隨審查清單加「規模」、AC 條數改由程式檢查更新；review4／revise4／revise4full 隨「漏問與低信心假設退回第 3 步補問」更新；review4 隨審查清單「推測」項加「待查證」、revise4／revise4full 隨 assumptions 信心加「待查證」選項更新；review4／revise4／revise4full 隨 CC-94「第 3、4 步不讀檔、缺事實列 factGaps、帶掃描結果」更新；revise4／revise4full 隨 CC-103 基準線加 guards／baseRef／guardTests 更新；revise4 隨 CC-100 大綱加 acEstimate 更新；review4 隨審查清單加「失敗情況」、revise4full 隨 PLAN schema 的 AC 加 falsify、render 隨開頭加「人讀重點」段（不做什麼只列項目）更新；review4 隨審查清單「規模」項改成 AC 總數只提示、render 隨 TDD 規則加「檢查點也要有測試案例」、revise4full 隨 PLAN schema 的 AC 加 checks 更新
const step5Review = (run = fixtureRun()) => reviewPrompt(run, 'MD', S.REVIEW, { title: '［步驟 5／自我審查］', notes: 'spec' });
// T-022：第 5 步修訂改用 patchPrompt（只回改動清單）
const step5Revise = (run = fixtureRun()) => patchPrompt(run, fixtureSpec(), RV, [], S.PATCH);

// ── S1：修正分兩級 ───────────────────────────────────────────
test('AC1.1 審查修正帶 blocker／minor 兩級', () => {
  const fix = S.REVIEW.properties.fixes.items;
  assert.deepEqual(fix.properties.severity.enum, ['blocker', 'minor']);
  assert.ok(fix.required.includes('severity'));
  assert.match(fix.properties.severity.description, /blocker.*做錯/);
  assert.match(fix.properties.severity.description, /minor/);
  // T-024 R2：第 5 步審查提示詞改成只要 blocker（schema 照舊兩級，AI 仍回 minor 時只列 💡）
  const p = step5Review();
  assert.match(p, /只列會讓開發做錯或卡住的問題（blocker）/);
  assert.doesNotMatch(p, /minor：/);
});

test('AC1.2 只有小建議時這一輪算通過', () => {
  const lint = [{ ok: true, item: 'x' }];
  const rv = (fixes) => ({ checklist: [{ item: 'a', pass: true }], fixes, escapes: [] });
  assert.equal(roundPass(rv([{ target: 'AC1.1', problem: 'p', suggestion: 's', severity: 'minor' }]), lint), true);
  assert.equal(roundPass(rv([{ target: 'AC1.1', problem: 'p', suggestion: 's', severity: 'blocker' }]), lint), false);
  assert.equal(roundPass(rv([{ target: 'AC1.1', problem: 'p', suggestion: 's' }]), lint), false, '沒有 severity 當 blocker');
});

test('AC1.3 只有小建議時不修訂、定案列成 💡', async () => {
  setEnv({ FAKE_FIX5: 'minor' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2013')).id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.steps.spec.rounds.length, 1);
  assert.equal(r.steps.spec.rounds[0].pass, true);
  assert.ok(!calls.some((c) => c.h === '5／修訂'), '沒有修訂');
  const md = fs.readFileSync(r.result.file, 'utf8');
  const f = r.steps.spec.review.fixes[0];
  assert.match(md, /\*\*結論：可以只靠這份 spec 開工。\*\*/);
  assert.ok(md.includes(`- 💡 〔${f.target}〕${f.problem}｜建議：${f.suggestion}`), md.split('## 定案審查')[1]);
  assert.ok(!md.includes('- ❌ 〔'));
});

// T-024 D3 推翻 T-022 D5：小建議改由審查前的補細節處理，修訂只拿 blocker（新行為的測試在 spec-patch.test.js 的 AC5.1）
test('AC1.4 修訂拿到會做錯的修正（T-024 起小建議不交）', async () => {
  setEnv({ FAKE_FIX5: 'mixed' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2014')).id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.steps.spec.rounds.map((x) => x.pass), [false, true]);
  const rv = r.steps.spec.rounds[0].review.fixes;
  const blocker = rv.find((f) => f.severity === 'blocker'), minor = rv.find((f) => f.severity === 'minor');
  const p = calls.find((c) => c.h === '5／修訂').prompt;
  assert.ok(p.includes(blocker.problem), '修訂拿到 blocker');
  assert.ok(!p.includes(minor.problem), '修訂沒拿到 minor（T-024 D3）');
  assert.ok(r.steps.spec.log.some((l) => /第 1 輪沒過（1 個會做錯的修正）/.test(l.text)));
});

test('AC1.5 詳細頁每輪分開顯示兩級修正數', () => {
  const B = { target: 'a', problem: 'p', suggestion: 's', severity: 'blocker' }, M = { ...B, severity: 'minor' };
  const r1 = { n: 1, pass: false, lint: [{ ok: true }], review: { fixes: [B, B, M], checklist: [{ pass: true }] } };
  const r2 = { n: 2, pass: true, lint: [], review: { fixes: [M], checklist: [] } };
  assert.equal(roundText(r1), '第 1 輪：沒過（2 條會做錯、1 條小建議、0 項清單沒過、0 項程式檢查沒過）');
  assert.equal(roundText(r2), '第 2 輪：通過（1 條小建議）');
  assert.equal(roundText({ n: 3, pass: true, lint: [], review: { fixes: [] } }), '第 3 輪：通過');
  const { severity, ...old } = B;
  assert.match(roundText({ n: 1, pass: false, lint: [], review: { fixes: [old] } }), /1 條會做錯、0 條小建議/);
  const ui = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8');
  assert.match(ui, /roundText\(x\)/, '詳細頁用 roundText');
});

// ── S1：掃描段落 ─────────────────────────────────────────────
test('AC2.1 審查提示詞禁止針對掃描產物', () => {
  const p = step5Review();
  assert.match(p, /「收件、現在怎麼運作、為什麼長這樣、和舊決策的衝突、結構事實、專案管線連帶、測試可行性、相關測試、文件和程式不一致」是前面步驟的掃描產物，只當現況參考，不准列 fix/);
});

test('AC2.2 指向掃描段落的修正自動降成小建議', async () => {
  const F = [{ target: '現在怎麼運作', problem: 'p1', suggestion: 's1', severity: 'blocker' }, { target: '為什麼長這樣／第 2 列', problem: 'p2', suggestion: 's2', severity: 'blocker' }];
  const { store, engine, calls } = setup({ '5／自我審查': () => review({ fixes: F.map((f) => ({ ...f })) }) });
  const r = await settle(store, engine, engine.start(input('T-2022')).id);
  assert.equal(r.status, 'done', r.error);
  const fx = r.steps.spec.rounds[0].review.fixes;
  assert.deepEqual(fx.map((f) => [f.severity, f.scanSection]), [['minor', true], ['minor', true]]);
  assert.equal(r.steps.spec.rounds[0].pass, true);
  assert.ok(!calls.some((c) => c.h === '5／修訂'));
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(md.includes('- 💡（指向掃描段落，自動降成小建議）〔現在怎麼運作〕p1'), md.split('## 定案審查')[1]);
});

test('AC2.3 其他段落的修正不降級', () => {
  const fixes = ['影響地圖', 'AC2.1', 'B3', '任務切片 S2'].map((target) => ({ target, problem: 'p', suggestion: 's', severity: 'blocker' }));
  assert.deepEqual(downgradeScan(fixes).map((f) => [f.severity, !!f.scanSection]), fixes.map(() => ['blocker', false]));
});

// ── S2：不給工具、草稿瘦身 ────────────────────────────────────
test('AC3.1 第 5 步審查與修訂不給工具', async () => {
  setEnv({ FAKE_FIX5: '1' });
  fs.writeFileSync(argsLog, '');
  const { store, engine } = setup();
  const r = await settle(store, engine, engine.start(input('T-2031')).id);
  assert.equal(r.status, 'done', r.error);
  const a = readArgs(), of = (k) => a.filter((c) => `${c.step}/${c.name}` === k);
  assert.equal(of('5/自我審查').length, 2);
  assert.equal(of('5/修訂').length, 1);
  for (const c of [...of('5/自我審查'), ...of('5/修訂')]) assert.equal(toolsArg(c), '', `${c.step}/${c.name}`);
  assert.equal(toolsArg(of('5/細分')[0]), '', 'CC-63：細分不給工具');
  const s4 = a.filter((c) => c.step === '4');
  assert.ok(s4.length >= 2);
  for (const c of s4) assert.equal(toolsArg(c), '', `${c.step}/${c.name}`); // CC-94：第 4 步也不給工具
});

// ── CC-63 細分不讀檔省 token ─────────────────────────────
test('AC2.1 細分提示詞要求推測寫查證與退路', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const run = { input: { raw: 'x', source: {}, ticketId: 'T-1' }, steps: { classify: { out: {} }, scan: { out: {} }, plan: { out: {} } }, decisions: [] };
  const p = P.detailPrompt(run, {}, {});
  assert.ok(!p.includes('你可以讀程式碼確認細節'));
  assert.match(p, /不能讀檔/);
  assert.match(p, /推測/);
  assert.match(p, /怎麼查證/);
  assert.match(p, /不成立時/);
  assert.match(p, /不要為了周全拆細湊條數/);
  assert.doesNotMatch(p, /AC 總數|規模上限/);
  assert.match(p, /每個切片最多 8 條 AC，而且只做一層/);
});

test('AC3.2 交叉審查的第二家也不給工具', async () => {
  let fail = 1;
  const { store, engine, calls } = setup({ '5／自我審查': (o) => { if (o.agent && fail-- > 0) throw new Error('額度用完'); return review(); } });
  const id = engine.start(input('T-2032', { cross: CROSS })).id;
  await until(store, engine, id, (x) => x.status === 'waiting' && x.waiting?.kind === 'cross');
  engine.crossChoice(id, 'retry');
  const r = await settle(store, engine, id);
  assert.equal(r.status, 'done', r.error);
  const rv = calls.filter((c) => c.h === '5／自我審查');
  assert.deepEqual(rv.map((c) => c.who).sort(), ['gemini', 'gemini', 'main']);
  assert.ok(rv.every((c) => c.tools === 'none'), JSON.stringify(rv.map((c) => [c.who, c.tools])));
});

test('AC3.3 第 5 步提示詞不要求讀檔、第 4 步不變', () => {
  for (const p of [step5Review(), step5Revise()]) {
    assert.ok(!p.includes('你現在就讀檔查證'));
    assert.ok(!p.includes('一律先查'));
    assert.ok(p.includes('你讀不到程式碼：spec 裡的 file:line 與掃描段落已在前面查證過，當成事實；只有它們彼此矛盾時才列 fix'));
  }
  const g = golden();
  assert.equal(g.review4, GOLDEN.review4, '第 4 步自我審查逐字不變（基準隨 CC-94 更新）');
  assert.equal(g.revise4, GOLDEN.revise4, '第 4 步修訂（大綱）逐字不變');
  assert.equal(g.revise4full, GOLDEN.revise4full, '第 4 步修訂（舊格式）逐字不變');
});

const DEV = ['## 追溯鏈（Trace）', '## 規格缺口回報（開發時用）', '## 開工前檢查（開發時用）', '## 證據、TDD 與回顧（開發時用）', '## 變更紀錄'];
test('AC4.1 送審草稿拿掉開發用段落', async () => {
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2041')).id);
  assert.equal(r.status, 'done', r.error);
  const p = calls.find((c) => c.h === '5／自我審查').prompt;
  const md = p.split('<<<SPEC')[1].split('SPEC>>>')[0];
  for (const h of DEV) assert.ok(!md.includes(h), h);
  for (const h of ['# SPEC T-2041', '## 需求', '## 驗收條件', '## 影響地圖', '## 任務切片', '## 決策紀錄']) assert.ok(md.includes(h), h);
  assert.ok(renderSpec(fixtureRun(), fixtureSpec(), { forReview: true }).includes('## 現在怎麼運作'));
});

test('AC4.2 寫出的 spec 檔照舊有開發用段落', async () => {
  const { store, engine } = setup();
  const r = await settle(store, engine, engine.start(input('T-2042')).id);
  const md = fs.readFileSync(r.result.file, 'utf8');
  const at = DEV.map((h) => md.indexOf(h));
  assert.ok(at.every((i) => i > 0), JSON.stringify(at));
  assert.deepEqual([...at].sort((x, y) => x - y), at, '順序不變');
  assert.equal(golden().render, GOLDEN.render, 'renderSpec 不帶新選項時逐字不變');
});

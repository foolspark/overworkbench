// node --test v2/test/spec-patch.test.js — T-022：第 5 步修訂只回改動（程式合併）、補回弄丟的條目、編號對照與編號修補、
// 每次規格變動存簡易版本、沒過時小建議一起修訂、審查去重。
// 流程測試用注入的 runClaude：有 handler 的提示詞直接回假資料，其餘交給假 claude（spec-fake-claude.js）；每次呼叫都記下 tools、提示詞與回傳。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { withTempIds, applyPatch, restoreLost, xrefSpec } from '../core/spec/flow/patch.js';
import { roundText } from '../web/js/spec-metrics-map.js';
import { strictSchema } from '../core/agents/codex/runner.js';
import * as S from '../core/spec/flow/schemas.js';
import { CHECKLIST, reviewPrompt } from '../core/spec/flow/prompts.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project, argsLog;
const ENV_KEYS = ['FAKE_FIX5', 'FAKE_EASY', 'FAKE_REVISE5', 'FAKE_FIXIDS', 'FAKE_DETAIL_DROP', 'FAKE_REVISE4_DROP', 'FAKE_FIX', 'FAKE_STALE_VER', 'FAKE_PROMPT_LOG'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, { FAKE_EASY: '1' }, o); };
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-patch-'));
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
function setup(handlers = {}) {
  const store = createStore(path.join(tmp, `data-${Math.random().toString(36).slice(2)}`));
  const calls = [];
  const fake = async (o) => {
    const h = head(o), n = calls.filter((c) => c.h === h).length + 1;
    const c = { h, who: o.agent || 'main', tools: o.tools, prompt: o.prompt, schema: o.schema };
    calls.push(c);
    if (handlers[h]) { c.data = await handlers[h](o, n); return { data: c.data, cost: 0.01, turns: 1 }; }
    const { agent, ...rest } = o;
    const r = await runClaude(rest);
    c.data = r.data;
    return r;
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
const input = (ticketId, extra = {}) => ({ raw: '匯出報表很慢', source: {}, project, ticketId, mode: 'auto', model: 'haiku', owner: '', ...extra });
const readArgs = () => (fs.existsSync(argsLog) ? fs.readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const argOf = (c, k) => c.args[c.args.indexOf(k) + 1];
const logs = (r, step = 'spec') => r.steps[step].log.map((l) => l.text);

// 固定的 spec：R1～R3、AC1.1～AC3.2、B1、S1～S3、2 條不做什麼、2 列影響地圖、1 條假設
const fixtureSpec = () => ({
  title: '匯出', summary: '分批查詢＋串流輸出',
  requirements: [{ id: 'R1', text: '匯出偶爾失敗' }, { id: 'R2', text: '匯出太慢' }, { id: 'R3', text: '一次匯出整年' }],
  acceptance: [
    { id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: '不逾時', test: 'AC1.1 x' },
    { id: 'AC1.2', req: 'R1', kind: '失敗', given: 'g', when: 'w', then: '顯示錯誤', test: 'AC1.2 x' },
    { id: 'AC2.1', req: 'R2', kind: '正向', given: 'g', when: 'w', then: '10 秒內', test: 'AC2.1 x' },
    { id: 'AC2.2', req: 'R2', kind: '邊界', given: 'g', when: 'w', then: '只有表頭', test: 'AC2.2 x' },
    { id: 'AC3.1', req: 'R3', kind: '正向', given: 'g', when: 'w', then: '排入背景', test: 'AC3.1 x' },
    { id: 'AC3.2', req: 'R3', kind: '邊界', given: 'g', when: 'w', then: '寄信', test: 'AC3.2 x' },
  ],
  outOfScope: [{ text: '改成 xlsx', why: 'Q3 決定不做' }, { text: '壓縮', why: '檔案不大' }],
  baseline: [{ id: 'B1', text: '欄位順序不變', where: 'src/a.ts:1', verify: '特性測試' }],
  impactMap: [{ req: 'R1', where: 'src/a.ts:1', contact: '單月匯出', risk: '中', evidence: 'src/a.ts:1' }, { req: 'R3', where: 'src/q.ts:1', contact: '', risk: '低', evidence: '推測' }],
  slices: [
    { id: 'S1', title: '逾時', acs: ['AC1.1', 'AC1.2'], blockedBy: [], isolation: '' },
    { id: 'S2', title: '串流', acs: ['AC2.1', 'AC2.2'], blockedBy: ['S1'], isolation: '' },
    { id: 'S3', title: '背景', acs: ['AC3.1', 'AC3.2'], blockedBy: ['S2'], isolation: '新路徑' },
  ],
  assumptions: [{ text: '整年約 12 倍', confidence: '中' }],
  commitExample: 'feat: x [T-9 AC1.1]',
});
const emptyPatch = (o = {}) => ({ title: '', summary: '', commitExample: '', requirements: [], acceptance: [], outOfScope: [], baseline: [], impactMap: [], slices: [], assumptions: [], removed: [], ...o });
const without = (xs, ids) => xs.filter((x) => !ids.includes(x.id));

// ── S1：修訂只回改動、補回與刪除紀錄 ─────────────────────────
test('AC1.1 修訂改動清單的結構', () => {
  const P = S.PATCH.properties, L = S.PLAN.properties;
  assert.deepEqual(Object.keys(P).sort(), ['acceptance', 'assumptions', 'baseline', 'commitExample', 'impactMap', 'outOfScope', 'removed', 'requirements', 'slices', 'summary', 'title'].sort());
  for (const k of ['title', 'summary', 'commitExample']) assert.equal(P[k].type, 'string', k);
  for (const k of ['requirements', 'acceptance', 'baseline', 'slices']) assert.deepEqual(P[k].items, L[k].items, k);
  for (const k of ['outOfScope', 'impactMap', 'assumptions']) {
    assert.ok(P[k].items.properties.id, `${k} 有 id`);
    const { id, ...rest } = P[k].items.properties;
    assert.deepEqual(rest, L[k].items.properties, k);
  }
  assert.deepEqual(Object.keys(P.removed.items.properties), ['id', 'reason']);
  const st = strictSchema(S.PATCH);
  assert.equal(st.additionalProperties, false);
  assert.deepEqual([...st.required].sort(), Object.keys(P).sort());
});

test('AC1.2 只改提到的條目，其他原樣保留', () => {
  const sp = fixtureSpec(), t = withTempIds(sp);
  assert.deepEqual(t.outOfScope.map((x) => x.id), ['X1', 'X2']);
  assert.deepEqual(t.impactMap.map((x) => x.id), ['M1', 'M2']);
  assert.deepEqual(t.assumptions.map((x) => x.id), ['H1']);
  const ac32 = { ...sp.acceptance[5], then: '寄信給按下匯出的人' };
  const ac33 = { id: 'AC3.3', req: 'R3', kind: '失敗', given: 'g', when: 'w', then: '寄信失敗重試', test: 'AC3.3 x' };
  const s3 = { ...sp.slices[2], acs: ['AC3.1', 'AC3.2', 'AC3.3'] };
  const r = applyPatch(sp, emptyPatch({ acceptance: [ac32, ac33], slices: [s3], assumptions: [{ id: 'H1', text: '整年約 10 倍', confidence: '高' }] }));
  assert.deepEqual(r.spec.acceptance, [...sp.acceptance.slice(0, 5), ac32, ac33]);
  assert.deepEqual(r.spec.slices, [sp.slices[0], sp.slices[1], s3]);
  assert.deepEqual(r.spec.assumptions, [{ text: '整年約 10 倍', confidence: '高' }]);
  for (const k of ['title', 'summary', 'commitExample', 'requirements', 'outOfScope', 'baseline', 'impactMap']) assert.deepEqual(r.spec[k], sp[k], k);
  assert.deepEqual(r.changed, ['AC3.2', 'AC3.3', 'S3', 'H1']);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(sp, fixtureSpec(), '不改傳入的 spec');
});

test('AC1.3 明說刪除要附理由，沒理由不刪', () => {
  const sp = fixtureSpec();
  const r = applyPatch(sp, emptyPatch({ removed: [{ id: 'AC2.2', reason: '和 AC2.1 重複' }, { id: 'AC1.2', reason: '' }, { id: 'AC9.9', reason: 'x' }, { id: 'X2', reason: '已併進 X1' }] }));
  assert.deepEqual(r.spec.acceptance, without(sp.acceptance, ['AC2.2']));
  assert.deepEqual(r.spec.outOfScope, [sp.outOfScope[0]]);
  assert.deepEqual(r.removed, [{ id: 'AC2.2', reason: '和 AC2.1 重複' }, { id: 'X2', reason: '已併進 X1' }]);
  assert.ok(r.ignored.includes('AC1.2：沒附理由，不刪'), r.ignored.join('；'));
  assert.ok(r.ignored.includes('AC9.9：沒有這個編號'), r.ignored.join('；'));
});

test('AC1.4 第 5 步修訂回改動清單並合併', async () => {
  const plog = path.join(tmp, 'p14.log');
  setEnv({ FAKE_FIX5: '1', FAKE_PROMPT_LOG: plog });
  fs.writeFileSync(argsLog, '');
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2214')).id);
  assert.equal(r.status, 'done', r.error);
  const rv = readArgs().filter((c) => `${c.step}/${c.name}` === '5/修訂');
  assert.equal(rv.length, 1);
  assert.ok(argOf(rv[0], '--json-schema').includes('"removed"'), '修訂的 schema 是 PATCH');
  const p = calls.find((c) => c.h === '5／修訂').prompt;
  assert.ok(p.includes('只回要改的條目'));
  for (const id of ['"X1"', '"M1"', '"M2"', '"H1"']) assert.ok(p.includes(`"id": ${id}`), id);
  const detail = calls.find((c) => c.h === '5／細分').data;
  const out = r.steps.spec.out;
  assert.equal(out.acceptance.find((a) => a.id === 'AC3.2').then, '通知信寄給按下匯出的人，附下載連結');
  assert.deepEqual(without(out.acceptance, ['AC3.2']), without(detail.acceptance, ['AC3.2']));
  for (const k of ['requirements', 'outOfScope', 'baseline', 'impactMap', 'slices', 'assumptions']) assert.deepEqual(out[k], detail[k], k);
  assert.ok(!calls.some((c) => c.h === '5／編號修補'), '編號對照通過就不修補');
  assert.deepEqual(r.steps.spec.rounds.map((x) => x.pass), [false, true]);
  assert.deepEqual(r.steps.spec.rounds[0].revision.changed, ['AC3.2']);
});

test('AC1.5 明說刪除的條目留紀錄', async () => {
  setEnv({ FAKE_FIX5: '1', FAKE_REVISE5: 'remove' });
  const { store, engine } = setup();
  const r = await settle(store, engine, engine.start(input('T-2215')).id);
  assert.equal(r.status, 'done', r.error);
  const ids = r.steps.spec.out.acceptance.map((a) => a.id);
  assert.ok(!ids.includes('AC3.2') && ids.includes('AC3.3'), ids.join());
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(md.split('## 定案審查')[1].includes('- 🗑 修訂時刪掉 AC3.2：改寫成 AC3.3'), md.split('## 定案審查')[1]);
  assert.ok(logs(r).includes('修訂刪掉 AC3.2（改寫成 AC3.3）'), logs(r).join('\n'));
  assert.deepEqual(r.steps.spec.rounds[0].revision.removed, [{ id: 'AC3.2', reason: '改寫成 AC3.3' }]);
});

test('AC1.6 詳細頁每輪列出修訂改了什麼', () => {
  const B = { target: 'a', problem: 'p', suggestion: 's', severity: 'blocker' };
  const base = { n: 1, pass: false, lint: [], review: { checklist: [], fixes: [B] } };
  const old = roundText(base);
  assert.equal(old, '第 1 輪：沒過（1 條會做錯、0 條小建議、0 項清單沒過、0 項程式檢查沒過）');
  const rev = { changed: ['AC1.1', 'AC1.2', 'S1'], removed: [{ id: 'AC2.2', reason: 'x' }], ignored: [], restored: ['R3'], fixids: 1 };
  assert.equal(roundText({ ...base, revision: rev }), `${old}；修訂改 3 條、刪 1 條、補回 1 條、編號修補 1 次`);
  assert.equal(roundText({ ...base, revision: { changed: ['AC1.1'], removed: [], ignored: [], restored: [], fixids: 0 } }), `${old}；修訂改 1 條`);
});

test('AC2.1 弄丟的編號補回原位、明說刪的不補', () => {
  const sp = fixtureSpec();
  const lost = { ...sp, requirements: without(sp.requirements, ['R3']), acceptance: without(sp.acceptance, ['AC3.1']), baseline: [] };
  const r = restoreLost(sp, lost, [{ id: 'AC3.1', reason: 'x' }]);
  assert.deepEqual(r.spec.requirements, sp.requirements);
  assert.deepEqual(r.spec.baseline, sp.baseline);
  assert.deepEqual(r.spec.acceptance, without(sp.acceptance, ['AC3.1']));
  assert.deepEqual(r.restored, ['R3', 'B1']);
  // 補回在原位：少了中間的 R2 時插在 R1 後面
  const mid = restoreLost(sp, { ...sp, requirements: [sp.requirements[0], sp.requirements[2]] });
  assert.deepEqual(mid.spec.requirements.map((x) => x.id), ['R1', 'R2', 'R3']);
});

// ── S2：補回擴到細分與第 4 步 ─────────────────────────────────
test('AC2.2 細分少了大綱的條目就補回', async () => {
  setEnv({ FAKE_DETAIL_DROP: '1' });
  const { store, engine, calls } = setup({ '5／檢查修補': () => ({}) }); // CC-107：審查前的檢查修補不動，留住第 1 輪的程式檢查結果
  const r = await settle(store, engine, engine.start(input('T-2222')).id);
  assert.ok(logs(r).includes('細分少了 R3、B1、S3，已照大綱補回'), logs(r).join('\n'));
  const detail = calls.find((c) => c.h === '5／細分').data;
  assert.ok(!detail.requirements.some((x) => x.id === 'R3'), '假 claude 的細分真的少了 R3');
  const first = (r.steps.spec.rounds || r.steps.spec.hold.rounds)[0]; // T-024：R3 一直沒有 AC，到上限會停下（rounds 在 hold）
  assert.equal(first.lint.find((l) => l.item === '每條需求都有驗收條件').note, '沒有 AC：R3');
  // 第 1 輪送審的草稿已有補回的條目（S3 照大綱補回、acs 是空陣列）
  const md = calls.find((c) => c.h === '5／自我審查').prompt;
  assert.ok(md.includes('**R3**') && md.includes('**B1**') && md.includes('**S3**'), '送審草稿有補回的 R3、B1、S3');
});

test('AC2.3 第 4 步修訂少了條目就補回', async () => {
  setEnv({ FAKE_FIX: '1', FAKE_REVISE4_DROP: '1' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2223')).id);
  assert.equal(r.status, 'done', r.error);
  const rv = calls.find((c) => c.h === '4／修訂').data;
  assert.ok(!rv.baseline.length && !rv.slices.some((s) => s.id === 'S3'), '假 claude 的修訂真的少了 B1、S3');
  assert.deepEqual(r.steps.plan.out.baseline.map((x) => x.id), ['B1']);
  assert.deepEqual(r.steps.plan.out.slices.map((x) => x.id), ['S1', 'S2', 'S3']);
  assert.ok(logs(r, 'plan').includes('修訂少了 B1、S3，已補回'), logs(r, 'plan').join('\n'));
});

test('AC2.4 帶補充重跑只記錄不補回', async () => {
  setEnv();
  const { store, engine } = setup();
  const id = engine.start(input('T-2224')).id;
  let r = await settle(store, engine, id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.steps.plan.out.slices.map((x) => x.id), ['S1', 'S2', 'S3']);
  setEnv({ FAKE_REVISE4_DROP: '1' });
  engine.rerun(id, { step: 'plan', note: '補充：S3 先不做' });
  r = await settle(store, engine, id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.steps.plan.out.baseline, []);
  assert.deepEqual(r.steps.plan.out.slices.map((x) => x.id), ['S1', 'S2']);
  assert.ok(logs(r, 'plan').includes('帶補充修訂少了 B1、S3（照補充處理，沒有補回）'), logs(r, 'plan').join('\n'));
});

// ── S3：編號對照與編號修補 ───────────────────────────────────
test('AC3.1 編號對照檢查', () => {
  const sp = fixtureSpec();
  sp.acceptance = [...sp.acceptance.filter((a) => a.req !== 'R3'), { id: 'AC4.1', req: 'R4', kind: '正向', given: 'g', when: 'w', then: 't', test: 'AC4.1 x' }];
  sp.slices = [sp.slices[0], { ...sp.slices[1], acs: ['AC2.1', 'AC9.9'] }, { ...sp.slices[2], acs: ['AC4.1'] }];
  sp.impactMap = [{ ...sp.impactMap[0], req: 'R7' }, { ...sp.impactMap[0], req: 'R1、R2' }, { ...sp.impactMap[1], req: 'R1～R3' }];
  assert.deepEqual(xrefSpec(sp), [
    '沒有 AC 的需求：R3',
    '對不到需求的 AC：AC4.1→R4',
    '沒被切片涵蓋的 AC：AC2.2',
    '切片引用不存在的 AC：S2→AC9.9',
    '影響地圖引用不存在的需求：第 1 列→R7',
  ]);
  assert.deepEqual(xrefSpec(fixtureSpec()), []);
});

test('AC3.2 編號對不上就立刻修補一次', async () => {
  setEnv({ FAKE_FIX5: '1', FAKE_REVISE5: 'dangle' });
  fs.writeFileSync(argsLog, '');
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2232')).id);
  assert.equal(r.status, 'done', r.error);
  const fx = readArgs().filter((c) => `${c.step}/${c.name}` === '5/編號修補');
  assert.equal(fx.length, 1);
  assert.equal(argOf(fx[0], '--tools'), '');
  assert.ok(argOf(fx[0], '--json-schema').includes('"removed"'));
  assert.ok(calls.find((c) => c.h === '5／編號修補').prompt.includes('S3→AC3.9'));
  const L = logs(r), a = L.findIndex((t) => t.startsWith('修訂後編號對照沒過：')), b = L.indexOf('編號修補後對照通過');
  assert.ok(a >= 0 && b > a, L.join('\n'));
  assert.equal(r.steps.spec.rounds.length, 2, '編號修補不算一輪');
  assert.equal(r.steps.spec.rounds[0].revision.fixids, 1);
  assert.ok(!r.steps.spec.out.slices.some((s) => s.acs.includes('AC3.9')));
});

test('AC3.3 編號修補最多一次', async () => {
  setEnv({ FAKE_FIX5: '1', FAKE_REVISE5: 'dangle', FAKE_FIXIDS: 'bad' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2233')).id);
  assert.ok(r.status === 'done' || r.waiting?.kind === 'review', r.error); // T-024：程式檢查一直沒過時到上限停下
  // 第 1 次修訂之後、第 2 輪審查之前只修補 1 次
  const seq = calls.map((c) => c.h);
  const from = seq.indexOf('5／修訂'), to = seq.indexOf('5／自我審查', from);
  assert.equal(seq.slice(from, to).filter((h) => h === '5／編號修補').length, 1, seq.join(' → '));
  assert.ok(logs(r).includes('編號修補後仍沒過：切片引用不存在的 AC：S3→AC3.9，交給下一輪'), logs(r).join('\n'));
  const r2 = (r.steps.spec.rounds || r.steps.spec.hold.rounds)[1];
  assert.equal(r2.lint.find((l) => l.item === '切片引用的 AC 與擋住關係都存在、沒有循環').ok, false);
});

// ── S4：簡易版本 ─────────────────────────────────────────────
test('AC4.1 每次規格變動存一份簡易版本', async () => {
  setEnv({ FAKE_FIX: '1', FAKE_FIX5: '1', FAKE_REVISE5: 'dangle' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2241')).id);
  assert.equal(r.status, 'done', r.error);
  const dir = path.join(store.dataDir, 'runs', r.id, 'versions');
  const names = fs.readdirSync(dir).sort();
  assert.deepEqual(names, ['001-plan-draft.json', '002-plan-revise.json', '003-spec-detail.json', '004-spec-polish.json', '005-spec-revise-1.json', '006-spec-fixids-1.json']);
  const v = (n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
  for (const n of names) { const x = v(n); assert.ok(x.at && x.step && x.label && x.data, n); }
  assert.deepEqual(v('001-plan-draft.json').data, calls.find((c) => c.h === '4／大綱').data);
  assert.deepEqual(v('003-spec-detail.json').data.acceptance, calls.find((c) => c.h === '5／細分').data.acceptance);
  assert.deepEqual(v('004-spec-polish.json').patch, calls.find((c) => c.h === '5／補細節').data); // T-024 R1
  assert.deepEqual(v('005-spec-revise-1.json').patch, calls.find((c) => c.h === '5／修訂').data);
  assert.deepEqual(v('006-spec-fixids-1.json').patch, calls.find((c) => c.h === '5／編號修補').data);
  assert.deepEqual(v('006-spec-fixids-1.json').data.slices, r.steps.spec.out.slices, '最後一版就是寫出的 spec');
  assert.ok(!fs.readFileSync(path.join(store.dataDir, 'runs', r.id, 'run.json'), 'utf8').includes('"patch"'), 'run.json 不含版本內容');
});

test('AC4.2 存版本失敗不擋流程', async () => {
  setEnv({ FAKE_FIX: '1', FAKE_FIX5: '1' });
  const { store, engine } = setup();
  const id = engine.start(input('T-2242')).id;
  fs.writeFileSync(path.join(store.dataDir, 'runs', id, 'versions'), '佔住'); // 同名檔案：資料夾建不起來
  const r = await settle(store, engine, id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(fs.existsSync(r.result.file));
  const fails = [...logs(r, 'plan'), ...logs(r)].filter((t) => t.startsWith('存版本失敗：'));
  assert.equal(fails.length, 1, fails.join('\n'));
});

// ── S5：小建議一起修訂、審查去重 ─────────────────────────────
const pass = () => CHECKLIST.map((item) => ({ item, pass: true, note: '' }));
const review = (o) => ({ checklist: pass(), fixes: [], escapes: [], canStart: true, ...o });

// T-024 D3（推翻 T-022 D5）：小建議由審查前的補細節處理，沒過時只交 blocker 給修訂
test('AC5.1 沒過時只交會做錯的修正給修訂，小建議不交', async () => {
  setEnv({ FAKE_FIX5: 'mixed' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2251')).id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.steps.spec.rounds.map((x) => x.pass), [false, true]);
  const fx = r.steps.spec.rounds[0].review.fixes;
  const p = calls.find((c) => c.h === '5／修訂').prompt;
  assert.ok(p.includes(fx.find((f) => f.severity === 'blocker').problem), '修訂拿到 blocker');
  assert.ok(!p.includes(fx.find((f) => f.severity === 'minor').problem), '修訂沒拿到小建議');
  assert.ok(logs(r).includes('第 1 輪沒過（1 個會做錯的修正），修訂後再審…'), logs(r).join('\n'));
});

test('AC5.2 只因程式檢查沒過時只修程式檢查，小建議列成 💡（T-024 D3）', async () => {
  setEnv({ FAKE_STALE_VER: '1', FAKE_FIX5: 'minor' });
  // 拋棄式 git 專案：Claude 端 plugin.json 是 1.0.6，細分寫死 1.0.5 → 程式檢查沒過（同 spec-version 的 AC3.5）
  const dir = path.join(tmp, 'stale');
  const cl = path.join(dir, 'v2', 'plugins', 'x', 'claude', '.claude-plugin', 'plugin.json');
  fs.mkdirSync(path.dirname(cl), { recursive: true });
  fs.writeFileSync(cl, JSON.stringify({ name: 'cc-x', version: '1.0.6' }));
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'init');
  const { store, engine, calls } = setup({ '5／檢查修補': () => ({}) }); // CC-107：審查前的檢查修補沒修好，第 1 輪仍是程式檢查沒過
  const r = await settle(store, engine, engine.start(input('T-2252', { project: dir })).id);
  assert.equal(r.status, 'done', r.error);
  const [r1, r2] = r.steps.spec.rounds;
  assert.equal(r1.pass, false);
  assert.ok(!r1.review.fixes.some((f) => f.severity !== 'minor'), '第 1 輪只有小建議');
  assert.ok(r1.lint.some((l) => !l.ok), '第 1 輪是程式檢查沒過');
  const minor = r1.review.fixes[0];
  assert.ok(!calls.find((c) => c.h === '5／修訂').prompt.includes(minor.problem), '修訂沒拿到小建議');
  assert.equal(r2.pass, true);
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(md.includes(`- 💡 〔${minor.target}〕${minor.problem}`));
  // 只有小建議、程式檢查全過：照舊 1 輪通過、不修訂（B3）
  setEnv({ FAKE_FIX5: 'minor' });
  const o = setup();
  const r0 = await settle(o.store, o.engine, o.engine.start(input('T-2253')).id);
  assert.deepEqual(r0.steps.spec.rounds.map((x) => x.pass), [true]);
  assert.ok(!o.calls.some((c) => c.h === '5／修訂'));
});

test('AC5.3 審查提示詞只要會做錯的問題（T-024 R2）', () => {
  const run = { id: 'r', input: { ticketId: 'T-9', raw: 'x', source: {}, project }, steps: { classify: { out: {} }, scan: { out: {} } }, decisions: [], notes: [] };
  const p = reviewPrompt(run, 'MD', S.REVIEW5, { title: '［步驟 5／自我審查］', notes: 'spec' });
  assert.ok(p.includes('只列會讓開發做錯或卡住的問題（blocker），盡量一次列完'));
  assert.ok(!p.includes('minor：措辭'));
});

test('AC6.1 第 5 步審查的修正多 again 欄', async () => {
  const f5 = S.REVIEW5.properties.fixes.items, f4 = S.REVIEW.properties.fixes.items;
  assert.equal(f5.properties.again.type, 'string');
  assert.ok(f5.required.includes('again'));
  assert.match(f5.properties.again.description, /第 N 輪：理由/);
  assert.match(f5.properties.again.description, /空字串/);
  assert.ok(!('again' in f4.properties), 'REVIEW 沒有 again');
  const { again, ...rest } = f5.properties;
  assert.deepEqual(rest, f4.properties, '其他欄位和 REVIEW 相同');
  setEnv({ FAKE_FIX5: '1' });
  fs.writeFileSync(argsLog, '');
  const { store, engine } = setup();
  const r = await settle(store, engine, engine.start(input('T-2261')).id);
  assert.equal(r.status, 'done', r.error);
  const a = readArgs();
  for (const c of a.filter((x) => `${x.step}/${x.name}` === '5/自我審查')) assert.ok(argOf(c, '--json-schema').includes('"again"'));
  for (const c of a.filter((x) => `${x.step}/${x.name}` === '4/自我審查')) assert.equal(argOf(c, '--json-schema'), JSON.stringify(S.REVIEW4)); // CC-94：第 4 步審查多 factGaps
  // 交叉審查的第二家也拿 REVIEW5
  const x = setup({ '5／自我審查': () => review() });
  const rx = await settle(x.store, x.engine, x.engine.start(input('T-2262', { cross: { agent: 'gemini', primary: 'claude' } })).id);
  assert.equal(rx.status, 'done', rx.error);
  const rv = x.calls.filter((c) => c.h === '5／自我審查');
  assert.deepEqual(rv.map((c) => c.who).sort(), ['gemini', 'main']);
  assert.ok(rv.every((c) => c.schema === S.REVIEW5));
});

// T-024 R4（取代 T-022 R6）：第 2 輪起只附上一輪的 blocker 與改到的條目
test('AC6.2 第 2 輪起審查拿到上一輪的 blocker', async () => {
  setEnv({ FAKE_FIX5: 'mixed' });
  const { store, engine, calls } = setup();
  const r = await settle(store, engine, engine.start(input('T-2262b')).id);
  assert.equal(r.status, 'done', r.error);
  const [p1, p2] = calls.filter((c) => c.h === '5／自我審查').map((c) => c.prompt);
  assert.ok(!p1.includes('上一輪的 blocker'));
  assert.ok(p2.includes('上一輪的 blocker'));
  const block = p2.split('上一輪的 blocker')[1];
  for (const f of r.steps.spec.rounds[0].review.fixes) assert.equal(block.includes(f.problem), f.severity === 'blocker', f.problem);
  assert.ok(block.includes('"round": 1'));
  assert.ok(p2.includes('只准報上一輪 blocker 沒修好的'));
});

test('AC6.3 重報數顯示在詳細頁與執行紀錄', async () => {
  const B = { target: 'a', problem: 'p', suggestion: 's', severity: 'blocker', again: '' };
  const M = { ...B, severity: 'minor', again: '第 1 輪：草案那處改過了' };
  const x = { n: 2, pass: false, lint: [], review: { checklist: [], fixes: [B, M, { ...M, again: '第 1 輪：改判 minor' }] } };
  assert.equal(roundText(x), '第 2 輪：沒過（1 條會做錯、2 條小建議、0 項清單沒過、0 項程式檢查沒過、重報 2 條）');
  const old = { n: 1, pass: false, lint: [], review: { checklist: [], fixes: [{ target: 'a', problem: 'p', suggestion: 's' }] } };
  assert.equal(roundText(old), '第 1 輪：沒過（1 條會做錯、0 條小建議、0 項清單沒過、0 項程式檢查沒過）');
  setEnv();
  const { store, engine } = setup({ '5／自我審查': (o, n) => (n === 1 ? review({ fixes: [B, M, { ...M, problem: 'q', again: '第 1 輪：x' }] }) : review()) });
  const r = await settle(store, engine, engine.start(input('T-2263')).id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(logs(r).includes('第 1 輪沒過（1 個會做錯的修正、重報 2 條），修訂後再審…'), logs(r).join('\n'));
});

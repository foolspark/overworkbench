// T-031 S5：盤點背景工作（v2/core/triage.js 的 buildTriagePrompt／TRIAGE_SCHEMA／checkSchema／runTriage，BG_JOBS 的 triage 項）。
// 拋棄式 CC_HOME（fake-env.js）；AI 一律用注入的假 runner（依 prompt 前綴「［盤點］」回假結果），不打真的 claude。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, folderOf } from '../core/paths.js';
import { BG_JOBS } from '../core/bgjobs.js';
import { normalizeSettings } from '../core/settings.js';
import { BG_JOB_LABEL } from '../web/js/agents-map.js';
import { classify } from '../web/js/triage-map.js';
import {
  buildTriagePrompt, TRIAGE_SCHEMA, checkSchema, runTriage, triageKey, readLatest, TRIAGE_PROMPT_MAX, triageJobKey,
} from '../../features/handoff/lib/triage.js';

const MIN = 60 * 1000, DAY = 86400000;
const NOW = Date.parse('2026-12-18T10:00:00.000Z');
const iso = (t) => new Date(t).toISOString();
const subdir = (dir) => path.join(DATA_DIR, 'triage', folderOf(triageKey(dir)));
const lines = (s) => new Set(s.split('\n'));
async function until(cond, ms = 3000) {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error('等不到條件'); await new Promise((r) => setTimeout(r, 10)); }
}
const conv = (id, o = {}) => ({
  id, agent: 'claude', title: '', preview: '', activeAt: iso(NOW - DAY), canArchive: true, tabOpen: false, live: null, busy: false,
  cache: null, inSession: false, sessionStatus: null, handoff: null, ...o,
});
const SE = () => normalizeSettings({});

test('AC9.1 BG_JOBS 新增 triage 只接在最後、各期望表與標籤同步', () => {
  const rows = Object.values(BG_JOBS).map((j) => [j.id, j.needs[0], j.tier, j.timeoutMs]);
  assert.equal(rows.length, 11);
  assert.deepEqual(rows[10], ['triage', 'text', 'main', 10 * MIN]);
  assert.deepEqual(rows.slice(0, 10).map((r) => r[0]), ['title', 'enrich', 'feedback', 'vibe', 'visualize', 'aitheme', 'reorganize', 'harvest', 'spec', 'grill']);
  assert.deepEqual(BG_JOBS.triage.needs, ['text', 'schema', 'readonly']);
  assert.equal(BG_JOBS.triage.tools, 'readonly');
  assert.ok(Object.isFrozen(BG_JOBS) && Object.values(BG_JOBS).every(Object.isFrozen));
  // 標籤：triage 接在 grill 後面，vibe／spec／grill 原順序不變
  assert.deepEqual(Object.keys(BG_JOB_LABEL).slice(-3), ['spec', 'grill', 'triage']);
  const src = fs.readFileSync(fileURLToPath(new URL('../web/js/agents-map.js', import.meta.url)), 'utf8');
  assert.match(src, /vibe: '需求簡報'.*spec: '需求規格', grill: '需求問答', triage: '/);
  assert.equal(triageJobKey('C:/X/Proj'), 'triage:' + triageKey('c:/x/proj'));
  // bg-runner 的凍結快照不動
  const snap = fileURLToPath(new URL('./bg-runner.snap.json', import.meta.url));
  assert.doesNotMatch(fs.readFileSync(snap, 'utf8'), /triage/);
});

// ===== AC9.3：prompt 上限與裁切順序 =====
test('AC9.3 prompt 超過 60k 字照固定順序裁、固定部分過長也不死迴圈、記錄裁掉筆數', { timeout: 5000 }, () => {
  assert.equal(TRIAGE_PROMPT_MAX, 60000);
  // 情境一：不確定對話很多
  {
    const unc = Array.from({ length: 300 }, (_, i) => conv(`u-${String(i).padStart(4, '0')}`, { title: '標題' + i, preview: 'p'.repeat(300), activeAt: iso(NOW - (i * 1000 + 7) * 60000) }));
    const closed = Array.from({ length: 20 }, (_, i) => ({ id: `T-${String(i + 1).padStart(4, '0')}`, status: 'done' }));
    const subjects = Array.from({ length: 50 }, (_, i) => `subject-${i}`);
    const snap = { dir: '/p', key: '/p', at: iso(NOW), conversations: unc, issues: { open: [], closed }, git: { unpushed: 0, unpublished: false, commits: [], subjects, changes: [], changedCount: 0 } };
    const cls = unc.map((c) => ({ id: c.id, category: '不確定', forAi: 'brief' }));
    const { prompt, trimmed } = buildTriagePrompt(snap, cls);
    assert.ok(prompt.length <= 60000, `長度 ${prompt.length}`);
    const kept = unc.filter((c) => prompt.includes(`"id":"${c.id}"`)), cut = unc.filter((c) => !prompt.includes(`"id":"${c.id}"`));
    assert.ok(cut.length > 0 && kept.length > 0);
    assert.equal(trimmed, cut.length);
    const oldestKept = Math.min(...kept.map((c) => Date.parse(c.activeAt))), newestCut = Math.max(...cut.map((c) => Date.parse(c.activeAt)));
    assert.ok(newestCut < oldestKept, '被裁的都比留下的舊');
    assert.ok(prompt.includes('"id":"u-0000"'), '最新的還在');
    const L = lines(prompt);
    for (const c of closed) assert.ok(L.has(`- ${c.id}｜done`), c.id);
    for (const s of subjects) assert.ok(L.has(`- ${s}`), s);
  }
  // 情境二：固定部分本身就超過 60000 字
  {
    const unc = [conv('u-old', { title: '舊', activeAt: iso(NOW - 5 * DAY) }), conv('u-new', { title: '新', activeAt: iso(NOW - DAY) })];
    const closed = Array.from({ length: 5000 }, (_, i) => ({ id: `T-${String(i + 1).padStart(4, '0')}`, status: i % 2 ? 'done' : 'cancel' }));
    const subjects = Array.from({ length: 50 }, (_, i) => `S${String(i).padStart(2, '0')}-` + 'x'.repeat(1200));
    const cats = ['可關', '進行中', '等我'];
    const others = Array.from({ length: 1200 }, (_, i) => conv(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, { handoff: { topic: null, next: '', owner: null, ask: false, issueIds: ['T-0001', 'T-0002'] } }));
    const snap = { dir: '/p', key: '/p', at: iso(NOW), conversations: [...unc, ...others], issues: { open: [], closed }, git: { unpushed: 0, unpublished: false, commits: [], subjects, changes: [], changedCount: 0 } };
    const cls = [...unc.map((c) => ({ id: c.id, category: '不確定', forAi: 'brief' })), ...others.map((c, i) => ({ id: c.id, category: cats[Math.floor(i / 400)], forAi: null }))];
    const { prompt, trimmed } = buildTriagePrompt(snap, cls);
    assert.ok(prompt.length <= 60000, `長度 ${prompt.length}`);
    const L = lines(prompt);
    assert.ok(!prompt.includes('"id":"u-old"') && !prompt.includes('"id":"u-new"'), '2 筆不確定全被裁');
    const keptClosed = closed.filter((c) => L.has(`- ${c.id}｜${c.status}`)).length;
    const keptSubj = subjects.filter((s) => L.has(`- ${s}`)).length;
    const keptOther = others.filter((c) => prompt.includes(c.id)).length;
    // 各類都是從尾端裁：留下的是前段
    assert.ok(closed.slice(0, keptClosed).every((c) => L.has(`- ${c.id}｜${c.status}`)));
    assert.ok(subjects.slice(0, keptSubj).every((s) => L.has(`- ${s}`)));
    assert.ok(others.slice(0, keptOther).every((c) => prompt.includes(c.id)));
    assert.ok(keptOther < others.length, '這個情境要裁到可關／進行中／等我的 id 清單');
    // 後一類有被裁，前一類就已經裁空
    if (keptSubj < subjects.length) assert.equal(keptClosed, 0);
    if (keptOther < others.length) assert.equal(keptSubj, 0);
    assert.equal(trimmed, 2 + (closed.length - keptClosed) + (subjects.length - keptSubj) + (others.length - keptOther));
  }
});

// ===== AC10.1／AC10.3：schema =====
const GOOD = () => ({
  order: [{ issueIds: ['T-001'], owner: '我', reason: '擋住 T-002', title: '做 A', state: '待辦', next: '回覆', blocks: [{ id: 'T-002', inferred: false }],
    acceptance: { steps: ['重開 App → 開新對話 → 看到 A'], pass: '三次都看到 A' } }],
  verdicts: [{ id: 'c-4', category: '保留', reason: '還在討論' }],
  mismatches: [{ issueId: 'T-003', desc: '寫待辦但已完成', evidence: 'commit abc 已做完' }],
});
const ORDER_KEYS = ['acceptance', 'blocks', 'issueIds', 'next', 'owner', 'reason', 'state', 'title'];
test('AC10.1 盤點 AI 輸出 schema 規定建議順序帶 issueIds、不確定判定限定四類、不一致清單三項', () => {
  const S = TRIAGE_SCHEMA;
  assert.equal(S.type, 'object');
  assert.deepEqual([...S.required].sort(), ['mismatches', 'order', 'verdicts']);
  for (const k of ['order', 'verdicts', 'mismatches']) assert.equal(S.properties[k].type, 'array');
  const o = S.properties.order.items;
  assert.deepEqual([...o.required].sort(), ORDER_KEYS);
  assert.equal(o.properties.issueIds.type, 'array');
  assert.equal(o.properties.issueIds.minItems, 1);
  const v = S.properties.verdicts.items;
  assert.deepEqual([...v.required].sort(), ['category', 'id', 'reason']);
  assert.deepEqual(v.properties.category.enum, ['可關', '進行中', '等我', '保留']);
  const m = S.properties.mismatches.items;
  assert.deepEqual([...m.required].sort(), ['desc', 'evidence', 'issueId']);
  assert.deepEqual(checkSchema(S, GOOD()), []);
});

test('AC10.3 建議順序 issueIds 為空或不一致項缺證據時 schema 驗證失敗', () => {
  const a = GOOD(); a.order[0].issueIds = [];
  const ea = checkSchema(TRIAGE_SCHEMA, a);
  assert.ok(ea.length > 0);
  assert.ok(ea.some((e) => /^order\[0\]\.issueIds/.test(e)), ea.join(' / '));
  const b = GOOD(); delete b.mismatches[0].evidence;
  const eb = checkSchema(TRIAGE_SCHEMA, b);
  assert.ok(eb.length > 0);
  assert.ok(eb.some((e) => /^mismatches\[0\]\.evidence/.test(e)), eb.join(' / '));
  const c = GOOD(); c.verdicts[0].category = '刪掉';
  assert.ok(checkSchema(TRIAGE_SCHEMA, c).some((e) => /^verdicts\[0\]\.category/.test(e)));
});

// ===== T-032 AC2.1～AC2.3：order 新欄位、owner 與 prompt；驗收路線併進 order 的 acceptance =====
test('AC2.1 TRIAGE_SCHEMA order 新欄位與 acceptance 必填、頂層不再有 route', () => {
  const S = TRIAGE_SCHEMA;
  const o = S.properties.order.items;
  assert.deepEqual([...o.required].sort(), ORDER_KEYS);
  const b = o.properties.blocks.items;
  assert.deepEqual([...b.required].sort(), ['id', 'inferred']);
  assert.equal(b.properties.inferred.type, 'boolean');
  assert.equal(o.properties.issueIds.minItems, 1);
  const a = o.properties.acceptance;
  assert.deepEqual([...a.required].sort(), ['pass', 'steps']);
  assert.equal(a.properties.steps.type, 'array');
  assert.equal(S.properties.route, undefined);
  assert.deepEqual(checkSchema(S, GOOD()), []);
  const empty = GOOD(); empty.order[0].acceptance = { steps: [], pass: '' };
  assert.deepEqual(checkSchema(S, empty), []);
});

test('AC2.2 order 缺欄位、acceptance 缺 steps、issueIds 為空、多送 route 時驗失敗', () => {
  const first = (g) => checkSchema(TRIAGE_SCHEMA, g);
  const a = GOOD(); delete a.order[0].title;
  const b = GOOD(); delete b.order[0].blocks[0].inferred;
  const c = GOOD(); c.order[0].issueIds = [];
  const d = GOOD(); delete d.order[0].acceptance.steps;
  const e = GOOD(); e.route = [];
  for (const g of [a, b, c, d, e]) assert.ok(first(g).length > 0);
  assert.ok(first(a).some((x) => x.startsWith('order[0].title')), first(a).join(' / '));
  assert.ok(first(b).some((x) => x.startsWith('order[0].blocks[0].inferred')), first(b).join(' / '));
  assert.ok(first(c).some((x) => x.startsWith('order[0].issueIds')), first(c).join(' / '));
  assert.ok(first(d).some((x) => x.startsWith('order[0].acceptance.steps')), first(d).join(' / '));
  assert.ok(first(e).some((x) => x.startsWith('route')), first(e).join(' / '));
});

test('AC2.3 owner 限制、完整 key 清單、驗收方案與不一致的排除規則寫進 schema 和 prompt', () => {
  const desc = TRIAGE_SCHEMA.properties.order.items.properties.owner.description;
  const head = buildTriagePrompt(snapFor(PROJ('p23')), []).prompt;
  for (const [name, t] of [['schema description', desc], ['prompt', head]]) {
    for (const w of ['我', 'Claude', '外部', '外部：誰', '只能填']) assert.ok(t.includes(w), name + ' 缺 ' + w);
  }
  for (const w of ['title', 'state', 'next', 'blocks', 'waits', '等待：ID', 'inferred:true', '等外部的排最後',
    'issueIds', 'owner', 'reason', 'acceptance（steps、pass）', "每個欄位都必須出現；沒有值就填 []、''，不可省略",
    'verify:true', '不要把 next 換句話說', '一題對一步', 'doneWhen', '觀察期',
    '未 push 筆數', '未提交檔案數', '外部事件', '寧缺勿濫']) assert.ok(head.includes(w), 'prompt 缺 ' + w);
  assert.ok(!head.includes('route'), 'prompt 不再要 route');
});

// ===== AC9.4／AC11.1：runTriage =====
const PROJ = (n) => path.resolve(DATA_DIR, '..', 'proj-' + n);
function snapFor(dir) {
  const conversations = [
    conv('c-close', { title: '可關標題', preview: '可關預覽', activeAt: iso(NOW - 8 * DAY) }), // 規則 d
    conv('c-doing', { title: '進行中標題', preview: '進行中預覽', inSession: true }), // 1a
    conv('c-wait', { title: '等我標題', preview: '等我預覽', handoff: { topic: 't', next: '〔我〕回覆', owner: 'me', ask: true, issueIds: ['T-001'] } }),
    conv('c-unc', { title: '不確定標題', preview: '不確定預覽', activeAt: iso(NOW - 2 * DAY) }),
  ];
  const closed = Array.from({ length: 5 }, (_, i) => ({ id: `T-10${i}`, status: 'done' }));
  const subjects = Array.from({ length: 50 }, (_, i) => `feat: 主旨 ${i}`);
  return { dir, key: triageKey(dir), at: iso(NOW), conversations, issues: { open: [{ id: 'T-001', status: 'todo', owner: '我', priority: '高', next: '回覆', waits: [] }], closed }, git: { unpushed: 0, unpublished: false, commits: [], subjects, changes: [], changedCount: 0 } };
}
function gateRunner(result) {
  let open; const gate = new Promise((r) => { open = r; });
  const calls = [];
  const runner = { supports: { text: true, schema: 'native', readonly: true }, async run(o) {
    calls.push(o);
    await gate;
    if (o.prompt.startsWith('［盤點］')) return { text: '', data: result };
    throw new Error('假 runner 不認得這個 prompt');
  } };
  return { runner, calls, release: () => open() };
}

test('AC9.4 盤點背景工作以 readonly、tier main 執行，prompt 依分類裁欄位，先寫 pending 再覆寫成結果', async () => {
  const dir = PROJ('job'), snapshot = snapFor(dir);
  const fake = GOOD();
  const { runner, calls, release } = gateRunner(fake);
  const se = SE();
  const p = runTriage(dir, { runner, now: NOW, snapshot, settings: se });
  await until(() => calls.length === 1);
  const o = calls[0];
  assert.equal(o.tools, 'readonly');
  assert.equal(o.model, se.agents.claude.toolModel, 'tier main＝用 toolModel');
  assert.notEqual(o.model, se.agents.claude.fastModel);
  assert.deepEqual(o.schema, TRIAGE_SCHEMA);
  // 放行前：pending
  const before = await readLatest(dir);
  assert.equal(before.result.ai.status, 'pending');
  assert.equal(before.result.classified.length, 4);
  assert.deepEqual(before.result.classified.map((c) => c.category), ['可關', '進行中', '等我', '不確定']);
  assert.equal(before.result.trimmed, 0);
  // prompt 等於 buildTriagePrompt 的輸出
  assert.equal(o.prompt, buildTriagePrompt(snapshot, before.result.classified).prompt);
  assert.ok(o.prompt.length <= 60000);
  const L = lines(o.prompt);
  assert.ok(L.has('- c-close｜可關｜'));
  assert.ok(L.has('- c-doing｜進行中｜'));
  assert.ok(L.has('- c-wait｜等我｜T-001'));
  for (const w of ['可關標題', '可關預覽', '進行中標題', '進行中預覽', '等我標題', '等我預覽']) assert.ok(!o.prompt.includes(w), w);
  for (const w of ['不確定標題', '不確定預覽', iso(NOW - 2 * DAY)]) assert.ok(o.prompt.includes(w), w);
  for (const c of snapshot.issues.closed) assert.ok(L.has(`- ${c.id}｜done`), c.id);
  for (const s of snapshot.git.subjects) assert.ok(L.has(`- ${s}`), s);
  assert.ok(!/\.jsonl/i.test(o.prompt), '不含 jsonl 路徑');
  // 放行後：同一個檔被覆寫成 ok
  release();
  const r = await p;
  assert.equal(r.file, before.file);
  const after = await readLatest(dir);
  assert.equal(after.file, before.file);
  assert.equal(after.result.ai.status, 'ok');
  assert.deepEqual(after.result.ai.order, fake.order);
  assert.deepEqual(after.result.ai.verdicts, fake.verdicts);
  assert.deepEqual(after.result.ai.mismatches, fake.mismatches);
  assert.ok(!Number.isNaN(Date.parse(after.result.ai.finishedAt)) && new Date(after.result.ai.finishedAt).toISOString() === after.result.ai.finishedAt);
  assert.deepEqual(fs.readdirSync(subdir(dir)), [before.file]);
  // classify 是同一套（triage-map）
  assert.deepEqual(after.result.classified, snapshot.conversations.map((c) => classify(c, { issues: [...snapshot.issues.open, ...snapshot.issues.closed], conversations: snapshot.conversations, now: NOW })));
});

test('AC11.1 AI 失敗或逾時時保留程式分類並標記 failed 與錯誤', async () => {
  const se = SE();
  // 例外
  {
    const dir = PROJ('fail'), snapshot = snapFor(dir);
    const runner = { supports: { text: true, schema: 'native', readonly: true }, async run() { throw new Error('假的 AI 錯誤'); } };
    const r = await runTriage(dir, { runner, now: NOW, snapshot, settings: se });
    const { file, result } = await readLatest(dir);
    assert.equal(file, r.file);
    assert.equal(result.classified.length, 4);
    assert.equal(result.ai.status, 'failed');
    assert.match(result.ai.error, /假的 AI 錯誤/);
    const { ai: failedAi } = result;
    for (const k of ['order', 'verdicts', 'mismatches']) assert.ok(!failedAi[k] || failedAi[k].length === 0, k);
    // 之後只重跑 AI 那一段：同一個檔被覆寫成 ok，快照與分類沿用
    const ok = gateRunner(GOOD()); ok.release();
    const r2 = await runTriage(dir, { runner: ok.runner, now: NOW + 1000, file, settings: se });
    assert.equal(r2.file, file);
    const again = await readLatest(dir);
    assert.equal(again.file, file);
    assert.equal(again.result.ai.status, 'ok');
    assert.deepEqual(again.result.classified, result.classified);
    assert.deepEqual(fs.readdirSync(subdir(dir)), [file]);
  }
  // 逾時
  {
    const dir = PROJ('timeout'), snapshot = snapFor(dir);
    const runner = { supports: { text: true, schema: 'native', readonly: true }, run: () => new Promise(() => {}) };
    await runTriage(dir, { runner, now: NOW, snapshot, settings: se, timeoutMs: 50 });
    const { result } = await readLatest(dir);
    assert.equal(result.classified.length, 4);
    assert.equal(result.ai.status, 'failed');
    assert.match(result.ai.error, /逾時/);
    const { ai: timeoutAi } = result;
    for (const k of ['order', 'verdicts', 'mismatches']) assert.ok(!timeoutAi[k] || timeoutAi[k].length === 0, k);
  }
  // AI 回的格式不符 schema 也算失敗
  {
    const dir = PROJ('bad'), snapshot = snapFor(dir);
    const bad = GOOD(); bad.order[0].issueIds = [];
    const g = gateRunner(bad); g.release();
    await runTriage(dir, { runner: g.runner, now: NOW, snapshot, settings: se });
    const { result } = await readLatest(dir);
    assert.equal(result.ai.status, 'failed');
    assert.match(result.ai.error, /order\[0\]\.issueIds/);
  }
});

// ===== T-032 S4（改）：runTriage 存 order 的 acceptance、不再寫 route、舊快照重試 =====
const vItem = (id, verify) => ({ id, status: 'todo', owner: '我', priority: '高', next: '', waits: [], title: id, kind: '驗證', doneWhen: '', asks: [], verify });
const snapV = (dir, items) => { const s = snapFor(dir); s.issues.open = items; return s; };
const runOnce = async (dir, snapshot, data) => {
  const g = gateRunner(data); g.release();
  await runTriage(dir, { runner: g.runner, now: NOW, snapshot, settings: SE() });
  return (await readLatest(dir)).result;
};

test('AC6.5 runTriage 存重排後的原始 order（含 acceptance）、不寫 route、失敗分支不帶結果', async () => {
  const dir = PROJ('route65');
  const snapshot = snapV(dir, [vItem('A', true), vItem('B', true)]);
  const fake = GOOD();
  const acc = { steps: ['重開 App'], pass: '看到 A' };
  fake.order = [
    { issueIds: ['X-1'], owner: '外部：廠商', reason: 'r', title: 't', state: 's', next: '', blocks: [], acceptance: { steps: [], pass: '' } },
    { issueIds: ['A'], owner: '我', reason: 'r', title: 't', state: 's', next: '', blocks: [], acceptance: acc },
  ];
  const r = await runOnce(dir, snapshot, fake);
  const { orderRows } = await import('../web/js/triage-map.js');
  assert.equal(r.ai.status, 'ok');
  assert.deepEqual(r.ai.order, orderRows(fake.order).map((x) => x.item));
  assert.notEqual(r.ai.order[0].owner, '外部：廠商');
  assert.deepEqual(r.ai.order[0].acceptance, acc);
  for (const o of r.ai.order) for (const k of ['no', 'ownerLabel', 'ext']) assert.ok(!(k in o), k);
  assert.equal('route' in r['ai'], false);
  const pick = { order: r.ai.order, verdicts: r.ai.verdicts, mismatches: r.ai.mismatches };
  assert.deepEqual(checkSchema(TRIAGE_SCHEMA, pick), []);
  // 失敗分支不帶結果、重試後 ok
  const dir2 = PROJ('route65f');
  const bad = { supports: { text: true, schema: 'native', readonly: true }, async run() { throw new Error('假的錯'); } };
  const snap2 = snapV(dir2, [vItem('A', true)]);
  await runTriage(dir2, { runner: bad, now: NOW, snapshot: snap2, settings: SE() });
  const { file, result } = await readLatest(dir2);
  assert.equal(result.ai.status, 'failed');
  for (const k of ['order', 'verdicts', 'mismatches', 'route']) assert.ok(!(k in result['ai']), k);
  const ok = gateRunner(GOOD()); ok.release();
  await runTriage(dir2, { runner: ok.runner, now: NOW + 1000, file, settings: SE() });
  const again = (await readLatest(dir2)).result;
  assert.equal(again.ai.status, 'ok');
  assert.ok(Array.isArray(again.ai.order[0].acceptance.steps));
});

test('AC8.2 舊快照（待辦沒有 verify 欄位）重試照常產出、不寫 route、快照不變', async () => {
  const dir = PROJ('route82');
  const snapshot = snapFor(dir); // 未結案待辦沒有 verify 欄位（8c332e1 格式）
  const bad = { supports: { text: true, schema: 'native', readonly: true }, async run() { throw new Error('假的錯'); } };
  await runTriage(dir, { runner: bad, now: NOW, snapshot, settings: SE() });
  const { file, result } = await readLatest(dir);
  assert.equal(result.ai.status, 'failed');
  const snapBefore = structuredClone(result.snapshot);
  const ok = gateRunner(GOOD()); ok.release();
  await runTriage(dir, { runner: ok.runner, now: NOW + 1000, file, settings: SE() });
  const again = (await readLatest(dir)).result;
  assert.equal(again.ai.status, 'ok');
  assert.ok(Array.isArray(again.ai.order));
  assert.equal('route' in again['ai'], false);
  assert.deepEqual(again.snapshot, snapBefore);
});

// ===== T-032 AC5.3：第 5 類（未結案待辦的待確認題）=====
test('AC5.3 第 5 類裁待確認題與裁完仍超長照常送出', () => {
  const git = { unpushed: 0, unpublished: false, commits: [], subjects: [], changes: [], changedCount: 0 };
  const item = (n, o = {}) => ({ id: `T-${String(n).padStart(3, '0')}`, status: 'todo', owner: 'claude', priority: '中', next: 'x', waits: [], title: 't', kind: '執行', doneWhen: '', asks: [], verify: false, ...o });
  const rowsOf = (prompt) => prompt.split('\n').filter((l) => l.startsWith('- {')).map((l) => JSON.parse(l.slice(2)));
  // (a)
  {
    const open = Array.from({ length: 200 }, (_, i) => item(i + 1, { asks: ['甲'.repeat(120), '乙'.repeat(120), '丙'.repeat(120)] }));
    const { prompt } = buildTriagePrompt({ conversations: [], issues: { open, closed: [] }, git }, []);
    assert.ok(prompt.length <= 60000, `長度 ${prompt.length}`);
    const rows = rowsOf(prompt);
    assert.deepEqual(rows.map((r) => r.id), open.map((o) => o.id));
    assert.deepEqual(rows[rows.length - 1].asks, []);
    assert.deepEqual(rows[0].asks, open[0].asks);
  }
  // (b)
  {
    const open = Array.from({ length: 3 }, (_, i) => item(i + 1, { title: '題'.repeat(30000), doneWhen: '完'.repeat(30000), asks: ['問'] }));
    const { prompt } = buildTriagePrompt({ conversations: [], issues: { open, closed: [] }, git }, []);
    assert.ok(prompt.length > 60000);
    assert.equal(rowsOf(prompt).length, 3);
  }
});

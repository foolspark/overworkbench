// T-031 S2：盤點分類純函式 triage-map（進行中／等我）
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, stateTagOf, rowsOf, toStep, compareLast, NO_PREV_ORDER_TEXT } from '../web/js/triage-map.js';

const NOW = Date.parse('2026-12-18T00:00:00Z');
const items = [
  { id: 'T-9', status: 'done' }, { id: 'T-10', status: 'todo' }, { id: 'T-1', status: 'done' },
];
const ctx = { issues: { items }, conversations: [], now: NOW };
const base = (o) => ({ id: 'c', agent: 'claude', title: 't', preview: '', activeAt: new Date(NOW - 86400000).toISOString(),
  canArchive: true, tabOpen: false, live: null, busy: false, inSession: false, sessionStatus: null, handoff: null, ...o });
const ho = (o) => ({ topic: 'x', next: '', owner: '使用者', ask: false, issueIds: [], ...o });

test('AC5.1 分類進行中：1a 工作台外一律進行中、1b 以 session status 優先、null 退回 live，stateTag 同順序', () => {
  const a = classify(base({ id: '甲', inSession: true, sessionStatus: 'idle', tabOpen: false, handoff: ho({ issueIds: ['T-1'] }) }), ctx);
  assert.equal(a.category, '進行中'); assert.equal(a.rule, '1a'); assert.equal(a.checkable, false);
  assert.equal(a.defaultChecked, false); assert.equal(a.stateTag, null);
  assert.equal(a.reason, '有 claude 行程正在使用（可能在工作台外）');
  const b = classify(base({ id: '乙', tabOpen: true, inSession: true, sessionStatus: 'busy' }), ctx);
  assert.equal(b.category, '進行中'); assert.equal(b.rule, '1b'); assert.equal(b.stateTag, 'busy');
  const c = classify(base({ id: '丙', tabOpen: true, inSession: true, sessionStatus: 'idle', live: { status: 'busy' } }), ctx);
  assert.notEqual(c.category, '進行中'); assert.equal(c.stateTag, 'idle');
  const d = classify(base({ id: '丁', tabOpen: true, inSession: true, sessionStatus: null, live: { status: 'waiting' } }), ctx);
  assert.equal(d.category, '進行中'); assert.equal(d.rule, 'live'); assert.equal(d.stateTag, 'waiting');
  assert.equal(stateTagOf(base({ tabOpen: false, sessionStatus: 'busy' })), null);
  assert.equal(stateTagOf(base({ tabOpen: true, live: { status: 'idle' }, busy: true })), 'idle');
});

test('AC5.3 分類：session 與 live 都沒有時退回 busy() 推測並帶理由', () => {
  const b = classify(base({ tabOpen: true, busy: true }), ctx);
  assert.equal(b.category, '進行中'); assert.equal(b.rule, 'busy'); assert.equal(b.stateTag, 'busy');
  assert.ok(b.reason.includes('live 未知，依輸出推測'));
  const i = classify(base({ tabOpen: true, busy: false }), ctx);
  assert.notEqual(i.category, '進行中'); assert.equal(i.stateTag, 'idle');
  assert.ok(i.reason.includes('live 未知，依輸出推測'));
});

test('AC7.2 問句且關聯 issue 只結案一部分仍判等我、理由帶負責人與未結案編號', () => {
  const r = classify(base({ handoff: ho({ ask: true, owner: '使用者', issueIds: ['T-9', 'T-10'] }) }), ctx);
  assert.equal(r.category, '等我'); assert.equal(r.rule, 'ask'); assert.equal(r.checkable, false);
  assert.ok(r.reason.includes('使用者')); assert.ok(r.reason.includes('T-10'));
  assert.ok(!r.reason.includes('最後是問句，但關聯 issue 都已結案'));
});

test('未命中任何規則回不確定，forAi 依 handoff 有無', () => {
  const u = classify(base({ handoff: ho() }), ctx);
  assert.equal(u.category, '不確定'); assert.equal(u.rule, null); assert.equal(u.forAi, 'full');
  assert.ok(u.reason.includes('不符合程式規則，交給 AI'));
  assert.equal(classify(base({}), ctx).forAi, 'brief');
});

// ---- S12：可關規則、問句已結案、無 handoff、勾選規則 ----
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const items12 = [
  { id: 'T-1', status: 'done', next: '' }, { id: 'T-2', status: 'done', next: '' },
  { id: 'T-3', status: 'todo', next: '回頭測' }, { id: 'T-4', status: 'todo', next: '' },
  { id: 'T-5', status: 'doing', next: 'x' }, { id: 'T-6', status: 'todo', next: 'y' },
  { id: 'T-7', status: 'done', next: '' },
];
const c12 = (conversations = []) => ({ issues: { items: items12 }, conversations, now: NOW });

test('AC6.1 可關規則 a／b／d 各自命中，空 issueIds 不套 a、落不確定', () => {
  const a = classify(base({ activeAt: ago(1), handoff: ho({ issueIds: ['T-1'] }) }), c12());
  assert.equal(a.category, '可關'); assert.equal(a.rule, 'a'); assert.ok(a.reason.includes('a'));
  const b = classify(base({ activeAt: ago(2), handoff: ho({ next: '〔我〕T-2 與 T-3 已轉進待辦', issueIds: [] }) }), c12());
  assert.equal(b.category, '可關'); assert.equal(b.rule, 'b'); assert.ok(b.reason.includes('b'));
  const b2 = classify(base({ activeAt: ago(2), handoff: ho({ next: '〔我〕開新對話處理 X', owner: 'me', issueIds: [] }) }), c12());
  assert.equal(b2.category, '可關'); assert.equal(b2.rule, 'b');
  const d = classify(base({ activeAt: ago(8), handoff: ho({ issueIds: [] }) }), c12());
  assert.equal(d.category, '可關'); assert.equal(d.rule, 'd'); assert.ok(d.reason.includes('d'));
  const e = classify(base({ activeAt: ago(2), handoff: ho({ issueIds: [] }) }), c12());
  assert.equal(e.category, '不確定'); assert.equal(e.rule, null); assert.ok(e.reason.includes('不符合程式規則，交給 AI'));
  const v = classify(base({ activeAt: ago(2), handoff: ho({ next: '〔我〕T-2 與 T-4 已轉進待辦', issueIds: [] }) }), c12());
  assert.equal(v.category, '不確定');
  assert.deepEqual(toStep(ho({ next: '〔我〕開新對話處理 X', owner: 'me' })), { owner: 'me', ask: false, text: '開新對話處理 X' });
});

test('AC6.2 可關規則 c：未結案 issue 不為空且全被較新對話接手才算，部分重疊或沒有未結案 issue 列不確定', () => {
  const A = base({ id: 'A', activeAt: ago(2), handoff: ho({ issueIds: ['T-5', 'T-6'] }) });
  const newer = (id, ids, d = 1) => base({ id, activeAt: ago(d), handoff: ho({ issueIds: ids }) });
  const one = classify(A, c12([A, newer('B', ['T-5']), newer('C', ['T-6'])]));
  assert.equal(one.category, '可關'); assert.equal(one.rule, 'c');
  assert.ok(one.reason.includes('B') && one.reason.includes('C'));
  assert.equal(classify(A, c12([A, newer('B', ['T-5'])])).category, '不確定');
  assert.equal(classify(A, c12([A, newer('B', ['T-5', 'T-6'], 3)])).category, '不確定');
  const E = base({ id: 'E', activeAt: ago(2), handoff: ho({ issueIds: [] }) });
  const r4 = classify(E, c12([E, newer('B', ['T-5', 'T-6'])]));
  assert.equal(r4.category, '不確定'); assert.equal(r4.rule, null);
});

test('AC7.1 問句但 issue 全結案不算等我、改判可關並寫明理由', () => {
  const r = classify(base({ activeAt: ago(1), handoff: ho({ ask: true, issueIds: ['T-9'] }) }), { ...c12(), issues: { items } });
  assert.equal(r.category, '可關'); assert.equal(r.rule, 'a');
  assert.ok(r.reason.includes('最後是問句，但關聯 issue 都已結案'));
});

test('AC8.1 無 handoff 對話超過 7 天可關、否則不確定', () => {
  const o = classify(base({ activeAt: ago(8) }), c12());
  assert.equal(o.category, '可關'); assert.equal(o.rule, 'd');
  const n = classify(base({ activeAt: ago(2) }), c12());
  assert.equal(n.category, '不確定'); assert.equal(n.forAi, 'brief');
});

test('AC8.2 不能歸檔的 agent 照列但不給勾並註明原因', () => {
  const r = classify(base({ agent: 'codex', canArchive: false, activeAt: ago(10) }), c12());
  assert.equal(r.category, '可關'); assert.equal(r.checkable, false);
  assert.ok(r.reason.includes('此 agent 不支援歸檔'));
  assert.equal(r.note, '此 agent 不支援歸檔');
});

test('AC14.1 勾選與預設勾選規則由 triage-map 決定，AI 判可關的不確定列可勾不預設勾', () => {
  const closed = { issueIds: ['T-1'] };
  const convs = [
    base({ id: 'k1', activeAt: ago(1), handoff: ho(closed) }),
    base({ id: 'k2', activeAt: ago(1), tabOpen: true, sessionStatus: 'idle', live: { status: 'busy' }, handoff: ho(closed) }),
    base({ id: 'cx', agent: 'codex', canArchive: false, activeAt: ago(10) }),
    base({ id: 'a1', inSession: true, handoff: ho(closed) }),
    base({ id: 'w', handoff: ho({ ask: true, issueIds: ['T-5'] }) }),
    base({ id: 'u1', activeAt: ago(2), handoff: ho() }),
    base({ id: 'u2', activeAt: ago(2), handoff: ho() }),
  ];
  const cl = convs.map((c) => classify(c, c12(convs)));
  const rows = rowsOf(cl, [{ id: 'u1', category: '可關', reason: '已由 T-7 接手' }, { id: 'u2', category: '保留', reason: '仍在討論' }]);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.k1.checkable, true); assert.equal(by.k1.defaultChecked, true);
  assert.equal(by.k2.category, '可關'); assert.equal(by.k2.checkable, true); assert.equal(by.k2.defaultChecked, false); assert.equal(by.k2.stateTag, 'idle');
  assert.equal(by.cx.checkable, false); assert.equal(by.cx.note, '此 agent 不支援歸檔');
  assert.equal(by.a1.checkable, false); assert.ok(by.a1.note.includes('工作台外使用中'));
  assert.equal(by.w.checkable, false);
  assert.equal(by.u1.checkable, true); assert.equal(by.u1.defaultChecked, false);
  assert.ok(by.u1.reason.includes('已由 T-7 接手') && by.u1.reason.includes('AI 判定'));
  assert.equal(by.u2.checkable, false);
});

test('AC14.4 空結果回空表、1b busy 可勾不預設勾、1a 不受 AI 判定影響', () => {
  assert.deepEqual(rowsOf([], []), []);
  const convs = [
    base({ id: 'p', tabOpen: true, inSession: true, sessionStatus: 'busy' }),
    base({ id: 'q', activeAt: ago(1), handoff: ho({ issueIds: ['T-1'] }) }),
    base({ id: 'r', inSession: true, activeAt: ago(1) }),
  ];
  const rows = rowsOf(convs.map((c) => classify(c, c12())), [{ id: 'r', category: '可關' }]);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.p.checkable, true); assert.equal(by.p.defaultChecked, false); assert.equal(by.p.stateTag, 'busy');
  assert.equal(by.q.stateTag, null);
  assert.equal(by.r.checkable, false);
});

// ---- S6 compareLast ----
const P1_AT = '2026-12-10T00:00:00.000Z';
const mkPrev = (file, at, aiStatus, extra = {}) => ({ file, result: { at, classified: [], snapshot: { git: { subjects: ['old one'] }, conversations: [] },
  ai: aiStatus === 'ok' ? { status: 'ok', order: [{ issueIds: ['T-1', 'T-2'], owner: 'me', reason: 'r' }] } : { status: 'failed', error: 'x' } , ...extra } });
const prevList = () => [
  mkPrev('p0.json', '2026-12-12T00:00:00.000Z', 'failed', { classified: [{ id: 'X', category: '可關' }, { id: 'Y', category: '可關' }, { id: 'Z', category: '進行中' }] }),
  mkPrev('p1.json', P1_AT, 'ok', { snapshot: { git: { subjects: ['old one'] }, conversations: [] } }),
  mkPrev('p2.json', '2026-12-05T00:00:00.000Z', 'ok'),
];
const cur = (o = {}) => ({ snapshot: { conversations: [{ id: 'X', activeAt: '2026-12-01T00:00:00.000Z', handoff: null }],
  issues: { open: [], closed: [{ id: 'T-1' }, { id: 'T-2' }] }, git: { subjects: ['old one'] }, ...o } });

test('AC13.1 上次建議關的只看程式分類、上次排第 1 的取最近 ai=ok 那份判做了／進行中／沒動', () => {
  const open = { open: [{ id: 'T-2' }], closed: [{ id: 'T-1' }] };
  const A = compareLast(prevList(), cur());
  assert.deepEqual(A.stillOpen, ['X']);
  assert.equal(A.top.file, 'p1.json'); assert.equal(A.top.state, '做了'); assert.deepEqual(A.top.issueIds, ['T-1', 'T-2']);
  const B1 = compareLast(prevList(), cur({ issues: open, conversations: [{ id: 'X', activeAt: '2026-12-01T00:00:00.000Z' },
    { id: 'W', activeAt: '2026-12-11T00:00:00.000Z', handoff: { issueIds: ['T-2'] } }] }));
  assert.deepEqual(B1.stillOpen, ['X']); assert.equal(B1.top.file, 'p1.json'); assert.equal(B1.top.state, '進行中');
  const B2 = compareLast(prevList(), cur({ issues: open, git: { subjects: ['old one', 'fix T-2 bug'] } }));
  assert.deepEqual(B2.stillOpen, ['X']); assert.equal(B2.top.state, '進行中');
  const C = compareLast(prevList(), cur({ issues: open, conversations: [{ id: 'X', activeAt: '2026-12-01T00:00:00.000Z' },
    { id: 'W', activeAt: '2026-12-09T00:00:00.000Z', handoff: { issueIds: ['T-2'] } }], git: { subjects: ['old one', 'unrelated T-9'] } }));
  assert.deepEqual(C.stillOpen, ['X']); assert.equal(C.top.file, 'p1.json'); assert.equal(C.top.state, '沒動');
});

test('AC13.3 沒有前一份或前幾份都不是 ok 時回 none', () => {
  const r1 = compareLast([], cur());
  assert.deepEqual(r1.stillOpen, []); assert.deepEqual(r1.top, { none: true });
  const r2 = compareLast([mkPrev('a.json', P1_AT, 'failed'), mkPrev('b.json', P1_AT, 'failed')], cur());
  assert.deepEqual(r2.top, { none: true });
  assert.equal(NO_PREV_ORDER_TEXT, '上次沒有建議順序');
});

// ---- T-031 S8：批次歸檔與不一致修正文字 ----
import { runArchiveBatch, fixPrompt } from '../web/js/triage-map.js';

test('AC15.2 批次歸檔：沒開的直接打、開著的合成一次確認只對勾選帶 force、彙整結果', async () => {
  const calls = [];
  const post = async (id, opt) => {
    calls.push([id, opt && opt.force ? 'force' : 'plain']);
    if (id === 'B') return { ok: false, unsupported: true, error: '此 agent 不支援歸檔' };
    if ((id === 'C' || id === 'D') && !(opt && opt.force)) return { ok: false, conflict: true, live: true, error: '開在分頁中' };
    return { ok: true };
  };
  const asked = [];
  const confirmOpen = async (list) => { asked.push(list); return ['D']; };
  let reloads = 0;
  const rows = [
    { id: 'A', title: 'a', stateTag: null }, { id: 'B', title: 'b', stateTag: null },
    { id: 'C', title: 'c', stateTag: 'busy' }, { id: 'D', title: 'd', stateTag: 'idle' },
  ];
  const r = await runArchiveBatch(rows, { post, confirmOpen, reload: () => { reloads++; } });
  assert.deepEqual(calls, [['A', 'plain'], ['B', 'plain'], ['C', 'plain'], ['D', 'plain'], ['D', 'force']]);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0], [{ id: 'C', title: 'c', stateTag: 'busy' }, { id: 'D', title: 'd', stateTag: 'idle' }]);
  assert.deepEqual(r, { ok: ['A', 'D'], skipped: ['C'], failed: [{ id: 'B', error: '此 agent 不支援歸檔' }] });
  assert.equal(reloads, 1);
});

test('AC15.4 批次歸檔：沒有開著分頁時不跳確認、確認全不勾時不帶 force', async () => {
  const rows = [{ id: 'X', title: 'x' }, { id: 'Y', title: 'y' }];
  let n = 0, asked = 0, force = 0, reloads = 0;
  const reload = () => { reloads++; };
  const r1 = await runArchiveBatch(rows, { post: async (id, o) => { n++; if (o && o.force) force++; return { ok: true }; }, confirmOpen: async () => { asked++; return []; }, reload });
  assert.deepEqual(r1, { ok: ['X', 'Y'], skipped: [], failed: [] });
  assert.equal(asked, 0); assert.equal(n, 2); assert.equal(force, 0); assert.equal(reloads, 1);
  n = 0; reloads = 0;
  const r2 = await runArchiveBatch(rows, { post: async (id, o) => { n++; if (o && o.force) force++; return { ok: false, conflict: true, live: true }; }, confirmOpen: async () => { asked++; return []; }, reload });
  assert.deepEqual(r2, { ok: [], skipped: ['X', 'Y'], failed: [] });
  assert.equal(asked, 1); assert.equal(n, 2); assert.equal(force, 0); assert.equal(reloads, 1);
});

test('AC16.1 不一致修正指示文字含編號描述證據且無 emoji', () => {
  const t = fixPrompt({ issueId: 'T-12', desc: '寫未 push', evidence: 'subjects 含 [T-12 …]' });
  assert.ok(t.includes('T-12')); assert.ok(t.includes('寫未 push')); assert.ok(t.includes('subjects 含 [T-12 …]'));
  assert.ok(t.includes('ISSUES.md'));
  assert.ok(!/\p{Extended_Pictographic}/u.test(t));
});

test('AC16.3 不一致項目沒有有效編號時 fixPrompt 回 null', () => {
  assert.equal(fixPrompt({ issueId: '', desc: 'd', evidence: 'e' }), null);
  assert.equal(fixPrompt({ issueId: 'abc', desc: 'd', evidence: 'e' }), null);
  assert.equal(fixPrompt({ desc: 'd' }), null);
});

test('CC-111 歸檔成功的列從表格拿掉，其他列與勾選規則不變', () => {
  const cl = [{ id: 'a', category: '可關', reason: 'x' }, { id: 'b', category: '可關', reason: 'y' }];
  const rows = rowsOf(cl, [], new Set(['a']));
  assert.deepEqual(rows.map((r) => r.id), ['b']);
  assert.equal(rows[0].checkable, true);
  assert.deepEqual(rowsOf(cl, []).map((r) => r.id), ['a', 'b']);
});

test('CC-112 批次刪除走同一流程：開著的只對勾選帶 force，失敗訊息用刪除的字樣', async () => {
  const calls = [];
  const post = async (id, o) => { calls.push([id, o && o.force ? 'force' : 'plain']); return id === 'B' ? {} : (o && o.force) || id === 'A' ? { ok: true } : { ok: false, conflict: true, live: true }; };
  const r = await runArchiveBatch([{ id: 'A' }, { id: 'B' }, { id: 'C', stateTag: 'busy' }], { post, confirmOpen: async () => ['C'], failMsg: '刪除失敗' });
  assert.deepEqual(calls, [['A', 'plain'], ['B', 'plain'], ['C', 'plain'], ['C', 'force']]);
  assert.deepEqual(r, { ok: ['A', 'C'], skipped: [], failed: [{ id: 'B', error: '刪除失敗' }] });
});

// T-032 S1：建議順序重排與表格格子文字；驗收方案、擋住判定、交給 Claude 指示
import { orderRows, orderCells, accOf, blockOf, handPrompt } from '../web/js/triage-map.js';

test('AC3.1 orderRows 把等外部的項目排最後並標「—」', () => {
  const a = { owner: '外部：A' }, b = { owner: '我' }, c = { owner: 'Claude' };
  const r = orderRows([a, b, c]);
  assert.equal(r.length, 3);
  assert.deepEqual(r.map((x) => x.item), [b, c, a]);
  assert.ok(r[0].item === b && r[1].item === c && r[2].item === a);
  assert.deepEqual(r.map((x) => x.no), [1, 2, '—']);
  assert.deepEqual(r.map((x) => x.ownerLabel), ['〔我〕', '〔Claude〕', '〔外部〕']);
  assert.deepEqual(r.map((x) => x.ext), [false, false, true]);
});

test('AC3.2 orderRows 穩定排序、trim、半形冒號外部與對不到 owner 原樣顯示', () => {
  const e1 = { owner: ' 外部 ' }, e2 = { owner: 'ext' }, e3 = { owner: '外部:客戶' }, cc = { owner: 'Claude Code' };
  const r = orderRows([e1, cc, e2, e3]);
  assert.deepEqual(r.map((x) => x.item), [cc, e1, e2, e3]);
  assert.deepEqual(r.map((x) => x.no), [1, '—', '—', '—']);
  assert.deepEqual(r.map((x) => x.ext), [false, true, true, true]);
  assert.equal(r[0].ownerLabel, 'Claude Code');
  assert.equal(r[1].ownerLabel, '〔外部〕');
  assert.deepEqual(orderRows(undefined), []);
  assert.deepEqual(orderRows([]), []);
  assert.deepEqual(toStep({ owner: '我' }), { owner: 'me', ask: false, text: '' });
});

test('AC1.3 orderCells 缺值填「—」、空 blocks 與對不到的 owner', () => {
  const [a, b, c, d] = orderRows([
    { owner: 'Claude', state: 's', next: '', blocks: [] },
    { owner: '我', title: 'T', next: '確認' },
    { owner: 'Claude Code', next: '跑', blocks: [{ id: 'A', inferred: false }, { id: 'B', inferred: true }] },
    { owner: '外部：客戶', next: '回填' },
  ]);
  const ca = orderCells(a), cb = orderCells(b), cc = orderCells(c), cd = orderCells(d);
  assert.equal(ca.title, '—'); assert.equal(ca.next, '〔Claude〕—'); assert.equal(ca.blocks, '—'); assert.equal(ca.state, 's');
  assert.equal(cb.blocks, '—'); assert.equal(cb.next, '〔我〕確認');
  assert.equal(cc.next, 'Claude Code跑'); assert.equal(cc.blocks, '擋住 A、B（推測）');
  assert.equal(cd.no, '—'); assert.equal(cd.next, '〔外部〕回填');
  for (const x of [ca, cb, cc, cd]) for (const k of ['no', 'title', 'state', 'next', 'blocks']) assert.equal(typeof x[k], 'string');
});

// 驗收路線併進建議順序：accOf 讀驗收方案、blockOf 判擋住、handPrompt 組交給 Claude 的指示
test('accOf 舊結果沒有 acceptance 回 null、空白步驟丟掉、全空回 null', () => {
  assert.equal(accOf({}), null);
  assert.equal(accOf(null), null);
  assert.equal(accOf({ acceptance: { steps: ['  ', ''], pass: ' ' } }), null);
  assert.deepEqual(accOf({ acceptance: { steps: [' 重開 App ', ''], pass: '看到 A' } }), { steps: ['重開 App'], pass: '看到 A' });
  assert.deepEqual(accOf({ acceptance: { steps: [], pass: '觀察 3 天' } }), { steps: [], pass: '觀察 3 天' });
});

test('blockOf 等外部、waits 指向未結案待辦、其他列 blocks 指到它都算擋住；已結案的不算', () => {
  const open = [{ id: 'A-1', waits: ['A-2', 'A-9'] }, { id: 'A-2', waits: [] }, { id: 'A-3', waits: [] }, { id: 'A-4', waits: [] }];
  const order = [
    { issueIds: ['A-2'], owner: '我', blocks: [{ id: 'A-1', inferred: false }] },
    { issueIds: ['A-1'], owner: '我', blocks: [] },
    { issueIds: ['A-3'], owner: 'Claude', blocks: [] },
    { issueIds: ['A-9'], owner: '我', blocks: [{ id: 'A-3', inferred: true }] }, // A-9 已結案：擋不住 A-3
    { issueIds: ['A-4'], owner: '外部：廠商', blocks: [] },
  ];
  const rows = orderRows(order), by = (id) => rows.find((r) => r.item.issueIds[0] === id);
  assert.deepEqual(blockOf(by('A-1'), order, open), { blocked: true, by: ['A-2'], why: '被 A-2 擋住' });
  assert.deepEqual(blockOf(by('A-2'), order, open), { blocked: false, by: [], why: '' });
  assert.equal(blockOf(by('A-3'), order, open).blocked, false);
  assert.deepEqual(blockOf(by('A-4'), order, open), { blocked: true, by: [], why: '等外部' });
  assert.equal(blockOf(null, order, open).blocked, false);
});

test('handPrompt 含編號、標題、下一步、驗收步驟與通過條件；沒有有效編號回 null', () => {
  const t = handPrompt({ issueIds: ['CC-1', 'CC-2'], title: '做 A', next: '跑測試', acceptance: { steps: ['重開 App', '看到 A'], pass: '三次都看到' } });
  assert.equal(t, '處理 CC-1、CC-2：做 A\n下一步：跑測試\n驗收方案：\n1. 重開 App\n2. 看到 A\n通過條件：三次都看到');
  assert.equal(handPrompt({ issueIds: ['CC-1'], title: '舊結果' }), '處理 CC-1：舊結果');
  assert.equal(handPrompt({ issueIds: ['不是編號'] }), null);
  assert.equal(handPrompt({ issueIds: [] }), null);
  assert.doesNotMatch(t, /\p{Extended_Pictographic}/u);
});

// T-032 S7：文件同步（module.json、features.md、agents-runner.md）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { noCommit } from './history-skip.js';
const REPO7 = path.resolve(import.meta.dirname, '..', '..');
const read7 = (p) => fs.readFileSync(path.join(REPO7, p), 'utf8').replace(/\r\n/g, '\n');

test('AC9.1 module.json 說明同步、重產 features.md 與 agents-runner.md 更新', () => {
  const mod = JSON.parse(read7('v2/plugins/handoff/module.json'));
  const entry = mod.entry.map((e) => e.what || '').join('\n');
  for (const k of ['建議順序', '表格', '驗收方案']) assert.ok(entry.includes(k), 'module.json entry 缺 ' + k);
  const before = read7('docs/AI/features.md');
  execFileSync(process.execPath, [path.join(REPO7, 'tools', 'features.mjs')], { cwd: REPO7, stdio: 'pipe' });
  assert.equal(read7('docs/AI/features.md'), before, '重產後 features.md 應無差異');
  const line = read7('docs/AI/agents-runner.md').split('\n').find((l) => l.startsWith('| `triage` |'));
  assert.ok(line, '找不到 triage 說明行');
  for (const k of ['order', 'title', 'state', 'next', 'blocks', 'acceptance', '[]', 'verify', '第 5 類', '待確認題']) assert.ok(line.includes(k), 'triage 行缺 ' + k);
});

test('AC9.3 文件同步不升版號也不動 CHANGELOG', { skip: noCommit('8c332e1', 'aabbcbc') }, () => {
  // 版號讀 AC9.3 那一筆（aabbcbc）而非工作樹：之後正常升版不算違反（CC-134）
  const show = (p) => JSON.parse(execFileSync('git', ['show', 'aabbcbc:' + p], { cwd: REPO7, encoding: 'utf8' }));
  const plug = show('v2/plugins/handoff/plugin.json');
  const pkg = show('package.json');
  assert.equal(plug.version, '1.5.0');
  assert.equal(pkg.version, '0.19.0');
  // 只比到 AC9.3 那一筆文件同步（aabbcbc）：之後別的工作正常升版、寫 CHANGELOG 不算違反（CC-116）
  const d = execFileSync('git', ['diff', '8c332e1', 'aabbcbc', '--', 'v2/plugins/handoff/plugin.json', 'v2/plugins/handoff/CHANGELOG.md'], { cwd: REPO7, encoding: 'utf8' });
  assert.equal(d, '');
  // package.json 只比版號：之後新增測試要登記進 test 清單，整份 diff 會誤報（CC-117）
  const old = JSON.parse(execFileSync('git', ['show', '8c332e1:package.json'], { cwd: REPO7, encoding: 'utf8' }));
  assert.equal(pkg.version, old.version);
});

// node --test v2/test/spec-cost-map.test.js — T-039 S12：spec 成本顯示純函式（清單文字、切片成本表列、狀態文字）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costListText, costRows, costStatus, fmtLocalTime, flowCost, costSummary } from '../web/js/spec-cost-map.js';
import { mergeSummary } from '../web/js/spec-list-map.js';
import { fmtTokens, specCostText, grillCostText } from '../web/js/cost-view.js';

const pad = (n) => String(n).padStart(2, '0');
const local = (at) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

test('AC4.2 costListText 清單合計＋輸出文案', () => {
  assert.equal(costListText({ flowTotal: 1200000, flowOutput: 45700, devTotal: 3400000, devOutput: 56000 }), `token 合計 ${fmtTokens(4600000)}｜輸出 ${fmtTokens(101700)}`);
  assert.equal(costListText({ flowTotal: 1200000, flowOutput: 45700, devTotal: null, devOutput: null }), `token 合計 ${fmtTokens(1200000)}｜輸出 ${fmtTokens(45700)}（開發段未統計）`);
  assert.equal(costListText({ flowTotal: null, flowOutput: null, devTotal: 5, devOutput: 1 }), 'token —');
  assert.equal(costListText(undefined), '');
  assert.equal(costListText(null), '');
  assert.equal(costListText({ flowTotal: null, flowOutput: null, devTotal: null, devOutput: null }), '');
});

const call = (i, cw, cr, o) => ({ input: i, cacheWrite: cw, cacheRead: cr, output: o });
const dev = (extra = {}) => ({
  agent: 'claude', complete: true, rounds: 1, at: '2026-12-30T14:05:00.000Z',
  slices: [{ id: 'S3', calls: 2, input: 10, cacheWrite: 20, cacheRead: 30, output: 40, total: 100 }, { id: 'S1', calls: 1, input: 1, cacheWrite: 2, cacheRead: 3, output: 4, total: 10 }],
  main: { calls: 4, input: 100, cacheWrite: 200, cacheRead: 300, output: 400, total: 1000 },
  finish: { calls: 5, input: 1000, cacheWrite: 2000, cacheRead: 3000, output: 4000, total: 10000 },
  unassigned: { calls: 6, input: 10000, cacheWrite: 20000, cacheRead: 30000, output: 40000, total: 100000 },
  ...extra,
});
const run = (extra = {}) => ({ calls: [call(1000, 2000, 3000, 4000), call(1, 2, 3, 4)], devCost: dev(), ...extra });

test('AC4.3 costRows 切片成本表列序、開發段合計與缺值', () => {
  const rows = costRows(run());
  assert.deepEqual(rows.map((r) => r.label), ['需求流程', 'S1', 'S3', '主對話', '收尾與驗收', '未歸屬', '開發段合計']);
  for (const r of rows) assert.equal(r.cells.length, 6);
  assert.deepEqual(rows[0].cells, ['2', fmtTokens(1001), fmtTokens(2002), fmtTokens(3003), fmtTokens(4004), fmtTokens(10010)]);
  assert.deepEqual(rows[1].cells, ['1', fmtTokens(1), fmtTokens(2), fmtTokens(3), fmtTokens(4), fmtTokens(10)]);
  assert.deepEqual(rows[6].cells, ['18', fmtTokens(11111), fmtTokens(22222), fmtTokens(33333), fmtTokens(44444), fmtTokens(111110)]);

  // 沒有 devCost：5 列
  const none = costRows({ calls: run().calls });
  assert.deepEqual(none.map((r) => r.label), ['需求流程', '主對話', '收尾與驗收', '未歸屬', '開發段合計']);
  for (const r of none.slice(1)) assert.deepEqual(r.cells, Array(6).fill('—'));
  assert.equal(none[0].cells[0], '2');

  // S10 排在 S9 之後
  const s = dev({ slices: [{ id: 'S10', calls: 1, total: 1 }, { id: 'S9', calls: 1, total: 1 }] });
  assert.deepEqual(costRows(run({ devCost: s })).slice(1, 3).map((r) => r.label), ['S9', 'S10']);

  // tokensUnknown：calls 照算、其餘 —
  assert.deepEqual(costRows(run({ tokensUnknown: true }))[0].cells, ['2', '—', '—', '—', '—', '—']);

  // 非 claude：開發段合計全 —
  assert.deepEqual(costRows(run({ devCost: dev({ agent: 'codex' }) })).at(-1).cells, Array(6).fill('—'));

  // 缺值：只有 calls 的 main 顯示 —，不出現 0／undefined／NaN
  const part = costRows(run({ devCost: dev({ main: { calls: 1 }, finish: undefined }) }));
  assert.deepEqual(part[3].cells, ['1', '—', '—', '—', '—', '—']);
  assert.deepEqual(part[4].cells, Array(6).fill('—'));
  for (const r of part.slice(1)) for (const c of r.cells) assert.ok(!/undefined|NaN/.test(c) && c !== '0', `${r.label} ${c}`);
});

test('AC4.4 costStatus 狀態文字、本地統計時間與口徑註明', () => {
  const at = '2026-12-30T14:05:00.000Z';
  assert.equal(fmtLocalTime(at), local(at));
  assert.deepEqual(costStatus({ devCost: dev({ complete: false, rounds: 2, at }) }), ['不完整（部分對話缺檔）', '共 2 輪；報告用量統計只含最後一輪', `統計於 ${local(at)}`]);
  assert.deepEqual(costStatus({ devCost: dev({ at }) }), [`統計於 ${local(at)}`]);
  assert.deepEqual(costStatus({}), ['還沒有開發用量（只統計 claude 對話，收尾後才有）']);
  assert.deepEqual(costStatus({ outcome: { dev: { total: 1200000 } } }), [`舊紀錄：開發整輪合計 ${fmtTokens(1200000)}（沒有切片明細）`]);
  assert.deepEqual(costStatus({ devCost: dev({ agent: 'codex', at }) }), ['—（開發段只統計 claude）', `統計於 ${local(at)}`]);
  assert.deepEqual(costStatus({ tokensUnknown: true }), ['還沒有開發用量（只統計 claude 對話，收尾後才有）', '需求流程 token —']);
  assert.deepEqual(costStatus({ tokensUnknown: true, devCost: dev({ at }) }), [`統計於 ${local(at)}`, '需求流程 token —']);
  assert.ok(!costStatus({ devCost: dev({ rounds: 1, at }) }).some((l) => l.includes('共 ')));
});

test('AC4.4 本地時區：TZ=Asia/Taipei 顯示 22:05 不是 14:05', () => {
  const old = process.env.TZ;
  process.env.TZ = 'Asia/Taipei'; // Node 執行中改 TZ 會重設時區快取
  try { assert.equal(fmtLocalTime('2026-12-30T14:05:00.000Z'), '2026-12-30 22:05'); }
  finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
});

test('AC4.4 specCostText、grillCostText 輸出與基準相同', () => {
  assert.equal(specCostText({ tokens: { in: 1200000, out: 45700 } }), '｜token 輸入 1.2M／輸出 45.7K');
  assert.equal(specCostText({ tokensUnknown: true }), '｜token —');
  assert.equal(grillCostText({ tokens: { in: 1200000, out: 45700 } }), 'token 輸入 1.2M／輸出 45.7K');
});

test('flowCost：只有 tokens 總數的呼叫（codex）用輸入＋輸出當合計，分項未知；沒回報用量的呼叫讓合計未知', () => {
  // 全部有分項：照舊相加
  assert.deepEqual(flowCost({ calls: [call(1, 2, 3, 4)] }), { calls: 1, input: 1, cacheWrite: 2, cacheRead: 3, output: 4, total: 10 });
  // codex：只有 tokensIn／output → 合計 1100，分項 null
  const codex = { input: null, cacheWrite: null, cacheRead: null, output: 100, tokensIn: 1000 };
  assert.deepEqual(flowCost({ calls: [codex] }), { calls: 1, input: null, cacheWrite: null, cacheRead: null, output: 100, total: 1100 });
  // 混合：分項有一筆未知就是 null，合計仍可加
  assert.deepEqual(flowCost({ calls: [call(1, 2, 3, 4), codex] }), { calls: 2, input: null, cacheWrite: null, cacheRead: null, output: 104, total: 1110 });
  // 完全沒用量的失敗呼叫：合計與輸出未知，不當 0
  const failed = { input: null, cacheWrite: null, cacheRead: null, output: null };
  assert.deepEqual(flowCost({ calls: [call(1, 2, 3, 4), failed] }), { calls: 2, input: null, cacheWrite: null, cacheRead: null, output: null, total: null });
  // 只有輸出、沒有輸入總數的舊紀錄：合計未知
  assert.equal(flowCost({ calls: [{ output: 100 }] }).total, null);
  // tokensUnknown／沒有 calls
  assert.deepEqual(flowCost({ calls: [call(1, 2, 3, 4)], tokensUnknown: true }), { calls: 1, input: null, cacheWrite: null, cacheRead: null, output: null, total: null });
  assert.equal(flowCost({}), null);
  // 詳情表：未知分項顯示 —，已知合計照顯示
  assert.deepEqual(costRows({ calls: [call(1, 2, 3, 4), codex] })[0].cells, ['2', '—', '—', '—', fmtTokens(104), fmtTokens(1110)]);
  assert.deepEqual(costRows({ calls: [failed] })[0].cells, ['1', '—', '—', '—', '—', '—']);
});

test('costSummary：清單成本摘要由 run 算出（伺服器 GET 與 ws 事件共用），新 run 的 calls 變多合計跟著變', () => {
  const old = costSummary({ calls: [call(1, 2, 3, 4)] });
  assert.deepEqual(old, { flowTotal: 10, flowOutput: 4, devTotal: null, devOutput: null, rounds: null, at: null });
  const now = costSummary({ calls: [call(1, 2, 3, 4), call(10, 20, 30, 40)], devCost: dev() });
  assert.equal(now.flowTotal, 110);
  assert.equal(now.devTotal, 111110);
  assert.equal(now.rounds, 1);
  assert.equal(costSummary({ calls: [call(1, 2, 3, 4)], devCost: dev({ agent: 'codex' }) }).devTotal, null);
  // ws 合併：新摘要帶 cost 就用新的
  assert.equal(mergeSummary({ id: 'a', cost: old }, { id: 'a', cost: now }).cost.flowTotal, 110);
});

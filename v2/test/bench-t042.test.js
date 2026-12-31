// node --test v2/test/bench-t042.test.js — T-042 S10：收尾量測 bench-t042 與九期基準總表（AC11.1、AC11.2）。
// 量測檔與回顧都被 .gitignore，缺檔的環境（CI）整支略過、不紅；判定邏輯用假資料另測、永遠會跑。
// bench-t041、bench-t040 的 FIXED 數字不動；本檔只讀不寫。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO } from '../../tools/test.mjs';

const EVID = path.join(REPO, 'docs', 'specs', 'T-042_evidence');
const BENCH = path.join(EVID, 'bench.json');
const REVIEW = path.join(REPO, 'docs', 'specs', 'T-042_回顧.md');

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const isoOk = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s) && !Number.isNaN(Date.parse(s));

/** 五個量測欄位：[路徑說明, 取值函式] */
const FIELDS = [
  ['boot.whenReadyMs', (j) => j.boot && j.boot.whenReadyMs],
  ['memory.stableMB', (j) => j.memory && j.memory.stableMB],
  ['memory.peakMB', (j) => j.memory && j.memory.peakMB],
  ['test.wallMs', (j) => j.test && j.test.wallMs],
  ['test.peakMB', (j) => j.test && j.test.peakMB],
];

/** 量測檔問題清單（AC11.1）：欄位名、machineLoad、valid／knownFailures／reason 的規則 */
export function benchProblems(j) {
  const p = [];
  if (!j || typeof j !== 'object') return ['bench.json 讀不到內容'];
  if (typeof j.valid !== 'boolean') p.push('valid 不是布林');
  for (const [name, get] of FIELDS) {
    const v = get(j);
    if (v === undefined) p.push(`缺 ${name}`);
    else if (v !== null && !num(v)) p.push(`${name} 不是數字也不是 null`);
    else if (v === null && j.valid === true) p.push(`valid=true 但 ${name} 是 null`);
  }
  const ml = j.machineLoad;
  if (!ml || typeof ml !== 'object') p.push('缺 machineLoad');
  else {
    for (const k of ['before', 'after']) {
      const s = ml[k];
      if (!s || typeof s !== 'object') p.push(`缺 machineLoad.${k}`);
      else {
        if (!num(s.cpuPct)) p.push(`machineLoad.${k}.cpuPct 不是有限數字`);
        if (!num(s.freeMemMB)) p.push(`machineLoad.${k}.freeMemMB 不是有限數字`);
        if (!isoOk(s.at)) p.push(`machineLoad.${k}.at 不是 ISO 8601 字串`);
      }
    }
  }
  if (j.valid === false) {
    if (!Array.isArray(j.knownFailures) || j.knownFailures.some((s) => typeof s !== 'string')) p.push('valid=false 但 knownFailures 不是字串陣列');
    if (typeof j.reason !== 'string' || !j.reason.trim()) p.push('valid=false 但 reason 空白');
  }
  return p;
}

const NODATA = '無資料';
const PERIODS = ['T-034', 'T-035', 'T-036', 'T-037', 'T-038', 'T-039', 'T-040', 'T-041', 'T-042'];
/** bench-t041 的 FIXED：第 0 期（補量）與 T-040 */
const FIX = {
  'T-034': [579, 455.9, 666.7, 450512, 2484.4],
  'T-040': [634, 455, 607.5, 565928, 1211.3],
};

/** 解析總表：回傳 [{period, cells:[5 格字串], note}]，只取期別欄是 T-0xx 開頭的資料列 */
export function parseTable(review) {
  const rows = [];
  for (const line of String(review).split(/\r?\n/)) {
    if (!/^\s*\|/.test(line)) continue;
    const c = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((s) => s.trim());
    if (c.length < 7 || !/^T-0\d\d/.test(c[0])) continue;
    rows.push({ period: c[0], cells: c.slice(1, 6), note: c.slice(6).join('|').trim() });
  }
  return rows;
}

const isNumCell = (s) => /^-?\d+(\.\d+)?$/.test(s);

/** 回顧總表問題清單（AC11.2）；bench 給了就比對 T-042 列 */
export function reviewProblems({ bench, review }) {
  const p = [];
  const rows = parseTable(review);
  if (rows.length !== 9) p.push(`總表要有九列，實際 ${rows.length}`);
  PERIODS.forEach((id, i) => { if (!rows[i] || !rows[i].period.startsWith(id)) p.push(`第 ${i + 1} 列期別應是 ${id}`); });
  const by = (id) => rows.find((r) => r.period.startsWith(id));
  for (const r of rows) {
    const id = r.period.slice(0, 5);
    const nums = r.cells.filter(isNumCell).length;
    const nod = r.cells.filter((s) => s === NODATA).length;
    if (nums + nod !== 5) p.push(`${id} 有格子不是數字也不是「${NODATA}」`);
    if (nums > 0 && !/docs\/specs\//.test(r.note)) p.push(`${id} 有數字但註記沒有來源檔路徑（docs/specs/）`);
    if (nod > 0 && !r.note) p.push(`${id} 有「${NODATA}」格但註記空白`);
    if (!r.note) p.push(`${id} 註記空白`);
  }
  const t34 = by('T-034');
  if (t34) {
    if (!t34.period.includes('第 0 期')) p.push('T-034 列要標「第 0 期」');
    if (!t34.note.includes('原始 724 ms')) p.push('T-034 註記缺「原始 724 ms」');
    if (!t34.note.includes('docs/specs/T-039_evidence/bench-base-7855689.json')) p.push('T-034 註記缺來源路徑 docs/specs/T-039_evidence/bench-base-7855689.json');
  }
  for (const id of Object.keys(FIX)) {
    const r = by(id);
    if (r && r.cells.map(Number).join() !== FIX[id].join()) p.push(`${id} 數字和 bench-t041 的 FIXED 不同`);
  }
  const t35 = by('T-035');
  if (t35 && !t35.note.includes('totalStableMB')) p.push('T-035 註記缺 totalStableMB');
  const t37 = by('T-037');
  if (t37 && t37.cells.some((s) => s !== NODATA)) p.push('T-037 沒有數字表，五格都要是「無資料」');
  const t42 = by('T-042');
  if (t42 && bench) {
    const want = FIELDS.map(([, get]) => get(bench));
    want.forEach((v, i) => {
      const got = t42.cells[i];
      if (v === null || v === undefined) { if (got !== NODATA) p.push(`T-042 第 ${i + 1} 格 bench.json 是 null，應寫「${NODATA}」`); }
      else if (got !== String(v)) p.push(`T-042 第 ${i + 1} 格 ${got} 和 bench.json 的 ${v} 不同`);
    });
  }
  return p;
}

const mload = (cpu = 12.5) => ({ cpuPct: cpu, freeMemMB: 9000, at: '2026-12-31T10:00:00.000Z' });
const good = () => ({
  valid: true,
  boot: { whenReadyMs: 700 }, memory: { stableMB: 400, peakMB: 600 }, test: { wallMs: 1000, peakMB: 1200 },
  machineLoad: { before: mload(), after: mload(30) },
});
const bad = () => ({ ...good(), valid: false, knownFailures: ['t038-docs-sync AC15.1'], reason: '既有失敗' });

test('AC11.1 判定邏輯：欄位齊全、valid／knownFailures／reason 規則、machineLoad（斷言不放寬）', () => {
  assert.deepEqual(benchProblems(good()), []);
  // 邊界：Electron 無法啟動，啟動欄位 null、valid=false、reason 非空 → 綠
  const noBoot = bad(); noBoot.boot.whenReadyMs = null; noBoot.knownFailures = ['Electron 無法啟動'];
  assert.deepEqual(benchProblems(noBoot), []);
  // 失敗：缺 machineLoad.before／after／整個
  const nb = good(); delete nb.machineLoad.before;
  assert.match(benchProblems(nb).join('\n'), /machineLoad\.before/);
  const na = good(); delete na.machineLoad.after;
  assert.match(benchProblems(na).join('\n'), /machineLoad\.after/);
  const nm = good(); delete nm.machineLoad;
  assert.match(benchProblems(nm).join('\n'), /缺 machineLoad/);
  const badAt = good(); badAt.machineLoad.before.at = 'yesterday';
  assert.match(benchProblems(badAt).join('\n'), /ISO 8601/);
  // 失敗：valid=true 但有欄位 null
  const vn = good(); vn.memory.peakMB = null;
  assert.match(benchProblems(vn).join('\n'), /valid=true 但 memory\.peakMB 是 null/);
  // 失敗：缺任一量測欄位
  const miss = good(); delete miss.test.wallMs;
  assert.match(benchProblems(miss).join('\n'), /缺 test\.wallMs/);
  // 失敗：非有限數字
  const inf = good(); inf.boot.whenReadyMs = Infinity;
  assert.match(benchProblems(inf).join('\n'), /不是數字也不是 null/);
  // 失敗：valid=false 沒有 knownFailures／reason
  const nk = bad(); delete nk.knownFailures;
  assert.match(benchProblems(nk).join('\n'), /knownFailures/);
  const nr = bad(); nr.reason = '  ';
  assert.match(benchProblems(nr).join('\n'), /reason/);
  assert.equal(benchProblems(null).length, 1);
});

const goodReview = (t42 = ['700', '400', '600', '1000', '1200']) => [
  '| 期別 | 啟動 ms | 穩態 MB | 尖峰 MB | npm test ms | npm test MB | 註記 |',
  '|---|---|---|---|---|---|---|',
  '| T-034（第 0 期） | 579 | 455.9 | 666.7 | 450512 | 2484.4 | 來源 docs/specs/T-039_evidence/bench-base-7855689.json；原始 724 ms |',
  '| T-035 | 569 | 708.4 | 633.4 | 280915 | 1221 | totalStableMB；docs/specs/T-035_evidence/bench.json |',
  '| T-036 | 731 | 450.4 | 549 | 352234 | 1856.4 | docs/specs/T-036_evidence/bench.json |',
  '| T-037 | 無資料 | 無資料 | 無資料 | 無資料 | 無資料 | 回顧沒有數字表 |',
  '| T-038 | 687 | 469.2 | 654.2 | 542515 | 1369.1 | docs/specs/T-038_evidence/bench-retro-table.md |',
  '| T-039 | 915 | 452 | 471.6 | 504657 | 1196.4 | docs/specs/T-039_evidence/bench.json |',
  '| T-040 | 634 | 455 | 607.5 | 565928 | 1211.3 | docs/specs/T-040_evidence/bench.json |',
  '| T-041 | 658 | 475.8 | 730.6 | 597597 | 7027.6 | docs/specs/T-041_evidence/bench.json |',
  `| T-042 | ${t42.join(' | ')} | docs/specs/T-042_evidence/bench.json |`,
].join('\n');

test('AC11.2 判定邏輯：九列、第 0 期註記、無資料格、來源路徑、T-042 對 bench.json', () => {
  assert.deepEqual(reviewProblems({ bench: null, review: goodReview() }), []);
  assert.deepEqual(reviewProblems({ bench: good(), review: goodReview() }), []);
  // 總表不足九列
  assert.match(reviewProblems({ review: goodReview().split('\n').slice(0, -1).join('\n') }).join('\n'), /九列/);
  // T-034 註記缺原始 724 ms／來源路徑
  assert.match(reviewProblems({ review: goodReview().replace('原始 724 ms', '') }).join('\n'), /724 ms/);
  assert.match(reviewProblems({ review: goodReview().replace('docs/specs/T-039_evidence/bench-base-7855689.json', 'x') }).join('\n'), /T-034 註記缺來源路徑/);
  // T-040 數字和 FIXED 不同
  assert.match(reviewProblems({ review: goodReview().replace('| 634 |', '| 635 |') }).join('\n'), /T-040 數字/);
  // 失敗：填了數字、註記沒來源路徑（估算或補值）
  assert.match(reviewProblems({ review: goodReview().replace('docs/specs/T-036_evidence/bench.json', '估算') }).join('\n'), /T-036 有數字但註記沒有來源檔路徑/);
  // 失敗：T-037 有格子填了數字
  assert.match(reviewProblems({ review: goodReview().replace('| T-037 | 無資料 |', '| T-037 | 500 |') }).join('\n'), /T-037/);
  // 邊界：缺值格只檢查「無資料」與註記非空
  assert.match(reviewProblems({ review: goodReview().replace('回顧沒有數字表', '') }).join('\n'), /T-037 有「無資料」格但註記空白/);
  // T-035 註記缺 totalStableMB
  assert.match(reviewProblems({ review: goodReview().replace('totalStableMB；', '') }).join('\n'), /totalStableMB/);
  // T-042 列和 bench.json 不同、null 要寫無資料
  assert.match(reviewProblems({ bench: good(), review: goodReview(['701', '400', '600', '1000', '1200']) }).join('\n'), /701/);
  const nul = bad(); nul.boot.whenReadyMs = null;
  assert.match(reviewProblems({ bench: nul, review: goodReview() }).join('\n'), /null，應寫「無資料」/);
  assert.deepEqual(reviewProblems({ bench: nul, review: goodReview(['無資料', '400', '600', '1000', '1200']) }), []);
  // 期別順序錯
  const swapped = goodReview().replace('| T-035 |', '| T-099 |');
  assert.match(reviewProblems({ review: swapped }).join('\n'), /T-035/);
});

test('AC11.1 量測檔與回顧只留本機：bench.json 與回顧都不被 git 追蹤', () => {
  const r = spawnSync('git', ['ls-files', 'docs/specs/T-042_evidence/bench.json', 'docs/specs/T-042_回顧.md'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '', '量測檔與回顧不進 commit');
});

const skipBench = !fs.existsSync(BENCH) ? '這份工作樹沒有 docs/specs/T-042_evidence/bench.json（未量測或 CI），整支略過' : false;

test('AC11.1 T-042 收尾量測欄位齊全、量不到時 valid=false 附原因、記錄機器負載', { skip: skipBench }, () => {
  const bench = JSON.parse(fs.readFileSync(BENCH, 'utf8'));
  assert.deepEqual(benchProblems(bench), []);
});

test('AC11.2 回顧九期基準對照總表、來源路徑與無資料註記', { skip: skipBench }, () => {
  const bench = JSON.parse(fs.readFileSync(BENCH, 'utf8'));
  assert.ok(fs.existsSync(REVIEW), '量測成功要寫 docs/specs/T-042_回顧.md');
  assert.deepEqual(reviewProblems({ bench, review: fs.readFileSync(REVIEW, 'utf8') }), []);
});

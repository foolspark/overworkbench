// node --test v2/test/bench-t041.test.js — T-041 S11：收尾量測 bench-t041 與三期並列回顧（AC11.1）。
// 量測檔與回顧都被 .gitignore，缺檔的環境（CI）整支略過、不紅；判定邏輯用假資料另測、永遠會跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO } from '../../tools/test.mjs';

const EVID = path.join(REPO, 'docs', 'specs', 'T-041_evidence');
const BENCH = path.join(EVID, 'bench.json');
const REVIEW = path.join(REPO, 'docs', 'specs', 'T-041_回顧.md');

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** 量測檔欄位問題清單：啟動、穩態與尖峰記憶體、npm test 時間與記憶體都要是數字，valid 要是布林 */
export function fieldProblems(j) {
  const p = [];
  if (!j || typeof j !== 'object') return ['bench.json 讀不到內容'];
  if (!j.boot || !num(j.boot.whenReadyMs)) p.push('缺 boot.whenReadyMs');
  if (!j.memory || !num(j.memory.stableMB)) p.push('缺 memory.stableMB');
  if (!j.memory || !num(j.memory.peakMB)) p.push('缺 memory.peakMB');
  if (!j.test || !num(j.test.wallMs)) p.push('缺 test.wallMs');
  if (!j.test || !num(j.test.peakMB)) p.push('缺 test.peakMB');
  if (!j.test || typeof j.test.valid !== 'boolean') p.push('test.valid 不是布林');
  return p;
}

/** 第 0 期（7855689）與 T-040 的固定數字，回顧三欄對照必須逐字寫出 */
const FIXED = ['579 ms', '455.9 MB', '666.7 MB', '450512 ms', '2484.4 MB', '634 ms', '455 MB', '607.5 MB', '565928 ms', '1211.3 MB'];

/** 回顧的問題清單：三欄並列、T-041 的數字與 bench.json 相同、valid 一致；valid=false 要寫既有 5 筆失敗 */
export function reviewProblems({ bench, review }) {
  const p = [];
  if (!/\|[^\n]*第 0 期[^\n]*\|[^\n]*T-040[^\n]*\|[^\n]*T-041[^\n]*\|/.test(review)) p.push('回顧缺第 0 期、T-040、T-041 三欄並列表');
  for (const s of FIXED) if (!review.includes(s)) p.push(`回顧缺固定數字 ${s}`);
  if (bench && bench.test && bench.boot && bench.memory) {
    const want = [`${bench.boot.whenReadyMs} ms`, `${bench.memory.stableMB} MB`, `${bench.memory.peakMB} MB`, `${bench.test.wallMs} ms`, `${bench.test.peakMB} MB`];
    for (const s of want) if (!review.includes(s)) p.push(`回顧缺 T-041 量測值 ${s}`);
    const m = review.match(/test\.valid[^\n]*?\b(true|false)\b[^\n]*?\b(true|false)\b[^\n]*?\b(true|false)\b/);
    const claimed = m ? m[3] : (review.match(/valid=(true|false)/) || [])[1];
    if (claimed !== String(bench.test.valid)) p.push(`回顧的 valid（${claimed}）和 bench.json（${bench.test.valid}）不一致`);
    if (bench.test.valid === false) {
      if (!review.includes('valid=false')) p.push('回顧缺「valid=false」');
      if (!/原因/.test(review)) p.push('回顧缺原因段落');
      for (const s of ['t038', 'features-map', 'issue-line', 'bench-t039']) if (!review.includes(s)) p.push(`回顧缺既有失敗 ${s}`);
    }
  }
  return p;
}

const good = () => ({ boot: { whenReadyMs: 700 }, memory: { stableMB: 400, peakMB: 600 }, test: { wallMs: 1000, peakMB: 1200, valid: true } });
const goodReview = (valid) => [
  '| 指標 | 第 0 期（7855689） | T-040 | T-041 |',
  '|---|---|---|---|',
  `| 啟動 | 579 ms | 634 ms | 700 ms |`,
  `| 穩態 | 455.9 MB | 455 MB | 400 MB |`,
  `| 尖峰 | 666.7 MB | 607.5 MB | 600 MB |`,
  `| npm test 時間 | 450512 ms | 565928 ms | 1000 ms |`,
  `| npm test 記憶體 | 2484.4 MB | 1211.3 MB | 1200 MB |`,
  `| test.valid | true | false | ${valid} |`,
  valid ? '' : 'valid=false 原因：既有 5 筆失敗 t038 features-map issue-line bench-t039',
].join('\n');

test('AC11.1 判定邏輯：欄位齊備、三欄並列、valid 一致（斷言不放寬）', () => {
  assert.deepEqual(fieldProblems(good()), []);
  const miss = good(); delete miss.memory;
  assert.match(fieldProblems(miss).join('\n'), /memory\.stableMB/);
  const nb = good(); nb.test.valid = 'yes';
  assert.match(fieldProblems(nb).join('\n'), /test\.valid/);
  // 失敗檢查點：量測中途被中斷、缺欄位
  const cut = good(); delete cut.test.peakMB; delete cut.memory.peakMB;
  assert.equal(fieldProblems(cut).length, 2);
  assert.equal(fieldProblems(null).length, 1);
  assert.deepEqual(reviewProblems({ bench: good(), review: goodReview(true) }), []);
  // 失敗檢查點：回顧寫 valid=true，但 bench.json 是 false
  const bad = good(); bad.test.valid = false;
  assert.match(reviewProblems({ bench: bad, review: goodReview(true) }).join('\n'), /不一致/);
  assert.deepEqual(reviewProblems({ bench: bad, review: goodReview(false) }), []);
  // valid=false 沒寫既有失敗與原因
  assert.ok(reviewProblems({ bench: bad, review: goodReview(false).replace('原因', '').replace('t038', '') }).length >= 2);
  // 數字和 bench.json 不同、缺三欄
  const other = good(); other.boot.whenReadyMs = 701;
  assert.match(reviewProblems({ bench: other, review: goodReview(true) }).join('\n'), /701 ms/);
  assert.match(reviewProblems({ bench: good(), review: '' }).join('\n'), /三欄並列表/);
});

test('AC11.1 量測檔與回顧只留本機：bench.json 與回顧都不被 git 追蹤', () => {
  const r = spawnSync('git', ['ls-files', 'docs/specs/T-041_evidence/bench.json', 'docs/specs/T-041_回顧.md'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '', '量測檔與回顧不進 commit');
});

const skipBench =!fs.existsSync(BENCH) ? '這份工作樹沒有 docs/specs/T-041_evidence/bench.json（未量測或 CI），整支略過' : false;

test('AC11.1 T-041 收尾量測與第 0 期、T-040 三欄並列', { skip: skipBench }, () => {
  const bench = JSON.parse(fs.readFileSync(BENCH, 'utf8'));
  assert.deepEqual(fieldProblems(bench), []);
  assert.ok(fs.existsSync(REVIEW), '量測成功要寫 docs/specs/T-041_回顧.md');
  assert.deepEqual(reviewProblems({ bench, review: fs.readFileSync(REVIEW, 'utf8') }), []);
});

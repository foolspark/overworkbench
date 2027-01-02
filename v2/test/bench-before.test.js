// T-037 S1：開工前在 533c7cb 量的「本期前」npm test 基準（.git/T-037-bench-before.json，只存本機）。
// 檔案只在量過的那份工作樹才有，別的 clone 沒有就略過；T037_REQUIRE_BASELINE=1 時缺檔算失敗（自驗用）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from '../../tools/test.mjs';

const FILE = process.env.T037_BENCH_BEFORE || path.join(REPO, '.git', 'T-037-bench-before.json');
const have = fs.existsSync(FILE);
const skip = !have && process.env.T037_REQUIRE_BASELINE !== '1' ? '這份工作樹沒有本期前基準檔（.git/T-037-bench-before.json）' : false;

test('AC15.2 開工前在 533c7cb 量有效的本期前基準', { skip }, () => {
  assert.ok(have, `基準檔存在：${FILE}`);
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  assert.equal(j.schema, 'bench/1');
  assert.ok(j.test, '有 npm test 欄位');
  assert.equal(j.test.valid, true, 'npm test valid=true');
  assert.equal(j.runs.requested, 3, 'runs=3');
  assert.equal(j.runs.failed, 0);
  assert.equal(j.test.concurrency, 4, '--concurrency=4（B15 跨期可比）');
  assert.ok(Number.isFinite(j.test.wallMs) && j.test.wallMs > 0 && Number.isFinite(j.test.peakMB));
});

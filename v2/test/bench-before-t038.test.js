// T-038 S1：開工前在 7855689 量的「本期前」基準（.git/T-038-bench-before.json，只存本機）。
// 檔案只在量過的那份工作樹才有，別的 clone 沒有就略過；T038_REQUIRE_BASELINE=1 時缺檔算失敗（自驗用）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from '../../tools/test.mjs';

const FILE = process.env.T038_BENCH_BEFORE || path.join(REPO, '.git', 'T-038-bench-before.json');
const have = fs.existsSync(FILE);
const skip = !have && process.env.T038_REQUIRE_BASELINE !== '1' ? '這份工作樹沒有本期前基準檔（.git/T-038-bench-before.json）' : false;

test('AC14.1 本期前基準量測已存檔', { skip }, () => {
  assert.ok(have, `基準檔存在：${FILE}`);
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  assert.equal(j.schema, 'bench/1');
  assert.ok(j.boot && Number.isFinite(j.boot.whenReadyMs), 'boot.whenReadyMs');
  assert.ok(j.memory && Number.isFinite(j.memory.stableMB), 'memory.stableMB');
  assert.ok(j.test && Number.isFinite(j.test.wallMs) && j.test.wallMs > 0, 'test.wallMs');
  assert.ok(j.test.phaseMs && typeof j.test.phaseMs === 'object', 'test.phaseMs');
  assert.equal(j.runs.requested, 3, 'runs=3');
  assert.equal(j.test.concurrency, 4, '--concurrency=4');
});

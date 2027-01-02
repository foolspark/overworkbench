// T-039 S19：收尾量測檔與有效基準齊備。量測檔（docs/specs 底下，被 .gitignore）只在量過的那份工作樹才有，
// 別的 clone 沒有就整支略過。.git 位置一律用 git rev-parse 取（worktree 裡 .git 是檔案）。
// 斷言不放寬：任一份 test.valid 不是 true 就紅，無效原因與原始數字寫在回顧與 ISSUES.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO } from '../../tools/test.mjs';

const EVID = path.join(REPO, 'docs', 'specs', 'T-039_evidence');
const BENCH = path.join(EVID, 'bench.json');
const BASE_FIXED = path.join(EVID, 'bench-base-7855689.json');

const git = (args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });

/** 第 0 期原基準：git common dir（主 repo 的 .git）底下的 T-034-bench-baseline.json；取不到回 null */
export function phase0Path() {
  const r = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (r.status !== 0) return null;
  return path.join(r.stdout.trim(), 'T-034-bench-baseline.json');
}

/** 有效基準：優先補量檔，沒有才用原基準；回 { file, exists } */
export function pickBase({ fixed = BASE_FIXED, phase0 = phase0Path() } = {}) {
  if (fs.existsSync(fixed)) return { file: fixed, exists: true };
  return { file: phase0, exists: !!phase0 && fs.existsSync(phase0) };
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
/** 回問題清單：test.valid 要是 true，且四項欄位（啟動時間、記憶體、npm test 時間、npm test 記憶體）齊備 */
export function benchProblems(j, label) {
  const p = [];
  if (!j || typeof j !== 'object') return [`${label} 讀不到內容`];
  if (!j.test || j.test.valid !== true) p.push(`${label} test.valid 不是 true（exitCode=${j.test && j.test.exitCode}、wallMs=${j.test && j.test.wallMs}）`);
  if (!j.boot || !num(j.boot.whenReadyMs)) p.push(`${label} 缺啟動時間 boot.whenReadyMs`);
  if (!j.memory || !num(j.memory.stableMB)) p.push(`${label} 缺記憶體 memory.stableMB`);
  if (!j.test || !num(j.test.wallMs)) p.push(`${label} 缺 npm test 時間 test.wallMs`);
  if (!j.test || !num(j.test.peakMB)) p.push(`${label} 缺 npm test 記憶體 test.peakMB`);
  return p;
}

const good = () => ({ boot: { whenReadyMs: 700 }, memory: { stableMB: 400 }, test: { wallMs: 1000, peakMB: 1200, valid: true, exitCode: 0 } });

test('AC9.1 判定邏輯：基準 test.valid 是 false 又沒有補量檔 → 有問題；T-039 無效 → 有問題', () => {
  assert.deepEqual(benchProblems(good(), 'x'), []);
  const bad = good(); bad.test.valid = false; bad.test.exitCode = 1;
  assert.equal(benchProblems(bad, '基準').length, 1, '原基準無效要被抓到');
  const t = good(); t.test.valid = false;
  assert.equal(benchProblems(t, 'T-039').length, 1, 'T-039 無效要被抓到');
  const miss = good(); delete miss.memory;
  assert.match(benchProblems(miss, 'x').join('\n'), /memory\.stableMB/);
  assert.equal(benchProblems(null, 'x').length, 1);
  // 補量檔存在就優先；不存在時退回原基準
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench39-'));
  try {
    const fixed = path.join(tmp, 'fixed.json'); const p0 = path.join(tmp, 'p0.json');
    fs.writeFileSync(p0, '{}');
    assert.deepEqual(pickBase({ fixed, phase0: p0 }), { file: p0, exists: true });
    fs.writeFileSync(fixed, '{}');
    assert.deepEqual(pickBase({ fixed, phase0: p0 }), { file: fixed, exists: true });
    assert.equal(pickBase({ fixed: path.join(tmp, 'no'), phase0: path.join(tmp, 'no2') }).exists, false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('AC9.1 worktree 裡（.git 是檔案）用 rev-parse 仍取得路徑', { skip: git(['rev-parse', '--git-dir']).status !== 0 ? '不是 git 工作樹' : false }, () => {
  const p = phase0Path();
  assert.ok(p && path.isAbsolute(p) && p.endsWith('T-034-bench-baseline.json'));
  assert.ok(fs.existsSync(path.dirname(p)), 'common dir 存在');
});

const skip = !fs.existsSync(BENCH) ? '這份工作樹沒有 docs/specs/T-039_evidence/bench.json' : false;

test('AC9.1 bench-t039 量測檔與有效基準齊備', { skip }, () => {
  assert.ok(fs.existsSync(BENCH));
  const base = pickBase();
  assert.ok(base.exists, `有效基準不存在：要有 ${path.relative(REPO, BASE_FIXED)} 或第 0 期 bench.json`);
  const problems = [
    ...benchProblems(JSON.parse(fs.readFileSync(base.file, 'utf8')), `基準（${path.basename(base.file)}）`),
    ...benchProblems(JSON.parse(fs.readFileSync(BENCH, 'utf8')), 'T-039 bench.json'),
  ];
  assert.deepEqual(problems, []);
});

test('AC9.2 回顧含第 0 期基準對照', { skip: !fs.existsSync(path.join(REPO, 'docs', 'specs', 'T-039_回顧.md')) ? '這份工作樹沒有 T-039_回顧.md' : false }, () => {
  const t = fs.readFileSync(path.join(REPO, 'docs', 'specs', 'T-039_回顧.md'), 'utf8');
  assert.match(t, /第 0 期/);
  for (const k of ['啟動時間', '記憶體', 'npm test']) assert.ok(t.includes(k), `回顧缺 ${k} 對照`);
  assert.match(t, /補量/, '註明基準是不是補量的');
  assert.match(t, /\|[^\n]*第 0 期[^\n]*\|[^\n]*T-039[^\n]*\|/, '有第 0 期與 T-039 並列的表頭');
});

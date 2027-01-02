// T-037 S16：收尾基準量測對本期前判定、並排第 0 期；新追蹤檔不被排除、證據檔被排除。
// 量測檔（docs/specs 底下、.git 內）只在量過的那份工作樹才有，別的 clone 沒有就略過。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO } from '../../tools/test.mjs';
import { judgeAgainstBefore } from '../../tools/bench-lib.mjs';

const BENCH = path.join(REPO, 'docs', 'specs', 'T-037_evidence', 'bench.json');
const BEFORE = path.join(REPO, '.git', 'T-037-bench-before.json');
const PHASE0 = path.join(REPO, '.git', 'T-034-bench-baseline.json');
const haveBench = fs.existsSync(BENCH) && fs.existsSync(BEFORE) && fs.existsSync(PHASE0);
const skipBench = !haveBench ? '這份工作樹沒有收尾量測檔（docs/specs/T-037_evidence/bench.json 等）' : false;

test('AC15.3 收尾量測對本期前判定並並排第 0 期', { skip: skipBench }, () => {
  const j = JSON.parse(fs.readFileSync(BENCH, 'utf8'));
  assert.equal(j.runs.requested, 3, '--runs=3');
  assert.equal(j.test.concurrency, 4, '--concurrency=4（跨期可比）');
  assert.ok(j.test.phaseMs && ['unit', 'main', 'loadSensitive'].every((k) => Number.isFinite(j.test.phaseMs[k])), 'phaseMs 三欄');
  const before = JSON.parse(fs.readFileSync(BEFORE, 'utf8'));
  const verdict = judgeAgainstBefore(before, j);
  const r = spawnSync(process.execPath, [path.join(REPO, 'tools', 'bench-retro.mjs'), BENCH, `--before=${BEFORE}`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout;
  assert.ok(out.includes('本期前達標判定'), '有達標判定段');
  assert.ok(out.includes(verdict.text), `判定文字照判定函式：${verdict.text}`);
  assert.ok(/達標|未達標|invalid/.test(verdict.text));
  assert.ok(out.includes('boot.whenReadyMs: base=') && out.includes('memory.stableMB: base=') && out.includes('test.wallMs: base='), '並排第 0 期啟動時間、記憶體、npm test');
  assert.ok(/phaseMs（期末）：unit=\d+ main=\d+ loadSensitive=\d+/.test(out), 'phaseMs 三欄');
});

const git = (args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });
const inGit = git(['rev-parse', '--git-dir']).status === 0;

test('AC17.2 新追蹤檔不被排除、證據檔被排除且閘門 0 筆', { skip: inGit ? false : '不是 git 工作樹' }, () => {
  const tracked = [
    'v2/web/js/issue-line.js', 'tools/gen-hook-parser.mjs', 'tools/test-layers.mjs',
    'v2/test/issue-line-single-source.test.js', 'v2/test/issue-line-cases.js',
  ];
  const fixtures = git(['ls-files', 'v2/test/fixtures/t037']).stdout.split(/\r?\n/).filter(Boolean);
  assert.ok(fixtures.length > 0, 'fixtures/t037 底下有追蹤檔');
  for (const f of [...tracked, ...fixtures]) {
    assert.equal(git(['check-ignore', '--no-index', '-q', f]).status, 1, `${f} 不該被排除（1＝未忽略；128＝git 執行失敗）`);
    assert.ok(git(['ls-files', f]).stdout.trim() === f, `${f} 要列得到`);
  }
  for (const f of ['docs/specs/T-037_evidence/slow-files.txt', 'docs/specs/T-037_evidence/bench.json']) {
    assert.equal(git(['check-ignore', '-q', f]).status, 0, `${f} 要被排除`);
    assert.equal(git(['ls-files', f]).stdout.trim(), '', `${f} 不該被追蹤`);
  }
});

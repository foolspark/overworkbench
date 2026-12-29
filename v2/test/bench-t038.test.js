// T-038 S17：收尾量測與完整 npm test 比對。量測檔（docs/specs 底下、.git 內）只在量過的那份工作樹才有，
// 別的 clone 沒有就略過；bench-final.test.js（T-037 專用）不改。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO, allTests } from '../../tools/test.mjs';
import { LAYERS, checkLayers } from '../../tools/test-layers.mjs';

const BENCH = path.join(REPO, 'docs', 'specs', 'T-038_evidence', 'bench.json');
const BEFORE = path.join(REPO, '.git', 'T-038-bench-before.json');
const PHASE0 = path.join(REPO, '.git', 'T-034-bench-baseline.json');
const COMPARE = path.join(REPO, 'docs', 'specs', 'T-038_evidence', 'fulltest-compare.json');
const BASE_COMMIT = '7855689';

const git = (args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });
const inGit = git(['rev-parse', '--git-dir']).status === 0;
const haveBase = inGit && git(['cat-file', '-e', `${BASE_COMMIT}^{commit}`]).status === 0;

const haveRetro = fs.existsSync(BENCH) && fs.existsSync(BEFORE) && fs.existsSync(PHASE0);
const skipRetro = !haveRetro ? '這份工作樹沒有收尾量測檔（docs/specs/T-038_evidence/bench.json 等）' : false;

test('AC14.2 收尾量測與第 0 期對照寫進回顧', { skip: skipRetro }, () => {
  const j = JSON.parse(fs.readFileSync(BENCH, 'utf8'));
  assert.equal(j.runs.requested, 3, '--runs=3');
  assert.equal(j.test.concurrency, 4, '--concurrency=4（跨期可比）');
  assert.ok(j.test.phaseMs && ['unit', 'main', 'loadSensitive'].every((k) => Number.isFinite(j.test.phaseMs[k])), 'phaseMs 三欄');
  const r = spawnSync(process.execPath, [path.join(REPO, 'tools', 'bench-retro.mjs'), BENCH, `--before=${BEFORE}`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout;
  // 第 0 期（base=）、本期前、收尾（now= 與期末）三組數字
  assert.ok(out.includes('boot.whenReadyMs: base=') && out.includes('memory.stableMB: base=') && out.includes('test.wallMs: base='), '第 0 期並排啟動時間、記憶體、npm test');
  assert.ok(/本期前：wallMs=\d+ peakMB=[\d.]+/.test(out), '有本期前數字');
  assert.ok(/期末：wallMs=\d+ peakMB=[\d.]+/.test(out), '有收尾數字');
  assert.ok(/phaseMs（期末）：unit=\d+ main=\d+ loadSensitive=\d+/.test(out) && /phaseMs（本期前）：unit=\d+/.test(out), 'phaseMs 本期前與期末');
  if (haveBase) {
    const d = git(['diff', '--stat', BASE_COMMIT, 'HEAD', '--', 'v2/test/bench-final.test.js']);
    assert.equal(d.stdout.trim(), '', 'bench-final.test.js（T-037 專用）沒有被改');
  }
});

test('AC14.3 bench.json 缺檔時 skip、存在時不進版控', { skip: !fs.existsSync(BENCH) ? '這份工作樹沒有 docs/specs/T-038_evidence/bench.json' : (inGit ? false : '不是 git 工作樹') }, () => {
  const rel = 'docs/specs/T-038_evidence/bench.json';
  assert.equal(git(['check-ignore', '-q', rel]).status, 0, `${rel} 要被排除`);
  assert.equal(git(['ls-files', rel]).stdout.trim(), '', `${rel} 不該被追蹤`);
});

const skipCompare = !fs.existsSync(COMPARE) ? '這份工作樹沒有完整 npm test 比對結果（docs/specs/T-038_evidence/fulltest-compare.json）' : false;

test('AC13.1 完整 npm test 無新增失敗且新測試登記層別', { skip: skipCompare }, () => {
  const c = JSON.parse(fs.readFileSync(COMPARE, 'utf8'));
  assert.equal(c.fail, 0, '完整 npm test 失敗 0');
  assert.deepEqual(c.added, [], '沒有新增失敗');
  assert.deepEqual(c.existing, [], '沒有既有失敗殘留');
  const guards = ['api', 'viewer', 'remote', 'quota-core', 'keystore', 'agent-auth', 'core', 'fake-world', 'public-gate'].map((n) => `v2/test/${n}.test.js`);
  const files = allTests(REPO);
  for (const g of guards) assert.ok(files.includes(g), `${g} 在收集清單內`);
  const failedIn = [...(c.added || []), ...(c.existing || [])].join('\n');
  for (const g of guards) assert.ok(!failedIn.includes(g), `${g} 沒有失敗`);
  assert.deepEqual(checkLayers({ files, layers: LAYERS }), [], '全部測試登記層別');
  assert.ok(Object.prototype.hasOwnProperty.call(LAYERS, 'v2/test/bench-t038.test.js'), '本檔已登記');
  if (haveBase) {
    const added = git(['diff', '--name-only', '--diff-filter=A', BASE_COMMIT, 'HEAD', '--', 'v2/test']).stdout
      .split(/\r?\n/).filter((f) => /\.test\.js$/.test(f));
    for (const f of added) assert.ok(Object.prototype.hasOwnProperty.call(LAYERS, f), `${f} 要登記在 LAYERS`);
  }
});

// node --test v2/test/spec-baseline.test.js — CC-120：baseline-cli 完整測試基準線（開工前存、收尾比對新增失敗）。
// 全在拋棄式 git repo＋假測試腳本跑，不碰真的 repo、Unity 與家目錄。
import './fake-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { noFile } from './history-skip.js';
import { parseFailures, compareFailures, detectCmd } from '../core/spec/baseline-cli.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'core', 'spec', 'baseline-cli.js');
const SAMPLE = path.join(HERE, '..', '..', 'docs', 'specs', 'T-029_evidence', 'uloop-sample');
let tmp; let seq = 0;

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-base-')); });
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 拋棄式 */ } });

function newRepo() {
  const dir = path.join(tmp, `r${++seq}`);
  fs.mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  return dir;
}
// 假測試腳本：印出 out.txt 的內容、照 code.txt 結束；同一個指令改 out.txt 就能模擬開工前與收尾兩次結果
const FAKE = 'process.stdout.write(require("fs").readFileSync(__dirname + "/out.txt", "utf8"));process.exit(Number(require("fs").readFileSync(__dirname + "/code.txt", "utf8")));';
const setOut = (repo, text, code) => { fs.writeFileSync(path.join(repo, 'out.txt'), text); fs.writeFileSync(path.join(repo, 'code.txt'), String(code)); };
const fakeRepo = () => { const r = newRepo(); fs.writeFileSync(path.join(r, 'fake.cjs'), FAKE); return r; };
// node --test spec 格式：failing 區段每筆「test at 檔:行:欄」＋「✖ 名稱 (毫秒)」
const nodeOut = (pass, fails) => [
  ...fails.map(([, n]) => `✖ ${n} (1.2ms)`),
  `ℹ tests ${pass + fails.length}`, `ℹ pass ${pass}`, `ℹ fail ${fails.length}`, '',
  ...(fails.length ? ['✖ failing tests:', '', ...fails.flatMap(([f, n], i) => [`test at ${f}:${10 + i}:1`, `✖ ${n} (0.5ms)`, '  AssertionError: x', ''])] : []),
].join('\n');
const run = (repo, args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: 'utf8', env: process.env });
  return { code: r.status, out: r.stdout.replace(/\r/g, ''), err: r.stderr };
};
const ev = (repo, f) => path.join(repo, 'docs', 'specs', 'T-9_evidence', f);
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

test('CC-120 parseFailures 認 node --test spec 格式：鍵是「檔 › 名稱」，不含行號與毫秒、反斜線與家目錄正規化', () => {
  const home = process.platform === 'win32' ? 'C:\\Users\\user' : '/home/user';
  const text = nodeOut(5, [['v2/test/a.test.js', 'bad one'], [`${home}${path.sep}x${path.sep}b.test.js`, '巢狀 inner bad']]);
  const r = parseFailures(text, ['npm', 'test'], [home]);
  assert.equal(r.tests, 7); assert.equal(r.fail, 2);
  assert.deepEqual(r.failing, ['v2/test/a.test.js › bad one', '<HOME>/x/b.test.js › 巢狀 inner bad']);
  // 行號變了鍵不變
  assert.deepEqual(parseFailures(text.replace(':10:1', ':99:3'), ['npm', 'test'], [home]).failing, r.failing);
  // 全過：failing 是空陣列
  assert.deepEqual(parseFailures(nodeOut(3, []), ['npm', 'test']).failing, []);
});

test('CC-120 parseFailures 認 uloop run-tests：FailedTests 只列前 10 筆時從 XmlPath 的 NUnit XML 補齊（Unity 真實樣本）', { skip: noFile('docs/specs/T-029_evidence/uloop-sample') }, () => {
  const red = fs.readFileSync(path.join(SAMPLE, 'run-tests_S4_紅燈.txt'), 'utf8');
  const listed = JSON.parse(red).FailedTests.map((t) => t.FullName);
  assert.equal(listed.length, 10, '樣本的 FailedTests 只列 10 筆');
  const extra = Array.from({ length: 8 }, (_, i) => `SampleProject.Tests.EditMode.X.Extra${i}(&quot;a&quot;)`);
  const xml = `<?xml version="1.0"?><test-run><test-suite>${[...listed.map((n) => n.replace(/"/g, '&quot;')), ...extra].map((n, i) => `<test-case id="${i}" name="n" fullname="${n}" result="Failed" label="">`).join('</test-case>')}</test-case><test-case id="99" fullname="SampleProject.Tests.Ok" result="Passed"></test-case></test-suite></test-run>`;
  let asked = null;
  const r = parseFailures(red, ['uloop', 'run-tests'], [], (p) => { asked = p; return xml; });
  assert.match(asked, /TestResults.*\.xml$/);
  assert.equal(r.fail, 18);
  assert.equal(r.failing.length, 18);
  assert.ok(r.failing.includes('SampleProject.Tests.EditMode.X.Extra0("a")'), 'XML 跳脫要還原');
  assert.ok(!r.failing.includes('SampleProject.Tests.Ok'));
  // XML 讀不到：名單不完整，不能拿來比對
  assert.equal(parseFailures(red, ['uloop', 'run-tests'], [], () => null), null);
  const green = parseFailures(fs.readFileSync(path.join(SAMPLE, 'run-tests_S4_綠燈.txt'), 'utf8'), ['uloop', 'run-tests'], [], () => null);
  assert.deepEqual(green.failing, []);
});

test('CC-120 parseFailures 認 TAP 的 not ok；有失敗卻取不到名稱或整份認不得時回 null', () => {
  const tap = ['TAP version 13', 'ok 1 - a', 'not ok 2 - bad one', '    not ok 1 - inner', '# tests 3', '# pass 1', '# fail 2'].join('\n');
  assert.deepEqual(parseFailures(tap, ['node']).failing, ['bad one', 'inner']);
  assert.equal(parseFailures('ℹ tests 3\nℹ pass 2\nℹ fail 1\n', ['npm', 'test']), null, '有失敗但沒有 failing 區段');
  assert.equal(parseFailures('hello', ['npm', 'test']), null);
});

test('CC-120 compareFailures 分出新增失敗／既有失敗／已修好；沒有基準線時全部算新增', () => {
  assert.deepEqual(compareFailures(['a', 'b'], ['b', 'c']), { added: ['c'], existing: ['b'], fixed: ['a'] });
  assert.deepEqual(compareFailures(null, ['b', 'c']), { added: ['b', 'c'], existing: [], fixed: [] });
  assert.deepEqual(compareFailures([], []), { added: [], existing: [], fixed: [] });
});

test('CC-120 detectCmd：Unity 專案用 uloop run-tests、有 npm test 的用 npm test、都沒有回 null', () => {
  const u = newRepo(); fs.mkdirSync(path.join(u, 'ProjectSettings')); fs.writeFileSync(path.join(u, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.1f1\n');
  assert.deepEqual(detectCmd(u), ['uloop', 'run-tests']);
  const n = newRepo(); fs.writeFileSync(path.join(n, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  assert.deepEqual(detectCmd(n), ['npm', 'test']);
  assert.equal(detectCmd(newRepo()), null);
});

test('CC-120 --save 存基準線，--compare 沿用同一個指令：只有既有失敗時通過並列出', () => {
  const repo = fakeRepo();
  setOut(repo, nodeOut(4, [['t/a.test.js', '舊壞的']]), 1);
  let r = run(repo, ['T-9', '--save', '--', 'node', 'fake.cjs']);
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /基準線.*失敗 1/);
  const base = readJson(ev(repo, 'baseline.json'));
  assert.deepEqual(base.cmd, ['node', 'fake.cjs']);
  assert.deepEqual(base.failing, ['t/a.test.js › 舊壞的']);
  assert.ok(fs.existsSync(ev(repo, 'baseline.txt')));

  r = run(repo, ['T-9', '--compare']);
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /新增失敗 0/);
  assert.match(r.out, /既有失敗 1/);
  assert.ok(r.out.includes('t/a.test.js › 舊壞的'), r.out);
  const c = readJson(ev(repo, 'fulltest-compare.json'));
  assert.deepEqual(c.added, []); assert.deepEqual(c.existing, ['t/a.test.js › 舊壞的']);
  assert.equal(c.log, 'fulltest.txt');
  assert.ok(fs.existsSync(ev(repo, 'fulltest.txt')));
});

test('CC-120 --compare 有新增失敗時結束碼 1 並點名；修好的列在「已修好」', () => {
  const repo = fakeRepo();
  setOut(repo, nodeOut(4, [['t/a.test.js', '舊壞的']]), 1);
  assert.equal(run(repo, ['T-9', '--save', '--', 'node', 'fake.cjs']).code, 0);
  setOut(repo, nodeOut(4, [['t/b.test.js', '新壞的']]), 1);
  const r = run(repo, ['T-9', '--compare']);
  assert.equal(r.code, 1, r.err + r.out);
  assert.match(r.out, /新增失敗 1/);
  assert.ok(r.out.includes('t/b.test.js › 新壞的'));
  assert.match(r.out, /已修好 1/);
  const c = readJson(ev(repo, 'fulltest-compare.json'));
  assert.deepEqual(c.added, ['t/b.test.js › 新壞的']); assert.deepEqual(c.fixed, ['t/a.test.js › 舊壞的']);
  assert.equal(c.baseline.fail, 1);
});

test('CC-120 沒有基準線時 --compare 的失敗全算新增；認不得輸出結束碼 2、不寫比對結果', () => {
  const repo = fakeRepo();
  setOut(repo, nodeOut(2, [['t/a.test.js', '壞的']]), 1);
  let r = run(repo, ['T-9', '--compare', '--', 'node', 'fake.cjs']);
  assert.equal(r.code, 1, r.err + r.out);
  assert.match(r.out, /沒有基準線/);
  assert.equal(readJson(ev(repo, 'fulltest-compare.json')).baseline, null);

  const repo2 = fakeRepo();
  setOut(repo2, 'Compile error CS1002\n', 1);
  r = run(repo2, ['T-9', '--compare', '--', 'node', 'fake.cjs']);
  assert.equal(r.code, 2, r.err + r.out);
  assert.ok(!fs.existsSync(ev(repo2, 'fulltest-compare.json')));
  r = run(repo2, ['T-9', '--save', '--', 'node', 'fake.cjs']);
  assert.equal(r.code, 2, r.err + r.out);
  assert.ok(!fs.existsSync(ev(repo2, 'baseline.json')), '認不得的輸出不能存成基準線');
});

test('CC-120 參數錯誤結束碼 2', () => {
  const repo = fakeRepo();
  assert.equal(run(repo, ['T-9']).code, 2);
  assert.equal(run(repo, ['T-9', '--save', '--compare']).code, 2);
  assert.equal(run(repo, ['../x', '--save', '--', 'node', 'fake.cjs']).code, 2);
  assert.equal(run(repo, ['T-9', '--save']).code, 2, '偵測不到完整測試指令又沒給');
});

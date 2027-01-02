// node --test v2/test/spec-evidence.test.js — T-029 S3：evidence-cli 紅綠燈證據（拋棄式 git repo＋假測試腳本，不碰真的 repo 與家目錄）。
import './fake-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { noFile } from './history-skip.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'evidence-cli.js');
const win = process.platform === 'win32';
let tmp; let seq = 0;

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-evid-')); });
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 拋棄式 */ } });

// 新的拋棄式 repo
function newRepo() {
  const dir = path.join(tmp, `r${++seq}`);
  fs.mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  return dir;
}
const put = (dir, name, body) => { fs.writeFileSync(path.join(dir, name), body); return name; };
// 假測試腳本：照 lines 印出，結束碼 code
const fakeJs = (dir, name, lines, code = 0) => put(dir, name, `process.stdout.write(${JSON.stringify(lines.join('\n') + '\n')});process.exit(${code});`);
const spec = (t, p, f) => [`ℹ tests ${t}`, `ℹ pass ${p}`, `ℹ fail ${f}`];
const run = (repo, args, env = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout.replace(/\r/g, ''), err: r.stderr };
};
const ev = (repo, id = 'T-9') => path.join(repo, 'docs', 'specs', `${id}_evidence`);
const readMeta = (p) => JSON.parse(fs.readFileSync(`${p}.meta.json`, 'utf8'));

test('AC3.1 evidence 綠燈存檔、旁檔與計數', () => {
  const repo = newRepo();
  const lines = ['開頭', ...spec(3, 3, 0)];
  fakeJs(repo, 'fake.js', lines);
  const r = run(repo, ['T-9', 'S2', '--green', '--', 'node', 'fake.js']);
  assert.equal(r.code, 0, r.err);
  const f = path.join(ev(repo), 'S2_green.txt');
  assert.equal(fs.readFileSync(f, 'utf8'), lines.join('\n') + '\n');
  const m = readMeta(f);
  assert.equal(m.phase, 'green');
  assert.match(m.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.deepEqual([m.exitCode, m.tests, m.pass, m.fail], [0, 3, 3, 0]);
  assert.equal(r.out, 'docs/specs/T-9_evidence/S2_green.txt 通過 3／失敗 0\nJSON 填：S2_green.txt\n');
});

test('AC3.2 evidence 紅燈階段有失敗時成功', () => {
  const repo = newRepo();
  fakeJs(repo, 'fake.js', spec(3, 1, 2), 1);
  const r = run(repo, ['T-9', 'S2', '--red', '--label', 'api', '--', 'node', 'fake.js']);
  assert.equal(r.code, 0, r.err);
  const f = path.join(ev(repo), 'S2_api_red.txt');
  assert.ok(fs.existsSync(f));
  const m = readMeta(f);
  assert.equal(m.phase, 'red');
  assert.equal(m.fail, 2);
  assert.equal(m.exitCode, 1);
});

test('AC3.3 evidence 紅綠階段不符、0 條測試、綠燈（txt 或 json）後重寫紅燈都非零結束', () => {
  const repo = newRepo();
  // (a) 全過卻用 --red
  fakeJs(repo, 'pass.js', spec(2, 2, 0));
  let r = run(repo, ['T-9', 'Sa', '--red', '--', 'node', 'pass.js']);
  assert.equal(r.code, 1);
  assert.ok(fs.existsSync(path.join(ev(repo), 'Sa_red.txt')) && fs.existsSync(path.join(ev(repo), 'Sa_red.txt.meta.json')));
  // (b) 有失敗卻用 --green
  fakeJs(repo, 'bad.js', spec(2, 1, 1), 1);
  r = run(repo, ['T-9', 'Sb', '--green', '--', 'node', 'bad.js']);
  assert.equal(r.code, 1);
  assert.ok(fs.existsSync(path.join(ev(repo), 'Sb_green.txt.meta.json')));
  // (c) 0 條測試，紅綠都擋
  fakeJs(repo, 'zero.js', spec(0, 0, 0));
  for (const ph of ['red', 'green']) {
    r = run(repo, ['T-9', 'Sc', `--${ph}`, '--', 'node', 'zero.js']);
    assert.equal(r.code, 1, ph);
    assert.ok(fs.existsSync(path.join(ev(repo), `Sc_${ph}.txt`)), ph);
  }
  // (d)(e) 綠燈存在後重寫紅燈被拒，既有檔不變
  for (const ext of ['.txt', '.json']) {
    const sl = ext === '.txt' ? 'Sd' : 'Se';
    fs.mkdirSync(ev(repo), { recursive: true });
    const g = path.join(ev(repo), `${sl}_green${ext}`);
    fs.writeFileSync(g, ext === '.txt' ? '舊綠燈' : '{"a":1}');
    fs.writeFileSync(`${g}.meta.json`, '{"phase":"green"}');
    r = run(repo, ['T-9', sl, '--red', '--', 'node', 'bad.js']);
    assert.equal(r.code, 1, ext);
    assert.match(r.err, /綠燈已存在/);
    assert.ok(!fs.existsSync(path.join(ev(repo), `${sl}_red.txt`)) && !fs.existsSync(path.join(ev(repo), `${sl}_red.json`)));
    assert.equal(fs.readFileSync(g, 'utf8'), ext === '.txt' ? '舊綠燈' : '{"a":1}');
    assert.equal(fs.readFileSync(`${g}.meta.json`, 'utf8'), '{"phase":"green"}');
  }
});

test('AC3.3 evidence 其他規則：無指令與不在 repo 結束碼 1、JSON 輸出改 .json、同階段只留一組', () => {
  const repo = newRepo();
  let r = run(repo, ['T-9', 'S1', '--green', '--']);
  assert.equal(r.code, 1);
  assert.ok(!fs.existsSync(ev(repo)));
  const outside = path.join(tmp, `plain${++seq}`); fs.mkdirSync(outside);
  fakeJs(outside, 'f.js', spec(1, 1, 0));
  r = run(outside, ['T-9', 'S1', '--green', '--', 'node', 'f.js'], { GIT_CEILING_DIRECTORIES: tmp });
  assert.equal(r.code, 1);
  put(repo, 'j.js', 'process.stdout.write(JSON.stringify({tests:1,pass:1,fail:0}));');
  fakeJs(repo, 'ok.js', spec(1, 1, 0));
  run(repo, ['T-9', 'S1', '--green', '--', 'node', 'ok.js']);
  r = run(repo, ['T-9', 'S1', '--green', '--', 'node', 'j.js']);
  assert.equal(r.code, 0, r.err); // 認不得計數、結束碼 0
  assert.ok(fs.existsSync(path.join(ev(repo), 'S1_green.json.meta.json')));
  assert.ok(!fs.existsSync(path.join(ev(repo), 'S1_green.txt')) && !fs.existsSync(path.join(ev(repo), 'S1_green.txt.meta.json')));
  assert.equal(r.out.split('\n')[0], 'docs/specs/T-9_evidence/S1_green.json 通過 ?／失敗 ?');
});

test('AC3.5 evidence 家目錄三種寫法都換成 HOME、未設時不替換', () => {
  const repo = newRepo();
  const home = path.join(tmp, 'Fake Home', 'UserX');
  fs.mkdirSync(home, { recursive: true });
  const bs = home.replace(/\//g, '\\'); const fw = home.replace(/\\/g, '/');
  const lines = [`a ${bs}\\x`, `b ${fw}/y`, `c ${JSON.stringify(bs)}`, `d ${fw.toUpperCase()}/z`, ...spec(1, 1, 0)];
  fakeJs(repo, 'h.js', lines);
  const r = run(repo, ['T-9', 'S5', '--green', '--', 'node', 'h.js'], { HOME: home, USERPROFILE: home });
  assert.equal(r.code, 0, r.err);
  const txt = fs.readFileSync(path.join(ev(repo), 'S5_green.txt'), 'utf8');
  const flags = win ? 'i' : '';
  for (const v of [bs, fw, bs.replace(/\\/g, '\\\\')]) assert.ok(!new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags).test(txt), v);
  assert.equal((txt.match(/<HOME>/g) || []).length, win ? 4 : 3);
  // 情況二：HOME／USERPROFILE 未設或空
  for (const env of [{ HOME: '', USERPROFILE: '' }, { HOME: '  ', USERPROFILE: '/' }]) {
    const r2 = run(repo, ['T-9', 'S6', '--green', '--', 'node', 'h.js'], env);
    assert.equal(r2.code, 0, r2.err);
    assert.equal(fs.readFileSync(path.join(ev(repo), 'S6_green.txt'), 'utf8'), lines.join('\n') + '\n');
  }
});

test('AC3.6 evidence 認得 TAP、認不得看結束碼、含 | 的參數與 .cmd 原樣送達', () => {
  const repo = newRepo();
  fakeJs(repo, 'tap.js', ['TAP version 13', '# tests 2', '# pass 2', '# fail 0']);
  let r = run(repo, ['T-9', 'S1', '--green', '--', 'node', 'tap.js']);
  assert.equal(r.code, 0, r.err);
  let m = readMeta(path.join(ev(repo), 'S1_green.txt'));
  assert.deepEqual([m.tests, m.pass, m.fail], [2, 2, 0]);

  fakeJs(repo, 'unk.js', ['看不懂的輸出']);
  r = run(repo, ['T-9', 'S2', '--green', '--', 'node', 'unk.js']);
  assert.equal(r.code, 0, r.err);
  m = readMeta(path.join(ev(repo), 'S2_green.txt'));
  assert.deepEqual([m.pass, m.fail], [null, null]);
  assert.equal(r.out.split('\n')[0], 'docs/specs/T-9_evidence/S2_green.txt 通過 ?／失敗 ?');

  put(repo, 'echo.js', "for (const a of process.argv.slice(2)) console.log('ARG[' + a + ']');\nconsole.log('# tests 1\\n# pass 1\\n# fail 0');");
  r = run(repo, ['T-9', 'S3', '--green', '--', 'node', 'echo.js', '--filter-value', 'A|B']);
  assert.equal(r.code, 0, r.err);
  assert.match(fs.readFileSync(path.join(ev(repo), 'S3_green.txt'), 'utf8'), /^ARG\[A\|B\]$/m);

  if (win) {
    put(repo, 'fake.cmd', `@echo off\r\n"${process.execPath}" "%~dp0echo.js" %*\r\n`);
    r = run(repo, ['T-9', 'S4', '--green', '--', 'fake.cmd', '--filter-value', 'A|B', 'say "hi"']);
    assert.equal(r.code, 0, r.err);
    const t = fs.readFileSync(path.join(ev(repo), 'S4_green.txt'), 'utf8');
    assert.match(t, /^ARG\[A\|B\]$/m);
    assert.match(t, /^ARG\[say "hi"\]$/m);
  }
});

// ---- T-029 S11：uloop run-tests 結果解析（照 docs/specs/T-029_evidence/uloop-sample/ 的真實樣本）----
const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'specs', 'T-029_evidence', 'uloop-sample');
const sample = (n) => fs.readFileSync(path.join(SAMPLE, n), 'utf8');
const GREEN = () => sample('run-tests_S4_綠燈.txt');
const RED = () => sample('run-tests_S4_紅燈.txt');
// 假 uloop：把 body 原樣印到 stdout（extraErr 印到 stderr），結束碼 code
function fakeUloop(dir, body, { code = 0, err = '', name = 'fake-uloop.js' } = {}) {
  fs.writeFileSync(path.join(dir, `${name}.out`), body);
  put(dir, name, `const fs=require('fs');process.stdout.write(fs.readFileSync(__dirname+'/${name}.out','utf8'));${err ? `process.stderr.write(${JSON.stringify(err)});` : ''}process.exit(${code});`);
  return name;
}
const withField = (txt, patch) => JSON.stringify({ ...JSON.parse(txt), ...patch }, null, 2);

test('AC12.1 evidence 解析 uloop 紅綠燈樣本', { skip: noFile('docs/specs/T-029_evidence/uloop-sample') }, () => {
  const repo = newRepo();
  fakeUloop(repo, GREEN());
  let r = run(repo, ['T-9', 'S1', '--green', '--', 'node', 'fake-uloop.js', 'run-tests']);
  assert.equal(r.code, 0, r.err);
  let m = readMeta(path.join(ev(repo), 'S1_green.json'));
  assert.deepEqual([m.tests, m.pass, m.fail], [96, 96, 0]);

  fakeUloop(repo, RED(), { code: 1 });
  r = run(repo, ['T-9', 'S2', '--red', '--', 'node', 'fake-uloop.js', 'run-tests']);
  assert.equal(r.code, 0, r.err);
  m = readMeta(path.join(ev(repo), 'S2_red.json'));
  assert.deepEqual([m.tests, m.pass, m.fail], [25, 7, 18]);
  r = run(repo, ['T-9', 'S3', '--green', '--', 'node', 'fake-uloop.js', 'run-tests']);
  assert.notEqual(r.code, 0);
  m = readMeta(path.join(ev(repo), 'S3_green.json'));
  assert.equal(m.fail, 18);
  // 紅綠只照欄位、不看結束碼：結束碼 0 的紅燈樣本 --red 照樣成立；結束碼 1 的綠燈樣本 --green 照樣成立
  fakeUloop(repo, RED(), { code: 0 });
  assert.equal(run(repo, ['T-9', 'S4', '--red', '--', 'node', 'fake-uloop.js', 'run-tests']).code, 0);
  fakeUloop(repo, GREEN(), { code: 1 });
  assert.equal(run(repo, ['T-9', 'S5', '--green', '--', 'node', 'fake-uloop.js', 'run-tests']).code, 0);
  // 主幹含 uloop 的其他寫法（路徑、副檔名、大小寫）也認
  fakeUloop(repo, GREEN(), { name: 'My-ULoop.cmd.js' });
  assert.equal(run(repo, ['T-9', 'S6', '--green', '--', 'node', 'My-ULoop.cmd.js', 'run-tests']).code, 0);
  // 沒有 run-tests token 不走 uloop 解析（退回結束碼）：綠燈樣本印出但沒計數欄位被解析，meta 的計數是 null
  fakeUloop(repo, GREEN(), { code: 0 });
  r = run(repo, ['T-9', 'S7', '--green', '--', 'node', 'fake-uloop.js', 'compile']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual([readMeta(path.join(ev(repo), 'S7_green.json')).tests], [null]);
});

test('AC12.2 evidence uloop 帶雜訊照解析、沒測試或編譯失敗時紅綠都失敗', { skip: noFile('docs/specs/T-029_evidence/uloop-sample') }, () => {
  const repo = newRepo();
  const argv = ['node', 'fake-uloop.js', 'run-tests'];
  // (a) banner＋尾巴＋BOM＋stderr 混入
  fakeUloop(repo, `\uFEFFuloop v1.2.3 starting {not json}\n${GREEN()}\n--- done ---\n`, { err: 'warn: slow {"TestCount": 1}\n' });
  let r = run(repo, ['T-9', 'S1', '--green', '--', ...argv]);
  assert.equal(r.code, 0, r.err);
  const f = ['S1_green.txt', 'S1_green.json'].map((n) => path.join(ev(repo), n)).find((p) => fs.existsSync(p));
  const m = readMeta(f);
  assert.deepEqual([m.tests, m.pass, m.fail], [96, 96, 0]);
  // (b) NoTestsFound、(c) 執行數 0、(d) 編譯失敗（非零結束、沒有任何計數欄位）
  const cases = {
    b: [withField(GREEN(), { NoTestsFound: true }), 0],
    c: [withField(GREEN(), { TestCount: 0, PassedCount: 0 }), 0],
    d: ['Compile failed: Assets/A.cs(3,1): error CS1002: ; expected\n', 1],
  };
  for (const [k, [body, code]] of Object.entries(cases)) {
    fakeUloop(repo, body, { code });
    for (const ph of ['red', 'green']) {
      r = run(repo, ['T-9', `S2${k}`, `--${ph}`, '--', ...argv]);
      assert.notEqual(r.code, 0, `${k} ${ph} 應失敗`);
    }
  }
  // (d) 的 --green 不退回只看結束碼：結束碼 0 但沒有計數欄位一樣失敗，stderr 說明原因
  fakeUloop(repo, 'all good\n', { code: 0 });
  r = run(repo, ['T-9', 'S3', '--green', '--', ...argv]);
  assert.equal(r.code, 1);
  assert.match(r.err, /uloop/);
  // JSON 取不到時改用 regex 抓欄位
  fakeUloop(repo, '{ "TestCount": 5, "FailedCount": 2, "PassedCount": 3, "HasFailures": true, "Success": false, broken');
  assert.equal(run(repo, ['T-9', 'S4', '--red', '--', ...argv]).code, 0);
  assert.equal(run(repo, ['T-9', 'S4', '--green', '--', ...argv]).code, 1);
});

test('AC6.1 evidence-cli --guard 不論成敗都記錄守護型證據與理由', () => {
  // 通過的那次
  const repo = newRepo();
  fakeJs(repo, 'ok.js', spec(2, 2, 0));
  let r = run(repo, ['T-9', 'S3', '--guard', '  守的是既有排序  ', '--', 'node', 'ok.js']);
  assert.equal(r.code, 0, r.err);
  const f = path.join(ev(repo), 'S3_guard.txt');
  let m = readMeta(f);
  assert.equal(m.kind, 'guard'); assert.equal(m.reason, '守的是既有排序'); assert.equal(m.phase, 'guard');
  assert.deepEqual([m.exitCode, m.tests, m.pass, m.fail], [0, 2, 2, 0]);
  // 失敗的那次：非 0、stderr 說明、證據仍寫出且記成未通過
  fakeJs(repo, 'bad.js', spec(2, 1, 1), 1);
  r = run(repo, ['T-9', 'S4', '--guard', '守的是既有排序', '--', 'node', 'bad.js']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /守護型測試沒有通過/);
  m = readMeta(path.join(ev(repo), 'S4_guard.txt'));
  assert.equal(m.kind, 'guard'); assert.equal(m.reason, '守的是既有排序');
  assert.deepEqual([m.exitCode, m.pass, m.fail], [1, 1, 1]);
  assert.equal(m.ok, false, '旁檔要記最終判定');
  assert.equal(readMeta(f).ok, true, '通過的那次記 ok:true');
  // 子指令結束碼 0 但測試數 0：evidence-cli 判不通過，旁檔也要記 ok:false（finish-cli 只看 ok）
  fakeJs(repo, 'zero.js', spec(0, 0, 0));
  r = run(repo, ['T-9', 'S7', '--guard', '守的是既有排序', '--', 'node', 'zero.js']);
  assert.notEqual(r.code, 0);
  m = readMeta(path.join(ev(repo), 'S7_guard.txt'));
  assert.equal(m.exitCode, 0); assert.equal(m.ok, false);
  // 沒給理由或只有空白：非 0、印用法、不寫證據
  for (const reason of [null, '   ']) {
    const args = reason === null ? ['T-9', 'S5', '--guard', '--', 'node', 'ok.js'] : ['T-9', 'S5', '--guard', reason, '--', 'node', 'ok.js'];
    r = run(repo, args);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /用法/);
    assert.ok(!fs.existsSync(path.join(ev(repo), 'S5_guard.txt')), '不寫證據');
  }
  // --green 與 --guard 不能同時
  assert.notEqual(run(repo, ['T-9', 'S5', '--green', '--guard', 'x', '--', 'node', 'ok.js']).code, 0);
  // --red／--green 的訊息和結束碼不變
  r = run(repo, ['T-9', 'S6', '--red', '--', 'node', 'ok.js']);
  assert.equal(r.code, 1); assert.match(r.err, /紅燈階段測試沒有失敗/);
  r = run(repo, ['T-9', 'S6', '--green', '--', 'node', 'bad.js']);
  assert.equal(r.code, 1); assert.match(r.err, /綠燈階段測試沒有全過/);
});

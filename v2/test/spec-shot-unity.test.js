// node --test v2/test/spec-shot-unity.test.js — T-030 R1：Unity 拍照清單格式與驗證（core/spec/shot-unity-cli.js）。
// 全在拋棄式資料夾跑，uloop 以假檔代替（被執行就寫 marker）；不碰真 Unity。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { noFile } from './history-skip.js';
import { normalizeManifest, loadManifest, callTimeoutSec, movePng } from '../core/spec/shot-unity-cli.js';
import { REPO, FEATURES_MD, loadDecls, syncError } from '../../tools/features.mjs';
import { allTests } from '../../tools/test.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'shot-unity-cli.js');
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-shotu-')); });
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清不掉就算 */ } });

const mk = (name, obj, bom) => {
  const f = path.join(tmp, name);
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  fs.writeFileSync(f, (bom ? '﻿' : '') + text);
  return f;
};
const base = (shots, extra = {}) => ({ scene: 'Assets/Scenes/Main.unity', play: true, shots, ...extra });
const errs = (raw) => { const r = normalizeManifest(raw, tmp); assert.equal(r.ok, false); return r.errors.join('\n'); };

test('AC1.1 合法清單正規化後 codeFile 轉成相對清單檔的絕對路徑', () => {
  const m = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-shotu-m-'));
  try {
    fs.writeFileSync(path.join(m, 'shots.json'), JSON.stringify(base([
      { name: 'one', steps: [{ script: { codeFile: 'ui/Open.cs', parameters: { a: 1 } } }, { waitLog: { text: 'READY', timeoutSec: 5 } }, { waitSec: 1 }] },
      { name: 'two' },
    ], { gameView: { width: 1280, height: 720 } })));
    const r = loadManifest(path.join(m, 'shots.json'));
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    const s = r.manifest.shots;
    assert.equal(s[0].steps[0].script.codeFile, path.resolve(m, 'ui/Open.cs'));
    assert.deepEqual(s[0].steps[0].script.parameters, { a: 1 });
    assert.equal(s[0].steps[1].waitLog.regex, false);
    assert.equal(s[0].steps.length, 3);
    assert.equal(s[0].steps[2].waitSec, 1);
    assert.equal(s.length, 2);
    assert.deepEqual(s[1].steps, []);
    assert.deepEqual(r.manifest.gameView, { width: 1280, height: 720 });
  } finally { fs.rmSync(m, { recursive: true, force: true }); }
});

test('AC1.2 值域端點、選填預設值與 BOM 開頭的清單都能通過', () => {
  const f = mk('bom.json', base([{ name: 'a', resolutionScale: 0.1 }, { name: 'a.b', resolutionScale: 1.0 }, { name: 'c' }]), true);
  const r = loadManifest(f);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.manifest.shots.map((x) => x.resolutionScale), [0.1, 1.0, 0.5]);
  assert.deepEqual(r.manifest.shots.map((x) => x.captureMode), ['auto', 'auto', 'auto']);
  assert.equal(r.manifest.shots[1].name, 'a.b');
  assert.equal(r.manifest.projectPath, undefined);
  assert.equal(r.manifest.gameView, undefined);
});

test('AC1.3 清單與用法錯誤一次收齊、不拋例外、結束碼 2 且不呼叫 uloop', () => {
  // (a)
  let e = errs(base([{ name: 'x', captureMode: 'rendering' }], { play: false }));
  assert.match(e, /rendering/); assert.match(e, /play/);
  // (b)
  e = errs(base([{ name: 'x', steps: [{ waitSec: 1 }, { waitLog: { text: 't', timeoutSec: 0 } }] }]));
  assert.match(e, /第 1 張/); assert.match(e, /第 2 步/);
  // (c)
  assert.match(errs(base([{ name: 'x', resolutionScale: 1.1 }])), /resolutionScale/);
  // (d)
  assert.match(errs(base([{ name: 'Title' }, { name: 'title' }])), /重複/);
  // (e)
  e = errs(base(['a:b', 'CON', 'NUL.txt', 'x.'].map((name) => ({ name }))));
  for (const n of ['a:b', 'CON', 'NUL.txt', 'x.']) assert.ok(e.split('\n').some((l) => l.includes(n)), n);
  // (f)
  assert.match(errs(base([{ name: 'x', steps: [{ waitLog: { text: '(', regex: true, timeoutSec: 1 } }] }])), /正規表示式/);
  // (g)
  assert.match(errs(base([{ name: 'x', steps: [{ script: { codeFile: 'a.cs', parameters: { p: '50%' } } }] }])), /不可含 %/);
  // (h)
  assert.match(errs(null), /頂層必須是 JSON 物件/);
  assert.match(errs([]), /頂層必須是 JSON 物件/);
  assert.match(errs({ scene: 's', play: true, shots: {} }), /shots 必須是陣列/);
  // 容器型別錯誤不拋例外
  for (const raw of [undefined, 5, 'x', { scene: 's', play: true, shots: [1, { name: 'a', steps: 3 }, { name: 'b', steps: [5, { a: 1, b: 2 }] }] }]) {
    assert.doesNotThrow(() => normalizeManifest(raw, tmp));
  }

  // (B) CLI
  const marker = path.join(tmp, 'marker.txt');
  const fake = path.join(tmp, 'fake-uloop.js');
  fs.writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: tmp, encoding: 'utf8', env: { ...process.env, ULOOP_BIN: fake } });
  const check = (r, ...pats) => {
    assert.equal(r.status, 2, r.stderr);
    assert.ok(!r.stdout.includes('總計：'));
    for (const p of pats) assert.ok(r.stderr.includes(p), `stderr 缺「${p}」：${r.stderr}`);
  };
  check(run('T-1', mk('noname.json', base([{ name: 'a' }, {}]))), '第 2 張', 'name');
  check(run('T-1'), '用法：');
  check(run('abc', mk('ok.json', base([{ name: 'a' }]))), '用法：');
  check(run('T-1', path.join(tmp, 'nope.json')), '清單檔不存在');
  check(run('T-1', mk('bad.json', '{not json')), '清單 JSON 解析失敗');
  check(run('T-1', mk('null.json', 'null')), '頂層必須是 JSON 物件');
  assert.equal(fs.existsSync(marker), false);
});

// ── T-030 S2：假 uloop、uloop 解析、引號、逾時、呼叫序列與開場景 ──
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(TEST_DIR, 'fake-uloop.js');
const HELP_DIR = path.join(REPO, 'docs', 'specs', 'T-029_evidence', 'uloop-sample');
const WIN = process.platform === 'win32';

// 拋棄式 repo（只是暫存資料夾，執行器以 cwd 為準）＋清單＋情境＋log
function world(manifest, scenario = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-shotu-r-'));
  const dir = path.join(repo, 'docs', 'specs', 'T-9_evidence');
  const shots = path.join(repo, 'shots');
  fs.mkdirSync(shots, { recursive: true });
  const manifestFile = path.join(shots, 'shots.json');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const scen = path.join(repo, 'scenario.json');
  fs.writeFileSync(scen, JSON.stringify(scenario));
  return { repo, dir, shots, manifestFile, scen, log: path.join(repo, 'uloop.jsonl') };
}
function cleanEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(ULOOP_BIN|SHOT_UNITY_CALL_TIMEOUT_SEC|FAKE_ULOOP_\w+)$/i.test(k)) env[k] = v;
  return { ...env, ...extra };
}
function runShot(w, extraEnv = {}) {
  const env = cleanEnv({ ULOOP_BIN: FAKE, FAKE_ULOOP_SCENARIO: w.scen, FAKE_ULOOP_LOG: w.log, ...extraEnv });
  return spawnSync(process.execPath, [CLI, 'T-9', w.manifestFile], { cwd: w.repo, encoding: 'utf8', env, timeout: 60000 });
}
const readLog = (w) => (fs.existsSync(w.log) ? fs.readFileSync(w.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const optOf = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const label = (e) => (e.argv[0] === 'control-play-mode' ? `control-play-mode ${optOf(e.argv, '--action')}` : e.q === 'openScene' ? 'openScene' : e.argv[0]);
const rmw = (w) => { try { fs.rmSync(w.repo, { recursive: true, force: true }); } catch { /* 清不掉就算 */ } };
// 一支暫存 .cmd，把呼叫轉給 fake-uloop.js（像 npm 的 uloop.cmd shim）
function cmdShim(dir) {
  const f = path.join(dir, 'uloop.cmd');
  fs.writeFileSync(f, `@"${process.execPath}" "${FAKE}" %*\r\n`);
  return f;
}

test('AC3.1 假 uloop 收到的子指令順序符合清單且參數都在 help 樣本裡', { skip: noFile('docs/specs/T-029_evidence/uloop-sample') }, () => {
  const man = { projectPath: 'D:/Proj', scene: 'Assets/Scenes/Main.unity', play: true, gameView: { width: 800, height: 600 }, shots: [{ name: 'one', steps: [{ script: { codeFile: 'ui/Do.cs', parameters: { a: 1, b: 'x y' } } }] }] };
  const w = world(man);
  try {
    fs.mkdirSync(path.join(w.shots, 'ui'));
    fs.writeFileSync(path.join(w.shots, 'ui', 'Do.cs'), 'return 1;');
    const r = runShot(w);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const log = readLog(w);
    assert.deepEqual(log.map(label), ['control-play-mode Stop', 'focus-window', 'set-game-view-size', 'openScene', 'control-play-mode Play', 'execute-dynamic-code', 'screenshot', 'control-play-mode Stop']);
    assert.equal(optOf(log[2].argv, '--width'), '800');
    assert.equal(optOf(log[2].argv, '--height'), '600');
    assert.equal(path.basename(optOf(log[3].argv, '--code-file')), 'OpenScene.cs');
    assert.equal(optOf(log[5].argv, '--code-file'), path.join(w.shots, 'ui', 'Do.cs'));
    assert.ok(path.isAbsolute(optOf(log[5].argv, '--code-file')));
    assert.deepEqual(JSON.parse(optOf(log[5].argv, '--parameters')), { a: 1, b: 'x y' });
    for (const e of log) assert.equal(optOf(e.argv, '--project-path'), 'D:/Proj', JSON.stringify(e.argv));
    // 每個子指令名與 --選項都在 help 樣本裡
    for (const e of log) {
      const helpFile = path.join(HELP_DIR, `help_${e.argv[0]}.txt`);
      assert.ok(fs.existsSync(helpFile), `沒有 help 樣本：${e.argv[0]}`);
      const help = fs.readFileSync(helpFile, 'utf8');
      for (const a of e.argv.filter((x) => x.startsWith('--'))) assert.match(help, new RegExp(`(^|\\s)${a}(?=\\s)`), `${e.argv[0]} 的 help 沒有 ${a}`);
    }
    const shotHelp = fs.readFileSync(path.join(HELP_DIR, 'help_screenshot.txt'), 'utf8');
    for (const m of ['window', 'rendering', 'auto', 'GameView']) assert.ok(shotHelp.includes(m), m);
    assert.ok(fs.existsSync(path.join(w.dir, 'one.png')));
  } finally { rmw(w); }

  const noProj = { ...man };
  delete noProj.projectPath;
  const w2 = world(noProj);
  try {
    fs.mkdirSync(path.join(w2.shots, 'ui'));
    fs.writeFileSync(path.join(w2.shots, 'ui', 'Do.cs'), 'return 1;');
    const r = runShot(w2);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const log = readLog(w2);
    assert.equal(log.length, 8);
    for (const e of log) assert.ok(!e.argv.includes('--project-path'), JSON.stringify(e.argv));
  } finally { rmw(w2); }
});

test('AC3.2 找不到 uloop 執行檔時結束碼 1 並說明原因', () => {
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: [{ name: 'one' }] };
  const w = world(man);
  try {
    // 一、ULOOP_BIN 指到不存在的路徑
    let r = runShot(w, { ULOOP_BIN: path.join(w.repo, 'nope', 'uloop.js') });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /找不到 uloop/);
    assert.equal(fs.existsSync(w.dir), false);
    // 二、不設 ULOOP_BIN，PATH 是空的暫存資料夾
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-shotu-p-'));
    try {
      const env = {};
      for (const [k, v] of Object.entries(cleanEnv({ FAKE_ULOOP_LOG: w.log }))) if (!/^path$/i.test(k)) env[k] = v;
      env.PATH = empty;
      r = spawnSync(process.execPath, [CLI, 'T-9', w.manifestFile], { cwd: w.repo, encoding: 'utf8', env, timeout: 60000 });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /找不到 uloop/);
      assert.equal(fs.existsSync(w.dir), false);
    } finally { fs.rmSync(empty, { recursive: true, force: true }); }
    assert.deepEqual(readLog(w), [], '沒有呼叫任何 uloop');
  } finally { rmw(w); }
});

test('AC3.3 win32 經 cmd.exe 時引號、反斜線、中文與 cmd 特殊字元都原樣傳到', { skip: !WIN && '只在 win32 跑' }, () => {
  const params = { msg: 'a b"c', path: 'C:\\x\\', zh: '載入完成', sym: 'a&b^c|d<e>f' };
  const text = '準備完成 & ok';
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: [{ name: 'one', steps: [{ script: { codeFile: 'Do.cs', parameters: params } }, { waitLog: { text, timeoutSec: 5 } }] }] };
  const w = world(man, { 'get-logs': [{ logCount: 0 }, { logCount: 1 }] });
  try {
    fs.writeFileSync(path.join(w.shots, 'Do.cs'), 'return 1;');
    const r = runShot(w, { ULOOP_BIN: cmdShim(w.repo) });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const log = readLog(w);
    const edc = log.find((e) => e.q === 'execute-dynamic-code');
    assert.ok(edc, JSON.stringify(log.map(label)));
    assert.deepEqual(JSON.parse(optOf(edc.argv, '--parameters')), params);
    const gl = log.filter((e) => e.argv[0] === 'get-logs');
    assert.ok(gl.length >= 2);
    for (const e of gl) assert.equal(optOf(e.argv, '--search-text'), text);
  } finally { rmw(w); }
});

test('AC4.1 執行器內建開場景含未存檔檢查、在 Play 前執行且刪掉暫存 cs', () => {
  const w = world({ scene: 'Assets/Scenes/Main.unity', play: true, shots: [{ name: 'one' }] });
  try {
    const r = runShot(w);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const log = readLog(w);
    const iStop = log.findIndex((e) => e.q === 'control-play-mode:Stop');
    const iOpen = log.findIndex((e) => e.q === 'openScene');
    const iPlay = log.findIndex((e) => e.q === 'control-play-mode:Play');
    assert.ok(iStop >= 0 && iStop < iOpen && iOpen < iPlay, JSON.stringify(log.map(label)));
    const open = log[iOpen];
    assert.match(open.codeFileContent, /OpenScene/);
    assert.match(open.codeFileContent, /isDirty/);
    assert.deepEqual(JSON.parse(optOf(open.argv, '--parameters')), { param0: 'Assets/Scenes/Main.unity' });
    const cs = optOf(open.argv, '--code-file');
    assert.equal(fs.existsSync(cs), false, 'OpenScene.cs 已刪除');
    assert.equal(fs.existsSync(path.dirname(cs)), false, '暫存資料夾已刪除');
  } finally { rmw(w); }
});

test('AC3.4 呼叫逾時值計算正確、win32 經 .cmd 逾時時殺整棵行程樹且不等 pipe 關閉', async (t) => {
  // (A) 所有平台
  assert.deepEqual([
    callTimeoutSec('screenshot', undefined, {}),
    callTimeoutSec('control-play-mode', undefined, {}),
    callTimeoutSec('control-play-mode', 60, {}),
    callTimeoutSec('control-play-mode', 200, {}),
    callTimeoutSec('control-play-mode', undefined, { SHOT_UNITY_CALL_TIMEOUT_SEC: '1' }),
    callTimeoutSec('get-logs', undefined, { SHOT_UNITY_CALL_TIMEOUT_SEC: '1' }),
  ], [120, 210, 120, 230, 1, 1]);
  // (B) 只在 win32
  if (!WIN) { t.skip('（B）只在 win32 跑'); return; }
  const w = world({ scene: 'Assets/Scenes/Main.unity', play: true, shots: [{ name: 'one' }] }, { openScene: [{ sleepMs: 6000 }] });
  const marker = path.join(w.repo, 'done.marker');
  try {
    const t0 = Date.now();
    const r = runShot(w, { ULOOP_BIN: cmdShim(w.repo), SHOT_UNITY_CALL_TIMEOUT_SEC: '1', FAKE_ULOOP_DONE_MARKER: marker });
    const took = Date.now() - t0;
    assert.ok(took < 4000, `執行器花了 ${took} ms`);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const first = r.stdout.split(/\r?\n/)[0];
    assert.match(first, /全域失敗：開場景失敗/);
    assert.match(first, /逾時/);
    const left = 8000 - (Date.now() - t0);
    if (left > 0) await new Promise((res) => setTimeout(res, left));
    assert.equal(fs.existsSync(marker), false, 'cmd.exe 底下的 node 孫行程已被一起殺掉');
  } finally { rmw(w); }
});

test('AC14.1 新執行器與測試登記到 module.json、package.json、selftest.md 並同步 features.md', () => {
  const mod = JSON.parse(fs.readFileSync(path.join(REPO, 'features', 'spec', 'module.json'), 'utf8'));
  assert.ok(mod.files.includes('v2/core/spec/shot-unity-cli.js'));
  assert.ok(mod.tests.includes('v2/test/spec-shot-unity.test.js'));
  assert.ok(allTests(REPO).includes('v2/test/spec-shot-unity.test.js'), 'npm test 會跑 spec-shot-unity.test.js');
  assert.equal(syncError(loadDecls(), fs.readFileSync(FEATURES_MD, 'utf8')), null);
  const md = fs.readFileSync(path.join(REPO, 'docs', 'AI', 'selftest.md'), 'utf8');
  const sec = md.split(/^## /m).find((s) => s.startsWith('假指令'));
  assert.ok(sec, 'selftest.md 有假指令段');
  const line = sec.split('\n').find((l) => l.includes('ULOOP_BIN'));
  assert.ok(line, '假指令段登記了 ULOOP_BIN');
  assert.ok(line.includes('v2/test/fake-uloop.js'));
  for (const x of ['.js', '.cjs', '.mjs', '目前的 node']) assert.ok(line.includes(x), `ULOOP_BIN 那行要寫 ${x}`);
  for (const x of ['control-play-mode:', 'openScene']) assert.ok(sec.includes(x), `佇列名規則要寫 ${x}`);
});

// ── T-030 S3：等待條件 ──
const waitMan = (shots) => ({ scene: 'Assets/Scenes/Main.unity', play: false, shots });
const oneShot = (steps) => waitMan([{ name: 'one', steps }]);
const gl = (log) => log.filter((e) => e.argv[0] === 'get-logs');
const idxOf = (log, e) => log.indexOf(e);

test('AC5.1 log 筆數增加才算成立且帶正確參數、固定秒數等待不呼叫 uloop', () => {
  const man = waitMan([
    { name: 'one', steps: [{ waitLog: { text: 'READY', regex: true, timeoutSec: 5 } }] },
    { name: 'two', steps: [{ script: { codeFile: 'Do.cs' } }, { waitSec: 1 }] },
  ]);
  const w = world(man, { 'get-logs': [{ logCount: 0 }, { logCount: 0 }, { logCount: 1 }] });
  try {
    fs.writeFileSync(path.join(w.shots, 'Do.cs'), 'return 1;');
    const r = runShot(w);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(w.dir, 'one.png')));
    assert.ok(fs.existsSync(path.join(w.dir, 'two.png')));
    const log = readLog(w);
    const g = gl(log);
    assert.equal(g.length, 3);
    for (const e of g) {
      assert.equal(optOf(e.argv, '--log-type'), 'All');
      assert.equal(optOf(e.argv, '--search-text'), 'READY');
      assert.equal(optOf(e.argv, '--max-count'), '1000');
      assert.ok(e.argv.includes('--use-regex'));
    }
    const shots = log.filter((e) => e.argv[0] === 'screenshot');
    assert.equal(shots.length, 2);
    assert.ok(idxOf(log, shots[0]) > idxOf(log, g[2]), '第 3 次 get-logs 之後才截圖');
    const edc = log.find((e) => e.q === 'execute-dynamic-code');
    const i = idxOf(log, edc);
    assert.equal(log[i + 1], shots[1], '兩筆之間沒有其他 uloop 呼叫');
    assert.ok(shots[1].t - edc.t >= 1000, `相差 ${shots[1].t - edc.t}`);
  } finally { rmw(w); }
});

test('AC5.3 基準在 shot 開頭取、舊 log 不讓條件成立、Console 清除重設基準、上限、逾時與 get-logs 失敗的處理', () => {
  const wl = { waitLog: { text: 'READY', timeoutSec: 3 } };
  const scr = { script: { codeFile: 'Do.cs' } };
  const run1 = (steps, logs) => {
    const w = world(oneShot(steps), { 'get-logs': logs });
    fs.writeFileSync(path.join(w.shots, 'Do.cs'), 'return 1;');
    const t0 = Date.now();
    const r = runShot(w);
    return { w, r, ms: Date.now() - t0, log: readLog(w), png: fs.existsSync(path.join(w.dir, 'one.png')) };
  };
  // (a) 基準在 script 之前
  let x = run1([scr, wl], [{ logCount: 0 }, { logCount: 1 }]);
  try {
    assert.equal(x.r.status, 0, x.r.stdout + x.r.stderr);
    assert.ok(x.png);
    assert.ok(idxOf(x.log, gl(x.log)[0]) < idxOf(x.log, x.log.find((e) => e.q === 'execute-dynamic-code')), '基準在 script 之前');
  } finally { rmw(x.w); }
  // (b) Console 被清掉：3 → 0 重設基準，再 1 才成立
  x = run1([wl], [{ logCount: 3 }, { logCount: 0 }, { logCount: 1 }]);
  try {
    assert.equal(x.r.status, 0, x.r.stdout + x.r.stderr);
    assert.equal(gl(x.log).length, 3);
    assert.ok(x.png);
  } finally { rmw(x.w); }
  // (c) 基準 1000 筆
  x = run1([wl], [{ logCount: 1000 }]);
  try {
    assert.equal(x.r.status, 1);
    assert.match(x.r.stdout + x.r.stderr, /上限 1000/);
    assert.equal(gl(x.log).length, 1);
    assert.ok(x.ms < 3000, `耗時 ${x.ms}`);
    assert.equal(x.png, false);
    assert.equal(x.log.filter((e) => e.argv[0] === 'screenshot').length, 0);
  } finally { rmw(x.w); }
  // (d) 單次失敗當未成立
  x = run1([wl], [{ logCount: 0 }, { exit: 1 }, { logCount: 1 }]);
  try {
    assert.equal(x.r.status, 0, x.r.stdout + x.r.stderr);
    assert.ok(x.png);
  } finally { rmw(x.w); }
  // (e) 基準失敗：結束碼
  x = run1([wl], [{ exit: 1 }]);
  try {
    assert.equal(x.r.status, 1);
    assert.match(x.r.stdout + x.r.stderr, /get-logs 結束碼 1/);
    assert.equal(x.log.filter((e) => e.argv[0] === 'screenshot').length, 0);
    assert.equal(x.log.filter((e) => e.q === 'execute-dynamic-code').length, 0);
  } finally { rmw(x.w); }
  // (f) 基準失敗：格式不符
  x = run1([wl], [{ stdout: 'not json' }]);
  try {
    assert.equal(x.r.status, 1);
    assert.match(x.r.stdout + x.r.stderr, /get-logs 輸出格式不符/);
    assert.equal(x.log.filter((e) => e.argv[0] === 'screenshot').length, 0);
  } finally { rmw(x.w); }
  // (g) 舊 log 不讓條件成立 → 逾時，第 2 張照常拍
  const man = waitMan([{ name: 'one', steps: [{ waitLog: { text: 'READY', timeoutSec: 2 } }] }, { name: 'two' }]);
  const w = world(man, { 'get-logs': Array.from({ length: 10 }, () => ({ logCount: 3 })) });
  try {
    const t0 = Date.now();
    const r = runShot(w);
    const ms = Date.now() - t0;
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /等待 log「READY」逾時（2 秒）/);
    assert.ok(ms >= 2000, `耗時 ${ms}`);
    assert.equal(fs.existsSync(path.join(w.dir, 'one.png')), false);
    assert.equal(fs.existsSync(path.join(w.dir, 'two.png')), true);
    assert.equal(readLog(w).filter((e) => e.argv[0] === 'screenshot').length, 1);
  } finally { rmw(w); }
});

// ── T-030 S4：截圖搬檔、2 MB、重試、腳本失敗 ──
const shotsOf = (log) => log.filter((e) => e.argv[0] === 'screenshot');
const outLines = (r) => (r.stdout + r.stderr);

test('AC6.1 截圖改名搬到 evidence 資料夾並清掉暫存資料夾', () => {
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: [{ name: 'title', captureMode: 'window', resolutionScale: 0.3 }] };
  const w = world(man, { screenshot: [{ pngBytes: 10240 }] });
  try {
    assert.equal(fs.existsSync(w.dir), false);
    const r = runShot(w);
    assert.equal(r.status, 0, outLines(r));
    const s = shotsOf(readLog(w));
    assert.equal(s.length, 1);
    assert.equal(optOf(s[0].argv, '--capture-mode'), 'window');
    assert.equal(optOf(s[0].argv, '--resolution-scale'), '0.3');
    const od = optOf(s[0].argv, '--output-directory');
    assert.ok(path.isAbsolute(od));
    assert.ok(path.resolve(od).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase()), od);
    assert.equal(fs.statSync(path.join(w.dir, 'title.png')).size, 10240);
    assert.equal(fs.existsSync(od), false);
  } finally { rmw(w); }
});

test('AC6.2 覆寫註明、剛好 2 MB 通過、搬檔不依賴 rename', () => {
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: [{ name: 'title' }] };
  // (a) 覆寫
  let w = world(man, { screenshot: [{ pngBytes: 2048 }] });
  try {
    fs.mkdirSync(w.dir, { recursive: true });
    fs.writeFileSync(path.join(w.dir, 'title.png'), 'old');
    const r = runShot(w);
    assert.equal(r.status, 0, outLines(r));
    assert.equal(fs.statSync(path.join(w.dir, 'title.png')).size, 2048);
    assert.match(r.stdout, /\[成功\] title.*（覆寫）/);
  } finally { rmw(w); }
  // (b) 剛好 2 MB
  w = world(man, { screenshot: [{ pngBytes: 2097152 }] });
  try {
    const r = runShot(w);
    assert.equal(r.status, 0, outLines(r));
    assert.match(r.stdout, /\[成功\] title/);
    assert.equal(fs.statSync(path.join(w.dir, 'title.png')).size, 2097152);
  } finally { rmw(w); }
  // (c) movePng 不依賴 rename
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-shotu-m-'));
  try {
    const src = path.join(d, 'src.png');
    const dest = path.join(d, 'sub', 'deep', 'dest.png');
    fs.writeFileSync(src, 'PNGDATA');
    const fsImpl = { ...fs, existsSync: fs.existsSync, mkdirSync: fs.mkdirSync, copyFileSync: fs.copyFileSync, rmSync: fs.rmSync, renameSync: () => { const e = new Error('EXDEV'); e.code = 'EXDEV'; throw e; } };
    const m = movePng(src, dest, fsImpl);
    assert.equal(m.ok, true);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'PNGDATA');
    assert.equal(fs.existsSync(src), false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  assert.ok(!/renameSync/.test(fs.readFileSync(CLI, 'utf8')));
});

test('AC6.3 截圖失敗只重試一次、重試前 focus 失敗與寫檔失敗都只記這張失敗', () => {
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: ['s1', 's2', 's3', 's4', 's5'].map((name) => ({ name })) };
  const w = world(man, {
    'focus-window': [{ exit: 0 }, { exit: 0 }, { exit: 0 }, { exit: 0 }, { exit: 1 }],
    screenshot: [
      { exit: 1 }, { exit: 1 },
      { pngBytes: 2097153 }, { pngBytes: 2097153 },
      { writePng: false }, { pngBytes: 1024 },
      { pngBytes: 1024 },
      { exit: 1 },
    ],
  });
  try {
    const r = runShot(w);
    assert.equal(r.status, 1, outLines(r));
    const log = readLog(w);
    const seq = log.map((e) => e.argv[0]).filter((a) => a === 'screenshot' || a === 'focus-window');
    assert.deepEqual(seq, ['focus-window',
      'screenshot', 'focus-window', 'screenshot',
      'screenshot', 'focus-window', 'screenshot',
      'screenshot', 'focus-window', 'screenshot',
      'screenshot',
      'screenshot', 'focus-window']);
    assert.equal(shotsOf(log).length, 8);
    const out = r.stdout;
    assert.match(out, /\[失敗\] s1.*screenshot 結束碼 1/);
    assert.match(out, /\[失敗\] s2.*超過 2 MB（2097153 位元組）/);
    assert.equal(fs.existsSync(path.join(w.dir, 's2.png')), false);
    assert.match(out, /\[成功\] s3/);
    assert.match(out, /\[成功\] s4/);
    assert.match(out, /\[失敗\] s5.*focus-window 結束碼 1/);
    assert.match(out, /成功 2、失敗 3、未拍 0/);
  } finally { rmw(w); }
  // 寫檔失敗：title.png 是資料夾
  const w2 = world({ scene: 'Assets/Scenes/Main.unity', play: false, shots: [{ name: 'title' }] });
  try {
    fs.mkdirSync(path.join(w2.dir, 'title.png'), { recursive: true });
    const r = runShot(w2);
    assert.equal(r.status, 1, outLines(r));
    assert.match(r.stdout, /\[失敗\] title.*無法寫入 title\.png/);
    assert.ok(!/執行中例外/.test(outLines(r)));
    assert.equal(shotsOf(readLog(w2)).length, 1, '寫檔失敗不重試');
  } finally { rmw(w2); }
});

test('AC6.4 腳本失敗不重試不拍照、stderr 警告不算失敗', () => {
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: [
    { name: 's1', steps: [{ script: { codeFile: 'Open.cs' } }, { waitSec: 5 }] },
    { name: 's2', steps: [{ script: { codeFile: 'Open.cs' } }] },
    { name: 's3', steps: [{ script: { codeFile: 'Open.cs' } }] },
  ] };
  const w = world(man, { 'execute-dynamic-code': [
    { exit: 1 },
    { exit: 0, stdout: '{"Success":false,"ErrorMessage":"boom"}' },
    { exit: 0, stderr: 'warning CS0168' },
  ] });
  try {
    fs.writeFileSync(path.join(w.shots, 'Open.cs'), 'return 1;');
    const t0 = Date.now();
    const r = runShot(w);
    const ms = Date.now() - t0;
    assert.equal(r.status, 1, outLines(r));
    const log = readLog(w);
    assert.equal(log.filter((e) => e.q === 'execute-dynamic-code').length, 3, '每張 script 各 1 次');
    assert.equal(shotsOf(log).length, 1, '只有 s3 拍照');
    assert.match(r.stdout, /\[失敗\] s1：script Open\.cs 失敗：/);
    assert.match(r.stdout, /\[失敗\] s2：script Open\.cs 失敗：.*boom/);
    assert.match(r.stdout, /\[成功\] s3/);
    assert.ok(ms < 5000 && fs.existsSync(path.join(w.dir, 's3.png')) && !fs.existsSync(path.join(w.dir, 's1.png')));
  } finally { rmw(w); }
});

// ── CC-109：編譯錯誤細節、相同 log 訊息被 Console Collapse 合併 ──
test('CC-109a script 編譯失敗時報告轉印 CompilationErrors 的行列、錯誤碼與訊息，超過 5 筆只列前 5 筆', () => {
  const ce = (n) => Array.from({ length: n }, (_, i) => ({ Message: `CS0103: The name 'v${i + 1}' does not exist in the current context`, Line: i + 8, Column: 3, ErrorCode: 'CS0103', Hint: '', Suggestions: [] }));
  const fail = (errors) => JSON.stringify({ Success: false, Result: '', ErrorMessage: 'Compilation error occurred', CompilationErrors: errors });
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: [
    { name: 'c1', steps: [{ script: { codeFile: 'Open.cs' } }] },
    { name: 'c2', steps: [{ script: { codeFile: 'Open.cs' } }] },
    { name: 'c3', steps: [{ script: { codeFile: 'Open.cs' } }] },
  ] };
  const w = world(man, { 'execute-dynamic-code': [
    { exit: 1, stdout: fail([{ Message: "CS0266: Cannot implicitly convert type 'int' to 'ulong'.", Line: 8, Column: 72, ErrorCode: 'CS0266' }]) },
    { exit: 0, stdout: fail([{ Message: 'Missing semicolon', Line: 2, Column: 5, ErrorCode: 'CS1002' }]) },
    { exit: 1, stdout: fail(ce(7)) },
  ] });
  try {
    fs.writeFileSync(path.join(w.shots, 'Open.cs'), 'return 1;');
    const r = runShot(w);
    assert.equal(r.status, 1, outLines(r));
    const line = (n) => r.stdout.split('\n').find((l) => l.startsWith(`[失敗] ${n}：`)) || '';
    assert.match(line('c1'), /script Open\.cs 失敗：Compilation error occurred：L8:72 CS0266: Cannot implicitly convert type 'int' to 'ulong'\./);
    assert.match(line('c2'), /Compilation error occurred：L2:5 CS1002: Missing semicolon/, '訊息沒帶錯誤碼時補上');
    const c3 = line('c3');
    for (let i = 1; i <= 5; i++) assert.ok(c3.includes(`'v${i}'`), `列出第 ${i} 筆`);
    assert.ok(!c3.includes("'v6'"), '第 6 筆不列');
    assert.match(c3, /另 2 筆/);
    assert.equal(shotsOf(readLog(w)).length, 0, '編譯失敗不拍照');
  } finally { rmw(w); }
});

test('CC-109b 開頭已有相符舊 log 時逾時訊息提示 Console Collapse，沒有舊 log 時不提示', () => {
  // 第 1 張：基準 0 → 1 成立；第 2 張：基準 1，Collapse 合併後一直是 1 → 逾時；第 3 張：基準 0 一直 0 → 逾時
  const wl = (text) => ({ waitLog: { text, timeoutSec: 2 } });
  const man = waitMan([{ name: 'a', steps: [wl('READY')] }, { name: 'b', steps: [wl('READY')] }, { name: 'c', steps: [wl('OTHER')] }]);
  const logs = [{ logCount: 0 }, { logCount: 1 }, ...Array.from({ length: 4 }, () => ({ logCount: 1 }))];
  const w = world(man, { 'get-logs': [...logs, ...Array.from({ length: 6 }, () => ({ logCount: 0 }))] });
  try {
    const r = runShot(w);
    assert.equal(r.status, 1, outLines(r));
    const line = (n) => r.stdout.split('\n').find((l) => l.startsWith(`[${n === 'a' ? '成功' : '失敗'}] ${n}`)) || '';
    assert.ok(line('a'), outLines(r));
    assert.match(line('b'), /等待 log「READY」逾時（2 秒）.*Collapse/);
    assert.match(line('c'), /等待 log「OTHER」逾時（2 秒）/);
    assert.doesNotMatch(line('c'), /Collapse/);
  } finally { rmw(w); }
});

// ── T-030 S5：報告、全域失敗、開頭／收尾 Stop 與中斷 ──
const labels = (w) => readLog(w).map(label);
const lastLabel = (w) => labels(w).slice(-1)[0];

test('AC8.1 全部成功時逐張列路徑並以 0 結束', () => {
  const w = world({ scene: 'Assets/Scenes/Main.unity', play: false, shots: [{ name: 'a' }, { name: 'b' }] });
  try {
    assert.equal(fs.existsSync(w.dir), false);
    const r = runShot(w);
    assert.equal(r.status, 0, outLines(r));
    const lines = r.stdout.split('\n').filter(Boolean);
    assert.deepEqual(lines, ['[成功] a → docs/specs/T-9_evidence/a.png', '[成功] b → docs/specs/T-9_evidence/b.png', '總計：成功 2、失敗 0、未拍 0']);
    assert.ok(!/覆寫/.test(r.stdout));
  } finally { rmw(w); }
});

test('AC8.2 開頭與收尾都退出 Play、Stop 失敗與中斷的處理', async () => {
  const shots2 = [{ name: 'a' }, { name: 'b' }];
  const man = (shots = shots2) => ({ scene: 'Assets/Scenes/Main.unity', play: true, shots });
  // (a) 全部成功
  let w = world(man());
  try {
    const r = runShot(w);
    assert.equal(r.status, 0, outLines(r));
    assert.equal(lastLabel(w), 'control-play-mode Stop');
    assert.equal(labels(w)[0], 'control-play-mode Stop', '開頭 Stop 在 focus-window 之前');
  } finally { rmw(w); }
  // (b) 第 1 張 script 失敗
  w = world(man([{ name: 'a', steps: [{ script: { codeFile: 'Open.cs' } }] }, { name: 'b' }]), { 'execute-dynamic-code': [{ exit: 1 }] });
  try {
    fs.writeFileSync(path.join(w.shots, 'Open.cs'), 'return 1;');
    const r = runShot(w);
    assert.equal(r.status, 1, outLines(r));
    assert.match(r.stdout, /\[失敗\] a：/);
    assert.equal(lastLabel(w), 'control-play-mode Stop');
  } finally { rmw(w); }
  // (c) 掃描時拋例外
  w = world(man(), { screenshot: [{ replaceOutDirWithFile: true }] });
  try {
    const r = runShot(w);
    assert.equal(r.status, 1, outLines(r));
    const lines = r.stdout.split('\n');
    assert.match(lines[0], /^全域失敗：執行中例外：.+/);
    assert.match(lines[0], /ENOTDIR|not a directory|scandir|readdir/i);
    assert.match(r.stdout, /\[未拍\] a：/);
    assert.equal(lastLabel(w), 'control-play-mode Stop');
  } finally { rmw(w); }
  // (d) 開頭 Stop 失敗
  w = world(man(), { 'control-play-mode:Stop': [{ exit: 1 }] });
  try {
    const r = runShot(w);
    assert.equal(r.status, 0, outLines(r));
    assert.match(r.stderr, /開頭退出 Play 失敗（已略過）/);
    assert.equal(lastLabel(w), 'control-play-mode Stop');
  } finally { rmw(w); }
  // (e) finally Stop 失敗
  w = world(man(), { 'control-play-mode:Stop': [{ exit: 0 }, { exit: 1 }] });
  try {
    const r = runShot(w);
    assert.equal(r.status, 1, outLines(r));
    const lines = r.stdout.split('\n').filter(Boolean);
    assert.match(lines[lines.length - 2], /^退出 Play 失敗：/);
    assert.match(lines[lines.length - 1], /^總計：/);
    assert.equal(lastLabel(w), 'control-play-mode Stop');
  } finally { rmw(w); }
  // (f) 非 win32：SIGTERM 中斷
  if (!WIN) {
    w = world(man([{ name: 'a', steps: [{ waitSec: 5 }] }]));
    try {
      const env = cleanEnv({ ULOOP_BIN: FAKE, FAKE_ULOOP_SCENARIO: w.scen, FAKE_ULOOP_LOG: w.log });
      const { spawn } = await import('node:child_process');
      const child = spawn(process.execPath, [CLI, 'T-9', w.manifestFile], { cwd: w.repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let err = ''; child.stderr.on('data', (d) => { err += d; });
      const done = new Promise((res) => child.on('close', (code) => res(code)));
      const t0 = Date.now();
      while (!labels(w).includes('control-play-mode Play')) {
        if (Date.now() - t0 > 20000) { child.kill('SIGKILL'); assert.fail('等不到 Play'); }
        await new Promise((r) => setTimeout(r, 50));
      }
      const t1 = Date.now();
      child.kill('SIGTERM');
      const code = await done;
      assert.equal(code, 1, err);
      assert.ok(Date.now() - t1 < 5000);
      assert.match(err, /已中斷/);
      assert.equal(lastLabel(w), 'control-play-mode Stop');
    } finally { rmw(w); }
  }
});

test('AC4.2 前置、開場景、進 Play 失敗或逾時時全部標未拍並退出 Play', () => {
  const man = { scene: 'Assets/Scenes/Main.unity', play: true, shots: [{ name: 'a' }, { name: 'b' }] };
  const cases = [
    ['a', { openScene: [{ exit: 1, stdout: '場景有未儲存的修改：Main' }] }, {}, [/^全域失敗：開場景失敗：/, /場景有未儲存的修改/]],
    ['b', { 'control-play-mode:Play': [{ exit: 1 }] }, {}, [/全域失敗：進 Play 失敗/]],
    ['c', { 'focus-window': [{ exit: 1 }] }, {}, [/全域失敗：前置失敗：focus-window 失敗/]],
    ['d', { openScene: [{ sleepMs: 3000 }] }, { SHOT_UNITY_CALL_TIMEOUT_SEC: '1' }, [/全域失敗：開場景失敗/, /逾時/]],
  ];
  for (const [k, scen, env, res] of cases) {
    const w = world(man, scen);
    try {
      const r = runShot(w, env);
      assert.equal(r.status, 1, `${k} ${outLines(r)}`);
      const lines = r.stdout.split('\n').filter(Boolean);
      for (const re of res) assert.match(lines[0], re, k);
      assert.match(r.stdout, /\[未拍\] a：/);
      assert.match(r.stdout, /\[未拍\] b：/);
      assert.match(lines[lines.length - 1], /^總計：成功 0、失敗 0、未拍 2$/);
      const log = readLog(w);
      assert.equal(log.filter((e) => e.argv[0] === 'screenshot').length, 0, k);
      assert.equal(log.filter((e) => e.q === 'execute-dynamic-code').length, 0, k);
      if (k === 'c') assert.equal(log.filter((e) => e.q === 'openScene').length, 0, k);
      assert.equal(lastLabel(w), 'control-play-mode Stop', k);
    } finally { rmw(w); }
  }
});

test('AC8.3 原型確認報告可讀性（報告原文存 docs/specs/T-030_evidence/AC8.3-report.txt）', { skip: noFile('docs/specs/T-030_evidence') }, () => {
  const man = { scene: 'Assets/Scenes/Main.unity', play: false, shots: [
    { name: 'title' },
    { name: 'big' },
    { name: 'popup', steps: [{ waitLog: { text: 'Popup ready', timeoutSec: 1 } }] },
  ] };
  const w = world(man, { screenshot: [{ pngBytes: 2048 }, { pngBytes: 2097153 }, { pngBytes: 2097153 }] });
  try {
    const d30 = path.join(w.repo, 'docs', 'specs', 'T-030_evidence');
    fs.mkdirSync(d30, { recursive: true });
    fs.writeFileSync(path.join(d30, 'title.png'), 'old');
    const env = cleanEnv({ ULOOP_BIN: FAKE, FAKE_ULOOP_SCENARIO: w.scen, FAKE_ULOOP_LOG: w.log });
    const r = spawnSync(process.execPath, [CLI, 'T-030', w.manifestFile], { cwd: w.repo, encoding: 'utf8', env, timeout: 60000 });
    assert.equal(r.status, 1, outLines(r));
    assert.match(r.stdout, /\[成功\] title → docs\/specs\/T-030_evidence\/title\.png（覆寫）/);
    assert.match(r.stdout, /\[失敗\] big：超過 2 MB/);
    assert.match(r.stdout, /\[失敗\] popup：等待 log「Popup ready」逾時/);
    assert.match(r.stdout, /總計：成功 1、失敗 2、未拍 0\n$/);
    fs.writeFileSync(path.join(REPO, 'docs', 'specs', 'T-030_evidence', 'AC8.3-report.txt'), r.stdout);
  } finally { rmw(w); }
});

test('AC14.2 第 8 條 invariant 列入拍照執行器、版號不變', () => {
  const rd = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
  const m = JSON.parse(rd('features/spec/module.json'));
  const inv = m.invariants[7];
  assert.ok(inv.includes('shot-unity-cli'), '第 8 條含 shot-unity-cli');
  assert.ok(inv.includes('拍照清單 JSON 與操作 UI 的 .cs 算資料'), '第 8 條含固定字樣');
  const decls = loadDecls();
  assert.equal(syncError(decls, rd(FEATURES_MD)), null, 'features.md 已重產');
  assert.ok(rd(FEATURES_MD).includes('拍照清單 JSON 與操作 UI 的 .cs 算資料'));
  assert.ok(['1.9.0', '1.10.0'].includes(JSON.parse(rd('features/spec/plugin.json')).version)); // T-039 S5 升 1.9.0；依據 T-042 AC9.2 放寬為 1.9.0 或 1.10.0
});

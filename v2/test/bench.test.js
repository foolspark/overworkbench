// T-034 S1：基準量測工具的純邏輯（tools/bench-lib.mjs、tools/bench-probe.js）
// 只測解析、取樣、輸出格式與遮蔽；不起 Electron、不跑 npm test（會遞迴）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { parseBootResult, buildBootSpawn, sumTreeRss, summarizeSamples, sampleMemory, formatReport, pickConcurrency, composeTestResult, machineInfo, runTestMeasure } from '../../tools/bench-lib.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const MB = 1048576;

test('AC1.1 parseBootResult 換算三個時點，buildBootSpawn 用拋棄式 CC_HOME、獨立 user-data-dir 與 bench-probe', async () => {
  const spawnAt = 1_700_000_000_000;
  const whenReadyAt = spawnAt + 800;
  const convAt = spawnAt + 2500; // main.js 的 __ccConvlistAt 是 timeOrigin+performance.now()＝epoch
  const text = `url=http://127.0.0.1:1 pty=false\nerrors=0\n\nprobe=${JSON.stringify({ __ccConvlistAt: convAt, nowEpoch: spawnAt + 9000, timeOrigin: spawnAt + 300 })}\n`
    + `boot=${JSON.stringify({ whenReadyAt, bootTimings: { listen: 5, total: 120 } })}\n`;
  assert.deepEqual(parseBootResult(text, spawnAt), { whenReadyMs: 800, listenMs: 920, convlistMs: 2500, reason: '' });
  // 若值是 performance.now() 形狀（遠小於 epoch），用 timeOrigin 換算
  const t2 = text.replace(String(convAt), '2200');
  assert.equal(parseBootResult(t2, spawnAt).convlistMs, 300 + 2200);

  const home = path.join('C:', 'Users', 'Alice');
  const tmpRoot = path.join(REPO, '.git', 'cc-tmp', 'fake-bench-root');
  const sp = buildBootSpawn({ tmpRoot, repo: REPO });
  assert.ok(sp.cmd && typeof sp.cmd === 'string');
  assert.ok(sp.args.some((a) => /electron[\\/]main\.js$/.test(a)));
  const udd = sp.args.find((a) => a.startsWith('--user-data-dir='));
  assert.ok(udd && path.resolve(udd.slice('--user-data-dir='.length)).startsWith(path.resolve(tmpRoot)));
  const e = sp.env;
  assert.equal(e.CC_BOOT_TEST, '1');
  assert.ok(path.resolve(e.CC_BOOT_RESULT).startsWith(path.resolve(tmpRoot)));
  assert.ok(e.CC_NO_FIRST_RUN && e.CC_NO_UPDATE_CHECK);
  assert.equal(path.resolve(e.CC_BOOT_PROBE), path.join(REPO, 'tools', 'bench-probe.js'));
  assert.ok(path.resolve(e.CC_HOME).startsWith(path.resolve(tmpRoot)));
  assert.notEqual(path.resolve(e.CC_HOME), path.resolve(home, '.claude'));
  assert.notEqual(path.resolve(e.CC_HOME), path.resolve(process.env.HOME || process.env.USERPROFILE || '', '.claude'));

  const probe = (await import('../../tools/bench-probe.js')).default;
  assert.match(probe, /__ccConvlistAt/);
  assert.match(probe, /timeOrigin/);
  assert.doesNotMatch(probe, /\.click\(/);
  for (const f of ['bench.mjs', 'bench-lib.mjs']) {
    const p = path.join(REPO, 'tools', f);
    if (!fs.existsSync(p)) continue; // bench.mjs 由後面的切片補上
    assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /(writeFile|rename|unlink)\w*\([^)]*electron/i, `${f} 不寫 electron/`);
  }
  const main = read('electron', 'main.js');
  for (const k of ['CC_BOOT_PROBE', 'CC_BOOT_RESULT', 'boot=']) assert.ok(main.includes(k), k);
});

test('AC2.1 sumTreeRss 只加總行程樹，sampleMemory 取樣到子行程結束為止', async () => {
  const list = [
    { pid: 10, ppid: 1, ws: 100 }, { pid: 11, ppid: 10, ws: 20 }, { pid: 12, ppid: 11, ws: 3 },
    { pid: 99, ppid: 1, ws: 5000 }, // 無關
  ];
  assert.equal(sumTreeRss(list, 10), 123);
  assert.equal(sumTreeRss(list, 99), 5000);
  assert.deepEqual(summarizeSamples([100, 300, 200, 210, 190]), { peakMB: 300, stableMB: 200, samples: 5 });
  assert.deepEqual(summarizeSamples([100, 50]), { peakMB: 100, stableMB: 75, samples: 2 });

  const seq = [100, 300, 200, 210, 190, 999, 999];
  let calls = 0, exit;
  const exited = new Promise((r) => { exit = r; });
  const sleeps = [];
  const listProcs = async () => {
    const mb = seq[calls++];
    if (calls === 5) exit();
    return [{ pid: 10, ppid: 1, ws: mb * MB }, { pid: 77, ppid: 1, ws: 8000 * MB }];
  };
  const mem = await sampleMemory({ platform: 'win32', rootPid: 10, listProcs, exited, sleep: async (ms) => { sleeps.push(ms); }, intervalMs: 500 });
  assert.deepEqual(mem, { na: false, peakMB: 300, stableMB: 200, samples: 5 });
  assert.equal(calls, 5, '結束後不再取樣');
  assert.ok(sleeps.length >= 4 && sleeps.every((x) => x === 500));
});

test('AC2.2 非 Windows 或取樣失敗時記憶體回 n/a 不拖垮量測', async () => {
  const exited = new Promise(() => {});
  const lin = await sampleMemory({ platform: 'linux', rootPid: 1, listProcs: async () => [], exited, sleep: async () => {} });
  assert.equal(lin.na, true);
  assert.ok(lin.reason);
  const boom = await sampleMemory({ platform: 'win32', rootPid: 1, listProcs: async () => { throw new Error('ps 壞了'); }, exited, sleep: async () => {} });
  assert.equal(boom.na, true);
  assert.match(boom.reason, /ps 壞了/);
  const slow = await sampleMemory({ platform: 'win32', rootPid: 1, listProcs: () => new Promise(() => {}), exited, sleep: async () => {}, sampleTimeoutMs: 20 });
  assert.equal(slow.na, true);
  assert.match(slow.reason, /逾時/);
  const result = { schema: 'bench/1', mode: 'electron', machine: {}, boot: { whenReadyMs: 1, listenMs: 2, convlistMs: 3, fallbackReason: '' }, memory: boom, test: null, runs: { requested: 1, failed: 0, raw: [] } };
  const out = formatReport(result, { home: 'C:\\Users\\Alice', host: 'BOX' });
  assert.equal(JSON.parse(out.json).memory.na, true);
  assert.match(out.text, /ms/);
});

test('AC4.1 formatReport 固定欄位，遞迴遮蔽各種寫法的家目錄與電腦名稱', () => {
  const home = 'C:\\Users\\Alice', host = 'DESKTOP-Qx7';
  const result = {
    runs: { requested: 1, failed: 0, raw: [{ err: 'open C:\\Users\\Alice\\x.txt', n: [{ p: 'C:/Users/Alice/y' }, 'c:\\users\\alice\\z', 'host desktop-QX7 ok'] }] },
    test: { wallMs: 1000, peakMB: 512.5, exitCode: 0 },
    memory: { na: false, stableMB: 300.1, peakMB: 350.2, samples: 16 },
    boot: { whenReadyMs: 800, listenMs: 920, convlistMs: 2500, fallbackReason: 'cwd C:\\Users\\Alice' },
    machine: { electron: '42.4.0', node: 'v22', totalmemMB: 16000, freememMB: 8000, cpus: 8, platform: 'win32' },
    mode: 'electron', schema: 'bench/1',
  };
  const { json, text } = formatReport(result, { home, host });
  const o = JSON.parse(json);
  assert.deepEqual(Object.keys(o), ['schema', 'mode', 'machine', 'boot', 'memory', 'test', 'runs']);
  assert.equal(o.schema, 'bench/1');
  assert.deepEqual(Object.keys(o.machine), ['platform', 'cpus', 'freememMB', 'totalmemMB', 'node', 'electron']);
  for (const s of [json, text]) {
    assert.doesNotMatch(s, /alice/i);
    assert.doesNotMatch(s, /desktop-qx7/i);
  }
  assert.equal(o.runs.raw[0].err, 'open <HOME>\\x.txt');
  assert.equal(o.runs.raw[0].n[0].p, '<HOME>/y');
  assert.equal(o.runs.raw[0].n[1], '<HOME>\\z');
  assert.equal(o.runs.raw[0].n[2], 'host <HOST> ok');
  assert.equal(o.boot.fallbackReason, 'cwd <HOME>');
  assert.ok(text.includes('<HOME>'));
  const lines = text.split('\n').filter(Boolean);
  assert.ok(lines.some((l) => /whenReady.*800 ms/.test(l)));
  assert.ok(lines.some((l) => /stable.*300\.1 MB/.test(l)));
  assert.ok(lines.every((l) => /ms|MB|=|:/.test(l)));
});

// ---- S2 ----
const base4 = { test: { concurrency: 4 } };

test('AC3.1 pickConcurrency 依 cli、baseline、auto 決定平行數，且 bench 不掛進 npm test', () => {
  const cases = [
    [{ argv: ['--concurrency=3'], baseline: null, auto: 6 }, { n: 3, source: 'cli' }],
    [{ argv: ['--baseline=b.json'], baseline: base4, auto: 6 }, { n: 4, source: 'baseline' }],
    [{ argv: [], baseline: null, auto: 5 }, { n: 5, source: 'auto' }],
    [{ argv: ['--concurrency=4', '--baseline=b.json'], baseline: base4, auto: 6 }, { n: 4, source: 'cli' }],
  ];
  for (const [input, want] of cases) {
    const got = pickConcurrency(input);
    assert.deepEqual({ n: got.n, source: got.source }, want);
    assert.equal(got.comparable, true);
    assert.equal(got.comparableReason, '');
    const t = composeTestResult({ wallMs: 1, peakMB: 2, exitCode: 0 }, got);
    assert.equal(t.concurrency, got.n);
    assert.equal(t.concurrencySource, got.source);
  }
  assert.throws(() => pickConcurrency({ argv: ['--concurrency=abc'], auto: 4 }), /concurrency/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.scripts.bench);
  assert.equal(pkg.scripts.test, 'node tools/test.mjs');
  const importsBench = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"][^'"]*\/bench\.mjs['"]/m;
  for (const f of fs.readdirSync(path.join(REPO, 'v2', 'test'))) {
    if (!/\.(js|mjs|cjs)$/.test(f)) continue;
    assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'v2', 'test', f), 'utf8'), importsBench, `${f} 不可 import bench.mjs`);
  }
});

function fakeChild(pid, onSpawn) {
  const c = new EventEmitter();
  c.pid = pid;
  if (onSpawn) setTimeout(() => onSpawn(c), 5);
  return c;
}

test('AC3.2 平行數和基準不同時標 comparable false，npm test 子行程失敗如實回報且逾時收掉整棵樹', async () => {
  const a = pickConcurrency({ argv: [], baseline: base4, auto: 2 });
  assert.deepEqual({ n: a.n, source: a.source, comparable: a.comparable, r: a.comparableReason }, { n: 2, source: 'auto', comparable: false, r: '基準 4、本次 2' });
  const b = pickConcurrency({ argv: ['--concurrency=3'], baseline: base4, auto: 2 });
  assert.deepEqual({ n: b.n, source: b.source, comparable: b.comparable, r: b.comparableReason }, { n: 3, source: 'cli', comparable: false, r: '基準 4、本次 3' });
  for (const p of [a, b]) {
    const out = JSON.parse(formatReport({ mode: 'test', machine: machineInfo(os), test: composeTestResult({ exitCode: 0, valid: true }, p) }).json);
    assert.equal(out.test.comparable, false);
    assert.equal(typeof out.machine.cpus, 'number');
    assert.equal(typeof out.machine.freememMB, 'number');
  }

  const failed = await runTestMeasure({ spawn: () => fakeChild(11, (c) => c.emit('exit', 1)), killTree: async () => { assert.fail('不該收樹'); }, timeoutMs: 5000 });
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.timedOut, false);
  assert.equal(failed.valid, false);
  assert.equal(typeof failed.wallMs, 'number');

  const killed = [];
  const hung = await runTestMeasure({ spawn: () => fakeChild(22), killTree: async (pid) => { killed.push(pid); }, timeoutMs: 30, graceMs: 10 });
  assert.deepEqual(killed, [22]);
  assert.equal(hung.timedOut, true);
  assert.equal(hung.valid, false);

  const ok = await runTestMeasure({ spawn: () => fakeChild(33, (c) => c.emit('exit', 0)), killTree: async () => {}, timeoutMs: 5000, platform: 'win32', intervalMs: 5, listProcs: async () => [{ pid: 33, ppid: 1, ws: 100 * MB }] });
  assert.equal(ok.valid, true);
  assert.equal(ok.peakMB, 100);
  const nowin = await runTestMeasure({ spawn: () => fakeChild(44, (c) => c.emit('exit', 0)), killTree: async () => {}, timeoutMs: 5000, platform: 'linux', listProcs: async () => [] });
  assert.equal(nowin.peakMB, null);
  const boom = await runTestMeasure({ spawn: () => { throw new Error('ENOENT'); }, killTree: async () => {} });
  assert.equal(boom.valid, false);
});

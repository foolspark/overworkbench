// T-034 S1：基準量測工具的純邏輯（tools/bench-lib.mjs、tools/bench-probe.js）
// 只測解析、取樣、輸出格式與遮蔽；不起 Electron、不跑 npm test（會遞迴）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { parseBootResult, buildBootSpawn, sumTreeRss, summarizeSamples, sampleMemory, formatReport, pickConcurrency, composeTestResult, machineInfo, runTestMeasure, judgeFeasibility, compareToBaseline, latencyStats, testSpawnArgs, parsePhaseMs, judgeAgainstBefore } from '../../tools/bench-lib.mjs';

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

// ---- S3 ----
test('AC1.2 結果檔缺行或缺欄位時對應時點為 null 並帶原因', () => {
  const spawnAt = 1_700_000_000_000;
  const probeOk = `probe=${JSON.stringify({ __ccConvlistAt: spawnAt + 2500, nowEpoch: spawnAt + 9000, timeOrigin: spawnAt + 300 })}\n`;
  const bootOk = `boot=${JSON.stringify({ whenReadyAt: spawnAt + 800, bootTimings: { total: 120 } })}\n`;
  const head = 'url=http://127.0.0.1:1 pty=false\nerrors=0\n\n';
  // (a) 沒有 boot= 行
  const a = parseBootResult(head + probeOk, spawnAt);
  assert.equal(a.whenReadyMs, null);
  assert.equal(a.listenMs, null);
  assert.equal(a.convlistMs, 2500);
  assert.ok(typeof a.reason === 'string' && a.reason.length > 0);
  // (b) boot= 有、缺 bootTimings.total
  for (const boot of [{ whenReadyAt: spawnAt + 800, bootTimings: { listen: 5 } }, { whenReadyAt: spawnAt + 800 }, { whenReadyAt: spawnAt + 800, bootTimings: null }]) {
    const b = parseBootResult(head + probeOk + `boot=${JSON.stringify(boot)}\n`, spawnAt);
    assert.equal(b.listenMs, null);
    assert.equal(b.whenReadyMs, 800);
    assert.equal(b.convlistMs, 2500);
    assert.ok(b.reason.length > 0);
  }
  // (c) probe= 的 JSON 壞掉或缺 __ccConvlistAt
  for (const probeLine of ['probe={not json\n', `probe=${JSON.stringify({ nowEpoch: 1, timeOrigin: 2 })}\n`, 'probe=null\n', '']) {
    const c = parseBootResult(head + probeLine + bootOk, spawnAt);
    assert.equal(c.convlistMs, null);
    assert.equal(c.whenReadyMs, 800);
    assert.equal(c.listenMs, 920);
    assert.ok(c.reason.length > 0);
  }
  // 完全空、null 也不拋錯
  for (const t of ['', null, undefined]) {
    const z = parseBootResult(t, spawnAt);
    assert.deepEqual([z.whenReadyMs, z.listenMs, z.convlistMs], [null, null, null]);
    assert.ok(z.reason.length > 0);
  }
});

test('AC4.3 Electron 起不來時退回只量 start()，部分失敗時中位數略過 null', async () => {
  const lib = await import('../../tools/bench-lib.mjs');
  assert.equal(typeof lib.measureBoot, 'function', 'bench-lib 匯出 measureBoot');
  assert.equal(typeof lib.median, 'function', 'bench-lib 匯出 median');
  assert.equal(typeof lib.summarizeRuns, 'function', 'bench-lib 匯出 summarizeRuns');
  // 情境一：launch 拋錯／逾時沒寫出結果檔／寫不出結果
  let shut = 0;
  const startServer = async () => ({ bootTimings: { migrate: 1, listen: 5, total: 321 }, shutdown: async () => { shut++; } });
  const launches = [
    async () => { throw new Error('spawn electron ENOENT'); },
    () => new Promise(() => {}), // 永遠不回：probe 逾時
    async () => ({ text: null, spawnAt: Date.now(), memory: { na: true, reason: 'x' } }), // 結束了但沒寫結果檔
  ];
  for (const launch of launches) {
    const t0 = Date.now();
    const r = await lib.measureBoot({ launch, startServer, probeTimeoutMs: 50 });
    assert.ok(Date.now() - t0 < 3000, '流程在逾時內結束');
    assert.equal(r.mode, 'server-only');
    assert.equal(r.boot.listenMs, 321);
    assert.equal(r.boot.whenReadyMs, null);
    assert.equal(r.boot.convlistMs, null);
    assert.ok(typeof r.boot.fallbackReason === 'string' && r.boot.fallbackReason.length > 0);
    assert.ok(r.memory && typeof r.memory.na === 'boolean');
  }
  assert.equal(shut, 3, '每次退化都關掉 start() 起的 server');
  // 逾時要通知 launch 收掉子行程
  let aborted = false;
  await lib.measureBoot({ launch: ({ signal }) => { signal.addEventListener('abort', () => { aborted = true; }); return new Promise(() => {}); }, startServer, probeTimeoutMs: 30 });
  assert.ok(aborted, '逾時時 abort launch');
  // start() 也失敗：不拋錯，listenMs null、原因帶兩段
  const both = await lib.measureBoot({ launch: async () => { throw new Error('e1'); }, startServer: async () => { throw new Error('e2'); }, probeTimeoutMs: 30 });
  assert.equal(both.mode, 'server-only');
  assert.equal(both.boot.listenMs, null);
  assert.match(both.boot.fallbackReason, /e1/);
  assert.match(both.boot.fallbackReason, /e2/);
  // 正常：mode electron、fallbackReason 空字串
  const spawnAt = 1_700_000_000_000;
  const text = `probe=${JSON.stringify({ __ccConvlistAt: spawnAt + 2500, timeOrigin: spawnAt })}\nboot=${JSON.stringify({ whenReadyAt: spawnAt + 800, bootTimings: { total: 120 } })}\n`;
  const ok = await lib.measureBoot({ launch: async () => ({ text, spawnAt, memory: { na: false, stableMB: 300, peakMB: 350, samples: 16 } }), startServer: async () => assert.fail('不該起 server'), probeTimeoutMs: 1000 });
  assert.equal(ok.mode, 'electron');
  assert.deepEqual(ok.boot, { whenReadyMs: 800, listenMs: 920, convlistMs: 2500, fallbackReason: '' });
  assert.equal(ok.memory.stableMB, 300);

  // 情境二
  assert.equal(lib.median([300, 100, 200]), 200);
  assert.equal(lib.median([400, 100, 300, 200]), 250);
  assert.equal(lib.median([100, null, 300]), 200);
  assert.equal(lib.median([null, null]), null);
  const run = (w, s) => ({ mode: 'electron', boot: { whenReadyMs: w, listenMs: w + 100, convlistMs: w + 1000, fallbackReason: '' }, memory: { na: false, stableMB: s, peakMB: s + 50, samples: 16 }, test: null });
  const results = [run(800, 300), null, run(1000, 320)];
  const sum = lib.summarizeRuns(results);
  assert.equal(sum.runs.requested, 3);
  assert.equal(sum.runs.failed, 1);
  assert.equal(sum.runs.raw.length, 3);
  assert.equal(sum.runs.raw[1], null);
  assert.equal(sum.boot.whenReadyMs, 900);
  assert.equal(sum.boot.convlistMs, 1900);
  assert.equal(sum.memory.stableMB, 310);
  const out = JSON.parse(formatReport({ ...sum, machine: {} }).json);
  assert.deepEqual(out.runs, { requested: 3, failed: 1, raw: sum.runs.raw });
});

test('AC14.2 workflow 與 selftest 補 bench 指令、修正舊路徑且本機證據路徑豁免檢查', () => {
  const REPO_PATH = /^(?:v2|docs|tools|electron|bin|examples|\.github)\/[^\s<>*{}]+$|^(?:package\.json|README\.md|CLAUDE\.md|CONTEXT\.md)$/;
  const paths = (md) => [...new Set([...md.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].replace(/[:：].*$/, '').replace(/\/$/, '')).filter((s) => REPO_PATH.test(s)))];
  const wf = read('docs', 'AI', 'workflow.md');
  const st = read('docs', 'AI', 'selftest.md');
  assert.match(wf, /npm run bench/);
  assert.match(wf, /--baseline=docs\/specs\/T-034_evidence\/baseline\.json|--concurrency/, '下一期範例指令');
  assert.match(wf, /npm run bench -- [^\n`]*(--baseline=docs\/specs\/T-034_evidence\/baseline\.json|--concurrency=\d)/, '範例是完整指令');
  assert.doesNotMatch(st, /T-013_evidence/, 'selftest 不再引用 T-013_evidence');
  assert.match(st, /tools\/bench\.mjs/);
  for (const [name, md] of [['workflow.md', wf], ['selftest.md', st]]) {
    for (const p of paths(md)) {
      if (p.startsWith('docs/specs/')) continue; // 本機證據，CI checkout 沒有
      assert.ok(fs.existsSync(path.join(REPO, p)), `${name} 的 ${p} 存在`);
    }
  }
});

// ---- T-035 S4：原型量測與可行判定 ----
const goodMeasure = () => ({
  restartSurvival: { runs: 100, survived: 100, idSame: true, pidSame: true, replaySame: true },
  inputLatency: { inproc: { medianMs: 5, p95Ms: 20 }, host: { medianMs: 6, p95Ms: 25 } },
  sidebarFirstMs: 1000, stableMB: 400, totalStableMB: 400,
});
const goodBase = { stableMB: 400, sidebarFirstMs: 1000 };

test('AC1.2 judgeFeasibility 依 D14 硬／軟門檻判定且記憶體含主機', () => {
  const j = (mut, base = goodBase) => { const m = goodMeasure(); mut(m); return judgeFeasibility(m, base); };
  const r1 = j((m) => { m.inputLatency.host.p95Ms = 30; });
  assert.deepEqual(r1, { feasible: true, reasons: [], softWarnings: [] });
  const r2 = j((m) => { m.inputLatency.host.p95Ms = 30.1; });
  assert.equal(r2.feasible, false);
  assert.ok(r2.reasons.includes('latency'));
  const r3 = j((m) => { m.restartSurvival.survived = 99; });
  assert.equal(r3.feasible, false);
  assert.ok(r3.reasons.includes('survival'));
  const r4 = j((m) => { m.totalStableMB = goodBase.stableMB + 81; });
  assert.equal(r4.feasible, true);
  assert.ok(r4.softWarnings.includes('memory'));
  const r5 = j((m) => { m.stableMB = goodBase.stableMB - 50; m.totalStableMB = goodBase.stableMB + 81; });
  assert.ok(r5.softWarnings.includes('memory'), '記憶體看含主機的合計，不看同定義 stableMB');
  // 邊界與其他分支
  assert.deepEqual(j((m) => { m.totalStableMB = 480; }).softWarnings, [], '剛好 +80 不算超標');
  assert.deepEqual(j((m) => { m.sidebarFirstMs = 1301; }).softWarnings, ['sidebar']);
  for (const k of ['idSame', 'pidSame', 'replaySame']) assert.ok(j((m) => { m.restartSurvival[k] = false; }).reasons.includes('survival'), k);
  assert.ok(judgeFeasibility({}, goodBase).reasons.includes('survival'), '沒量到存活就不可行');
  assert.equal(judgeFeasibility(goodMeasure(), null).feasible, true, '沒有基準時只判硬門檻');
  // 真的基準檔形狀（memory.stableMB／boot.convlistMs）也認
  assert.deepEqual(judgeFeasibility(goodMeasure(), { memory: { stableMB: 300 }, boot: { convlistMs: 1000 } }).softWarnings, ['memory']);
});

test('AC1.2 latencyStats 用 nearest-rank 算中位數與 p95，空輸入回 null', () => {
  const s = latencyStats(Array.from({ length: 100 }, (_, i) => i + 1));
  assert.deepEqual(s, { medianMs: 50.5, p95Ms: 95 });
  assert.deepEqual(latencyStats([]), { medianMs: null, p95Ms: null });
  assert.deepEqual(latencyStats([3, NaN, 1]), { medianMs: 2, p95Ms: 3 });
});

test('AC21.3 基準無效的 npm test 項目不算差值，報告同時有同定義與含主機兩組記憶體數字', () => {
  const baseline = {
    boot: { whenReadyMs: 700, listenMs: 800, convlistMs: 1200, fallbackReason: '' },
    memory: { na: false, stableMB: 400, peakMB: 700, samples: 9 },
    test: { wallMs: 400000, peakMB: 1300, exitCode: 1, valid: false },
  };
  const current = {
    boot: { whenReadyMs: 710, listenMs: 790, convlistMs: 1250, fallbackReason: '' },
    memory: { na: false, stableMB: 410, peakMB: 720, samples: 9 },
    test: { wallMs: 390000, peakMB: 1400, exitCode: 0, valid: true },
    hostStableMB: 30, totalStableMB: 440,
  };
  const rows = compareToBaseline(current, baseline);
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  for (const r of rows) assert.deepEqual(Object.keys(r), ['key', 'base', 'now', 'delta', 'note']);
  for (const k of ['test.wallMs', 'test.peakMB']) {
    assert.equal(byKey[k].delta, null, k);
    assert.equal(byKey[k].note, 'baseline-invalid', k);
  }
  assert.equal(byKey['boot.listenMs'].delta, -10);
  assert.equal(byKey['boot.convlistMs'].delta, 50);
  assert.equal(byKey['memory.stableMB'].delta, 10);
  assert.equal(byKey['memory.peakMB'].delta, 20);
  assert.equal(byKey['totalStableMB'].base, 400);
  assert.equal(byKey['totalStableMB'].delta, 40, '含主機的合計對第 0 期同定義的 stableMB');
  for (const k of ['boot.whenReadyMs', 'boot.listenMs', 'memory.stableMB', 'totalStableMB']) assert.equal(byKey[k].delta, byKey[k].now - byKey[k].base, k);
  // 基準有效時 npm test 照算
  const ok = compareToBaseline(current, { ...baseline, test: { ...baseline.test, valid: true } });
  assert.equal(ok.find((r) => r.key === 'test.wallMs').delta, -10000);

  const out = JSON.parse(formatReport({ mode: 'electron', memory: { na: false, stableMB: 100, peakMB: 120, samples: 3 }, hostStableMB: 30, hostPeakMB: 35 }).json);
  assert.equal(out.memory.stableMB, 100, '同定義不含主機');
  assert.equal(out.hostStableMB, 30);
  assert.equal(out.totalStableMB, 130, '含主機');
  const txt = formatReport({ mode: 'electron', memory: { na: false, stableMB: 100, peakMB: 120, samples: 3 }, hostStableMB: 30 }).text;
  assert.match(txt, /memory stable: 100 MB/);
  assert.match(txt, /total stable \(with host\): 130 MB/);
  // 沒帶主機量測時輸出完全不變
  assert.deepEqual(Object.keys(JSON.parse(formatReport({ mode: 'electron' }).json)), ['schema', 'mode', 'machine', 'boot', 'memory', 'test', 'runs']);
});

// @lydell/node-pty 是選用依賴：量測子行程直接載入它，載不到時明確略過（可用時照常完整驗證）
const ptySkip = await import('@lydell/node-pty').then(() => false, () => 'node-pty 不可用（載入失敗），略過 PTY 主機原型量測');
test('AC1.1 原型量測輸出含主機 RSS、輸入延遲、重啟存活新鍵', { skip: ptySkip }, async () => {
  const { execFile } = await import('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bench-test-'));
  try {
    const outFile = path.join(root, 'out.json');
    const env = { ...process.env, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1', CC_BENCH_SKIP_BOOT: '1', CC_BENCH_SKIP_TEST: '1', CC_HOME: path.join(root, 'cc-home') };
    await new Promise((resolve, reject) => {
      execFile(process.execPath, [path.join(REPO, 'tools', 'bench.mjs'), '--ptyhost', '--samples=20', '--survival-runs=2', '--mem-samples=2', `--out=${outFile}`],
        { env, cwd: REPO, windowsHide: true, timeout: 150000 }, (err, so, se) => (err ? reject(new Error(`${err.message}\n${so}\n${se}`)) : resolve()));
    });
    const o = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(o.schema, 'bench/1');
    const keys = Object.keys(o);
    assert.deepEqual(keys.slice(0, 7), ['schema', 'mode', 'machine', 'boot', 'memory', 'test', 'runs'], '既有鍵序不變');
    assert.deepEqual(keys.slice(7), ['hostStableMB', 'hostPeakMB', 'totalStableMB', 'inputLatency', 'restartSurvival', 'forceKillSurvival']);
    for (const k of ['hostStableMB', 'hostPeakMB', 'totalStableMB']) assert.ok(Number.isFinite(o[k]), k);
    for (const side of ['inproc', 'host']) for (const k of ['medianMs', 'p95Ms']) assert.ok(Number.isFinite(o.inputLatency[side][k]), `${side}.${k}`);
    assert.deepEqual(Object.keys(o.restartSurvival), ['runs', 'survived', 'idSame', 'pidSame', 'replaySame']);
    assert.equal(o.restartSurvival.runs, 2);
    assert.ok(Number.isFinite(o.restartSurvival.survived));
    for (const k of ['idSame', 'pidSame', 'replaySame']) assert.equal(typeof o.restartSurvival[k], 'boolean', k);
    assert.equal(o.forceKillSurvival, null, 'AC1.3 人工補');
    assert.ok(fs.existsSync(outFile.replace(/\.json$/, '.txt')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC1.3 Electron 強制結束後主機存活實測紀錄或未實測標記', () => {
  // 無人值守：forceKillSurvival 保持 null，CLAUDE.md 寫待人工實測並指向 ISSUES.md
  const md = read('CLAUDE.md');
  assert.match(md, /cc web：重啟伺服器，對話保留；Electron：強制結束後主機是否存活，待人工實測（見 ISSUES\.md）/);
  const o = JSON.parse(formatReport({ mode: 'electron', hostStableMB: 1, forceKillSurvival: null }).json);
  assert.equal(o.forceKillSurvival, null);
  // 人工補值時照填
  const o2 = JSON.parse(formatReport({ mode: 'electron', hostStableMB: 1, forceKillSurvival: { survived: true } }).json);
  assert.deepEqual(o2.forceKillSurvival, { survived: true });
});

// ---- T-037 S14 ----
test('AC15.1 bench 照舊量全層並多列各層耗時欄', async () => {
  // 子行程參數：只有 tools/test.mjs 加 --concurrency=4，沒有 --tier
  const args = testSpawnArgs(REPO, 4);
  assert.deepEqual(args, [path.join(REPO, 'tools', 'test.mjs'), '--concurrency=4']);
  assert.ok(!args.some((a) => /--tier/.test(a)));
  assert.match(read('tools', 'bench.mjs'), /testSpawnArgs\(REPO, pick\.n\)/, 'bench.mjs 用同一個函式組參數');
  // 假 spawn：stdout 吐三行階段耗時
  const out = '# 階段 unit 1200ms\n# 階段 main 90000ms\n# 階段 loadSensitive 3400ms\n';
  const seen = [];
  const withOut = (pid, text) => () => {
    const c = fakeChild(pid, (x) => { x.stdout.emit('data', Buffer.from(text)); x.emit('exit', 0); });
    c.stdout = new EventEmitter();
    return c;
  };
  const m = await runTestMeasure({ spawn: withOut(55, out), onOutput: (t) => seen.push(t), killTree: async () => {}, timeoutMs: 5000 });
  assert.deepEqual(m.phaseMs, { unit: 1200, main: 90000, loadSensitive: 3400 });
  assert.equal(m.valid, true);
  assert.equal(m.exitCode, 0);
  assert.equal(typeof m.wallMs, 'number');
  assert.equal(seen.join(''), out);
  // 輸出裡沒出現的階段記 0；沒有 stdout 也不拋錯
  const part = await runTestMeasure({ spawn: withOut(56, '# 階段 main 7ms\n'), killTree: async () => {}, timeoutMs: 5000 });
  assert.deepEqual(part.phaseMs, { unit: 0, main: 7, loadSensitive: 0 });
  const none = await runTestMeasure({ spawn: () => fakeChild(57, (x) => x.emit('exit', 0)), killTree: async () => {}, timeoutMs: 5000 });
  assert.deepEqual(none.phaseMs, { unit: 0, main: 0, loadSensitive: 0 });
  assert.deepEqual(parsePhaseMs(out), m.phaseMs);
  // 結果物件多一欄 phaseMs，原欄位不變
  const t = composeTestResult(m, { n: 4, source: 'cli', comparable: true, comparableReason: '' });
  assert.deepEqual(t.phaseMs, m.phaseMs);
  assert.deepEqual({ w: typeof t.wallMs, c: t.concurrency, v: t.valid, p: 'peakMB' in t }, { w: 'number', c: 4, v: true, p: true });
});

test('AC15.4 達標判定函式在等於與 +10% 邊界與 invalid 時的結果', () => {
  const before = { ms: 100000, peak: 1000, valid: true };
  const v = (ms, peak, valid = true) => judgeAgainstBefore(before, { ms, peak, valid });
  assert.equal(v(100000, 1100).verdict, 'met');
  assert.equal(v(100001, 1000).verdict, 'unmet');
  assert.match(v(100001, 1000).text, /牆鐘劣於/);
  assert.equal(v(90000, 1101).verdict, 'unmet');
  assert.match(v(90000, 1101).text, /峰值記憶體超過/);
  assert.equal(v(90000, 900, false).verdict, 'invalid');
  assert.equal(judgeAgainstBefore({ ms: 1, peak: 1, valid: false }, { ms: 1, peak: 1, valid: true }).verdict, 'invalid');
  // bench.json 形狀也認得
  assert.equal(judgeAgainstBefore({ test: { wallMs: 100, peakMB: 10, valid: true } }, { test: { wallMs: 100, peakMB: 10, valid: true } }).verdict, 'met');
});

test('讀不到基準檔時錯誤訊息照樣遮蔽家目錄', async () => {
  const { execFile } = await import('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bench-redact-'));
  try {
    const missing = path.join(root, 'no-such-baseline.json');
    const env = { ...process.env, HOME: root, USERPROFILE: root, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1', CC_HOME: path.join(root, 'cc-home') };
    const r = await new Promise((resolve) => {
      execFile(process.execPath, [path.join(REPO, 'tools', 'bench.mjs'), `--baseline=${missing}`], { env, cwd: REPO, windowsHide: true, timeout: 30000 },
        (err, so, se) => resolve({ code: err ? err.code : 0, se }));
    });
    assert.equal(r.code, 2);
    assert.match(r.se, /讀不到基準檔/, '仍看得到原因');
    assert.match(r.se, /<HOME>/, '家目錄換成 <HOME>');
    assert.ok(!r.se.toLowerCase().includes(root.toLowerCase()), '輸出不含原始家目錄');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

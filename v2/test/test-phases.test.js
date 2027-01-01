// T-037 R11／R13：負載敏感名單、分階段依序執行、殘留檢查與中斷。全用假 spawn／假 findLeftovers，不送真的訊號。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { runPhases, allTests, EXCLUDED, TEST_DIR, phaseConcurrency, scheduleFiles } from '../../tools/test.mjs';
import { LAYERS, tierOf } from '../../tools/test-layers.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONC = { unit: 3, main: 4, loadSensitive: 2 };
const sens = (f) => Boolean(LAYERS[f]?.loadSensitive);
const filesOf = (args) => args.filter((a) => a.startsWith('v2/test/'));
const concOf = (args) => Number(args.find((a) => a.startsWith('--test-concurrency=')).split('=')[1]);

/** 假 spawn：記錄每次呼叫與開始、結束順序；exits 依序給每次的結束碼；hang 的呼叫索引不會自己結束 */
function fakeSpawn({ exits = [], hang = [] } = {}) {
  const calls = [];
  const spawn = (cmd, args, opt) => {
    const idx = calls.length;
    const c = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    const rec = { args, env: opt.env, start: calls.length ? calls.length : 0, killed: false, ended: false, child: c, idx };
    c.kill = () => { rec.killed = true; return true; };
    calls.push(rec);
    if (!hang.includes(idx)) {
      setTimeout(() => { rec.ended = true; c.emit('close', exits[idx] ?? 0, null); }, 5);
    }
    return c;
  };
  return { calls, spawn };
}

test('AC11.1 三階段依序執行不重疊且聯集為全部', async () => {
  const files = allTests(REPO);
  const order = [];
  const calls = [];
  const spawn = (cmd, args, opt) => {
    const c = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => true;
    // 開始時前一次必須已結束
    assert.equal(order.filter((x) => x.startsWith('start')).length, order.filter((x) => x.startsWith('end')).length, '前一階段還沒結束就開始下一階段');
    order.push(`start${calls.length}`);
    calls.push({ cmd, args, env: opt.env });
    const i = calls.length - 1;
    setTimeout(() => { order.push(`end${i}`); c.emit('close', 0, null); }, 5);
    return c;
  };
  const lines = [];
  const pass = ['--test-name-pattern=x'];
  const r = await runPhases({ files, layers: LAYERS, concurrency: CONC, pass, env: {}, isTTY: false, write: (s) => lines.push(s), spawn, findLeftovers: async () => [] });
  assert.equal(r.code, 0);
  assert.equal(r.outputs.length, 3);
  assert.equal(calls.length, 3);
  assert.deepEqual(order, ['start0', 'end0', 'start1', 'end1', 'start2', 'end2']);
  const [u, m, l] = calls.map((c) => filesOf(c.args));
  assert.ok(u.length && m.length && l.length);
  assert.ok(u.every((f) => tierOf(f) === 'unit' && !sens(f)));
  assert.ok(m.every((f) => tierOf(f) !== 'unit' && !sens(f)));
  assert.ok(l.every(sens));
  const all = [...u, ...m, ...l];
  assert.equal(new Set(all).size, all.length, '三次的檔案兩兩不相交');
  assert.deepEqual([...all].sort(), [...files].sort());
  assert.deepEqual(calls.map((c) => concOf(c.args)), [CONC.unit, CONC.main, CONC.loadSensitive]);
  const base = ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout', ...pass];
  for (const c of calls) {
    const rest = c.args.filter((a) => !a.startsWith('v2/test/') && !a.startsWith('--test-concurrency='));
    assert.deepEqual(rest, base);
    assert.ok(!c.args.some((a) => /timeout|retry|retries/i.test(a)));
  }
  assert.equal(lines.filter((s) => /^# 階段 (unit|main|loadSensitive) \d+ms$/m.test(s)).length, 3);
});

test('報表寫進檔案又跨多個階段時明確拒絕，不讓後一階段覆寫', async () => {
  const lines = [];
  const { calls, spawn } = fakeSpawn();
  const files = allTests(REPO);
  const pass = ['--test-reporter=junit', '--test-reporter-destination=result.xml'];
  const r = await runPhases({ files, layers: LAYERS, concurrency: CONC, pass, env: {}, isTTY: false, write: (s) => lines.push(s), spawn, findLeftovers: async () => [] });
  assert.notEqual(r.code, 0);
  assert.equal(calls.length, 0, '不啟動任何階段');
  assert.ok(lines.some((s) => /test-reporter-destination/.test(s)));
  // 只剩一個階段時照跑
  const one = await runPhases({ files: ['v2/test/spec-flow.test.js'], layers: LAYERS, concurrency: CONC, pass, env: {}, isTTY: false, write: () => {}, spawn, findLeftovers: async () => [] });
  assert.equal(one.code, 0);
  assert.equal(calls.length, 1);
});

test('AC11.1 空階段不啟動子行程也不印耗時行', async () => {
  const lines = [];
  const { calls, spawn } = fakeSpawn();
  const f = 'v2/test/spec-flow.test.js';
  const r = await runPhases({ files: [f], layers: LAYERS, concurrency: CONC, pass: [], env: {}, isTTY: false, write: (s) => lines.push(s), spawn, findLeftovers: async () => [] });
  assert.equal(calls.length, 1);
  assert.equal(r.outputs.length, 1);
  assert.deepEqual(filesOf(calls[0].args), [f]);
  assert.equal(concOf(calls[0].args), CONC.loadSensitive);
  const joined = lines.join('');
  assert.match(joined, /# 階段 loadSensitive \d+ms/);
  assert.doesNotMatch(joined, /# 階段 (unit|main) /);
});

test('AC11.2 階段失敗、殘留或中斷時整體非 0 且都做殘留檢查', async () => {
  // (a) unit 失敗＋main 後有殘留：三階段都跑，每階段後各查 1 次
  {
    const { calls, spawn } = fakeSpawn({ exits: [1, 0, 0] });
    let n = 0;
    const findLeftovers = async () => { n++; return n === 2 ? [{ pid: 99, cmd: 'x' }] : []; };
    const r = await runPhases({ files: allTests(REPO), layers: LAYERS, concurrency: CONC, pass: [], env: {}, isTTY: false, write: () => {}, spawn, findLeftovers });
    assert.equal(calls.length, 3);
    assert.equal(n, 3);
    assert.notEqual(r.code, 0);
    assert.equal(r.outputs.length, 3);
  }
  // (b) main 還在跑時中斷：kill、不啟動 loadSensitive、中斷後再查 1 次
  {
    const { calls, spawn } = fakeSpawn({ hang: [1] });
    let n = 0;
    const ac = new AbortController();
    const p = runPhases({ files: allTests(REPO), layers: LAYERS, concurrency: CONC, pass: [], env: {}, isTTY: false, write: () => {}, spawn, findLeftovers: async () => { n++; return []; }, signal: ac.signal });
    while (calls.length < 2) await new Promise((r) => setTimeout(r, 5));
    ac.abort();
    const r = await p;
    assert.equal(calls.length, 2);
    assert.equal(calls[1].killed, true);
    assert.equal(n, 2, 'unit 階段後 1 次＋中斷時 1 次');
    assert.notEqual(r.code, 0);
    assert.equal(r.outputs.length, 2, '不含 loadSensitive 階段');
  }
  // 已中斷的 signal：一個階段都不啟動
  {
    const { calls, spawn } = fakeSpawn();
    const ac = new AbortController();
    ac.abort();
    const r = await runPhases({ files: allTests(REPO), layers: LAYERS, concurrency: CONC, pass: [], env: {}, isTTY: false, write: () => {}, spawn, findLeftovers: async () => [], signal: ac.signal });
    assert.equal(calls.length, 0);
    assert.notEqual(r.code, 0);
  }
  const runner = fs.readFileSync(path.join(REPO, 'tools/test.mjs'), 'utf8');
  for (const s of ['CC_PTYHOST_TAG', 'ptyhost-leftovers.mjs', 'findLeftovers', '500', '5000']) assert.ok(runner.includes(s), s);
});

test('AC13.1 負載敏感名單檔案存在附原因出處且不在 EXCLUDED', () => {
  const marked = Object.entries(LAYERS).filter(([, e]) => e.loadSensitive).map(([f]) => f);
  const rebase = fs.readdirSync(path.join(REPO, TEST_DIR)).filter((f) => /^spec-rebase-.*\.test\.js$/.test(f)).map((f) => `${TEST_DIR}/${f}`);
  assert.ok(rebase.length >= 1);
  for (const f of [`${TEST_DIR}/spec-flow.test.js`, `${TEST_DIR}/remote.test.js`, `${TEST_DIR}/termshare.test.js`, ...rebase]) assert.ok(marked.includes(f), `${f} 要標 loadSensitive`);
  for (const f of marked) {
    const { why, src } = LAYERS[f].loadSensitive;
    assert.ok(fs.existsSync(path.join(REPO, f)), `${f} 不存在`);
    assert.ok(typeof why === 'string' && why.trim(), `${f} 缺 why`);
    assert.match(String(src), /^\S.*:\d+$/, `${f} 的 src 要是 <檔>:<行>`);
    assert.ok(!EXCLUDED.has(path.basename(f)), `${f} 在 EXCLUDED`);
  }
});

test('AC13.2 負載敏感檔只在低平行階段跑且不被略過', async () => {
  const sensFiles = allTests(REPO).filter(sens);
  assert.equal(tierOf('v2/test/spec-flow.test.js'), 'e2e');
  for (const sel of [allTests(REPO), allTests(REPO).filter((f) => tierOf(f) === 'e2e')]) {
    const { calls, spawn } = fakeSpawn();
    await runPhases({ files: sel, layers: LAYERS, concurrency: CONC, pass: [], env: {}, isTTY: false, write: () => {}, spawn, findLeftovers: async () => [] });
    const byPhase = calls.map((c) => filesOf(c.args));
    const lowIdx = calls.findIndex((c) => concOf(c.args) === CONC.loadSensitive && filesOf(c.args).includes('v2/test/spec-flow.test.js'));
    assert.ok(lowIdx >= 0, 'spec-flow 要在低平行階段執行');
    for (const f of sel.filter(sens)) {
      const where = byPhase.map((fs_, i) => (fs_.includes(f) ? i : -1)).filter((i) => i >= 0);
      assert.deepEqual(where, [lowIdx], `${f} 只該在 loadSensitive 階段出現一次`);
    }
  }
  assert.ok(sensFiles.length >= 4);
});

// ---- S13（R14）：平行數、慢檔先跑、逐檔耗時清單 ----
const GB = 1024 * 1024 * 1024;

test('AC14.1 各階段平行數規則與少 CPU、低記憶體、平行數 1 的下限', () => {
  const cases = [
    [{ cpu: 16, freeMem: 16 * GB }, { unit: 8, main: 4, loadSensitive: 2 }],
    [{ cpu: 2, freeMem: 16 * GB }, { unit: 2, main: 2, loadSensitive: 2 }],
    [{ cpu: 16, freeMem: 16 * GB, flag: 6 }, { unit: 6, main: 6, loadSensitive: 2 }],
    [{ cpu: 16, freeMem: 16 * GB, env: '1' }, { unit: 1, main: 1, loadSensitive: 1 }],
    [{ cpu: 16, freeMem: 1.5 * GB }, { unit: 1, main: 1, loadSensitive: 1 }],
    [{ cpu: 16, freeMem: 16 * GB, flag: 1 }, { unit: 1, main: 1, loadSensitive: 1 }],
  ];
  for (const [input, want] of cases) {
    const got = phaseConcurrency(input);
    assert.deepEqual(got, want, JSON.stringify(input));
    for (const v of Object.values(got)) assert.ok(Number.isInteger(v) && v >= 1);
  }
  // flag 優先於 env（沿用 533c7cb：--concurrency 先、環境變數次之）
  assert.equal(phaseConcurrency({ cpu: 16, freeMem: 16 * GB, flag: 3, env: '5' }).main, 3);
});

test('AC14.2 慢檔先跑的排程順序', async () => {
  const layers = {
    'v2/test/a.test.js': { tier: 'e2e' },
    'v2/test/b.test.js': { tier: 'e2e', slowMs: 500 },
    'v2/test/c.test.js': { tier: 'e2e', slowMs: 900 },
    'v2/test/d.test.js': { tier: 'e2e', slowMs: 500 },
    'v2/test/0.test.js': { tier: 'e2e' },
  };
  const files = ['v2/test/a.test.js', 'v2/test/d.test.js', 'v2/test/0.test.js', 'v2/test/b.test.js', 'v2/test/c.test.js'];
  const want = ['v2/test/c.test.js', 'v2/test/b.test.js', 'v2/test/d.test.js', 'v2/test/0.test.js', 'v2/test/a.test.js'];
  assert.deepEqual(scheduleFiles(files, layers), want);
  assert.deepEqual(scheduleFiles([...files].reverse(), layers), want);
  assert.deepEqual(scheduleFiles(files, layers), scheduleFiles(files, layers));
  // runPhases 的 main 階段真的照這個順序交給 node --test
  const { calls, spawn } = fakeSpawn();
  await runPhases({ files, layers, concurrency: CONC, pass: [], env: {}, isTTY: false, write: () => {}, spawn, findLeftovers: async () => [] });
  assert.deepEqual(filesOf(calls[0].args), want);
});

test('AC14.3 量逐檔耗時並產出前 10 名慢檔清單', (t) => {
  const f = path.join(REPO, 'docs', 'specs', 'T-037_evidence', 'slow-files.txt');
  if (!fs.existsSync(f)) { t.skip('docs/specs 只在本機（gitignore），待本機驗'); return; }
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
  assert.match(lines[0], /^# node v?\d+\.\d+\.\d+/);
  const rows = lines.slice(1, 11).map((l) => l.split('\t'));
  assert.equal(rows.length, 10);
  const ms = rows.map(([n, p]) => { assert.match(n, /^\d+$/); assert.ok(p.startsWith('v2/test/')); return Number(n); });
  assert.deepEqual([...ms].sort((a, b) => b - a), ms);
  assert.ok(lines.slice(11).some((l) => l.includes('改善')), '要有改善前後一段');
  // LAYERS 的 slowMs 依這份資料填
  for (const [n, p] of rows) assert.equal(LAYERS[p]?.slowMs, Number(n), `${p} 的 slowMs`);
});

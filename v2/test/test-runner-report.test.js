// T-037 R12：執行器擷取子行程輸出、補 spec reporter、最後印合併計數與失敗清單。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn as realSpawn } from 'node:child_process';
import { runPhases, mergeReports } from '../../tools/test.mjs';
import { parseFailures } from '../core/spec/baseline-cli.js';
import { parseCounts } from '../core/spec/evidence-cli.js';

const FIXTURE = 'v2/test/fixtures/t037/pass.fixture.js';
const info = (o) => [
  `ℹ tests ${o.tests}`, 'ℹ suites 0', `ℹ pass ${o.pass}`, `ℹ fail ${o.fail}`, 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0', `ℹ duration_ms ${o.ms}`,
].join('\n');
const PHASE1 = ['✔ ok (1ms)', info({ tests: 10, pass: 9, fail: 1, ms: 100 }), '', '✖ failing tests:', '', 'test at v2/test/a.test.js:3:1', '✖ boom (2ms)', '  Error: x', ''].join('\n');
const PHASE2 = ['✔ ok2 (1ms)', info({ tests: 5, pass: 5, fail: 0, ms: 50 }), ''].join('\n');
const lastInfo = (t, k) => Number([...t.matchAll(new RegExp(`ℹ ${k} (\\d+)`, 'g'))].pop()[1]);

function fakeSpawn(calls, stdout = '') {
  return (cmd, args, opt) => {
    calls.push({ args, env: opt.env });
    const c = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => true;
    setImmediate(() => { if (stdout) c.stdout.emit('data', Buffer.from(stdout)); c.emit('close', 0, null); });
    return c;
  };
}

test('AC12.1 多階段輸出最後印合併計數與失敗清單、非 TTY 下仍是 spec 格式', async () => {
  const merged = mergeReports([PHASE1, PHASE2]);
  const full = `${PHASE1}\n${PHASE2}\n${merged}\n`;
  assert.equal(lastInfo(full, 'tests'), 15);
  assert.equal(lastInfo(full, 'pass'), 14);
  assert.equal(lastInfo(full, 'fail'), 1);
  assert.equal(lastInfo(full, 'duration_ms'), 150);
  const tail = full.slice(full.lastIndexOf('ℹ tests'));
  assert.match(tail, /✖ failing tests:/);
  assert.match(tail, /test at v2\/test\/a\.test\.js:3:1\r?\n✖ boom/);
  const only1 = parseFailures(PHASE1, ['npm', 'test'], []);
  const all = parseFailures(full, ['npm', 'test'], []);
  assert.deepEqual(all.failing, only1.failing);
  assert.deepEqual(all.failing, ['v2/test/a.test.js › boom']);
  assert.deepEqual(parseCounts(full, []), { tests: 15, pass: 14, fail: 1 });

  const lines = [];
  const seen = [];
  const spawn = (cmd, args, opt) => { seen.push(opt.env); return realSpawn(cmd, args, opt); };
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.FORCE_COLOR;
  delete env.NODE_TEST_CONTEXT; // 在 node --test 內再起 node --test 會被當成遞迴而跳過
  const r = await runPhases({ files: [FIXTURE], concurrency: 1, pass: [], env, isTTY: false, write: (s) => lines.push(s), spawn, findLeftovers: async () => [] });
  const wrote = lines.join('');
  assert.equal(r.code, 0);
  assert.equal(r.outputs.length, 1);
  for (const s of [r.outputs[0], wrote]) {
    assert.match(s, /ℹ tests 1\b/);
    assert.match(s, /ℹ pass 1\b/);
    assert.doesNotMatch(s, /TAP version/);
  }
  assert.notEqual(seen[0].FORCE_COLOR, '1');
});

test('AC12.2 單階段、雜訊 ℹ 行、色碼與自帶 reporter 下的合併摘要行為', async () => {
  const noisy = ['ℹ tests 99', '✔ a (1ms)', '\x1b[34mℹ tests 20\x1b[39m', '\x1b[34mℹ suites 0\x1b[39m', '\x1b[34mℹ pass 20\x1b[39m', '\x1b[34mℹ fail 0\x1b[39m',
    'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0', 'ℹ duration_ms 7', ''].join('\n');
  const merged = mergeReports([noisy]);
  assert.equal(lastInfo(merged, 'tests'), 20);
  assert.equal(lastInfo(merged, 'pass'), 20);
  assert.doesNotMatch(merged, /ℹ tests 99/);
  assert.doesNotMatch(merged, /✖ failing tests:/);
  const full = `${noisy}\n${merged}\n`;
  const r = parseFailures(full, ['npm', 'test'], []);
  assert.equal(r.fail, 0);
  assert.deepEqual(r.failing, []);

  const calls = [];
  const lines = [];
  const out = await runPhases({ files: ['v2/test/x.test.js'], concurrency: 1, pass: ['--test-reporter=tap'], env: {}, isTTY: false, write: (s) => lines.push(s), spawn: fakeSpawn(calls, 'TAP version 13\n# tests 1\n'), findLeftovers: async () => [] });
  assert.ok(calls[0].args.includes('--test-reporter=tap'));
  assert.ok(!calls[0].args.includes('--test-reporter=spec'));
  const wrote = lines.join('');
  assert.match(wrote, /# 階段 \S+ \d+ms/);
  assert.doesNotMatch(wrote, /failing tests|ℹ tests/);
  assert.equal(out.outputs.length, 1);
});

test('R12 沒自帶 reporter 時補 spec；isTTY 且 env 沒設 FORCE_COLOR 時設 FORCE_COLOR=1，已設就不覆蓋', async () => {
  const calls = [];
  const base = { files: ['v2/test/x.test.js'], concurrency: 1, pass: ['--test-name-pattern=x'], isTTY: true, write: () => {}, spawn: fakeSpawn(calls), findLeftovers: async () => [] };
  await runPhases({ ...base, env: {} });
  await runPhases({ ...base, env: { FORCE_COLOR: '0' } });
  assert.equal(calls[0].env.FORCE_COLOR, '1');
  assert.equal(calls[1].env.FORCE_COLOR, '0');
  assert.ok(calls[0].args.includes('--test-reporter=spec'));
  assert.ok(calls[0].args.includes('--test-reporter-destination=stdout'));
  assert.ok(calls[0].args.includes('--test-name-pattern=x'));
});

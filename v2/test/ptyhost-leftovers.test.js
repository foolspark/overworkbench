// T-035 S17：npm test 的主機殘留檢查（純函式）與測試設定守門。不起 server、不起主機。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLeftovers, leftoverExitCode, parsePsOutput, parseCimJson } from '../../tools/ptyhost-leftovers.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');

test('AC22.2 殘留檢查只整段比對本次 tag 並以非零碼結束', () => {
  const rows = [
    { pid: 11, cmd: 'node host.js --cc-ptyhost --cc-ptyhost-id=aa --cc-ptyhost-tag=test-r1' },
    { pid: 12, cmd: 'node host.js --cc-ptyhost --cc-ptyhost-id=bb --cc-ptyhost-tag=test-r10' },
    { pid: 13, cmd: 'node host.js --cc-ptyhost --cc-ptyhost-id=cc --cc-ptyhost-tag=test-r2' },
    { pid: 14, cmd: 'node host.js --cc-ptyhost --cc-ptyhost-id=dd' },
    { pid: 15, cmd: null },
  ];
  const found = findLeftovers(rows, 'test-r1');
  assert.deepEqual(found.map((r) => r.pid), [11], '只回第一列，不含 test-r10，null 那列不丟例外');
  assert.notEqual(leftoverExitCode(found), 0);
  assert.equal(leftoverExitCode([]), 0);
  assert.deepEqual(findLeftovers([], 'test-r1'), []);
  // 解析器
  assert.deepEqual(parsePsOutput('  12 node a --x\n 7 b\n'), [{ pid: 12, cmd: 'node a --x' }, { pid: 7, cmd: 'b' }]);
  assert.deepEqual(parseCimJson(JSON.stringify([{ ProcessId: 5, CommandLine: null }, { ProcessId: 6, CommandLine: 'x y' }])), [{ pid: 5, cmd: null }, { pid: 6, cmd: 'x y' }]);
  assert.deepEqual(parseCimJson(JSON.stringify({ ProcessId: 9, CommandLine: 'z' })), [{ pid: 9, cmd: 'z' }], '只有一列時 PowerShell 回單一物件');
});

test('列舉行程失敗時殘留檢查回非零，不當成沒有殘留', async () => {
  const { checkLeftovers } = await import('../../tools/test.mjs');
  const origErr = console.error; console.error = () => {};
  let found;
  try { found = await checkLeftovers('test-x', { list: async () => { throw new Error('spawn ps ENOENT'); } }); } finally { console.error = origErr; }
  assert.equal(found.length, 1);
  assert.equal(found[0].enumFailed, true);
  assert.notEqual(leftoverExitCode(found), 0);
  assert.throws(() => parseCimJson('not json', true), '嚴格模式下壞掉的輸出要丟例外');
  assert.deepEqual(parseCimJson('not json'), [], '非嚴格模式維持舊行為');
});

test('AC22.1 npm test 不殘留主機且守門全綠', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  // fake-env 預設 CC_PTY_HOST=0
  assert.match(read('v2/test/fake-env.js'), /CC_PTY_HOST/, 'fake-env 預設帶 CC_PTY_HOST');
  // tools/test.mjs：帶 tag、跑完做殘留檢查、有命中時重查
  const runner = read('tools/test.mjs');
  assert.match(runner, /CC_PTYHOST_TAG/);
  assert.match(runner, /ptyhost-leftovers\.mjs/);
  assert.match(runner, /findLeftovers/);
  assert.match(runner, /500/);
  assert.match(runner, /5000/);
  // 主機啟動時多帶 tag argv
  assert.match(read('v2/ptyhost/client.js'), /--cc-ptyhost-tag=/);
  // 所有設 CC_PTY_HOST=1 的測試都在 finally 收掉主機
  const bad = [];
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.test.js') && x !== 'ptyhost-leftovers.test.js')) {
    const src = fs.readFileSync(path.join(DIR, f), 'utf8');
    if (/CC_PTY_HOST\s*=\s*'1'|CC_PTY_HOST:\s*'1'/.test(src) && !/finally/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], '設 CC_PTY_HOST=1 的測試要在 finally 收主機');
});

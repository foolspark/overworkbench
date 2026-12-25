// 背景工作 runner 共用的子行程骨架（#125）：v2/core/agents/runchild.js。
// 各 runner 的行為（argv、錯誤文字、取消與逾時連孫行程都結束）由 bg-runner／bg-jobs／codex-runner／gemini-runner 守著；這裡只驗骨架本身。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { runChild, isNodeScript } from '../core/agents/runchild.js';

const NODE = process.execPath;
const base = (script, o = {}) => ({ cmd: NODE, args: ['-e', script], cwd: os.tmpdir(), timeoutMs: 10000, timeoutError: () => new Error('逾時'), ...o });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('isNodeScript：.js／.cjs／.mjs（不分大小寫）才用目前的 node 執行', () => {
  for (const b of ['/x/fake.js', '/x/fake.cjs', 'C:\\x\\FAKE.MJS']) assert.equal(isNodeScript(b), true, b);
  for (const b of ['/usr/bin/claude', 'C:\\x\\codex.cmd', '/x/js', '/x/a.json']) assert.equal(isNodeScript(b), false, b);
});

test('整段收：stdin 寫進子行程，onClose 拿到結束碼、stdout、stderr，回傳值就是結果', async () => {
  const r = await runChild(base("let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write('got:'+s);process.stderr.write('warn');process.exit(3)})", {
    stdin: '中文 prompt', onClose: (code, out, err) => ({ code, out, err }),
  }));
  assert.deepEqual(r, { code: 3, out: 'got:中文 prompt', err: 'warn' });
});

test('逐行：trim、空行略過，沒有換行結尾的最後一行在 onClose 之前送出；out 不收', async () => {
  const lines = [];
  const r = await runChild(base("process.stdout.write('a\\n\\n  b  \\nc')", {
    onLine: (l) => lines.push(l), onClose: (code, out) => ({ seen: [...lines], out }),
  }));
  assert.deepEqual(r, { seen: ['a', 'b', 'c'], out: '' });
});

test('多位元組字落在兩個 chunk 交界不切壞（#126）：整段收、逐行收、stderr 都一樣', async () => {
  // 「中」的第一個位元組先寫、停一下再寫其餘的，父行程分兩個 chunk 收到
  const split = (stream) => `const b=Buffer.from('前中後\\n','utf8');process.${stream}.write(b.subarray(0,4));setTimeout(()=>process.${stream}.write(b.subarray(4)),150)`;
  assert.equal(await runChild(base(split('stdout'), { onClose: (c, out) => out })), '前中後\n');
  const lines = [];
  await runChild(base(split('stdout'), { onLine: (l) => lines.push(l), onClose: () => null }));
  assert.deepEqual(lines, ['前中後']);
  assert.equal(await runChild(base(split('stderr'), { onClose: (c, o, err) => err })), '前中後\n');
});

test('onClose 拋錯＝reject；stderrLimit 到了就不再收', async () => {
  await assert.rejects(runChild(base('', { onClose: () => { throw new Error('壞了'); } })), /壞了/);
  const err = await runChild(base("for(let i=0;i<50;i++)process.stderr.write('x'.repeat(1000))", { stderrLimit: 2000, onClose: (c, o, e) => e }));
  assert.equal(err.length, 2000); // 50 次寫入不論被併成幾塊，都截在上限
});

test('逾時：回 timeoutError、子行程被終止、之後的 close 不再呼叫 onClose', async () => {
  let pid = 0, closed = false;
  const p = runChild(base("console.log(process.pid);setInterval(()=>{},1000)", {
    timeoutMs: 1500, timeoutError: () => new Error('逾時（測試）'), onLine: (l) => { pid = +l; }, onClose: () => { closed = true; },
  }));
  await assert.rejects(p, /逾時（測試）/);
  assert.ok(pid > 0);
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(pid), false, '子行程應已結束');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(closed, false);
});

test('取消：已取消的 signal 一 spawn 就終止並回 ABORTED；途中取消也一樣', async () => {
  const ac = new AbortController(); ac.abort();
  await assert.rejects(runChild(base('setInterval(()=>{},1000)', { signal: ac.signal, onClose: () => 'x' })), (e) => e.code === 'ABORTED');
  const ac2 = new AbortController();
  const p = runChild(base('setInterval(()=>{},1000)', { signal: ac2.signal, onClose: () => 'x' }));
  setTimeout(() => ac2.abort(), 200);
  await assert.rejects(p, (e) => e.code === 'ABORTED');
});

test('spawn 失敗：error 事件經 onSpawnError、同步拋錯經 onSpawnThrow；沒給就原樣', async () => {
  const missing = { cmd: '/nonexistent/cc-runchild-test-bin', args: [], cwd: os.tmpdir(), timeoutMs: 5000, timeoutError: () => new Error('逾時'), onClose: () => 'x' };
  await assert.rejects(runChild(missing), (e) => e.code === 'ENOENT');
  await assert.rejects(runChild({ ...missing, onSpawnError: (e) => new Error(`找不到（${e.code}）`) }), /找不到（ENOENT）/);
  const bad = { ...missing, cmd: 42 }; // spawn 同步拋 ERR_INVALID_ARG_TYPE
  await assert.rejects(runChild(bad), (e) => e.code === 'ERR_INVALID_ARG_TYPE');
  await assert.rejects(runChild({ ...bad, onSpawnThrow: (e) => new Error('無法啟動：' + e.code) }), /無法啟動：ERR_INVALID_ARG_TYPE/);
});

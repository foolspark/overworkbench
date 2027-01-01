// T-035 S13（R18、D23）：經真的 PTY 主機開真 node-pty、寫入、收回顯、kill。拋棄式 CC_HOME；Windows 或 node-pty 載不到時 skip 並寫明原因。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realPtySkip } from './real-pty.js';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-realpty-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
delete process.env.CC_PTYHOST_PTY_MODULE; // 要真的 node-pty，不用假 PTY 模組
const { loadPtySpawn } = await import('../core/pty.js');
const { startPtyHost } = await import('../ptyhost/client.js');
const { PTYHOST_DIR } = await import('../core/paths.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const skip = realPtySkip(process.platform, await loadPtySpawn());

test('AC18.1 agent-readonly 真 PTY 題會執行且經主機開真 PTY 冒煙通過', { skip, timeout: 30000 }, async () => {
  process.env.CC_PTY_HOST = '1';
  let h = null;
  try {
    h = await startPtyHost({ serverKind: 'cc-web' });
    assert.equal(h.ok, true, `主機要起得來：${h.reason}`);
    const script = "process.stdin.on('data',d=>process.stdout.write('GOT:'+d));setInterval(()=>{},1000)";
    const p = h.client.spawnFn(process.execPath, ['-e', script], { cwd: HOME, env: { ...process.env }, cols: 80, rows: 24 });
    let out = ''; let exited = null;
    // 去掉終端控制序列後找子行程的輸出 GOT:ping；PTY 的輸入回顯也含 ping，不能只找 ping
    const got = () => out.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').includes('GOT:ping');
    p.onData((d) => { out += d; });
    p.onExit((e) => { exited = e || {}; });
    await sleep(300);
    p.write('ping\r');
    const end = Date.now() + 5000;
    while (Date.now() < end && !got()) await sleep(30);
    assert.ok(got(), `5 秒內要收到子行程讀 stdin 後印的 GOT:ping（回顯不算）：${JSON.stringify(out)}`);
    p.kill();
    const end2 = Date.now() + 5000;
    while (Date.now() < end2 && !exited) await sleep(30);
    assert.ok(exited, 'kill 後要收到 exit');
    // agent-readonly 那題的 test() 只收一個選項物件（舊的是兩個，本體會被當成 noop）
    const src = fs.readFileSync(new URL('./agent-readonly.test.js', import.meta.url), 'utf8');
    const line = src.split('\n').find((l) => l.startsWith("test('AC7.3（端到端，真 PTY＋假 codex）"));
    assert.ok(line, '找得到端到端題');
    assert.equal((line.match(/\{ skip:/g) || []).length, 1, 'test() 只收一個選項物件');
    assert.match(line, /realPtySkip\(/, '用共用的 skip 判斷');
  } finally {
    if (h && h.ok) { await h.client.killAllAndExit(2000).catch(() => {}); try { h.client.close(); } catch { /* */ } }
    for (let i = 0; i < 60; i++) { try { if (!fs.readdirSync(PTYHOST_DIR).some((f) => f.endsWith('.json'))) break; } catch { break; } await sleep(100); }
    delete process.env.CC_PTY_HOST;
    try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ }
  }
});

test('AC18.3 真 PTY 不可用時 skip 並寫明原因', () => {
  for (const [plat, fn, re] of [['win32', () => {}, /conpty/], ['linux', null, /node-pty/], ['darwin', null, /node-pty/]]) {
    const r = realPtySkip(plat, fn);
    assert.equal(typeof r, 'string'); assert.ok(r.length > 0); assert.match(r, re);
  }
  assert.equal(realPtySkip('linux', () => {}), false, '可用時不 skip');
  assert.match(realPtySkip('win32', null), /conpty/);
  const src = fs.readFileSync(new URL('./agent-readonly.test.js', import.meta.url), 'utf8');
  assert.match(src, /realPtySkip\(process\.platform, realSpawn\)/, 'agent-readonly 的 skip 走共用判斷');
});

// T-035 S11：主機的安全守門。env 金鑰與通道秘密不進主機指令列和 log；主機寫自己的 log 目錄、不碰伺服器的 app.log。
// 真行程＋假 PTY＋拋棄式 CC_HOME；每個測試都在 finally 收掉主機。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn as spawnProc, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION, encode, decode } from '../ptyhost/protocol.js';

const HOST_JS = fileURLToPath(new URL('../ptyhost/host.js', import.meta.url));
const FAKE_MOD = fileURLToPath(new URL('./ptyhost-fake-pty.mjs', import.meta.url));
const SECRET = 'zz-secret-123456789';
let n = 0;
const tmp = () => { const d = path.join(process.env.CC_HOME, `ps-${process.pid}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const until = async (f, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('until timeout'); await new Promise((r) => setTimeout(r, 15)); } };

function dial(pipe) {
  const sock = net.connect(pipe);
  const msgs = []; const waiters = []; let buf = '';
  const pump = () => { for (const w of [...waiters]) { const i = msgs.findIndex(w.pred); if (i >= 0) { waiters.splice(waiters.indexOf(w), 1); w.res(msgs.splice(i, 1)[0]); } } };
  sock.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = decode(buf.slice(0, i)); buf = buf.slice(i + 1); if (m) msgs.push(m); } pump(); });
  sock.on('error', () => {});
  const connected = new Promise((r) => sock.once('connect', r));
  return {
    sock, connected,
    send: (m) => sock.write(encode(m) + '\n'),
    next: (pred = () => true, ms = 5000) => new Promise((res, rej) => { waiters.push({ pred, res }); pump(); setTimeout(() => rej(new Error('timeout waiting message')), ms).unref(); }),
  };
}

function forkHost(hostId, home, fakeDir) {
  const child = spawnProc(process.execPath, [HOST_JS, '--cc-ptyhost', `--cc-ptyhost-id=${hostId}`], {
    stdio: 'ignore', windowsHide: true,
    env: { ...process.env, CC_HOME: home, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1', CC_PTYHOST_PTY_MODULE: FAKE_MOD, CC_PTYHOST_FAKE_DIR: fakeDir },
  });
  const ptyDir = path.join(home, 'cc-client', 'ptyhost');
  const exitedP = new Promise((r) => child.once('exit', r));
  return { child, exitedP, hostId,
    async ready() { await until(() => fs.existsSync(path.join(ptyDir, `${hostId}.json`)) && fs.existsSync(path.join(ptyDir, `${hostId}.secret`))); },
    conn: () => JSON.parse(fs.readFileSync(path.join(ptyDir, `${hostId}.json`), 'utf8')),
    secret: () => fs.readFileSync(path.join(ptyDir, `${hostId}.secret`), 'utf8').trim(),
    kill() { try { child.kill('SIGKILL'); } catch { /* 已結束 */ } } };
}

function cmdline(pid) {
  if (process.platform === 'win32') {
    return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' });
  }
  return execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' });
}

// 起主機、握手、spawn 一個帶金鑰 env 的終端；回傳各種觀測用的東西
async function setup(hostId, termId) {
  const home = tmp(); const fakeDir = tmp();
  const logDir = path.join(home, 'cc-client', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const serverLog = path.join(logDir, 'app.log');
  fs.writeFileSync(serverLog, 'server-line\n');
  const sizeBefore = fs.statSync(serverLog).size;
  const h = forkHost(hostId, home, fakeDir);
  let c = null;
  try {
    await h.ready();
    c = dial(h.conn().pipe); await c.connected;
    c.send({ t: 'handshake', protocol: PROTOCOL_VERSION, secret: h.secret(), role: 'server', kind: 'cc-web', pid: 4242 });
    const r = await c.next((m) => m.t === 'handshake-reply'); assert.equal(r.ok, true);
    c.send({ t: 'spawn', id: termId, bin: 'node', args: [], cwd: home, env: { TEST_SECRET_KEY: SECRET, LANG: 'C', FLAG: '1' }, cols: 80, rows: 24, meta: {} });
    await c.next((m) => m.t === 'pid' && m.id === termId);
  } catch (e) {
    // 初始化失敗時呼叫端的 finally 還沒接手：這裡關掉連線、殺主機並等它結束，再把錯誤丟回去
    try { c?.sock.destroy(); } catch { /* 已關 */ }
    h.kill(); await h.exitedP;
    throw e;
  }
  const hostLog = path.join(logDir, 'ptyhost', 'app.log');
  return { h, c, home, fakeDir, serverLog, sizeBefore, hostLog };
}

test('AC16.1 env 金鑰和通道秘密不進主機 argv 與 log', async () => {
  const termId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
  const s = await setup('a16a16a16a16', termId);
  try {
    s.c.send({ t: 'write', id: termId, data: 'THROW-SECRET' }); // 例外訊息裡帶著金鑰
    await until(() => fs.existsSync(s.hostLog) && /uncaughtException/.test(fs.readFileSync(s.hostLog, 'utf8')));
    const log = fs.readFileSync(s.hostLog, 'utf8');
    assert.match(log, /uncaughtException.*boom/, '例外有被記下（否則這個測試沒意義）');
    const argv = cmdline(s.h.child.pid);
    const chan = s.h.secret();
    assert.ok(argv.includes('--cc-ptyhost'), '有讀到主機指令列');
    for (const [name, text] of [['argv', argv], ['log', log]]) {
      assert.ok(!text.includes(SECRET), `${name} 不含 env 金鑰`);
      assert.ok(!text.includes(chan), `${name} 不含通道秘密`);
    }
    assert.equal(fs.statSync(s.serverLog).size, s.sizeBefore, '伺服器的 app.log 沒被主機寫入');
    assert.equal(fs.readFileSync(s.serverLog, 'utf8'), 'server-line\n');
  } finally { s.c.sock.destroy(); s.h.kill(); await s.h.exitedP; }
});

test('AC16.2 金鑰經 env 送到 PTY、只遮長值，主機寫自己的 log 目錄', async () => {
  const termId = '0b9d3c1e-7a44-4f1a-9c2e-5d6f7a8b9c0d';
  const s = await setup('a162a162a162', termId);
  try {
    const env = JSON.parse(fs.readFileSync(path.join(s.fakeDir, 'env-1.json'), 'utf8'));
    assert.equal(env.TEST_SECRET_KEY, SECRET);
    assert.equal(env.LANG, 'C');
    assert.equal(env.FLAG, '1');
    await until(() => fs.existsSync(s.hostLog) && fs.readFileSync(s.hostLog, 'utf8').includes(termId));
    const log = fs.readFileSync(s.hostLog, 'utf8');
    assert.ok(log.includes(termId), 'log 內有完整終端 id（沒被遮罩）');
    assert.ok(!log.includes(SECRET));
    assert.equal(path.basename(s.hostLog), 'app.log', 'createAppLog 預設檔名');
    assert.equal(fs.statSync(s.serverLog).size, s.sizeBefore, '伺服器自己的 log 大小沒變');
  } finally { s.c.sock.destroy(); s.h.kill(); await s.h.exitedP; }
});

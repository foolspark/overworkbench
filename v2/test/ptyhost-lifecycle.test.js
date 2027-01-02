// T-035 S19：主機生命週期。假 PTY、假時鐘、拋棄式 CC_HOME；每個測試都在 finally 收掉主機（行程或同行程）。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn as spawnProc } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startHost } from '../ptyhost/host.js';
import { launchHost } from '../ptyhost/client.js';
import { PROTOCOL_VERSION, encode, decode } from '../ptyhost/protocol.js';

const HOST_JS = fileURLToPath(new URL('../ptyhost/host.js', import.meta.url));
const FAKE_MOD = fileURLToPath(new URL('./ptyhost-fake-pty.mjs', import.meta.url));
let n = 0;
const tmp = () => { const d = path.join(process.env.CC_HOME, `pl-${process.pid}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const until = async (f, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('until timeout'); await new Promise((r) => setTimeout(r, 15)); } };

function fakePty(onKill) {
  const ptys = [];
  const spawn = (bin, args, opts) => {
    let exitCb = () => {};
    const p = { pid: 900 + ptys.length, bin, args, opts, killed: 0, onData() {}, onExit: (f) => { exitCb = f; }, write() {}, resize() {},
      kill: () => { p.killed++; if (onKill) onKill(p); exitCb({ exitCode: 0 }); } };
    ptys.push(p);
    return p;
  };
  return { spawn, ptys };
}

function dial(pipe) {
  const sock = net.connect(pipe);
  const msgs = []; const waiters = []; let buf = ''; let closed = false;
  const pump = () => { for (const w of [...waiters]) { const i = msgs.findIndex(w.pred); if (i >= 0) { waiters.splice(waiters.indexOf(w), 1); w.res(msgs.splice(i, 1)[0]); } } };
  sock.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = decode(buf.slice(0, i)); buf = buf.slice(i + 1); if (m) msgs.push(m); } pump(); });
  const closedP = new Promise((r) => sock.on('close', () => { closed = true; r(); }));
  sock.on('error', () => {});
  const connected = new Promise((r) => sock.once('connect', r));
  return {
    sock, msgs, closedP, connected, isClosed: () => closed,
    send: (m) => sock.write(encode(m) + '\n'),
    next: (pred = () => true, ms = 5000) => new Promise((res, rej) => { waiters.push({ pred, res }); pump(); setTimeout(() => rej(new Error('timeout waiting message')), ms).unref(); }),
  };
}
const hs = (secret, extra = {}) => ({ t: 'handshake', protocol: PROTOCOL_VERSION, secret, role: 'server', kind: 'cc-web', pid: 4242, ...extra });

// 假時鐘：setTimeout 登記、advance 到指定時間才觸發
function fakeClock() {
  const c = { t: 0, timers: new Set(), now: () => c.t };
  c.setTimeout = (fn, ms) => { const h = { fn, due: c.t + ms }; c.timers.add(h); return h; };
  c.clearTimeout = (h) => { c.timers.delete(h); };
  c.advance = (to) => { c.t = to; for (const h of [...c.timers]) if (h.due <= to) { c.timers.delete(h); h.fn(); } };
  return c;
}
const startFake = (hostId, fp, dir, clock) => startHost({ hostId, ptySpawn: fp.spawn, dir, logDir: path.join(dir, 'log'),
  now: clock.now, setTimeoutFn: clock.setTimeout, clearTimeoutFn: clock.clearTimeout });

async function login(host, extra, role = 'server') {
  const c = dial(host.pipe); await c.connected;
  c.send(hs(fs.readFileSync(host.secretFile, 'utf8'), { role, ...extra }));
  const r = await c.next((m) => m.t === 'handshake-reply');
  return { c, r };
}
const spawnMsg = (id, cwd) => ({ t: 'spawn', id, bin: 'node', args: [], cwd, env: {}, cols: 80, rows: 24, meta: {} });

test('AC10.1 主機閒置 10 分鐘自我結束', async () => {
  const dir = tmp(); const clock = fakeClock(); const fp = fakePty();
  const host = await startFake('a10a10a10a10', fp, dir, clock);
  const socks = [];
  try {
    const { c, r } = await login(host); socks.push(c.sock);
    assert.equal(r.ok, true);
    c.send(spawnMsg('t1', dir)); await c.next((m) => m.t === 'pid');
    c.sock.destroy();
    await until(() => host.info.serverPid === null && clock.timers.size === 1);
    const ctl = await login(host, {}, 'control'); socks.push(ctl.c.sock);
    assert.equal(ctl.r.ok, true);
    ctl.c.sock.destroy();
    await until(() => ctl.c.isClosed());
    clock.advance(599999);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fp.ptys[0].killed, 0); assert.equal(host.isExited(), false);
    clock.advance(600000);
    await host.exited;
    assert.equal(fp.ptys[0].killed, 1); assert.equal(host.isExited(), true);
  } finally { for (const s of socks) s.destroy(); await host.close(); }
});

test('AC10.2 server 握手取消計時、斷線後重新起算 10 分鐘', async () => {
  const dir = tmp(); const clock = fakeClock(); const fp = fakePty();
  const host = await startFake('a20a20a20a20', fp, dir, clock);
  let c;
  try {
    assert.equal(clock.timers.size, 1); // 啟動時起算
    clock.advance(100000);
    const l = await login(host); c = l.c;
    assert.equal(l.r.ok, true);
    assert.equal(clock.timers.size, 0, '握手成功取消計時');
    c.send(spawnMsg('t1', dir)); await c.next((m) => m.t === 'pid');
    clock.advance(200000);
    c.sock.destroy();
    await until(() => host.info.serverPid === null && clock.timers.size === 1);
    clock.advance(799999);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fp.ptys[0].killed, 0); assert.equal(host.isExited(), false);
    clock.advance(800000);
    await host.exited;
    assert.equal(fp.ptys[0].killed, 1); assert.equal(host.isExited(), true);
  } finally { if (c) c.sock.destroy(); await host.close(); }
});

test('AC4.3 主機寫連線檔與秘密檔、先標正在結束再收、launchHost 帶 hostId 且不繼承 stdio', async () => {
  const dir = tmp(); const clock = fakeClock();
  const H = 'a43a43a43a43';
  const connFile = path.join(dir, `${H}.json`);
  const exitingAtKill = [];
  const fp = fakePty(() => { exitingAtKill.push(JSON.parse(fs.readFileSync(connFile, 'utf8')).exiting); });
  const host = await startFake(H, fp, dir, clock);
  let c;
  try {
    const conn = JSON.parse(fs.readFileSync(connFile, 'utf8'));
    assert.deepEqual(Object.keys(conn).sort(), ['exiting', 'hostId', 'lastDisconnectAt', 'pid', 'pipe', 'protocol', 'serverKind', 'serverPid'].sort());
    assert.equal(conn.hostId, H); assert.ok(Number.isInteger(conn.lastDisconnectAt)); assert.equal(conn.exiting, false);
    const secretFile = path.join(dir, `${H}.secret`);
    assert.match(fs.readFileSync(secretFile, 'utf8'), /^[0-9a-f]{64}$/);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.bak')), []);
    if (process.platform !== 'win32') assert.equal(fs.statSync(secretFile).mode & 0o777, 0o600);
    const l = await login(host); c = l.c;
    assert.equal(l.r.ok, true);
    c.send(spawnMsg('t1', dir)); await c.next((m) => m.t === 'pid');
    c.send(spawnMsg('t2', dir)); await c.next((m) => m.t === 'pid');
    c.send({ t: 'kill-all-and-exit' });
    await host.exited;
    assert.deepEqual(exitingAtKill, [true, true]);
    assert.equal(fs.existsSync(connFile), false); assert.equal(fs.existsSync(secretFile), false);
    if (process.platform !== 'win32') assert.equal(fs.existsSync(path.join(dir, `${H}.sock`)), false);
  } finally { if (c) c.sock.destroy(); await host.close(); }
  // launchHost
  const calls = []; let unref = 0;
  const fake = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { unref: () => { unref++; } }; };
  const before = fs.readdirSync(dir).length;
  launchHost({ spawnProc: fake, execPath: 'node-x', hostScript: '/h.js', serverKind: 'electron', env: { A: '1' } });
  launchHost({ spawnProc: fake, execPath: 'node-x', hostScript: '/h.js', env: { A: '1' } });
  assert.equal(unref, 2);
  assert.ok(calls[0].args.includes('--cc-ptyhost')); assert.ok(calls[0].args.some((a) => /^--cc-ptyhost-id=[0-9a-f]{12}$/.test(a)));
  assert.equal(calls[0].opts.detached, true); assert.equal(calls[0].opts.stdio, 'ignore'); assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(calls[1].opts.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(fs.readdirSync(dir).length, before);
});

// ── 真行程 ──
function forkHost(hostId, home, fakeDir) {
  const child = spawnProc(process.execPath, [HOST_JS, '--cc-ptyhost', `--cc-ptyhost-id=${hostId}`], {
    stdio: 'ignore', windowsHide: true,
    env: { ...process.env, CC_HOME: home, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1', CC_PTYHOST_PTY_MODULE: FAKE_MOD, CC_PTYHOST_FAKE_DIR: fakeDir },
  });
  const state = { exited: false, code: null };
  const exitedP = new Promise((r) => child.once('exit', (code) => { state.exited = true; state.code = code; r(code); }));
  const ptyDir = path.join(home, 'cc-client', 'ptyhost');
  return { child, state, exitedP, ptyDir, hostId,
    async ready() { await until(() => fs.existsSync(path.join(ptyDir, `${hostId}.json`)) && fs.existsSync(path.join(ptyDir, `${hostId}.secret`))); },
    conn: () => JSON.parse(fs.readFileSync(path.join(ptyDir, `${hostId}.json`), 'utf8')),
    secret: () => fs.readFileSync(path.join(ptyDir, `${hostId}.secret`), 'utf8').trim(),
    kill() { try { child.kill('SIGKILL'); } catch { /* 已結束 */ } } };
}
async function realLogin(h, extra = {}, role = 'server') {
  const c = dial(h.conn().pipe); await c.connected;
  c.send(hs(h.secret(), { role, ...extra }));
  return { c, r: await c.next((m) => m.t === 'handshake-reply') };
}

test('AC4.2 一台主機只接一條 server、busy 優先，不相容只接受 shutdown', async () => {
  const home = tmp(); const fakeA = tmp(); const fakeB = tmp();
  const A = forkHost('a42a42a42a42', home, fakeA); const B = forkHost('b42b42b42b42', home, fakeB);
  const socks = [];
  try {
    await Promise.all([A.ready(), B.ready()]);
    // B：先接一條正常 server，開 1 個終端後斷線
    const bs = await realLogin(B); socks.push(bs.c.sock);
    bs.c.send(spawnMsg('t1', home)); await bs.c.next((m) => m.t === 'pid');
    bs.c.sock.destroy();
    await until(() => B.conn().serverPid === null);
    // A
    const a1 = await realLogin(A); socks.push(a1.c.sock); assert.equal(a1.r.ok, true);
    const a2 = await realLogin(A, { protocol: PROTOCOL_VERSION + 1 }); socks.push(a2.c.sock);
    assert.equal(a2.r.ok, false); assert.equal(a2.r.reason, 'busy');
    await a2.c.closedP;
    const ac = await realLogin(A, {}, 'control'); socks.push(ac.c.sock);
    assert.equal(ac.r.ok, true);
    a1.c.send({ t: 'list' });
    assert.equal((await a1.c.next((m) => m.t === 'list')).terms.length, 0);
    assert.equal(a1.c.isClosed(), false);
    // B：兩條不相容連線
    const b1 = await realLogin(B, { protocol: PROTOCOL_VERSION + 1 }); socks.push(b1.c.sock);
    const b2 = await realLogin(B, { protocol: PROTOCOL_VERSION + 1 }); socks.push(b2.c.sock);
    for (const b of [b1, b2]) { assert.equal(b.r.ok, false); assert.equal(b.r.reason, 'protocol-mismatch'); assert.equal(b.r.protocol, PROTOCOL_VERSION); }
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(b1.c.isClosed(), false); assert.equal(b2.c.isClosed(), false);
    b1.c.send(spawnMsg('t2', home));
    await b1.c.closedP;
    assert.equal(B.state.exited, false);
    assert.equal(B.conn().serverPid, null);
    const bc = await realLogin(B, {}, 'control'); socks.push(bc.c.sock);
    bc.c.send({ t: 'list' });
    assert.equal((await bc.c.next((m) => m.t === 'list')).terms.length, 1);
    assert.equal(fs.readdirSync(fakeB).filter((f) => f.startsWith('spawned-')).length, 1);
    b2.c.send({ t: 'shutdown' });
    await B.exitedP;
    assert.equal(fs.readdirSync(fakeB).filter((f) => f.startsWith('killed-')).length, 1);
    assert.equal(fs.existsSync(path.join(B.ptyDir, 'b42b42b42b42.json')), false);
    assert.equal(fs.existsSync(path.join(B.ptyDir, 'b42b42b42b42.secret')), false);
    assert.equal(A.state.exited, false);
  } finally { for (const s of socks) s.destroy(); A.kill(); B.kill(); await Promise.all([A.exitedP, B.exitedP]); }
});

test('AC2.2 設定損壞、壞 cwd、非同步例外都不影響主機與其他終端', async () => {
  const home = tmp(); const fakeDir = tmp();
  const badSettings = path.join(home, 'cc-client', 'v2-settings.json');
  fs.mkdirSync(path.dirname(badSettings), { recursive: true });
  fs.writeFileSync(badSettings, '{ broken json');
  const h = forkHost('a22a22a22a22', home, fakeDir);
  let c;
  try {
    await h.ready();
    const l = await realLogin(h); c = l.c;
    assert.equal(l.r.ok, true);
    c.send(spawnMsg('t1', home)); await c.next((m) => m.t === 'pid' && m.id === 't1');
    c.send({ t: 'spawn', id: 't2', bin: 'node', args: ['-v', 'x'], cwd: home, env: {}, cols: 80, rows: 24, meta: {} });
    const pid2 = await c.next((m) => m.t === 'pid' && m.id === 't2'); assert.ok(pid2.pid);
    const sp = JSON.parse(fs.readFileSync(path.join(fakeDir, 'spawned-2.json'), 'utf8'));
    assert.deepEqual(sp, { bin: 'node', args: ['-v', 'x'], cwd: home });
    c.send(spawnMsg('t3', path.join(home, 'nope')));
    const ex = await c.next((m) => m.t === 'exit' && m.id === 't3');
    assert.equal(ex.exitCode, -1); assert.equal(ex.error, 'cwd-missing');
    assert.equal(fs.readdirSync(fakeDir).filter((f) => f.startsWith('spawned-')).length, 2, '壞 cwd 沒呼叫 PTY 模組');
    c.send({ t: 'write', id: 't2', data: 'THROW' });
    const logFile = path.join(home, 'cc-client', 'logs', 'ptyhost', 'app.log');
    await until(() => fs.existsSync(logFile) && /uncaughtException.*fake-async-boom/.test(fs.readFileSync(logFile, 'utf8')));
    c.send({ t: 'list' });
    const list = await c.next((m) => m.t === 'list');
    assert.equal(list.terms.find((x) => x.id === 't1').alive, true);
    assert.equal(h.state.exited, false);
  } finally { if (c) c.sock.destroy(); h.kill(); await h.exitedP; }
});

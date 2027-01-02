// T-035 S6：收尾分流（R9）。拋棄式 CC_HOME、假 PTY、假通道；會起的主機都在 finally 收掉。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnProc } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptyshut-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
const { start } = await import('../server/index.js');
const { startHost } = await import('../ptyhost/host.js');
const { connectHost, createHostClient } = await import('../ptyhost/client.js');
const { TermManager } = await import('../core/pty.js');
const { PTYHOST_DIR } = await import('../core/paths.js');
const { encode, decode, PROTOCOL_VERSION } = await import('../ptyhost/protocol.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('until 逾時'); await sleep(20); } };

test('AC9.1 Electron 收尾經主機 killAllAndWait 保留 pending 與 12 秒', async () => {
  const dir = path.join(HOME, 'a91');
  const ptys = [];
  // 第一個收到 SIGHUP（kill() 不帶 signal）就 onExit；第二個不理會任何訊號
  const ptySpawn = () => {
    const i = ptys.length; let exitCb = () => {};
    const p = { pid: 7000 + i, onData() {}, onExit: (f) => { exitCb = f; }, write() {}, resize() {}, kill: (sig) => { p.kills.push(sig || 'SIGHUP'); if (i === 0 && !sig) exitCb({ exitCode: 0 }); }, kills: [] };
    ptys.push(p); return p;
  };
  const host = await startHost({ hostId: 'a91a91a91a91', ptySpawn, dir, logDir: path.join(HOME, 'a91log') });
  try {
    const r = await connectHost({ hostId: host.hostId, dir });
    assert.ok(r.ok, `連主機：${r.reason}`);
    const tm = new TermManager({ spawnFn: r.client.spawnFn, hostOps: r.client });
    tm.start({ cwd: HOME, kind: 'shell' }); tm.start({ cwd: HOME, kind: 'shell' });
    await until(() => ptys.length === 2);
    assert.equal(tm.list().length, 2);
    const t0 = Date.now();
    const p = tm.killAllAndWait();
    assert.equal(tm.list().length, 0, '呼叫後立即從清單移除');
    const res = await p;
    assert.deepEqual(res, { pending: 1 });
    assert.ok(r.client.lost, 'resolve 時主機通道已關');
    assert.ok(Date.now() - t0 < 5500, '在客戶端 5 秒上限內');
    await host.exited;
  } finally { await host.close(); }
  const srv = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(srv, /waitPty \? terms\.killAllAndWait\(\) : terms\.killAll\(\)/);
  const main = fs.readFileSync(new URL('../../electron/main.js', import.meta.url), 'utf8');
  assert.match(main, /new Promise\(\(r\) => setTimeout\(r, 12000\)\)/);
});

test('AC9.2 cc web shutdown 送 kill-all-and-exit 並等 ack 上限 1 秒', async () => {
  const cli = fs.readFileSync(new URL('../../bin/cc.js', import.meta.url), 'utf8');
  assert.doesNotMatch(cli, /waitPty/);
  const run = async (ack) => {
    const writes = []; let onLine = () => {};
    const channel = {
      write: (line) => { setTimeout(() => { const m = decode(line); writes.push(m && m.t); if (ack && m && m.t === 'kill-all-and-exit') onLine(encode({ t: 'kill-all-ack' })); }, 300); },
      onLine: (cb) => { onLine = cb; }, onClose: () => {}, close() {},
    };
    const client = createHostClient({ channel });
    process.env.CC_PTY_HOST = '1';
    const srv = await start({ port: 0, ptyAdopt: async () => ({ ok: false, reason: 'none' }), ptyHost: async () => ({ ok: true, client }) });
    const t0 = Date.now();
    await srv.shutdown();
    const ms = Date.now() - t0;
    await sleep(350); // 假通道延後 300 ms 才 flush：等它落地再看主機收到什麼
    return { ms, writes };
  };
  try {
    const a = await run(true);
    assert.ok(a.writes.includes('kill-all-and-exit'), '(a) 主機收到 kill-all-and-exit');
    assert.ok(a.ms >= 300 && a.ms < 1000, `(a) ack 之後才 resolve：${a.ms} ms`);
    const b = await run(false);
    assert.ok(b.writes.includes('kill-all-and-exit'), '(b) 主機收到 kill-all-and-exit');
    assert.ok(b.ms >= 800 && b.ms <= 1200, `(b) 1000 ms（±200）內 resolve：${b.ms} ms`);
  } finally { delete process.env.CC_PTY_HOST; }
});

// ── AC9.3 ──
const FAKE_MOD = fileURLToPath(new URL('./ptyhost-fake-pty.mjs', import.meta.url));
const CHILD = fileURLToPath(new URL('./ptyhost-crash-child.mjs', import.meta.url));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function controlList(pipe, secret) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipe); let buf = ''; const got = [];
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('control 逾時')); }, 5000);
    sock.on('data', (c) => {
      buf += c; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = decode(buf.slice(0, i)); buf = buf.slice(i + 1); if (m) got.push(m);
        if (m && m.t === 'handshake-reply') sock.write(encode({ t: 'list' }) + '\n');
        if (m && m.t === 'list') { clearTimeout(timer); sock.destroy(); resolve({ list: m, got }); }
      }
    });
    sock.on('error', reject);
    sock.on('connect', () => sock.write(encode({ t: 'handshake', protocol: PROTOCOL_VERSION, secret, role: 'control', pid: process.pid }) + '\n'));
  });
}
async function killHost(pipe, secret, hostPid) {
  await new Promise((res) => {
    const sock = net.connect(pipe); sock.on('error', () => res());
    sock.on('connect', () => sock.write(encode({ t: 'handshake', protocol: PROTOCOL_VERSION, secret, role: 'server', kind: 'test', pid: process.pid }) + '\n'));
    sock.on('data', (c) => { if (String(c).includes('handshake-reply')) { sock.write(encode({ t: 'kill-all-and-exit' }) + '\n'); } });
    sock.on('close', () => res()); setTimeout(res, 4000);
  });
  await until(() => !alive(hostPid), 5000).catch(() => { try { process.kill(hostPid, 'SIGKILL'); } catch { /* */ } });
}

test('AC9.3 伺服器崩潰時 exit 掛鉤只放手不殺主機', async () => {
  for (const how of ['SIGKILL', 'exit(1)']) {
    {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptycrash-'));
    const fakeDir = path.join(home, 'fake'); fs.mkdirSync(fakeDir);
    const env = { ...process.env, CC_HOME: home, CC_PTY_HOST: '1', CC_PTYHOST_PTY_MODULE: FAKE_MOD, CC_PTYHOST_FAKE_DIR: fakeDir,
      CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1', CC_NO_SHELL_PATH: '1' };
    const child = spawnProc(process.execPath, [CHILD], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = ''; child.stdout.on('data', (c) => { out += c; });
    let hostInfo = null, secret = '';
    try {
      await until(() => out.includes('READY'), 20000);
      const pdir = (await until(() => { const c = fs.readdirSync(home, { recursive: true }).find((f) => String(f).endsWith('.json') && /ptyhost/.test(String(f))); return c ? path.join(home, String(c)) : null; }));
      hostInfo = JSON.parse(fs.readFileSync(pdir, 'utf8'));
      secret = fs.readFileSync(pdir.replace(/\.json$/, '.secret'), 'utf8').trim();
      await until(() => fs.existsSync(path.join(fakeDir, 'spawned-1.json'))).catch(() => assert.fail('終端已在主機上 spawn')); // READY 只代表伺服器送出 spawn，主機建好要再等
      const T0 = Date.now();
      if (how === 'SIGKILL') child.kill('SIGKILL'); else child.stdin.write('exit\n');
      await new Promise((r) => child.once('exit', r));
      const info = await until(() => { const i = JSON.parse(fs.readFileSync(pdir, 'utf8')); return i.serverPid === null ? i : null; }, 5000);
      assert.equal(info.serverPid, null);
      assert.ok(info.lastDisconnectAt >= T0, `lastDisconnectAt ${info.lastDisconnectAt} >= ${T0}`);
      assert.equal(info.exiting, false, '主機沒被通知結束');
      await sleep(500);
      assert.ok(alive(hostInfo.pid), '主機行程還在');
      assert.equal(fs.readdirSync(fakeDir).some((f) => f.startsWith('killed-')), false, '沒有任何終端被殺');
      const { list } = await controlList(hostInfo.pipe, secret);
      assert.equal(list.terms.length, 1); assert.equal(list.terms[0].alive, true);
    } finally {
      try { child.kill('SIGKILL'); } catch { /* */ }
      if (hostInfo) await killHost(hostInfo.pipe, secret, hostInfo.pid);
      try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* */ }
    }
    }
  }
});

// T-035 S7：cc web --restart（R11）。AC11.2 用注入的 connect／start／假時鐘；AC11.1 起真的 cc web 子行程（假 PTY 主機、拋棄式 CC_HOME）。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnProc } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptyrestart-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_PTY_HOST = '0'; // 沒有明確打開主機的測試一律走行程內（B22）
const { restartWeb, findCcWebHosts } = await import('../ptyhost/restart.js');
const { encode, decode, PROTOCOL_VERSION } = await import('../ptyhost/protocol.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('until 逾時'); await sleep(20); } };
const CLI = fileURLToPath(new URL('../../bin/cc.js', import.meta.url));
const FAKE_MOD = fileURLToPath(new URL('./ptyhost-fake-pty.mjs', import.meta.url));

// ── AC11.2 ──
function mkDir(name, hosts) {
  const dir = path.join(HOME, name); fs.mkdirSync(dir, { recursive: true });
  for (const h of hosts) fs.writeFileSync(path.join(dir, `${h.hostId}.json`), JSON.stringify({ hostId: h.hostId, pid: process.pid, pipe: 'fake', protocol: PROTOCOL_VERSION, serverKind: 'cc-web', serverPid: 4242, lastDisconnectAt: 1000, exiting: false, ...h.extra }));
  return dir;
}
function fakeEnv({ goneAfterRelease }) {
  const sent = []; let lineCb = () => {}; let closed = false;
  const connect = async () => ({ ok: true, channel: {
    write: (line) => { sent.push(decode(line)); if (goneAfterRelease) setImmediate(() => lineCb(encode({ t: 'server-gone' }))); },
    onLine: (cb) => { lineCb = cb; }, onClose: () => {}, close: () => { closed = true; },
  } });
  const timers = []; // 假時鐘：記下回呼，由測試推進
  const fakeTimers = { setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.cleared = true; } };
  const calls = []; const lines = []; const servers = [];
  const start = async (opts) => { calls.push(opts); return { url: 'http://127.0.0.1:1/', shutdown() {} }; };
  return { connect, timers, fakeTimers, calls, lines, sent, servers, start, log: (s) => lines.push(s), isClosed: () => closed };
}

test('AC11.2 --restart 找不到、多台、逾時非零結束，成功回 null 不 exit', async () => {
  // (a) 0 台：非 cc-web 的主機不算
  { const e = fakeEnv({ goneAfterRelease: true });
    const dir = mkDir('r-a', [{ hostId: 'a00000000001', extra: { serverKind: 'electron' } }, { hostId: 'a00000000002', extra: { serverKind: null } }, { hostId: 'a00000000003', extra: { exiting: true } }]);
    assert.equal(await restartWeb({ ptyhostDir: dir, connect: e.connect, start: e.start, timers: e.fakeTimers, log: e.log }), 1);
    assert.equal(e.calls.length, 0); assert.equal(e.sent.length, 0); assert.ok(e.lines.length >= 1, '印出說明'); }
  // (b) 2 台：列出兩台 hostId，不連線、不起伺服器
  { const e = fakeEnv({ goneAfterRelease: true });
    const dir = mkDir('r-b', [{ hostId: 'b00000000001' }, { hostId: 'b00000000002' }]);
    assert.equal(await restartWeb({ ptyhostDir: dir, connect: e.connect, start: e.start, timers: e.fakeTimers, log: e.log }), 1);
    const out = e.lines.join('\n');
    assert.match(out, /b00000000001/); assert.match(out, /b00000000002/); assert.match(out, /pid=/); assert.match(out, /lastDisconnectAt=/);
    assert.equal(e.calls.length, 0); assert.equal(e.sent.length, 0); }
  // (c) release 後一直不回 server-gone：假時鐘推過 15000 ms
  { const e = fakeEnv({ goneAfterRelease: false });
    const dir = mkDir('r-c', [{ hostId: 'c00000000001' }]);
    const p = restartWeb({ ptyhostDir: dir, connect: e.connect, start: e.start, timers: e.fakeTimers, log: e.log });
    await until(() => e.sent.length === 1);
    assert.deepEqual(e.sent[0], { t: 'release-request' });
    const t = e.timers.find((x) => x.ms === 15000); assert.ok(t, '逾時上限是 15000 ms');
    t.fn();
    assert.equal(await p, 1);
    assert.equal(e.calls.length, 0, '逾時不起新伺服器'); assert.ok(e.isClosed()); }
  // (d) 會回 server-gone：回 null，start 呼叫 1 次，帶 adoptHostId 與 open:true，server 交給呼叫端
  { const e = fakeEnv({ goneAfterRelease: true }); let got = null;
    const dir = mkDir('r-d', [{ hostId: 'd00000000001' }]);
    assert.equal(await restartWeb({ ptyhostDir: dir, connect: e.connect, start: e.start, timers: e.fakeTimers, log: e.log, onServer: (s) => { got = s; } }), null);
    assert.equal(e.calls.length, 1);
    assert.equal(e.calls[0].adoptHostId, 'd00000000001'); assert.equal(e.calls[0].open, true);
    assert.ok(got && got.url, 'server 交給呼叫端'); }
  // 領養失敗（start 丟錯）：回 1
  { const e = fakeEnv({ goneAfterRelease: true });
    const dir = mkDir('r-e', [{ hostId: 'e00000000001' }]);
    assert.equal(await restartWeb({ ptyhostDir: dir, connect: e.connect, start: async () => { throw new Error('領養失敗'); }, timers: e.fakeTimers, log: e.log }), 1);
    assert.match(e.lines.join('\n'), /領養失敗/); }
  // 連不上主機：回 1
  { const e = fakeEnv({ goneAfterRelease: true });
    const dir = mkDir('r-f', [{ hostId: 'f00000000001' }]);
    assert.equal(await restartWeb({ ptyhostDir: dir, connect: async () => ({ ok: false, reason: 'connect-failed' }), start: e.start, timers: e.fakeTimers, log: e.log }), 1);
    assert.equal(e.calls.length, 0); }
  // findCcWebHosts：行程已不在的主機不算
  { const dir = mkDir('r-g', [{ hostId: 'a10000000001' }]);
    assert.equal((await findCcWebHosts({ dir, isAlive: () => false })).length, 0); }

  // bin/cc.js：help 含 --restart；--restart 分支收到 1 才 exit，收到 null 不 exit 並掛三個訊號；不帶旗標的 cc web 分支照舊
  const cli = fs.readFileSync(CLI, 'utf8');
  assert.match(cli, /cc web --restart/);
  const br = cli.slice(cli.indexOf("cmd === 'web' && process.argv.includes('--restart')"), cli.indexOf("} else if (cmd === 'web')"));
  assert.ok(br.length > 50, '找得到 --restart 分支');
  assert.match(br, /if \(code === 1\) process\.exit\(1\)/);
  assert.equal((br.match(/process\.exit\(/g) || []).length, 3, 'exit 只出現在：收到 1、收尾中再按一次、收尾後 exit(0)');
  assert.match(br, /\['SIGINT', 'SIGTERM', 'SIGHUP'\]/); assert.match(br, /12000/);
  assert.doesNotMatch(cli, /waitPty/);
  assert.match(cli, /\} else if \(cmd === 'web'\) \{/); // 不帶旗標的 cc web 分支獨立保留（B23）
  assert.match(cli, /const \{ url, shutdown \} = await start\(\{ open: true \}\);/);
});

test('AC11.2 start({adoptHostId}) 領養失敗就丟錯，不自己起新主機', async () => {
  const { start } = await import('../server/index.js');
  process.env.CC_PTY_HOST = '1';
  let asked = null, hostStarted = false;
  try {
    await assert.rejects(start({ port: 0, adoptHostId: 'h00000000001', ptyAdopt: async (o) => { asked = o; return { ok: false, reason: 'no-candidate' }; }, ptyHost: async () => { hostStarted = true; return { ok: false, reason: 'x' }; } }), /h00000000001/);
    assert.equal(asked.adoptHostId, 'h00000000001'); assert.equal(hostStarted, false);
  } finally { process.env.CC_PTY_HOST = '0'; }
});

// ── AC11.1 ──
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function killHost(pipe, secret, hostPid) {
  await new Promise((res) => {
    const sock = net.connect(pipe); sock.on('error', () => res());
    sock.on('connect', () => sock.write(encode({ t: 'handshake', protocol: PROTOCOL_VERSION, secret, role: 'server', kind: 'test', pid: process.pid }) + '\n'));
    sock.on('data', (c) => { if (String(c).includes('handshake-reply')) sock.write(encode({ t: 'kill-all-and-exit' }) + '\n'); });
    sock.on('close', () => res()); setTimeout(res, 4000);
  });
  await until(() => !alive(hostPid), 5000).catch(() => { try { process.kill(hostPid, 'SIGKILL'); } catch { /* */ } });
}
async function hello(url) {
  const html = await (await fetch(url)).text();
  const token = (html.match(/content="([0-9a-f]{48})"/) || [])[1];
  assert.ok(token, '首頁帶 token');
  const port = new URL(url).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
  const events = [];
  ws.on('message', (raw) => events.push(JSON.parse(raw.toString())));
  await until(() => events.some((m) => m.t === 'hello'), 15000);
  return { ws, events, hello: events.find((m) => m.t === 'hello'), token };
}

test('AC11.1 cc web --restart 接回同一台主機與終端', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptyrestart-e2e-'));
  const fakeDir = path.join(home, 'fake'); fs.mkdirSync(fakeDir);
  const port = await new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); // cc web 不認 PORT=0，挑一個空的固定埠
  const env = { ...process.env, CC_HOME: home, CC_PTY_HOST: '1', CC_PTYHOST_PTY_MODULE: FAKE_MOD, CC_PTYHOST_FAKE_DIR: fakeDir, PORT: String(port),
    CC_BROWSER_BIN: process.execPath, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1', CC_NO_SHELL_PATH: '1' };
  const urlOf = (s) => (s.match(/(?:已啟動|接回 PTY 主機 \w+)：(http:\/\/127\.0\.0\.1:\d+\/)/) || [])[1];
  const run = (args) => { const c = spawnProc(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] }); c.out = ''; c.stdout.on('data', (d) => { c.out += d; }); c.stderr.on('data', (d) => { c.out += d; }); return c; };
  let web = null, restart = null, hostInfo = null, secret = '', pdir = '';
  try {
    web = run(['web']);
    const url1 = await until(() => urlOf(web.out), 30000).catch((e) => { throw new Error(`${e.message}：${web.out}`); });
    const first = await hello(url1);
    first.ws.send(JSON.stringify({ t: 'start', kind: 'shell', cwd: 'home', ref: 'n1' }));
    const U = await until(() => { const e = first.events.find((m) => (m.t === 'started' || m.t === 'term') && (m.id || (m.term && m.term.id))); return e && (e.id || e.term.id); }, 15000);
    pdir = (await until(() => { const c = fs.readdirSync(home, { recursive: true }).find((f) => String(f).endsWith('.json') && /ptyhost/.test(String(f))); return c ? path.join(home, String(c)) : null; }));
    hostInfo = JSON.parse(fs.readFileSync(pdir, 'utf8'));
    secret = fs.readFileSync(pdir.replace(/\.json$/, '.secret'), 'utf8').trim();
    assert.equal(hostInfo.serverKind, 'cc-web');
    await until(() => fs.existsSync(path.join(fakeDir, 'spawned-1.json'))); // started 只代表伺服器送出 spawn，主機建好要再等
    first.ws.close();

    restart = run(['web', '--restart']);
    await until(() => web.exitCode !== null, 20000);
    assert.equal(web.exitCode, 0, `舊伺服器正常結束：${web.out}`);
    const url2 = await until(() => urlOf(restart.out), 30000).catch((e) => { throw new Error(`${e.message}：exit=${restart.exitCode} out=${restart.out}`); });
    assert.equal(restart.exitCode, null, '--restart 的 CLI 行程不 exit（它就是新伺服器）');
    assert.ok(alive(hostInfo.pid), '主機沒有被殺');
    assert.equal(fs.readdirSync(fakeDir).some((f) => f.startsWith('killed-')), false, '終端沒有被殺');
    assert.equal(fs.readdirSync(fakeDir).filter((f) => f.startsWith('spawned-')).length, 1, '沒有另外起終端或新主機');
    const second = await hello(url2);
    const term = second.hello.terms.find((x) => x.id === U);
    assert.ok(term, `新伺服器的 hello.terms 含 U：${JSON.stringify(second.hello.terms)}`);
    assert.equal(term.alive, true);
    if (term.pid !== undefined) assert.ok(term.pid > 0);
    const after = JSON.parse(fs.readFileSync(pdir, 'utf8'));
    assert.equal(after.pid, hostInfo.pid, '同一台主機');
    assert.equal(after.serverKind, 'cc-web'); assert.equal(after.serverPid, restart.pid);
    assert.equal(fs.readdirSync(path.dirname(pdir)).filter((f) => f.endsWith('.json')).length, 1, '沒有新主機');
    second.ws.close();
  } finally {
    for (const c of [web, restart]) { try { if (c && c.exitCode === null) c.kill('SIGKILL'); } catch { /* */ } }
    await sleep(200);
    // 還沒讀到 hostInfo 就失敗（hello 或 started 逾時）時，主機可能已經起來：刪 home 之前先從這次的主機目錄補讀並收掉
    if (!hostInfo) {
      try {
        const c = fs.readdirSync(home, { recursive: true }).find((f) => String(f).endsWith('.json') && /ptyhost/.test(String(f)));
        if (c) {
          const p = path.join(home, String(c));
          hostInfo = JSON.parse(fs.readFileSync(p, 'utf8'));
          try { secret = fs.readFileSync(p.replace(/\.json$/, '.secret'), 'utf8').trim(); } catch { /* 沒有秘密檔就靠下面的 SIGKILL 後備 */ }
        }
      } catch { /* 目錄或檔案不完整 */ }
    }
    if (hostInfo && Number.isInteger(hostInfo.pid)) await killHost(hostInfo.pipe, secret, hostInfo.pid);
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* */ }
  }
});

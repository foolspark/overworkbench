// T-035 S8：三層退化（主機 → 行程內 → none）、ptyMode／ptyReason 欄位、spawn 帶 meta、meta-update。拋棄式 CC_HOME、假 PTY。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptydeg-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_PTYHOST_PTY_MODULE = fileURLToPath(new URL('./ptyhost-fake-pty.mjs', import.meta.url));
const { start } = await import('../server/index.js');
const { startPtyHost } = await import('../ptyhost/client.js');
const { PTYHOST_DIR } = await import('../core/paths.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jsons = () => { try { return fs.readdirSync(PTYHOST_DIR).filter((f) => f.endsWith('.json')); } catch { return []; } };
const mkFake = (log = []) => { const f = (bin, args, o) => { log.push({ bin, args, o }); return { pid: 4242, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; }; f.log = log; return f; };
const api = (srv, p) => fetch(srv.url + p.replace(/^\//, ''), { headers: { 'x-cc-token': srv.token } }).then((x) => x.json());
const hello = (srv) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${srv.url.replace('http', 'ws')}ws?token=${srv.token}`);
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'hello') { ws.close(); resolve(m); } };
  ws.onerror = reject;
});
const fields = (o) => ({ ptyMode: o.ptyMode, ptyReason: o.ptyReason, pty: o.pty });
const openShell = (srv) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${srv.url.replace('http', 'ws')}ws?token=${srv.token}`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'hello') ws.send(JSON.stringify({ t: 'start', kind: 'shell', cwd: HOME, ref: 'r1' }));
    if (m.t === 'started') { ws.close(); resolve(m); }
  };
  ws.onerror = reject;
});

test('AC13.1 ptyMode 與原因出現在 hello 和三支 API', async () => {
  const servers = [];
  const run = async (env, opts) => { process.env.CC_PTY_HOST = env; const s = await start({ port: 0, ...opts }); servers.push(s); return s; };
  const check = async (srv, want) => {
    const h = await hello(srv);
    const got = [fields(h), fields(await api(srv, 'api/health')), fields(await api(srv, 'api/conversations')), fields(await api(srv, 'api/version'))];
    for (const g of got) assert.deepEqual(g, want);
  };
  try {
    await check(await run('1', {}), { ptyMode: 'host', ptyReason: 'env', pty: true });
    await check(await run('0', { loadPty: () => mkFake() }), { ptyMode: 'inproc', ptyReason: 'env', pty: true });
    await check(await run('0', { loadPty: () => null }), { ptyMode: 'none', ptyReason: 'node-pty-unavailable', pty: false });
  } finally {
    for (const s of servers) await s.shutdown({ waitPty: true }).catch(() => {});
    for (let i = 0; i < 60 && jsons().length; i++) await sleep(100);
    process.env.CC_PTY_HOST = '0';
  }
  assert.deepEqual(jsons(), []);
});

test('AC13.2 主機起不來或主機內缺 node-pty 時依序退化', async () => {
  const servers = [];
  const run = async (opts) => { process.env.CC_PTY_HOST = '1'; const s = await start({ port: 0, ...opts }); servers.push(s); return s; };
  try {
    // (a) fork 失敗、握手逾時、協定不符：退回行程內，新終端走行程內 spawn
    for (const [reason, tag] of [['fork-boom', 'fork'], ['handshake-timeout', 'handshake-timeout'], ['protocol-mismatch', 'protocol']]) {
      const log = [];
      const srv = await run({ ptyHost: async () => ({ ok: false, reason }), loadPty: () => mkFake(log) });
      assert.equal(srv.hasPty, true);
      const h = await hello(srv);
      assert.equal(h.ptyMode, 'inproc');
      assert.equal(h.ptyReason, `host-unavailable:${tag}`);
      assert.equal(h.pty, true);
      await openShell(srv);
      assert.equal(log.length, 1, '新終端走行程內 spawn');
    }
    // fork 本身丟例外
    const thrown = await run({ ptyHost: async () => { throw new Error('spawn EACCES'); }, loadPty: () => mkFake() });
    assert.match((await hello(thrown)).ptyReason, /^host-unavailable:/);
    // (b) 主機以結束碼 3 結束（主機內缺 node-pty），行程內也沒有
    const b = await run({ ptyHost: async () => ({ ok: false, reason: 'no-pty' }), loadPty: () => null });
    const hb = await hello(b);
    assert.equal(hb.ptyMode, 'none');
    assert.equal(hb.ptyReason, 'node-pty-unavailable');
    assert.equal(hb.pty, false);
    assert.equal((await api(b, 'api/health')).ptyReason, 'node-pty-unavailable');
    assert.deepEqual(jsons(), [], 'PTYHOST_DIR 沒有連線檔');
    // 真的起一台缺 node-pty 的主機（結束碼 3）：用不存在的假 PTY 模組
    process.env.CC_PTYHOST_PTY_MODULE = path.join(HOME, 'no-such-module.mjs');
    const c = await run({ ptyHost: (o) => startPtyHost(o), loadPty: () => null });
    process.env.CC_PTYHOST_PTY_MODULE = fileURLToPath(new URL('./ptyhost-fake-pty.mjs', import.meta.url));
    const hc = await hello(c);
    assert.equal(hc.ptyMode, 'none');
    assert.equal(hc.ptyReason, 'node-pty-unavailable');
    assert.equal(hc.pty, false);
    assert.deepEqual(jsons(), [], '缺 node-pty 的主機沒留下連線檔');
  } finally {
    for (const s of servers) await s.shutdown({ waitPty: true }).catch(() => {});
    for (let i = 0; i < 60 && jsons().length; i++) await sleep(100);
    process.env.CC_PTY_HOST = '0';
  }
});

test('GAP-1 spawn 帶 meta、pid 與 rebind 推 meta-update', async () => {
  const { TermManager } = await import('../core/pty.js');
  const calls = [];
  const spawnFn = (bin, args, o) => {
    const cbs = [];
    const p = { pid: 0, onData: (cb) => cbs.push(cb), onExit() {}, write() {}, resize() {}, kill() {}, meta: (patch) => calls.push({ patch }) };
    calls.push({ spawn: o });
    p.fire = (d) => { p.pid = 777; cbs.forEach((f) => f(d)); };
    spawnFn.last = p;
    return p;
  };
  const events = [];
  const tm = new TermManager({ spawnFn, onEvent: (t, ev) => events.push(ev.t) });
  const t = tm.startShell({ cwd: HOME, cols: 90, rows: 20 });
  const sp = calls.find((c) => c.spawn).spawn;
  assert.equal(sp.id, t.id, '主機代理 id 與終端 id 一致');
  assert.equal(sp.meta.id, t.id);
  assert.equal(sp.meta.cwd, HOME);
  assert.equal(sp.meta.kind, 'shell');
  assert.equal(sp.meta.cols, 90);
  spawnFn.last.fire('x'); // pid 晚到
  assert.ok(calls.some((c) => c.patch && c.patch.pid === 777), 'pid 到了推 meta-update');
  tm.onEvent(t, { t: 'rebind', sessionId: 'abc', from: null });
  t.sessionId = 'abc';
  tm.onEvent(t, { t: 'rebind', sessionId: 'abc', from: null });
  assert.ok(calls.some((c) => c.patch && c.patch.sessionId === 'abc'), 'rebind 推 meta-update');
});

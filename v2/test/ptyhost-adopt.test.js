// T-035 S5：伺服器領養。拋棄式 CC_HOME、同行程的假 PTY 主機（startHost({ptySpawn})）與記憶體內假通道；主機都在 finally 收掉。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptyadopt-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
const { start } = await import('../server/index.js');
const { startHost } = await import('../ptyhost/host.js');
const { connectHost } = await import('../ptyhost/client.js');
const { adoptHost } = await import('../ptyhost/adopt.js');
const { encodeHandshakeReply, encodeShutdown, PROTOCOL_VERSION } = await import('../ptyhost/protocol.js');
const { PTYHOST_DIR } = await import('../core/paths.js');
const { TermManager } = await import('../core/pty.js');
const agents = await import('../core/agents/index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('until 逾時'); await sleep(20); } };
// 主機先清記憶體的 serverPid、之後才非同步改寫連線檔；領養讀的是連線檔，所以要等磁碟上的也放手了
const released = (host) => {
  if (host.info.serverPid !== null || !host.info.lastDisconnectAt) return false;
  try { const j = JSON.parse(fs.readFileSync(host.connFile, 'utf8')); return j.serverPid == null && j.lastDisconnectAt === host.info.lastDisconnectAt; } catch { return false; }
};
const TERM_RE =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const U = '11111111-2222-4333-8444-555555555555';

// 同行程的假 PTY：onData 註冊的回呼存在 emit 裡，測試用 emit 灌輸出
function makeFakePty() {
  const ptys = [];
  const ptySpawn = () => {
    const cbs = [];
    const p = { pid: 4000 + ptys.length, onData: (cb) => cbs.push(cb), onExit() {}, write() {}, resize() {}, kill() {}, emit: (d) => cbs.forEach((f) => f(d)) };
    ptys.push(p);
    return p;
  };
  return { ptys, ptySpawn };
}
// 以 server 角色連上主機、spawn 一個帶 meta 的終端、灌一段輸出，然後放手（只結束連線）
async function seedHost({ host, dir, fake, meta, first }) {
  const r = await connectHost({ hostId: host.hostId, dir });
  assert.ok(r.ok, `連主機：${r.reason}`);
  r.client.send({ t: 'spawn', id: meta.id, bin: 'x', args: [], env: {}, cwd: HOME, cols: 80, rows: 24, meta });
  await until(() => host.terms.has(meta.id));
  if (first) fake.ptys[0].emit(first);
  return r.client;
}

test('AC6.1 伺服器離線期間輸出仍進主機鏡像', async () => {
  const dir = path.join(HOME, 'a61'); const fake = makeFakePty();
  const host = await startHost({ hostId: 'aaaaaaaaaaaa', ptySpawn: fake.ptySpawn, dir, logDir: path.join(HOME, 'a61log') });
  let adopted = null;
  try {
    const c1 = await seedHost({ host, dir, fake, meta: { id: U, cwd: HOME, title: 't' }, first: 'A' });
    c1.close(); // 伺服器只放手
    await until(() => released(host));
    fake.ptys[0].emit('B'); // 離線期間的輸出
    adopted = await adoptHost({ dir });
    assert.ok(adopted.ok, `領養：${adopted.reason}`);
    const tm = new TermManager({ spawnFn: adopted.client.spawnFn });
    const [t] = tm.adopt(adopted.terms);
    assert.equal(t.id, U);
    const s = await t.screen.snapshotSeq();
    assert.ok(s.text.includes('A') && s.text.includes('B'), `快照含 A 與 B：${JSON.stringify(s.text)}`);
    assert.ok(Number.isInteger(s.seq));
    assert.equal(s.seq, 2);
    assert.equal(typeof (await t.screen.snapshot()), 'string');
  } finally {
    try { adopted?.client?.close(); } catch { /* */ }
    await host.close();
  }
});

test('AC7.1 領養在 hello 前完成，沿用 UUID、meta 與 lastOutAt', async () => {
  const fake = makeFakePty();
  const t0 = Date.now();
  const host = await startHost({ hostId: 'bbbbbbbbbbbb', ptySpawn: fake.ptySpawn, dir: PTYHOST_DIR, logDir: path.join(HOME, 'a71log'), now: () => Date.now() - 1000 });
  const meta = { id: U, sessionId: 'sess-1', agent: 'spyagent', title: '舊標題', cwd: HOME, model: 'opus', kind: 'agent', specDev: 'dev:T-1', pid: 4242 };
  const tracked = [];
  // 假 agent：live.watch 的 track 呼叫記下來（真的 claude adapter 是凍結的，換不掉）
  const unregister = agents.register({ id: 'spyagent', caps: { preassignSessionId: true }, launch: () => ({ bin: 'x', args: [], env: {} }), live: { by: 'pid', watch: () => ({ track: (k) => { tracked.push(k); }, untrack() {}, start() {}, stop() {} }) } });
  let srv = null; let ws = null;
  process.env.CC_PTY_HOST = '1';
  try {
    const c1 = await seedHost({ host, dir: PTYHOST_DIR, fake, meta, first: 'hello' });
    c1.close();
    await until(() => released(host));
    const lastOutAt = host.terms.get(U).lastOutAt;
    assert.ok(lastOutAt >= t0 - 1000 - 50 && lastOutAt <= Date.now() - 900, '主機補的是 1 秒前的輸出時間');
    srv = await start({ port: 0 });
    const events = [];
    const port = new URL(srv.url).port;
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
    ws.on('message', (raw) => events.push(JSON.parse(raw.toString())));
    await until(() => events.some((m) => m.t === 'hello'));
    const hello = events.find((m) => m.t === 'hello');
    const info = hello.terms.find((x) => x.id === U);
    assert.ok(info, 'hello.terms 含原 UUID');
    assert.equal(info.sessionId, 'sess-1'); assert.equal(info.agent, 'spyagent'); assert.equal(info.title, '舊標題');
    assert.equal(info.cwd, HOME); assert.equal(info.model, 'opus'); assert.equal(info.kind, 'agent'); assert.equal(info.specDev, 'dev:T-1');
    assert.equal(info.alive, true);
    assert.deepEqual(tracked, [4242], 'liveTrack 對領養的終端恰好一次');
    assert.equal(events.filter((m) => m.t === 'term' || m.t === 'started').length, 0, '沒有廣播 start 類事件');
    // busy() 同步，lastOutAt 是主機補回的值
    const busy = srv.busyTerms();
    assert.ok(Array.isArray(busy) && !(busy instanceof Promise));
    assert.equal(busy.length, 1); assert.equal(busy[0].id, U); assert.equal(busy[0].lastOutAt, lastOutAt);
    // 新終端：新 UUID，與領養的並存
    ws.send(JSON.stringify({ t: 'start', kind: 'shell', cwd: 'home', ref: 'n1' }));
    await until(() => events.some((m) => m.t === 'started' && m.ref === 'n1'));
    const fresh = events.find((m) => m.t === 'started' && m.ref === 'n1').term;
    assert.match(fresh.id, TERM_RE); assert.notEqual(fresh.id, U);
    assert.equal(srv.terms().length, 2);
  } finally {
    unregister();
    delete process.env.CC_PTY_HOST;
    try { ws?.close(); } catch { /* */ }
    if (srv) await srv.shutdown({ waitPty: true }).catch(() => {});
    await Promise.race([host.close(), sleep(5000)]);
  }
});

test('AC7.1 領養後搬移對話會先 kill 終端（bySession 找得到）', () => {
  const tm = new TermManager({ spawnFn: () => null });
  const killed = [];
  const proxy = { onData() {}, onExit() {}, kill: () => killed.push('k'), snapshotSeq: async () => ({ text: '', seq: 0 }), pid: 7 };
  tm.adopt([{ id: U, meta: { sessionId: 'sess-9', cwd: HOME }, alive: true, lastOutAt: 0, proxy }]);
  const live = tm.bySession('sess-9');
  assert.equal(live?.id, U);
  tm.kill(live.id);
  assert.deepEqual(killed, ['k']);
  assert.equal(tm.get(U), null);
});

test('AC7.2 領養挑選、失效刪檔、逾時略過、不相容主機 shutdown，且 busy 以補回的 lastOutAt 判斷 3 秒邊界', async () => {
  const N = Date.now();
  const L = (i) => `0000000000${i}`.slice(-12);
  const ids = { E: L(1), F: L(2), B: L(3), A: L(4), C: L(5), D: L(6) };
  const pipeOf = (k) => `fake-pipe-${k}`;
  const mk = (k, extra) => ({ hostId: ids[k], pid: 900 + k.charCodeAt(0), pipe: pipeOf(k), protocol: PROTOCOL_VERSION, serverKind: null, serverPid: null, exiting: false, ...extra });
  const files = new Map([
    ['E', mk('E', { lastDisconnectAt: 6000 })], ['F', mk('F', { lastDisconnectAt: 5000 })], ['B', mk('B', { lastDisconnectAt: 4000 })],
    ['A', mk('A', { lastDisconnectAt: 3000 })], ['C', mk('C', { lastDisconnectAt: 7000, exiting: true })], ['D', mk('D', { lastDisconnectAt: 8000, protocol: 99 })],
  ]);
  const byId = (id) => [...files.entries()].find(([, v]) => v.hostId === id);
  const removed = [];
  const io = {
    list: async () => [...files.values()].map((v) => v.hostId),
    readConn: async (id) => { const e = byId(id); return e ? e[1] : null; },
    readSecret: async (id) => `secret-${id}`,
    remove: async (id) => { removed.push(id); const e = byId(id); if (e) files.delete(e[0]); },
  };
  // 假時鐘：只在 advance 時觸發到期的計時器
  let clock = 0; let seq = 0; const timers = new Map();
  const setTimeoutFn = (fn, ms) => { const id = ++seq; timers.set(id, { at: clock + ms, fn, ms }); return id; };
  const clearTimeoutFn = (id) => { timers.delete(id); };
  const advance = (ms) => { clock += ms; for (const [id, t] of [...timers]) if (t.at <= clock) { timers.delete(id); t.fn(); } };
  const probe = (port) => new Promise((resolve) => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); resolve(true); }); s.once('error', () => resolve(false)); });
  const freePort = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const order = []; const opened = []; const listenedEarly = [];
  const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002';
  const openChannel = async (pipe) => {
    const k = pipe.slice('fake-pipe-'.length);
    opened.push(k); order.push(`open ${k}`);
    listenedEarly.push(await probe(freePort)); // 領養完成前不可已 listen
    if (k === 'E') throw new Error('ENOENT');
    let onLine = () => {}; let onClose = () => {}; let closed = false;
    const close = () => { if (!closed) { closed = true; order.push(`close ${k}`); onClose(); } };
    const reply = (m) => queueMicrotask(() => onLine(m));
    return {
      onLine: (cb) => { onLine = cb; }, onClose: (cb) => { onClose = cb; }, close,
      write: (line) => {
        const m = JSON.parse(line);
        if (m.t === 'handshake') {
          if (k === 'F') return; // 握手不回
          if (k === 'D') { order.push('D mismatch'); return reply(JSON.stringify({ t: 'handshake-reply', ok: false, reason: 'protocol-mismatch', protocol: 1 })); }
          return reply(encodeHandshakeReply({ ok: true }));
        }
        if (m.t === 'shutdown') { order.push('D shutdown'); assert.equal(line, encodeShutdown()); setTimeout(close, 20); return; }
        if (m.t === 'list' && k === 'B') {
          reply(JSON.stringify({ t: 'list', terms: [
            { id: T1, meta: { cwd: HOME, title: 'one' }, alive: true, lastOutAt: N - 2999, seq: 1 },
            { id: T2, meta: { cwd: HOME, title: 'two' }, alive: true, lastOutAt: N - 3001, seq: 1 },
          ] }));
        }
      },
    };
  };
  const logs = [];
  process.env.CC_PTY_HOST = '1';
  let srv = null;
  try {
    const starting = start({
      port: freePort,
      ptyAdopt: (o) => adoptHost({ ...o, dir: 'virtual', io, isAlive: () => true, openChannel, setTimeoutFn, clearTimeoutFn, log: (m) => { logs.push(m); o.log?.(m); } }),
      ptyHost: async () => ({ ok: false, reason: 'no new host in this test' }),
    });
    await until(() => [...timers.values()].some((t) => t.ms === 3000)); // F 的握手上限已開始計時
    assert.ok(order.indexOf('close D') >= 0 && order.indexOf('close D') < order.indexOf('open F'), 'D close 之後才連下一台');
    advance(3000);
    srv = await starting;
    // E：連線檔與秘密檔（io.remove 同時刪兩者）被刪；F 略過、檔案還在
    assert.deepEqual(removed, [ids.E]);
    assert.ok(byId(ids.F), 'F 的檔案還在');
    assert.deepEqual([...new Set(opened)].sort(), ['B', 'D', 'E', 'F']);
    assert.ok(!opened.includes('A') && !opened.includes('C'), 'A、C 沒被連線');
    assert.ok(order.indexOf('D mismatch') < order.indexOf('D shutdown') && order.indexOf('D shutdown') < order.indexOf('close D'));
    assert.ok(logs.some((l) => l.includes(ids.A)) && logs.some((l) => l.includes(ids.F)), 'log 記下略過 A 和 F');
    assert.ok(listenedEarly.every((x) => x === false), 'listen 發生在領養都完成之後');
    assert.equal(await probe(freePort), true, '領養完成後才 listen');
    // busy()：同步，3 秒邊界以補回的 lastOutAt 判斷
    const realNow = Date.now; Date.now = () => N;
    let busy; try { busy = srv.busyTerms(); } finally { Date.now = realNow; }
    assert.ok(Array.isArray(busy));
    assert.deepEqual(busy.map((x) => x.id), [T1]);
    assert.equal(busy[0].lastOutAt, N - 2999);
  } finally {
    delete process.env.CC_PTY_HOST;
    if (srv) await srv.shutdown({ waitPty: true }).catch(() => {});
    try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ }
  }
});

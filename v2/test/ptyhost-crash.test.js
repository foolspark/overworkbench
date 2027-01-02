// T-035 S9：主機中途崩潰（R14、D16）。拋棄式 CC_HOME、記憶體內假通道（不起真的主機）、假行程內 PTY；CC_PTY_HOST=1 但主機都是注入的假的。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptycrash-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
const { start } = await import('../server/index.js');
const { createHostClient, createDeferredPty } = await import('../ptyhost/client.js');
const { encodeOut } = await import('../ptyhost/protocol.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('until 逾時'); await sleep(10); } };
const SHELL = () => ({ bin: 'sh', args: [], env: {} });

// 記憶體內假主機：收到的訊息記在 sent；kill() 模擬主機行程被殺（通道非預期 close）
function fakeHost(pidBase) {
  let onLine = () => {}, onClose = () => {}, closed = false;
  const sent = [];
  const channel = {
    write: (line) => {
      const m = JSON.parse(line); sent.push(m);
      if (m.t === 'spawn') queueMicrotask(() => onLine(JSON.stringify({ t: 'pid', id: m.id, pid: pidBase + sent.filter((x) => x.t === 'spawn').length })));
    },
    onLine: (cb) => { onLine = cb; }, onClose: (cb) => { onClose = cb; },
    close: () => { if (!closed) { closed = true; onClose(); } },
  };
  const client = createHostClient({ channel });
  return { client, sent, kill: () => channel.close(), emit: (line) => onLine(line), types: () => sent.map((m) => m.t) };
}

async function withServer(opts, fn) {
  process.env.CC_PTY_HOST = '1';
  const srv = await start({ port: 0, ptyAdopt: async () => ({ ok: false, reason: 'none' }), ...opts });
  const sockets = [];
  const connect = async () => {
    const events = [];
    const ws = new WebSocket(`ws://127.0.0.1:${new URL(srv.url).port}/ws?token=${srv.token}`);
    ws.on('message', (raw) => events.push(JSON.parse(raw.toString())));
    sockets.push(ws);
    await until(() => events.some((m) => m.t === 'hello'));
    return { ws, events };
  };
  const health = async () => (await fetch(new URL('/api/health', srv.url), { headers: { 'x-cc-token': srv.token } })).json();
  try { await fn({ srv, connect, health }); }
  finally {
    delete process.env.CC_PTY_HOST;
    for (const w of sockets) { try { w.close(); } catch { /* */ } }
    await srv.shutdown({ waitPty: true }).catch(() => {});
  }
}

test('AC14.2 主機重起失敗時代理改接行程內且只重起一次', async () => {
  const hostA = fakeHost(1000);
  let restarts = 0; const inprocCalls = []; const ptys = [];
  const loadPty = async () => (bin, args, opts) => {
    const rec = { bin, args, opts, ops: [], pid: 0, dataCbs: [] };
    const p = { get pid() { return rec.pid; }, onData: (cb) => rec.dataCbs.push(cb), onExit() {}, write: (d) => rec.ops.push(['write', d]), resize: (c, r) => rec.ops.push(['resize', c, r]), kill() {} };
    inprocCalls.push([bin, args, opts]); ptys.push(rec);
    return p;
  };
  await withServer({
    ptyHost: async () => ({ ok: true, client: hostA.client }),
    ptyRestart: async () => { restarts++; return { ok: false, reason: 'fork-fail' }; },
    loadPty,
  }, async ({ srv, health }) => {
    assert.equal((await health()).ptyMode, 'host');
    hostA.kill(); // 主機崩潰
    assert.equal(restarts, 0, '崩潰當下不重起，等下次新開對話');
    const t = srv.termMgr.startShell({ cwd: HOME }, SHELL);
    const pty0 = t.pty;
    t.pty.write('x'); t.pty.resize(100, 30); // 同步呼叫，這時主機重起還沒結束
    await until(() => ptys.length === 1);
    assert.equal(t.pty, pty0, 't.pty 是同一個物件');
    assert.deepEqual(ptys[0].ops, [['write', 'x'], ['resize', 100, 30]], '排隊的輸入依序送進行程內 PTY');
    const orig = hostA.sent.find((m) => m.t === 'spawn'); void orig;
    assert.equal(inprocCalls[0][0], 'sh'); assert.deepEqual(inprocCalls[0][1], []);
    assert.equal(inprocCalls[0][2].cwd, HOME); assert.equal(inprocCalls[0][2].cols, 100); assert.equal(inprocCalls[0][2].id, t.id);
    // pid 晚到：第一次輸出時由 TermManager 補上
    assert.equal(t.pid, undefined);
    ptys[0].pid = 4321; ptys[0].dataCbs.forEach((f) => f('hi'));
    assert.equal(t.pid, 4321);
    const h = await health();
    assert.equal(h.ptyMode, 'inproc'); assert.equal(h.ptyReason, 'host-crashed');
    // 第二個對話：直接走行程內，不再重起
    const t2 = srv.termMgr.startShell({ cwd: HOME }, SHELL);
    t2.pty.write('y');
    assert.equal(ptys.length, 2);
    assert.deepEqual(ptys[1].ops, [['write', 'y']]);
    assert.equal(restarts, 1, '重起函式總共只被呼叫 1 次');
  });
});

test('AC14.3 主機崩潰時寫 [cc] 說明，新開對話重起主機並送出排隊的輸入', async () => {
  const hostA = fakeHost(1000), hostB = fakeHost(2000);
  let restarts = 0, loads = 0;
  await withServer({
    ptyHost: async () => ({ ok: true, client: hostA.client }),
    ptyRestart: async () => { restarts++; return { ok: true, client: hostB.client }; },
    loadPty: async () => { loads++; return null; },
  }, async ({ srv, connect, health }) => {
    const { ws, events } = await connect();
    const a = srv.termMgr.startShell({ cwd: HOME }, SHELL), b = srv.termMgr.startShell({ cwd: HOME }, SHELL);
    for (const t of [a, b]) ws.send(JSON.stringify({ t: 'attach', id: t.id }));
    await sleep(100);
    const before = events.length;
    hostA.kill(); // 主機行程被殺
    await until(() => events.filter((m) => m.t === 'out' && m.d.includes('[cc] PTY 主機已結束')).length === 2);
    const after = events.slice(before);
    for (const t of [a, b]) {
      assert.equal(t.alive, false);
      assert.ok(after.some((m) => m.t === 'exit' && m.id === t.id), '廣播 exit');
      assert.equal(after.filter((m) => m.t === 'out' && m.id === t.id && m.d.includes('[cc] PTY 主機已結束')).length, 1);
    }
    assert.equal(restarts, 0); assert.equal(loads, 0);
    assert.deepEqual(hostB.types(), [], '崩潰當下新主機沒有收到任何東西（沒有 resume／spawn）');
    // 新開對話：重起主機，排隊的輸入依序送出
    const c = srv.termMgr.startShell({ cwd: HOME }, SHELL);
    const pty0 = c.pty;
    c.pty.write('x'); c.pty.resize(100, 30);
    ws.send(JSON.stringify({ t: 'attach', id: c.id }));
    await until(() => hostB.types().length === 3);
    assert.equal(c.pty, pty0, 't.pty 是同一個物件');
    assert.deepEqual(hostB.types(), ['spawn', 'write', 'resize']);
    assert.equal(hostB.sent[1].data, 'x'); assert.equal(hostB.sent[2].cols, 100); assert.equal(hostB.sent[2].rows, 30);
    assert.equal(restarts, 1);
    await until(() => c.pty.pid === 2001);
    const n0 = events.length;
    hostB.emit(encodeOut(c.id, 1, 'hi'));
    await until(() => events.slice(n0).some((m) => m.t === 'out' && m.id === c.id && m.d === 'hi'));
    assert.equal(a.alive, false); assert.equal(b.alive, false);
    assert.equal((await health()).ptyMode, 'host');
    assert.equal(loads, 0);
  });
});

test('AC14.3 release 之後的 close 與收尾的 close 不算崩潰', async () => {
  // 1) released（伺服器自己放手）：不通知
  const h1 = fakeHost(10); const calls1 = [];
  h1.client.onCrash((e) => calls1.push(e));
  h1.client.released = true; h1.kill();
  assert.deepEqual(calls1, []);
  // 2) 收到 killed 之後的 close：不通知
  const h2 = fakeHost(20); const calls2 = [];
  h2.client.onCrash((e) => calls2.push(e));
  h2.emit(JSON.stringify({ t: 'killed', pending: 0 })); h2.kill();
  assert.deepEqual(calls2, []);
  // 3) 非預期 close：通知，帶崩潰時還活著的終端 id
  const h3 = fakeHost(30); const calls3 = [];
  h3.client.onCrash((e) => calls3.push(e));
  h3.client.spawnFn('sh', [], { id: 'T1' }); h3.kill();
  assert.deepEqual(calls3, [{ ids: ['T1'] }]);
});

test('登記 crash 回呼前就非預期斷線：登記時補送；release／killed 之後的 close 登記時也不補', () => {
  const h = fakeHost(40); h.client.spawnFn('sh', [], { id: 'T9' }); h.kill();
  const calls = []; h.client.onCrash((e) => calls.push(e));
  assert.deepEqual(calls, [{ ids: ['T9'] }]);
  const r = fakeHost(50); r.client.released = true; r.kill();
  const rc = []; r.client.onCrash((e) => rc.push(e));
  assert.deepEqual(rc, []);
  const k = fakeHost(60); k.emit(JSON.stringify({ t: 'kill-all-ack' })); k.kill();
  const kc = []; k.client.onCrash((e) => kc.push(e));
  assert.deepEqual(kc, []);
});

test('延遲代理依序送出排隊的操作，失敗時以錯誤結束', () => {
  const d = createDeferredPty(); const log = [];
  const exits = []; d.onExit((e) => exits.push(e));
  d.write('a'); d.resize(1, 2); d.kill();
  d.bind({ pid: 9, onData() {}, onExit() {}, write: (x) => log.push(['w', x]), resize: (c, r) => log.push(['r', c, r]), kill: () => log.push(['k']) });
  assert.deepEqual(log, [['w', 'a'], ['r', 1, 2], ['k']]);
  assert.equal(d.pid, 9);
  const f = createDeferredPty(); const fe = []; f.onExit((e) => fe.push(e)); f.write('z'); f.fail('host-crashed');
  assert.deepEqual(fe, [{ exitCode: null, error: 'host-crashed' }]);
  assert.equal(f.alive, false);
});

test('延遲代理的 remove：真正的 PTY 沒有 remove（行程內 node-pty）就退回 kill，綁定前後都一樣', () => {
  const inproc = () => { const p = { kills: 0, pid: 1, onData() {}, onExit() {}, write() {}, resize() {}, kill: () => { p.kills++; } }; return p; };
  const a = createDeferredPty(); a.remove(); const ra = inproc(); a.bind(ra);
  assert.equal(ra.kills, 1, '綁定前排隊的 remove 重播時改呼叫 kill');
  const b = createDeferredPty(); const rb = inproc(); b.bind(rb); b.remove();
  assert.equal(rb.kills, 1, '綁定後的 remove 改呼叫 kill');
  const c = createDeferredPty(); const rc = { ...inproc(), removes: 0, remove() { rc.removes++; } }; c.bind(rc); c.remove();
  assert.deepEqual([rc.removes, rc.kills], [1, 0], '有 remove（主機代理）就用 remove');
});

test('AC3.3 listen 前主機通道中斷不會丟 TDZ 錯誤', async () => {
  const errs = [];
  const onErr = (e) => errs.push(e);
  process.on('uncaughtException', onErr);
  const h = fakeHost(8800);
  let restarts = 0;
  const loadPty = async () => () => ({ pid: 1, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  let killed = false, killedBeforeListen = false, listened = false;
  // 通道在啟動途中（hookCrash 接上之後、listen 完成之前）中斷：掃描對話時觸發
  const kill = () => { if (!killed) { killed = true; killedBeforeListen = !listened; h.kill(); } };
  process.env.CC_PTY_HOST = '1';
  let srv = null, err = null;
  try {
    srv = await start({
      port: 0, ptyAdopt: async () => ({ ok: true, client: h.client }),
      ptyRestart: async () => { restarts++; return { ok: false, reason: 'fork-fail' }; }, loadPty,
      scanConvs: async () => { kill(); return []; },
    });
    listened = true;
    await sleep(50);
    // hookCrash 讀得到 closing：崩潰被當成崩潰處理（hostState=down），下次新開對話才會走重起；TDZ 被 client 的 try/catch 吞掉時 restarts 會是 0
    srv.termMgr.startShell({ cwd: HOME }, SHELL);
    await until(() => restarts === 1);
  } catch (e) { err = e; }
  finally {
    delete process.env.CC_PTY_HOST;
    process.off('uncaughtException', onErr);
    if (srv) await srv.shutdown({ waitPty: true }).catch(() => {});
  }
  assert.ok(!(err instanceof ReferenceError), `不該是 ReferenceError：${err && err.message}`);
  assert.deepEqual(errs.filter((e) => e instanceof ReferenceError), [], '沒有 uncaughtException 的 ReferenceError');
  assert.ok(killed, '通道確實被中斷過');
  assert.ok(killedBeforeListen, '中斷發生在 listen 完成之前');
  assert.equal(restarts, 1, '早期崩潰有被 hookCrash 處理（下次新開對話重起一次）');
});

test('主機重起與行程內 PTY 都失敗時 TermManager 改成不可用並通知前端重讀', async () => {
  const hostA = fakeHost(1000);
  await withServer({
    ptyHost: async () => ({ ok: true, client: hostA.client }),
    ptyRestart: async () => ({ ok: false, reason: 'fork-fail' }),
    loadPty: async () => null,
  }, async ({ srv, connect, health }) => {
    const { events } = await connect();
    hostA.kill();
    const t = srv.termMgr.startShell({ cwd: HOME }, SHELL);
    await until(() => t.alive === false || srv.termMgr.available === false);
    await until(() => srv.termMgr.available === false);
    const h = await health();
    assert.equal(h.ptyMode, 'none');
    await until(() => events.some((m) => m.t === 'changed' && m.what === 'conversations'));
    const r = await (await fetch(new URL('/api/conversations', srv.url), { headers: { 'x-cc-token': srv.token } })).json();
    assert.equal(r.pty, false, '/api/conversations 回報 PTY 不可用');
  });
});

test('關閉伺服器後才完成的主機重起：不再 spawn，新主機也收掉', async () => {
  const hostA = fakeHost(1000), hostB = fakeHost(2000);
  let release; const gate = new Promise((r) => { release = r; });
  let srvRef = null;
  await withServer({
    ptyHost: async () => ({ ok: true, client: hostA.client }),
    ptyRestart: async () => { await gate; return { ok: true, client: hostB.client }; },
    loadPty: async () => null,
  }, async ({ srv }) => {
    srvRef = srv;
    hostA.kill();
    srv.termMgr.startShell({ cwd: HOME }, SHELL); // 觸發 recover，卡在 ptyRestart
    await sleep(20);
    await srv.shutdown();
    release();
    await sleep(50);
    assert.ok(!hostB.types().includes('spawn'), `關閉後新主機不該收到 spawn：${hostB.types().join(',')}`);
    assert.ok(hostB.types().includes('kill-all-and-exit'), '關閉期間才拿到的新主機要收掉');
  });
  void srvRef;
});

test('cc web --restart 指定主機時，CC_PTY_HOST=0 也先領養它並回報主機模式', async () => {
  const hostA = fakeHost(1000);
  process.env.CC_PTY_HOST = '0';
  let asked = null;
  const srv = await start({ port: 0, adoptHostId: 'a1b2c3d4e5f6', ptyAdopt: async (o) => { asked = o; return { ok: true, client: hostA.client, terms: [] }; }, loadPty: async () => { throw new Error('不該退回行程內'); } });
  try {
    assert.equal(asked && asked.adoptHostId, 'a1b2c3d4e5f6', '有照指定的主機領養');
    const h = await (await fetch(new URL('/api/health', srv.url), { headers: { 'x-cc-token': srv.token } })).json();
    assert.equal(h.ptyMode, 'host');
    assert.equal(srv.hasPty, true);
  } finally {
    delete process.env.CC_PTY_HOST;
    await srv.shutdown({ release: true }).catch(() => {});
  }
});

test('cc web --restart 指定主機但 CC_PTY_HOST=0 且領養失敗時，啟動失敗而不是回報成功', async () => {
  process.env.CC_PTY_HOST = '0';
  try {
    await assert.rejects(start({ port: 0, adoptHostId: 'a1b2c3d4e5f6', ptyAdopt: async () => ({ ok: false, reason: 'no-candidate' }) }), /領養 PTY 主機/);
  } finally { delete process.env.CC_PTY_HOST; }
});

// 領養一台假主機上的一個活終端；attach 後主機收到 snapshot 請求，由測試決定何時回
async function withAdopted(fn) {
  const hostA = fakeHost(1000);
  const ID = '77777777-2222-4333-8444-555555555555';
  await withServer({
    ptyAdopt: async () => {
      const p = hostA.client.list();
      hostA.emit(JSON.stringify({ t: 'list', terms: [{ id: ID, meta: { id: ID, cwd: HOME, title: 't' }, alive: true, lastOutAt: 0, seq: 3 }] }));
      return { ok: true, client: hostA.client, terms: await p };
    },
    ptyHost: async () => ({ ok: false, reason: 'n/a' }),
  }, async (ctx) => {
    const { ws, events } = await ctx.connect();
    ws.send(JSON.stringify({ t: 'attach', id: ID }));
    await until(() => hostA.types().includes('snapshot'));
    const reply = (text, seq) => hostA.emit(JSON.stringify({ t: 'snapshot', id: ID, text, seq }));
    await fn({ ...ctx, hostA, ID, events, reply });
  });
}

test('replay 等快照期間終端被收掉：回 gone，不送過期的 replay', async () => {
  await withAdopted(async ({ srv, ID, events, reply }) => {
    srv.termMgr.kill(ID);
    reply('OLD', 3);
    await until(() => events.some((m) => m.id === ID && (m.t === 'gone' || m.t === 'replay')));
    await sleep(50);
    assert.ok(!events.some((m) => m.t === 'replay' && m.id === ID), '不送過期的 replay');
    assert.ok(events.some((m) => m.t === 'gone' && m.id === ID), '改送 gone');
  });
});

test('replay 等快照期間終端結束：exit 排在 replay 之後送', async () => {
  await withAdopted(async ({ hostA, ID, events, reply }) => {
    hostA.emit(JSON.stringify({ t: 'out', id: ID, data: 'Z', seq: 4 }));
    hostA.emit(JSON.stringify({ t: 'exit', id: ID, exitCode: 0 }));
    await sleep(30);
    reply('ABCZ', 4);
    await until(() => events.some((m) => m.t === 'replay' && m.id === ID));
    await sleep(50);
    const flow = events.filter((m) => m.id === ID && ['replay', 'out', 'exit'].includes(m.t)).map((m) => m.t);
    assert.deepEqual(flow, ['replay', 'exit'], `順序：${flow.join(',')}`);
  });
});

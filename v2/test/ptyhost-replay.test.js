// T-035 S18：WS attach 的非同步 replay（replayTo 依 seq 去重）。拋棄式 CC_HOME、同行程的假 PTY 主機；主機都在 finally 收掉。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptyreplay-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
const { start } = await import('../server/index.js');
const { startHost } = await import('../ptyhost/host.js');
const { connectHost } = await import('../ptyhost/client.js');
const { adoptHost } = await import('../ptyhost/adopt.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('until 逾時'); await sleep(20); } };
const U = '11111111-2222-4333-8444-555555555555';
const GHOST = '99999999-8888-4777-8666-555555555555';

test('AC6.2 replayTo 依 seq 去重補送不重複不亂序，attach 不 spawn、不存在的 id 回 gone', async () => {
  const dir = path.join(HOME, 'a62'); const cbs = []; let spawns = 0;
  const ptySpawn = () => { spawns++; return { pid: 4100, onData: (cb) => cbs.push(cb), onExit() {}, write() {}, resize() {}, kill() {}, emit: (d) => cbs.forEach((f) => f(d)) }; };
  const emit = (d) => cbs.forEach((f) => f(d));
  const host = await startHost({ hostId: 'cccccccccccc', ptySpawn, dir, logDir: path.join(HOME, 'a62log') });
  let srv = null; let ws = null;
  process.env.CC_PTY_HOST = '1';
  try {
    const r = await connectHost({ hostId: host.hostId, dir });
    assert.ok(r.ok, `連主機：${r.reason}`);
    r.client.send({ t: 'spawn', id: U, bin: 'x', args: [], env: {}, cwd: HOME, cols: 80, rows: 24, meta: { id: U, sessionId: 'sess-62', cwd: HOME, title: 't' } });
    await until(() => host.terms.has(U));
    for (const ch of 'ABCDE') emit(ch);
    await until(() => host.terms.get(U).seq === 5);
    r.client.close();
    await until(() => host.info.serverPid === null);
    assert.equal(spawns, 1);

    let pushes = ['F', 'G'];
    // 快照回應延後 50ms；延後期間推 pushes[0]（含進快照）與 pushes[1]（快照之後）
    const slow = (a) => { for (const e of a.terms) { const real = e.proxy.snapshotSeq; e.proxy.snapshotSeq = async () => { emit(pushes[0]); const s = await real(); emit(pushes[1]); await sleep(50); return s; }; } return a; };
    srv = await start({ port: 0, ptyAdopt: async (o) => slow(await adoptHost({ ...o, dir })), ptyHost: async () => ({ ok: false, reason: 'n/a' }) });
    const events = [];
    ws = new WebSocket(`ws://127.0.0.1:${new URL(srv.url).port}/ws?token=${srv.token}`);
    ws.on('message', (raw) => events.push(JSON.parse(raw.toString())));
    await until(() => events.some((m) => m.t === 'hello'));
    const flow = () => events.filter((m) => (m.t === 'replay' || m.t === 'out') && m.id === U);

    // 路徑一：attach
    ws.send(JSON.stringify({ t: 'attach', id: U }));
    await until(() => flow().length >= 2);
    await sleep(150);
    let f = flow();
    assert.deepEqual(f.map((m) => m.t), ['replay', 'out'], `恰好一則 replay 再一則 out：${JSON.stringify(f)}`);
    assert.ok(f[0].d.includes('ABCDEF') && !f[0].d.includes('G'), `replay 內容：${JSON.stringify(f[0].d)}`);
    assert.equal(f[1].d, 'G');
    assert.ok(!('seq' in f[0]) && !('seq' in f[1]), '送前端的訊息不帶 seq');

    // 路徑二：以同一筆對話 start（走 bySession 的 replay）
    events.length = 0; pushes = ['H', 'I'];
    ws.send(JSON.stringify({ t: 'start', sessionId: 'sess-62', ref: 'r2' }));
    await until(() => flow().length >= 2);
    await sleep(150);
    f = flow();
    assert.deepEqual(f.map((m) => m.t), ['replay', 'out'], `第二條路徑：${JSON.stringify(f)}`);
    assert.ok(f[0].d.includes('ABCDEFGH') && !f[0].d.includes('I'), `replay 內容：${JSON.stringify(f[0].d)}`);
    assert.equal(f[1].d, 'I');
    assert.ok(events.some((m) => m.t === 'started' && m.ref === 'r2'));

    // 不存在的 id：gone
    events.length = 0;
    ws.send(JSON.stringify({ t: 'attach', id: GHOST }));
    await until(() => events.some((m) => m.t === 'gone'));
    assert.equal(events.find((m) => m.t === 'gone').id, GHOST);
    assert.equal(spawns, 1, '主機 spawn 次數沒有增加');
    assert.equal(host.terms.size, 1, '主機終端數維持 1');
    assert.equal(srv.terms().length, 1);
  } finally {
    delete process.env.CC_PTY_HOST;
    try { ws?.close(); } catch { /* */ }
    if (srv) await srv.shutdown({ waitPty: true }).catch(() => {});
    await Promise.race([host.close(), sleep(5000)]);
  }
});

// T-036 S1：WS 例外路徑的特性測試（拆檔前補好，之後每個搬檔切片都要綠）。
// 真 start()＋假 PTY＋假 tailscale＋拋棄式 CC_HOME；用 start() 的測試專用選項 testHooks 把競態卡在指定位置：
//   beforeStartSpawn({ sessionId, shell })：start 與 shell start 的 await 之後、clients.has(c) 檢查之前（回 Promise 會被 await）
//   beforeWsRegister(ws, req)：gate.check 放行後、連線加進 clients 之前（回 Promise 會被 await）
//   onWsHub({ clients })：拿到 index.js 建立的 clients Set 參照
// 在 Windows 也會跑（不 skip）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-wsedge-')));
process.env.CC_HOME = HOME;
process.env.CC_CLAUDE_BIN = path.join(HOME, 'bin', 'claude');
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
const TS_BIN = fileURLToPath(new URL('./fake-tailscale.cjs', import.meta.url));
const DNS = 'my-mac.tail1234.ts.net', LOGIN = 'owner@example.com', HOST = DNS + ':8443';
const STATUS = JSON.stringify({ BackendState: 'Running', Self: { DNSName: DNS + '.', UserID: 42, OS: 'macOS', Online: true }, User: { 42: { LoginName: LOGIN } }, Peer: {} });
process.env.FAKE_TS_DIR = HOME;
process.env.CC_TAILSCALE_BIN = TS_BIN;
fs.writeFileSync(path.join(HOME, 'tailscale-status.json'), STATUS);
// 遠端存取插件開著（設定檔先寫好，start() 時遠端入口就會開）
fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ theme: 'dark', plugins: { remote: true } }));

const SNAP = new URL('./ws-sequence.snap.json', import.meta.url);
const SID = '36363636-0000-4000-8000-0000000000a1';
const SID_B = '36363636-0000-4000-8000-0000000000a2';
const PROJ = path.join(HOME, 'work', 'e');
const COOKIE_VAL = 'ws-edge-device-cookie-value-0123456789';
const remote = await import('../core/remote.js');
const { start } = await import('../server/index.js');

let srv, port, hubClients;
const hooks = { onWsHub: (h) => { hubClients = h.clients; } };
const spawned = [];
const fakePty = () => { spawned.push(1); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const opened = new Set();
const crashes = [];
const onCrash = (e) => crashes.push(e);
process.on('uncaughtException', onCrash); process.on('unhandledRejection', onCrash);

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  opened.add(ws);
  const got = [], waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  const c = {
    ws, got,
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 5000) => new Promise((resolve, reject) => { waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息；已收到：' + JSON.stringify(got.slice(-6)))), ms).unref(); }),
  };
  c.ready = new Promise((resolve, reject) => { ws.once('message', () => resolve(c)); ws.once('error', reject); }); // 第一則一定是 hello：ready＝已收到 hello
  return c;
}
async function hello() { const c = await client().ready; return c; }
const until = async (fn, ms = 3000) => { for (const end = Date.now() + ms; !fn() && Date.now() < end;) await sleep(20); };
function httpReq(p, method, headers, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers, agent: false }, (res) => { let b = ''; res.setEncoding('utf8'); res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    r.on('error', reject); r.end(body);
  });
}

before(async () => {
  fs.mkdirSync(PROJ, { recursive: true });
  const dir = path.join(HOME, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID, cwd: PROJ, timestamp: '2026-11-14T00:00:00Z', message: { role: 'user', content: '邊界' } }) + '\n');
  fs.writeFileSync(path.join(dir, SID_B + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID_B, cwd: PROJ, timestamp: '2026-11-14T00:00:00Z', message: { role: 'user', content: '邊界二' } }) + '\n');
  srv = await start({
    port: 0, ptySpawn: fakePty, testHooks: hooks,
    remote: { serveTimeout: 700, peerProbe: async () => true },
  });
  await srv.remote.settled();
  port = new URL(srv.url).port;
});
after(async () => {
  process.off('uncaughtException', onCrash); process.off('unhandledRejection', onCrash);
  for (const ws of opened) { try { ws.terminate(); } catch { /* */ } }
  await srv?.shutdown();
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ }
});

test('AC1.2 同 sessionId 並行 start 只開一個終端', async () => {
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8')).concurrentStart;
  const A = await hello(), B = await hello();
  let release; const hit = [];
  hooks.beforeStartSpawn = (info) => { hit.push(info); return new Promise((r) => { release = r; }); };
  const before = spawned.length;
  A.send({ t: 'start', ref: 1, sessionId: SID, cols: 80, rows: 24 });
  await until(() => hit.length > 0);
  assert.equal(hit.length, 1, '第一個 start 卡在 beforeStartSpawn');
  assert.equal(hit[0].sessionId, SID);
  B.send({ t: 'start', ref: 2, sessionId: SID, cols: 60, rows: 20 });
  await sleep(200);
  assert.equal(hit.length, 1, '第二個 start 在等第一個，沒有自己走到 spawn 前');
  hooks.beforeStartSpawn = null;
  release();
  const [sa, sb] = await Promise.all([A.next((m) => m.t === 'started'), B.next((m) => m.t === 'started')]);
  await sleep(300);
  assert.equal(spawned.length - before, 1, 'ptySpawn 只被呼叫 1 次');
  assert.equal(sa.term.id, sb.term.id, '兩邊帶同一個終端 id');
  const afterHello = (c) => c.got.filter((m) => m.t !== 'hello').map((m) => m.t);
  assert.deepEqual(afterHello(A), snap.A.map((m) => m.t), 'A 的訊息種類與順序和錄製相同');
  assert.deepEqual(afterHello(B), snap.B.map((m) => m.t), 'B 的訊息種類與順序和錄製相同');
  A.ws.terminate(); B.ws.terminate();
});

test('AC1.3 start 期間斷線不開終端', async () => {
  const A = await hello();
  const SID3 = SID_B; // 用另一筆：SID 在上一題已有終端，會被接上而不是走到 spawn
  const sizeBefore = srv.termMgr.list().length, spawnBefore = spawned.length, clientsBefore = hubClients.size;
  let release; const hit = [];
  hooks.beforeStartSpawn = (info) => { hit.push(info); return new Promise((r) => { release = r; }); };
  A.send({ t: 'start', ref: 5, sessionId: SID3, cols: 80, rows: 24 });
  await until(() => hit.length > 0);
  assert.equal(hit.length, 1);
  A.ws.terminate();
  await until(() => hubClients.size === clientsBefore - 1);
  assert.equal(hubClients.size, clientsBefore - 1, '伺服器已把斷線的前端移出 clients');
  hooks.beforeStartSpawn = null;
  release();
  await sleep(200);
  assert.equal(spawned.length - spawnBefore, 0, 'ptySpawn 呼叫次數為 0');
  assert.equal(srv.termMgr.list().length, sizeBefore, '終端數和送 start 前相同');
  assert.deepEqual(crashes, [], '沒有 uncaughtException／unhandledRejection');
});

test('AC1.3b shell start 期間斷線也不開終端', async () => {
  const A = await hello();
  const spawnBefore = spawned.length, sizeBefore = srv.termMgr.list().length, clientsBefore = hubClients.size;
  let release; const hit = [];
  hooks.beforeStartSpawn = (info) => { hit.push(info); return new Promise((r) => { release = r; }); };
  A.send({ t: 'start', kind: 'shell', ref: 6, cwd: PROJ, cols: 80, rows: 24 });
  await until(() => hit.length > 0);
  assert.equal(hit[0].shell, true);
  A.ws.terminate();
  await until(() => hubClients.size === clientsBefore - 1);
  hooks.beforeStartSpawn = null;
  release();
  await sleep(200);
  assert.equal(spawned.length - spawnBefore, 0);
  assert.equal(srv.termMgr.list().length, sizeBefore);
  assert.deepEqual(crashes, []);
});

test('AC1.4 閘門放行後登記前被撤銷的連線被擋', async () => {
  // 已配對的一台裝置（直接寫進 devices.json，和 remote.test.js 的對照組一樣）
  await remote.devices.update((d) => { d.devices.push({ id: 'dev-edge', hash: remote.hashCookie(COOKIE_VAL), name: '邊界裝置', createdAt: Date.now(), lastUsedAt: 0 }); });
  const P = srv.remote.port;
  const headers = { host: HOST, 'tailscale-user-login': LOGIN, cookie: `${remote.COOKIE}=${COOKIE_VAL}` };
  // 對照組：沒撤銷時連得上、收得到 hello
  const ok = new WebSocket(`ws://127.0.0.1:${P}/ws?token=${srv.token}`, { headers });
  opened.add(ok);
  assert.equal(await new Promise((r) => { ok.once('message', (d) => r(JSON.parse(d.toString()).t)); ok.once('error', () => r('error')); }), 'hello', '對照組收得到 hello');
  ok.terminate();
  await until(() => ![...hubClients].some((c) => c.remote));
  await sleep(100);
  const sizeBefore = hubClients.size;
  const keysBefore = Object.keys(srv).length;
  assert.equal(keysBefore, 12);
  // 競態：放行之後、登記之前，本機入口撤銷這台裝置
  let hooked = 0;
  hooks.beforeWsRegister = async () => {
    hooked++; hooks.beforeWsRegister = null;
    const r = await httpReq('/api/remote/devices/revoke', 'POST', { host: `127.0.0.1:${port}`, 'x-cc-token': srv.token, 'content-type': 'application/json' }, JSON.stringify({ id: 'dev-edge' }));
    assert.equal(JSON.parse(r.body).ok, true, r.body);
  };
  const ws = new WebSocket(`ws://127.0.0.1:${P}/ws?token=${srv.token}`, { headers });
  opened.add(ws);
  const msgs = []; ws.on('message', (d) => msgs.push(JSON.parse(d.toString()))); ws.on('error', () => {});
  const closed = new Promise((r) => ws.once('close', () => r('closed')));
  const result = await Promise.race([closed, sleep(500).then(() => 'still-open')]);
  await sleep(100);
  assert.equal(hooked, 1, 'beforeWsRegister 被呼叫');
  assert.equal(result, 'closed', '連線被 terminate');
  assert.deepEqual(msgs, [], '收不到 hello');
  assert.equal(hubClients.size, sizeBefore, 'clients.size 和連線前相同');
  assert.equal(Object.keys(srv).length, 12, 'start() 回傳物件仍 12 個鍵');
  assert.deepEqual(crashes, []);
});

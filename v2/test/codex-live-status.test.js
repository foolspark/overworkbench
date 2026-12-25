// codex 分頁的即時狀態，從假 app-server 一路到前端的 UI 狀態（docs/AI/livestatus.md「codex」）。
// 真的 server（假 PTY）＋拋棄式 CODEX_HOME 裡的假 app-server（unix socket 上的 WebSocket，路徑＝codex/live.js 的 socketOf()）。
// 斷言：resume 一開就追蹤、新分頁綁定後才追蹤、/clear 重綁改追新 thread、waitingOnApproval／waitingOnUserInput 經 {t:'live'}
// 送到前端後 tabState／waitingTitle 的結果、live 只帶四欄、daemon 斷線推 null（退回依輸出推測）後重連讀回、codex 停用時斷線且不再連、
// exit 後不再問；設定 codexLive 預設關（關著時連線數為 0），打開／關掉立即生效。前端那一段用 tabs.js 的同一套純函式（ws:live 只是把 m.live 存進 t.live，不分 agent）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { tabState, waitingTitle } from '../web/js/livestate-map.js';

const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
// unix socket 路徑有長度上限（macOS 104）：不用 os.tmpdir()（macOS 上很長）
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'ccxl-')));
const CC = path.join(ROOT, 'cc'), UH = path.join(ROOT, 'home'), PROJ = path.join(ROOT, 'proj'), CODEX_HOME = path.join(ROOT, 'ch');
for (const d of [UH, PROJ, CODEX_HOME, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：這裡只開 codex 分頁
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE_CODEX; // 偵測用（--version）；假 PTY 不會真的執行它
process.env.CC_GEMINI_BIN = path.join(ROOT, 'bin', 'gemini');
fs.writeFileSync(path.join(CC, 'cc-client', 'v2-settings.json'), JSON.stringify({ version: 1, pluginBase: 'full', defaultAgent: 'codex',
  plugins: { remote: false, quota: false }, agents: { claude: { enabled: true }, codex: { enabled: true }, gemini: { enabled: false } } }));

const SOCK = path.join(CODEX_HOME, 'app-server-control', 'app-server-control.sock');
fs.mkdirSync(path.dirname(SOCK), { recursive: true });

// ── rollout（格式照 fake-codex.cjs）：resume 要先有檔；新分頁送出後寫一份，TermManager 的綁定監看找到它就發 rebind ──
const p2 = (n) => String(n).padStart(2, '0');
const line = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n';
let rolloutN = 0;
function writeRollout(id, cwd = PROJ) {
  const d = new Date(Date.now() + (++rolloutN) * 1000); // 同一秒寫兩份也排得出先後
  const dir = path.join(CODEX_HOME, 'sessions', String(d.getFullYear()), p2(d.getMonth() + 1), p2(d.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  const tmp = path.join(ROOT, `.r${rolloutN}`);
  fs.writeFileSync(tmp, line('session_meta', { id, timestamp: d.toISOString(), cwd, originator: 'codex_cli_rs', cli_version: '0.174.0', source: 'cli', model_provider: 'openai' })
    + line('turn_context', { cwd, model: 'gpt-fake', effort: 'medium' })
    + line('event_msg', { type: 'user_message', message: '你好', images: [] }));
  fs.renameSync(tmp, path.join(dir, `rollout-${stamp}-${id}.jsonl`));
}

// ── 假 app-server：回 initialize 與 thread/read（status 照 statusOf），記下連線數與每個 thread 被問幾次 ──
const app = { server: null, wss: null, peers: new Set(), conns: 0, reads: [], statusOf: new Map(), methods: [] };
async function appUp() {
  try { fs.unlinkSync(SOCK); } catch { /* */ }
  app.server = http.createServer(); app.wss = new WebSocketServer({ server: app.server });
  app.wss.on('connection', (ws) => {
    app.conns++; app.peers.add(ws); ws.once('close', () => app.peers.delete(ws));
    ws.on('message', (d) => {
      const m = JSON.parse(d); app.methods.push(m.method);
      if (m.method === 'thread/read') app.reads.push(m.params.threadId);
      if (m.id) ws.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { id: m.params.threadId, status: app.statusOf.get(m.params.threadId) || { type: 'notLoaded' } } } : {} }));
    });
  });
  await new Promise((r) => app.server.listen(SOCK, r));
}
async function appDown() {
  for (const p of app.peers) p.terminate();
  await new Promise((r) => app.wss.close(r)); await new Promise((r) => app.server.close(r));
  try { fs.unlinkSync(SOCK); } catch { /* */ }
}
// daemon 推的通知（不必訂閱，所有連線都收得到：codex-cli 0.174.0 實測）
const notify = (threadId, status) => { app.statusOf.set(threadId, status); for (const p of app.peers) p.send(JSON.stringify({ method: 'thread/status/changed', params: { threadId, status } })); };
const ACTIVE = (...flags) => ({ type: 'active', activeFlags: flags });

let nextPid = 71000;
const spawned = [];
const fakePty = (bin, args, opts) => {
  const p = { pid: ++nextPid, exit: null, killed: 0, writes: [], onData() {}, onExit(fn) { p.exit = fn; }, write(d) { p.writes.push(d); }, resize() {}, kill() { p.killed++; } };
  spawned.push({ bin, args, opts, p });
  return p;
};
let srv, port, base, H;
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());
const sockets = new Set();
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  sockets.add(ws); ws.once('close', () => sockets.delete(ws));
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const x of [...waiters]) if (x.fn(m)) { waiters.splice(waiters.indexOf(x), 1); x.resolve(m); } });
  const c = {
    got,
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, { since = 0, ms = 8000 } = {}) => new Promise((resolve, reject) => {
      const hit = got.slice(since).find(fn); if (hit) return resolve(hit);
      waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref();
    }),
    sync: async () => { const id = 'none-' + randomUUID(); c.send({ t: 'attach', id }); await c.next((m) => m.t === 'gone' && m.id === id); },
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
  return c;
}
let refN = 0;
async function open(c, msg) {
  const ref = 'r' + (++refN), at = spawned.length;
  c.send({ t: 'start', ref, cols: 100, rows: 30, ...msg });
  const st = await c.next((m) => (m.t === 'started' || m.t === 'error') && m.ref === ref);
  assert.equal(st.t, 'started', st.m || '');
  return { term: st.term, pty: spawned[at].p };
}
const lives = (c, id, since = 0) => c.got.slice(since).filter((m) => m.t === 'live' && m.id === id);
const nextLive = (c, id, since, pred = () => true) => c.next((m) => m.t === 'live' && m.id === id && pred(m), { since });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const POLL_WINDOW = 2600; // codex/live.js 的輪詢約 2 秒一輪：證明「沒有連／沒有問」要等過一輪
// 前端收到 {t:'live'} 後的畫面狀態：tabs.js 的 ws:live 把 m.live 存進 t.live，分頁與側欄都用 tabState／waitingTitle
const ui = (live, busy = false) => { const st = tabState({ alive: true, live, busy, unread: false }); return st === 'waiting' ? [st, waitingTitle(live)] : [st]; };

before(async () => {
  if (process.platform === 'win32') return; // 這份 fixture 是 Unix socket；Windows proxy 另在 codex-live.test.js 驗證。
  await appUp();
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => {
  for (const ws of sockets) { try { ws.terminate(); } catch { /* */ } }
  await srv?.shutdown();
  try { await appDown(); } catch { /* */ }
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ }
});

const WS = { skip: process.platform === 'win32' && '此 fixture 使用 Unix socket；Windows proxy 見 codex-live.test.js' };
const SID1 = randomUUID();
let A, B, R; // A 接著 codex 終端、B 沒接；R＝resume 開的 { term, pty }

test('codexLive 預設關：開著 codex 分頁也不連 daemon（連線數 0）、沒有 live；打開設定立即連上並讀回狀態', WS, async () => {
  writeRollout(SID1);
  app.statusOf.set(SID1, { type: 'idle' });
  A = client(); B = client(); await A.ready; await B.ready;
  const se = await fetch(base + '/api/settings', { headers: H }).then((r) => r.json());
  assert.equal(se.settings.codexLive, false, '設定檔沒有這個鍵＝關');
  let since = A.got.length;
  R = await open(A, { sessionId: SID1 });
  assert.equal(R.term.agent, 'codex'); assert.equal(R.term.sessionId, SID1);
  assert.ok(!('live' in R.term));
  await pause(POLL_WINDOW);
  assert.equal(app.conns, 0, '關著：一次都沒連過 daemon');
  assert.deepEqual(app.methods, [], '關著：沒送任何請求（不會 initialize，不會決定 originator）');
  assert.deepEqual(lives(A, R.term.id, since), []);
  for (const v of ['yes', 1]) { // 只有明確 true 才算開
    assert.equal((await post('/api/settings', { codexLive: v })).settings.codexLive, false, `codexLive=${JSON.stringify(v)} 不算開`);
  }
  await pause(POLL_WINDOW);
  assert.equal(app.conns, 0, '不是 true 的值不連');

  since = A.got.length;
  assert.equal((await post('/api/settings', { codexLive: true })).settings.codexLive, true);
  const ev = await nextLive(A, R.term.id, since);
  assert.deepEqual(ev.live, { status: 'idle', raw: 'idle', name: null, nameSource: null }, '打開：立即連上並讀回目前狀態（不必重開分頁）');
  assert.equal(app.conns, 1);
});

test('resume：一開就追蹤；idle／active／waitingOnApproval／waitingOnUserInput 經 {t:live} 到前端的分頁狀態與提示', WS, async () => {
  const SID0 = randomUUID(); writeRollout(SID0);
  app.statusOf.set(SID0, ACTIVE());
  let since = A.got.length;
  const R0 = await open(A, { sessionId: SID0 }); // codexLive 開著：resume 一開就追蹤
  assert.deepEqual((await nextLive(A, R0.term.id, since)).live, { status: 'busy', raw: 'active', name: null, nameSource: null });
  A.send({ t: 'kill', id: R0.term.id });
  let ev = lives(A, R.term.id)[0]; // R 在開關打開時收到的第一筆（上一個測試）
  assert.deepEqual(Object.keys(ev), ['t', 'id', 'live']);
  assert.deepEqual(ev.live, { status: 'idle', raw: 'idle', name: null, nameSource: null }, 'live 只有四欄（遠端前端也收得到）');
  assert.deepEqual(ui(ev.live, true), ['idle'], 'daemon 說 idle：蓋過依輸出推測的 busy');

  since = A.got.length;
  notify(SID1, ACTIVE());
  ev = await nextLive(A, R.term.id, since);
  assert.deepEqual(ev.live, { status: 'busy', raw: 'active', name: null, nameSource: null });
  assert.deepEqual(ui(ev.live), ['busy']);

  since = A.got.length;
  notify(SID1, ACTIVE('waitingOnApproval'));
  ev = await nextLive(A, R.term.id, since);
  assert.deepEqual(ev.live, { status: 'waiting', raw: 'waitingOnApproval', name: null, nameSource: null });
  assert.deepEqual(ui(ev.live), ['waiting', '等你授權']);

  since = A.got.length;
  notify(SID1, ACTIVE('waitingOnUserInput'));
  ev = await nextLive(A, R.term.id, since);
  assert.deepEqual(ev.live, { status: 'waiting', raw: 'waitingOnUserInput', name: null, nameSource: null });
  assert.deepEqual(ui(ev.live), ['waiting', '等你回答']);

  since = A.got.length;
  notify(SID1, ACTIVE('waitingOnUserInput')); // 沒變：不推
  notify(SID1, { type: 'systemError' });
  ev = await nextLive(A, R.term.id, since);
  assert.deepEqual(ev.live, { status: null, raw: 'systemError', name: null, nameSource: null });
  assert.deepEqual(ui(ev.live, true), ['busy'], 'status:null：退回依輸出推測');
  assert.equal(lives(A, R.term.id, since).length, 1, '值沒變的通知不推');

  await B.sync();
  assert.deepEqual(lives(B, R.term.id), [], '沒接著這個終端的前端收不到');
  since = A.got.length;
  notify(SID1, ACTIVE('waitingOnApproval'));
  await nextLive(A, R.term.id, since, (m) => m.live?.raw === 'waitingOnApproval');
  const C = client(); await C.ready;
  const hello = await C.next((m) => m.t === 'hello');
  assert.deepEqual(hello.terms.find((x) => x.id === R.term.id).live, { status: 'waiting', raw: 'waitingOnApproval', name: null, nameSource: null }, '重連靠 hello 帶回');
  await C.close();
});

let N; // 新分頁 { term, pty }
const SID2 = randomUUID(), SID3 = randomUUID();
test('新分頁：送出第一句、綁定（rebind）後才追蹤；/clear 重綁後改追新 thread，舊 thread 的通知不再推', WS, async () => {
  N = await open(A, { cwd: PROJ, agent: 'codex' });
  assert.equal(N.term.sessionId, null);
  assert.ok(!('live' in N.term));
  let since = A.got.length;
  app.statusOf.set(SID2, ACTIVE());
  A.send({ t: 'in', id: N.term.id, d: '你好\r' }); await A.sync(); // 快照在送出當下拍好
  writeRollout(SID2);
  await A.next((m) => m.t === 'rebind' && m.id === N.term.id && m.sessionId === SID2, { since });
  let ev = await nextLive(A, N.term.id, since);
  assert.deepEqual(ev.live, { status: 'busy', raw: 'active', name: null, nameSource: null });
  assert.ok(app.reads.includes(SID2), '綁定後馬上問一次目前狀態');

  since = A.got.length;
  app.statusOf.set(SID3, { type: 'idle' });
  A.send({ t: 'in', id: N.term.id, d: '/clear\r' }); await A.sync();
  A.send({ t: 'in', id: N.term.id, d: '下一題\r' }); await A.sync();
  writeRollout(SID3);
  await A.next((m) => m.t === 'rebind' && m.id === N.term.id && m.sessionId === SID3, { since });
  ev = await nextLive(A, N.term.id, since, (m) => m.live?.status === 'idle');
  assert.deepEqual(ev.live, { status: 'idle', raw: 'idle', name: null, nameSource: null });

  since = A.got.length;
  notify(SID2, ACTIVE('waitingOnApproval')); // 舊 thread：這個分頁已經不是它
  notify(SID3, ACTIVE('waitingOnUserInput'));
  ev = await nextLive(A, N.term.id, since);
  assert.equal(ev.live.raw, 'waitingOnUserInput');
  await A.sync();
  assert.deepEqual(lives(A, N.term.id, since).map((m) => m.live.raw), ['waitingOnUserInput'], '舊 thread 的通知不推');
});

test('daemon 斷線：推 live:null（前端退回依輸出推測）、termInfo 不帶 live；daemon 回來後下一輪重連並讀回', WS, async () => {
  let since = A.got.length;
  await appDown();
  const r = await nextLive(A, R.term.id, since, (m) => m.live === null);
  await nextLive(A, N.term.id, since, (m) => m.live === null);
  assert.deepEqual(ui(r.live, true), ['busy']);
  const C = client(); await C.ready;
  const hello = await C.next((m) => m.t === 'hello');
  for (const id of [R.term.id, N.term.id]) assert.ok(!('live' in hello.terms.find((x) => x.id === id)), '沒有 daemon：沒有 live 鍵');
  await C.close();

  since = A.got.length;
  const conns = app.conns;
  await appUp();
  const ev = await nextLive(A, R.term.id, since, (m) => m.live !== null);
  assert.deepEqual(ev.live, { status: 'waiting', raw: 'waitingOnApproval', name: null, nameSource: null }, '重連後重讀目前狀態');
  await nextLive(A, N.term.id, since, (m) => m.live?.raw === 'waitingOnUserInput');
  assert.equal(app.conns, conns + 1, '只重連一次');
});

test('codex 停用：推 live:null、斷線、不再連；重新啟用後恢復', WS, async () => {
  let since = A.got.length;
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: false } } })).ok, true);
  await nextLive(A, R.term.id, since, (m) => m.live === null);
  await nextLive(A, N.term.id, since, (m) => m.live === null);
  const conns = app.conns, reads = app.reads.length;
  await pause(POLL_WINDOW);
  assert.equal(app.peers.size, 0, '停用時斷線');
  assert.equal(app.conns, conns, '停用期間不再連');
  assert.equal(app.reads.length, reads, '停用期間不問');

  since = A.got.length;
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: true } } })).ok, true);
  const ev = await nextLive(A, R.term.id, since, (m) => m.live !== null);
  assert.equal(ev.live.raw, 'waitingOnApproval', '重新啟用：重讀目前狀態');
});

test('關掉 codexLive：立即推 live:null（前端退回依輸出推測）、斷線、不再連也不再問（claude 不受影響在 live-status.test.js）', WS, async () => {
  let since = A.got.length;
  assert.equal(app.peers.size, 1, '關之前連著');
  assert.equal((await post('/api/settings', { codexLive: false })).settings.codexLive, false);
  const r = await nextLive(A, R.term.id, since, (m) => m.live === null);
  await nextLive(A, N.term.id, since, (m) => m.live === null);
  assert.deepEqual(ui(r.live, true), ['busy'], '退回依輸出推測');
  await pause(200);
  assert.equal(app.peers.size, 0, '關掉＝斷線');
  const conns = app.conns, reads = app.reads.length;
  await pause(POLL_WINDOW);
  assert.equal(app.conns, conns, '關著不再連');
  assert.equal(app.reads.length, reads, '關著不再問');
  const C = client(); await C.ready;
  const hello = await C.next((m) => m.t === 'hello');
  for (const id of [R.term.id, N.term.id]) assert.ok(!('live' in hello.terms.find((x) => x.id === id)), '關著：termInfo 沒有 live 鍵');
  await C.close();
  // 再打開：照樣重讀目前狀態（後面的 exit／kill 測試要用）
  since = A.got.length;
  assert.equal((await post('/api/settings', { codexLive: true })).ok, true);
  await nextLive(A, R.term.id, since, (m) => m.live !== null);
});

test('exit 與 kill 之後不再追蹤：exit 先推 live:null；沒有追蹤中的分頁就斷線', WS, async () => {
  let since = A.got.length;
  R.pty.exit({ exitCode: 0 });
  const term = await A.next((m) => m.t === 'term' && m.term.id === R.term.id && m.term.alive === false, { since });
  assert.ok(!('live' in term.term));
  assert.deepEqual(A.got.slice(since).filter((m) => (m.t === 'live' || m.t === 'exit') && m.id === R.term.id).map((m) => m.t), ['live', 'exit'], 'exit 之前先推 live:null');
  A.send({ t: 'kill', id: N.term.id });
  await A.next((m) => m.t === 'term-closed' && m.id === N.term.id, { since });
  await pause(200);
  assert.equal(app.peers.size, 0, '沒有追蹤中的分頁：不留連線');
  const reads = app.reads.length;
  await pause(POLL_WINDOW);
  assert.equal(app.reads.length, reads, 'exit／kill 後不再問');
  A.send({ t: 'kill', id: R.term.id });
  await A.close(); await B.close();
});

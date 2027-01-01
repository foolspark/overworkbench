// T-036 S1：WS 協定的訊息序列特性測試（拆檔前在 e6bc557 錄下，之後每個搬檔切片都要綠）。
// 真 start()＋假 PTY＋拋棄式 CC_HOME，逐欄比對 ws-sequence.snap.json：hello 欄位、start→started→term→replay 順序、
// attach 路徑、error 格式、畸形 JSON 丟棄、bye 只跑一次、並行 start 等待路徑。
// 重錄：WS_SEQ_RECORD=1 node --test v2/test/ws-sequence.test.js（只在確定協定本來就該變時才重錄，並寫進報告）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-wsseq-')));
process.env.CC_HOME = HOME;
process.env.CC_CLAUDE_BIN = path.join(HOME, 'bin', 'claude');
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
delete process.env.CC_PTY_HOST; // 快照的 ptyReason 是「沒設」的 default；npm test 的執行器預設塞 CC_PTY_HOST=0 會變成 env
const SNAP = new URL('./ws-sequence.snap.json', import.meta.url);
const RECORD = process.env.WS_SEQ_RECORD === '1';
const SID = '36363636-0000-4000-8000-000000000001';
const SID_BAD = '36363636-0000-4000-8000-0000000000ff';
const PROJ = path.join(HOME, 'work', 'p');

let srv, port;
const hooks = {};
const spawned = [];
const fakePty = (bin, args, opts) => {
  let out = () => {};
  const p = { cols: opts.cols, rows: opts.rows, onData(cb) { out = cb; }, onExit() {}, write(d) { out('echo:' + d); }, resize(c, r) { p.cols = c; p.rows = r; }, kill() {} };
  spawned.push(p); return p;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const opened = new Set();

// 把每次不同的值（終端 id、時間、家目錄路徑）換成穩定代號；欄位順序保留（比對用 JSON 字串）
function normalizer() {
  const ids = new Map();
  const idOf = (v) => { if (!ids.has(v)) ids.set(v, 'T' + (ids.size + 1)); return ids.get(v); };
  const str = (s) => s.split(HOME).join('<HOME>').split(os.homedir()).join('<OSHOME>').replaceAll('\\', '/');
  const walk = (v, key) => {
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    if (typeof v === 'string') {
      if (key === 'id' || key === 'other') return idOf(v);
      if (key === 'sessionId' && !v.startsWith('36363636-')) return 'S-new'; // 新對話由 agent 隨機配的 session id
      return str(v);
    }
    if (typeof v === 'number' && ['startedAt', 'pid', 'seq', 'at'].includes(key)) return '<n>';
    return v;
  };
  return (m) => walk(m, '');
}

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  opened.add(ws);
  const got = [], waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  const c = {
    ws, got,
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    next: (fn, ms = 5000) => new Promise((resolve, reject) => { waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息；已收到：' + JSON.stringify(got.slice(-6)))), ms).unref(); }),
    mark: () => got.length,
    since: (n) => got.slice(n),
  };
  c.ready = new Promise((resolve, reject) => { ws.once('message', () => resolve(c)); ws.once('error', reject); }); // 第一則一定是 hello：ready＝已收到 hello
  return c;
}

const norm = normalizer();
const rec = {}; // 這一輪錄到的（RECORD 時寫檔，否則逐欄比對）
const kinds = (arr) => arr.map((m) => m.t);
// 重錄只在全部情境都跑完且成功時才覆寫快照：任何情境失敗（或 before 失敗沒跑到）都保留原基準
let planned = 0, passed = 0;
const scenario = (name, fn) => { planned++; return test(name, async (t) => { await fn(t); passed++; }); };

before(async () => {
  fs.mkdirSync(PROJ, { recursive: true });
  const dir = path.join(HOME, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID, cwd: PROJ, timestamp: '2026-11-14T00:00:00Z', message: { role: 'user', content: '測試' } }) + '\n');
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty, testHooks: hooks });
  port = new URL(srv.url).port;
});
after(async () => {
  for (const ws of opened) { try { ws.terminate(); } catch { /* */ } }
  await srv?.shutdown();
  if (RECORD && passed === planned) fs.writeFileSync(SNAP, JSON.stringify(rec, null, 2) + '\n');
  else if (RECORD) console.error(`ws-sequence：${planned - passed} 個情境未成功，保留原快照不覆寫`);
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ }
});

// 一個情境：跑完把訊息正規化後記進 rec[name]；非 RECORD 時和快照逐欄比對
function check(name, value) {
  const v = JSON.parse(JSON.stringify(value));
  rec[name] = v;
  if (RECORD) return;
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  assert.ok(name in snap, `快照沒有 ${name}`);
  assert.equal(JSON.stringify(v, null, 1), JSON.stringify(snap[name], null, 1), `${name} 與基準不同`);
}

let T1, A, B; // 共用狀態：第一個終端的原始 id

scenario('hello：欄位與順序（連上第一則）', async () => {
  A = await client().ready;
  const hello = A.got[0];
  assert.deepEqual(Object.keys(hello), ['t', 'pty', 'ptyMode', 'ptyReason', 'terms']);
  check('hello', norm(hello));
  assert.equal(A.got.length, 1, '連上只有一則 hello');
});

scenario('start 新對話：started → term 廣播（沒有輸出時不送 replay）', async () => {
  const n = A.mark();
  A.send({ t: 'start', ref: 1, cwd: PROJ, cols: 100, rows: 30 });
  await A.next((m) => m.t === 'started');
  await sleep(250);
  const got = A.since(n);
  T1 = got[0].term.id;
  assert.deepEqual(kinds(got), ['started', 'term']);
  check('startNew', norm(got));
});

scenario('start 乾淨 Terminal（kind:shell）：started → term', async () => {
  const n = A.mark();
  A.send({ t: 'start', kind: 'shell', ref: 2, cwd: PROJ, cols: 90, rows: 20 });
  await A.next((m) => m.t === 'started' && m.ref === 2);
  await sleep(250);
  const got = A.since(n);
  assert.deepEqual(kinds(got), ['started', 'term']);
  check('startShell', norm(got));
});

scenario('start 既有對話（sessionId）：started → term → 之後同一筆接上只有 started、replay', async () => {
  const n = A.mark();
  A.send({ t: 'start', ref: 3, sessionId: SID, cols: 100, rows: 30 });
  await A.next((m) => m.t === 'started' && m.ref === 3);
  await sleep(250);
  const first = A.since(n);
  B = await client().ready;
 
  const nb = B.mark(), na = A.mark();
  B.send({ t: 'start', ref: 4, sessionId: SID, cols: 50, rows: 20 });
  await B.next((m) => m.t === 'started');
  await sleep(250);
  const joinB = B.since(nb), joinA = A.since(na);
  assert.equal(joinB[0].t, 'started');
  assert.ok(joinB.some((m) => m.t === 'replay'));
  check('startResume', norm({ first, joinB, joinA }));
});

scenario('error：找不到對話回 {t:error, ref, id, m}', async () => {
  const n = A.mark();
  A.send({ t: 'start', ref: 9, sessionId: SID_BAD, cols: 80, rows: 24 });
  await A.next((m) => m.t === 'error');
  await sleep(150);
  const got = A.since(n);
  assert.deepEqual(kinds(got), ['error']);
  assert.equal(got[0].ref, 9);
  check('error', norm(got));
});

scenario('attach：存在的終端回 replay（帶 term），不存在回 gone；detach 之後不再收到該終端的輸出', async () => {
  const C = await client().ready;
 
  let n = C.mark();
  C.send({ t: 'attach', id: T1 });
  await C.next((m) => m.t === 'replay');
  await sleep(150);
  const attached = C.since(n);
  n = C.mark();
  C.send({ t: 'attach', id: 'no-such-term' });
  await C.next((m) => m.t === 'gone');
  await sleep(100);
  const gone = C.since(n);
  assert.equal(gone.find((m) => m.t === 'gone').id, 'no-such-term', 'gone 要回請求的 id（正規化前比對）');
  n = C.mark();
  C.send({ t: 'in', id: T1, d: 'hi' });
  await C.next((m) => m.t === 'out');
  await sleep(150);
  const typed = C.since(n);
  n = C.mark();
  C.send({ t: 'detach', id: T1 });
  await sleep(150);
  const afterDetach = C.since(n);
  const nA = A.mark();
  A.send({ t: 'in', id: T1, d: 'x' });
  await A.next((m) => m.t === 'out');
  await sleep(150);
  assert.equal(C.since(n).filter((m) => m.t === 'out').length, 0, 'detach 後不收輸出');
  check('attach', norm({ attached, gone, typed, afterDetach, aAfter: A.since(nA).map((m) => m.t) }));
  C.ws.terminate();
});

scenario('畸形 JSON 直接丟掉，不回 error、不影響之後的訊息', async () => {
  const C = await client().ready;
 
  const n = C.mark();
  C.send('not json{');
  C.send('{"t":');
  C.send({ t: 'attach', id: 'nope' });
  await C.next((m) => m.t === 'gone');
  await sleep(150);
  const got = C.since(n);
  assert.deepEqual(kinds(got), ['gone']);
  assert.equal(got[0].id, 'nope', 'gone 要回請求的 id（正規化前比對）');
  check('malformed', norm(got));
  C.ws.terminate();
});

scenario('bye 只跑一次：多前端共用的終端，其中一個斷線，另一個只收到一次 tsize', async () => {
  const D = await client().ready;
  const E = await client().ready;
  D.send({ t: 'start', ref: 20, cwd: PROJ, cols: 80, rows: 24 });
  const st = await D.next((m) => m.t === 'started');
  E.send({ t: 'attach', id: st.term.id });
  await E.next((m) => m.t === 'replay');
  await sleep(200);
  const n = D.mark();
  E.ws.terminate(); // 觸發 close（有時還帶 error）
  await sleep(500);
  const got = D.since(n);
  assert.equal(got.filter((m) => m.t === 'tsize').length, 1, JSON.stringify(got));
  check('bye', norm(got));
  D.ws.terminate();
});

scenario('kill：廣播 term-closed', async () => {
  const n = A.mark();
  A.send({ t: 'kill', id: T1 });
  await A.next((m) => m.t === 'term-closed');
  await sleep(150);
  check('kill', norm(A.since(n).filter((m) => m.t === 'term-closed')));
});

scenario('並行 start 等待：同 sessionId 第二個 start 等第一個開好再接上（兩邊的訊息種類與順序）', async () => {
  const SID2 = '36363636-0000-4000-8000-000000000002';
  const dir = path.join(HOME, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.writeFileSync(path.join(dir, SID2 + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID2, cwd: PROJ, timestamp: '2026-11-14T00:00:00Z', message: { role: 'user', content: '並行' } }) + '\n');
  const X = await client().ready;
  const Y = await client().ready;
  let release, hit;
  const hitP = new Promise((r) => { hit = r; });
  hooks.beforeStartSpawn = (info) => { hooks.beforeStartSpawn = null; hit(info); return new Promise((r) => { release = r; }); };
  const nx = X.mark(), ny = Y.mark(), before = spawned.length;
  X.send({ t: 'start', ref: 30, sessionId: SID2, cols: 80, rows: 24 });
  await Promise.race([hitP, sleep(3000).then(() => { throw new Error('beforeStartSpawn 沒被呼叫（testHooks 未接上）'); })]);
  Y.send({ t: 'start', ref: 31, sessionId: SID2, cols: 60, rows: 20 });
  await sleep(200);
  assert.equal(Y.since(ny).length, 0, '第二個 start 在等：還沒收到任何訊息');
  release();
  await Promise.all([X.next((m) => m.t === 'started'), Y.next((m) => m.t === 'started')]);
  await sleep(300);
  assert.equal(spawned.length - before, 1);
  const gx = X.since(nx), gy = Y.since(ny);
  check('concurrentStart', norm({ A: gx, B: gy }));
  X.ws.terminate(); Y.ws.terminate();
});

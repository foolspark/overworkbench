// #145：claude 的即時狀態（sessions/<pid>.json，#143 的 live 模組）接上 server 與 WS。
// 走真的 server（假 PTY 帶 pid）＋拋棄式 CC_HOME/sessions/<pid>.json；斷言 {t:'live'} 事件、hello／replay 帶回、
// 只追蹤 claude 終端、值沒變不推、/clear 後照常更新、刪檔 → null、exit／kill 後不再讀、claude 停用時不碰 sessions/。
// 「不碰檔案」靠 fs 間諜（照 claude-off.test.js：在 import 伺服器程式之前包住 fs.watch 與 fs.promises.stat／readFile）。
// 另驗 fake-claude-tui.cjs 的 FAKE_CLAUDE_SESSIONS（Electron 自檢用的假狀態檔）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE_TUI = fileURLToPath(new URL('./fake-claude-tui.cjs', import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-live-')));
const CC = path.join(ROOT, 'cc'), UH = path.join(ROOT, 'home'), PROJ = path.join(ROOT, 'proj'), CODEX_HOME = path.join(ROOT, 'codex-home');
const SESS = path.join(CC, 'sessions');
for (const d of [UH, PROJ, CODEX_HOME, SESS, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：假 PTY 不會執行它
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE_CODEX; // codex 也開著：關掉 claude 時不是最後一個；codex 分頁用來驗「非 claude 不追蹤」
process.env.CC_GEMINI_BIN = path.join(ROOT, 'bin', 'gemini');
fs.writeFileSync(path.join(CC, 'cc-client', 'v2-settings.json'), JSON.stringify({ version: 1, pluginBase: 'full', defaultAgent: 'claude',
  plugins: { remote: false, quota: false }, agents: { claude: { enabled: true }, codex: { enabled: true }, gemini: { enabled: false } } }));

// ── fs 間諜：只記落在 sessions/ 的存取（import 伺服器程式之前裝上） ──
const spy = { hits: [] };
const inSess = (p) => typeof p === 'string' && (p === SESS || path.resolve(p).startsWith(SESS + path.sep));
for (const k of ['stat', 'readFile']) { const f = fs.promises[k]; fs.promises[k] = function (p, ...a) { if (inSess(p)) spy.hits.push(`${k} ${path.basename(p)}`); return f.call(this, p, ...a); }; }
{ const w0 = fs.watch; fs.watch = function (p, ...a) { if (inSess(p)) spy.hits.push('watch'); return w0.call(this, p, ...a); }; }

let nextPid = 61000;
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
    // since：只看第幾則之後的訊息（避免拿到更早的同類訊息）
    next: (fn, { since = 0, ms = 8000 } = {}) => new Promise((resolve, reject) => {
      const hit = got.slice(since).find(fn); if (hit) return resolve(hit);
      waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref();
    }),
    // 同一條連線的來回：伺服器在這之前送出的訊息都已經收到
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
  assert.equal(spawned.length, at + 1, '只 spawn 一次');
  return { term: st.term, pty: spawned[at].p };
}
// 原子寫入（claude 自己也是整檔改寫）：先寫暫存檔再 rename，watch 只會看到完整的 <pid>.json
let tmpN = 0;
function writeLive(pid, fields = {}) {
  const j = { pid, sessionId: randomUUID(), cwd: PROJ, startedAt: Date.now(), kind: 'interactive', status: 'idle', name: '假對話', nameSource: 'derived',
    messagingSocketPath: '/tmp/fake.sock', updatedAt: Date.now(), ...fields };
  const tmp = path.join(SESS, `.tmp-${++tmpN}`);
  fs.writeFileSync(tmp, JSON.stringify(j));
  fs.renameSync(tmp, path.join(SESS, `${pid}.json`));
}
const lives = (c, id, since = 0) => c.got.slice(since).filter((m) => m.t === 'live' && m.id === id);
const nextLive = (c, id, since, pred = () => true) => c.next((m) => m.t === 'live' && m.id === id && pred(m), { since });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const POLL_WINDOW = 2600; // live 的輪詢約 2 秒一輪：證明「沒有讀」要等過一輪

before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
// 先收掉還開著的 WS（測試中途失敗時不會走到各自的 close，留著會讓行程結束不了）
after(async () => { for (const ws of sockets) { try { ws.terminate(); } catch { /* */ } } await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

let A, B, CL; // A 接著 claude 終端，B 沒接；CL＝{ term, pty }
// Windows 未實機驗證（#145）：假 codex 是 shebang 腳本，偵測不過就不 spawn；rename 覆蓋 live 正在讀的檔可能 EPERM。
// npm test 是發布閘門，不讓沒驗過的平台差異擋發布；下面的 setLive 單元測試照跑
const WS = { skip: process.platform === 'win32' && 'Windows 未實機驗證：假 codex 偵測、rename 覆蓋讀取中的檔' };

test('claude 終端：狀態檔寫入 → 只推給接著的前端 {t:live,id,live}，live 只帶四欄', WS, async () => {
  A = client(); B = client(); await A.ready; await B.ready;
  CL = await open(A, { cwd: PROJ, agent: 'claude' });
  assert.ok(!('live' in CL.term), '剛開還沒有狀態：termInfo 不帶 live');
  assert.ok(!('pid' in CL.term), 'pid 不進 termInfo');
  const since = A.got.length;
  writeLive(CL.pty.pid, { status: 'idle', name: '整理 issue', nameSource: 'user' });
  const ev = await nextLive(A, CL.term.id, since);
  assert.deepEqual(Object.keys(ev), ['t', 'id', 'live']);
  assert.deepEqual(ev.live, { status: 'idle', raw: 'idle', name: '整理 issue', nameSource: 'user' }, '不帶 messagingSocketPath、cwd、sessionId、pid');
  await B.sync();
  assert.deepEqual(lives(B, CL.term.id), [], '沒接著這個終端的前端收不到');
});

test('relay：寫入前當場重讀狀態檔，不等 watch 事件——剛變成 waiting 就拒絕、回到 idle 才寫入', WS, async () => {
  const before = CL.pty.writes.length;
  writeLive(CL.pty.pid, { status: 'waiting' });
  A.send({ t: 'relay', ref: 'fresh-1', id: CL.term.id, d: '\r' }); // 緊接著送：watch 事件多半還沒處理
  assert.equal((await A.next((m) => m.t === 'relayed' && m.ref === 'fresh-1')).refused, 'waiting');
  assert.equal(CL.pty.writes.length, before, '等授權時一個字都不寫');
  writeLive(CL.pty.pid, { status: 'idle' });
  A.send({ t: 'relay', ref: 'fresh-2', id: CL.term.id, d: 'hi' });
  assert.equal((await A.next((m) => m.t === 'relayed' && m.ref === 'fresh-2')).refused, null);
  assert.deepEqual(CL.pty.writes.slice(before), ['hi']);
});

test('claude 的即時狀態不受 codexLive 控制：預設（關）照常推；切換 codexLive 不推 null、之後照常更新', WS, async () => {
  const se = await fetch(base + '/api/settings', { headers: H }).then((r) => r.json());
  assert.equal(se.settings.codexLive, false, '上一個測試就是在 codexLive 關著時跑的');
  for (const v of [true, false]) {
    const since = A.got.length;
    assert.equal((await post('/api/settings', { codexLive: v })).ok, true);
    await A.sync();
    assert.deepEqual(lives(A, CL.term.id, since), [], `codexLive=${v}：claude 終端不受影響（不推 null）`);
    writeLive(CL.pty.pid, { status: v ? 'busy' : 'idle', name: '整理 issue', nameSource: 'user' });
    assert.equal((await nextLive(A, CL.term.id, since)).live.status, v ? 'busy' : 'idle');
  }
});

test('值沒變不推：只改 sessionId／cwd／socket 路徑不發事件，下一次真的變了才發', WS, async () => {
  const since = A.got.length;
  writeLive(CL.pty.pid, { status: 'idle', name: '整理 issue', nameSource: 'user', cwd: path.join(PROJ, 'x'), messagingSocketPath: '/tmp/other.sock' });
  await pause(300); // 讓上一次寫入的事件先處理（watch 事件合併時兩次可能讀到同一份，下面的序列斷言照樣成立）
  writeLive(CL.pty.pid, { status: 'busy', name: '整理 issue', nameSource: 'user' });
  await nextLive(A, CL.term.id, since, (m) => m.live?.status === 'busy');
  assert.deepEqual(lives(A, CL.term.id, since).map((m) => m.live.status), ['busy'], '中間那次（四欄相同）沒有推');
});

test('重連：hello 與 attach 的 replay 帶回 live（termInfo 有值才有這個鍵）', WS, async () => {
  const C = client(); await C.ready;
  const hello = await C.next((m) => m.t === 'hello');
  const t = hello.terms.find((x) => x.id === CL.term.id);
  assert.deepEqual(t.live, { status: 'busy', raw: 'busy', name: '整理 issue', nameSource: 'user' });
  assert.ok(!('pid' in t));
  C.send({ t: 'attach', id: CL.term.id });
  const rp = await C.next((m) => m.t === 'replay' && m.id === CL.term.id);
  assert.equal(rp.term.live.status, 'busy');
  await C.close();
});

test('/clear 真的重綁到新 session 之後照常更新（用 PTY pid 對應，不看 sessionId）', WS, async () => {
  let since = A.got.length;
  A.send({ t: 'in', id: CL.term.id, d: '/clear\r' });
  await A.sync(); await pause(100); // /clear 當下的快照（非同步 readdir）先拍完，下面的新檔才算新冒出的
  const NEW = randomUUID();
  const dir = path.join(CC, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, NEW + '.jsonl'), JSON.stringify({ type: 'user', sessionId: NEW, cwd: PROJ, timestamp: new Date().toISOString(), message: { role: 'user', content: '清空後' } }) + '\n');
  const rb = await A.next((m) => m.t === 'rebind' && m.id === CL.term.id, { since });
  assert.equal(rb.sessionId, NEW, '/clear 重綁到新 session');
  const term = await A.next((m) => m.t === 'term' && m.term.id === CL.term.id && m.term.sessionId === NEW, { since });
  assert.equal(term.term.live?.status, 'busy', '重綁後廣播的 termInfo 帶著當下的 live（重綁不清掉、不重新 track）');
  assert.deepEqual(lives(A, CL.term.id, since), [], '重綁本身不推 live');
  since = A.got.length;
  writeLive(CL.pty.pid, { status: 'waiting', sessionId: NEW, name: null, nameSource: null });
  const ev = await nextLive(A, CL.term.id, since, (m) => m.live?.status === 'waiting');
  assert.deepEqual(ev.live, { status: 'waiting', raw: 'waiting', name: null, nameSource: null });
});

test('pid 狀態檔只對 claude 終端：Terminal 分頁與 codex 分頁（codex 用 thread id，見 codex-live-status.test.js）有同 pid 的狀態檔也不推、不讀', WS, async () => {
  const sh = await open(A, { kind: 'shell', cwd: PROJ });
  const cx = await open(A, { cwd: PROJ, agent: 'codex' });
  assert.equal(cx.term.agent, 'codex'); assert.equal(cx.term.alive, true, 'codex 分頁真的 spawn 了（有 pid）');
  const since = A.got.length;
  spy.hits.length = 0;
  writeLive(sh.pty.pid, { status: 'busy' });
  writeLive(cx.pty.pid, { status: 'busy' });
  await pause(POLL_WINDOW);
  writeLive(CL.pty.pid, { status: 'idle' });
  await nextLive(A, CL.term.id, since, (m) => m.live?.status === 'idle');
  await A.sync();
  assert.deepEqual(lives(A, sh.term.id, since), []);
  assert.deepEqual(lives(A, cx.term.id, since), []);
  assert.deepEqual(spy.hits.filter((h) => h.includes(`${sh.pty.pid}.json`) || h.includes(`${cx.pty.pid}.json`)), [], '沒讀非 claude 終端的狀態檔');
  const C = client(); await C.ready;
  const hello = await C.next((m) => m.t === 'hello');
  for (const id of [sh.term.id, cx.term.id]) assert.ok(!('live' in hello.terms.find((x) => x.id === id)), 'termInfo 不帶 live');
  await C.close();
  for (const t of [sh, cx]) A.send({ t: 'kill', id: t.term.id });
});

test('刪檔（claude 結束時會刪）→ live:null，termInfo 不再帶 live', WS, async () => {
  const since = A.got.length;
  fs.unlinkSync(path.join(SESS, `${CL.pty.pid}.json`));
  const ev = await nextLive(A, CL.term.id, since, (m) => m.live === null);
  assert.deepEqual(Object.keys(ev), ['t', 'id', 'live']);
  const C = client(); await C.ready;
  const hello = await C.next((m) => m.t === 'hello');
  assert.ok(!('live' in hello.terms.find((x) => x.id === CL.term.id)));
  await C.close();
});

test('claude 停用：推 live:null、不再讀 sessions/、不監看；重新啟用後恢復', WS, async () => {
  let since = A.got.length;
  writeLive(CL.pty.pid, { status: 'idle' });
  await nextLive(A, CL.term.id, since, (m) => m.live?.status === 'idle');
  since = A.got.length;
  const off = await post('/api/settings', { agents: { claude: { enabled: false } } });
  assert.equal(off.ok, true, JSON.stringify(off));
  await nextLive(A, CL.term.id, since, (m) => m.live === null);
  spy.hits.length = 0;
  writeLive(CL.pty.pid, { status: 'busy' });
  await pause(POLL_WINDOW);
  await A.sync();
  assert.deepEqual(spy.hits, [], 'claude 停用期間不碰 sessions/');
  assert.deepEqual(lives(A, CL.term.id, since).map((m) => m.live), [null]);
  since = A.got.length;
  assert.equal((await post('/api/settings', { agents: { claude: { enabled: true } } })).ok, true);
  const ev = await nextLive(A, CL.term.id, since, (m) => m.live?.status === 'busy');
  assert.equal(ev.live.status, 'busy', '重新啟用：重讀目前的狀態');
  assert.ok(spy.hits.length > 0, '對照組：啟用時間諜有紀錄');
});

test('exit 與 kill 之後不再追蹤：exit 先推 live:null、termInfo 無 live；之後狀態檔變了也不讀', WS, async () => {
  const X = await open(A, { cwd: PROJ, agent: 'claude' });
  const Y = await open(A, { cwd: PROJ, agent: 'claude' });
  let since = A.got.length;
  writeLive(X.pty.pid, { status: 'busy' });
  writeLive(Y.pty.pid, { status: 'busy' });
  await nextLive(A, X.term.id, since, (m) => m.live?.status === 'busy');
  await nextLive(A, Y.term.id, since, (m) => m.live?.status === 'busy');
  since = A.got.length;
  X.pty.exit({ exitCode: 0 }); // PTY 結束（claude 自己結束）
  const term = await A.next((m) => m.t === 'term' && m.term.id === X.term.id && m.term.alive === false, { since });
  assert.ok(!('live' in term.term), '結束的終端 termInfo 不帶 live');
  const seq = A.got.slice(since).filter((m) => (m.t === 'live' || m.t === 'exit') && m.id === X.term.id).map((m) => m.t);
  assert.deepEqual(seq, ['live', 'exit'], 'exit 之前先推 live:null');
  assert.equal(lives(A, X.term.id, since)[0].live, null);
  A.send({ t: 'kill', id: Y.term.id });
  await A.next((m) => m.t === 'term-closed' && m.id === Y.term.id, { since });
  spy.hits.length = 0;
  writeLive(X.pty.pid, { status: 'idle' });
  writeLive(Y.pty.pid, { status: 'idle' });
  await pause(POLL_WINDOW);
  assert.deepEqual(spy.hits.filter((h) => h.includes(`${X.pty.pid}.json`) || h.includes(`${Y.pty.pid}.json`)), [], 'exit／kill 後不再讀它們的狀態檔');
  A.send({ t: 'kill', id: X.term.id });
  A.send({ t: 'kill', id: CL.term.id });
  await A.close(); await B.close();
});

// ── TermManager.setLive：去重看四欄（watch 的 onChange 比的是整份解析結果，/clear 後 sessionId 變了也會呼叫） ──
test('setLive：只留四欄並凍結；四欄相同（sessionId／cwd 不同）回 false；null 清掉鍵；termInfo 有值才帶 live', async () => {
  const { TermManager, termInfo } = await import('../core/pty.js');
  const tm = new TermManager({ spawnFn: fakePty });
  const t = tm.start({ agent: 'claude', cwd: PROJ });
  assert.equal(t.pid, nextPid, 'PTY pid 記在終端上');
  const base = { pid: t.pid, sessionId: 'a', cwd: '/x', startedAt: 1, name: 'n', nameSource: 'derived', status: 'busy', raw: 'busy' };
  assert.equal(tm.setLive(t.id, base), true);
  assert.deepEqual(termInfo(t).live, { status: 'busy', raw: 'busy', name: 'n', nameSource: 'derived' });
  assert.ok(Object.isFrozen(t.live));
  assert.ok(!('pid' in termInfo(t)));
  assert.equal(tm.setLive(t.id, { ...base, sessionId: 'b', cwd: '/y', startedAt: 2 }), false, '四欄相同：不算變');
  assert.equal(tm.setLive(t.id, { ...base, status: null, raw: 'shell' }), true, 'raw 變了也算');
  assert.equal(tm.setLive(t.id, null), true);
  assert.ok(!('live' in termInfo(t)), 'null：termInfo 沒有 live 鍵');
  assert.equal(tm.setLive(t.id, null), false);
  assert.equal(tm.setLive('no-such-id', base), false);
  const sh = tm.startShell({ cwd: PROJ }, () => ({ bin: 'sh', args: [], env: {} }));
  assert.equal(termInfo(sh).pid, sh.pid, 'Terminal 分頁記 pid 並帶進 termInfo（資訊欄的 PID 分類）；即時狀態照樣不追蹤它（上面「只追蹤 claude 終端」）');
  tm.killAll();
});

// ── fake-claude-tui.cjs：FAKE_CLAUDE_SESSIONS（Electron 自檢的假狀態檔） ──
test('fake-claude-tui：FAKE_CLAUDE_SESSIONS 以自己的 pid 寫狀態檔、依輸入切 status、結束時刪檔', { skip: process.platform === 'win32' && 'SIGHUP' }, async () => {
  const dir = path.join(ROOT, 'fake-sessions'); fs.mkdirSync(dir);
  const sid = randomUUID();
  const ch = spawn(process.execPath, [FAKE_TUI, '--session-id', sid], { cwd: PROJ, env: { ...process.env, FAKE_CLAUDE_SESSIONS: dir, FAKE_CLAUDE_BUSY_MS: '300' }, stdio: ['pipe', 'ignore', 'inherit'] });
  const file = path.join(dir, `${ch.pid}.json`);
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const until = async (pred, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = read(); if (pred(v)) return v; if (Date.now() > end) throw new Error('等不到：' + JSON.stringify(v)); await pause(30); } };
  try {
    const first = await until((v) => v?.status === 'idle');
    assert.equal(first.pid, ch.pid); assert.equal(first.sessionId, sid); assert.equal(first.cwd, PROJ);
    assert.ok(Number.isFinite(first.startedAt));
    assert.deepEqual([first.name, first.nameSource], [`${path.basename(PROJ)}-1`, 'derived'], '啟動就有自動名稱');
    ch.stdin.write('/rename 交接用\n');
    const renamed = await until((v) => v?.nameSource === 'user');
    assert.deepEqual([renamed.name, renamed.status], ['交接用', 'idle'], '/rename 只改名稱、不切 busy');
    ch.stdin.write('你好\n');
    await until((v) => v?.status === 'busy');
    await until((v) => v?.status === 'idle');
    ch.stdin.write('/wait\n');
    await until((v) => v?.status === 'waiting');
    ch.stdin.write('/clear\n');
    const cleared = await until((v) => v?.status === 'idle' && v.sessionId !== sid);
    assert.equal(cleared.pid, ch.pid, '/clear 換 session 但 pid 不變');
    assert.deepEqual([cleared.name, cleared.nameSource], [`${path.basename(PROJ)}-2`, 'derived']);
  } finally {
    const gone = new Promise((r) => ch.once('exit', r));
    ch.kill('SIGHUP'); await gone;
  }
  assert.equal(fs.existsSync(file), false, '結束時刪檔');
});

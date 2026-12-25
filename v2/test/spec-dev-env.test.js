// T-009 S3：spec 開發指示開的分頁帶 CC_WB_SPEC_DEV（auto:<id>／dev:<id>），給 Claude 端的報告守門 hook 認。
// 照 claude-launch.test.js 的作法走真的 server（注入假 PTY），但另開一支：不加進快照的情境清單（那邊 keys 要與基準相同）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-specdev-'));
const CCH = path.join(ROOT, 'cc'), UH = path.join(ROOT, 'home'), PROJ = path.join(ROOT, 'proj');
fs.mkdirSync(UH, { recursive: true }); fs.mkdirSync(PROJ, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude');
// 在工作台的 spec 開發分頁裡跑測試時，這個行程本身就帶這兩個變數：先清掉，差異才看得出來
delete process.env.CC_WB_SPEC_DEV; delete process.env.CC_WB_ASK;

const SID = '90909090-0000-4000-8000-000000000001';
const DEV = '請照 docs/specs/T-9_開發.md 開發 T-9：一次做一個切片，從 S1 開始';
const AUTO = '請照 C:\\Users\\x\\other proj\\docs\\specs\\T_001_開發.md 全自動開發 T_001：不要停下等我，一次做到底';

let srv, port, base, H;
const spawned = [];
const fakePty = (bin, args, opts) => { const p = { exit: null, killed: 0, onData() {}, onExit(fn) { p.exit = fn; }, write() {}, resize() {}, kill() { p.killed++; } }; spawned.push({ bin, args, opts, p }); return p; }; // T-010：記下 kill 次數、留住 onExit 好模擬結束
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());
function envDiff(env) {
  const removed = Object.keys(process.env).filter((k) => !(k in env)).sort();
  const added = {};
  for (const k of Object.keys(env).sort()) if (process.env[k] !== env[k]) added[k] = env[k];
  return { removed, added };
}
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 3000) => new Promise((resolve, reject) => { waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}
let n = 0;
async function startEnv(msg) {
  const c = client(); await c.ready;
  const ref = 'r' + (++n), at = spawned.length;
  c.send({ t: 'start', ref, cols: 100, rows: 30, ...msg });
  const st = await c.next((m) => (m.t === 'started' || m.t === 'error') && m.ref === ref);
  assert.equal(st.t, 'started', st.m || '');
  assert.equal(spawned.length, at + 1, '只 spawn 一次');
  c.send({ t: 'kill', id: st.term.id });
  await c.next((m) => m.t === 'term-closed' && m.id === st.term.id);
  await c.close();
  return envDiff(spawned[at].opts.env);
}
const plugins = (p) => post('/api/settings', { plugins: p }).then((r) => assert.equal(r.ok, true));

before(async () => {
  const dir = path.join(CCH, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID, cwd: PROJ, timestamp: '2026-11-26T00:00:00Z', message: { role: 'user', content: '測試' } }) + '\n');
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('AC1.6 開發指示 prefill 的分頁帶 CC_WB_SPEC_DEV 且與 CC_WB_ASK 並存', async () => {
  await plugins({ grill: false });
  assert.equal((await startEnv({ cwd: PROJ, prefill: AUTO })).added.CC_WB_SPEC_DEV, 'auto:T_001');
  const devOff = await startEnv({ cwd: PROJ, prefill: DEV });
  assert.equal(devOff.added.CC_WB_SPEC_DEV, 'dev:T-9');
  assert.ok(!('CC_WB_ASK' in devOff.added), 'grill 關著時沒有 CC_WB_ASK');
  await plugins({ grill: true });
  for (const [prefill, want] of [[AUTO, 'auto:T_001'], [DEV, 'dev:T-9']]) {
    const d = await startEnv({ cwd: PROJ, prefill });
    assert.equal(d.added.CC_WB_SPEC_DEV, want);
    assert.match(d.added.CC_WB_ASK || '', /\.json$/, 'grill 開著時同時有 CC_WB_ASK');
  }
  await plugins({ grill: false });
});

test('AC1.7 非開發分頁不帶 CC_WB_SPEC_DEV、env 差異與快照相同', async () => {
  await plugins({ grill: false });
  const none = await startEnv({ cwd: PROJ });
  const plain = await startEnv({ cwd: PROJ, prefill: '請看 README' });
  const bad = await startEnv({ cwd: PROJ, prefill: '先等一下。' + DEV });
  const resume = await startEnv({ sessionId: SID });
  for (const [name, d] of [['沒有 prefill', none], ['一般 prefill', plain], ['開頭被改掉的開發指示', bad], ['resume', resume]]) {
    assert.ok(!('CC_WB_SPEC_DEV' in d.added), `${name}：不該有 CC_WB_SPEC_DEV`);
    assert.ok(!('CC_WB_ASK' in d.added), `${name}：grill 關著時不該有 CC_WB_ASK`);
  }
  // 與沒有 prefill 的新對話差異完全相同（快照本身由 claude-launch.test.js 比對）
  assert.deepEqual(plain, none);
  assert.deepEqual(bad, none);
});

test('AC2.3 CC_WB_SPEC_DEV 不受插件開關影響', async () => {
  await plugins({ grill: false, spec: false });
  const d = await startEnv({ cwd: PROJ, prefill: DEV });
  assert.equal(d.added.CC_WB_SPEC_DEV, 'dev:T-9');
  assert.ok(!('CC_WB_ASK' in d.added));
});

// ── T-010 S8：同一份 spec 已在實做時不開第二個分頁 ────────────────────────
const PROJ2 = path.join(ROOT, 'proj2');
fs.mkdirSync(PROJ2, { recursive: true });
const DEV10 = '請照 docs/specs/T-010_規格.md 開發 T-010：一次做一個切片，從 S1 開始';
const AUTO10 = '請照 docs/specs/T-010_規格.md 全自動開發 T-010：不要停下等我，一次做到底';
const AUTO11 = '請照 docs/specs/T-011_規格.md 全自動開發 T-011：不要停下等我，一次做到底';
async function open(c, msg) {
  const ref = 'r' + (++n);
  c.send({ t: 'start', ref, cols: 100, rows: 30, ...msg });
  return c.next((m) => (m.t === 'started' || m.t === 'error' || m.t === 'spec-dev-busy') && m.ref === ref);
}
async function listTerms() { const c = client(); const hello = c.next((m) => m.t === 'hello'); await c.ready; const h = await hello; await c.close(); return h.terms; }
async function killAll() {
  const c = client(); await c.ready;
  for (const t of await listTerms()) { c.send({ t: 'kill', id: t.id }); await c.next((m) => m.t === 'term-closed' && m.id === t.id); }
  await c.close();
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('AC5.1 同一份 spec 已在實做時不開第二個分頁', async () => {
  await killAll();
  const a = client(); await a.ready;
  const old = await open(a, { cwd: PROJ, prefill: DEV10, title: '舊的實做分頁' });
  assert.equal(old.t, 'started');
  const b = client(); await b.ready;
  const at = spawned.length, before = (await listTerms()).length;
  const bcast = a.next((m) => m.t === 'term', 500).then(() => true, () => false); // a 是另一個前端：有廣播 term 就收得到
  const busy = await open(b, { cwd: PROJ, prefill: AUTO10 });
  assert.equal(busy.t, 'spec-dev-busy');
  assert.equal(busy.other.id, old.term.id);
  assert.equal(busy.other.title, old.term.title);
  await pause(200);
  assert.equal(spawned.length, at, 'terms.start 沒被呼叫');
  assert.equal((await listTerms()).length, before, '終端數量不變');
  assert.equal(await bcast, false, '不廣播 term');
  await a.close(); await b.close();
});

test('AC5.2 轉移時結束舊分頁再開新對話', async () => {
  await killAll();
  const a = client(); await a.ready;
  const at0 = spawned.length;
  const old = await open(a, { cwd: PROJ, prefill: DEV10 });
  const oldPty = spawned[at0].p;
  const b = client(); await b.ready;
  const closed = a.next((m) => m.t === 'term-closed' && m.id === old.term.id);
  const at = spawned.length;
  const st = await open(b, { cwd: PROJ, prefill: AUTO10, takeover: true });
  assert.equal(st.t, 'started', st.m || '');
  assert.equal(oldPty.killed, 1, '舊終端的 pty.kill 有被呼叫');
  await closed; // 廣播 term-closed
  const ids = (await listTerms()).map((t) => t.id);
  assert.ok(!ids.includes(old.term.id), 'terms.list() 不含舊 id');
  assert.ok(ids.includes(st.term.id));
  assert.equal(envDiff(spawned[at].opts.env).added.CC_WB_SPEC_DEV, 'auto:T-010');
  await a.close(); await b.close();
});

test('AC5.3 不同編號、不同專案、已結束與一般分頁照常開', async () => {
  await killAll();
  const a = client(); await a.ready;
  const at0 = spawned.length;
  await open(a, { cwd: PROJ, prefill: DEV10 });
  const oldPty = spawned[at0].p;
  for (const [name, msg] of [['(a) 編號 T-011', { cwd: PROJ, prefill: AUTO11 }], ['(b) 不同 cwd', { cwd: PROJ2, prefill: AUTO10 }], ['(d) 一般 prefill', { cwd: PROJ, prefill: '請看 README' }]]) {
    const r = await open(a, msg);
    assert.equal(r.t, 'started', name);
  }
  // cwd 的反斜線、大小寫、結尾斜線，以及編號大小寫都不影響：仍算同一份
  const variant = PROJ.replace(/\\/g, '/').toUpperCase() + '/';
  const busy = await open(a, { cwd: variant, prefill: AUTO10.replace('全自動開發 T-010', '全自動開發 t-010') });
  assert.equal(busy.t, 'spec-dev-busy', 'cwd 與編號正規化後相同');
  // (c) 舊終端已結束
  oldPty.exit({ exitCode: 0 });
  await pause(50);
  const r = await open(a, { cwd: PROJ, prefill: AUTO10 });
  assert.equal(r.t, 'started', '(c) 已結束的不算');
  await a.close();
});

test('AC5.5 只有開發分頁帶 specDev 標記', async () => {
  await killAll();
  const a = client(); await a.ready;
  const dev = await open(a, { cwd: PROJ, prefill: DEV10 });
  const auto = await open(a, { cwd: PROJ2, prefill: AUTO10 });
  const plain = await open(a, { cwd: PROJ });
  assert.equal(dev.term.specDev, 'dev:T-010');
  assert.equal(auto.term.specDev, 'auto:T-010');
  assert.deepEqual(Object.keys(plain.term), ['id', 'sessionId', 'cwd', 'title', 'model', 'startedAt', 'alive', 'exitCode', 'agent', 'tui'], '一般終端的 termInfo 欄位和改動前相同');
  const list = await listTerms();
  assert.equal(list.find((t) => t.id === dev.term.id).specDev, 'dev:T-010');
  assert.ok(!('specDev' in list.find((t) => t.id === plain.term.id)));
  await a.close();
  await killAll();
});

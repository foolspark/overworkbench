// T-036 S2：監看中樞（v2/server/watchhub.js）。
// AC2.1：真 start()＋grill 已啟用＋已收到 hello 的 WS 用戶端；asks/ 連寫 3 個檔，1000ms 內只收到 1 則 {t:'grill'}（搬檔前後都成立）。
// AC2.3：直接呼叫 createWatchHub，注入假 fs.watch／假 agents／假 settings／假 index，驗 trustMs、error 重建、close 後不再開。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-watchhub-')));
process.env.CC_HOME = HOME;
process.env.CC_CLAUDE_BIN = path.join(HOME, 'bin', 'claude');
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ theme: 'dark', plugins: { grill: true } }));

const { start } = await import('../server/index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let srv, ws;
before(async () => {
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
});
after(async () => {
  try { ws?.terminate(); } catch { /* */ }
  await srv?.shutdown();
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ }
});

test('AC2.1 watchhub 匯出 createWatchHub，index.js 不再直接 fs.watch', async () => {
  const mod = await import('../server/watchhub.js');
  assert.equal(typeof mod.createWatchHub, 'function');
  const src = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /fs\.watch\(/, 'index.js 不再直接 fs.watch');
  assert.match(src, /const storeWatch = hub\.storeWatch/);
});

test('AC2.1 asks 寫檔仍合併成一則 grill（搬檔前後都成立）', async () => {
  const { ASK_DIR } = await import('../core/grill.js');
  const got = [];
  ws = new WebSocket(`ws://127.0.0.1:${new URL(srv.url).port}/ws?token=${srv.token}`);
  ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
  await new Promise((resolve, reject) => { ws.once('message', resolve); ws.once('error', reject); }); // hello
  got.length = 0;
  fs.mkdirSync(ASK_DIR, { recursive: true });
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) { fs.writeFileSync(path.join(ASK_DIR, `t${i}.json`), '{}'); await sleep(30); }
  await sleep(Math.max(0, 1000 - (Date.now() - t0)));
  assert.equal(got.filter((m) => m.t === 'grill').length, 1, '三次寫檔合併成一則 grill');
});

// ── AC2.3 ──
class FakeWatcher extends EventEmitter { constructor(dir, cb) { super(); this.dir = dir; this.cb = cb; this.closed = false; } close() { this.closed = true; } }

test('AC2.3 createWatchHub 的 trustMs 切換、存檔 watcher 出錯重建與 close 後不再開 watcher', async () => {
  const { createWatchHub } = await import('../server/watchhub.js');
  const opened = [];
  const fakeFs = { watch: (dir, opts, cb) => { const w = new FakeWatcher(dir, typeof opts === 'function' ? opts : cb); opened.push(w); return w; }, mkdirSync() {} };
  const store = { agent: 'fake', roots: () => [{ dir: '/fake/root', recursive: true, match: /\.jsonl$/ }], sessionIdOf: () => null };
  let enabled = false;
  const se = { plugins: {} };
  const index = { trustMs: 0, touch() {} };
  const terms = { noteFileChange() {}, dropNewSessionWatches() {} };
  const hub = createWatchHub({
    index, fs: fakeFs, broadcast() {},
    settings: { get: async () => se },
    agents: { get: () => ({ home: { handoff: '/fake/handoff', techKb: '/fake/kb' } }), isEnabled: () => enabled },
    registry: { active: () => false },
    activeStores: () => (enabled ? [store] : []),
    quota: { poke() {} },
    rebuildIndex: async () => {},
  });
  hub.attachTerms(terms);
  const sw = hub.storeWatch;
  assert.equal(typeof sw.sync, 'function'); assert.equal(typeof sw.syncHome, 'function'); assert.equal(typeof sw.close, 'function');
  const bad = []; const onBad = (e) => bad.push(e); process.on('uncaughtException', onBad);
  const warn = console.warn; console.warn = () => {};
  try {
    await sw.sync();
    assert.equal(index.trustMs, 1500, '沒有 agent 啟用：1500');
    assert.equal(opened.length, 0);
    enabled = true;
    await sw.sync();
    assert.equal(index.trustMs, 10000, '有監看：10000');
    assert.equal(opened.length, 1);
    const w = opened[0];
    w.emit('error', Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    await sleep(30);
    assert.deepEqual(bad, [], 'error 不會變成 uncaughtException');
    assert.equal(w.closed, true);
    assert.equal(index.trustMs, 1500, 'error 後監看歸零：回 1500');
    await sw.sync();
    assert.equal(opened.length, 2, 'sync 重建');
    assert.equal(index.trustMs, 10000);
    sw.close();
    assert.ok(opened.every((x) => x.closed), 'close 後全部關掉');
    const n = opened.length;
    await sw.sync();
    assert.equal(opened.length, n, 'close 之後 sync 不再開新 watcher');
  } finally { console.warn = warn; process.off('uncaughtException', onBad); }
});

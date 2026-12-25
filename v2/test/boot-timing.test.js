// T-013 R9：啟動分段計時與伺服器端的啟動優化（node-pty 與遷移並行、listen 後暖對話索引）。拋棄式 CC_HOME，不碰真的 ~/.claude
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-boot-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 agent
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
const { start } = await import('../server/index.js');
const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
const servers = [];
const boot = async (opts) => { const s = await start({ port: 0, ...opts }); servers.push(s); return s; };
after(async () => { for (const s of servers) await s.shutdown().catch(() => {}); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('AC9.1 start 回傳各啟動階段的耗時', async () => {
  const srv = await boot({ ptySpawn: fakePty });
  const t = srv.bootTimings;
  assert.ok(t && typeof t === 'object', '回傳物件帶 bootTimings');
  for (const k of ['migrate', 'pins', 'settings', 'firstRun', 'pty', 'listen', 'remote', 'total']) {
    assert.equal(typeof t[k], 'number', `${k} 是數字`);
    assert.ok(Number.isFinite(t[k]) && t[k] >= 0, `${k} ≥ 0（${t[k]}）`);
  }
  assert.ok(t.total >= t.listen, 'total 涵蓋各段');
  console.log('bootTimings', JSON.stringify(t));
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('AC9.2 載入 node-pty 與遷移步驟並行執行', async () => {
  let ptyStart = 0, migrateEnd = 0;
  const t0 = performance.now();
  const srv = await boot({
    loadPty: async () => { ptyStart = performance.now(); await sleep(300); return fakePty; },
    migrate: async () => { await sleep(300); migrateEnd = performance.now(); },
  });
  const total = performance.now() - t0;
  console.log(`AC9.2 loadPty 開始 ${Math.round(ptyStart - t0)}ms、migrate 結束 ${Math.round(migrateEnd - t0)}ms、start() 共 ${Math.round(total)}ms（< 550ms 只當輔助：${total < 550}）`);
  assert.ok(ptyStart > 0 && migrateEnd > 0, '兩個注入的步驟都有跑');
  assert.ok(ptyStart < migrateEnd, 'loadPty 開始的時間早於 migrate 結束（兩段重疊）');
  assert.equal(srv.hasPty, true);
});

test('AC9.4 node-pty 載入失敗時伺服器仍啟動且回報無 PTY', async () => {
  const srv = await boot({ loadPty: () => null });
  assert.equal(srv.hasPty, false, 'start() 回傳 hasPty=false');
  const ws = new WebSocket(`${srv.url.replace('http', 'ws')}ws?token=${srv.token}`);
  const hello = await new Promise((resolve, reject) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'hello') resolve(m); }; ws.onerror = reject; });
  ws.close();
  assert.equal(hello.pty, false, 'hello 的 pty 是 false');
  const r = await fetch(srv.url + 'api/conversations', { headers: { 'x-cc-token': srv.token } }).then((x) => x.json());
  assert.equal(r.ok, true, '照樣 listen、API 可用');
});

test('AC9.5 啟動後暖好對話索引首個清單請求不重掃', async () => {
  fs.mkdirSync(path.join(HOME, 'projects'), { recursive: true }); // claude 的存檔資料夾：有監看 → trustMs 10000
  let scans = 0;
  const fake = Array.from({ length: 20 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, agent: 'claude', title: `假對話 ${i}`, cwd: HOME, projectCwd: HOME, state: 'recent', mtime: Date.now(), activeAt: Date.now(), file: path.join(HOME, `f${i}.jsonl`) }));
  const srv = await boot({ ptySpawn: fakePty, scanConvs: async () => { scans++; await sleep(50); return fake; } });
  const get = () => fetch(srv.url + 'api/conversations', { headers: { 'x-cc-token': srv.token } }).then((x) => x.json());
  for (let i = 0; i < 20 && !scans; i++) await sleep(50); // 暖機在背景跑（start() 不等它）
  assert.equal(scans, 1, '還沒有任何清單請求，listen 後就已經暖過一次對話索引');
  const a = await get(), b = await get();
  assert.equal(a.list.length, 20); assert.equal(b.list.length, 20);
  assert.equal(scans, 1, '啟動＋兩次請求，scanConvs 只呼叫 1 次（沿用 listen 後的暖機掃描）');
  await sleep(1700); // 超過沒有監看時的 1500ms：有監看（10000ms）就還不重掃（B9）
  await get();
  assert.equal(scans, 1, '有監看時 1.7 秒後仍沿用快照');
});

test('AC9.3 調整啟動順序後首次偵測仍先於任何掃描', async () => {
  const { spawnSync } = await import('node:child_process');
  const { pathToFileURL, fileURLToPath } = await import('node:url');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-boot-fr-')), cc = path.join(dir, 'cc'), home = path.join(dir, 'home');
  fs.mkdirSync(path.join(cc, 'projects'), { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const SERVER = pathToFileURL(fileURLToPath(new URL('../server/index.js', import.meta.url))).href;
  const SETTINGS = path.join(cc, 'cc-client', 'v2-settings.json');
  const code = `
const fs = await import('node:fs');
const seen = [];
const snap = (what) => { let s = null; try { s = JSON.parse(fs.readFileSync(${JSON.stringify(SETTINGS)}, 'utf8')); } catch {} seen.push({ what, written: !!(s && s.agents && s.agents.claude && s.agents.claude.enabled === false && s.pluginBase) }); };
const { start } = await import(${JSON.stringify(SERVER)});
const srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }), scanConvs: async () => { snap('scan'); return []; } });
await fetch(srv.url + 'api/conversations', { headers: { 'x-cc-token': srv.token } }).then((r) => r.json());
snap('after');
await srv.shutdown();
process.stdout.write('RESULT ' + JSON.stringify({ seen, firstRun: srv.bootTimings.firstRun }) + '\\n');
process.exit(0);`;
  const env = { ...process.env, CC_HOME: cc, HOME: home, USERPROFILE: home, CC_NO_UPDATE_CHECK: '1', CC_NO_SHELL_PATH: '1',
    CC_CLAUDE_BIN: path.join(dir, 'bin', 'claude'), SP_CLAUDE_BIN: path.join(dir, 'bin', 'claude'), CC_CODEX_BIN: path.join(dir, 'bin', 'codex'), CC_GEMINI_BIN: path.join(dir, 'bin', 'gemini') };
  delete env.CC_NO_FIRST_RUN; // 全新安裝：要跑首次偵測（三支假指令都不存在＝本機沒有 agent，不碰真的指令）
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, r.stderr);
  const out = JSON.parse(line.slice(7));
  console.log('AC9.3', JSON.stringify(out));
  assert.ok(out.seen.length >= 2 && out.seen.some((x) => x.what === 'scan'), '有對話掃描');
  for (const x of out.seen) assert.equal(x.written, true, `${x.what} 之前首次偵測的結果已寫進設定（D30）`);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* */ }
});

// AC9.9 實機 8 秒：第二個工作台和開著的那個搶同一份 userData，第一次碰 localStorage 被鎖卡住約 6 秒。
// 改成單一實例：拿不到鎖就叫出已開的視窗並結束，而且要在啟動伺服器之前判斷
test('AC9.9 接線守門：main.js 單一實例，第二次啟動改叫出已開的視窗', () => {
  const main = fs.readFileSync(new URL('../../electron/main.js', import.meta.url), 'utf8');
  const lock = main.indexOf('requestSingleInstanceLock()');
  assert.ok(lock > 0, '有 app.requestSingleInstanceLock()');
  assert.ok(lock < main.indexOf("await import('../v2/server/index.js')"), '在載入伺服器之前就判斷');
  assert.match(main, /app\.on\('second-instance'/, '已開的那個收到 second-instance 會叫出視窗');
});

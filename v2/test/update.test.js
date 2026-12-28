// 更新檢查（原始碼版）：拋棄式 bare repo＋clone 當 App 根目錄，只打 /api/update 與 /api/update/check
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-upd-'));
const BARE = path.join(HOME, 'remote.git'), ROOT = path.join(HOME, 'app'), OTHER = path.join(HOME, 'other');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
process.env.CC_APP_ROOT = ROOT;
const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
const commit = (dir, msg, version) => {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: version || '1.0.0' }));
  fs.writeFileSync(path.join(dir, 'a.txt'), msg + Math.random()); g(dir, 'add', '.'); g(dir, 'commit', '-qm', msg);
};
let srv, req;
const get = () => req('GET', '/api/update').then((r) => r.status);
const check = () => req('POST', '/api/update/check').then((r) => r.status);
const branch = () => g(ROOT, 'rev-parse', '--abbrev-ref', 'HEAD');

before(async () => {
  g(HOME, 'init', '-q', '--bare', BARE);
  g(HOME, 'clone', '-q', BARE, ROOT);
  commit(ROOT, 'init'); g(ROOT, 'push', '-q', '-u', 'origin', 'HEAD');
  g(HOME, 'clone', '-q', BARE, OTHER);
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  // 每次開新連線：execFileSync 會卡住 event loop，重用閒置連線會 ECONNRESET（同 git.test.js）
  req = (method, p) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: H, agent: false }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    r.on('error', reject); r.end();
  });
});
after(() => { srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('檢查前：尚無結果，形狀齊全', async () => {
  const s = await get();
  assert.deepEqual(Object.keys(s).sort(), ['ahead', 'available', 'behind', 'checkedAt', 'current', 'download', 'error', 'items', 'latest', 'mode', 'url']);
  assert.equal(s.checkedAt, null); assert.equal(s.available, false);
});

test('已是最新：behind 0、available 假，結果存進 cc-client/update.json', async () => {
  const s = await check();
  assert.equal(s.mode, 'source'); assert.equal(s.error, null);
  assert.deepEqual([s.behind, s.ahead, s.available, s.items], [0, 0, false, []]);
  assert.equal(s.current.version, '1.0.0'); assert.ok(s.checkedAt);
  assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, 'cc-client', 'update.json'), 'utf8')).checkedAt, s.checkedAt);
});

test('落後：available 真，items 是新 commit 標題（新的在前），帶遠端版號', async () => {
  commit(OTHER, 'feat: 一'); commit(OTHER, 'fix: 二', '1.1.0'); g(OTHER, 'push', '-q', 'origin', 'HEAD');
  const s = await check();
  assert.deepEqual([s.behind, s.ahead, s.available], [2, 0, true]);
  assert.deepEqual(s.items, ['fix: 二', 'feat: 一']);
  assert.equal(s.latest.version, '1.1.0'); assert.equal(s.current.version, '1.0.0');
  assert.equal(s.latest.id, g(OTHER, 'rev-parse', '--short', 'HEAD'));
});

test('分岔：回報 behind＋ahead，available 假', async () => {
  commit(ROOT, 'local: 只在本機');
  const s = await check();
  assert.deepEqual([s.behind, s.ahead, s.available], [2, 1, false]);
  assert.equal(s.items.length, 2);
});

test('本機超前：回報 ahead，available 假', async () => {
  g(ROOT, 'reset', '-q', '--hard', 'origin/' + branch());
  commit(ROOT, 'local: 超前', '1.2.0');
  const s = await check();
  assert.deepEqual([s.behind, s.ahead, s.available, s.items], [0, 1, false, []]);
});

test('離線：保留上次成功內容，只更新 error 與 checkedAt', async () => {
  const prev = await check();
  g(ROOT, 'remote', 'set-url', 'origin', path.join(HOME, 'nope.git'));
  await new Promise((r) => setTimeout(r, 5));
  const s = await check();
  assert.match(s.error, /無法連線遠端/);
  assert.ok(s.checkedAt > prev.checkedAt);
  assert.deepEqual([s.ahead, s.behind, s.current, s.latest], [prev.ahead, prev.behind, prev.current, prev.latest]);
  assert.deepEqual(await get(), s);
  g(ROOT, 'remote', 'set-url', 'origin', BARE);
  assert.equal((await check()).error, null, '恢復後清掉 error');
});

test('並發檢查共用同一次結果', async () => {
  const [a, b] = await Promise.all([check(), check()]);
  assert.equal(a.checkedAt, b.checkedAt);
});

test('重開後先讀上次存檔', async () => {
  const last = await get();
  const { createUpdater } = await import('../core/update.js');
  const u = createUpdater({ root: ROOT, file: path.join(HOME, 'cc-client', 'update.json') });
  assert.deepEqual(await u.get(), last);
});

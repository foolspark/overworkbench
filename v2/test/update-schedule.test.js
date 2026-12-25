// 更新檢查排程：啟動即檢查並推 WS、updateCheck 關閉不排程且切換立即生效、updateDismissed 可寫
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-updsch-'));
const BARE = path.join(HOME, 'remote.git'), ROOT = path.join(HOME, 'app');
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_APP_ROOT = ROOT;
const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
let srv, req, ws;
const msgs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitMsg = async (n, ms = 8000) => { const t0 = Date.now(); while (msgs.length < n) { if (Date.now() - t0 > ms) throw new Error('等不到 WS update'); await sleep(30); } };

before(async () => {
  g(HOME, 'init', '-q', '--bare', BARE);
  g(HOME, 'clone', '-q', BARE, ROOT);
  fs.writeFileSync(path.join(ROOT, 'package.json'), '{"version":"1.0.0"}');
  g(ROOT, 'add', '.'); g(ROOT, 'commit', '-qm', 'init'); g(ROOT, 'push', '-q', '-u', 'origin', 'HEAD');
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  req = (method, p, body) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: H, agent: false }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    r.on('error', reject); r.end(body ? JSON.stringify(body) : undefined);
  });
  ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${srv.token}`);
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.t === 'update') msgs.push(m); };
  await new Promise((r) => { ws.onopen = r; });
});
after(() => { try { ws?.close(); } catch { /* */ } srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('updateCheck 預設開；伺服器啟動後自動檢查並留下結果', async () => {
  assert.equal((await req('GET', '/api/settings')).settings.updateCheck, true);
  const t0 = Date.now();
  while (!(await req('GET', '/api/update')).status.checkedAt) { if (Date.now() - t0 > 8000) throw new Error('啟動沒有自動檢查'); await sleep(50); }
  assert.equal((await req('GET', '/api/update')).status.error, null);
});

test('關閉 updateCheck 後手動檢查仍可用；再開啟立即檢查並推 WS {t:update,status}', async () => {
  await sleep(500);
  assert.equal((await req('POST', '/api/settings', { updateCheck: false })).settings.updateCheck, false);
  const b = msgs.length;
  const m = (await req('POST', '/api/update/check')).status;
  assert.ok(m.checkedAt);
  await waitMsg(b + 1);
  const n = msgs.length;
  await req('POST', '/api/settings', { updateCheck: true });
  await waitMsg(n + 1);
  assert.ok(msgs.at(-1).status.checkedAt >= m.checkedAt);
});

test('updateDismissed 可由 /api/state 寫入，且只收字串', async () => {
  let r = await req('POST', '/api/state', { updateDismissed: 'abc1234' });
  assert.equal(r.state.updateDismissed, 'abc1234');
  assert.equal((await req('GET', '/api/settings')).state.updateDismissed, 'abc1234');
  r = await req('POST', '/api/state', { updateDismissed: 42 });
  assert.equal(r.state.updateDismissed, null);
});

// 這支測試檔剛好有起伺服器：順便守 /api/state 的白名單（STATE_KEYS 漏了欄位時存檔照樣回 ok、欄位卻被默默丟掉）
test('手機特殊鍵列的順序與隱藏（softkeyOrder／softkeyHidden，#55）可由 /api/state 寫入，null＝還原預設', async () => {
  let r = await req('POST', '/api/state', { softkeyOrder: ['esc', 'kbd'], softkeyHidden: ['home', 3] });
  assert.deepEqual([r.state.softkeyOrder, r.state.softkeyHidden], [['esc', 'kbd'], ['home']]);
  assert.deepEqual((await req('GET', '/api/settings')).state.softkeyHidden, ['home']);
  r = await req('POST', '/api/state', { softkeyOrder: null, softkeyHidden: null });
  assert.deepEqual([r.state.softkeyOrder, r.state.softkeyHidden], [null, null]);
});

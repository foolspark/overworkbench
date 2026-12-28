// 更新檢查（打包版）：沒有 .git 的暫存 App 根目錄＋假 GitHub API（CC_RELEASE_API 指向本機 http），只打 /api/update 與 /api/update/check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-updpk-'));
const ROOT = path.join(HOME, 'app');
fs.mkdirSync(ROOT);
fs.writeFileSync(path.join(ROOT, 'package.json'), JSON.stringify({ version: '1.2.3' }));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
process.env.CC_APP_ROOT = ROOT;

// 假 GitHub：mode＝<tag>｜404｜ratelimit｜broken｜notjson；其餘值當 tag_name 回 releases/latest。收到的請求記在 hits
let mode = '';
const hits = [];
const api = http.createServer((q, res) => {
  hits.push({ url: q.url, headers: q.headers });
  const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
  if (mode === '404') return send(404, { message: 'Not Found' });
  if (mode === 'ratelimit') return send(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' });
  if (mode === 'broken') return send(500, { message: 'boom' });
  if (mode === 'notjson') return send(200, '<html>');
  const dl = (name) => ({ name, browser_download_url: `https://github.com/foolspark/overworkbench/releases/download/${mode}/${name}` });
  const v = mode.replace(/^v/, '');
  send(200, { tag_name: mode, html_url: `https://github.com/foolspark/overworkbench/releases/tag/${mode}`, body: '## 新功能\n\n- 一\n- 二\n',
    assets: [dl(`overworkbench-${v}-win-x64.zip`), dl(`overworkbench-${v}-win-x64-setup.exe`), dl(`overworkbench-${v}-mac-arm64.zip`), dl('SHA256SUMS.txt')] });
});

let srv, req;
const check = (m) => { mode = m; return req('POST', '/api/update/check').then((r) => r.status); };

before(async () => {
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  process.env.CC_RELEASE_API = `http://127.0.0.1:${api.address().port}`;
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  req = (method, p) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: H, agent: false }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    r.on('error', reject); r.end();
  });
});
after(() => { srv?.shutdown(); api.close(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('尚未檢查：沒有 Release 網址時 open-release 拒絕（不會開瀏覽器）', async () => {
  const r = await req('POST', '/api/update/open-release');
  assert.equal(r.ok, false); assert.match(r.error, /沒有可開啟/);
  // 這支測試之後的檢查都會存下真的 download（開下去就是真的瀏覽器），所以拒絕路徑只能在這裡、還沒檢查前驗
  const d = await req('POST', '/api/update/open-download');
  assert.equal(d.ok, false); assert.match(d.error, /沒有可下載的安裝檔/);
});

test('有較新 Release：available 真，latest.id 是 tag，items 是說明、url 是 Release 頁；不需要 gh，直接打 GitHub API', async () => {
  hits.length = 0;
  const s = await check('v1.3.0');
  assert.equal(s.mode, 'packaged'); assert.equal(s.error, null);
  assert.equal(s.available, true);
  assert.deepEqual(s.current, { version: '1.2.3', commit: null });
  assert.deepEqual(s.latest, { version: '1.3.0', commit: null, id: 'v1.3.0' });
  assert.deepEqual(s.items, ['## 新功能', '- 一', '- 二']);
  assert.equal(s.url, 'https://github.com/foolspark/overworkbench/releases/tag/v1.3.0');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, '/repos/foolspark/overworkbench/releases/latest');
  assert.match(hits[0].headers['user-agent'], /overworkbench/, 'GitHub API 要求帶 User-Agent');
  assert.match(hits[0].headers.accept, /application\/vnd\.github\+json/);
  assert.equal(hits[0].headers.authorization, undefined, '不帶任何 token');
});

test('有較新 Release：download 是這個平台的安裝檔（Windows＝setup.exe、macOS＝zip），沒有對應檔案就是 null', async () => {
  const s = await check('v1.3.0');
  const want = process.platform === 'win32' ? 'overworkbench-1.3.0-win-x64-setup.exe'
    : process.platform === 'darwin' && process.arch === 'arm64' ? 'overworkbench-1.3.0-mac-arm64.zip' : null;
  assert.deepEqual(s.download, want && { name: want, url: `https://github.com/foolspark/overworkbench/releases/download/v1.3.0/${want}` });
});

test('pickDownload：依平台與架構挑資產；只認本 repo 的 releases/download 網址', async () => {
  const { pickDownload } = await import('../core/update.js');
  const base = 'https://github.com/foolspark/overworkbench/releases/download/v2.0.0/';
  const assets = ['overworkbench-2.0.0-win-x64.zip', 'overworkbench-2.0.0-win-x64-setup.exe', 'overworkbench-2.0.0-mac-arm64.zip'].map((name) => ({ name, browser_download_url: base + name }));
  assert.equal(pickDownload(assets, 'win32', 'x64').name, 'overworkbench-2.0.0-win-x64-setup.exe');
  assert.equal(pickDownload(assets, 'win32', 'arm64').name, 'overworkbench-2.0.0-win-x64-setup.exe', 'Windows ARM 跑 x64 版（模擬）');
  assert.equal(pickDownload(assets, 'darwin', 'arm64').name, 'overworkbench-2.0.0-mac-arm64.zip');
  assert.equal(pickDownload(assets, 'darwin', 'x64'), null, '沒有 Intel Mac 版');
  assert.equal(pickDownload(assets, 'linux', 'x64'), null);
  assert.equal(pickDownload([{ name: 'overworkbench-2.0.0-win-x64-setup.exe', browser_download_url: 'https://evil.example/x.exe' }], 'win32', 'x64'), null, '別處的網址不收');
  assert.equal(pickDownload(undefined, 'win32', 'x64'), null);
});

test('版號相同：available 假', async () => {
  const s = await check('v1.2.3');
  assert.equal(s.available, false); assert.equal(s.error, null); assert.equal(s.latest.version, '1.2.3');
});

test('版號較舊：available 假（不把較舊的當更新）', async () => {
  const s = await check('v1.2.0');
  assert.equal(s.available, false); assert.equal(s.error, null);
});

test('prerelease 比同版號的正式版舊', async () => {
  assert.equal((await check('v1.2.4-rc.1')).available, true);
  assert.equal((await check('v1.2.3-rc.1')).available, false);
});

test('連不上 GitHub：說明離線或被擋，保留上次內容', async () => {
  const prev = await check('v1.3.0');
  const old = process.env.CC_RELEASE_API;
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port; await new Promise((r) => dead.close(r));
  process.env.CC_RELEASE_API = `http://127.0.0.1:${port}`;
  try {
    const s = await check('v1.3.0');
    assert.match(s.error, /無法連線 GitHub/);
    assert.deepEqual(s.latest, prev.latest); assert.equal(s.mode, 'packaged');
  } finally { process.env.CC_RELEASE_API = old; }
});

test('404：說明還沒有發布', async () => {
  const s = await check('404');
  assert.match(s.error, /讀不到最新 Release/);
});

test('超過 GitHub 未登入的查詢上限：說明稍後會自動再試', async () => {
  const s = await check('ratelimit');
  assert.match(s.error, /查詢次數.*稍後/);
});

test('其他 HTTP 錯誤帶狀態碼；回應不是 JSON 也有可讀的錯誤', async () => {
  assert.match((await check('broken')).error, /GitHub 回應 HTTP 500/);
  assert.match((await check('notjson')).error, /不是 JSON/);
});

test('安全底線 6：CC_HOME 下沒指定 CC_RELEASE_API 時 fail-closed，不連真的 GitHub', async () => {
  const { createUpdater } = await import('../core/update.js');
  const old = process.env.CC_RELEASE_API;
  delete process.env.CC_RELEASE_API;
  hits.length = 0;
  try {
    const s = await createUpdater({ root: ROOT, file: path.join(HOME, 'update-failclosed.json') }).check();
    assert.match(s.error, /測試環境.*不連 GitHub/);
    assert.equal(hits.length, 0);
  } finally { process.env.CC_RELEASE_API = old; }
});

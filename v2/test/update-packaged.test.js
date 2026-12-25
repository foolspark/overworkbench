// 更新檢查（打包版）：沒有 .git 的暫存 App 根目錄＋假 gh（GH_BIN），只打 /api/update 與 /api/update/check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-updpk-'));
const ROOT = path.join(HOME, 'app');
const ARGS_LOG = path.join(HOME, 'gh-args.log');
fs.mkdirSync(ROOT);
fs.writeFileSync(path.join(ROOT, 'package.json'), JSON.stringify({ version: '1.2.3' }));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
process.env.CC_APP_ROOT = ROOT;
process.env.GH_BIN = fileURLToPath(new URL('./fake-gh.js', import.meta.url));
process.env.FAKE_GH_ARGS_LOG = ARGS_LOG;

let srv, req;
const check = (fake) => { process.env.FAKE_GH = fake; return req('POST', '/api/update/check').then((r) => r.status); };

before(async () => {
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
after(() => { srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('尚未檢查：沒有 Release 網址時 open-release 拒絕（不會開瀏覽器）', async () => {
  const r = await req('POST', '/api/update/open-release');
  assert.equal(r.ok, false); assert.match(r.error, /沒有可開啟/);
});

test('有較新 Release：available 真，latest.id 是 tag，items 是說明、url 是 Release 頁', async () => {
  const s = await check('v1.3.0');
  assert.equal(s.mode, 'packaged'); assert.equal(s.error, null);
  assert.equal(s.available, true);
  assert.deepEqual(s.current, { version: '1.2.3', commit: null });
  assert.deepEqual(s.latest, { version: '1.3.0', commit: null, id: 'v1.3.0' });
  assert.deepEqual(s.items, ['## 新功能', '- 一', '- 二']);
  assert.equal(s.url, 'https://github.com/foolspark/overworkbench/releases/tag/v1.3.0');
  assert.deepEqual(JSON.parse(fs.readFileSync(ARGS_LOG, 'utf8').trim().split('\n')[0]), ['api', 'repos/foolspark/overworkbench/releases/latest']);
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

test('gh 不存在：說明怎麼補，保留上次內容', async () => {
  const prev = await check('v1.3.0');
  const old = process.env.GH_BIN;
  process.env.GH_BIN = path.join(HOME, 'no-such-gh');
  try {
    const s = await check('v1.3.0');
    assert.match(s.error, /找不到 gh.*gh auth login/);
    assert.deepEqual(s.latest, prev.latest); assert.equal(s.mode, 'packaged');
  } finally { process.env.GH_BIN = old; }
});

test('未登入：提示 gh auth login', async () => {
  const s = await check('unauth');
  assert.match(s.error, /尚未登入.*gh auth login/);
});

test('404：說明沒有 Release 或沒權限', async () => {
  const s = await check('404');
  assert.match(s.error, /讀不到最新 Release/);
});

test('其他失敗：帶 gh 的第一行錯誤；錯誤時不通知（available 不當作可通知）', async () => {
  const s = await check('broken');
  assert.match(s.error, /gh 執行失敗：gh: something exploded/);
});

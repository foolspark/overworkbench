// 用量額度插件（#57）走真的伺服器：explicit 開關、沒開時什麼都不讀、token 不外流（API 回應、設定檔、CC_HOME 底下任何檔案、console）、
// 讀憑證失敗不自動重試；以及讀憑證（execFile／檔案）與打 endpoint（逾時、不跟隨轉址）的 I/O。
// 拋棄式 CC_HOME＋假憑證指令（CC_QUOTA_CRED_BIN）＋本機假 endpoint（CC_QUOTA_URL），不碰真的 Keychain、不打真的 api.anthropic.com。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-quota-'));
const FAKE = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-quota-fake-')); // 假憑證放在 CC_HOME 外面：之後掃 CC_HOME 找 token
const CRED_BIN = fileURLToPath(new URL('./fake-quota-cred.cjs', import.meta.url));
const TOKEN = 'sk-ant-oat01-TESTTOKEN_' + 'x'.repeat(40);
const REFRESH = 'sk-ant-ort01-REFRESHTOKEN_' + 'y'.repeat(40);
const BODY = {
  five_hour: null,
  limits: [
    { kind: 'weekly_all', group: 'weekly', percent: 36, resets_at: '2026-11-18T03:00:00Z', scope: null, severity: 'normal', is_active: true },
    { kind: 'weekly_scoped', group: 'weekly', percent: 46, resets_at: '2026-11-18T03:00:00Z', scope: { model: { display_name: 'Fable' } }, severity: 'warning', is_active: false },
  ],
  weekly_scoped_shares: [{ scope: { model: { display_name: 'Fable' } }, allowance_percent_of_weekly: 50 }],
};
const w = (n, v) => fs.writeFileSync(path.join(FAKE, n), typeof v === 'string' ? v : JSON.stringify(v));
const rm = (n) => fs.rmSync(path.join(FAKE, n), { force: true });
const lines = (n) => { try { return fs.readFileSync(path.join(FAKE, n), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
const creds = (o = {}) => w('cred.json', { claudeAiOauth: { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: Date.now() + 3600e3, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max', ...o } });

process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
for (const k of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k]; // 跑測試的機器有設也不影響
process.env.CC_HOME = HOME;
process.env.CC_QUOTA_CRED_BIN = CRED_BIN;
process.env.FAKE_QUOTA_DIR = FAKE;
// 既有使用者：設定檔已存在（→ pluginBase:'full'），從沒開過用量額度
fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ theme: 'dark' }));

const fakeApi = await require('./fake-quota-api.cjs').start({ dir: FAKE });
process.env.CC_QUOTA_URL = fakeApi.url;
const quota = await import('../core/quota.js');

// console／stderr 全部錄下來，最後檢查沒有 token
let captured = '';
const tap = (obj, k) => { const o = obj[k].bind(obj); obj[k] = (...a) => { captured += a.map(String).join(' ') + '\n'; return o(...a); }; };
for (const k of ['log', 'info', 'warn', 'error', 'debug']) tap(console, k);
tap(process.stderr, 'write');

let srv, get, post, seen = '';
const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  const keep = async (r) => { const t = await r.text(); seen += t + '\n'; return JSON.parse(t); };
  get = (p) => fetch(base + p, { headers: H }).then(keep);
  post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b || {}) }).then(keep);
});
after(async () => { await srv?.shutdown(); await fakeApi.close(); for (const d of [HOME, FAKE]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } } });
const toggle = (on) => post('/api/plugins/toggle', { id: 'quota', on });

test('沒開過（pluginBase:full）：插件清單裡是關的；API 回 off；不讀憑證、不打 endpoint', async () => {
  creds(); w('api-response.json', BODY);
  const pl = await get('/api/plugins');
  const m = pl.list.find((x) => x.id === 'quota');
  assert.ok(m, '設定 → 插件 有「用量額度」'); assert.equal(m.name, '用量額度'); assert.equal(m.on, false); assert.equal(m.explicit, true);
  assert.equal(pl.base, 'full');
  for (const r of [await get('/api/quota'), await post('/api/quota/refresh'), await get('/api/quota/raw')]) { assert.equal(r.ok, false); assert.equal(r.off, true); }
  assert.deepEqual(lines('cred-calls.log'), [], '沒讀憑證');
  assert.deepEqual(lines('api-calls.log'), [], '沒打 endpoint');
  // 字串 "true" 不算開
  await post('/api/plugins/toggle', { id: 'quota', on: 'true' });
  assert.equal((await get('/api/quota')).off, true);
  assert.deepEqual(lines('cred-calls.log'), []);
});

test('打開後：讀一次憑證、帶 Bearer＋beta 標頭打 endpoint，回解析後的額度（不含 token）；快取內不重查', async () => {
  assert.equal((await toggle(true)).ok, true);
  const r = await get('/api/quota');
  assert.equal(r.ok, true); assert.equal(r.state, 'ok');
  assert.equal(r.data.plan, 'max');
  assert.deepEqual(r.data.rows.map((x) => [x.label, x.percent, x.share]), [['本週', 36, null], ['Fable', 46, 50]]);
  await get('/api/quota');
  assert.equal(lines('cred-calls.log').length, 1);
  assert.deepEqual(lines('api-calls.log'), ['GET /api/oauth/usage auth']);
});

test('複製原始回應：遮掉 token（假 endpoint 把收到的 Authorization 原樣放回回應裡）', async () => {
  w('api-mode', 'echo'); w('api-response.json', BODY);
  const r = await post('/api/quota/refresh');
  assert.equal(r.state, 'ok');
  const raw = await get('/api/quota/raw');
  assert.equal(raw.ok, true);
  assert.ok(raw.text.includes('weekly_scoped'));
  assert.ok(raw.text.includes('echo'), '確實有回傳 echo 欄位');
  assert.ok(!raw.text.includes('TESTTOKEN'));
  rm('api-mode');
});

test('讀憑證被拒：空狀態不報錯；之後的查詢不自動重試，手動重新整理才再讀', async () => {
  await toggle(false); await toggle(true); // 關掉＝清空記憶體裡的 token
  w('cred-mode', 'denied');
  const before = lines('cred-calls.log').length;
  const r = await get('/api/quota');
  assert.equal(r.ok, true); assert.equal(r.state, 'denied'); assert.equal(r.data, null); assert.equal(r.manualOnly, true);
  for (let i = 0; i < 4; i++) await get('/api/quota');
  assert.equal(lines('cred-calls.log').length, before + 1, '不自動重試');
  rm('cred-mode');
  const again = await post('/api/quota/refresh');
  assert.equal(again.state, 'ok'); assert.equal(lines('cred-calls.log').length, before + 2);
});

test('沒有憑證／token 過期：空狀態；過期的不送出', async () => {
  await toggle(false); await toggle(true);
  rm('cred.json');
  assert.equal((await get('/api/quota')).state, 'no-credentials');
  creds({ expiresAt: Date.now() - 1000 });
  const calls = lines('api-calls.log').length;
  const r = await post('/api/quota/refresh');
  assert.equal(r.state, 'expired'); assert.match(r.message, /開一個對話後會自動更新/);
  assert.equal(lines('api-calls.log').length, calls, '過期的 token 沒送');
  creds();
});

test('token 沒有出現在任何 API 回應、設定檔、CC_HOME 底下任何檔案、console 輸出', async () => {
  await post('/api/quota/refresh'); await get('/api/settings'); await get('/api/plugins');
  assert.ok(seen.length > 0);
  for (const secret of ['TESTTOKEN', 'REFRESHTOKEN']) {
    assert.ok(!seen.includes(secret), `API 回應沒有 ${secret}`);
    assert.ok(!captured.includes(secret), `console 沒有 ${secret}`);
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of walk(HOME)) assert.ok(!fs.readFileSync(f, 'latin1').includes(secret), `${path.relative(HOME, f)} 沒有 ${secret}`);
  }
});

test('readCredentials：execFile 跑指令讀 stdout；44＝找不到、其他非 0＝被拒、不結束＝逾時；檔案不在＝找不到', async () => {
  const src = quota.credSource({ CC_QUOTA_CRED_BIN: CRED_BIN });
  creds();
  assert.deepEqual(await quota.readCredentials(src), { ok: true, token: TOKEN, expiresAt: JSON.parse(fs.readFileSync(path.join(FAKE, 'cred.json'), 'utf8')).claudeAiOauth.expiresAt, plan: 'max' });
  w('cred-mode', 'denied'); assert.deepEqual(await quota.readCredentials(src), { ok: false, reason: 'denied' });
  w('cred-mode', 'hang'); assert.deepEqual(await quota.readCredentials(src, { timeoutMs: 300 }), { ok: false, reason: 'timeout' });
  rm('cred-mode'); rm('cred.json'); assert.deepEqual(await quota.readCredentials(src), { ok: false, reason: 'none' });
  assert.deepEqual(await quota.readCredentials({ kind: 'file', file: path.join(FAKE, 'nope.json') }), { ok: false, reason: 'none' });
  // Keychain 找不到（44）→ 讀 claude 的退路檔（用假指令代替 security）
  w('fallback.json', { claudeAiOauth: { accessToken: 'tok-from-file-0123', subscriptionType: 'pro' } });
  assert.deepEqual(await quota.readCredentials({ kind: 'keychain', bin: process.execPath, args: [CRED_BIN], file: path.join(FAKE, 'fallback.json') }), { ok: true, token: 'tok-from-file-0123', expiresAt: null, plan: 'pro' });
  creds();
});

test('fetchUsage：逾時回 timeout；不跟隨轉址；非 200 只回狀態碼', async () => {
  w('api-mode', 'hang'); assert.deepEqual(await quota.fetchUsage('t', fakeApi.url, { timeoutMs: 300 }), { timeout: true });
  w('api-mode', 'redirect'); assert.deepEqual(await quota.fetchUsage('t', fakeApi.url), { error: true });
  assert.ok(!lines('api-calls.log').some((l) => l.includes('/elsewhere')), '沒有跟到轉址後的位置');
  rm('api-mode'); w('api-status', '401'); assert.deepEqual(await quota.fetchUsage('t', fakeApi.url), { status: 401 });
  rm('api-status'); assert.equal((await quota.fetchUsage('t', fakeApi.url)).status, 200);
});

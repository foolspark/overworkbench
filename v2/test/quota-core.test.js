// 用量額度（#57）的狀態機：快取時間、讀憑證失敗後不自動重試、過期與 401、關閉時什麼都不讀。
// 憑證與 HTTP 都是注入的假函式；不碰真的 Keychain、不打真的 api.anthropic.com。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createQuota, enabled, endpoint, credSource } from '../core/quota.js';

const T0 = Date.parse('2026-11-14T12:00:00Z');
const BODY = { limits: [{ kind: 'weekly_all', group: 'weekly', percent: 36, resets_at: '2026-11-18T03:00:00Z', severity: 'normal', is_active: true }] };
const ON = { plugins: { quota: true }, agents: { claude: { enabled: true } } }; // claude 要啟用（R13）：沒啟用見下方「claude 沒啟用」

// 假環境：creds 是一串依序回傳的結果（最後一個重複用），api 同理；記下每次呼叫
function rig({ creds = [{ ok: true, token: 'tok-A-0123456789', expiresAt: T0 + 3600e3, plan: 'max' }], api = [{ status: 200, body: BODY }], se = ON } = {}) {
  const t = { now: T0, credCalls: 0, apiCalls: [], se };
  const pick = (xs, i) => xs[Math.min(i, xs.length - 1)];
  const q = createQuota({
    getSettings: async () => t.se,
    readCreds: async () => pick(creds, t.credCalls++),
    fetchUsage: async (token) => { t.apiCalls.push(token); return pick(api, t.apiCalls.length - 1); },
    now: () => t.now,
    env: {}, // 不吃跑測試那台機器的環境變數（ANTHROPIC_API_KEY 等）
  });
  return { q, t };
}

test('enabled：只有明確的 true 算開（pluginBase:full 不算）', () => {
  assert.equal(enabled(ON), true);
  for (const se of [undefined, {}, { pluginBase: 'full' }, { pluginBase: 'full', plugins: {} }, { plugins: { quota: 'true' } }, { plugins: { quota: 1 } }]) assert.equal(enabled(se), false, JSON.stringify(se));
});

test('關閉時：回 off、不讀憑證、不打 endpoint', async () => {
  const { q, t } = rig({ se: { pluginBase: 'full', plugins: {} } });
  assert.deepEqual(await q.get(), { ok: false, off: true });
  assert.deepEqual(await q.get({ force: true }), { ok: false, off: true });
  assert.equal(t.credCalls, 0); assert.equal(t.apiCalls.length, 0);
});

test('成功：解析後的資料＋方案；60 秒內重用快取，之後才再查（記憶體裡的 token 不重讀憑證）', async () => {
  const { q, t } = rig();
  const a = await q.get();
  assert.equal(a.ok, true); assert.equal(a.state, 'ok'); assert.equal(a.data.plan, 'max');
  assert.deepEqual(a.data.rows.map((r) => [r.label, r.percent]), [['本週', 36]]);
  assert.equal(a.fetchedAt, T0);
  t.now += 59e3; await q.get();
  assert.equal(t.apiCalls.length, 1);
  t.now += 2e3; await q.get();
  assert.equal(t.apiCalls.length, 2); assert.equal(t.credCalls, 1);
  assert.ok(!JSON.stringify(a).includes('tok-A'), '回應不含 token');
});

test('同時多個請求只查一次', async () => {
  const { q, t } = rig();
  await Promise.all([q.get(), q.get(), q.get({ force: true })]);
  assert.equal(t.credCalls, 1); assert.equal(t.apiCalls.length, 1);
});

for (const [reason, state] of [['none', 'no-credentials'], ['not-subscription', 'not-subscription'], ['denied', 'denied'], ['timeout', 'cred-timeout'], ['unreadable', 'cred-error'], ['error', 'cred-error']]) {
  test(`讀憑證失敗（${reason}）：空狀態不報錯，之後不自動重試，只有手動重新整理才再讀`, async () => {
    const { q, t } = rig({ creds: [{ ok: false, reason }] });
    const a = await q.get();
    assert.equal(a.ok, true); assert.equal(a.state, state); assert.equal(a.data, null); assert.ok(a.message);
    for (let i = 0; i < 5; i++) { t.now += 3600e3; await q.get(); }
    assert.equal(t.credCalls, 1, '不自動重試'); assert.equal(t.apiCalls.length, 0);
    await q.get({ force: true });
    assert.equal(t.credCalls, 2);
  });
}

test('token 已過期：不送；保留上次數字；之後要有對話活動（poke）才再讀，而且兩次讀取至少隔 60 秒', async () => {
  const { q, t } = rig({ creds: [
    { ok: true, token: 'tok-A-0123456789', expiresAt: T0 + 120e3, plan: 'max' },
    { ok: true, token: 'tok-A-0123456789', expiresAt: T0 + 120e3, plan: 'max' },
    { ok: true, token: 'tok-B-0123456789', expiresAt: T0 + 7200e3, plan: 'max' },
  ] });
  assert.equal((await q.get()).state, 'ok');
  t.now += 120e3; // 記憶體裡的 token 過期 → 重讀，讀到的還是過期的
  const b = await q.get();
  assert.equal(b.state, 'expired'); assert.equal(b.data.rows[0].percent, 36, '保留上次數字'); assert.equal(b.fetchedAt, T0);
  assert.match(b.message, /開一個對話後會自動更新/); assert.doesNotMatch(b.message, /重新登入/);
  assert.equal(t.apiCalls.length, 1, '過期的 token 不送'); assert.equal(t.credCalls, 2);
  t.now += 3600e3; await q.get();
  assert.equal(t.credCalls, 2, '沒有對話活動就不重讀');
  q.poke(); const c = await q.get();
  assert.equal(c.state, 'ok'); assert.equal(t.credCalls, 3); assert.equal(t.apiCalls.at(-1), 'tok-B-0123456789');
});

test('poke 節流：過期狀態下連續的對話活動，讀憑證至少隔 60 秒', async () => {
  const { q, t } = rig({ creds: [{ ok: true, token: 'tok-A-0123456789', expiresAt: T0 - 1, plan: 'max' }] });
  assert.equal((await q.get()).state, 'expired');
  q.poke(); await q.get(); t.now += 10e3; q.poke(); await q.get();
  assert.equal(t.credCalls, 1);
  t.now += 51e3; q.poke(); await q.get();
  assert.equal(t.credCalls, 2);
});

test('401：丟掉 token、重讀一次憑證（claude 可能剛刷新）並重試；新 token 可用就成功', async () => {
  const { q, t } = rig({
    creds: [{ ok: true, token: 'tok-A-0123456789', expiresAt: T0 + 3600e3 }, { ok: true, token: 'tok-B-0123456789', expiresAt: T0 + 7200e3 }],
    api: [{ status: 200, body: BODY }, { status: 401 }, { status: 200, body: BODY }],
  });
  await q.get(); t.now += 61e3;
  const b = await q.get();
  assert.equal(b.state, 'ok'); assert.equal(t.credCalls, 2); assert.deepEqual(t.apiCalls, ['tok-A-0123456789', 'tok-A-0123456789', 'tok-B-0123456789']);
});

test('401 且重讀到的還是同一個 token：不再送，保留上次數字並標過期提示（不叫使用者重新登入）', async () => {
  const { q, t } = rig({ api: [{ status: 200, body: BODY }, { status: 401 }] });
  await q.get(); t.now += 61e3;
  const b = await q.get();
  assert.equal(b.state, 'expired'); assert.equal(b.data.rows.length, 1); assert.equal(t.apiCalls.length, 2); assert.equal(t.credCalls, 2);
  assert.doesNotMatch(b.message, /重新登入/);
});

test('endpoint 逾時快取 10 秒、其他失敗 20 秒；保留上次數字', async () => {
  const { q, t } = rig({ api: [{ status: 200, body: BODY }, { timeout: true }, { status: 500 }, { status: 200, body: BODY }] });
  await q.get(); t.now += 61e3;
  const b = await q.get();
  assert.equal(b.state, 'timeout'); assert.equal(b.data.rows.length, 1);
  t.now += 9e3; await q.get(); assert.equal(t.apiCalls.length, 2);
  t.now += 2e3; const c = await q.get(); assert.equal(c.state, 'error'); assert.equal(t.apiCalls.length, 3);
  t.now += 19e3; await q.get(); assert.equal(t.apiCalls.length, 3);
  t.now += 2e3; assert.equal((await q.get()).state, 'ok');
  assert.equal(t.credCalls, 1);
});

test('回應不是物件：當失敗，不畫', async () => {
  const { q } = rig({ api: [{ status: 200, body: 'nope' }] });
  const a = await q.get();
  assert.equal(a.state, 'error'); assert.equal(a.data, null);
});

test('raw()：最後一次回應遮掉 token；關掉插件後記憶體清空', async () => {
  const { q, t } = rig({ api: [{ status: 200, body: { ...BODY, echo: 'Bearer tok-A-0123456789' } }] });
  await q.get();
  const r = q.raw();
  assert.ok(r.includes('weekly_all')); assert.ok(!r.includes('tok-A'));
  t.se = { plugins: { quota: false } };
  await q.get();
  t.se = ON;
  assert.equal(q.raw(), 'null');
});

test('endpoint：預設 api.anthropic.com；CC_QUOTA_URL 只接受本機位址（測試用），其他一律拒絕', () => {
  assert.deepEqual(endpoint({}), { url: 'https://api.anthropic.com/api/oauth/usage' });
  assert.deepEqual(endpoint({ CC_QUOTA_URL: 'http://127.0.0.1:5555/api/oauth/usage' }), { url: 'http://127.0.0.1:5555/api/oauth/usage' });
  assert.deepEqual(endpoint({ CC_QUOTA_URL: 'http://localhost:5555/x' }), { url: 'http://localhost:5555/x' });
  for (const bad of ['https://evil.example.com/api/oauth/usage', 'http://api.anthropic.com.evil.example/', 'file:///etc/passwd', 'not a url', 'http://10.0.0.1/'])
    assert.ok(endpoint({ CC_QUOTA_URL: bad }).error, bad);
});

test('endpoint 設錯：不讀憑證、不送', async () => {
  const t = { credCalls: 0, apiCalls: 0 };
  const q = createQuota({ getSettings: async () => ON, env: { CC_QUOTA_URL: 'https://evil.example.com/' }, readCreds: async () => { t.credCalls++; return { ok: true, token: 'x' }; }, fetchUsage: async () => { t.apiCalls++; return { status: 200, body: BODY }; } });
  const a = await q.get();
  assert.equal(a.state, 'bad-endpoint'); assert.equal(t.credCalls, 0); assert.equal(t.apiCalls, 0);
});

test('credSource：假憑證指令＞CC_HOME 的檔案（自檢絕不碰 Keychain）＞macOS Keychain＞.credentials.json', () => {
  assert.deepEqual(credSource({ CC_QUOTA_CRED_BIN: '/x/fake.cjs' }, 'darwin'), { kind: 'cmd', bin: process.execPath, args: ['/x/fake.cjs'] });
  assert.deepEqual(credSource({ CC_QUOTA_CRED_BIN: '/x/fake' }, 'darwin'), { kind: 'cmd', bin: '/x/fake', args: [] });
  assert.equal(credSource({ CC_HOME: '/tmp/h' }, 'darwin').kind, 'file');
  assert.equal(credSource({ CC_HOME: '/tmp/h' }, 'darwin').file, path.join('/tmp/h', '.credentials.json'));
  const k = credSource({ USER: 'rex' }, 'darwin', '/Users/rex');
  assert.equal(k.kind, 'keychain'); assert.equal(k.bin, '/usr/bin/security');
  assert.deepEqual(k.args, ['find-generic-password', '-a', 'rex', '-w', '-s', 'Claude Code-credentials']);
  assert.equal(k.file, path.join('/Users/rex', '.claude', '.credentials.json'));
  // 設了 CLAUDE_CONFIG_DIR：service 多一段 sha256(目錄)[0:8]，檔案也在那個目錄（claude 2.1.325 的規則）
  const kc = credSource({ USER: 'rex', CLAUDE_CONFIG_DIR: '/Users/rex/.claude-work' }, 'darwin', '/Users/rex');
  assert.match(kc.args.at(-1), /^Claude Code-credentials-[0-9a-f]{8}$/);
  assert.equal(kc.file, path.join('/Users/rex/.claude-work', '.credentials.json'));
  assert.equal(credSource({ USER: 'a b' }, 'darwin', '/h').args[2], 'claude-code-user', '帳號名稱不合規則時 claude 用 claude-code-user');
  const w = credSource({}, 'win32', 'C:\\Users\\rex');
  assert.equal(w.kind, 'file'); assert.match(w.file, /\.claude[\\/]\.credentials\.json$/);
});

test('剛讀到的 token 就 401：不馬上再讀一次（同一份憑證），等對話活動', async () => {
  const { q, t } = rig({ api: [{ status: 401 }] });
  const a = await q.get();
  assert.equal(a.state, 'expired'); assert.equal(a.data, null); assert.equal(t.credCalls, 1); assert.equal(t.apiCalls.length, 1);
  t.now += 3600e3; await q.get(); assert.equal(t.credCalls, 1);
});

test('poke 只對過期狀態有作用：讀憑證失敗（閂住）時對話活動不會觸發重讀', async () => {
  const { q, t } = rig({ creds: [{ ok: false, reason: 'denied' }] });
  await q.get(); t.now += 3600e3; q.poke(); await q.get();
  assert.equal(t.credCalls, 1);
});

test('claude 用的是環境變數憑證（API key／長效 token）：額度可能屬於另一個帳號，空狀態、不讀憑證、不送', async () => {
  for (const k of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    const t = { credCalls: 0, apiCalls: 0 };
    const q = createQuota({ getSettings: async () => ON, env: { [k]: 'x' }, readCreds: async () => { t.credCalls++; return { ok: true, token: 'tok-A-0123456789' }; }, fetchUsage: async () => { t.apiCalls++; return { status: 200, body: BODY }; } });
    const a = await q.get();
    assert.equal(a.state, 'env-credentials', k); assert.ok(a.message.includes(k)); assert.equal(a.manualOnly, true);
    assert.equal(t.credCalls, 0); assert.equal(t.apiCalls, 0);
  }
});

test('403（token 沒有查額度的權限，例如非訂閱帳號）：空狀態，閂住不自動重查', async () => {
  const { q, t } = rig({ creds: [{ ok: true, token: 'tok-A-0123456789', expiresAt: T0 + 30 * 86400e3 }], api: [{ status: 403 }] });
  const a = await q.get();
  assert.equal(a.state, 'not-subscription'); assert.equal(a.manualOnly, true);
  for (let i = 0; i < 3; i++) { t.now += 3600e3; await q.get(); }
  assert.equal(t.apiCalls.length, 1);
  await q.get({ force: true }); assert.equal(t.apiCalls.length, 2);
});

test('上次讀憑證很慢（像在等人按 Keychain 視窗）：過期後的對話活動不自動重讀，只有手動重新整理', async () => {
  const t = { now: T0, credCalls: 0 };
  const q = createQuota({ getSettings: async () => ON, now: () => t.now, env: {},
    readCreds: async () => { t.credCalls++; t.now += 5000; return { ok: true, token: 'tok-A-0123456789', expiresAt: T0 - 1 }; },
    fetchUsage: async () => ({ status: 200, body: BODY }) });
  assert.equal((await q.get()).state, 'expired');
  t.now += 3600e3; q.poke(); await q.get();
  assert.equal(t.credCalls, 1, '不自動重讀');
  await q.get({ force: true }); assert.equal(t.credCalls, 2);
});

test('讀取進行中關掉插件：結果丟掉，不把 token 與資料寫回記憶體', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const t = { se: ON };
  const q = createQuota({ getSettings: async () => t.se, env: {}, readCreds: async () => { await gate; return { ok: true, token: 'tok-A-0123456789', expiresAt: null }; }, fetchUsage: async () => ({ status: 200, body: { ...BODY, echo: 'tok-A-0123456789' } }) });
  const p = q.get();
  await new Promise((r) => setImmediate(r)); // 讓它走到讀憑證那一步（已在進行中）
  q.reset(); // 關掉插件時 routes 會呼叫
  release(); await p;
  assert.equal(q.raw(), 'null', '沒寫回資料');
  t.se = ON;
  // 再查時要重讀憑證（記憶體裡沒有留下 token）
  const q2calls = await q.get();
  assert.equal(q2calls.state, 'ok');
});

test('不認識的 kind 顯示原字串（帶 scope 名稱時附在後面）', async () => {
  const { q } = rig({ api: [{ status: 200, body: { limits: [{ kind: 'monthly_magic', percent: 5, scope: { model: { display_name: 'Fable' } } }] } }] });
  assert.equal((await q.get()).data.rows[0].label, 'monthly_magic（Fable）');
});

// T-002 R13（#115）：claude 沒啟用時，插件開著也不讀憑證、不打 endpoint（apiGate 先擋；這是 core 的第二層）
test('claude 沒啟用：回 unsupported、不讀憑證、不打 endpoint；之後啟用照常查', async () => {
  const t = { se: { plugins: { quota: true }, agents: { claude: { enabled: false }, codex: { enabled: true } } }, credCalls: 0, apiCalls: 0 };
  const q = createQuota({ getSettings: async () => t.se, env: {}, readCreds: async () => { t.credCalls++; return { ok: true, token: 'tok-A-0123456789' }; }, fetchUsage: async () => { t.apiCalls++; return { status: 200, body: BODY }; } });
  const r = await q.get({ force: true });
  assert.equal(r.ok, false); assert.equal(r.unsupported, true);
  assert.equal(t.credCalls, 0); assert.equal(t.apiCalls, 0);
  t.se = ON;
  assert.equal((await q.get()).ok, true);
  assert.equal(t.credCalls, 1);
});

// T-002 #121（S21）：Claude 的帳號區後端（routes/account.js）。路由掛在拋棄式 express 上，平台、登錄檔、使用者環境變數、外部終端
// 都注入假的；claude 是假的（記收到的憑證變數）、系統憑證庫是假的（CC_KEYSTORE_BIN）。
// 涵蓋：AC13.7（查狀態、登入、申請、登出的子行程不帶 auth.vars 與金鑰；外部終端指令帶清變數前綴）、AC12.11（登出）、
// AC14.6（遠端 403、GET 只有 set／tail／savedAt）、AC14.7（Windows 搬進工作台＋刪除環境變數）、AC14.8（macOS／Linux 搬進工作台）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { listenLocal } from '../server/badport.js';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-acct-'));
const CCH = path.join(ROOT, 'cc');
const KSDIR = path.join(ROOT, 'keystore');
const LOG = path.join(ROOT, 'claude-env.log');
const BIN = path.join(ROOT, 'bin', 'claude');
for (const d of [CCH, KSDIR, path.dirname(BIN), path.join(CCH, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(BIN, `#!/usr/bin/env node
const fs = require('node:fs'); const a = process.argv.slice(2);
const V = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
const env = {}; for (const k of V) if (k in process.env) env[k] = process.env[k];
fs.appendFileSync(process.env.FAKE_AUTH_LOG, JSON.stringify({ args: a, env }) + '\\n');
if (a[0] === 'auth' && a[1] === 'status') { process.stdout.write(a.includes('--json') ? JSON.stringify({ loggedIn: !process.env.FAKE_LOGGED_OUT, authMethod: 'claude.ai' }) : 'Login method: Claude Max account\\nEmail: user@example.com\\n'); process.exit(0); }
if (a[0] === 'auth' && a[1] === 'logout') process.exit(0);
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'OK' }) + '\\n');
`, { mode: 0o755 });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = BIN;
process.env.FAKE_AUTH_LOG = LOG;
process.env.CC_KEYSTORE_BIN = fileURLToPath(new URL('./fake-keystore.cjs', import.meta.url));
process.env.FAKE_KEYSTORE_DIR = KSDIR;
const ENV0 = { ANTHROPIC_AUTH_TOKEN: 'env-auth-token-sentinel', ANTHROPIC_API_KEY: 'env-api-key-sentinel', CLAUDE_CODE_OAUTH_TOKEN: 'env-oauth-sentinel' };
Object.assign(process.env, ENV0);
const T = 'sk-ant-oat01-' + 'Ww'.repeat(16) + 'win1';
const K = 'sk-ant-api03-' + 'Mm'.repeat(16) + 'mac1';

const express = (await import('express')).default;
const { settings } = await import('../core/settings.js');
const keystore = await import('../core/keystore.js');
const account = await import('../core/account.js');
const { unsetPrefix } = await import('../core/agents/auth.js');
const mount = (await import('../server/routes/account.js')).default;
const PREFS = path.join(CCH, 'cc-client', 'prefs.json');
const VARS = account.AUTH_VARS;

// 每個情境一個拋棄式 app：deps 可換（平台、登錄檔、使用者環境變數、外部終端、實測）
async function serve({ remote = false, agentAccountDeps = {}, ...deps } = {}) {
  const app = express(); app.use(express.json());
  mount(app, { isRemote: () => remote, accountDeps: { prefs: PREFS, ...deps }, agentAccountDeps });
  const srv = await listenLocal(http.createServer(app), 0); // CC-87：避開 bad port
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (p, body, agent) => {
    const headers = { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(agent ? { 'x-cc-agent': agent } : {}) };
    const r = await fetch(base + p, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  open.add(srv);
  return { call, close: () => new Promise((r) => { open.delete(srv); srv.close(r); }) };
}
// 斷言失敗時 test 內的 s.close() 跑不到：整支結束前把還開著的關掉，否則掛著不結束（CC-87）
const open = new Set();
after(() => Promise.all([...open].map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); }))));
const claudeLog = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const setMethod = (m) => settings.update((d) => { d.agents.claude = { ...d.agents.claude, authMethod: m }; });
const gets = () => { try { return fs.readFileSync(path.join(KSDIR, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('["get"')).length; } catch { return 0; } };

after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

// T-036 S9：每個案例在舊路徑（/api/account，別名）與新路徑（/api/agents/claude/account）各跑一輪
for (const PFX of ['/api/account', '/api/agents/claude/account']) {
test(PFX + ' AC13.7 選定 key、環境有三個變數：查狀態、登出的子行程 env 不含 auth.vars 與憑證庫的值；登入、申請的外部終端指令帶清變數前綴', async () => {
  await keystore.saveCred({ store: settings, agent: 'claude', kind: 'key', value: K });
  await setMethod('key');
  const runs = [];
  const run = (cmd, args, opts) => { const c = new EventEmitter(); c.unref = () => {}; runs.push({ cmd, args, opts }); queueMicrotask(() => { c.emit('spawn'); c.emit('close', 0); }); return c; };
  for (const platform of ['win32', 'darwin']) {
    const s = await serve({ platform: 'darwin', openOpts: { run, platform }, account: { countClaudeProcs: async () => null } });
    try {
    const n = claudeLog().length;
    const a = await s.call(PFX);
    assert.equal(a.body.ok, true);
    for (const l of claudeLog().slice(n)) { assert.deepEqual(l.env, {}, '查狀態：' + l.args.join(' ')); assert.ok(!JSON.stringify(l).includes(K)); }
    assert.equal(a.body.effective.source, 'keystore', '選定 key：新對話使用看紀錄，不拿金鑰跑 auth status');
    const r0 = runs.length;
    assert.equal((await s.call(PFX + '/open', { kind: 'login' })).body.ok, true);
    assert.equal((await s.call(PFX + '/open', { kind: 'setup-token' })).body.ok, true);
    const [login, setup] = runs.slice(r0);
    if (platform === 'win32') {
      assert.equal(login.cmd, 'wt.exe');
      assert.deepEqual(login.args.slice(2, 4 + 9), ['cmd', '/k', ...unsetPrefix(VARS, 'win32')]);
      assert.deepEqual(login.args.slice(-3), ['auth', 'login', '--claudeai']);
      assert.deepEqual(setup.args.slice(-1), ['setup-token']);
      for (const x of [login, setup]) for (const v of VARS) assert.equal(x.opts.env[v], undefined);
    } else {
      assert.equal(login.cmd, 'osascript');
      assert.match(login.args[1], /env' '-u' 'ANTHROPIC_AUTH_TOKEN' '-u' 'ANTHROPIC_API_KEY' '-u' 'CLAUDE_CODE_OAUTH_TOKEN' '.+' 'auth' 'login' '--claudeai'/);
      assert.match(setup.args[1], /'setup-token'"$/);
      for (const x of [login, setup]) for (const v of VARS) assert.equal(x.opts.env[v], undefined, 'osascript 的 env 也拿掉 ' + v);
    }
    for (const x of runs.slice(r0)) assert.ok(!JSON.stringify(x.args).includes(K), '值不上命令列');
    // 登出要真的跑假 claude（shebang 腳本），Windows 執行不了：這段只在 macOS／Linux 驗
    if (process.platform !== 'win32') {
      const m = claudeLog().length;
      assert.deepEqual((await s.call(PFX + '/logout', {})).body, { ok: true }, 'AC12.11 登出：背景跑 claude auth logout');
      const lo = claudeLog().slice(m);
      assert.deepEqual(lo.map((l) => l.args), [['auth', 'logout']]);
      assert.deepEqual(lo[0].env, {}, '登出：拿掉三個變數、不帶金鑰');
    }
    } finally { await s.close(); } // 斷言失敗也要關，否則整支測試掛著不結束
  }
});

test(PFX + ' AC14.6 遠端裝置：存、換、清、搬進工作台、刪除環境變數、測試連線、登入、登出一律 403、憑證庫與設定不變；GET 只有 set／tail／savedAt', async () => {
  const before0 = JSON.stringify(await settings.get());
  const calls0 = fs.readFileSync(path.join(KSDIR, 'calls.log'), 'utf8');
  const s = await serve({ remote: true, platform: 'win32', account: { countClaudeProcs: async () => null, readEnvScopes: async () => ({ User: { CLAUDE_CODE_OAUTH_TOKEN: T }, Machine: {} }), setUserEnv: async () => { throw new Error('不該被叫'); } } });
  for (const [p, b] of [[PFX + '/token', { token: T }], [PFX + '/key', { key: K }], [PFX + '/cred-remove', { kind: 'key' }], [PFX + '/import', { name: 'CLAUDE_CODE_OAUTH_TOKEN' }],
    [PFX + '/env-delete', { name: 'CLAUDE_CODE_OAUTH_TOKEN' }], [PFX + '/test', {}], [PFX + '/open', { kind: 'login' }], [PFX + '/logout', {}]]) {
    const r = await s.call(p, b);
    assert.equal(r.status, 403, p); assert.equal(r.body.ok, false);
  }
  assert.equal(JSON.stringify(await settings.get()), before0, '設定不變');
  assert.equal(fs.readFileSync(path.join(KSDIR, 'calls.log'), 'utf8'), calls0, '憑證庫一次都沒碰');
  const g = await s.call(PFX);
  assert.equal(g.status, 200);
  for (const k of ['token', 'key']) for (const f of Object.keys(g.body.auth.creds[k])) assert.ok(['set', 'tail', 'savedAt'].includes(f), f);
  assert.ok(!JSON.stringify(g.body).includes(K) && !JSON.stringify(g.body).includes(T));
  await s.close();
});

test(PFX + ' AC14.7 Windows：使用者環境變數有舊 token、沒有 authMethod → 外部設定＋可搬；搬進工作台沿用 prefs 的日期；〔刪除〕只刪 User 層', async () => {
  await settings.update((d) => { delete d.agents.claude.authMethod; delete d.agents.claude.creds; });
  fs.writeFileSync(PREFS, JSON.stringify({ accountTokenSetAt: '2026-05-01T00:00:00.000Z' }));
  const reg = { User: { CLAUDE_CODE_OAUTH_TOKEN: T }, Machine: {} };
  const userSets = [], tests = [];
  const deps = { platform: 'win32', account: {
    countClaudeProcs: async () => 1, readEnvScopes: async () => structuredClone(reg),
    setUserEnv: async (n, v) => { userSets.push([n, v]); if (!v) delete reg.User[n]; },
    testRequest: async (env) => { tests.push(env); return { ok: true, reply: 'OK' }; },
  } };
  const s = await serve(deps);
  const g = await s.call(PFX);
  assert.equal(g.body.auth.method, null);
  assert.deepEqual(g.body.auth.env, [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', scope: 'User', kind: 'token', tail: T.slice(-4) }], '外部設定（環境變數 CLAUDE_CODE_OAUTH_TOKEN）');
  assert.equal(userSets.length, 0, '啟動／開頁不刪不搬');
  const g0 = gets();
  const imp = await s.call(PFX + '/import', { name: 'CLAUDE_CODE_OAUTH_TOKEN' });
  assert.equal(imp.body.ok, true); assert.equal(imp.body.kind, 'token'); assert.equal(imp.body.canDelete, true); assert.equal(imp.body.machine, false);
  assert.equal(tests.length, 1); assert.equal(tests[0].CLAUDE_CODE_OAUTH_TOKEN, T); assert.equal(tests[0].ANTHROPIC_API_KEY, undefined, '實測只帶這一把');
  const se = await settings.get();
  assert.equal(se.agents.claude.authMethod, 'token');
  assert.deepEqual(se.agents.claude.creds.token, { tail: T.slice(-4), savedAt: '2026-05-01T00:00:00.000Z' }, 'savedAt 沿用 accountTokenSetAt');
  assert.equal(gets(), g0, '搬進工作台用的是讀出來的值，不讀憑證庫');
  assert.equal(await keystore.get('claude:token'), T, '存進假憑證庫');
  assert.ok(!JSON.stringify(imp.body).includes(T));
  // 〔保留〕＝什麼都不做：環境變數還在（App 開的子行程照 R17 只帶憑證庫那一份，見 agent-auth.test.js）
  assert.deepEqual(userSets, []);
  // 〔刪除〕
  process.env.CLAUDE_CODE_OAUTH_TOKEN = T;
  const del = await s.call(PFX + '/env-delete', { name: 'CLAUDE_CODE_OAUTH_TOKEN' });
  assert.equal(del.body.ok, true);
  assert.deepEqual(userSets, [['CLAUDE_CODE_OAUTH_TOKEN', '']]);
  assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined, 'process.env 裡也沒有了');
  assert.equal(JSON.parse(fs.readFileSync(PREFS, 'utf8')).accountTokenSetAt, null);
  // Machine 層：只說請自行移除，不代刪
  reg.Machine.ANTHROPIC_API_KEY = K;
  const m = await s.call(PFX + '/env-delete', { name: 'ANTHROPIC_API_KEY' });
  assert.equal(m.body.ok, false); assert.match(m.body.error, /系統層（Machine）：請自行移除/);
  const mi = await s.call(PFX + '/import', { name: 'ANTHROPIC_API_KEY' });
  assert.deepEqual([mi.body.ok, mi.body.canDelete, mi.body.machine], [true, false, true]); assert.match(mi.body.hint, /請自行移除/);
  assert.equal(userSets.length, 1, '沒有再改任何環境變數');
  assert.equal((await s.call(PFX + '/import', { name: 'ANTHROPIC_AUTH_TOKEN' })).body.ok, false, 'ANTHROPIC_AUTH_TOKEN 沒有對應的分段');
  process.env.CLAUDE_CODE_OAUTH_TOKEN = ENV0.CLAUDE_CODE_OAUTH_TOKEN;
  await s.close();
});

test(PFX + ' AC14.8 macOS／Linux：process.env 的 ANTHROPIC_API_KEY 搬進工作台 → claude:key、authMethod key；不問刪除、只給 shell 設定檔的說明', async () => {
  await settings.update((d) => { delete d.agents.claude.authMethod; delete d.agents.claude.creds; });
  const saved = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = K;
  try {
    for (const platform of ['darwin', 'linux']) {
      const s = await serve({ platform, account: { countClaudeProcs: async () => null, setUserEnv: async () => { throw new Error('不該改環境變數'); } } });
      const g = await s.call(PFX);
      assert.ok(g.body.auth.env.some((e) => e.name === 'ANTHROPIC_API_KEY' && e.scope === 'Process' && e.kind === 'key'));
      assert.equal(g.body.apiKey, true, 'macOS 也看得到環境變數裡的 API key（警告「目前新對話會用環境變數裡的 X」的依據）');
      const r = await s.call(PFX + '/import', { name: 'ANTHROPIC_API_KEY' });
      assert.deepEqual([r.body.ok, r.body.kind, r.body.canDelete], [true, 'key', false]);
      assert.equal(r.body.hint, '要停用環境變數，請從 shell 設定檔移除 export ANTHROPIC_API_KEY');
      assert.equal((await settings.get()).agents.claude.authMethod, 'key');
      assert.equal(await keystore.get('claude:key'), K);
      const d = await s.call(PFX + '/env-delete', { name: 'ANTHROPIC_API_KEY' });
      assert.equal(d.body.ok, false, '非 Windows 不代刪');
      await s.close();
    }
  } finally { process.env.ANTHROPIC_API_KEY = saved; }
});

test(PFX + ' 貼上 token：格式不對當場拒絕（不實測、不碰憑證庫）；實測失敗不存、舊值照用；API key 不合格拒收', async () => {
  const calls0 = fs.readFileSync(path.join(KSDIR, 'calls.log'), 'utf8');
  const s = await serve({ account: { countClaudeProcs: async () => null, testRequest: async () => ({ ok: false, error: 'Invalid bearer ' + T }) } });
  assert.match((await s.call(PFX + '/token', { token: 'sk-ant-api03-nope' })).body.error, /格式不對/);
  const bad = await s.call(PFX + '/token', { token: T });
  assert.equal(bad.body.ok, false); assert.ok(!bad.body.error.includes(T), '實測的錯誤遮掉剛貼上的值'); assert.match(bad.body.error, /\[已遮蔽\]/);
  assert.match((await s.call(PFX + '/key', { key: 'short' })).body.error, /金鑰格式不對/);
  assert.equal(fs.readFileSync(path.join(KSDIR, 'calls.log'), 'utf8'), calls0, '都沒有碰憑證庫');
  await s.close();
});
}

// ── 畫面的純邏輯（agentauth-map.js）：AC12.9、AC14.3（畫面）──────────────────────────────
const map = await import('../web/js/agentauth-map.js');
const agentsReg = await import('../core/agents/index.js');
const CLAUDE_METHODS = agentsReg.get('claude').auth.methods.map(({ id, label, short }) => ({ id, label, short }));
const ST = (o = {}) => ({ loggedIn: true, identity: 'user@example.com（示範組織）', plan: 'Claude Max account', procs: null, env: [], keystore: { available: true, reason: null }, platform: 'darwin', stale: false, ...o });
const view = (o) => map.authViewOf({ id: 'claude', label: 'Claude Code', methods: CLAUDE_METHODS, ...o });
const pressed = (v) => v.segs.filter((s) => s.pressed).map((s) => s.id);

test('AC12.9 (a) 未指定、有 /login 帳號：分段標在 /login、不畫圓點、info「目前依環境決定，尚未指定」，內容是身份行＋登入登出；沒有問題時沒有警告', () => {
  const v = view({ method: null, st: ST() });
  assert.deepEqual(v.segs.map((s) => s.label), ['/login 訂閱帳號', 'Long-lived OAuth token', 'API key']);
  assert.deepEqual(pressed(v), ['account']); assert.equal(v.specified, false);
  assert.ok(v.segs.every((s) => s.dot === null), '未指定：不畫圓點');
  assert.equal(v.tip, '目前依環境決定，尚未指定');
  assert.equal(v.content, 'account'); assert.deepEqual(v.warns, []); assert.equal(v.testDisabled, false);
});

test('AC12.9 (b) 選定 token、憑證庫有 token：那段綠點，內容是末 4 碼＋剩幾天', () => {
  const savedAt = new Date(Date.now() - 100 * 86400000 + 3600000).toISOString(); // 多留一小時：floor 不會因為毫秒差跨日
  const v = view({ method: 'token', creds: { token: { set: true, tail: 'ab12', savedAt }, key: { set: false } }, st: ST() });
  assert.deepEqual(pressed(v), ['token']); assert.equal(v.segs.find((s) => s.id === 'token').dot, 'ok');
  assert.deepEqual(v.cred, { set: true, tail: 'ab12', savedAt }); assert.equal(v.daysLeft, 265);
  assert.deepEqual(v.warns, []); assert.equal(v.tip, null);
});

test('AC12.9 (c)／(d) 選定 key：沒存＝黃點＋輸入框＋「新對話會擋下，直到存好 API key」；按量計費的警告；測試連線停用', () => {
  const c = view({ method: 'key', creds: { token: { set: false }, key: { set: false } }, st: ST() });
  assert.equal(c.segs.find((s) => s.id === 'key').dot, 'warn'); assert.equal(c.content, 'key'); assert.equal(c.cred.set, false);
  assert.ok(c.warns.includes('新對話會擋下，直到存好 API key。'));
  assert.ok(c.warns.includes('API key 走按量計費，不用訂閱額度。'));
  assert.equal(c.testDisabled, true);
  const d = view({ method: 'key', creds: { key: { set: true, tail: 'zz99', savedAt: '2026-11-20T00:00:00.000Z' } }, st: ST() });
  assert.deepEqual(d.warns, ['API key 走按量計費，不用訂閱額度。'], '(d) 存好之後只剩按量計費那一句');
  assert.equal(d.testDisabled, false);
});

test('未指定時的推斷與警告：環境有 ANTHROPIC_API_KEY＝推斷 key＋「目前新對話會用環境變數裡的 X」；舊 token＝推斷 token＋外部設定；AUTH_TOKEN 沒有分段', () => {
  const env = (...names) => names.map((name) => ({ name, scope: 'User', kind: { CLAUDE_CODE_OAUTH_TOKEN: 'token', ANTHROPIC_API_KEY: 'key' }[name] || null, tail: 'ab12' }));
  const k = view({ method: null, st: ST({ env: env('CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'), platform: 'win32' }) });
  assert.deepEqual(pressed(k), ['key'], '優先序：API key 高於長效 token');
  assert.ok(k.warns.includes('目前新對話會用環境變數裡的 ANTHROPIC_API_KEY（按量計費）。'));
  assert.equal(k.externalLabel, '外部設定（環境變數 CLAUDE_CODE_OAUTH_TOKEN）');
  assert.deepEqual(k.external.map((e) => [e.name, e.canImport, e.canDelete]), [['CLAUDE_CODE_OAUTH_TOKEN', true, true], ['ANTHROPIC_API_KEY', true, true]]);
  const sel = view({ method: 'account', st: ST({ env: env('ANTHROPIC_API_KEY'), platform: 'win32' }) });
  assert.deepEqual([sel.external[0].canImport, sel.external[0].canDelete], [false, true], '已選定：不給搬（搬＝改選定，D33 只在未指定時），刪除照給');
  assert.equal(view({ method: null, st: ST({ env: [{ name: 'ANTHROPIC_API_KEY', scope: 'Machine', kind: 'key', tail: 'ab12' }], platform: 'win32' }) }).external[0].hint, '系統層（Machine）的環境變數：請自行移除（需要系統管理員權限）');
  const t = view({ method: null, st: ST({ env: env('CLAUDE_CODE_OAUTH_TOKEN'), platform: 'darwin' }) });
  assert.deepEqual(pressed(t), ['token']); assert.deepEqual(t.warns, []);
  assert.equal(t.external[0].canDelete, false, 'macOS／Linux：不給刪除環境變數');
  t.external.length && assert.equal(view({ method: null, st: ST({ env: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', scope: 'Process', kind: 'token', tail: 'ab12' }] }) }).external[0].hint, '要停用請從 shell 設定檔移除 export CLAUDE_CODE_OAUTH_TOKEN');
  const a = view({ method: null, st: ST({ env: env('ANTHROPIC_AUTH_TOKEN') }) });
  assert.deepEqual(pressed(a), [], 'ANTHROPIC_AUTH_TOKEN：沒有對應的分段'); assert.equal(a.external[0].canImport, false);
  assert.equal(map.claudeStatusOf({ ok: true, auth: { env: env('CLAUDE_CODE_OAUTH_TOKEN') } }).text, '外部設定（環境變數 CLAUDE_CODE_OAUTH_TOKEN）');
});

test('多個 claude 同時用帳號登入的警告只在帳號那段、≥ 2 個時出現；列上的狀態詞依選定的方式', () => {
  assert.equal(view({ method: 'account', st: ST({ procs: 3 }) }).warns.length, 1);
  assert.deepEqual(view({ method: 'account', st: ST({ procs: 1 }) }).warns, []);
  assert.deepEqual(view({ method: 'token', creds: { token: { set: true, tail: 'ab12', savedAt: '2026-11-20T00:00:00.000Z' } }, st: ST({ procs: 3 }) }).warns, []);
  const acc = { ok: true, login: { loggedIn: false }, effective: { loggedIn: true, authMethod: 'claude.ai' } };
  assert.deepEqual(map.claudeStatusOf(acc, { method: 'account' }), { text: '未登入', cls: 'warn', login: true, needs: true });
  assert.equal(map.claudeStatusOf(acc, { method: 'key', creds: { key: { set: false } } }).text, '未就緒（還沒存 API key）');
  assert.equal(map.claudeStatusOf(acc, { method: 'token', creds: { token: { set: true } } }).text, '已登入（OAuth token）');
});

test('AC14.3（畫面）系統憑證庫不可用：token／API key 那段停用輸入並顯示 R18 的說明；搬進工作台也不給', () => {
  const v = view({ method: 'key', st: ST({ keystore: { available: false, reason: 'no-secret-tool' }, env: [{ name: 'ANTHROPIC_API_KEY', scope: 'Process', kind: 'key', tail: 'ab12' }] }) });
  assert.equal(v.keystoreOff, '這台沒有系統憑證庫（secret-tool），工作台無法保存金鑰：改用帳號登入，或自己設環境變數並維持「不指定」');
  assert.equal(v.external[0].canImport, false);
  assert.match(view({ method: 'token', st: ST({ keystore: { available: false, reason: 'test-mode' } }) }).keystoreOff, /測試模式/);
  assert.equal(view({ method: 'key', st: ST() }).keystoreOff, null);
});

test('遠端裝置：搬進工作台、刪除環境變數、測試連線都不給（伺服器也擋）；貼上的值前端粗檢', () => {
  const v = view({ method: null, remote: true, st: ST({ env: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', scope: 'User', kind: 'token', tail: 'ab12' }], platform: 'win32' }) });
  assert.deepEqual([v.external[0].canImport, v.external[0].canDelete, v.testDisabled], [false, false, true]);
  assert.match(map.pasteError('token', 'sk-ant-api03-xxxxxxxxxxxxxxxxxxxxxxxx'), /不是長效 token/);
  assert.equal(map.pasteError('token', T), null);
  assert.match(map.pasteError('key', 'abc'), /不完整/);
  assert.equal(map.pasteError('key', K), null);
});

test('列上的狀態詞讀設定檔的 creds（形狀 { tail, savedAt }）：存好 key 之後是「使用 API key」', async () => {
  const { claudeLoginOf } = await import('../web/js/agentpage-map.js');
  const acc = { ok: true, login: { loggedIn: true } };
  assert.equal(claudeLoginOf(acc, { agents: { claude: { authMethod: 'key', creds: { key: { tail: 'ab12', savedAt: '2026-11-20T00:00:00.000Z' } } } } }).text, '使用 API key');
  assert.equal(claudeLoginOf(acc, { agents: { claude: { authMethod: 'key' } } }).text, '未就緒（還沒存 API key）');
  assert.ok(view({ method: 'token', st: ST() }).warns.includes('新對話會擋下，直到存好長效 token。'));
});

test('未指定登入方式：登入／申請的外部終端與改動前相同（不加前綴，D31「Windows 位元組不變」）', async () => {
  await settings.update((d) => { delete d.agents.claude.authMethod; });
  const runs = [];
  const run = (cmd, args, opts) => { const c = new EventEmitter(); c.unref = () => {}; runs.push({ cmd, args, opts }); queueMicrotask(() => c.emit('spawn')); return c; };
  const s = await serve({ openOpts: { run, platform: 'win32' } });
  assert.equal((await s.call('/api/account/open', { kind: 'login' })).body.ok, true);
  assert.equal(runs[0].cmd, 'wt.exe');
  assert.deepEqual(runs[0].args.slice(2, 4), ['cmd', '/k']);
  assert.ok(!runs[0].args.includes('set'), '沒有清變數的前綴');
  assert.deepEqual(runs[0].opts, { detached: true, stdio: 'ignore' });
  await s.close();
});

// ── T-036 S9：帳號路由合成單一 mount（新前綴 /api/agents/:id/account，舊 /api/account 是同 handler 的別名）──
const NEWP = '/api/agents/claude/account';
const fakeAcct = () => {
  const rec = { tests: [], opens: [], setUserEnv: [], authStatus: 0 };
  const account = {
    countClaudeProcs: async () => 2,
    authStatus: async () => { rec.authStatus++; return { loggedIn: true, authMethod: 'claude.ai', email: 'fake@example.com' }; },
    testRequest: async (env) => { rec.tests.push(env); return { ok: true, reply: 'OK' }; },
    openExternal: async (kind) => { rec.opens.push(kind); return true; },
    logout: async () => ({ ok: true }),
    readEnvScopes: async () => ({ User: { CLAUDE_CODE_OAUTH_TOKEN: T }, Machine: {} }),
    setUserEnv: async (...a) => { rec.setUserEnv.push(a); },
  };
  return { rec, account };
};
const resetClaude = async () => { await settings.update((d) => { delete d.agents.claude.authMethod; delete d.agents.claude.creds; }); fs.writeFileSync(PREFS, JSON.stringify({ accountTokenSetAt: '2026-05-01T00:00:00.000Z' })); };

test('AC7.4 claude 專屬路由掛在新前綴下並用注入的 accountDeps，跨家子路徑依矩陣分支', async () => {
  await resetClaude();
  const { rec, account } = fakeAcct();
  const s = await serve({ platform: 'win32', account });
  const savedEnv = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  try {
    const g = await s.call(NEWP);
    assert.equal(g.status, 200); assert.equal(g.body.ok, true);
    for (const k of ['token', 'stale', 'procs', 'effective', 'login']) assert.ok(k in g.body, k);
    assert.equal(g.body.procs, 2, '資料來自注入的假 account'); assert.equal(g.body.effective.email, 'fake@example.com');
    assert.equal(g.body.token.setAt, '2026-05-01T00:00:00.000Z', 'tokenDates 讀 prefs 的 accountTokenSetAt');
    assert.ok('expiresAt' in g.body.token && 'daysLeft' in g.body.token);
    // 貼上 token：先實測（用剛貼上的值），成功才存；格式錯回原本的文案、不實測
    const bad = await s.call(NEWP + '/token', { token: 'sk-ant-api03-nope' });
    assert.equal(bad.body.ok, false); assert.match(bad.body.error, /格式不對：應為 sk-ant-oat01- 開頭的一整串/); assert.equal(rec.tests.length, 0);
    const ok = await s.call(NEWP + '/token', { token: T });
    assert.equal(ok.body.ok, true); assert.equal(rec.tests.length, 1); assert.equal(rec.tests[0].CLAUDE_CODE_OAUTH_TOKEN, T);
    assert.equal((await settings.get()).agents.claude.authMethod, 'token');
    // open 依 kind 分成 login 與 setup-token
    assert.equal((await s.call(NEWP + '/open', { kind: 'login' })).body.ok, true);
    assert.equal((await s.call(NEWP + '/open', { kind: 'setup-token' })).body.ok, true);
    assert.deepEqual(rec.opens, ['login', 'setup-token']);
    // env-delete：claude 不帶 allowed
    process.env.CLAUDE_CODE_OAUTH_TOKEN = T;
    assert.equal((await s.call(NEWP + '/env-delete', { name: 'CLAUDE_CODE_OAUTH_TOKEN' })).body.ok, true);
    assert.deepEqual(rec.setUserEnv, [['CLAUDE_CODE_OAUTH_TOKEN', '']], '呼叫 setUserEnv 時只有兩個參數（不帶 allowed）');
    // 跨家：codex 打 claude 專屬子路徑 → unsupported（不是「還沒啟用」）；claude 打 CLI 專屬的 /login → unsupported
    await settings.update((d) => { d.agents.codex = { ...d.agents.codex, enabled: true }; });
    for (const sub of ['token', 'open']) {
      const r = await s.call(`/api/agents/codex/account/${sub}`, sub === 'open' ? { kind: 'login' } : { token: T }, 'codex');
      assert.equal(r.body.unsupported, true, 'codex ' + sub); assert.doesNotMatch(r.body.error, /還沒啟用/, '是子路徑不支援，不是沒啟用');
    }
    assert.equal(rec.opens.length, 2, 'codex 打 /open 沒有跑到 claude 的 handler'); assert.equal(rec.tests.length, 1);
    const lg = await s.call(NEWP + '/login', {});
    assert.equal(lg.body.unsupported, true, 'claude 打 CLI 專屬的 /login');
  } finally {
    if (savedEnv === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN; else process.env.CLAUDE_CODE_OAUTH_TOKEN = savedEnv;
    await settings.update((d) => { d.agents.codex = { ...d.agents.codex, enabled: false }; });
    await s.close();
  }
});

test('AC8.1 /api/account 別名與新路徑走同一個 handler', async () => {
  const norm = (b) => JSON.parse(JSON.stringify(b).replace(/"savedAt":"[^"]*"/g, '"savedAt":"T"').replace(/"ms":\d+/g, '"ms":0'));
  const ENDPOINTS = [
    ['GET', ''], ['POST', '/token', { token: T }], ['POST', '/key', { key: K }], ['POST', '/cred-remove', { kind: 'key' }], ['POST', '/test', {}],
    ['POST', '/open', { kind: 'login' }], ['POST', '/logout', {}], ['POST', '/import', { name: 'CLAUDE_CODE_OAUTH_TOKEN' }], ['POST', '/env-delete', { name: 'CLAUDE_CODE_OAUTH_TOKEN' }],
  ];
  const savedEnv = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  try {
    for (const agent of [undefined, 'claude']) for (const [m, sub, body] of ENDPOINTS) {
      const out = {};
      for (const base of ['/api/account', NEWP]) {
        await resetClaude(); process.env.CLAUDE_CODE_OAUTH_TOKEN = T;
        const { account } = fakeAcct(); // 每次重建同一組假的 deps
        const s = await serve({ platform: 'win32', account });
        try { out[base] = await s.call(base + sub, m === 'GET' ? undefined : body, agent); } finally { await s.close(); }
      }
      const label = `${m} ${sub || '/'} header=${agent}`;
      assert.equal(out['/api/account'].status, out[NEWP].status, label);
      assert.deepEqual(norm(out['/api/account'].body), norm(out[NEWP].body), label);
      assert.ok(out[NEWP].status !== 403 && !out[NEWP].body.unsupported, label + '：沒有回 unsupported 或 403');
    }
  } finally { if (savedEnv === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN; else process.env.CLAUDE_CODE_OAUTH_TOKEN = savedEnv; }
});

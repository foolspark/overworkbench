// T-002 #121（S21）：登入方式真的生效（R17、D32）與金鑰不落地（R18）。
// 純邏輯（authEnv／applyAuthEnv／遮值／外部終端前綴）＋走真的 server：WS start（新對話、resume）、POST /api/external（假裝 Windows）、
// runBackground（AI 命名，經真的 claude runner）、測試連線。PTY 是假的（記 bin／args／env），claude 是假的（記收到的憑證變數）。
// 系統憑證庫一律走假的（CC_KEYSTORE_BIN＝fake-keystore.cjs，FAKE_KEYSTORE_DIR 放在 CC_HOME 之外：掃 CC_HOME 時不必排除它）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-auth-'));
const CCH = path.join(ROOT, 'cc');
const UH = path.join(ROOT, 'home');
const KSDIR = path.join(ROOT, 'keystore');
const LOG = path.join(ROOT, 'claude-env.log');   // 假 claude 每次收到的憑證變數（測試的觀察點，不在 CC_HOME 裡）
const MODE = path.join(ROOT, 'claude-mode');     // 'echo'＝假 claude 把收到的金鑰印進 stderr 與 result（測遮值）
const BIN = path.join(ROOT, 'bin', 'claude');
const PROJ = path.join(ROOT, 'work', 'proj');
for (const d of [CCH, UH, KSDIR, path.dirname(BIN), PROJ]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(BIN, `#!/usr/bin/env node
const fs = require('node:fs'); const a = process.argv.slice(2);
const V = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY'];
const env = {}; for (const k of V) if (k in process.env) env[k] = process.env[k];
fs.appendFileSync(process.env.FAKE_AUTH_LOG, JSON.stringify({ args: a, env }) + '\\n');
if (a[0] === 'auth' && a[1] === 'status') { process.stdout.write(a.includes('--json') ? JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) : 'Login method: Claude Max account\\nEmail: user@example.com\\n'); process.exit(0); }
if (a[0] === 'auth' && a[1] === 'logout') process.exit(0);
let s = ''; process.stdin.on('data', (d) => { s += d; }); process.stdin.on('end', () => {
  let mode = ''; try { mode = fs.readFileSync(process.env.FAKE_AUTH_MODE, 'utf8').trim(); } catch {}
  const leak = process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN || '';
  if (mode === 'echo') { process.stderr.write('rejected credential ' + leak + '\\n'); process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Invalid credential: ' + leak }) + '\\n'); return; }
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'OK' }) + '\\n');
});
`, { mode: 0o755 });

process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = BIN;
process.env.FAKE_AUTH_LOG = LOG;
process.env.FAKE_AUTH_MODE = MODE;
process.env.CC_KEYSTORE_BIN = fileURLToPath(new URL('./fake-keystore.cjs', import.meta.url));
process.env.FAKE_KEYSTORE_DIR = KSDIR;
// 環境裡本來就有的各家憑證變數（AC13.1、AC13.2 的 Given）：值是假的，看得出是不是原樣繼承
const ENV0 = { ANTHROPIC_AUTH_TOKEN: 'env-auth-token-sentinel', ANTHROPIC_API_KEY: 'env-api-key-sentinel', CLAUDE_CODE_OAUTH_TOKEN: 'env-oauth-sentinel', OPENAI_API_KEY: 'env-openai-sentinel', GEMINI_API_KEY: 'env-gemini-sentinel' };
Object.assign(process.env, ENV0);
const CLAUDE_VARS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
// 憑證庫裡的值（假）：長效 token 要過 TOKEN_RE，key 過憑證庫的白名單
const T = 'sk-ant-oat01-' + 'Tt'.repeat(16) + 'tk01';
const T2 = 'sk-ant-oat01-' + 'Uu'.repeat(16) + 'tk02';
const K = 'sk-ant-api03-' + 'Kk'.repeat(16) + 'ky03';
const SECRETS = [T, T2, K];
const SID = '12112112-0000-4000-8000-000000000001';

// ── 觀察點：console、API 回應、WS 訊息、子行程 argv ──
const seen = { console: [], api: [], ws: [], argv: [] };
const origConsole = {};
for (const k of ['log', 'info', 'warn', 'error', 'debug']) { origConsole[k] = console[k]; console[k] = (...a) => { seen.console.push(a.map(String).join(' ')); }; }
const noSecret = (where, s) => { for (const v of SECRETS) assert.ok(!String(s).includes(v), `${where} 不可出現金鑰原文`); };

const { settings } = await import('../core/settings.js');
const keystore = await import('../core/keystore.js');
const auth = await import('../core/agents/auth.js');
const agents = await import('../core/agents/index.js');
const account = await import('../core/account.js');

let srv, port, base, H;
const spawned = [];
const fakePty = (bin, args, opts) => { spawned.push({ bin, args, opts }); seen.argv.push(JSON.stringify([bin, ...args])); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; };
const call = async (p, body) => {
  const r = await fetch(base + p, body === undefined ? { headers: H } : { method: 'POST', headers: H, body: JSON.stringify(body) });
  const text = await r.text(); seen.api.push(text); return JSON.parse(text);
};
const setMethod = (m) => call('/api/settings', { agents: { claude: { authMethod: m } } });
const ksCalls = () => { try { return fs.readFileSync(path.join(KSDIR, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const gets = () => ksCalls().filter((c) => c[0] === 'get').length;
const claudeLog = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const pick = (env, keys) => Object.fromEntries(keys.filter((k) => k in env).map((k) => [k, env[k]]));

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const s = raw.toString(); seen.ws.push(s); const m = JSON.parse(s); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    // from：先在已收到的訊息（got[from..]）裡找——同一個 TCP 片段裡的幾則訊息會在同一個 tick 連續發出，等 await 回來才掛 waiter 會錯過
    mark: () => got.length,
    next: (fn, ms = 4000, from = null) => {
      if (from != null) { const hit = got.slice(from).find(fn); if (hit) return Promise.resolve(hit); }
      return new Promise((resolve, reject) => { waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); });
    },
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}
let ref = 0;
// 開一個分頁 → { st（started 訊息）, sp（這次 spawn 的紀錄或 null）, replay }
async function open(c, msg, { kill = true } = {}) {
  const n = spawned.length, r = 'r' + (++ref), at = c.mark();
  c.send({ t: 'start', ref: r, cols: 100, rows: 30, ...msg });
  const st = await c.next((m) => (m.t === 'started' || m.t === 'error') && m.ref === r, 4000, at);
  assert.equal(st.t, 'started', st.m || '');
  const replay = st.term.alive ? null : await c.next((m) => m.t === 'replay' && m.id === st.term.id, 4000, at);
  const sp = spawned.length > n ? spawned[n] : null;
  if (kill) { const k = c.mark(); c.send({ t: 'kill', id: st.term.id }); await c.next((m) => m.t === 'term-closed' && m.id === st.term.id, 4000, k); }
  return { st, sp, replay };
}

// 假裝 Windows 並攔下 child_process.spawn（外部終端 wt.exe）
async function asWindows(fn) {
  const require = createRequire(import.meta.url);
  const cp = require('node:child_process');
  const origSpawn = cp.spawn; const origPlat = Object.getOwnPropertyDescriptor(process, 'platform');
  const calls = [];
  cp.spawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); seen.argv.push(JSON.stringify([cmd, ...args])); return { on() { return this; }, unref() {} }; };
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', { ...origPlat, value: 'win32' });
  try { return { out: await fn(), calls }; }
  finally { Object.defineProperty(process, 'platform', origPlat); cp.spawn = origSpawn; syncBuiltinESMExports(); }
}

before(async () => {
  const dir = path.join(CCH, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), [{ type: 'user', sessionId: SID, cwd: PROJ, timestamp: '2026-11-20T00:00:00Z', message: { role: 'user', content: '測試' } }, { type: 'ai-title', aiTitle: '登入方式', sessionId: SID }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => {
  await srv?.shutdown();
  Object.assign(console, origConsole);
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ }
});

// ── 純邏輯 ──────────────────────────────────────────────────────────────

test('R17：三家 adapter 的 auth.vars／分段與 settings 的合法值、account.js 的 AUTH_VARS 是同一份', async () => {
  const { authMethodsOf } = await import('../core/settings.js');
  assert.deepEqual(agents.get('claude').auth.vars, account.AUTH_VARS);
  assert.deepEqual(agents.get('claude').auth.vars, CLAUDE_VARS);
  assert.deepEqual(agents.get('codex').auth.vars, ['OPENAI_API_KEY', 'CODEX_API_KEY']);
  assert.deepEqual(agents.get('gemini').auth.vars, ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI']);
  for (const a of agents.list()) assert.deepEqual(a.auth.methods.map((m) => m.id), authMethodsOf(a.id), a.id);
  // 每一段帶入的變數都在 vars 裡（選定後先拿掉、再只帶那一段的）
  for (const a of agents.list()) for (const m of a.auth.methods) for (const v of m.set) assert.ok(a.auth.vars.includes(v), `${a.id}.${m.id}：${v}`);
});

test('AC13.1 normalizeSettings 不補 authMethod；不合法（含 codex 的 token、null）＝刪鍵', async () => {
  const { normalizeSettings } = await import('../core/settings.js');
  const n = normalizeSettings({});
  for (const id of Object.keys(n.agents)) assert.equal('authMethod' in n.agents[id], false, id);
  const m = normalizeSettings({ agents: { claude: { authMethod: 'token' }, codex: { authMethod: 'token' }, gemini: { authMethod: 'key' } } });
  assert.equal(m.agents.claude.authMethod, 'token');
  assert.equal('authMethod' in m.agents.codex, false, 'codex 沒有長效 token 那段');
  assert.equal(m.agents.gemini.authMethod, 'key');
  for (const bad of [null, '', 'ACCOUNT', 'login', 1, true]) assert.equal('authMethod' in normalizeSettings({ agents: { claude: { authMethod: bad } } }).agents.claude, false, String(bad));
});

test('authEnv（注入憑證庫）：未指定＝空計畫、不讀；account＝只拿掉；token／key＝只帶那一把；codex 兩個變數同一把、gemini 只 GEMINI_API_KEY', async () => {
  const reads = [];
  const vault = { 'claude:token': T, 'claude:key': K, 'codex:key': 'codex-key-value-0001', 'gemini:key': 'gemini-key-value-0002' };
  const ks = { get: async (a) => { reads.push(a); return vault[a] ?? null; } };
  const se = (id, m) => ({ agents: { [id]: m ? { authMethod: m } : {} } });
  assert.deepEqual(await auth.authEnv('claude', se('claude'), { keystore: ks }), { unset: [], set: {} });
  assert.deepEqual(await auth.authEnv('codex', se('codex'), { keystore: ks }), { unset: [], set: {} });
  assert.equal(reads.length, 0, '未指定：不讀憑證庫');
  assert.deepEqual(await auth.authEnv('claude', se('claude', 'account'), { keystore: ks }), { unset: CLAUDE_VARS, set: {} });
  assert.equal(reads.length, 0, 'account：不讀憑證庫');
  assert.deepEqual(await auth.authEnv('claude', se('claude', 'token'), { keystore: ks }), { unset: CLAUDE_VARS, set: { CLAUDE_CODE_OAUTH_TOKEN: T } });
  assert.deepEqual(await auth.authEnv('claude', se('claude', 'key'), { keystore: ks }), { unset: CLAUDE_VARS, set: { ANTHROPIC_API_KEY: K } });
  assert.deepEqual(await auth.authEnv('codex', se('codex', 'key'), { keystore: ks }), { unset: ['OPENAI_API_KEY', 'CODEX_API_KEY'], set: { OPENAI_API_KEY: 'codex-key-value-0001', CODEX_API_KEY: 'codex-key-value-0001' } });
  assert.deepEqual(await auth.authEnv('gemini', se('gemini', 'key'), { keystore: ks }), { unset: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'], set: { GEMINI_API_KEY: 'gemini-key-value-0002' } });
  assert.deepEqual(await auth.authEnv('gemini', se('gemini', 'account'), { keystore: ks }), { unset: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'], set: {} });
  assert.deepEqual(reads, ['claude:token', 'claude:key', 'codex:key', 'gemini:key'], '每次都讀、不快取');
  assert.deepEqual(await auth.authEnv('nope', {}, { keystore: ks }), { unset: [], set: {} }, '不認得的 agent：不動');
});

test('AC13.4／AC14.9 authEnv 未就緒：沒紀錄＝還沒有儲存；有紀錄但憑證庫回 null＝清紀錄＋找不到；get 拋錯＝讀不到、不清紀錄', async () => {
  const forgot = [];
  const store = { update: async (fn) => { const d = { agents: { claude: { creds: { key: { tail: 'ky03', savedAt: '2026-11-20T00:00:00.000Z' } } } } }; fn(d); forgot.push(d.agents.claude.creds); return d; } };
  const none = { get: async () => null };
  const r1 = await auth.authEnv('claude', { agents: { claude: { authMethod: 'key' } } }, { keystore: none, store });
  assert.equal(r1.error, 'Claude Code 選用 API key，但還沒有儲存：到「設定 → Agent」'); assert.equal(r1.code, 'not-ready');
  assert.equal(forgot.length, 0);
  const rec = { agents: { claude: { authMethod: 'key', creds: { key: { tail: 'ky03', savedAt: '2026-11-20T00:00:00.000Z' } } } } };
  const r2 = await auth.authEnv('claude', rec, { keystore: none, store });
  assert.equal(r2.error, '系統憑證庫裡找不到 Claude Code 的 API key：到「設定 → Agent」重新貼上'); assert.equal(r2.code, 'missing');
  assert.deepEqual(forgot, [{}], '那筆紀錄被清掉');
  const boom = { get: async () => { throw new keystore.KeystoreError('backend', '系統憑證庫讀取失敗（結束碼 1）'); } };
  const r3 = await auth.authEnv('claude', rec, { keystore: boom, store });
  assert.equal(r3.code, 'unreadable'); assert.match(r3.error, /讀不到系統憑證庫（系統憑證庫讀取失敗（結束碼 1））/);
  assert.equal(forgot.length, 1, 'throw 不等於沒有：不清紀錄');
  const tok = await auth.authEnv('claude', { agents: { claude: { authMethod: 'token' } } }, { keystore: none });
  assert.equal(tok.error, 'Claude Code 選用長效 token，但還沒有儲存：到「設定 → Agent」');
});

test('applyAuthEnv：空計畫回同一個物件；拿掉 unset 再只帶 set；win32 比對不分大小寫；maskSecrets 遮掉注入的值；unsetPrefix 兩平台', () => {
  const env = { PATH: '/bin', ANTHROPIC_API_KEY: 'x', anthropic_auth_token: 'y', KEEP: '1' };
  assert.equal(auth.applyAuthEnv(env, { unset: [], set: {} }), env);
  assert.equal(auth.applyAuthEnv(env, undefined), env);
  assert.deepEqual(auth.applyAuthEnv(env, { unset: CLAUDE_VARS, set: { CLAUDE_CODE_OAUTH_TOKEN: T } }, { platform: 'darwin' }), { PATH: '/bin', anthropic_auth_token: 'y', KEEP: '1', CLAUDE_CODE_OAUTH_TOKEN: T });
  assert.deepEqual(auth.applyAuthEnv(env, { unset: CLAUDE_VARS, set: {} }, { platform: 'win32' }), { PATH: '/bin', KEEP: '1' });
  assert.deepEqual(env, { PATH: '/bin', ANTHROPIC_API_KEY: 'x', anthropic_auth_token: 'y', KEEP: '1' }, '不改原物件');
  assert.equal(auth.maskSecrets(`bad ${K} and ${K}`, { set: { ANTHROPIC_API_KEY: K } }), 'bad [已遮蔽] and [已遮蔽]');
  assert.equal(auth.maskSecrets('plain', { unset: [], set: {} }), 'plain');
  assert.deepEqual(auth.unsetPrefix(['A', 'B'], 'win32'), ['set', '"A="', '&', 'set', '"B="', '&']);
  assert.deepEqual(auth.unsetPrefix(['A', 'B'], 'darwin'), ['env', '-u', 'A', '-u', 'B']);
  assert.deepEqual(auth.unsetPrefix([], 'darwin'), []);
  assert.deepEqual(auth.unsetPrefix(['A"&calc'], 'win32'), [], '不是變數名的不拼進指令');
});

// ── 走真的 server ───────────────────────────────────────────────────────

test('AC13.1 未指定：新對話、resume、外部終端、AI 命名的 env 原樣繼承；測試連線與新分頁同一份；假憑證庫被呼叫 0 次', { skip: process.platform === 'win32' && '假 claude 是 shebang 腳本，Windows 執行不了' }, async () => {
  await keystore.saveCred({ store: settings, agent: 'claude', kind: 'token', value: T });
  await keystore.saveCred({ store: settings, agent: 'claude', kind: 'key', value: K });
  const g0 = gets();
  const c = client(); await c.ready;
  for (const msg of [{}, { sessionId: SID }]) {
    const { sp } = await open(c, msg);
    assert.deepEqual(pick(sp.opts.env, Object.keys(ENV0)), ENV0, JSON.stringify(msg));
  }
  const { out, calls } = await asWindows(() => call('/api/external', { cwd: PROJ }));
  assert.equal(out.ok, true);
  assert.deepEqual(calls[0].args, ['-d', PROJ, BIN], '外部終端的 argv 與改動前相同（沒有前綴）');
  assert.equal(calls[0].opts.windowsVerbatimArguments, undefined);
  assert.deepEqual(pick(calls[0].opts.env, Object.keys(ENV0)), ENV0);
  const { runBackground } = await import('../core/bgjobs.js');
  const n = claudeLog().length;
  assert.equal((await runBackground('title', { prompt: '命名' })).text, 'OK');
  assert.deepEqual(claudeLog()[n].env, ENV0, 'AI 命名：原樣繼承');
  const t = await call('/api/account/test', {});
  assert.equal(t.ok, true); assert.equal(typeof t.ms, 'number');
  const last = claudeLog().at(-1);
  assert.deepEqual(pick(last.env, CLAUDE_VARS), pick(ENV0, CLAUDE_VARS), '測試連線：與新分頁同一份（原樣繼承）');
  assert.equal(gets(), g0, '未指定：一次都不讀憑證庫');
  const se = await settings.get();
  assert.equal('authMethod' in se.agents.claude, false);
  await c.close();
});

test('AC13.2 選定 account／token／key：新對話、resume、AI 命名的 env 分別是「三個都沒有」「只有 token」「只有 key」；argv 不含金鑰', { skip: process.platform === 'win32' && '假 claude 是 shebang 腳本，Windows 執行不了' }, async () => {
  const { runBackground } = await import('../core/bgjobs.js');
  const c = client(); await c.ready;
  const want = { account: {}, token: { CLAUDE_CODE_OAUTH_TOKEN: T }, key: { ANTHROPIC_API_KEY: K } };
  for (const [m, w] of Object.entries(want)) {
    assert.equal((await setMethod(m)).ok, true);
    for (const msg of [{}, { sessionId: SID }]) {
      const { sp } = await open(c, msg);
      assert.ok(sp, `${m}：有 spawn`);
      assert.deepEqual(pick(sp.opts.env, CLAUDE_VARS), w, `${m} ${JSON.stringify(msg)}`);
      assert.equal(sp.opts.env.OPENAI_API_KEY, ENV0.OPENAI_API_KEY, '別家的變數不動');
      noSecret('PTY argv', JSON.stringify(sp.args));
    }
    const n = claudeLog().length;
    await runBackground('title', { prompt: '命名' });
    assert.deepEqual(pick(claudeLog()[n].env, CLAUDE_VARS), w, `${m}：AI 命名`);
    noSecret('runner argv', JSON.stringify(claudeLog()[n].args));
  }
  for (const c0 of ksCalls()) noSecret('憑證庫 argv', JSON.stringify(c0));
  await c.close();
});

test('AC13.2 外部終端：account＝指令前面清掉三個變數（Windows set "X="）；token／key＝不開、回 R17 的說明', async () => {
  await setMethod('account');
  const a = await asWindows(() => call('/api/external', { cwd: PROJ }));
  assert.equal(a.out.ok, true);
  // 含特殊字元的路徑（Windows CI 的暫存資料夾是 RUNNER~1）會加引號
  const q = (x) => (/^[A-Za-z0-9_\-.:\\/=@]+$/.test(x) ? x : `"${x}"`);
  assert.deepEqual(a.calls[0].args, ['-d', q(PROJ), 'cmd', '/k', ...auth.unsetPrefix(CLAUDE_VARS, 'win32'), q(BIN)]);
  assert.equal(a.calls[0].opts.windowsVerbatimArguments, true);
  assert.deepEqual(pick(a.calls[0].opts.env, CLAUDE_VARS), {}, 'spawn 的 env 也拿掉');
  for (const m of ['token', 'key']) {
    await setMethod(m);
    const r = await asWindows(() => call('/api/external', { cwd: PROJ }));
    assert.deepEqual([r.out.ok, r.out.unavailable, r.out.error], [false, true, auth.EXTERNAL_BLOCKED_TEXT], m);
    assert.equal(r.calls.length, 0, `${m}：不開外部終端（也不讀憑證庫）`);
  }
});

test('AC13.4 選定 key、憑證庫沒有：新對話與 resume 不 spawn、分頁顯示原因＋authBlocked；AI 命名的 job error 同一句；account 未登入照常 spawn', async () => {
  await keystore.removeCred({ store: settings, agent: 'claude', kind: 'key' });
  await setMethod('key');
  const c = client(); await c.ready;
  for (const msg of [{}, { sessionId: SID }]) {
    const { st, sp, replay } = await open(c, msg);
    assert.equal(sp, null, '不 spawn');
    assert.equal(st.term.alive, false); assert.equal(st.term.authBlocked, true);
    assert.match(replay.d, /Claude Code 選用 API key，但還沒有儲存：到「設定 → Agent」/);
  }
  const { runBackground } = await import('../core/bgjobs.js');
  const n = claudeLog().length;
  await assert.rejects(runBackground('title', { prompt: '命名' }), { message: 'Claude Code 選用 API key，但還沒有儲存：到「設定 → Agent」' });
  assert.equal(claudeLog().length, n, '背景工作也不 spawn、不退回別的方式');
  const t = await call('/api/account/test', {});
  assert.deepEqual([t.ok, t.notReady], [false, true], '測試連線：未就緒不跑');
  // 一般分頁的 termInfo 沒有 authBlocked 這個鍵（WS 訊息逐字不變）
  await setMethod('account');
  const { st, sp } = await open(c, {});
  assert.ok(sp); assert.equal('authBlocked' in st.term, false);
  assert.deepEqual(pick(sp.opts.env, CLAUDE_VARS), {}, 'account 照常 spawn、拿掉三個變數');
  await c.close();
});

test('AC14.9 紀錄說有、憑證庫裡沒有：不 spawn、顯示「找不到」、紀錄被清掉', async () => {
  await keystore.saveCred({ store: settings, agent: 'claude', kind: 'key', value: K });
  await setMethod('key');
  fs.rmSync(path.join(KSDIR, 'items'), { recursive: true, force: true }); // 使用者在系統裡自己刪了
  const c = client(); await c.ready;
  const { sp, replay } = await open(c, {});
  assert.equal(sp, null);
  assert.match(replay.d, /系統憑證庫裡找不到 Claude Code 的 API key：到「設定 → Agent」重新貼上/);
  assert.equal((await settings.get()).agents.claude.creds?.key, undefined, 'creds.key 被清掉');
  assert.equal((await call('/api/account')).auth.creds.key.set, false, 'Agent 頁那段變成未就緒（黃點）');
  await c.close();
});

test('AC13.5 改登入方式不動開著的分頁；之後新開的分頁才帶 token', async () => {
  await keystore.saveCred({ store: settings, agent: 'claude', kind: 'token', value: T });
  await setMethod('account');
  // CC-128：在工作台分頁裡跑測試時環境本來就帶提示；選 account 的分頁不能繼承它
  const hint0 = process.env.CC_WB_CLAUDE_AUTH; process.env.CC_WB_CLAUDE_AUTH = 'token';
  const c = client(); await c.ready;
  let a = null;
  try {
    a = await open(c, {}, { kill: false });
    await setMethod('token');
    const at = c.mark(); c.send({ t: 'attach', id: a.st.term.id });
    const live = await c.next((m) => (m.t === 'replay' || m.t === 'gone') && m.id === a.st.term.id, 4000, at);
    assert.equal(live.t, 'replay', '開著的分頁還在（沒被 kill）'); assert.equal(live.term.alive, true);
    const b = await open(c, {});
    assert.deepEqual(pick(b.sp.opts.env, CLAUDE_VARS), { CLAUDE_CODE_OAUTH_TOKEN: T });
    // CC-126：選 token 的分頁裝 claude 轉接（PATH 最前面＋嘗試順序），選 account 的不裝
    const pathOf = (env) => env[Object.keys(env).find((k) => k.toUpperCase() === 'PATH')] || '';
    assert.equal('CC_WB_CLAUDE_AUTH' in a.sp.opts.env, false);
    assert.match(b.sp.opts.env.CC_WB_CLAUDE_AUTH, /^token(,key)?$/);
    assert.equal(pathOf(b.sp.opts.env).split(path.delimiter)[0], path.join(CCH, 'cc-client', 'bin'));
    for (const f of fs.readdirSync(path.join(CCH, 'cc-client', 'bin'))) noSecret('轉接檔 ' + f, fs.readFileSync(path.join(CCH, 'cc-client', 'bin', f), 'utf8'));
  } finally { // 斷言失敗也要關掉分頁與連線，不然整支檔卡住（CC-128）
    if (hint0 === undefined) delete process.env.CC_WB_CLAUDE_AUTH; else process.env.CC_WB_CLAUDE_AUTH = hint0;
    if (a) c.send({ t: 'kill', id: a.st.term.id });
    await c.close();
  }
});

test('AC13.6 不指定：設定檔裡沒有 authMethod 鍵，行為回到 AC13.1', async () => {
  await setMethod('token');
  assert.equal((await setMethod(null)).ok, true);
  const file = JSON.parse(fs.readFileSync(path.join(CCH, 'cc-client', 'v2-settings.json'), 'utf8'));
  assert.equal('authMethod' in file.agents.claude, false);
  const g0 = gets();
  const c = client(); await c.ready;
  const { sp } = await open(c, {});
  assert.deepEqual(pick(sp.opts.env, Object.keys(ENV0)), ENV0);
  assert.equal(gets(), g0);
  await c.close();
});

test('AC12.10 測試連線：用 authEnv 組的環境；失敗時錯誤遮掉注入的金鑰（假 claude 把它印進 stderr 與 result）', { skip: process.platform === 'win32' && '假 claude 是 shebang 腳本，Windows 執行不了' }, async () => {
  await keystore.saveCred({ store: settings, agent: 'claude', kind: 'key', value: K });
  await setMethod('key');
  const ok = await call('/api/account/test', {});
  assert.equal(ok.ok, true);
  assert.deepEqual(pick(claudeLog().at(-1).env, CLAUDE_VARS), { ANTHROPIC_API_KEY: K });
  fs.writeFileSync(MODE, 'echo');
  try {
    const bad = await call('/api/account/test', {});
    assert.equal(bad.ok, false); assert.match(bad.error, /\[已遮蔽\]/);
    const { runBackground } = await import('../core/bgjobs.js');
    await assert.rejects(runBackground('title', { prompt: '命名' }), (e) => { noSecret('背景工作的錯誤', e.message); return /\[已遮蔽\]/.test(e.message); });
  } finally { fs.rmSync(MODE, { force: true }); }
});

test('AC14.5 不落地：CC_HOME 底下的檔、console、所有 API 回應與 WS 訊息、子行程 argv 都沒有金鑰原文；開頁與查狀態不讀憑證庫', { skip: process.platform === 'win32' && '假 claude 是 shebang 腳本，Windows 執行不了' }, async () => {
  // 存 token（實測用剛貼上的值）與 key 都走 API；後端失敗一次（假憑證庫 fail 模式會把 stdin 回顯到 stderr）
  const n = claudeLog().length;
  const r = await call('/api/account/token', { token: T2 });
  assert.equal(r.ok, true); assert.deepEqual(Object.keys(r.cred).sort(), ['savedAt', 'set', 'tail']); assert.equal(r.cred.tail, T2.slice(-4));
  assert.deepEqual(pick(claudeLog()[n].env, CLAUDE_VARS), { CLAUDE_CODE_OAUTH_TOKEN: T2 }, '實測只帶剛貼上的 token');
  assert.equal((await call('/api/account/key', { key: K })).ok, true);
  fs.writeFileSync(path.join(KSDIR, 'mode'), 'fail');
  try {
    const f = await call('/api/account/key', { key: K });
    assert.equal(f.ok, false); assert.match(f.error, /系統憑證庫寫入失敗/);
  } finally { fs.rmSync(path.join(KSDIR, 'mode'), { force: true }); }
  const g0 = gets();
  const acc = await call('/api/account');
  assert.equal(acc.ok, true);
  assert.deepEqual(acc.auth.creds.token, { set: true, tail: T2.slice(-4), savedAt: acc.auth.creds.token.savedAt });
  assert.equal(acc.auth.keystore.available, true);
  await call('/api/settings');
  assert.equal(gets(), g0, '開 Agent 頁與查狀態：get 0 次');
  // 掃 CC_HOME（設定、prefs.json、清單索引、cc-client/**）
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(CCH)) noSecret(path.relative(CCH, f), fs.readFileSync(f, 'utf8'));
  for (const s of seen.console) noSecret('console', s);
  for (const s of seen.api) noSecret('API 回應', s);
  for (const s of seen.ws) noSecret('WS 訊息', s);
  for (const s of seen.argv) noSecret('子行程 argv', s);
  for (const c0 of ksCalls()) noSecret('憑證庫 argv', JSON.stringify(c0));
  for (const l of claudeLog()) noSecret('claude 的 argv', JSON.stringify(l.args));
  assert.ok(seen.api.length > 10 && seen.ws.length > 10, '真的有收集到東西');
});

test('審查修正：外部終端拒絕組不安全的指令（; % 結尾 \\ 加引號）；maskDeep 遮結構化結果；testRequest 先遮再截', { skip: process.platform === 'win32' && '假 claude 是 shebang 腳本，Windows 執行不了' }, async () => {
  const { winTerminalArgs } = await import('../core/reveal.js');
  assert.ok(winTerminalArgs('C:\\proj', ['C:\\bin\\claude.exe'], ['A']));
  for (const bad of ['C:\\a;b', 'C:\\%PATH%', 'C:\\My Dir\\', 'C:\\a"b']) assert.equal(winTerminalArgs(bad, ['claude'], ['A']), null, bad);
  assert.ok(winTerminalArgs('C:\\', ['claude'], ['A']), '不用加引號的結尾 \\ 照常');
  const plan = { set: { ANTHROPIC_API_KEY: K } };
  assert.deepEqual(auth.maskDeep({ a: [K, { b: 'x' + K }], n: 1 }, plan), { a: ['[已遮蔽]', { b: 'x[已遮蔽]' }], n: 1 });
  assert.equal(auth.methodNeedsSecret({ agents: { claude: { authMethod: 'key' } } }, 'claude'), true);
  assert.equal(auth.methodNeedsSecret({ agents: { claude: { authMethod: 'account' } } }, 'claude'), false);
  assert.equal(auth.methodNeedsSecret({ agents: { claude: {} } }, 'claude'), false);
  // testRequest 自己遮（先遮再截）：不靠呼叫端，金鑰剛好落在截斷處也不會漏出半截
  fs.writeFileSync(MODE, 'echo');
  try {
    const env = { ...process.env, ANTHROPIC_API_KEY: K };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    const r = await account.testRequest(env, { plan });
    assert.equal(r.ok, false); assert.ok(!r.error.includes(K.slice(0, 12)), '沒有金鑰的任何一段'); assert.match(r.error, /\[已遮蔽\]/);
  } finally { fs.rmSync(MODE, { force: true }); }
});

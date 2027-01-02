// T-002 #122（S18）：codex／gemini 的帳號區後端（core/agents/{codex,gemini}/account.js、routes/account.js 的 codex／gemini 分支，T-036 S9 起與 claude 合成同一個 mount）。
// 路由掛在拋棄式 express 上；codex／gemini 是假的（fake-codex.cjs／fake-gemini.cjs，記收到的憑證變數）、系統憑證庫是假的（CC_KEYSTORE_BIN）、
// 外部終端一律注入假 spawn 斷言 argv（不開真的 Terminal.app／wt）。拋棄式 CC_HOME／CODEX_HOME／GEMINI_CLI_HOME。
// 涵蓋：AC12.4（codex 狀態、逾時整組終止、single-flight）、AC12.5（codex API key 存憑證庫、不跑 codex login、遠端 403）、
// AC12.6（gemini 只讀推斷、零寫入、不讀憑證內容）、AC12.10（測試連線：authEnv 的環境、未就緒不跑、遮值、遠端 403）、
// AC12.11（codex 登出；gemini 沒有登出）、D31（登入走外部終端、指令前面清掉 auth.vars）、AC14.5（GET 不讀憑證庫、回應與 argv 不含金鑰）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { listenLocal } from '../server/badport.js';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-acct2-'));
const CCH = path.join(ROOT, 'cc');
const KSDIR = path.join(ROOT, 'keystore');
const CXH = path.join(ROOT, 'codex-home');
const GMH = path.join(ROOT, 'gemini-home');
const CXLOG = path.join(ROOT, 'codex-auth.log');
const GMLOG = path.join(ROOT, 'gemini-auth.log');
for (const d of [CCH, KSDIR, CXH, GMH, path.join(CCH, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
const here = (f) => fileURLToPath(new URL(f, import.meta.url));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CODEX_BIN = here('./fake-codex.cjs');
process.env.CC_GEMINI_BIN = here('./fake-gemini.cjs');
process.env.CODEX_HOME = CXH;
process.env.GEMINI_CLI_HOME = GMH;
process.env.FAKE_CODEX_AUTH_LOG = CXLOG;
process.env.FAKE_GEMINI_AUTH_LOG = GMLOG;
process.env.CC_KEYSTORE_BIN = here('./fake-keystore.cjs');
process.env.FAKE_KEYSTORE_DIR = KSDIR;
process.env.CC_CLI_TIMEOUT_MS = '1500';
// 環境裡本來就有的兩家憑證變數（值是假的）：狀態、登入、登出一律拿掉；測試連線只帶憑證庫那一把
const ENV0 = { OPENAI_API_KEY: 'env-openai-sentinel', CODEX_API_KEY: 'env-codex-sentinel', GEMINI_API_KEY: 'env-gemini-sentinel', GOOGLE_API_KEY: 'env-google-sentinel', GOOGLE_GENAI_USE_VERTEXAI: 'true' };
Object.assign(process.env, ENV0);
const C = 'sk-proj-' + 'Cc'.repeat(16) + 'cx01';
const G = 'AIza' + 'Gg'.repeat(16) + 'gm02';

const express = (await import('express')).default;
const { settings } = await import('../core/settings.js');
const codexAcct = await import('../core/agents/codex/account.js');
const geminiAcct = await import('../core/agents/gemini/account.js');
const { cliEnv, cliCommand } = await import('../core/agents/acctkit.js');
const agentsReg = await import('../core/agents/index.js');
const mount = (await import('../server/routes/account.js')).default; // T-036 S9：claude 與 codex／gemini 合成同一個 mount

const seen = [];
// claude 分支用的假 account／keystore（記錄每個函式的呼叫次數）：本檔的 claude 只在閘門與遠端 403 的斷言裡出現，不跑真的 claude
const fakeCalls = { account: {}, keystore: {} };
const tick = (g, k) => { fakeCalls[g][k] = (fakeCalls[g][k] || 0) + 1; };
const fakeAccountDeps = () => ({
  account: {
    readEnvScopes: async () => { tick('account', 'readEnvScopes'); return { User: {}, Machine: {} }; },
    setUserEnv: async () => { tick('account', 'setUserEnv'); },
    testRequest: async () => { tick('account', 'testRequest'); return { ok: true, reply: 'OK' }; },
    authStatus: async () => { tick('account', 'authStatus'); return { loggedIn: true, authMethod: 'claude.ai' }; },
    openExternal: async () => { tick('account', 'openExternal'); return true; },
    logout: async () => { tick('account', 'logout'); return { ok: true }; },
    countClaudeProcs: async () => { tick('account', 'countClaudeProcs'); return null; },
  },
  keystore: {
    status: () => ({ available: true }),
    get: async () => { tick('keystore', 'get'); return null; },
    set: async () => { tick('keystore', 'set'); },
    del: async () => { tick('keystore', 'del'); },
  },
  prefs: path.join(CCH, 'cc-client', 'prefs.json'), platform: 'darwin',
});
async function serve({ remote = false, ...deps } = {}) {
  const app = express(); app.use(express.json());
  mount(app, { isRemote: () => remote, agentAccountDeps: deps, accountDeps: fakeAccountDeps() });
  const srv = await listenLocal(http.createServer(app), 0); // CC-87：避開 bad port
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (p, body, agent) => {
    const headers = { 'content-type': 'application/json', ...(agent ? { 'x-cc-agent': agent } : {}) };
    const r = await fetch(base + p, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await r.text(); seen.push(text);
    return { status: r.status, body: JSON.parse(text) };
  };
  return { call, close: () => new Promise((r) => srv.close(r)) };
}
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const ksCalls = () => lines(path.join(KSDIR, 'calls.log'));
const enable = (ids, extra = {}) => settings.update((d) => { for (const id of ['codex', 'gemini']) d.agents[id] = { ...d.agents[id], enabled: ids.includes(id), ...(extra[id] || {}) }; });
const clearMethod = () => settings.update((d) => { for (const id of ['codex', 'gemini']) { const { authMethod, ...rest } = d.agents[id]; void authMethod; d.agents[id] = rest; } });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const snapshot = (dir) => { const out = {}; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.statSync(p).mtimeMs + ':' + fs.statSync(p).size; } }; walk(dir); return out; };

before(async () => { await enable(['codex', 'gemini']); });
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('parseLoginStatus：ChatGPT／API key／未登入／逾時／認不出來（Q13a 待實測，stdout 與 stderr 都看）', () => {
  const p = codexAcct.parseLoginStatus;
  assert.deepEqual(p({ code: 0, out: '', err: 'Logged in using ChatGPT' }), { loggedIn: true, via: 'chatgpt' });
  assert.deepEqual(p({ code: 0, out: 'Logged in using an API key - sk-proj-***abcd', err: '' }), { loggedIn: true, via: 'apikey' });
  assert.deepEqual(p({ code: 1, out: '', err: 'Not logged in' }), { loggedIn: false, via: null });
  assert.deepEqual(p({ code: -1, out: '', err: '', timedOut: true }), { loggedIn: false, via: null, error: '查詢逾時', timedOut: true });
  const u = p({ code: 0, out: 'something new', err: '' });
  assert.equal(u.loggedIn, false); assert.equal(u.unknown, true); assert.equal(u.error, '認不出 codex login status 的輸出（結束碼 0）', '不帶原文');
});

test('cliEnv：拿掉 auth.vars（win32 不分大小寫）、不改原物件；cliCommand：.cjs 用 node、Windows .cmd 經 cmd.exe、含特殊字元不跑', () => {
  const base = { PATH: '/bin', OPENAI_API_KEY: 'a', openai_api_key: 'b', KEEP: '1' };
  assert.deepEqual(cliEnv(['OPENAI_API_KEY'], base, 'darwin'), { PATH: '/bin', openai_api_key: 'b', KEEP: '1' });
  assert.deepEqual(cliEnv(['OPENAI_API_KEY'], base, 'win32'), { PATH: '/bin', KEEP: '1' });
  assert.equal(base.OPENAI_API_KEY, 'a');
  assert.deepEqual(cliCommand('/x/fake.cjs', ['login', 'status']), { cmd: process.execPath, argv: ['/x/fake.cjs', 'login', 'status'] });
  assert.equal(cliCommand('C:\\npm\\codex.cmd', ['logout'], 'win32').verbatim, true);
  assert.equal(cliCommand('C:\\a&b\\codex.cmd', ['logout'], 'win32'), null);
  assert.deepEqual(cliCommand('/usr/local/bin/codex', ['logout'], 'darwin'), { cmd: '/usr/local/bin/codex', argv: ['logout'] });
});

test('AC12.4：codex 狀態照實（已登入／未登入）、環境不帶 auth.vars；卡住＝cliquery 逾時內回「查詢逾時」、整組終止；兩個同時查只跑一份', async () => {
  const s = await serve();
  try {
    fs.rmSync(CXLOG, { force: true });
    fs.writeFileSync(path.join(CXH, 'fake-login'), 'chatgpt');
    let r = await s.call('/api/agents/codex/account', undefined, 'codex');
    assert.equal(r.body.ok, true); assert.deepEqual(r.body.login, { loggedIn: true, via: 'chatgpt' });
    fs.rmSync(path.join(CXH, 'fake-login'));
    r = await s.call('/api/agents/codex/account');
    assert.deepEqual(r.body.login, { loggedIn: false, via: null });
    const st = lines(CXLOG).filter((l) => l.argv.join(' ') === 'login status');
    assert.equal(st.length, 2);
    for (const l of st) assert.deepEqual(l.env, {}, '狀態查詢拿掉 OPENAI_API_KEY／CODEX_API_KEY');
    // 兩個前端同時開頁：single-flight
    fs.rmSync(CXLOG, { force: true });
    const [a, b] = await Promise.all([s.call('/api/agents/codex/account'), s.call('/api/agents/codex/account')]);
    assert.equal(a.body.ok && b.body.ok, true);
    assert.equal(lines(CXLOG).filter((l) => l.argv.join(' ') === 'login status').length, 1, '同時只跑一份');
    // 卡住：逾時內回、孫行程一起收掉
    const PIDS = path.join(ROOT, 'login-pids.json');
    process.env.FAKE_CODEX_LOGIN = 'hang'; process.env.FAKE_CODEX_LOGIN_PIDS = PIDS;
    const t0 = Date.now();
    r = await s.call('/api/agents/codex/account');
    const ms = Date.now() - t0;
    assert.equal(r.body.login.error, '查詢逾時'); assert.equal(r.body.login.timedOut, true);
    assert.ok(ms < 5000, `逾時內回（${ms}ms）`);
    const [pid, kid] = JSON.parse(fs.readFileSync(PIDS, 'utf8'));
    // Windows 的整組終止是非同步的 taskkill，結束要多一點時間：最多等 3 秒
    for (let i = 0; i < 30 && (alive(pid) || alive(kid)); i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(alive(pid), false, 'codex 本身結束'); assert.equal(alive(kid), false, '孫行程也結束（整組終止）');
  } finally { delete process.env.FAKE_CODEX_LOGIN; delete process.env.FAKE_CODEX_LOGIN_PIDS; await s.close(); }
});

test('AC12.5：Codex API key 存進假憑證庫 codex:key、creds.key、authMethod:key；不 spawn codex login；GET 不讀憑證庫；遠端 403', async () => {
  await clearMethod();
  fs.rmSync(CXLOG, { force: true });
  const s = await serve(), rs = await serve({ remote: true });
  try {
    assert.deepEqual((await rs.call('/api/agents/codex/account/key', { key: C })).status, 403);
    assert.equal(ksCalls().length, 0, '遠端：憑證庫沒被呼叫');
    const bad = await s.call('/api/agents/codex/account/key', { key: 'has space' });
    assert.equal(bad.body.ok, false);
    const r = await s.call('/api/agents/codex/account/key', { key: C }, 'codex');
    assert.equal(r.body.ok, true); assert.deepEqual(Object.keys(r.body.cred).sort(), ['savedAt', 'set', 'tail']); assert.equal(r.body.cred.tail, 'cx01');
    const se = await settings.get();
    assert.equal(se.agents.codex.authMethod, 'key'); assert.equal(se.agents.codex.creds.key.tail, 'cx01');
    assert.equal(fs.readFileSync(path.join(KSDIR, 'items', 'overworkbench__codex_key'), 'utf8').trim(), C);
    assert.ok(ksCalls().some((c) => c[0] === 'set' && c[2] === 'codex:key'));
    assert.ok(!lines(CXLOG).some((l) => l.argv[0] === 'login' && l.argv[1] !== 'status'), '不跑 codex login（--with-api-key）');
    const before = ksCalls().filter((c) => c[0] === 'get').length;
    const g = await s.call('/api/agents/codex/account');
    assert.equal(ksCalls().filter((c) => c[0] === 'get').length, before, 'GET 不讀憑證庫（AC14.5）');
    assert.equal(g.body.auth.method, 'key'); assert.equal(g.body.auth.creds.key.tail, 'cx01');
    for (const t of seen) assert.ok(!t.includes(C), '回應不含金鑰原文');
    for (const c of ksCalls()) assert.ok(!JSON.stringify(c).includes(C), '憑證庫的 argv 不含金鑰');
    // 清除
    assert.equal((await rs.call('/api/agents/codex/account/cred-remove', { kind: 'key' })).status, 403);
    assert.equal((await s.call('/api/agents/codex/account/cred-remove', { kind: 'key' })).body.ok, true);
    assert.equal('creds' in (await settings.get()).agents.codex, false);
  } finally { await s.close(); await rs.close(); }
});

test('AC12.6：gemini 只讀推斷四種情況；App 對 GEMINI_CLI_HOME 零寫入、不讀憑證檔內容（mode 000 照樣判已登入）', async () => {
  await clearMethod();
  const dir = path.join(GMH, '.gemini'); fs.mkdirSync(dir, { recursive: true });
  const s = await serve();
  try {
    // (d) 都沒有（拿掉環境變數）
    const saved = { ...ENV0 }; for (const k of Object.keys(ENV0)) delete process.env[k];
    try {
      let r = await s.call('/api/agents/gemini/account', undefined, 'gemini');
      assert.deepEqual(r.body.login, { loggedIn: false, via: null, unknown: true, selectedType: null }); assert.deepEqual(r.body.auth.env, []);
      // (c) 選了 Google 登入＋憑證檔（JSONC 註解也認得）
      fs.writeFileSync(path.join(dir, 'settings.json'), '// comment\n{ "security": { "auth": { "selectedType": "oauth-personal" } }, /* x */ "theme": "a//b" }');
      const cred = path.join(dir, 'oauth_creds.json'); fs.writeFileSync(cred, '{"secret":"do-not-read"}'); fs.chmodSync(cred, 0o000);
      const snap = snapshot(GMH);
      r = await s.call('/api/agents/gemini/account');
      assert.deepEqual(r.body.login, { loggedIn: true, via: 'google', selectedType: 'oauth-personal' }, '不讀內容：mode 000 也判得出');
      await settings.update((d) => { d.agents.gemini = { ...d.agents.gemini, authMethod: 'account' }; });
      assert.equal((await s.call('/api/agents/gemini/account')).body.login.loggedIn, true, '選定 account 也一樣');
      assert.deepEqual(snapshot(GMH), snap, 'GEMINI_CLI_HOME 零寫入');
      fs.chmodSync(cred, 0o600);
      assert.deepEqual(geminiAcct.inferStatus({ dir: path.join(ROOT, 'nope') }), { loggedIn: false, selectedType: null, credsFile: false, unknown: true });
    } finally { Object.assign(process.env, saved); }
    // (a) 未指定、環境有 GEMINI_API_KEY → 外部設定
    await clearMethod();
    const r = await s.call('/api/agents/gemini/account');
    // Windows 讀登錄檔（User／Machine）、不讀 process.env（core/account.js 的 envScopes），Process 層一律空的：這段只在其他平台驗
    if (process.platform !== 'win32') assert.deepEqual(r.body.auth.env.map((e) => [e.name, e.scope, e.kind]), [['GEMINI_API_KEY', 'Process', 'key'], ['GOOGLE_API_KEY', 'Process', 'key']], 'GOOGLE_GENAI_USE_VERTEXAI 不是憑證：不列'); 
    assert.equal(r.body.auth.logout, false); assert.match(r.body.auth.noLogout, /沒有登出/);
  } finally { await s.close(); }
});

test('AC12.10：測試連線用 authEnv 的環境（codex 兩個變數＝C、gemini 只 GEMINI_API_KEY＝G）、成功回 ms；未就緒不跑；失敗訊息遮值；遠端 403', async () => {
  const s = await serve(), rs = await serve({ remote: true });
  try {
    assert.equal((await rs.call('/api/agents/codex/account/test', {})).status, 403);
    // 未就緒：選定 key 但沒存
    await settings.update((d) => { d.agents.codex = { ...d.agents.codex, authMethod: 'key' }; });
    fs.rmSync(CXLOG, { force: true });
    let r = await s.call('/api/agents/codex/account/test', {}, 'codex');
    assert.equal(r.body.ok, false); assert.equal(r.body.notReady, true); assert.match(r.body.error, /Codex CLI 選用 API key，但還沒有儲存/);
    assert.equal(lines(CXLOG).length, 0, '未就緒不 spawn');
    // 存好 → 跑 codex exec --ephemeral --skip-git-repo-check -
    assert.equal((await s.call('/api/agents/codex/account/key', { key: C })).body.ok, true);
    r = await s.call('/api/agents/codex/account/test', {});
    assert.equal(r.body.ok, true, JSON.stringify(r.body)); assert.equal(typeof r.body.ms, 'number');
    const ex = lines(CXLOG).find((l) => l.argv[0] === 'exec');
    assert.deepEqual(ex.argv, ['exec', '--ephemeral', '--skip-git-repo-check', '-']);
    assert.deepEqual(ex.env, { OPENAI_API_KEY: C, CODEX_API_KEY: C });
    // 失敗時遮值
    process.env.FAKE_CODEX_EXEC_MODE = 'echo';
    try { r = await s.call('/api/agents/codex/account/test', {}); } finally { delete process.env.FAKE_CODEX_EXEC_MODE; }
    assert.equal(r.body.ok, false); assert.ok(!r.body.error.includes(C)); assert.match(r.body.error, /\[已遮蔽\]/);
    // gemini
    await settings.update((d) => { d.agents.gemini = { ...d.agents.gemini, authMethod: 'key' }; });
    assert.equal((await s.call('/api/agents/gemini/account/key', { key: G })).body.ok, true);
    fs.rmSync(GMLOG, { force: true });
    r = await s.call('/api/agents/gemini/account/test', {}, 'gemini');
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    const gl = lines(GMLOG)[0];
    assert.deepEqual(gl.argv.slice(0, 2), ['-p', geminiAcct.TEST_FLAG]); assert.deepEqual(gl.env, { GEMINI_API_KEY: G });
    process.env.FAKE_GEMINI_FAIL = 'echo';
    try { r = await s.call('/api/agents/gemini/account/test', {}); } finally { delete process.env.FAKE_GEMINI_FAIL; }
    assert.equal(r.body.ok, false); assert.ok(!r.body.error.includes(G));
    for (const t of seen) for (const v of [C, G]) assert.ok(!t.includes(v), '回應不含金鑰原文');
  } finally { await clearMethod(); await s.close(); await rs.close(); }
});

test('D31：登入走外部終端（注入假 spawn）——codex login／互動式 gemini，指令前面清掉 auth.vars、spawn 的 env 也拿掉；Linux 與測試環境回 ok:false＋可複製的指令', async () => {
  const calls = [];
  const fakeMac = (cmd, args, opts) => { calls.push({ cmd, args, opts }); const c = new EventEmitter(); setImmediate(() => c.emit('close', 0)); return c; };
  const fakeWin = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return {}; };
  const mac = await serve({ openOpts: { platform: 'darwin', run: fakeMac } });
  const win = await serve({ openOpts: { platform: 'win32', run: fakeWin } });
  const lin = await serve({ openOpts: { platform: 'linux' } });
  const real = await serve(); // 沒注入：CC_HOME 下 macOS fail-closed
  const rs = await serve({ remote: true, openOpts: { platform: 'darwin', run: fakeMac } });
  try {
    assert.equal((await rs.call('/api/agents/codex/account/login', {})).status, 403);
    let r = await mac.call('/api/agents/codex/account/login', {}, 'codex');
    assert.deepEqual(r.body, { ok: true, command: 'codex login' });
    const m = calls.pop();
    assert.equal(m.cmd, 'osascript');
    assert.match(m.args[1], /env' '-u' 'OPENAI_API_KEY' '-u' 'CODEX_API_KEY' '[^']*node[^']*' '[^']*fake-codex\.cjs' 'login'/);
    for (const k of ['OPENAI_API_KEY', 'CODEX_API_KEY']) assert.equal(k in m.opts.env, false);
    r = await win.call('/api/agents/gemini/account/login', {});
    assert.deepEqual(r.body, { ok: true, command: 'gemini' });
    const w = calls.pop();
    assert.equal(w.cmd, 'wt.exe'); assert.equal(w.opts.windowsVerbatimArguments, true);
    assert.deepEqual(w.args.slice(2, 13), ['cmd', '/k', 'set', '"GEMINI_API_KEY="', '&', 'set', '"GOOGLE_API_KEY="', '&', 'set', '"GOOGLE_GENAI_USE_VERTEXAI="', '&']);
    assert.match(w.args.at(-1), /fake-gemini\.cjs$/);
    for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI']) assert.equal(k in w.opts.env, false);
    assert.equal(w.opts.env.OPENAI_API_KEY, ENV0.OPENAI_API_KEY, '別家的變數不動');
    assert.deepEqual((await lin.call('/api/agents/codex/account/login', {})).body, { ok: false, command: 'codex login' });
    if (process.platform !== 'win32') assert.deepEqual((await real.call('/api/agents/codex/account/login', {})).body, { ok: false, command: 'codex login' }, '沒注入：CC_HOME 下不開真的終端');
    assert.equal(calls.length, 0, '沒有多開任何終端');
  } finally { for (const x of [mac, win, lin, real, rs]) await x.close(); }
});

test('AC12.11：codex 登出（背景 codex logout、環境拿掉 auth.vars）→ 之後狀態未登入；gemini 沒有登出；遠端 403', async () => {
  const s = await serve(), rs = await serve({ remote: true });
  try {
    fs.writeFileSync(path.join(CXH, 'fake-login'), 'chatgpt');
    assert.equal((await s.call('/api/agents/codex/account')).body.login.loggedIn, true);
    assert.equal((await rs.call('/api/agents/codex/account/logout', {})).status, 403);
    assert.equal(fs.existsSync(path.join(CXH, 'fake-login')), true, '遠端沒登出');
    fs.rmSync(CXLOG, { force: true });
    assert.deepEqual((await s.call('/api/agents/codex/account/logout', {}, 'codex')).body, { ok: true });
    assert.deepEqual(lines(CXLOG).map((l) => [l.argv, l.env]), [[['logout'], {}]]);
    assert.equal((await s.call('/api/agents/codex/account')).body.login.loggedIn, false);
    const g = (await s.call('/api/agents/gemini/account/logout', {})).body;
    assert.equal(g.ok, false); assert.equal(g.unsupported, true); assert.match(g.error, /沒有登出指令/);
  } finally { await s.close(); await rs.close(); }
});

test('閘門：沒啟用＝不跑它的指令；claude 不走這組路由；header 宣告別的分頁 agent＝unsupported；遠端裝置 GET 照常', async () => {
  const s = await serve(), rs = await serve({ remote: true });
  try {
    await enable(['gemini']);
    fs.rmSync(CXLOG, { force: true });
    const r = await s.call('/api/agents/codex/account');
    assert.equal(r.body.unsupported, true); assert.match(r.body.error, /Codex CLI 還沒啟用/);
    assert.equal((await s.call('/api/agents/codex/account/test', {})).body.unsupported, true);
    assert.equal(lines(CXLOG).length, 0, '沒啟用的 codex 一次都沒執行');
    // T-036 S9：claude 走正常路徑（用注入的假 accountDeps），不再是 unsupported；沒有 auth 的假 agent 另在 AC7.3 守
    assert.equal((await s.call('/api/agents/claude/account')).body.ok, true);
    assert.equal((await s.call('/api/agents/claude/account', undefined, 'codex')).body.unsupported, true);
    assert.equal((await s.call('/api/agents/gemini/account', undefined, 'codex')).body.unsupported, true);
    const g = await rs.call('/api/agents/gemini/account');
    assert.equal(g.status, 200); assert.equal(g.body.ok, true);
  } finally { await enable(['codex', 'gemini']); await s.close(); await rs.close(); }
});

const SUBS = ['token', 'key', 'cred-remove', 'test', 'open', 'login', 'logout', 'import', 'env-delete']; // R7 子路徑矩陣的聯集（claude 的 8 條＋CLI 專屬的 login）
const LOCAL_ONLY = { ok: false, error: '只能在這台電腦上操作' };
const setClaude = (on) => settings.update((d) => { d.agents.claude = { ...d.agents.claude, enabled: on }; });

test('AC7.2 三家遠端非 GET 一律 403、claude 停用也是 403', async () => {
  const rs = await serve({ remote: true });
  try {
    for (const claudeOn of [true, false]) {
      await setClaude(claudeOn);
      for (const id of ['claude', 'codex', 'gemini']) {
        for (const k of ['account', 'keystore']) fakeCalls[k] = {};
        fs.rmSync(CXLOG, { force: true }); fs.rmSync(GMLOG, { force: true });
        for (const sub of SUBS) {
          const r = await rs.call(`/api/agents/${id}/account/${sub}`, {});
          assert.equal(r.status, 403, `${id}（claude ${claudeOn ? '啟用' : '停用'}）${sub}`);
          assert.deepEqual(r.body, LOCAL_ONLY, `${id} ${sub}`);
        }
        assert.equal(lines(CXLOG).length + lines(GMLOG).length, 0, `${id}：POST 一次 spawn 都沒有`);
        for (const k of ['setUserEnv', 'testRequest', 'openExternal', 'logout']) assert.equal(fakeCalls.account[k] || 0, 0, `${id}：假 account.${k} 沒被叫`);
        for (const k of ['set', 'del', 'get']) assert.equal(fakeCalls.keystore[k] || 0, 0, `${id}：假 keystore.${k} 沒被叫`);
        if (id !== 'claude' || claudeOn) {
          const g = await rs.call(`/api/agents/${id}/account`);
          assert.equal(g.status, 200, `${id} GET`); assert.equal(g.body.ok, true, `${id} GET ok`);
        }
      }
    }
  } finally { await setClaude(true); await rs.close(); }
});

test('AC7.3 統一閘門：沒啟用、header 不符、沒有 auth 都回 unsupported', async () => {
  const s = await serve();
  await enable(['gemini']);
  const off = agentsReg.register({ id: 'noauth-probe', label: 'Probe', caps: {}, launch() { return {}; }, account: { status: async () => ({}), login: { args: [] } } });
  try {
    fs.rmSync(CXLOG, { force: true });
    const a = await s.call('/api/agents/codex/account');
    assert.equal(a.body.unsupported, true); assert.match(a.body.error, /Codex CLI 還沒啟用/);
    assert.equal((await s.call('/api/agents/gemini/account', undefined, 'codex')).body.unsupported, true, 'header 不符');
    assert.equal((await s.call('/api/agents/noauth-probe/account')).body.unsupported, true, '沒有 auth 的 agent');
    assert.equal((await s.call('/api/agents/nope/account')).body.unsupported, true, '不認得的 agent');
    assert.equal(lines(CXLOG).length, 0, '沒啟用的 codex 一次都沒執行');
    assert.equal((await s.call('/api/agents/claude/account')).body.ok, true, 'claude 走正常路徑');
  } finally { off(); await enable(['codex', 'gemini']); await s.close(); }
});

// ── 畫面純邏輯（web/js/agentauth-map.js、agentpage-map.js；不碰 DOM）──
const { cliStatusOf, authViewOf, GEMINI_UNKNOWN } = await import('../web/js/agentauth-map.js');
const { cliLoginOf } = await import('../web/js/agentpage-map.js');
const CX_M = [{ id: 'account', label: 'Sign in with ChatGPT', short: 'ChatGPT' }, { id: 'key', label: 'API key', short: 'API key' }];
const GM_M = [{ id: 'account', label: 'Sign in with Google', short: 'Google' }, { id: 'key', label: 'API key', short: 'API key' }];
const acc = (login, env = []) => ({ ok: true, login, auth: { env } });
const ENV_GM = [{ name: 'GEMINI_API_KEY', scope: 'Process', kind: 'key', tail: 'abcd' }];

test('AC12.6 列上狀態（gemini）：(a) 外部設定（環境變數 GEMINI_API_KEY）(b) 使用 API key (c) 已登入（Google）(d) 不確定（第一次開 gemini 時會問）', () => {
  assert.equal(cliStatusOf('gemini', acc({ loggedIn: false, unknown: true }, ENV_GM)).text, '外部設定（環境變數 GEMINI_API_KEY）');
  assert.equal(cliStatusOf('gemini', acc({ loggedIn: false, unknown: true }, ENV_GM), { method: 'key', creds: { key: { set: true, tail: 'gm02' } } }).text, '使用 API key');
  assert.equal(cliStatusOf('gemini', acc({ loggedIn: true, via: 'google' })).text, '已登入（Google）');
  assert.equal(cliStatusOf('gemini', acc({ loggedIn: true, via: 'google' }), { method: 'account' }).text, '已登入（Google）');
  assert.equal(cliStatusOf('gemini', acc({ loggedIn: false, unknown: true })).text, GEMINI_UNKNOWN);
  assert.equal(GEMINI_UNKNOWN, '不確定（第一次開 gemini 時會問）');
  // 設定檔的 creds 形狀（{ tail, savedAt }）由 cliLoginOf 換成 { set, … }
  assert.equal(cliLoginOf('gemini', acc({ loggedIn: false, unknown: true }), { agents: { gemini: { authMethod: 'key', creds: { key: { tail: 'gm02', savedAt: '2026-11-21T00:00:00Z' } } } } }).text, '使用 API key');
  assert.deepEqual(cliLoginOf('gemini', acc({ loggedIn: false, unknown: true }), { agents: { gemini: { authMethod: 'key' } } }), { text: '未就緒（還沒存 API key）', cls: 'warn', login: false, needs: true });
});

test('AC12.4／AC12.7 列上狀態（codex）：已登入（ChatGPT）、未登入＋登入連結且需要處理、查詢逾時、認不出來＝不確定；帳號區未指定時推斷在「Sign in with ChatGPT」、不畫圓點', () => {
  assert.deepEqual(cliStatusOf('codex', acc({ loggedIn: true, via: 'chatgpt' })), { text: '已登入（ChatGPT）', cls: 'ok', login: false, needs: false });
  assert.deepEqual(cliStatusOf('codex', acc({ loggedIn: false, via: null })), { text: '未登入', cls: 'warn', login: true, needs: true });
  assert.equal(cliStatusOf('codex', acc({ loggedIn: false, via: null, error: '查詢逾時', timedOut: true })).text, '查詢逾時');
  assert.equal(cliStatusOf('codex', acc({ loggedIn: false, via: null, unknown: true, error: 'x' })).text, '不確定');
  assert.equal(cliStatusOf('codex', null).text, '檢查中…');
  const v = authViewOf({ id: 'codex', label: 'Codex CLI', methods: CX_M, method: null, creds: {}, st: { loggedIn: false, env: [], keystore: { available: true } } });
  assert.deepEqual(v.segs.map((x) => [x.label, x.pressed, x.dot]), [['Sign in with ChatGPT', true, null], ['API key', false, null]]);
  assert.equal(v.content, 'account'); assert.equal(v.tip, '目前依環境決定，尚未指定'); assert.deepEqual(v.warns, [], '沒有問題時沒有警告框');
  // 選定 key 未存＝黃點＋警告；存好＝綠點
  const k0 = authViewOf({ id: 'codex', label: 'Codex CLI', methods: CX_M, method: 'key', creds: { key: { set: false } }, st: { loggedIn: true, env: [] } });
  assert.equal(k0.segs[1].dot, 'warn'); assert.deepEqual(k0.warns, ['新對話會擋下，直到存好 API key。']); assert.equal(k0.testDisabled, true, '未就緒時「測試連線」停用');
  const k1 = authViewOf({ id: 'gemini', label: 'Gemini CLI', methods: GM_M, method: 'key', creds: { key: { set: true, tail: 'gm02' } }, st: { loggedIn: false, env: [] } });
  assert.equal(k1.segs[1].dot, 'ok'); assert.deepEqual(k1.warns, []); assert.equal(k1.testDisabled, false);
  // gemini 選定 account、看不出登入狀態：不畫黃點、不擋測試連線（「不確定」不等於未登入）
  const un = authViewOf({ id: 'gemini', label: 'Gemini CLI', methods: GM_M, method: 'account', creds: {}, st: { loggedIn: false, unknown: true, env: [] } });
  assert.equal(un.segs[0].dot, null); assert.equal(un.testDisabled, false);
  const out = authViewOf({ id: 'codex', label: 'Codex CLI', methods: CX_M, method: 'account', creds: {}, st: { loggedIn: false, env: [] } });
  assert.equal(out.segs[0].dot, 'warn'); assert.equal(out.testDisabled, true, 'codex 確定未登入：黃點、測試連線停用');
  // 未指定、環境有 GEMINI_API_KEY：推斷 key、可以搬進工作台
  const e = authViewOf({ id: 'gemini', label: 'Gemini CLI', methods: GM_M, method: null, creds: {}, st: { loggedIn: false, env: ENV_GM, keystore: { available: true }, platform: 'darwin' } });
  assert.equal(e.selected, 'key'); assert.equal(e.externalLabel, '外部設定（環境變數 GEMINI_API_KEY）'); assert.equal(e.external[0].canImport, true);
});

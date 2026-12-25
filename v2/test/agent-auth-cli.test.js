// T-002 #122（S18）AC13.3：選定的登入方式對 codex、gemini 真的生效——開分頁（WS start，假 PTY 記 env）與背景工作（runBackground，
// 經真的 codex／gemini runner 跑假 CLI，假 CLI 記收到的憑證變數）。系統憑證庫是假的（CC_KEYSTORE_BIN）；拋棄式 CC_HOME／CODEX_HOME／GEMINI_CLI_HOME。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-auth2-'));
const CCH = path.join(ROOT, 'cc');
const KSDIR = path.join(ROOT, 'keystore');
const CXLOG = path.join(ROOT, 'codex-auth.log');
const GMLOG = path.join(ROOT, 'gemini-auth.log');
const PROJ = path.join(ROOT, 'work', 'proj');
for (const d of [CCH, KSDIR, PROJ, path.join(ROOT, 'codex-home'), path.join(ROOT, 'gemini-home')]) fs.mkdirSync(d, { recursive: true });
const here = (f) => fileURLToPath(new URL(f, import.meta.url));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-claude');
process.env.CC_CODEX_BIN = here('./fake-codex.cjs');
process.env.CC_GEMINI_BIN = here('./fake-gemini.cjs');
process.env.CODEX_HOME = path.join(ROOT, 'codex-home');
process.env.GEMINI_CLI_HOME = path.join(ROOT, 'gemini-home');
process.env.FAKE_CODEX_AUTH_LOG = CXLOG;
process.env.FAKE_GEMINI_AUTH_LOG = GMLOG;
process.env.CC_KEYSTORE_BIN = here('./fake-keystore.cjs');
process.env.FAKE_KEYSTORE_DIR = KSDIR;
// 環境裡有兩家的全部 auth.vars（值是假的）
const ENV0 = { OPENAI_API_KEY: 'env-openai-sentinel', CODEX_API_KEY: 'env-codex-sentinel', GEMINI_API_KEY: 'env-gemini-sentinel', GOOGLE_API_KEY: 'env-google-sentinel', GOOGLE_GENAI_USE_VERTEXAI: 'true' };
Object.assign(process.env, ENV0);
const C = 'sk-proj-' + 'Cc'.repeat(16) + 'cx13';
const G = 'AIza' + 'Gg'.repeat(16) + 'gm13';
const VARS = { codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'], gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'] };

const { settings } = await import('../core/settings.js');
const keystore = await import('../core/keystore.js');
const { runBackground } = await import('../core/bgjobs.js');

let srv, base, H;
const spawned = [];
const fakePty = (bin, args, opts) => { spawned.push({ bin, args, opts }); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; };
const call = async (p, body) => (await fetch(base + p, body === undefined ? { headers: H } : { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const pick = (env, keys) => Object.fromEntries(keys.filter((k) => k in env).map((k) => [k, env[k]]));

async function openTab(agent) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?token=${srv.token}`);
  await new Promise((r) => ws.once('open', r));
  const n = spawned.length;
  const st = await new Promise((r) => { ws.on('message', (m) => { const j = JSON.parse(m); if ((j.t === 'started' || j.t === 'error') && j.ref === 'x') r(j); }); ws.send(JSON.stringify({ t: 'start', ref: 'x', cwd: PROJ, agent, cols: 80, rows: 24 })); });
  assert.equal(st.t, 'started', st.m || '');
  ws.send(JSON.stringify({ t: 'kill', id: st.term.id }));
  await new Promise((r) => setTimeout(r, 50));
  ws.close();
  return spawned.length > n ? spawned[n] : null;
}

before(async () => {
  await settings.update((d) => { for (const id of ['codex', 'gemini']) d.agents[id] = { ...d.agents[id], enabled: true }; d.agents.claude = { ...d.agents.claude, enabled: false }; d.defaultAgent = 'codex'; });
  await keystore.saveCred({ store: settings, agent: 'codex', kind: 'key', value: C });
  await keystore.saveCred({ store: settings, agent: 'gemini', kind: 'key', value: G });
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  base = srv.url.replace(/\/$/, ''); H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('AC13.3：codex account＝兩個變數都沒有、key＝兩個都是 C；gemini account＝三個都沒有、key＝只有 GEMINI_API_KEY=G（分頁與背景工作）；argv 不含金鑰；不 spawn codex login', async () => {
  const want = {
    codex: { account: {}, key: { OPENAI_API_KEY: C, CODEX_API_KEY: C } },
    gemini: { account: {}, key: { GEMINI_API_KEY: G } },
  };
  for (const id of ['codex', 'gemini']) for (const m of ['account', 'key']) {
    assert.equal((await call('/api/settings', { agents: { [id]: { authMethod: m } }, backgroundAgent: id })).ok, true);
    const sp = await openTab(id);
    assert.ok(sp, `${id}/${m} 有 spawn`);
    assert.deepEqual(pick(sp.opts.env, VARS[id]), want[id][m], `分頁 ${id}/${m}`);
    for (const v of [C, G]) assert.ok(!JSON.stringify([sp.bin, ...sp.args]).includes(v), '分頁的 argv 不含金鑰');
    const log = id === 'codex' ? CXLOG : GMLOG;
    fs.rmSync(log, { force: true });
    const r = await runBackground('title', { prompt: '命名' });
    assert.ok(typeof r.text === 'string');
    const got = lines(log).filter((l) => (id === 'codex' ? l.argv[0] === 'exec' : l.argv.includes('-p')));
    assert.ok(got.length >= 1, `${id} runner 有執行`);
    for (const l of got) {
      assert.deepEqual(l.env, want[id][m], `背景工作 ${id}/${m}`);
      for (const v of [C, G]) assert.ok(!JSON.stringify(l.argv).includes(v), '背景工作的 argv 不含金鑰');
    }
  }
  assert.ok(!lines(CXLOG).some((l) => l.argv[0] === 'login' && l.argv[1] !== 'status'), '不 spawn codex login');
  for (const c of lines(path.join(KSDIR, 'calls.log'))) for (const v of [C, G]) assert.ok(!JSON.stringify(c).includes(v), '憑證庫的 argv 不含金鑰');
});

test('AC13.1（codex／gemini）：未指定＝環境原樣繼承、不讀憑證庫', async () => {
  for (const id of ['codex', 'gemini']) await call('/api/settings', { agents: { [id]: { authMethod: null } } });
  const g0 = lines(path.join(KSDIR, 'calls.log')).filter((c) => c[0] === 'get').length;
  for (const id of ['codex', 'gemini']) {
    const sp = await openTab(id);
    assert.deepEqual(pick(sp.opts.env, VARS[id]), pick(ENV0, VARS[id]), id);
  }
  assert.equal(lines(path.join(KSDIR, 'calls.log')).filter((c) => c[0] === 'get').length, g0, '未指定不讀憑證庫');
});

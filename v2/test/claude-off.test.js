// T-002 S11（#115，spec R13 後半、D20、AC9.6（背景工作以外）、AC9.7）：claude 關掉時不讀 claude 的家、不執行 claude；
// Claude 專屬（c 類）功能看「claude 是否啟用」，沒帶 header 的請求也一樣。畫面上還不能關 claude（#117），這裡直接寫設定檔。
// 作法：在 import 任何伺服器程式之前把 fs／fs/promises 的每個函式包一層「間諜」，記下落在 claude 的家（CC_HOME 去掉白名單、
// $HOME/.claude、CLAUDE_CONFIG_DIR）的每一次存取；claude 的指令指到一支「被執行就記一行」的假指令。走完一輪 API 後兩份紀錄都要是空的。
// 最後把 claude 打開當對照組：同一個間諜與假指令這時要有紀錄（間諜壞掉時「空的」不代表通過）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-claudeoff-')));
const UH = path.join(ROOT, 'home'), CC = path.join(ROOT, 'cc'), CODEX_HOME = path.join(ROOT, 'codex-home'), CFG = path.join(ROOT, 'claude-config');
const PROJ = path.join(ROOT, 'work', 'proj');
const CALLS = path.join(ROOT, 'claude-calls.log'); // 假 claude 被執行時寫這裡
const BIN = path.join(ROOT, 'bin', 'claude');
for (const d of [UH, CODEX_HOME, PROJ, CFG, path.join(CC, 'cc-client'), path.dirname(BIN), path.join(UH, '.claude')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(BIN, `#!/bin/sh\necho "$@" >> '${CALLS}'\n`, { mode: 0o755 });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
process.env.CLAUDE_CONFIG_DIR = CFG; // 「CLAUDE_CONFIG_DIR 指的地方同樣不碰」（R13）
process.env.CC_CLAUDE_BIN = BIN;
process.env.SP_CLAUDE_BIN = BIN;
process.env.CC_QUOTA_CRED_BIN = BIN; // 用量額度的憑證指令：被執行也只會記一行
process.env.CC_QUOTA_URL = 'http://127.0.0.1:9/usage'; // 只收本機位址；就算閘門壞了也打不到真的 endpoint
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE_CODEX; // 設了就不掃 PATH
process.env.CC_GEMINI_BIN = path.join(ROOT, 'bin', 'gemini'); // 不存在
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_CODEX_') || k.startsWith('ANTHROPIC_') || k === 'CLAUDE_CODE_OAUTH_TOKEN') delete process.env[k];
const EXEC_LOG = path.join(ROOT, 'codex-exec.jsonl'); // 假 codex 的 exec 模式（背景工作 runner，#118）每次被叫記一行
process.env.FAKE_CODEX_EXEC_LOG = EXEC_LOG;

// ── claude 的家（AC9.6 的 Given）：projects/、handoff/、tech-kb/、skills/、notes/、settings.json、.credentials.json ──
const CL_ID = '11511511-0000-4000-8000-000000000001';
const folder = PROJ.replace(/[^A-Za-z0-9]/g, '-');
const w = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
w(path.join(CC, 'projects', folder, CL_ID + '.jsonl'), [
  { type: 'user', cwd: PROJ, sessionId: CL_ID, timestamp: '2026-11-18T01:00:00.000Z', message: { role: 'user', content: '舊的 claude 對話' } },
  { type: 'assistant', cwd: PROJ, sessionId: CL_ID, timestamp: '2026-11-18T01:00:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
w(path.join(CC, 'handoff', CL_ID + '.md'), '---\nissues: T-1\n---\n📌 接續\n\n下一步\n1. 繼續\n'); // emoji-ok：handoff 檔的內容格式
w(path.join(CC, 'tech-kb', 'X_技術筆記.md'), '---\nkeywords: [x]\nsummary: s\n---\n# X\n');
w(path.join(CC, 'tech-kb', 'INDEX.md'), '# INDEX\n');
w(path.join(CC, 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: d\n---\n');
w(path.join(CC, 'notes', 'n.md'), '# n\n');
w(path.join(CC, 'settings.json'), JSON.stringify({ hooks: {} }));
w(path.join(CC, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'not-a-real-token', expiresAt: Date.now() + 3600e3 } }));
w(path.join(UH, '.claude', 'settings.json'), '{}');
w(path.join(CFG, 'settings.json'), '{}');
// 設定檔：claude 關、codex 開（預設 agent）、claude 專屬插件全開（quota 是 explicit，也明確打開）
const SETTINGS_FILE = path.join(CC, 'cc-client', 'v2-settings.json');
fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, pluginBase: 'full', defaultAgent: 'codex',
  plugins: { quota: true, knowledge: true, handoff: true, notes: true, devflow: true, remote: false },
  agents: { claude: { enabled: false }, codex: { enabled: true }, gemini: { enabled: false } } }));

// ── fs 間諜：在任何伺服器程式 import 之前裝上 ──
// 白名單（R13）：工作台資料根 cc-client/** 與清單索引 cache/cc-client-v2-index.json（寫入時的 .tmp／.bak 與 cache/ 資料夾本身）
const inside = (p, root) => p === root || p.startsWith(root + path.sep);
const WATCHED = [CC, path.join(UH, '.claude'), CFG];
const allowed = (p) => inside(p, path.join(CC, 'cc-client')) || p === path.join(CC, 'cache') || p.startsWith(path.join(CC, 'cache', 'cc-client-v2-index.json'));
const spy = { on: false, hits: [] };
const asPath = (a) => (typeof a === 'string' ? a : Buffer.isBuffer(a) ? a.toString() : a instanceof URL && a.protocol === 'file:' ? fileURLToPath(a) : null);
const note = (op, args) => {
  if (!spy.on) return;
  for (const a of args.slice(0, 2)) { // 第二個參數：rename／copyFile 的目的地
    const p0 = asPath(a); if (!p0) continue;
    const p = path.resolve(p0);
    if (WATCHED.some((r) => inside(p, r)) && !allowed(p)) spy.hits.push(`${op} ${path.relative(ROOT, p)}`);
  }
};
function wrapAll(obj, label) {
  for (const k of Object.keys(obj)) {
    const f = obj[k];
    if (typeof f !== 'function' || /^[A-Z]/.test(k)) continue; // 類別（Stats、ReadStream…）不包
    const g = function (...args) { note(`${label}${k}`, args); return f.apply(this, args); };
    for (const pk of Object.getOwnPropertyNames(f)) if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(pk)) { try { g[pk] = f[pk]; } catch { /* 唯讀 */ } } // realpathSync.native 之類
    obj[k] = g;
  }
}
wrapAll(fs, 'fs.'); wrapAll(fsp, 'fsp.');
if (fs.promises !== fsp) wrapAll(fs.promises, 'fs.promises.');
// AC9.8（#117）：記下每個 fs.watch 開在哪、有沒有被 close（關掉 claude 時 projects／handoff／tech-kb 的 watcher 要收掉）
const watchers = [];
{ const w0 = fs.watch; fs.watch = function (p, ...rest) { const w = w0.call(this, p, ...rest); const rec = { p: path.resolve(asPath(p) || ''), closed: false }; const c = w.close; w.close = function (...a) { rec.closed = true; return c.apply(this, a); }; watchers.push(rec); return w; }; }
const calls = () => { try { return fs.readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };

// 背景工作（#116 的 pickRunner）：claude 關掉、codex 沒有 runner → 每個入口都 unsupported、不 spawn。
// 自動命名不經 API（server/index.js 的 autoNamer → startAutoTitle），在下面「背景工作」那個 test 直接呼叫同一個函式
// 背景工作的入口分兩類（#118 之後 codex 有 runner；D22／D27）：
// - codex 做不到（AI 配色＝web、整理 commit＝repo-write），或先被 claude 專屬插件的 declGate 擋下（補關鍵字＝knowledge；視覺化 html 屬於相關筆記，三家都支援，見 NOTES_CLAUDE；
//   萃取知識＝harvest 在上面 C_CLASS）→ unsupported，與 claude 專屬 API 同一組斷言
// - codex 做得到（text／schema／readonly）→ 由假 codex 執行（BG_CODEX，另驗）
const BG_ENDPOINTS = [
  ['POST', '/api/themes/ai', { keyword: '海洋' }], ['POST', '/api/knowledge/enrich'],
  ['POST', '/api/git/reorganize', { dir: '/tmp/none' }],
];
const BG_CODEX = [
  ['POST', '/api/vibe', { text: '做一個計時器' }], ['POST', '/api/feedback/draft', { text: '按鈕沒反應' }],
  ['POST', '/api/spec/runs', { raw: '需求', project: PROJ, ticketId: 'T-1' }], ['POST', '/api/grill/runs', { topic: '主題' }],
];
const execCalls = () => { try { return fs.readFileSync(EXEC_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

spy.on = true; // import 期間也算（模組載入時就碰檔案的路徑）
const { settings } = await import('../core/settings.js');
const conv = await import('../core/conversations.js');
const plugins = await import('../core/plugins.js');

const spawned = [];
const fakePty = (bin, args) => { const rec = { bin, args, killed: false }; spawned.push(rec); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() { rec.killed = true; } }; };
let srv, port, base, H;
const req = (method, p, { body, agent } = {}) => fetch(base + p, { method, headers: { ...H, ...(agent ? { 'x-cc-agent': agent } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
const get = (p, o) => req('GET', p, o), post = (p, body, o) => req('POST', p, { ...o, body: body || {} });
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const x of [...waiters]) if (x.fn(m)) { waiters.splice(waiters.indexOf(x), 1); x.resolve(m); } });
  return {
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 8000) => new Promise((resolve, reject) => { const hit = got.find(fn); if (hit) return resolve(hit); waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}

before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { spy.on = false; await srv?.shutdown({ waitPty: true }); fs.rmSync(ROOT, { recursive: true, force: true }); });

// 相關筆記三家都支援（manifest 宣告三家，codex 開著時插件閘門放行）：claude 關掉時 claude 對話不在清單（找不到該對話），不讀 claude 的家
const NOTES_CLAUDE = [['GET', `/api/conversations/${CL_ID}/notes`], ['POST', `/api/conversations/${CL_ID}/notes/open`, { path: '/tmp/none.md' }],
  ['POST', `/api/conversations/${CL_ID}/notes/visualize`, { path: '/tmp/none.md' }]];
// c 類 API（AC9.7）：不帶 header 與帶 x-cc-agent: codex 各一次，一律 { ok:false, unsupported:true }。
// POST 的本體都故意不合法（閘門壞了也走不到會開終端或改設定的地方；會跑 claude 的只會執行上面那支假指令）
const C_CLASS = [
  ['GET', '/api/quota'], ['POST', '/api/quota/refresh'], ['GET', '/api/quota/raw'],
  ['GET', '/api/issues'], ['POST', '/api/issues/status', { dir: '/tmp/none', id: 'T-1', status: 'x' }],
  ['GET', '/api/knowledge'], ['GET', '/api/knowledge/related?text=x'], ['GET', '/api/knowledge/file?path=%2Ftmp%2Fnone.md'], ['POST', '/api/knowledge/reindex'],
  ['POST', `/api/conversations/${CL_ID}/harvest`],
  ['GET', '/api/account'], ['POST', '/api/account/test'], ['POST', '/api/account/token', { token: 'bad' }],
  ['GET', '/api/models'], ['GET', '/api/models?refresh=1'],
  ['POST', '/api/plugins/claude', { id: 'nope', op: 'nope' }], ['GET', '/api/plugins/external'], ['POST', '/api/plugins/external', { id: 'bad id', op: 'enable' }],
  ...BG_ENDPOINTS,
];
// 設定每一頁、清單、新對話會打的其他 API（AC9.6：照常回應，但不碰 claude 的家）
const OTHER = ['/', '/api/settings', '/api/agents', '/api/actions', '/api/conversations', '/api/conversations?fresh=1', '/api/projects', '/api/jobs', '/api/about', '/api/plugins', '/api/plugins?fresh=1',
  '/api/agents/detect?id=codex', '/api/agents/detect?id=claude', '/api/agents/detect?id=gemini', '/api/feedback/env', '/api/update', '/api/spec/runs', '/api/grill/runs'];

let phase1 = null; // claude 關掉時那一輪的結果（下面幾個 test 共用）
test('AC9.6（背景工作以外）：claude 關、codex 開 → 啟動、掃清單、開 codex 分頁、打開設定每一頁、c 類 API：claude 的家零存取、假 claude 0 次、沒有 projects／handoff／tech-kb 的 watcher', async () => {
  const results = {};
  for (const [m, p, body] of [...C_CLASS, ...NOTES_CLAUDE]) for (const agent of [null, 'codex']) results[`${m} ${p} × ${agent}`] = await req(m, p, { body: m === 'POST' ? body || {} : undefined, agent });
  // spec 會擋重複的 ticket 編號：兩次各用一個編號
  for (const [m, p, body] of BG_CODEX) for (const agent of [null, 'codex']) results[`${m} ${p} × ${agent}`] = await req(m, p, { body: p === '/api/spec/runs' ? { ...body, ticketId: agent ? 'T-2' : 'T-1' } : body, agent });
  // spec／一次問完在背景繼續跑：等它們停下再取消，之後打開 claude 的對照組才不會接手剩下的步驟
  for (const [kind, key] of [['spec', 'POST /api/spec/runs'], ['grill', 'POST /api/grill/runs']]) for (const agent of [null, 'codex']) {
    const id = results[`${key} × ${agent}`]?.run?.id; if (!id) continue;
    for (let i = 0; i < 200; i++) { const x = (await get(`/api/${kind}/runs/${id}`)).run; if (!x || x.status !== 'running') break; await new Promise((r) => setTimeout(r, 50)); }
    await post(`/api/${kind}/runs/${id}/cancel`);
  }
  results.execCalls = execCalls();
  // 自動命名：claude 的舊對話不在清單上（claude 關掉不掃 projects/）→ 找不到該對話，不是 unsupported、也不 spawn 任何東西
  results.autotitle = await post(`/api/conversations/${CL_ID}/autotitle`);
  for (const p of OTHER) for (const agent of [null, 'codex']) results[`GET ${p} × ${agent}`] = p === '/' ? await fetch(base + '/').then((r) => r.status) : await get(p, { agent });
  results.toggleQuota = await post('/api/plugins/toggle', { id: 'quota', on: true }); // claude 專屬插件：不讓打開
  results.saveFont = await post('/api/settings', { termFontSize: 14 });
  results.savePlugins = await post('/api/settings', { plugins: { ...(await settings.get()).plugins, notes: true } }); // 插件開關的存檔會重算 handoff／tech-kb 監看
  results.scanDefault = await conv.scanAll(); // 省略 stores／handoff＝照目前設定（不再預設成 claude）
  // 開 codex 分頁（WS start 不帶 agent＝預設 agent codex）；明確要 claude 與接續舊的 claude 對話都不 spawn
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'n1', cwd: PROJ, cols: 80, rows: 24 });
  results.startNew = await c.next((x) => x.ref === 'n1');
  c.send({ t: 'start', ref: 'n2', cwd: PROJ, cols: 80, rows: 24, agent: 'claude' });
  results.startClaude = await c.next((x) => x.ref === 'n2');
  c.send({ t: 'start', ref: 'n3', sessionId: CL_ID, cols: 80, rows: 24 });
  results.resume = await c.next((x) => x.ref === 'n3');
  if (results.startNew.term) c.send({ t: 'kill', id: results.startNew.term.id });
  await c.close();
  await new Promise((r) => setTimeout(r, 400)); // 背景才觸發的路徑（若有）也有機會現形
  phase1 = { results, hits: [...spy.hits], calls: calls(), spawned: [...spawned] };
  spy.on = false;

  assert.deepEqual(phase1.hits, [], 'claude 的家（CC_HOME 去掉白名單、~/.claude、CLAUDE_CONFIG_DIR）零次存取');
  assert.deepEqual(phase1.calls, [], '假 claude 被執行 0 次');
  assert.ok(phase1.spawned.every((s) => s.bin !== BIN), 'PTY 沒有 spawn claude');
  // codex 做得到的背景工作：由假 codex 執行（有效背景 agent 本來就是 codex，不是退路，所以不標 note——#116 noteResult 規則）
  for (const [m, p] of BG_CODEX) for (const agent of [null, 'codex']) {
    const r = results[`${m} ${p} × ${agent}`];
    // 意見回報草稿要的是 JSON，假 codex 的純文字回答會被判成格式不對：那是假資料的事，這裡只驗「有交給 codex、不是 unsupported」
    if (p === '/api/feedback/draft') assert.deepEqual(r, { ok: false, error: 'AI 回傳的格式不正確' }, `${p} × ${agent}`);
    else assert.equal(r.ok, true, `${m} ${p} × ${agent}：${JSON.stringify(r).slice(0, 200)}`);
    assert.equal(r.unsupported, undefined); assert.equal(r.note, undefined, `${p}：codex 是選定的，不標「改由」`);
  }
  const ex = results.execCalls;
  assert.ok(ex.length >= BG_CODEX.length * 2, `假 codex exec 被叫：${ex.length} 次`);
  assert.ok(ex.every((c) => c.argv[0] === 'exec' && c.argv.includes('--ephemeral') && c.argv.includes('--sandbox')), '都是 codex exec（背景 runner 的 argv）');
  for (const [what, re] of [['vibe', /計時器/], ['feedback', /按鈕沒反應/], ['spec', /［步驟 1／/], ['grill', /［一次問完］/]]) assert.ok(ex.some((c) => re.test(c.stdin)), `${what} 由 codex 跑`);
  assert.equal(results.autotitle.ok, false); assert.equal(results.autotitle.unsupported, undefined, JSON.stringify(results.autotitle));
  assert.equal(results.startNew.t, 'started', JSON.stringify(results.startNew)); assert.equal(results.startNew.term.agent, 'codex');
  assert.equal(results.startClaude.t, 'error'); assert.match(results.startClaude.m, /還沒啟用/);
  assert.equal(results.resume.t, 'error', '舊的 claude 對話不在清單上，接續不開');
  assert.ok(results.scanDefault.every((x) => x.agent !== 'claude'));
  assert.equal(results.saveFont.ok, true); assert.equal(results.savePlugins.ok, true);
  for (const p of OTHER) for (const agent of [null, 'codex']) { const r = results[`GET ${p} × ${agent}`]; assert.ok(p === '/' ? r === 200 : r.ok === true, `${p} × ${agent} 照常：${JSON.stringify(r).slice(0, 200)}`); }
});

test('AC9.7：claude 關掉時 c 類 API 不帶 header 與帶 codex 一律 unsupported；/api/plugins 照常回清單、Claude 端標 unsupported、不跑 claude plugin list', () => {
  assert.ok(phase1, '要先跑上一個 test');
  const { results } = phase1;
  // 用量額度：codex 分頁讀自己的 rollout（不碰 claude 的家），所以帶 codex 時是 ok；不帶 header（＝claude 路徑）與 /raw 仍 unsupported
  const QUOTA_CODEX = new Set(['GET /api/quota', 'POST /api/quota/refresh']);
  for (const k of QUOTA_CODEX) { const r = results[`${k} × codex`]; assert.equal(r.ok, true, `${k} × codex：${JSON.stringify(r)}`); assert.equal(r.state === 'ok' || r.state === 'no-data', true); }
  for (const [m, p] of C_CLASS) for (const agent of [null, 'codex']) {
    if (agent === 'codex' && QUOTA_CODEX.has(`${m} ${p}`)) continue;
    const r = results[`${m} ${p} × ${agent}`];
    assert.equal(r.ok, false, `${m} ${p} × ${agent}`); assert.equal(r.unsupported, true, `${m} ${p} × ${agent}：${JSON.stringify(r)}`); assert.equal('off' in r, false);
  }
  const pl = results['GET /api/plugins × null'];
  assert.equal(pl.ok, true);
  for (const m of pl.list) {
    if (m.agents && m.agents.every((a) => a === 'claude')) assert.equal(m.on, false, `${m.id}：claude 專屬插件算關`);
    if (m.id === 'notes') assert.equal(m.on, true, 'notes 宣告三家、codex 開著：照常');
    if (m.claude) assert.equal(m.claudeStatus?.state, 'unsupported', `${m.id}：Claude 端標 unsupported`);
    else assert.equal(m.claudeStatus, null);
  }
  assert.equal(pl.list.find((m) => m.id === 'devflow').on, true, '不專屬的插件照常');
  assert.equal(results.toggleQuota.ok, true, 'quota 宣告 claude＋codex、codex 開著：可以打開（codex 讀自己的 rollout）');
  const acts = results['GET /api/actions × null'];
  assert.equal(acts.agent, 'codex');
  for (const id of ['b-kb-extract', 'b-review']) assert.ok(!acts.list.some((a) => a.id === id), `claude 專屬動作不列：${id}`);
  assert.ok(!acts.list.some((a) => a.skill), '不列 Skills（不讀 ~/.claude/skills）');
  assert.ok(acts.list.some((a) => a.id === 'b-resume-handoff'), '依接續繼續寫 agents:[]（#92：只送文字、所有 agent）：照列');
  const env = results['GET /api/feedback/env × null'].env;
  assert.deepEqual(env.find((r) => r[0] === 'claude'), ['claude', '（未啟用）'], '意見回報的環境資訊不跑 claude --version');
  assert.ok(env.find((r) => r[0] === '啟用的插件')[1].includes('quota'), 'quota 宣告了 codex：codex 開著就算啟用');
});

test('相關筆記（三家都支援）：claude 關掉時 claude 對話的筆記 API 一律失敗——對話不在清單（不讀 claude 的家）', () => {
  const { results } = phase1;
  for (const k of NOTES_CLAUDE) for (const agent of [null, 'codex']) {
    const r = results[`${k[0]} ${k[1]} × ${agent}`];
    assert.equal(r.ok, false, `${k[1]} × ${agent}：${JSON.stringify(r)}`);
  }
});

test('AC9.7：插件本身關著的照舊回 off（不變成 unsupported）', async () => {
  assert.equal((await post('/api/plugins/toggle', { id: 'knowledge', on: false })).ok, true, '關掉照常可以');
  for (const agent of [null, 'codex']) assert.deepEqual(await get('/api/knowledge', { agent }), { ok: false, off: true, error: '「知識庫」插件未啟用（設定 → 插件）' });
  const q = await get('/api/quota');
  assert.equal(q.unsupported, true, 'quota 開著（explicit true）、claude 關：unsupported');
});

test('背景工作（#116 的 pickRunner、#118 的 codex runner）：claude 關掉時自動命名由 codex 開 job；只剩沒有 runner 的 agent 時不開、runBackground 拋 UNSUPPORTED；都不 spawn claude', async () => {
  const { startAutoTitle } = await import('../core/autotitle.js');
  const { runBackground, BG_JOBS, bgFits, pickRunner } = await import('../core/bgjobs.js');
  const agents = await import('../core/agents/index.js');
  const { normalizeSettings } = await import('../core/settings.js');
  const se = await settings.get();
  assert.equal(se.agents.claude.enabled, false);
  // codex 做得到的＝needs 全在 codex runner 的 supports 裡（D27：web、repo-write、claude-session 不宣告）
  const CODEX_CAN = ['title', 'enrich', 'feedback', 'vibe', 'visualize', 'spec', 'grill', 'triage'], CODEX_CANNOT = ['aitheme', 'reorganize', 'harvest'];
  assert.deepEqual(Object.keys(BG_JOBS).filter((id) => bgFits(BG_JOBS[id].needs, agents.get('codex').runner.supports)), CODEX_CAN);
  const offNone = agents.register({ id: 'bgnone', label: 'No Runner', caps: {}, launch() { throw new Error('不開分頁'); } }); // 啟用了但沒有 runner
  const seNone = normalizeSettings({ agents: { claude: { enabled: false }, codex: { enabled: false }, gemini: { enabled: false }, bgnone: { enabled: true } }, defaultAgent: 'bgnone' });
  const e0 = execCalls().length;
  spy.hits.length = 0; spy.on = true;
  try {
    // codex 開：server 的 autoNamer 走這個函式 → 開 job（stub 不執行）
    const started = [];
    const jobs = { start: (meta) => { started.push(meta); return { id: 'x' }; } };
    assert.ok(startAutoTitle({ se, jobs, conv: { id: CL_ID, agent: 'codex', title: 't' }, excerpt: '一段對話', changed: () => {} }), 'codex 有 runner：開 job');
    assert.deepEqual(started.map((m) => m.kind), ['autoname']);
    assert.equal(pickRunner('title', se).agent, 'codex');
    // 只剩沒有 runner 的 agent：不開
    started.length = 0;
    assert.equal(startAutoTitle({ se: seNone, jobs, conv: { id: CL_ID, agent: 'codex', title: 't' }, excerpt: '一段對話', changed: () => {} }), null, '沒有 runner 就不開');
    assert.deepEqual(started, []);
    for (const id of CODEX_CAN) assert.equal(typeof (await runBackground(id, { prompt: 'x' })).text, 'string', `${id} 由 codex 跑`);
    for (const id of CODEX_CANNOT) await assert.rejects(runBackground(id, { prompt: 'x' }), (e) => e.code === 'UNSUPPORTED', id);
    for (const id of Object.keys(BG_JOBS)) await assert.rejects(runBackground(id, { prompt: 'x' }, { settings: seNone }), (e) => e.code === 'UNSUPPORTED', `${id}（只有 bgnone）`);
  } finally { spy.on = false; offNone(); }
  assert.equal(execCalls().length - e0, CODEX_CAN.length, '假 codex exec 只為做得到的那幾項被叫');
  assert.deepEqual(spy.hits, []);
  assert.deepEqual(calls(), [], '假 claude 被執行 0 次');
});

test('agentGate／convGate／declGate：se 必填；claude 關掉時沒帶 header 也回 unsupported；對話缺 agent＝LEGACY_AGENT', async () => {
  const off = await settings.get();
  assert.throws(() => plugins.agentGate('handoff', null), /se 必填/);
  assert.equal(plugins.agentGate('handoff', null, off).unsupported, true);
  assert.equal(plugins.convGate('knowledge', {}, off).unsupported, true, '缺 agent 的記錄＝claude');
  assert.equal(plugins.convGate('knowledge', { agent: 'codex' }, off).unsupported, true);
  assert.equal(plugins.agentGate('devflow', 'codex', off), null, '沒宣告 agents 的插件照常');
  assert.equal(plugins.agentGate('nope', null, off), null, '沒有這包');
  const on = { ...off, agents: { ...off.agents, claude: { enabled: true } } };
  assert.equal(plugins.convGate('knowledge', {}, on), null);
  assert.equal(plugins.activeOn(off, plugins.get('knowledge')), false); assert.equal(plugins.switchOn(off, plugins.get('knowledge')), false, '前一個 test 關掉了');
  assert.equal(plugins.pluginActive(on, 'handoff'), true); assert.equal(plugins.pluginActive(off, 'handoff'), false); assert.equal(plugins.pluginActive(on, 'nope'), false);
});

test('對照組（間諜與假指令真的有在記）：claude 打開後不重啟就監看 handoff／tech-kb、清單出現 claude 對話、/api/plugins 跑 claude plugin list、/api/models 跑 claude', { skip: process.platform === 'win32' && '假 claude 是 #!/bin/sh 腳本，Windows 執行不了' }, async () => {
  spy.hits.length = 0; spy.on = true;
  try {
    assert.equal((await post('/api/settings', { agents: { claude: { enabled: true } } })).ok, true);
    assert.equal((await post('/api/plugins/toggle', { id: 'knowledge', on: true })).ok, true);
    const list = (await get('/api/conversations?fresh=1')).list;
    assert.ok(list.some((x) => x.id === CL_ID && x.agent === 'claude'), '清單出現 claude 對話');
    assert.ok(list.find((x) => x.id === CL_ID).handoff, 'handoff 讀得到');
    const pl = await get('/api/plugins');
    assert.notEqual(pl.list.find((m) => m.id === 'knowledge').claudeStatus?.state, 'unsupported');
    await get('/api/models');
    assert.equal((await get('/api/knowledge')).ok, true, 'c 類入口恢復');
    assert.equal((await get('/api/actions')).list.some((a) => a.id === 'b-kb-extract'), false, '沒帶 header＝預設 agent（codex）的清單，claude 專屬動作照樣不列');
    assert.equal((await get('/api/actions', { agent: 'claude' })).list.some((a) => a.skill), true, 'claude 分頁列 Skills');
  } finally { spy.on = false; }
  const hits = spy.hits.join('\n');
  for (const re of [/watch cc\/handoff/, /watch cc\/tech-kb/, /watch cc\/projects/, /cc\/settings\.json/, /cc\/skills/]) assert.match(hits, re);
  assert.ok(calls().some((l) => /plugin list/.test(l)), `假 claude 有被執行（plugin list）：${calls().join(' | ')}`);
  assert.ok(calls().length >= 2, '模型清單也跑了 claude');
});

test('/api/external：claude 關掉後 resume 快照裡還在的 claude 對話 → 「Claude Code 未啟用」、不開外部終端', { skip: process.platform === 'win32' && '這條路在 Windows 會開 wt.exe：只在非 Windows 驗拒絕路徑' }, async () => {
  // 「接續與待辦」先關：它跟著 claude 變成關時會重掃清單（那筆就不在快照裡了）
  await settings.update((d) => { d.plugins = { ...d.plugins, handoff: false }; });
  assert.ok((await get('/api/conversations?fresh=1')).list.some((x) => x.id === CL_ID));
  await settings.update((d) => { d.agents.claude = { ...d.agents.claude, enabled: false }; }); // 手改設定檔：不 touch 快照
  const r = await post('/api/external', { sessionId: CL_ID });
  assert.equal(r.ok, false); assert.equal(r.unavailable, true); assert.match(r.error, /Claude Code 未啟用/);
});


// S14（#117）：開關露出之後，「claude 關掉」是使用者在設定頁按的——經 POST /api/settings 達成，不是手改設定檔。
// AC9.8 的關閉那半：watcher 收掉、清單拿掉 claude 對話、開著的 claude 分頁不被 kill；接著 AC9.6 端到端再走一輪（含背景工作：
// 每一項照當下的 pickRunner 判斷：沒有 runner 做得到＝一定要 unsupported（S14 時 codex 還沒有 runner，10 項都是）；codex runner（#118）合入後
// 做得到的那幾項改由它執行——不論哪種，假 claude 都是 0 次、claude 的家零存取）
test('AC9.8＋AC9.6（端到端，經 POST /api/settings）：打開 claude → 開 claude 分頁 → 關掉 claude：watcher 收掉、清單沒有 claude 對話、分頁不 kill；之後一輪零存取、假 claude 0 次', { skip: process.platform === 'win32' && '假 claude 是 #!/bin/sh 腳本' }, async () => {
  assert.equal((await post('/api/settings', { agents: { claude: { enabled: true } }, plugins: { ...(await settings.get()).plugins, handoff: true, knowledge: true } })).ok, true);
  assert.ok((await get('/api/conversations?fresh=1')).list.some((x) => x.id === CL_ID && x.agent === 'claude'), '打開：不重啟就列出 claude 對話');
  const live = (re) => watchers.filter((w) => !w.closed && re.test(path.relative(ROOT, w.p)));
  for (const re of [/^cc\/projects/, /^cc\/handoff/, /^cc\/tech-kb/]) assert.ok(live(re).length, `打開：監看 ${re}`);
  // 開一個 claude 分頁（假 PTY）
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'cl', cwd: PROJ, cols: 80, rows: 24, agent: 'claude' });
  const st = await c.next((x) => x.ref === 'cl');
  assert.equal(st.t, 'started', JSON.stringify(st)); assert.equal(st.term.agent, 'claude');
  const tab = spawned[spawned.length - 1];
  // 使用者在設定頁關掉 claude（codex 還開著：不是最後一個）
  const off = await post('/api/settings', { agents: { claude: { enabled: false } } });
  assert.equal(off.ok, true, JSON.stringify(off)); assert.equal(off.settings.agents.claude.enabled, false); assert.equal(off.settings.defaultAgent, 'codex');
  for (const re of [/^cc\/projects/, /^cc\/handoff/, /^cc\/tech-kb/]) assert.deepEqual(live(re), [], `關掉：${re} 的 watcher 收掉`);
  assert.ok(!(await get('/api/conversations?fresh=1')).list.some((x) => x.agent === 'claude'), '關掉：清單拿掉 claude 對話');
  assert.equal(tab.killed, false, '開著的 claude 分頁照常跑（不 kill）');
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: false } } })).error, '至少要啟用一個 agent', '最後一個不能關');
  // 使用者自己關掉那個 claude 分頁，之後走 AC9.6 那一輪
  c.send({ t: 'kill', id: st.term.id });
  await new Promise((r) => setTimeout(r, 200));
  const { pickRunner } = await import('../core/bgjobs.js');
  const JOB_OF = { '/api/vibe': 'vibe', '/api/themes/ai': 'aitheme', '/api/feedback/draft': 'feedback', '/api/spec/runs': 'spec', '/api/grill/runs': 'grill', '/api/knowledge/enrich': 'enrich', '/api/git/reorganize': 'reorganize' };
  const jobOf = (p) => JOB_OF[p] || (p.endsWith('/visualize') ? 'visualize' : p.endsWith('/autotitle') ? 'title' : null);
  const se = await settings.get();
  const before = calls().length, exec0 = execCalls().length;
  spy.hits.length = 0; spy.on = true;
  const results = {};
  try {
    for (const p of OTHER) results[p] = p === '/' ? await fetch(base + '/').then((r) => r.status) : await get(p);
    for (const [m, p, body] of BG_ENDPOINTS) results[`${m} ${p}`] = await req(m, p, { body: body || {} }); // codex 做不到、或被 claude 專屬插件擋下的
    // codex 做得到的（#118）：由假 codex 執行。spec／一次問完會在背景繼續跑，只取同步回應的這兩項
    for (const [m, p, body] of BG_CODEX.filter(([, x]) => x === '/api/vibe' || x === '/api/feedback/draft')) results[`${m} ${p}`] = await req(m, p, { body });
    c.send({ t: 'start', ref: 'cx', cwd: PROJ, cols: 80, rows: 24 });
    results.codex = await c.next((x) => x.ref === 'cx');
    if (results.codex.term) c.send({ t: 'kill', id: results.codex.term.id });
    await new Promise((r) => setTimeout(r, 400));
  } finally { spy.on = false; await c.close(); }
  assert.deepEqual(spy.hits, [], 'claude 的家零存取');
  assert.equal(calls().length, before, '假 claude 被執行 0 次');
  assert.equal(results.codex.t, 'started'); assert.equal(results.codex.term.agent, 'codex', '不帶 agent＝預設 agent（關掉 claude 時移到 codex）');
  for (const [m, p] of BG_ENDPOINTS) {
    const job = jobOf(p); assert.ok(job, p);
    if (!pickRunner(job, se)) assert.equal(results[`${m} ${p}`].unsupported, true, `背景工作 ${p}：沒有 runner 做得到就 unsupported`);
  }
  for (const p of ['/api/vibe', '/api/feedback/draft']) { assert.equal(pickRunner(jobOf(p), se)?.agent, 'codex', p); assert.equal(results[`POST ${p}`].unsupported, undefined, p); }
  assert.equal(execCalls().length - exec0, 2, '背景工作改由假 codex exec 執行（vibe、回報草稿各一次）');
  for (const p of OTHER) assert.ok(p === '/' ? results[p] === 200 : results[p].ok === true, p);
});

// T-002 #86：codex 分頁唯讀（R10）與 Claude 專屬功能閘控（R5 的 c 類）。
// AC4.1 codex 分頁的用量額度／筆記／接續與待辦／萃取知識／知識庫／帳號 API 回 {ok:false, unsupported:true}；
// AC4.5 標 agents:['claude'] 的插件在 codex 分頁視為關閉、claude 分頁照常、沒寫 agents 的兩邊照常；
// AC7.2 codex 對話的歸檔／還原／刪除 API 回 unsupported、不關分頁；AC7.3 /clear 重綁後的自動歸檔（archiveAfterClear）不碰 CODEX_HOME。
// 全部用拋棄式 CC_HOME／CODEX_HOME／HOME；codex 是假的（假 PTY；只有 AC7.3 端到端那題在真 PTY 裡跑 fake-codex.cjs，不會碰到真的 codex）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-readonly-'));
const UH = path.join(ROOT, 'home');
const CODEX_HOME = path.join(ROOT, 'codex-home');
const SESS = path.join(CODEX_HOME, 'sessions');
const PROJ_A = path.join(ROOT, 'work', 'proj-a'); // claude
const PROJ_B = path.join(ROOT, 'work', 'proj-b'); // codex
for (const d of [UH, CODEX_HOME, PROJ_A, PROJ_B]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE; // 只用來跑 --version（偵測）；分頁用假 PTY，不會真的啟動
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_CODEX_')) delete process.env[k];

const P = await import('../core/paths.js');
const conv = await import('../core/conversations.js');
const { settings } = await import('../core/settings.js');
const gate = await import('../core/agents/gate.js');
const { createClearArchiver } = await import('../core/cleararchive.js');
const { loadPtySpawn } = await import('../core/pty.js');
const web = await import('../web/js/agents-map.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── fixtures（測試直接寫檔）──
const p2 = (n) => String(n).padStart(2, '0');
const L = (ts, type, payload) => JSON.stringify({ timestamp: ts, type, payload });
function rollout({ cwd, at, id = randomUUID(), say = [] }) {
  const dir = path.join(SESS, String(at.getFullYear()), p2(at.getMonth() + 1), p2(at.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  const stamp = `${at.getFullYear()}-${p2(at.getMonth() + 1)}-${p2(at.getDate())}T${p2(at.getHours())}-${p2(at.getMinutes())}-${p2(at.getSeconds())}`;
  const file = path.join(dir, `rollout-${stamp}-${id}.jsonl`);
  const ts = at.toISOString();
  const ls = [L(ts, 'session_meta', { id, timestamp: ts, cwd, originator: 'codex_cli_rs', cli_version: '0.170.0', source: 'cli' }), L(ts, 'turn_context', { cwd, model: 'gpt-5-codex' })];
  for (const s of say) ls.push(L(ts, 'event_msg', { type: 'user_message', message: s }), L(ts, 'event_msg', { type: 'agent_message', message: `答：${s}` }));
  fs.writeFileSync(file, ls.join('\n') + '\n');
  return { id, file };
}
const T0 = new Date(2026, 10, 18, 9, 0, 0);
const CX = rollout({ cwd: PROJ_B, at: T0, say: ['舊的 codex 對話'] });           // /clear 之前那一筆
const CX2 = rollout({ cwd: PROJ_B, at: new Date(T0.getTime() + 60000), say: ['/clear 之後的新 thread'] }); // 重綁到的新 rollout
fs.writeFileSync(path.join(CODEX_HOME, 'session_index.jsonl'), JSON.stringify({ id: CX.id, thread_name: '舊的', updated_at: T0.toISOString() }) + '\n');
fs.mkdirSync(path.join(CODEX_HOME, 'archived_sessions'), { recursive: true });
const claudeConv = (cwd, text) => {
  const id = randomUUID(), dir = path.join(P.PROJECTS_DIR, P.folderOf(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', sessionId: id, cwd, timestamp: T0.toISOString(), message: { role: 'user', content: text } }) + '\n');
  return { id, file: path.join(dir, `${id}.jsonl`) };
};
const CL = claudeConv(PROJ_A, 'claude 這邊');
// 相關筆記（codex）：一筆有工具呼叫的 rollout——apply_patch 新增 plan.md、cat 讀 README.md（存在）
fs.writeFileSync(path.join(PROJ_B, 'README.md'), '# b\n'); fs.writeFileSync(path.join(PROJ_B, 'plan.md'), '# plan\n');
const CXN = rollout({ cwd: PROJ_B, at: new Date(T0.getTime() + 120000), say: ['寫計畫'] });
fs.appendFileSync(CXN.file, [
  L(T0.toISOString(), 'response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'n1', input: 'text(await tools.exec_command({cmd:"cat README.md"}));' }),
  L(T0.toISOString(), 'response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'n2', input: `text(await tools.apply_patch("*** Begin Patch\\n*** Add File: ${PROJ_B}/plan.md\\n+# plan\\n*** End Patch"));` }),
].join('\n') + '\n');
const CL_CLEAR = claudeConv(PROJ_A, 'claude 要被 /clear 自動歸檔的'); // AC7.3 的正向對照

// CODEX_HOME 整棵樹的指紋：每個檔與資料夾的相對路徑、大小、mtime（含 session_index.jsonl、空的 archived_sessions）
function tree(dir = CODEX_HOME, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = path.join(rel, e.name), st = fs.statSync(path.join(dir, r));
    out.push(`${e.isDirectory() ? 'd' : 'f'} ${r} ${e.isDirectory() ? '' : st.size} ${st.mtimeMs}`);
    if (e.isDirectory()) out.push(...tree(dir, r));
  }
  return out;
}
const TREE0 = tree();
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

// ── 真 server（假 PTY）──
let srv, port, base, H;
const ptys = [];
let realCodex = false; const realSpawn = await loadPtySpawn();
const fakePty = () => { const p = { killed: false, onData() {}, onExit() {}, write() {}, resize() {}, kill() { p.killed = true; } }; ptys.push(p); return p; };
const call = (method, p, body, agent) => fetch(base + p, { method, headers: { ...H, ...(agent ? { 'x-cc-agent': agent } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }).then((r) => r.json());
const get = (p, agent) => call('GET', p, null, agent);
const post = (p, body = {}, agent) => call('POST', p, body, agent);
const isUnsupported = (r, what) => { assert.equal(r.ok, false, what); assert.equal(r.unsupported, true, `${what}：${JSON.stringify(r)}`); assert.equal('off' in r, false, what); };

before(async () => {
  const { start } = await import('../server/index.js');
  // 平常一律假 PTY；只有 AC7.3 端到端那題把 realCodex 打開，讓假 codex（fake-codex.cjs）在真 PTY 裡跑（claude 仍走假 PTY）
  srv = await start({ port: 0, ptySpawn: (file, args, opts) => (realCodex && realSpawn && [file, ...(args || [])].includes(FAKE) ? realSpawn(file, args, opts) : fakePty()) });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  // 插件全開（quota 是 explicit，要明確 true）、啟用 codex、/clear 後自動歸檔
  const r = await post('/api/settings', { agents: { codex: { enabled: true } }, archiveAfterClear: true, plugins: { quota: true, notes: true, knowledge: true, handoff: true, devflow: true, remote: false, feedback: true } });
  assert.equal(r.ok, true);
  assert.equal((await post('/api/agents/detect', { id: 'codex' })).result.ok, true);
});
after(async () => { await srv?.shutdown({ waitPty: true }); });

test('fixtures 進清單：claude 與 codex 對話都在，agent 各自正確', async () => {
  const by = new Map((await get('/api/conversations?fresh=1')).list.map((c) => [c.id, c]));
  assert.deepEqual([CL.id, CX.id, CX2.id].map((id) => by.get(id)?.agent), ['claude', 'codex', 'codex']);
});

test('GET /api/agents 帶 features（不屬於插件的 c 類入口）與標成 claude 專屬的插件', async () => {
  const a = await get('/api/agents');
  assert.deepEqual(a.features, { account: ['claude'], marketplace: ['claude'] });
  assert.deepEqual(a.plugins, { handoff: ['claude'], knowledge: ['claude'], notes: ['claude', 'codex', 'gemini'], quota: ['claude', 'codex'] });
  // 前端同一份資料的判斷（agents-map.js）
  for (const [id, ok] of [['quota', true], ['notes', true], ['handoff', false], ['knowledge', false], ['remote', true], ['feedback', true], ['tabcolor', true], ['grill', true], ['devflow', true]]) {
    assert.equal(web.pluginFits(a, id, 'codex'), ok, `codex × ${id}`);
    assert.equal(web.pluginFits(a, id, 'claude'), true, `claude × ${id}`);
  }
  assert.equal(web.featureFits(a, 'account', 'codex'), false);
  assert.equal(web.featureFits(a, 'account', 'claude'), true);
  assert.equal(web.featureFits(a, 'marketplace', 'codex'), false);
  assert.equal(web.featureFits(a, 'nope', 'codex'), true, '沒宣告的入口＝全部 agent');
  assert.equal(web.featureFits({}, 'account', 'codex'), true, '還沒載入＝不擋');
  assert.equal(web.agentCan(a, 'codex', 'lifecycle.archive'), false);
  assert.equal(web.agentCan(a, 'claude', 'lifecycle.archive'), true);
});

test('AC4.1：codex 分頁呼叫接續與待辦、知識庫、萃取知識、帳號、Claude 端插件安裝的 API 都回 {ok:false, unsupported:true}', async () => {
  const cases = [
    ['GET', '/api/issues'], ['POST', '/api/issues/status'], ['POST', '/api/issues/open'],
    ['GET', '/api/knowledge'], ['GET', '/api/knowledge/related?text=x'], ['POST', `/api/conversations/${CL.id}/harvest`],
    ['GET', '/api/account'], ['POST', '/api/account/test'], ['POST', '/api/account/token'],
    ['POST', '/api/plugins/claude'], ['GET', '/api/plugins/external'], ['POST', '/api/plugins/external'], // Claude 端插件安裝（marketplace）
  ];
  for (const [m, p] of cases) isUnsupported(await call(m, p, m === 'POST' ? {} : null, 'codex'), `${m} ${p}`);
  assert.deepEqual((await get('/api/jobs')).jobs.filter((j) => ['harvest', 'plugin'].includes(j.kind)), [], '沒有開萃取或插件安裝 job');
  const tg = await post('/api/plugins/toggle', { id: 'grill', on: true }, 'codex');
  assert.equal(tg.ok, true, '插件本身的 App 端開關不看分頁 agent');
});

test('AC4.5：同一批 API 在 claude 分頁與沒帶 header 時照常（不回 unsupported）；沒寫 agents 的插件與核心 API 在 codex 分頁照常', async () => {
  for (const ag of ['claude', undefined]) {
    const n = await get(`/api/conversations/${CL.id}/notes`, ag);
    assert.equal(n.ok, true, `notes × ${ag}`);
    const i = await get('/api/issues', ag);
    assert.equal(i.ok, true, `issues × ${ag}`); assert.ok(Array.isArray(i.dirs));
    assert.equal((await get('/api/knowledge/related?text=x', ag)).unsupported, undefined, `knowledge × ${ag}`);
  }
  // 遠端存取關著：codex 分頁照樣回 off（不因 agent 變成 unsupported）；意見回報、對話清單、設定照常
  const rm = await get('/api/remote/status', 'codex');
  assert.equal(rm.off, true); assert.equal(rm.unsupported, undefined);
  for (const p of ['/api/conversations', '/api/settings', '/api/actions', `/api/conversations/${CX.id}/messages`, '/api/search?q=codex'])
    assert.equal((await get(p, 'codex')).ok, true, p);
});

test('AC4.1／AC4.5：帶對話 id 的插件 API 以那筆對話的 agent 為準——claude 分頁對 codex 對話的萃取知識回 unsupported；相關筆記三家都支援', async () => {
  const n = await get(`/api/conversations/${CX.id}/notes`, 'claude'); // 相關筆記支援 codex：照 codex store 的 noteTouches 解析（這筆 rollout 沒有工具呼叫＝空清單）
  assert.equal(n.ok, true, 'notes（claude 分頁、codex 對話）'); assert.deepEqual(n.items, []);
  assert.equal((await post(`/api/conversations/${CX.id}/notes/open`, { path: '/tmp/x.md' }, 'claude')).ok, false, 'notes/open：清單外的路徑照樣拒絕');
  const nn = await get(`/api/conversations/${CXN.id}/notes`, 'codex');
  assert.equal(nn.ok, true); assert.deepEqual(nn.items.map((x) => x.name).sort(), ['README.md', 'plan.md'], 'codex 對話：apply_patch 寫的、cat 讀的都列');
  isUnsupported(await post(`/api/conversations/${CX.id}/harvest`, {}, 'claude'), 'harvest（claude 分頁、codex 對話）');
  isUnsupported(await post(`/api/conversations/${CX.id}/harvest`, {}), 'harvest（沒帶 header、codex 對話）');
  assert.deepEqual((await get('/api/jobs')).jobs.filter((j) => j.kind === 'harvest'), [], '沒有開萃取 job（不會拿 claude 去 fork codex 的存檔）');
  assert.deepEqual(tree(), TREE0);
});

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = [];
  ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
  return { got, ready: new Promise((r) => ws.once('open', r)), send: (m) => ws.send(JSON.stringify(m)), close: () => new Promise((r) => { ws.once('close', r); ws.close(); }) };
}

test('AC7.2：codex 對話的歸檔／還原／刪除 API 回 {ok:false, unsupported:true}，開著的分頁不被關、CODEX_HOME 不動；claude 對話照常歸檔與還原', async () => {
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'cx', cols: 100, rows: 30, sessionId: CX.id });
  const end = Date.now() + 5000;
  let started = null;
  while (!started && Date.now() < end) { started = c.got.find((m) => m.t === 'started' && m.ref === 'cx'); await sleep(30); }
  assert.ok(started, '開了 codex 分頁'); assert.equal(started.term.agent, 'codex'); assert.equal(started.term.sessionId, CX.id);
  for (const ag of ['codex', 'claude', undefined]) {
    for (const op of ['archive', 'restore', 'delete']) {
      const r = await post(`/api/conversations/${CX.id}/${op}`, { force: true }, ag);
      isUnsupported(r, `${op} × ${ag}`); assert.match(r.error, /唯讀/);
    }
  }
  const terms = (await get('/api/conversations')).terms;
  assert.ok(terms.some((t) => t.sessionId === CX.id && t.alive), '分頁還活著（沒有先關分頁再擋）');
  assert.equal(ptys.some((p) => p.killed), false);
  assert.deepEqual(tree(), TREE0, 'CODEX_HOME 下的檔名、大小、mtime 都沒變');
  // claude：照常（正向對照）
  const a = await post(`/api/conversations/${CL.id}/archive`, {}, 'codex'); // 作用中分頁是 codex 也一樣：看的是對話自己的 agent
  assert.equal(a.ok, true, JSON.stringify(a)); assert.equal(fs.existsSync(CL.file), false);
  assert.equal((await post(`/api/conversations/${CL.id}/restore`, {}, 'claude')).ok, true); assert.equal(fs.existsSync(CL.file), true);
  c.send({ t: 'kill', id: started.term.id }); await sleep(100); await c.close();
});

test('AC7.3：archiveAfterClear=true 時 codex 分頁 /clear 重綁（from＝舊 rollout）不搬、不改 CODEX_HOME 任何檔；claude 分頁照舊自動歸檔', async () => {
  assert.equal((await settings.get()).archiveAfterClear, true);
  // 與 server/index.js 同一組相依（真的設定、清單、conversations.archive／lifecycleOk）；只把等待換成記錄，所以每一次嘗試都真的跑過
  const se = await settings.get();
  const findConv = async (id) => (await conv.scanAll({ stores: conv.activeStores(se) })).find((c) => c.id === id) || null;
  const slept = [], looked = [];
  const archiver = createClearArchiver({
    getSettings: () => settings.get(), isLive: () => null, lifecycleOk: conv.lifecycleOk, archive: conv.archive,
    findConv: async (id) => { looked.push(id); return findConv(id); }, sleep: async (ms) => { slept.push(ms); },
  });
  // 1) 終端是 codex（server 傳 t.agent）：不等、不查清單，直接不搬
  assert.equal(await archiver(CX.id, 'codex'), 'readonly');
  assert.deepEqual([slept, looked], [[], []]);
  // 2) 終端 agent 不明（保險）：照常等第一次、查到的對話是 codex → 不搬
  assert.equal(await archiver(CX.id), 'readonly');
  assert.deepEqual(slept, [8000]); assert.deepEqual(looked, [CX.id]);
  assert.deepEqual(tree(), TREE0, 'CODEX_HOME 下的檔名清單（含 session_index.jsonl）與 mtime 都沒變');
  assert.ok(fs.existsSync(CX.file) && fs.existsSync(CX2.file));
  // 3) 正向對照：同一份設定下 claude 的舊對話真的被歸檔
  slept.length = 0;
  assert.equal(await archiver(CL_CLEAR.id, 'claude'), 'archived');
  assert.deepEqual(slept, [8000]);
  assert.equal(fs.existsSync(CL_CLEAR.file), false);
  assert.ok(fs.existsSync(path.join(P.ARCHIVE_CONV_DIR, `${CL_CLEAR.id}.jsonl`)));
  // 4) 設定關掉：claude 也不歸檔（原本的行為）
  await settings.update((d) => { d.archiveAfterClear = false; });
  try { assert.equal(await archiver(CL.id, 'claude'), 'skip'); assert.ok(fs.existsSync(CL.file)); }
  finally { await settings.update((d) => { d.archiveAfterClear = true; }); }
  assert.deepEqual(tree(), TREE0);
});

test('AC7.3（接線）：server 的 rebind 事件把終端的 agent 交給 clear 歸檔（core/cleararchive.js），舊的 onRebind 已移除', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../server/index.js', import.meta.url)), 'utf8');
  assert.match(src, /onRebind\(ev\.from, t\.agent\)/);
  assert.match(src, /const onRebind = createClearArchiver\(\{[^\n]*lifecycleOk[^\n]*\}\)/);
  assert.doesNotMatch(src, /async function onRebind/);
});

test('featureGate：只擋宣告外的 agent；沒帶 header 與 claude 照常；claude 沒啟用時一律擋（R13、D20）', async () => {
  let se = { agents: { claude: { enabled: true }, codex: { enabled: true } } };
  const g = gate.featureGate('account', async () => se);
  const run = (agent) => new Promise((resolve) => g({ headers: agent ? { 'x-cc-agent': agent } : {} }, { json: resolve }, () => resolve('next')));
  assert.equal(await run(), 'next'); assert.equal(await run('claude'), 'next');
  const r = await run('codex');
  assert.deepEqual(r, { ok: false, unsupported: true, error: '「帳號」不支援這個分頁的 agent（codex）' });
  se = { agents: { claude: { enabled: false }, codex: { enabled: true } } };
  for (const ag of [undefined, 'claude', 'codex']) assert.equal((await run(ag)).unsupported, true, `claude 關掉：${ag}`);
  assert.throws(() => gate.featureGate('account'), /getSettings 必填/);
  assert.ok(Object.isFrozen(gate.FEATURES) && Object.isFrozen(gate.FEATURES.account.agents));
});

const PROJ_C = path.join(ROOT, 'work', 'proj-c'); // AC7.3 端到端：codex 新分頁的 cwd
const outOf = (c, id) => c.got.filter((m) => (m.t === 'out' || m.t === 'replay') && m.id === id).map((m) => m.d).join('');
const waitMsg = async (c, fn, ms = 8000, what = '訊息') => { const end = Date.now() + ms; while (Date.now() < end) { const hit = c.got.find(fn); if (hit) return hit; await sleep(30); } throw new Error(`等不到${what}：${JSON.stringify(c.got.slice(-4))}`); };
const files = (t) => t.filter((l) => l.startsWith('f ')); // tree() 裡的檔案列（名稱、大小、mtime）
const names = (t) => t.map((l) => l.split(' ').slice(0, 2).join(' ')); // 只看檔名與資料夾名

test('AC7.3（端到端，真 PTY＋假 codex）：archiveAfterClear=true，codex 分頁 /clear＋送一句 → 重綁 → 歸檔時窗過完，CODEX_HOME 的檔名清單與 mtime（含 session_index.jsonl）不變；同一個 server 裡 claude 分頁 /clear 照舊自動歸檔', { skip: process.platform === 'win32' && '真 PTY＋假 codex（node 腳本）在 Windows 的 conpty 起不來' }, { skip: !realSpawn && 'node-pty 不可用', timeout: 40000 }, async () => {
  assert.equal((await settings.get()).archiveAfterClear, true);
  fs.mkdirSync(PROJ_C, { recursive: true });
  const SI = path.join(CODEX_HOME, 'session_index.jsonl'), si0 = fs.statSync(SI);
  const pre = tree();
  realCodex = true;
  const c = client(); await c.ready;
  try {
    // ── codex：新分頁 → 第一句綁定 → /clear（inject 的位元組：bracketed paste＋250ms＋Enter）→ 下一句 → reason clear 重綁 ──
    c.send({ t: 'start', ref: 'e1', cols: 100, rows: 30, cwd: PROJ_C, agent: 'codex' });
    const st = await waitMsg(c, (m) => m.ref === 'e1', 5000, ' codex 分頁');
    assert.equal(st.t, 'started', st.m); assert.equal(st.term.agent, 'codex');
    const cid = st.term.id;
    await waitMsg(c, () => /FAKE-CODEX/.test(outOf(c, cid)), 5000, '假 codex 啟動');
    c.send({ t: 'in', id: cid, d: '第一句\r' });
    const b1 = await waitMsg(c, (m) => m.t === 'rebind' && m.id === cid, 8000, ' bind');
    assert.equal(b1.reason, 'bind'); assert.equal(b1.from, null);
    await sleep(300); // 假 codex 寫完這一回合
    const oldFile = (await get('/api/conversations?fresh=1')).list.find((x) => x.id === b1.sessionId)?.file;
    assert.ok(oldFile && fs.existsSync(oldFile), '舊 rollout 在清單上');
    const old0 = fs.statSync(oldFile);
    c.send({ t: 'in', id: cid, d: '\x1b[200~/clear\x1b[201~' }); await sleep(250); c.send({ t: 'in', id: cid, d: '\r' });
    await waitMsg(c, () => /CLEARED/.test(outOf(c, cid)), 5000, ' CLEARED');
    c.send({ t: 'in', id: cid, d: '清空後的第一句\r' });
    const b2 = await waitMsg(c, (m) => m.t === 'rebind' && m.id === cid && m.reason === 'clear', 8000, ' clear 重綁');
    assert.equal(b2.from, b1.sessionId); assert.notEqual(b2.sessionId, b1.sessionId);
    // 假 codex 寫完新 rollout 之後的樹當基準（新 rollout、fake-codex-touched 是假 codex 自己寫的，不是 App）
    let base1 = tree();
    for (let i = 0; i < 40; i++) { await sleep(150); const t = tree(); if (JSON.stringify(t) === JSON.stringify(base1)) break; base1 = t; }
    // 改動前就有的檔一個都沒動（session_index.jsonl 在內）；多出來的只有假 codex 的兩份 rollout 與 fake-codex-touched
    for (const l of files(pre)) assert.ok(base1.includes(l), `既有檔沒被動：${l}`);
    const added = names(files(base1)).filter((n) => !names(files(pre)).includes(n)).map((n) => path.basename(n.slice(2)));
    assert.deepEqual(added.sort(), ['fake-codex-touched', path.basename(oldFile), path.basename(base1.find((l) => l.includes(b2.sessionId)).split(' ')[1])].sort());

    // ── claude（對照組，同一個 server、同一份設定）：開舊對話 → /clear → claude 寫出新 jsonl → 重綁 → 8 秒後自動歸檔 ──
    const CE = claudeConv(PROJ_A, 'claude 端到端：/clear 後要被歸檔的');
    assert.ok((await get('/api/conversations?fresh=1')).list.some((x) => x.id === CE.id));
    c.send({ t: 'start', ref: 'e2', cols: 100, rows: 30, sessionId: CE.id });
    const s2 = await waitMsg(c, (m) => m.ref === 'e2', 5000, ' claude 分頁');
    assert.equal(s2.t, 'started', s2.m); assert.equal(s2.term.agent, 'claude');
    const lid = s2.term.id;
    c.send({ t: 'in', id: lid, d: '/clear\r' });
    await sleep(300); // 等 /clear 當下的快照拍好，之後才出現的檔才算新 session
    const NEW = claudeConv(PROJ_A, '（/clear 之後 claude 開的新 session）');
    const r2 = await waitMsg(c, (m) => m.t === 'rebind' && m.id === lid, 6000, ' claude 重綁');
    assert.equal(r2.from, CE.id); assert.equal(r2.sessionId, NEW.id);
    const archived = path.join(P.ARCHIVE_CONV_DIR, `${CE.id}.jsonl`);
    const end = Date.now() + 15000;
    while (!fs.existsSync(archived) && Date.now() < end) await sleep(200);
    assert.ok(fs.existsSync(archived), 'claude 的舊對話被自動歸檔'); assert.equal(fs.existsSync(CE.file), false);

    // claude 的 8 秒時窗已過完，比它更早重綁的 codex 也早就過了：CODEX_HOME 與基準逐字相同
    assert.deepEqual(tree(), base1, 'CODEX_HOME 的檔名清單、大小、mtime 都沒變（含 session_index.jsonl）');
    const old1 = fs.statSync(oldFile);
    assert.deepEqual([old1.size, old1.mtimeMs], [old0.size, old0.mtimeMs], '舊 rollout 沒被搬也沒被改寫');
    const si1 = fs.statSync(SI); assert.deepEqual([si1.size, si1.mtimeMs], [si0.size, si0.mtimeMs]);
    assert.deepEqual(fs.readdirSync(path.join(CODEX_HOME, 'archived_sessions')), []);
    const left = (await get('/api/conversations?fresh=1')).list.find((x) => x.id === b1.sessionId);
    assert.equal(left?.agent, 'codex'); assert.equal(left?.state, 'recent', 'codex 舊對話仍在最近（沒進工作台的歸檔）');
    assert.equal(fs.existsSync(path.join(P.ARCHIVE_CONV_DIR, `${b1.sessionId}.jsonl`)), false);
    c.send({ t: 'kill', id: lid });
    c.send({ t: 'kill', id: cid });
    await waitMsg(c, (m) => m.t === 'term-closed' && m.id === cid, 5000, ' codex 分頁關閉').catch(() => {});
  } finally { realCodex = false; await c.close(); }
});

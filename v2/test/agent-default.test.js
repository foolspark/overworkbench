// T-002 S10（#112，spec R13 前半、D17、D18、附錄 B2）：預設 agent（defaultAgentOf）與 LEGACY_AGENT 分開、claude 進啟用規則。
// AC9.1（只用 claude 零差異）、AC9.2（預設 agent）、AC9.3（缺 agent 的記錄＝claude）、AC9.4（/api/settings 不變式的預設 agent 部分）、
// AC9.5（零啟用，背景工作以外）。畫面上還不能關 claude（#117），這裡直接寫設定檔／settings store。
// 全部用拋棄式 CC_HOME／CODEX_HOME／HOME；claude 指到不存在的路徑、codex 是 fake-codex.cjs、PTY 是假的（只記 spawn，不執行任何東西）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-agentdef-'));
const UH = path.join(ROOT, 'home'), CC = path.join(ROOT, 'cc'), CODEX_HOME = path.join(ROOT, 'codex-home');
const PROJ = path.join(ROOT, 'work', 'proj');
for (const d of [UH, CODEX_HOME, PROJ, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE_CODEX; // 設了就不掃 PATH
process.env.CC_GEMINI_BIN = path.join(ROOT, 'bin', 'gemini');
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_CODEX_')) delete process.env[k];

// 一筆 claude 的舊對話（清單快取裡的記錄沒有 agent 欄位時也要當 claude，AC9.3）
const CL_ID = '11211211-0000-4000-8000-000000000001';
const CL_DIR = path.join(CC, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
fs.mkdirSync(CL_DIR, { recursive: true });
fs.writeFileSync(path.join(CL_DIR, CL_ID + '.jsonl'), [
  { type: 'user', cwd: PROJ, sessionId: CL_ID, timestamp: '2026-11-18T01:00:00.000Z', message: { role: 'user', content: '舊的 claude 對話' } },
  { type: 'assistant', cwd: PROJ, sessionId: CL_ID, timestamp: '2026-11-18T01:00:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

// AC9.5 的 Given：設定檔裡三個 agent 都 enabled:false（手改設定檔；畫面還關不掉 claude）
const SETTINGS_FILE = path.join(CC, 'cc-client', 'v2-settings.json');
fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, pluginBase: 'full', agents: { claude: { enabled: false }, codex: { enabled: false }, gemini: { enabled: false } } }));

const agents = await import('../core/agents/index.js');
const { pickAgent, resumeAgent } = await import('../core/agents/launchable.js');
const conv = await import('../core/conversations.js');
const { settings } = await import('../core/settings.js');
const web = await import('../web/js/agents-map.js');
const { agentInfo } = await import('../server/routes/agents.js');

const spawned = [];
const fakePty = (bin, args) => { spawned.push({ bin, args }); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; };
let srv, port, base, H;
const get = (p, h = {}) => fetch(base + p, { headers: { ...H, ...h } }).then((r) => r.json());
const post = (p, body) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body || {}) }).then((r) => r.json());
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 8000) => new Promise((resolve, reject) => { const hit = got.find(fn); if (hit) return resolve(hit); waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}
// 直接改設定（＝手改設定檔；不經 /api/settings 的不變式）
const setAgents = (on, extra = {}) => settings.update((d) => { for (const [id, v] of Object.entries(on)) d.agents[id] = { ...d.agents[id], enabled: v }; Object.assign(d, extra); });
const se = (on, def = 'claude') => ({ defaultAgent: def, agents: Object.fromEntries(Object.entries(on).map(([id, v]) => [id, { enabled: v }])) });

before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty }); // 零啟用的設定檔：伺服器照常起來（AC9.5）
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown({ waitPty: true }); fs.rmSync(ROOT, { recursive: true, force: true }); });

// ── 純規則：伺服器與前端同一套（逐格比）──────────────────────────────────────────────
const CASES = [
  se({ claude: true }), se({ claude: true, codex: true }), se({ claude: true, codex: true }, 'codex'), se({ claude: true }, 'codex'),
  se({ claude: false, codex: true }), se({ claude: false, codex: true }, 'codex'), se({ claude: false, codex: true, gemini: true }, 'gemini'),
  se({ claude: false, codex: false, gemini: false }), se({ codex: true }, 'nope'), { agents: {} }, { defaultAgent: 'codex', agents: Object.create({ codex: { enabled: true } }) },
];
test('defaultAgentOf：settings.defaultAgent（已啟用）→ 第一個啟用的（ADAPTERS 順序）→ null；前端 agents-map.js 逐格相同', () => {
  assert.equal(agents.defaultAgentOf(se({ claude: true })), 'claude');
  assert.equal(agents.defaultAgentOf(se({ claude: true }, 'codex')), 'claude', 'defaultAgent 沒啟用 → 第一個啟用的');
  assert.equal(agents.defaultAgentOf(se({ claude: false, codex: true }, 'claude')), 'codex', 'claude 關掉 → codex');
  assert.equal(agents.defaultAgentOf(se({ claude: false, codex: true, gemini: true }, 'gemini')), 'gemini');
  assert.equal(agents.defaultAgentOf(se({ claude: false, codex: false, gemini: false })), null, '零啟用＝null');
  assert.equal(agents.defaultAgentOf(null), null);
  assert.equal(agents.defaultAgentOf({ agents: Object.create({ claude: { enabled: true } }) }), null, '原型上的鍵不算');
  assert.equal(agents.defaultAgentOf({ agents: { foo: { enabled: true } }, defaultAgent: 'foo' }), null, '沒有 adapter 的 id 不算');
  const info = agentInfo({ se: null });
  for (const s of CASES) {
    assert.equal(web.defaultAgentOf(info, s), agents.defaultAgentOf(s), JSON.stringify(s));
    assert.deepEqual(web.enabledAgents(info, s), agents.enabledIds(s), JSON.stringify(s));
    assert.equal(web.newConvAgent(info, s), agents.defaultAgentOf(s), '新對話框預設＝預設 agent');
    assert.equal(web.noAgentEnabled(info, s), agents.enabledIds(s).length === 0);
  }
  assert.equal(web.NO_AGENT_TEXT, agents.NO_AGENT_TEXT, '前後端同一句');
  assert.equal(web.LEGACY_AGENT, agents.LEGACY_AGENT);
  // 前端還沒載入（S 的初值）：當作只有 claude，與改動前相同（不發多餘的 bus 'agent'、x-cc-agent 照舊是 claude）
  assert.equal(web.defaultAgentOf({ default: 'claude', list: [] }, {}), 'claude');
  assert.equal(web.defaultAgentOf(info, {}), 'claude', '設定還沒回來');
  assert.equal(web.noAgentEnabled({ default: 'claude', list: [] }, { agents: {} }), false, '/api/agents 還沒回來不算零啟用');
});

test('AC9.3（LEGACY）：缺 agent 的記錄一律當 claude，不跟著 defaultAgent:codex 走；claude 關掉時 resume 給可讀錯誤', () => {
  const old = { id: CL_ID, state: 'recent' }; // 清單快取裡沒有 agent 欄位的舊記錄
  const cx = se({ claude: true, codex: true }, 'codex');
  assert.equal(agents.defaultAgentOf(cx), 'codex');
  assert.equal(conv.storeOf(old), agents.get('claude').store);
  assert.equal(conv.lifecycleOk(old), true, 'claude 的對話可以歸檔（codex 的不行）');
  assert.equal(resumeAgent(old, cx), 'claude');
  assert.throws(() => resumeAgent(old, se({ claude: false, codex: true }, 'codex')), /Claude Code 未啟用/);
  assert.throws(() => resumeAgent({ agent: 'codex' }, se({ claude: true, codex: false })), /Codex CLI 未啟用/, '其他 agent 同一條規則');
  assert.throws(() => resumeAgent({ agent: 'nope' }, cx), /未知的 agent：nope/);
  // 前端：exitNotice、resumeBlockedText、badgeFor 也當 claude（info.default 是 codex 也一樣）
  const info = { ...agentInfo({ se: cx }) };
  assert.equal(info.default, 'codex');
  assert.equal(web.exitNotice(info, undefined, 0), web.exitNotice(info, 'claude', 0));
  assert.match(web.resumeBlockedText(info, {}), /^Claude Code /);
  assert.deepEqual(web.badgeFor(info, cx, undefined), web.badgeFor(info, cx, 'claude'));
  assert.notDeepEqual(web.badgeFor(info, cx, undefined), web.badgeFor(info, cx, 'codex'));
  // TermManager：終端沒記 agent＝claude
  assert.equal(agents.get(), null, 'get() 沒有預設參數');
});

test('pickAgent：零啟用時不帶 agent 拋 NO_AGENT_TEXT；claude 也要啟用才能明確選', () => {
  assert.throws(() => pickAgent(undefined, se({ claude: false, codex: false, gemini: false })), new RegExp(agents.NO_AGENT_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.throws(() => pickAgent('claude', se({ claude: false, codex: true })), /Claude Code 還沒啟用/);
  assert.equal(pickAgent(undefined, se({ claude: false, codex: true }, 'claude')), 'codex');
});

test('settleAgentSwitch（D18）：只拒絕「有 → 零」；只移這次被關掉的那個預設 agent；零啟用時存別的設定照常', () => {
  const S = (on, def) => se(on, def);
  const run = (before, patchOn, def) => { const after = structuredClone(before); for (const [id, v] of Object.entries(patchOn)) after.agents[id] = { enabled: v }; if (def) after.defaultAgent = def; return [agents.settleAgentSwitch(before, after), after]; };
  assert.deepEqual(run(S({ claude: false, codex: true }, 'codex'), { codex: false }), [agents.LAST_AGENT_TEXT, S({ claude: false, codex: false }, 'codex')]);
  assert.equal(run(S({ claude: true, codex: true }, 'claude'), { claude: false })[1].defaultAgent, 'codex', '關掉預設 agent → 第一個仍啟用的');
  assert.equal(run(S({ claude: true, codex: true, gemini: true }, 'gemini'), { gemini: false })[1].defaultAgent, 'claude');
  assert.equal(run(S({ claude: true, codex: true }, 'claude'), { codex: false })[1].defaultAgent, 'claude', '關的不是預設 agent：不動');
  assert.equal(run(S({ claude: true, codex: false }, 'codex'), {})[1].defaultAgent, 'codex', '本來就指到沒啟用的：不在這裡修（AC9.1：defaultAgent 不變）');
  assert.deepEqual(run(S({ claude: false, codex: false }), {}), [null, S({ claude: false, codex: false })], '已經是零啟用：不擋');
  assert.equal(run(S({ claude: false, codex: false }), { codex: true })[0], null, '從零打開一個');
});

// ── 端到端：真 server＋假 PTY ──────────────────────────────────────────────────
test('AC9.5（零啟用）：伺服器起來；/api/agents default:null；WS start 不帶 agent 回可讀錯誤、不 spawn；/api/actions 是空的', async () => {
  const s = (await get('/api/settings')).settings;
  assert.deepEqual(agents.enabledIds(s), [], '設定檔讀進來仍是零啟用（normalize 不改值）');
  assert.equal((await get('/api/agents')).default, null);
  const a = await get('/api/actions');
  assert.equal(a.ok, true); assert.equal(a.agent, null); assert.deepEqual(a.list, []); assert.deepEqual(a.pins, []); assert.equal(a.tui, null);
  assert.ok(Array.isArray(a.custom), '自訂動作照列（設定 → 動作仍可編輯）');
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'z1', cwd: PROJ, cols: 80, rows: 24 });
  const e = await c.next((m) => m.ref === 'z1');
  assert.equal(e.t, 'error'); assert.equal(e.m, agents.NO_AGENT_TEXT);
  c.send({ t: 'start', ref: 'z2', cwd: PROJ, agent: 'claude', cols: 80, rows: 24 });
  assert.match((await c.next((m) => m.ref === 'z2')).m, /Claude Code 還沒啟用/);
  await c.close();
  assert.equal(spawned.length, 0, '不 spawn');
  assert.deepEqual((await get('/api/conversations?fresh=1')).list.filter((x) => x.agent === 'claude'), [], 'claude 沒啟用：不掃 claude 的存檔');
  assert.equal((await post('/api/settings', { theme: 'dark' })).ok, true, '零啟用時存不相干的設定照常');
});

test('AC9.1（基準）：只啟用 claude → 預設 agent＝claude、WS start 不帶 agent 開 claude、/api/actions 不帶 header＝claude 那份', async () => {
  await setAgents({ claude: true }); // 回到既有使用者的設定（claude 啟用、defaultAgent 沒改）
  assert.equal((await get('/api/settings')).settings.defaultAgent, 'claude');
  assert.equal((await get('/api/agents')).default, 'claude');
  const plain = await get('/api/actions');
  assert.equal(plain.agent, 'claude');
  assert.deepEqual(await get('/api/actions', { 'x-cc-agent': 'claude' }), plain, '不帶 header 與帶 claude 相同（零差異）');
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'b1', cwd: PROJ, cols: 80, rows: 24 });
  const st = await c.next((m) => m.ref === 'b1');
  assert.equal(st.t, 'started'); assert.equal(st.term.agent, 'claude');
  assert.equal(spawned.at(-1).bin, process.env.CC_CLAUDE_BIN);
  c.send({ t: 'kill', id: st.term.id });
  await c.close();
});

test('AC9.2（預設 agent）：claude 關、codex 開、defaultAgent:codex → WS start 不帶 agent 開 codex；/api/actions 不帶 header 屬於 codex；/api/agents default:codex', async () => {
  await setAgents({ claude: false, codex: true }, { defaultAgent: 'codex' });
  assert.equal((await post('/api/agents/detect', { id: 'codex' })).result.ok, true); // 開分頁只用快取的偵測結果
  assert.equal((await get('/api/agents')).default, 'codex');
  const a = await get('/api/actions');
  assert.equal(a.agent, 'codex');
  assert.deepEqual(a.pins, agents.get('codex').catalog.defaultPins.filter((x) => a.list.some((y) => y.id === x)), 'pins 是 codex 的');
  assert.ok(a.list.some((x) => x.id.startsWith('x-')) && !a.list.some((x) => x.id.startsWith('b-mode')), '目錄是 codex 的');
  const n = spawned.length;
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'd1', cwd: PROJ, cols: 80, rows: 24 });
  const st = await c.next((m) => m.ref === 'd1');
  assert.equal(st.t, 'started', JSON.stringify(st)); assert.equal(st.term.agent, 'codex');
  assert.equal(spawned.length, n + 1); assert.equal(spawned.at(-1).bin, FAKE_CODEX);
  c.send({ t: 'kill', id: st.term.id });
  // 同樣的設定、defaultAgent 還是 claude（指到沒啟用的）：第一個啟用的＝codex
  await setAgents({}, { defaultAgent: 'claude' });
  assert.equal((await get('/api/agents')).default, 'codex');
  c.send({ t: 'start', ref: 'd2', cwd: PROJ, cols: 80, rows: 24 });
  const st2 = await c.next((m) => m.ref === 'd2');
  assert.equal(st2.term.agent, 'codex');
  c.send({ t: 'kill', id: st2.term.id });
  await c.close();
});

test('AC9.3（e2e）：claude 關掉後 resume 舊的 claude 對話 → 「Claude Code 未啟用」、不 spawn', async () => {
  // 經 /api/settings 打開：storeWatch.sync 監看 claude 的 projects/（有監看時快照信任 10 秒，下面「快照還留著那筆」才穩定）
  // 「接續與待辦」先關掉：它是 claude 專屬插件，開著的話關 claude 會讓它跟著變成關（#115）並重掃清單，那筆就不在快照裡了
  await settings.update((d) => { d.plugins = { ...d.plugins, handoff: false }; });
  assert.equal((await post('/api/settings', { agents: { claude: { enabled: true }, codex: { enabled: true } }, defaultAgent: 'codex' })).ok, true);
  const list = (await get('/api/conversations?fresh=1')).list;
  assert.equal(list.find((x) => x.id === CL_ID)?.agent, 'claude', '清單有那筆 claude 對話');
  const n = spawned.length;
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'r1', sessionId: CL_ID, cols: 80, rows: 24 });
  const ok = await c.next((m) => m.ref === 'r1');
  assert.equal(ok.t, 'started'); assert.equal(ok.term.agent, 'claude', 'defaultAgent:codex 不影響 resume');
  c.send({ t: 'kill', id: ok.term.id });
  await c.next((m) => m.t === 'term-closed' && m.id === ok.term.id);
  // 只改設定、不 touch 清單快照（快照 10 秒內還留著那筆）：resolveStart 走到 resumeAgent 的檢查
  await setAgents({ claude: false });
  c.send({ t: 'start', ref: 'r2', sessionId: CL_ID, cols: 80, rows: 24 });
  const e = await c.next((m) => m.ref === 'r2');
  assert.equal(e.t, 'error'); assert.match(e.m, /Claude Code 未啟用/);
  assert.equal(spawned.length, n + 1, '關掉之後沒有再 spawn');
  await c.close();
});

test('AC9.4（不變式）：只啟用 codex 時關 codex → 拒絕、設定檔逐位元組不變；claude＋codex、預設 claude 時關 claude → 同一次存檔 defaultAgent 變 codex', async () => {
  await setAgents({ claude: false, codex: true, gemini: false }, { defaultAgent: 'codex' });
  const bytes = fs.readFileSync(SETTINGS_FILE);
  const r = await post('/api/settings', { agents: { codex: { enabled: false } } });
  assert.deepEqual(r, { ok: false, error: '至少要啟用一個 agent' });
  assert.deepEqual(fs.readFileSync(SETTINGS_FILE), bytes, '設定檔不變');
  assert.equal((await get('/api/settings')).settings.agents.codex.enabled, true, '記憶體也不變');
  await setAgents({ claude: true, codex: true }, { defaultAgent: 'claude' });
  const r2 = await post('/api/settings', { agents: { claude: { enabled: false } } });
  assert.equal(r2.ok, true); assert.equal(r2.settings.defaultAgent, 'codex', '回應帶新設定'); assert.equal(r2.settings.agents.claude.enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')).defaultAgent, 'codex', '同一次存檔寫進檔案');
  // 關的不是預設 agent：defaultAgent 不動
  await setAgents({ claude: true, codex: true }, { defaultAgent: 'claude' });
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: false } } })).settings.defaultAgent, 'claude');
  // 不相干的存檔不修 defaultAgent（指到沒啟用的也不改，AC9.1）
  await setAgents({}, { defaultAgent: 'codex' });
  assert.equal((await post('/api/settings', { theme: 'dark' })).settings.defaultAgent, 'codex');
});

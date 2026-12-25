// T-002 #116（S13，spec R14、D22、D23）：背景工作由誰跑（pickRunner＋能力退路）、用哪個模型（tier → agents[id].toolModel／fastModel）、
// 做不到時入口隱藏與 API unsupported、backgroundAgent 跟著「關掉時移轉」。AC9.4（背景部分）、AC9.5（背景部分）、AC10.2、AC10.7、AC10.10。
// 退路用「注入的 adapters」（正式 registry 的 codex runner 是 #118、gemini 是 #119，各自的測試另驗）（純函式，id 照 spec 的 codex／gemini 寫字面標籤）
// 與「測試裡註冊的假 agent」（agents.register，端到端走 runBackground）驗。零差異（只用 claude）由 bg-runner.test.js 的改動前快照守，這裡不重錄。
// 拋棄式 CC_HOME／HOME；claude 是測試寫的假指令（只記 argv），不碰使用者的 claude。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bgpick-'));
const UH = path.join(ROOT, 'home'), CC = path.join(ROOT, 'cc'), BIN = path.join(ROOT, 'bin'), LOG = path.join(ROOT, 'claude-calls.jsonl');
for (const d of [UH, BIN, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CODEX_BIN = path.join(BIN, 'missing-codex');
process.env.CC_GEMINI_BIN = path.join(BIN, 'missing-gemini');
// 假 claude（純文字版與結構化版共用）：每次被叫就記一行 argv，回一個 result
const FAKE = path.join(BIN, 'claude.cjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '假的回覆' }) + '\\n'));
`, { mode: 0o755 });
process.env.CC_CLAUDE_BIN = FAKE;
process.env.SP_CLAUDE_BIN = FAKE;
const PLUGINS = Object.fromEntries(['vibe', 'themes', 'spec', 'grill', 'devflow', 'knowledge', 'notes', 'feedback'].map((k) => [k, true]));
const SETTINGS_FILE = path.join(CC, 'cc-client', 'v2-settings.json');
fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, pluginBase: 'full', plugins: PLUGINS }));

const { BG_JOBS, pickRunner, modelFor, runBackground, bgFits, bgAgentOf, noteLabel, noteResult, BG_UNSUPPORTED_TEXT } = await import('../core/bgjobs.js');
const agents = await import('../core/agents/index.js');
const { normalizeSettings, withLegacySettings, settings } = await import('../core/settings.js');
const front = await import('../web/js/agents-map.js');
after(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

// ── 注入的 adapters：label 與 supports 照 spec（R14：codex＝text＋schema native＋readonly＋stream；gemini＝text＋web＋readonly＋stream＋schema prompt）──
const run = async () => ({ text: '' });
const CLAUDE = agents.get('claude');
const CODEX = { id: 'codex', label: 'Codex CLI', runner: { supports: { text: true, web: false, repoWrite: false, claudeSession: false, readonly: true, stream: true, schema: 'native', system: 'prompt' }, run } };
const GEMINI = { id: 'gemini', label: 'Gemini CLI', runner: { supports: { text: true, web: true, repoWrite: false, claudeSession: false, readonly: true, stream: true, schema: 'prompt', system: 'prompt' }, run } };
const NORUN = { id: 'norun', label: 'No Runner' }; // 啟用了但沒有 runner
const ADS = [CLAUDE, CODEX, GEMINI, NORUN];
const se = (on, extra = {}) => normalizeSettings({ agents: Object.fromEntries(ADS.map((a) => [a.id, { enabled: on.includes(a.id) }])), ...extra });
const pick = (job, s) => { const p = pickRunner(job, s, ADS); return p && { agent: p.agent, note: p.note }; };
const JOBS = Object.keys(BG_JOBS);

test('只啟用 claude、沒動過背景設定：10 項都由 claude 跑、不標「改由」', () => {
  const s = normalizeSettings({});
  assert.equal(s.backgroundAgent, 'claude');
  for (const id of JOBS) assert.deepEqual(pick(id, s), { agent: 'claude', note: null }, id);
  for (const id of JOBS) assert.equal(pickRunner(id, s).runner, CLAUDE.runner, '正式 registry：claude 的 runner');
});

test('AC10.7：backgroundAgent=gemini、claude 啟用 → 整理 commit（repo-write）改用 claude 並標明；claude 關閉 → unsupported', () => {
  const s = se(['claude', 'gemini'], { backgroundAgent: 'gemini' });
  assert.deepEqual(pick('reorganize', s), { agent: 'claude', note: '由 Claude Code 執行（Gemini CLI 不支援這項）' });
  assert.deepEqual(pick('aitheme', s), { agent: 'gemini', note: null }, 'gemini 做得到的照選定的');
  assert.deepEqual(pick('spec', s), { agent: 'gemini', note: null }, "schema:'prompt' 算做得到（D22）");
  assert.equal(pick('reorganize', se(['gemini'], { backgroundAgent: 'gemini' })), null, 'claude 關閉：沒有人做得到');
});

test('AC10.7：backgroundAgent=codex、claude 關閉、gemini 啟用 → AI 配色（web）改用 gemini；claude 啟用時依 ADAPTERS 順序先選 claude', () => {
  assert.deepEqual(pick('aitheme', se(['codex', 'gemini'], { backgroundAgent: 'codex' })), { agent: 'gemini', note: '由 Gemini CLI 執行（Codex CLI 不支援這項）' });
  assert.deepEqual(pick('aitheme', se(['claude', 'codex', 'gemini'], { backgroundAgent: 'codex' })), { agent: 'claude', note: '由 Claude Code 執行（Codex CLI 不支援這項）' });
  assert.deepEqual(pick('title', se(['claude', 'codex', 'gemini'], { backgroundAgent: 'codex' })), { agent: 'codex', note: null });
});

test('AC10.10：萃取知識（claude-session）claude 啟用＝照舊 claude、不標「改由」；claude 關閉＝unsupported', () => {
  assert.deepEqual(pick('harvest', se(['claude', 'codex'], { backgroundAgent: 'codex' })), { agent: 'claude', note: null });
  assert.equal(pick('harvest', se(['codex', 'gemini'], { backgroundAgent: 'codex' })), null);
});

test('AC9.5（背景部分）：零啟用、或啟用的 agent 都沒有 runner → 10 項全部 unsupported', () => {
  for (const s of [se([]), se(['norun'], { backgroundAgent: 'norun', defaultAgent: 'norun' })]) for (const id of JOBS) assert.equal(pick(id, s), null, id);
  assert.equal(pickRunner('nope', normalizeSettings({})), null, '不認得的工作');
});

test('D22 有效背景 agent：backgroundAgent（啟用且有 runner）→ 預設 agent → 第一個；沒有 runner 的不算', () => {
  assert.equal(pick('title', se(['claude', 'codex'], { backgroundAgent: 'gemini', defaultAgent: 'codex' })).agent, 'codex', 'backgroundAgent 沒啟用 → 預設 agent');
  assert.equal(pick('title', se(['claude', 'codex', 'norun'], { backgroundAgent: 'norun', defaultAgent: 'norun' })).agent, 'claude', '沒有 runner → 預設 agent 也沒有 → 第一個');
  assert.equal(pick('title', se(['claude', 'norun'], { backgroundAgent: 'norun' })).note, null, '有效 agent 本來就不是選的那個時不標「改由」（不是能力問題）');
});

test('前端 agents-map.js 的 bgPick／bgFits 與伺服器逐格相同；還沒載入＝當作只有 claude', () => {
  const info = { list: ADS.map((a) => ({ id: a.id, label: a.label, caps: {}, ...(a.runner ? { runner: { ...a.runner.supports } } : {}) })), bgJobs: Object.fromEntries(Object.values(BG_JOBS).map((j) => [j.id, [...j.needs]])) };
  const ons = [[], ['claude'], ['codex'], ['gemini'], ['norun'], ['claude', 'codex'], ['codex', 'gemini'], ['claude', 'gemini'], ['claude', 'codex', 'gemini', 'norun']];
  let n = 0;
  for (const on of ons) for (const backgroundAgent of ['claude', 'codex', 'gemini', 'norun']) for (const defaultAgent of ['claude', 'gemini']) {
    const s = se(on, { backgroundAgent, defaultAgent });
    assert.equal(front.bgAgentOf(info, s), bgAgentOf(s, ADS), `bgAgentOf ${on}/${backgroundAgent}/${defaultAgent}`);
    for (const id of JOBS) { const b = pickRunner(id, s, ADS), f = front.bgPick(info, s, id); assert.deepEqual(f, b && { agent: b.agent, from: b.from, note: b.note }, `${on}/${backgroundAgent}/${defaultAgent}/${id}`); n++; }
  }
  assert.ok(n > 500);
  for (const a of ADS) for (const j of Object.values(BG_JOBS)) assert.equal(front.bgFits(j.needs, a.runner?.supports), bgFits(j.needs, a.runner?.supports));
  assert.equal(front.BG_UNSUPPORTED_TEXT, BG_UNSUPPORTED_TEXT);
  assert.deepEqual(front.bgPick({ list: [] }, {}, 'reorganize'), { agent: 'claude', from: null, note: null }, '/api/agents 還沒回');
  assert.deepEqual(front.bgPick({ list: info.list }, se([]), 'reorganize'), { agent: 'claude', from: null, note: null }, '舊 server 沒有 bgJobs');
  assert.deepEqual(front.bgAgents(info, se(['claude', 'codex', 'norun'])), ['claude', 'codex'], '設定頁「執行」的選項：啟用且有 runner');
  assert.deepEqual(front.bgGaps(info, se(['codex', 'gemini'], { backgroundAgent: 'codex' })), { moved: [['AI 配色', 'gemini']], none: ['整理 commit', '萃取知識'] });
  assert.deepEqual(front.bgGaps(info, normalizeSettings({})), { moved: [], none: [] });
});

test('AC9.5（背景部分）自動命名：沒有 runner 做得到就不開 job（不報錯）；claude 啟用時開 autoname job、genTitle 帶 tier:main', async () => {
  const { startAutoTitle } = await import('../core/autotitle.js');
  const started = [], gens = [];
  const jobs = { start: (meta, fn) => { started.push(meta); return Promise.resolve().then(() => fn({ signal: null })).catch(() => {}), meta; } };
  const conv = { id: 'x1', agent: 'codex', title: '' }, meta = { get: async () => ({ title: '已有' }) };
  const gen = async (ex, o) => { gens.push(o); return '標題'; };
  // 啟用的只有沒有 runner 的 agent（測試註冊；codex 有 runner 之後〔#118〕不能再拿它當「沒有 runner」）
  const offNone = agents.register({ id: 'bgnone', label: 'No Runner', caps: {}, launch() { throw new Error('不開分頁'); } });
  try {
    for (const s of [se([]), normalizeSettings({ agents: { claude: { enabled: false }, bgnone: { enabled: true } }, backgroundAgent: 'bgnone' })]) {
      assert.equal(startAutoTitle({ se: s, jobs, conv, excerpt: '使用者：嗨', changed() {}, gen, meta }), null);
    }
  } finally { offNone(); }
  assert.equal(started.length, 0, '一個 job 都沒開');
  assert.ok(startAutoTitle({ se: normalizeSettings({}), jobs, conv, excerpt: '使用者：嗨', changed() {}, gen, meta }));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(started.map((m) => [m.kind, m.label]), [['autoname', 'AI 命名：x1']], '只用 claude：標籤與改動前相同');
  assert.equal(gens[0].tier, 'main');
});

test('自動命名開關：預設開；autoTitle:false 時不開 job、回 null（手動 AI 命名不受影響）', async () => {
  const { startAutoTitle } = await import('../core/autotitle.js');
  assert.equal(normalizeSettings({}).autoTitle, true, '沒寫過＝開（行為與改動前相同）');
  assert.equal(normalizeSettings({ autoTitle: false }).autoTitle, false);
  const started = [];
  const jobs = { start: (meta) => { started.push(meta); return meta; } };
  const conv = { id: 'x2', agent: 'codex', title: '' };
  assert.equal(startAutoTitle({ se: normalizeSettings({ autoTitle: false }), jobs, conv, excerpt: '使用者：嗨', changed() {} }), null);
  assert.equal(started.length, 0, '關掉時一個 job 都沒開');
});

test('noteLabel／noteResult：沒有退路時原樣（只用 claude 逐字不變），有退路時標籤接「 · note」、物件結果多 note', () => {
  assert.equal(noteLabel('AI 配色：海洋', null), 'AI 配色：海洋');
  assert.equal(noteLabel('AI 配色：海洋', '由 A 執行（B 不支援這項）'), 'AI 配色：海洋 · 由 A 執行（B 不支援這項）');
  const r = { title: 'x' };
  assert.equal(noteResult(r, null), r);
  assert.deepEqual(noteResult(r, 'n'), { title: 'x', note: 'n' });
  assert.equal(noteResult('文字', 'n'), '文字'); assert.deepEqual(noteResult(['a'], 'n'), ['a']);
});

test('D23 模型：fast／main 取執行那個 agent 的 fastModel／toolModel（default＝不帶），自動命名 tier:main；caller 在 claude 收字面值、其他 agent 對到兩級', () => {
  const s = normalizeSettings({ agents: { codex: { enabled: true, toolModel: 'gpt-5.1', fastModel: 'gpt-5-mini' } } });
  assert.equal(modelFor('title', 'claude', s), 'haiku', '右鍵命名＝fast（與改動前的 haiku 相同）');
  assert.equal(modelFor('title', 'claude', s, { tier: 'main' }), 'sonnet', '自動命名＝main（與改動前的 toolModel 預設相同）');
  assert.equal(modelFor('enrich', 'claude', s), 'haiku');
  for (const id of ['visualize', 'aitheme', 'reorganize', 'harvest']) assert.equal(modelFor(id, 'claude', s), 'sonnet', id);
  assert.equal(modelFor('visualize', 'claude', s, { model: 'opus' }), 'sonnet', 'fast／main 不看呼叫端帶的 model');
  assert.equal(modelFor('visualize', 'claude', normalizeSettings({ toolModel: 'default' })), undefined, "'default'＝不帶 --model");
  assert.equal(modelFor('feedback', 'claude', s, { model: 'sonnet' }), 'sonnet', 'caller：claude 收字面值');
  assert.equal(modelFor('spec', 'claude', s, { model: 'default' }), 'default', "caller：'default' 照舊交給 runner 處理");
  assert.equal(modelFor('spec', 'claude', s, { tier: 'fast', model: 'opus' }), 'opus', 'caller 不吃 tier 覆寫');
  assert.equal(modelFor('vibe', 'codex', s, { model: 'haiku' }), 'gpt-5-mini', '其他 agent：haiku → fastModel');
  assert.equal(modelFor('vibe', 'codex', s, { model: 'sonnet' }), 'gpt-5.1', '其他 agent：其餘 → toolModel');
  assert.equal(modelFor('title', 'codex', s), 'gpt-5-mini');
  assert.equal(modelFor('title', 'gemini', s), undefined, "gemini 預設 'default'＝CLI 預設");
  assert.equal(modelFor('title', 'grok', s), undefined, '設定裡沒有的 agent');
});

test('AC10.2 遷移：舊設定 toolModel:opus → agents.claude.toolModel=opus、fastModel=haiku、backgroundAgent=claude；落檔鏡射回 toolModel', () => {
  const s = normalizeSettings({ toolModel: 'opus' });
  assert.equal(s.agents.claude.toolModel, 'opus'); assert.equal(s.agents.claude.fastModel, 'haiku'); assert.equal(s.backgroundAgent, 'claude');
  assert.equal('toolModel' in s, false, '記憶體沒有舊鍵');
  assert.equal(withLegacySettings(s).toolModel, 'opus', '落檔鏡射');
  assert.equal(normalizeSettings({ toolModel: 'opus', agents: { claude: { toolModel: 'haiku' } } }).agents.claude.toolModel, 'haiku', '新位置優先');
  assert.equal(normalizeSettings({ toolModel: '--evil' }).agents.claude.toolModel, 'sonnet', '壞值不收（會進 argv）');
  assert.deepEqual([s.agents.codex.toolModel, s.agents.codex.fastModel, s.agents.gemini.toolModel], ['default', 'default', 'default'], 'claude 的舊值不搬給別的 agent');
  assert.equal(normalizeSettings({ backgroundAgent: 'Bad Id' }).backgroundAgent, 'claude');
  assert.equal(normalizeSettings({ backgroundAgent: 'codex' }).backgroundAgent, 'codex');
  const once = normalizeSettings({ toolModel: 'opus', backgroundAgent: 'codex' });
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(withLegacySettings(once)))), once, '存檔再讀回不變');
});

test('AC9.4（背景部分）：claude、codex 都啟用、defaultAgent／backgroundAgent 都是 claude，關 claude → 同一次兩者都變 codex', () => {
  const before = normalizeSettings({ agents: { codex: { enabled: true } } });
  const after = structuredClone(before); after.agents.claude.enabled = false;
  assert.equal(agents.settleAgentSwitch(before, after), null);
  assert.equal(after.defaultAgent, 'codex'); assert.equal(after.backgroundAgent, 'codex');
  const b2 = normalizeSettings({ agents: { codex: { enabled: true } }, backgroundAgent: 'codex' }), a2 = structuredClone(b2); a2.agents.claude.enabled = false;
  agents.settleAgentSwitch(b2, a2); assert.equal(a2.backgroundAgent, 'codex', '不相干的不動');
});

test('runBackground：走 registry 挑 runner（測試註冊的假 agent）、模型取它自己的設定；做不到 → 拒絕（UNSUPPORTED）、不呼叫任何 runner', async () => {
  const calls = [];
  const off = agents.register({ id: 'bgfake', label: '假 runner', caps: {}, launch() { throw new Error('不開分頁'); }, runner: { supports: { text: true }, run: async (o) => { calls.push(o); return { text: '假的' }; } } });
  try {
    const s = normalizeSettings({ agents: { claude: { enabled: false }, bgfake: { enabled: true, fastModel: 'tiny', toolModel: 'big' } }, backgroundAgent: 'bgfake' });
    assert.deepEqual(await runBackground('title', { prompt: 'p' }, { settings: s }), { text: '假的' });
    assert.equal(calls[0].model, 'tiny');
    await runBackground('title', { prompt: 'p', tier: 'main' }, { settings: s });
    assert.equal(calls[1].model, 'big'); assert.equal('tier' in calls[1], false, 'tier 不往下傳');
    await assert.rejects(runBackground('reorganize', { prompt: 'p' }, { settings: s }), (e) => e.code === 'UNSUPPORTED' && e.unsupported === true && e.message === BG_UNSUPPORTED_TEXT);
    await assert.rejects(runBackground('title', { prompt: 'p' }, { settings: normalizeSettings({ agents: { claude: { enabled: false } } }) }), (e) => e.code === 'UNSUPPORTED');
    assert.equal(calls.length, 2);
  } finally { off(); }
  assert.deepEqual(agents.list().map((a) => a.id), ['claude', 'codex', 'gemini'], '正式 registry 拿不到測試 runner');
  assert.equal(agents.get('bgfake'), null, '測試 runner 已移除');
});

// ── 端到端：真 server、HTTP 路由 ─────────────────────────────────────────────
let srv, base, H;
const post = async (p, body = {}) => (await fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
const claudeCalls = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((a) => a.includes('-p')); } catch { return []; } };
const ID = '11611611-0000-4000-8000-000000000001';
// 10 項背景工作的入口（附錄 B1）；沒有對應資料的也要先回 unsupported（閘門先於其他檢查）
const TRIGGERS = [
  ['title', () => post(`/api/conversations/${ID}/autotitle`)],
  ['enrich', () => post('/api/knowledge/enrich')],
  ['feedback', () => post('/api/feedback/draft', { text: '按鈕沒反應', type: 'bug' })],
  ['vibe', () => post('/api/vibe', { text: '做一個待辦清單' })],
  ['visualize', () => post(`/api/conversations/${ID}/notes/visualize`, { path: '/tmp/x.md' })],
  ['aitheme', () => post('/api/themes/ai', { keyword: '海洋', apply: false })],
  ['reorganize', () => post('/api/git/reorganize', { dir: '/home/user/proj' })],
  ['harvest', () => post(`/api/conversations/${ID}/harvest`)],
  ['spec', () => post('/api/spec/runs', { raw: '要匯出 csv', project: '' })],
  ['grill', () => post('/api/grill/runs', { topic: '要不要匯出 csv' })],
];
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); });

test('AC9.5／AC10.7／AC10.10 端到端：claude 關閉（只剩沒有 runner 的 agent）→ 10 項入口的 API 全部 { ok:false, unsupported:true }，假 claude 一次都沒被叫；/api/agents 帶前端要的資料', async () => {
  // 「啟用了但沒有 runner」用測試註冊的 agent（codex 有 runner 之後〔#118〕不能再拿它當這個角色）
  const offNone = agents.register({ id: 'bgnone', label: 'No Runner', caps: {}, launch() { throw new Error('不開分頁'); } });
  try {
    let r = await post('/api/settings', { agents: { bgnone: { enabled: true } } });
    assert.equal(r.ok, true);
    r = await post('/api/settings', { agents: { claude: { enabled: false } } });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.settings.backgroundAgent, 'bgnone', 'AC9.4：backgroundAgent 跟著移轉');
    assert.equal(r.settings.defaultAgent, 'bgnone');
    const before = claudeCalls().length;
    // 屬於宣告了 agents 的插件的入口（knowledge：enrich、harvest；notes：visualize——notes 宣告三家）在宣告的 agent 都沒啟用時先被 apiGate 的 declGate 擋下（#115，D20）：同樣是 unsupported，訊息是「需要啟用」
    const { needsEnabled } = await import('../core/agents/gate.js');
    const { get: pluginOf } = await import('../core/plugins.js');
    const VIA_PLUGIN = { enrich: 'knowledge', harvest: 'knowledge', visualize: 'notes' };
    for (const [id, fire] of TRIGGERS) assert.deepEqual(await fire(), VIA_PLUGIN[id] ? needsEnabled(pluginOf(VIA_PLUGIN[id]).name, pluginOf(VIA_PLUGIN[id]).agents) : { ok: false, unsupported: true, error: BG_UNSUPPORTED_TEXT }, id);
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(claudeCalls().length - before, 0, 'claude 關閉後沒有任何背景工作 spawn claude');
    const info = await (await fetch(base + '/api/agents', { headers: H })).json();
    assert.deepEqual(info.list.find((a) => a.id === 'claude').runner, { ...CLAUDE.runner.supports });
    assert.equal('runner' in info.list.find((a) => a.id === 'bgnone'), false, '沒有 runner 的 adapter 沒有這個鍵');
    assert.deepEqual(info.bgJobs.reorganize, ['repo-write']);
    for (const id of JOBS) assert.equal(front.bgPick(info, r.settings, id), null, '前端同一份資料算出來：入口全部隱藏');
    r = await post('/api/settings', { agents: { claude: { enabled: true } } });
    assert.equal(r.settings.backgroundAgent, 'bgnone', '再開 claude：不改回（只在關掉時移轉）');
    for (const id of JOBS) assert.equal(front.bgPick(info, r.settings, id)?.agent, 'claude', 'bgnone 沒有 runner → 有效背景 agent 退到 claude');
  } finally {
    await post('/api/settings', { agents: { claude: { enabled: true }, bgnone: { enabled: false } }, backgroundAgent: 'claude' });
    offNone();
  }
});

test('AC10.7 端到端：backgroundAgent 是只做得到 text 的假 runner → Vibe 要 schema 改由 claude 跑（T-007 D13）；AI 配色改由 claude 跑、job 標籤寫「由 Claude Code 執行（… 不支援這項）」', { skip: process.platform === 'win32' ? '假 claude 用 shebang 直接執行' : false }, async () => {
  const seen = [];
  const off = agents.register({ id: 'bgtext', label: '純文字 runner', caps: {}, launch() { throw new Error('不開分頁'); }, runner: { supports: { text: true }, run: async (o) => { seen.push(o); return { text: '假 runner 的需求簡報' }; } } });
  try {
    let r = await post('/api/settings', { agents: { claude: { enabled: true }, bgtext: { enabled: true, fastModel: 'tiny' } }, backgroundAgent: 'bgtext' });
    assert.equal(r.ok, true, r.error); assert.equal(r.settings.backgroundAgent, 'bgtext');
    const before = claudeCalls().length;
    // T-007 D13：vibe 改成結構化輸出（needs 多了 schema），只做得到 text 的 bgtext 不能再跑它 → 改由 claude 的結構化版跑；
    // 這支假 claude 只回一段文字（沒有 structured_output），所以照舊回「不是預期的 JSON」（D23：不改用純文字重試）
    r = await post('/api/vibe', { text: '做一個待辦清單', model: 'haiku' });
    assert.equal(r.ok, false); assert.match(r.error, /不是預期的 JSON/);
    assert.equal(seen.length, 0, 'vibe 不交給 bgtext');
    await until(() => claudeCalls().length > before, 5000, '改由 claude 跑 vibe');
    const va = claudeCalls().at(-1);
    assert.ok(va.includes('--json-schema'), 'claude 的結構化版');
    assert.equal(va[va.indexOf('--model') + 1], 'haiku', '執行者是 claude：caller 的 haiku 照字面帶');
    const before2 = claudeCalls().length;
    r = await post('/api/themes/ai', { keyword: '海洋', apply: false });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.job.label, 'AI 配色：海洋 · 由 Claude Code 執行（純文字 runner 不支援這項）');
    await until(() => claudeCalls().length > before2, 5000, '改由 claude 跑 AI 配色');
    const argv = claudeCalls().at(-1);
    assert.ok(argv.includes('--allowed-tools=WebSearch,WebFetch'), 'claude 的 AI 配色旗標');
    assert.equal(argv[argv.indexOf('--model') + 1], 'sonnet', '模型＝執行者 claude 的 toolModel，不是 bgtext 的');
    r = await post('/api/grill/runs', { topic: '要不要匯出 csv' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.note, '由 Claude Code 執行（純文字 runner 不支援這項）', '不是 job 的入口：回應帶 note（前端 toast）');
    assert.equal(seen.length, 0, '一次問完需要 schema 等，不交給 bgtext');
  } finally {
    off();
    await post('/api/settings', { backgroundAgent: 'claude' });
  }
});

async function until(cond, ms, what) {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error('等不到' + what); await new Promise((r) => setTimeout(r, 30)); }
}

// ── T-014 S1：指定只用某一家（交叉審查的第二家），不退路 ─────────────────
test('AC4.1 指定只用某一家', async () => {
  const calls = [];
  const rec = (id) => ({ ...(id === 'gemini' ? GEMINI : CODEX), runner: { ...(id === 'gemini' ? GEMINI : CODEX).runner, run: async (o) => { calls.push({ id, model: o.model, env: !!o.env }); return { text: 'ok', data: { a: 1 } }; } } });
  const ads = [CLAUDE, rec('codex'), rec('gemini'), NORUN];
  const s = se(['claude', 'gemini'], { agents: { claude: { enabled: true }, gemini: { enabled: true, toolModel: 'gemini-pro-x', fastModel: 'gemini-flash-x' } } });
  const r = await runBackground('spec', { prompt: 'p', model: 'opus' }, { only: 'gemini', settings: s, adapters: ads });
  assert.deepEqual(r.data, { a: 1 });
  assert.deepEqual(calls.map((c) => [c.id, c.model]), [['gemini', 'gemini-pro-x']], '用 gemini 的 runner 與 toolModel');
});

test('AC4.2 指定的那家不能跑時不退路', async () => {
  let ran = 0;
  const g = { ...GEMINI, runner: { ...GEMINI.runner, run: async () => { ran++; return { text: '' }; } } };
  const weak = { ...g, runner: { ...g.runner, supports: { ...g.runner.supports, schema: false } } };
  const off = se(['claude']);
  await assert.rejects(runBackground('spec', { prompt: 'p' }, { only: 'gemini', settings: off, adapters: [CLAUDE, g] }), { code: 'UNSUPPORTED' });
  await assert.rejects(runBackground('spec', { prompt: 'p' }, { only: 'gemini', settings: se(['claude', 'gemini']), adapters: [CLAUDE, weak] }), { code: 'UNSUPPORTED' });
  assert.equal(ran, 0, '不 spawn');
});

// ── T-014 S6：交叉審查的候選（前端 agents-map.js）─────────────────────
const crossInfo = (ads) => ({ list: ads.map((a) => ({ id: a.id, label: a.label, caps: {}, ...(a.runner ? { runner: { ...a.runner.supports } } : {}) })), bgJobs: Object.fromEntries(Object.values(BG_JOBS).map((j) => [j.id, [...j.needs]])) });
test('AC1.1 兩家都能跑 spec 時列出另一家當候選', () => {
  assert.deepEqual(front.crossCandidates(crossInfo(ADS), se(['claude', 'gemini']), 'claude'), ['gemini']);
});
test('AC1.2 只有一家做得到 spec 時沒有候選', () => {
  assert.deepEqual(front.crossCandidates(crossInfo(ADS), se(['claude']), 'claude'), []);
  const weak = { id: 'weak', label: 'Weak', runner: { supports: { ...GEMINI.runner.supports, schema: false }, run } };
  assert.deepEqual(front.crossCandidates(crossInfo([CLAUDE, weak]), normalizeSettings({ agents: { claude: { enabled: true }, weak: { enabled: true } } }), 'claude'), []);
});

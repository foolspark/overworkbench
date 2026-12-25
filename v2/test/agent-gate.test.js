// T-002 #80：c 類功能的 agent 閘門（manifest／動作的 agents 欄位、x-cc-agent header、unsupported 回應、前端 agentCan）。
// 假 agent（'fake'）只存在這個測試裡：閘門不查 registry，所以只要一個 header 值與一份假 caps，正式 registry 不必開注入點。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-agentgate-'));
const UH = path.join(ROOT, 'home');
fs.mkdirSync(UH, { recursive: true });
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：任何真的去跑 claude 的路徑都會失敗，不會碰到使用者的 claude

const plugins = await import('../core/plugins.js');
const gate = await import('../core/agents/gate.js');
const agents = await import('../core/agents/index.js');
const web = await import('../web/js/agents-map.js');
const { agentInfo } = await import('../server/routes/agents.js');
const { BG_JOBS } = await import('../core/bgjobs.js');
const { allActions } = await import('../core/actions.js');
const { start } = await import('../server/index.js');

// 測試專用的 manifest：一包標 claude 專屬、一包沒寫 agents、一包寫空陣列（＝沒寫）
const PROOT = path.join(ROOT, 'plugins');
const mk = (id, extra) => { fs.mkdirSync(path.join(PROOT, id), { recursive: true }); fs.writeFileSync(path.join(PROOT, id, 'plugin.json'), JSON.stringify({ id, name: id, api: [`^/api/${id}(/|$)`], ...extra })); };
mk('onlyclaude', { agents: ['claude'] });
mk('anyagent', {});
mk('emptyagents', { agents: [] });
const FAKE = Object.freeze({ id: 'fake', caps: Object.freeze({ model: false, effort: false, contextWindow: 'none', lifecycle: Object.freeze({ archive: false }), skillsDir: false }) });

let srv = null;
after(async () => { if (srv) await srv.shutdown(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const gateWith = (se, ms = plugins.list(PROOT)) => {
  const g = plugins.apiGate(async () => se, { plugins: ms });
  // headers 用 express 的 req.get 介面，也測一次只有 headers 物件的形狀
  return (url, agent, { express = true } = {}) => new Promise((resolve) => {
    const headers = agent === undefined ? {} : { 'x-cc-agent': agent };
    const req = express ? { originalUrl: url, get: (k) => headers[k.toLowerCase()] } : { originalUrl: url, headers };
    g(req, { json: (b) => resolve(b) }, () => resolve('next'));
  });
};

// 正式插件裡標成 Claude 專屬（c 類，spec R5／附錄 A3）的白名單（#86）；其餘（remote、feedback、tabcolor、grill…）兩邊照常、不寫 agents
const CLAUDE_ONLY = ['handoff', 'knowledge'];
// 宣告了 agents、但不只 claude 的正式插件：相關筆記三家都支援（各家 store 的 noteTouches）
const DECLARED = { notes: ['claude', 'codex', 'gemini'], quota: ['claude', 'codex'] }; // quota：codex 讀 rollout 的 rate_limits（gemini 沒有）
test('manifest：agents 只在有寫非空陣列時出現；正式插件只有白名單裡的標成 claude 專屬（#86）', () => {
  const ms = Object.fromEntries(plugins.list(PROOT).map((m) => [m.id, m]));
  assert.deepEqual(ms.onlyclaude.agents, ['claude']);
  assert.equal('agents' in ms.anyagent, false);
  assert.equal('agents' in ms.emptyagents, false, '空陣列＝沒寫');
  for (const m of plugins.list()) {
    if (CLAUDE_ONLY.includes(m.id)) assert.deepEqual(m.agents, ['claude'], `${m.id} 是 Claude 專屬`);
    else if (DECLARED[m.id]) assert.deepEqual(m.agents, DECLARED[m.id], m.id);
    else assert.equal('agents' in m, false, `${m.id} 不專屬任何 agent，不寫 agents`);
  }
  assert.deepEqual(plugins.list().filter((m) => m.agents).map((m) => m.id).sort(), [...CLAUDE_ONLY, ...Object.keys(DECLARED)].sort());
});

test('apiGate：manifest 標 agents:[claude] 的插件，假 agent 分頁回 {ok:false, unsupported:true}；沒寫 agents 的照常', async () => {
  const call = gateWith({ plugins: {}, pluginBase: 'full', agents: { claude: { enabled: true } } });
  const r = await call('/api/onlyclaude/x', 'fake');
  assert.equal(r.ok, false); assert.equal(r.unsupported, true); assert.equal('off' in r, false); assert.match(r.error, /onlyclaude/);
  assert.equal((await call('/api/onlyclaude/x', 'fake', { express: false })).unsupported, true, '只有 headers 物件的 req 也認得');
  assert.equal(await call('/api/onlyclaude/x', 'claude'), 'next', 'claude 分頁照常');
  assert.equal(await call('/api/onlyclaude/x'), 'next', '沒帶 header＝不做 agent 判斷（全域面板、背景呼叫）');
  assert.equal(await call('/api/onlyclaude/x', 'Bad Agent!'), 'next', '格式不合法＝當沒帶');
  for (const a of [undefined, 'claude', 'fake']) {
    assert.equal(await call('/api/anyagent/x', a), 'next', `沒寫 agents：${a}`);
    assert.equal(await call('/api/emptyagents', a), 'next', `空陣列：${a}`);
  }
  assert.equal(await call('/api/settings', 'fake'), 'next', '不屬於任何插件的 API 不受影響');
});

test('apiGate：插件關著時先回 off（與改動前逐字相同），不會變成 unsupported', async () => {
  const call = gateWith({ plugins: { onlyclaude: false, anyagent: false }, pluginBase: 'full', agents: { claude: { enabled: true } } });
  const before = { ok: false, off: true, error: '「onlyclaude」插件未啟用（設定 → 插件）' };
  for (const a of [undefined, 'claude', 'fake']) assert.deepEqual(await call('/api/onlyclaude/x', a), before, String(a));
  assert.deepEqual(await call('/api/anyagent', 'fake'), { ok: false, off: true, error: '「anyagent」插件未啟用（設定 → 插件）' });
});

test('apiGate 預設用正式插件清單：claude 分頁與不帶 header 相同；codex 分頁對開著的 claude 專屬插件回 unsupported，關著的照舊回 off（#86）', async () => {
  const se = { plugins: { knowledge: false, notes: true, quota: true, remote: true }, pluginBase: 'full', agents: { claude: { enabled: true } } };
  const g = plugins.apiGate(async () => se);
  const call = (url, agent) => new Promise((resolve) => g({ originalUrl: url, headers: agent ? { 'x-cc-agent': agent } : {} }, { json: (b) => resolve(b) }, () => resolve('next')));
  const urls = ['/api/knowledge/related?text=x', '/api/conversations/abc/harvest', '/api/conversations/abc/notes/open', '/api/quota', '/api/quota/refresh', '/api/remote/peers', '/api/feedback/draft', '/api/settings'];
  for (const url of urls) assert.deepEqual(await call(url, 'claude'), await call(url), `claude × ${url}`);
  assert.equal(await call('/api/conversations/abc/notes/open', 'codex'), 'next', '相關筆記三家都支援：codex 分頁照常');
  for (const url of ['/api/quota', '/api/quota/refresh']) {
    assert.equal(await call(url, 'codex'), 'next', `${url}：codex 讀自己的 rollout，照常`);
    const r = await call(url, 'gemini');
    assert.equal(r.ok, false, url); assert.equal(r.unsupported, true, url); assert.match(r.error, /gemini/);
  }
  assert.deepEqual(await call('/api/knowledge/related?text=x', 'codex'), await call('/api/knowledge/related?text=x'), '插件關著：先回 off，不因 agent 變成 unsupported');
  for (const url of ['/api/remote/peers', '/api/feedback/draft', '/api/settings']) assert.deepEqual(await call(url, 'codex'), await call(url), `沒寫 agents：${url}`);
});

test('activeOn(se, m, agent)：省略 agent 與改動前相同；給了 agent 再看 manifest', () => {
  const ms = Object.fromEntries(plugins.list(PROOT).map((m) => [m.id, m]));
  const se = { plugins: {}, pluginBase: 'full', agents: { claude: { enabled: true } } };
  assert.equal(plugins.activeOn(se, ms.onlyclaude), true);
  assert.equal(plugins.activeOn(se, ms.onlyclaude, 'claude'), true);
  assert.equal(plugins.activeOn(se, ms.onlyclaude, 'fake'), false);
  assert.equal(plugins.activeOn(se, ms.anyagent, 'fake'), true);
  assert.equal(plugins.activeOn({ plugins: { onlyclaude: false }, pluginBase: 'full', agents: { claude: { enabled: true } } }, ms.onlyclaude, 'claude'), false, '關著的照樣關');
  const remote = plugins.get('remote');
  assert.equal(plugins.activeOn(se, remote, 'fake'), false, 'explicit 規則照舊：沒明確打開就是關');
  assert.equal(plugins.activeOn({ plugins: { remote: true } }, remote, 'fake'), true);
});

test('declOn（#115，D20／AC9.7）：伺服器（gate.js）與前端（agents-map.js）逐格相同；沒宣告＝真、宣告了要清單上有啟用的、有 agent 時 agent 要在清單上', () => {
  const decls = [undefined, null, {}, { agents: [] }, { agents: null }, { agents: 'claude' }, { agents: ['claude'] }, { agents: ['codex'] }, { agents: ['claude', 'codex'] }];
  const ses = [{ agents: { claude: { enabled: true } } }, { agents: { claude: { enabled: false }, codex: { enabled: true } } }, { agents: { claude: { enabled: true }, codex: { enabled: true } } },
    { agents: { claude: { enabled: false }, codex: { enabled: false } } }, { agents: Object.create({ claude: { enabled: true } }) }, { agents: { claude: { enabled: 'yes' } } }];
  for (const d of decls) for (const a of [null, undefined, 'claude', 'codex', 'fake']) for (const se of ses) assert.equal(web.declOn(d, a, se), gate.declOn(d, a, se), `${JSON.stringify(d)} × ${a} × ${JSON.stringify(se)}`);
  const off = ses[1];
  assert.equal(gate.declOn({ agents: ['claude'] }, null, off), false, '沒帶 header 也擋（D20）');
  assert.equal(gate.declOn({ agents: ['claude'] }, 'claude', off), false, 'claude 分頁（停用後還開著的）也擋');
  assert.equal(gate.declOn({ agents: ['claude'] }, null, ses[0]), true);
  assert.equal(gate.declOn({}, 'codex', off), true, '沒宣告＝全部');
  assert.equal(gate.declOn({ agents: ['claude'] }, null, null), false, '伺服器沒有設定＝fail-closed');
  assert.equal(web.declOn({ agents: ['claude'] }, null, {}), true, '前端設定還沒載入＝當作只有 claude（開機那一刻不閃）');
  // 前端的 pluginFits／featureFits 帶設定時也看 declOn（store.js 的 pluginOn／featureOn 經它們）
  const info = { list: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex CLI' }], plugins: { quota: ['claude'] }, features: { account: ['claude'] } };
  assert.equal(web.pluginFits(info, 'quota', null, off), false); assert.equal(web.pluginFits(info, 'quota', null, ses[0]), true);
  assert.equal(web.featureFits(info, 'account', null, off), false); assert.equal(web.featureFits(info, 'account', 'claude', ses[0]), true);
  assert.equal(web.pluginFits(info, 'devflow', 'codex', off), true);
  assert.equal(web.needsAgentText(info, { agents: ['claude'] }, off), '需要啟用 Claude Code');
  assert.equal(web.needsAgentText(info, { agents: ['claude'] }, ses[0]), '');
  assert.equal(web.needsAgentText(info, {}, off), '');
});

test('agentOf：只認合法的 id，其餘回 null', () => {
  const of = (v) => gate.agentOf({ headers: v === undefined ? {} : { 'x-cc-agent': v } });
  assert.equal(of('claude'), 'claude'); assert.equal(of('fake'), 'fake'); assert.equal(of('codex-2'), 'codex-2');
  for (const v of [undefined, '', 'Claude', '1x', 'a b', 'x'.repeat(40), '../x']) assert.equal(of(v), null, String(v));
  assert.equal(gate.agentOf(null), null);
});

test('agentFits：伺服器（core/agents/gate.js）與前端（web/js/agents-map.js）同一條規則', () => {
  const decls = [undefined, null, {}, { agents: null }, { agents: [] }, { agents: ['claude'] }, { agents: ['fake'] }, { agents: ['claude', 'fake'] }, { agents: 'claude' }];
  for (const d of decls) for (const a of [undefined, null, 'claude', 'fake', 'codex']) assert.equal(web.agentFits(d, a), gate.agentFits(d, a), `${JSON.stringify(d)} × ${a}`);
  assert.equal(gate.agentFits({ agents: ['claude'] }, 'fake'), false);
  assert.equal(gate.agentFits({ agents: ['claude'] }, null), true);
});

test('前端 agentCan：caps 路徑、枚舉 none 算不能、不認得的 agent／欄位一律 false', () => {
  const info = { default: 'claude', list: [...agentInfo().list, FAKE], plugins: { onlyclaude: ['claude'] } };
  for (const cap of ['model', 'effort', 'lifecycle.archive', 'skillsDir', 'contextWindow', 'preassignSessionId', 'sessionFileOn']) assert.equal(web.agentCan(info, 'claude', cap), true, cap);
  assert.equal(web.agentCan(info, 'claude', 'store.mayVanish'), false, 'false 就是 false');
  for (const cap of ['model', 'lifecycle.archive', 'skillsDir', 'contextWindow']) assert.equal(web.agentCan(info, 'fake', cap), false, `fake ${cap}`);
  for (const cap of ['nope', 'lifecycle.nope', 'lifecycle', '', 'model.x']) assert.equal(web.agentCan(info, 'claude', cap), false, `不認得的欄位 ${cap}`);
  assert.equal(web.agentCan(info, 'grok', 'model'), false, '不認得的 agent'); // gemini 已由 #87 註冊，改用還沒有的 id
  assert.equal(web.agentCan(info, 'codex', 'model'), true, 'codex 已註冊（#81）'); assert.equal(web.agentCan(info, 'codex', 'lifecycle.archive'), false);
  assert.equal(web.agentCan(null, 'claude', 'model'), false, '還沒載入');
  assert.equal(web.pluginFits(info, 'onlyclaude', 'fake'), false);
  assert.equal(web.pluginFits(info, 'onlyclaude', 'claude'), true);
  assert.equal(web.pluginFits(info, 'quota', 'fake'), true, '沒宣告的插件＝全部 agent');
  assert.equal(web.pluginFits({}, 'onlyclaude', 'fake'), true, '還沒載入＝不擋（與改動前相同）');
});

const authOut = (id) => ({ methods: agents.get(id).auth.methods.map(({ id: m, label, short }) => ({ id: m, label, short })) });
test('agentInfo：只有能力表、顯示名稱與有宣告的插件；假 agent 只在注入時出現，正式清單是 claude＋codex（#81）＋gemini（#87）', () => {
  const real = agentInfo({ se: { agents: { claude: { enabled: true } } } });
  const cx = agents.get('codex'), gm = agents.get('gemini');
  assert.deepEqual(real, { default: 'claude', list: [{ id: 'claude', label: 'Claude Code', caps: agents.get('claude').caps, badge: { ...agents.get('claude').badge }, runner: { ...agents.get('claude').runner.supports }, auth: authOut('claude') }, { id: 'codex', label: 'Codex CLI', caps: cx.caps, efforts: [...cx.efforts], badge: { ...cx.badge }, runner: { ...cx.runner.supports }, auth: authOut('codex') }, { id: 'gemini', label: 'Gemini CLI', caps: gm.caps, badge: { ...gm.badge }, runner: { ...gm.runner.supports }, auth: authOut('gemini') }], plugins: Object.fromEntries([...CLAUDE_ONLY.map((id) => [id, ['claude']]), ...Object.entries(DECLARED)].sort(([a], [b]) => a.localeCompare(b))), features: { account: ['claude'], marketplace: ['claude'] }, bgJobs: Object.fromEntries(Object.values(BG_JOBS).map((j) => [j.id, [...j.needs]])) }); // runner、bgJobs：#116；codex 的 runner：#118；auth（只有分段的 id／label／short，變數名不送前端）：#121
  assert.deepEqual(JSON.parse(JSON.stringify(real.list[0].caps)), real.list[0].caps, '可序列化');
  const injected = agentInfo({ registry: { list: () => [agents.get('claude'), FAKE] }, plugins: plugins.list(PROOT) });
  assert.deepEqual(injected.list.map((a) => a.id), ['claude', 'fake']);
  assert.deepEqual(injected.plugins, { onlyclaude: ['claude'] });
  assert.deepEqual(agentInfo({ features: { x: { name: 'x', agents: ['fake'] } } }).features, { x: ['fake'] }, 'features 可注入');
  assert.deepEqual(agents.list().map((a) => a.id), ['claude', 'codex', 'gemini'], '注入不影響正式 registry');
});

test('allActions(agent)：目前沒有動作宣告 agents，claude 的清單與不帶時相同；沒有 adapter 的 agent 沒有目錄與 Skills（#79）', async () => {
  const base = await allActions();
  assert.deepEqual(await allActions('claude'), base);
  // #79 起清單＝該 agent 的 ActionCatalog＋App 動作＋自訂＋Skills：假 agent 沒註冊＝沒有目錄（b-*「對話」動作）、caps 不明＝沒有 Skills
  const fake = await allActions('fake'), catalog = new Set(agents.get('claude').catalog.actions.map((a) => a.id));
  assert.deepEqual(fake.list, base.list.filter((a) => !catalog.has(a.id) && !a.skill));
  assert.equal(fake.agent, 'fake');
  assert.deepEqual(fake.pins, [], '沒有 adapter＝沒有 defaultPins，也沒存過');
});

test('allActions(agent)：屬於插件的動作繼承那包 manifest 的 agents（knowledge 標成 claude 專屬，#86：它的動作在 codex 分頁不列）', async () => {
  assert.deepEqual(plugins.get('knowledge').agents, ['claude']);
  const { settings } = await import('../core/settings.js');
  await settings.update((d) => { d.plugins = { ...d.plugins, knowledge: true, handoff: true, devflow: true }; }); // 全新 CC_HOME 是 minimal：先打開這幾包
  const ids = async (ag) => (await allActions(ag)).list.map((a) => a.id);
  for (const id of ['b-kb-extract', 'b-resume-handoff', 'b-compact', 'b-review']) assert.ok((await ids('claude')).includes(id), id);
  assert.deepEqual(await ids(), await ids('claude'), '沒帶 agent＝預設 agent（claude）的清單');
  for (const ag of ['codex', 'fake']) {
    const list = await ids(ag);
    assert.ok(!list.includes('b-kb-extract'), `${ag}：萃取技術知識（knowledge）不列`);
    for (const id of ['b-explain', 'b-wrap', 'b-test']) assert.ok(list.includes(id), `${ag}：不專屬的 App 動作照常：${id}`);
  }
});

test('#92：「依接續繼續」自己的 agents:[] 蓋過 handoff 的 claude 專屬（所有 agent 都列）；devflow 的 b-review 自己標 claude 專屬，同包其他動作照常', async () => {
  const { settings } = await import('../core/settings.js');
  await settings.update((d) => { d.plugins = { ...d.plugins, handoff: true, devflow: true }; });
  const ids = async (ag) => (await allActions(ag)).list.map((a) => a.id);
  // handoff 插件本身仍是 claude 專屬：manifest、API 閘門、前端卡片判斷都不變
  assert.deepEqual(plugins.get('handoff').agents, ['claude']);
  const seNow = await settings.get();
  assert.deepEqual(plugins.agentGate('handoff', 'codex', seNow), gate.unsupported(plugins.get('handoff').name, 'codex'), 'handoff 的 API（/api/issues*）在 codex 分頁 unsupported');
  assert.equal(plugins.agentGate('handoff', 'claude', seNow), null);
  const info = agentInfo();
  assert.equal(web.pluginFits(info, 'handoff', 'codex'), false, '資訊欄接續卡片／待辦（pluginFitsAgent）在 codex 分頁照樣藏');
  assert.equal(web.pluginFits(info, 'handoff', 'claude'), true);
  // devflow 不標 agents（不在 CLAUDE_ONLY 白名單）：只有 b-review 自己標
  assert.equal('agents' in plugins.get('devflow'), false);
  for (const ag of ['claude', 'codex', 'fake']) assert.ok((await ids(ag)).includes('b-resume-handoff'), `${ag}：依接續繼續要列`);
  assert.ok((await ids('claude')).includes('b-review'), 'claude：審查目前變更要列');
  for (const ag of ['codex', 'fake']) {
    const list = await ids(ag);
    assert.ok(!list.includes('b-review'), `${ag}：b-review（/code-review）不列`);
    for (const id of ['b-wrap', 'b-test']) assert.ok(list.includes(id), `${ag}：devflow 的 ${id} 照常`);
  }
  // 覆寫只取代 agents 的判斷，插件開關照舊：handoff 關掉 → 所有 agent 都不列
  await settings.update((d) => { d.plugins = { ...d.plugins, handoff: false, devflow: false }; });
  for (const ag of ['claude', 'codex']) {
    const list = await ids(ag);
    assert.ok(!list.includes('b-resume-handoff'), `${ag}：handoff 關閉時不列`);
    assert.ok(!list.includes('b-review'), `${ag}：devflow 關閉時不列`);
  }
  await settings.update((d) => { d.plugins = { ...d.plugins, handoff: true, devflow: true }; });
});

function req(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, headers, agent: false }, (res) => { let b = ''; res.setEncoding('utf8'); res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) })); });
    r.on('error', reject); r.end();
  });
}

test('端到端：GET /api/agents 經 token 閘門；帶 x-cc-agent 的請求與不帶時回應相同（零差異）', async () => {
  const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  srv = await start({ port: 0, ptySpawn: fakePty });
  const port = Number(new URL(srv.url).port), T = { 'x-cc-token': srv.token };
  assert.equal((await req(port, '/api/agents')).status, 403, '沒 token 照舊 403');
  const a = await req(port, '/api/agents', T);
  const { settings } = await import('../core/settings.js');
  assert.deepEqual(a.body, { ok: true, ...agentInfo({ se: await settings.get() }) });
  assert.equal(a.body.default, 'claude', '只啟用 claude：預設 agent＝claude（R13，defaultAgentOf）');
  for (const p of ['/api/actions', '/api/plugins', '/api/settings']) {
    const plain = await req(port, p, T);
    // /api/actions 對沒有 adapter 的 agent 本來就不同（沒有目錄，#79），只比 claude
    for (const ag of p === '/api/actions' ? ['claude'] : ['claude', 'fake']) assert.deepEqual((await req(port, p, { ...T, 'x-cc-agent': ag })).body, plain.body, `${p} × ${ag}`);
  }
});

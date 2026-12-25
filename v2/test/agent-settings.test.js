// T-002 #79：每個 agent 的設定（settings.agents）、ActionCatalog、state.pinsByAgent 遷移。
// 零差異的基準：agent-actions.snap.json 是改程式前（commit 3bc111b）用同一份情境錄的 allActions() 結果；
// 刻意改變動作清單時才重錄：CC_SNAPSHOT_UPDATE=1 node --test --test-name-pattern=基準 v2/test/agent-settings.test.js
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-agentset-'));
const UH = path.join(ROOT, 'home');
fs.mkdirSync(UH, { recursive: true });
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude

const SNAP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'agent-actions.snap.json');
const P = await import('../core/paths.js');
const { settings, state } = await import('../core/settings.js');
const { allActions } = await import('../core/actions.js');

after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

// 每個情境：舊格式的設定檔與狀態檔（直接寫到磁碟，Store 清掉記憶體快取後重讀＝模擬「啟動」）
const writeRaw = (se, st) => {
  fs.mkdirSync(P.DATA_DIR, { recursive: true });
  for (const [f, v] of [[P.SETTINGS_FILE, se], [P.STATE_FILE, st]]) {
    for (const x of [f, f + '.bak']) fs.rmSync(x, { force: true });
    if (v) fs.writeFileSync(f, JSON.stringify(v));
  }
  settings.data = null; state.data = null;
};
const USER = [
  { id: 'u-1', name: '建置', text: 'npm run build', group: '我的', desc: '', submit: true },
  { id: 'u-2', name: '看票', text: 'gh issue view <票號>', group: '工作', desc: '帶票號', submit: false },
];
const SCENARIOS = {
  fresh: [null, null],
  full: [{ pluginBase: 'full' }, {}],
  minimal: [{ pluginBase: 'minimal', plugins: { knowledge: true } }, { pins: null }],
  custom: [{ pluginBase: 'full', newConvModel: 'sonnet', newConvEffort: 'high' }, { actions: USER, pins: ['b-clear', 'u-1', 'b-mode', 'gone', 'b-wrap', 'skill-demo'] }],
  empty: [{ pluginBase: 'full' }, { actions: USER, pins: [] }],
};
// Skills：一個列得出來、一個 user-invocable:false（不列）。listSkills 有 30 秒快取，所以所有情境共用同一份
const skill = (name, extra = '') => { const d = path.join(P.SKILLS_DIR, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: 示範 ${name}\n${extra}---\n內容\n`); };
skill('demo'); skill('hidden', 'user-invocable: false\n');

// Skills 的 file 是拋棄式資料夾裡的路徑：換成相對 ROOT、斜線統一（快照不含任何機器上的路徑）
const rel = (a) => (a.file ? { ...a, file: path.relative(ROOT, a.file).split(path.sep).join('/') } : a);
const pick = ({ list, pins, tui }) => JSON.parse(JSON.stringify({ list: list.map(rel), pins, tui }));
async function record() {
  const out = {};
  for (const [k, [se, st]] of Object.entries(SCENARIOS)) {
    writeRaw(se, st);
    out[k] = { none: pick(await allActions()), claude: pick(await allActions('claude')) };
  }
  return out;
}

test('基準：只啟用 claude 時 allActions 的內容與順序（list／pins／tui）與改動前相同（AC4.4）', async () => {
  const got = await record();
  if (process.env.CC_SNAPSHOT_UPDATE === '1') { fs.writeFileSync(SNAP, JSON.stringify(got, null, 1) + '\n'); return; }
  const want = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  assert.deepEqual(Object.keys(got), Object.keys(want));
  for (const k of Object.keys(want)) { assert.deepEqual(got[k].none, want[k].none, `${k}（不帶 agent）`); assert.deepEqual(got[k].claude, want[k].claude, `${k}（claude）`); }
});

const { normalizeSettings, normalizeState, normalizeAction, applySettingsPatch, mergePinsByAgent } = await import('../core/settings.js');
const agents = await import('../core/agents/index.js');
const readDisk = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
// #116：每個 agent 多了背景工作的兩級模型（D23）。CL＝claude 的預設（改動前的全域 toolModel 預設與寫死的 haiku）、OT＝其他 agent 的預設
const CL = (o) => ({ toolModel: 'sonnet', fastModel: 'haiku', autoCompactAt: 200000, ...o });
const OT = (o) => ({ toolModel: 'default', fastModel: 'default', ...o });

test('AC5.3：舊設定檔的 newConvModel／newConvEffort 啟動後搬進 agents.claude、defaultAgent=claude，其他欄位不變；codex／gemini 預設關閉', async () => {
  writeRaw({ newConvModel: 'opus', newConvEffort: 'high', theme: 'light', uiScale: 120, toolModel: 'haiku', plugins: { devflow: true }, pluginBase: 'full', someFutureKey: 1 }, null);
  const se = await settings.get();
  assert.deepEqual(se.agents.claude, CL({ model: 'opus', effort: 'high', enabled: true, toolModel: 'haiku' }), '舊的全域 toolModel 也搬進 agents.claude（#116、AC10.2）');
  assert.equal(se.defaultAgent, 'claude');
  assert.equal(se.agents.codex.enabled, false); assert.equal(se.agents.gemini.enabled, false);
  assert.equal('newConvModel' in se, false); assert.equal('newConvEffort' in se, false); assert.equal('toolModel' in se, false);
  // 其他欄位＝沒有舊鍵時 normalize 的結果（未知鍵照舊丟掉）
  const { agents: _a, defaultAgent: _d, ...rest } = se;
  const { agents: _a2, defaultAgent: _d2, ...plain } = normalizeSettings({ theme: 'light', uiScale: 120, toolModel: 'haiku', plugins: { devflow: true }, pluginBase: 'full' });
  assert.deepEqual(rest, plain);
  assert.equal('someFutureKey' in se, false, 'normalizeSettings 對未知鍵的處理不變（丟掉）');
  // 下一次寫入落檔：原子寫入＋.bak 留著舊檔
  await settings.update((d) => { d.uiScale = 110; });
  const disk = readDisk(P.SETTINGS_FILE);
  assert.deepEqual(disk.agents.claude, CL({ model: 'opus', effort: 'high', enabled: true, toolModel: 'haiku' }));
  assert.equal(disk.toolModel, 'haiku', '#116：toolModel 也鏡射回舊鍵');
  assert.equal(disk.newConvModel, 'opus', '#90：落檔時鏡射舊鍵給舊版讀（記憶體與 API 沒有）');
  assert.equal(disk.newConvEffort, 'high');
  assert.equal(readDisk(P.SETTINGS_FILE + '.bak').newConvModel, 'opus', '.bak 是遷移前的舊檔');
  assert.equal('agents' in readDisk(P.SETTINGS_FILE + '.bak'), false, '.bak 是遷移前的舊檔');
});

test('AC5.3：舊檔只有其中一個／都沒有／值不合法 → 缺的用改動前的預設（opus／medium）；已是新格式時冪等、新位置優先', () => {
  const cl = (s) => normalizeSettings(s).agents.claude;
  assert.deepEqual(cl({ newConvModel: 'sonnet' }), CL({ model: 'sonnet', effort: 'medium', enabled: true }));
  assert.deepEqual(cl({ newConvEffort: 'max' }), CL({ model: 'opus', effort: 'max', enabled: true }));
  assert.deepEqual(cl({}), CL({ model: 'opus', effort: 'medium', enabled: true }));
  assert.deepEqual(cl({ newConvModel: '--evil', newConvEffort: 'turbo' }), CL({ model: 'opus', effort: 'medium', enabled: true }), '壞值照舊不收（model 會進 argv）');
  assert.deepEqual(cl({ newConvModel: 'default', newConvEffort: 'default' }), CL({ model: 'default', effort: 'default', enabled: true }));
  assert.deepEqual(cl({ agents: { claude: { model: 'haiku' } }, newConvModel: 'opus', newConvEffort: 'low' }), CL({ model: 'haiku', effort: 'low', enabled: true }), '逐欄位：新位置 → 舊鍵 → 預設');
  for (const s of [{}, { newConvModel: 'sonnet', newConvEffort: 'high' }, { agents: { claude: { model: 'haiku', enabled: false }, codex: { enabled: true, bin: '/opt/x/codex' } }, defaultAgent: 'codex' }]) {
    const once = normalizeSettings(s);
    assert.deepEqual(normalizeSettings(once), once, '冪等');
    assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(once))), once, '存檔再讀回不變');
  }
});

test('settings.agents：未註冊的 agent 設定保留不丟；欄位驗證、bin 只收絕對路徑、defaultAgent 只驗形狀', () => {
  const se = normalizeSettings({
    defaultAgent: 'Bad Id',
    agents: { codex: { model: 'gpt-5.1-codex', effort: 'minimal', enabled: true, bin: '/opt/tools/codex', junk: 1 }, grok: { enabled: true }, gemini: { bin: 'gemini', model: '--x' }, 'Bad Id': { enabled: true }, claude: 'nope' },
  });
  assert.equal(se.defaultAgent, 'claude');
  assert.deepEqual(se.agents.codex, OT({ model: 'gpt-5.1-codex', effort: 'minimal', enabled: true, bin: '/opt/tools/codex' }), '非 claude 的 effort 不夾成 claude 的清單；多餘欄位丟掉');
  assert.deepEqual(se.agents.grok, OT({ model: 'default', effort: 'default', enabled: true }), '還沒有 adapter 的 agent 照樣保留');
  assert.deepEqual(se.agents.gemini, OT({ model: 'default', effort: 'default', enabled: false }), '相對路徑的 bin 與壞 model 不收');
  assert.equal('Bad Id' in se.agents, false);
  assert.deepEqual(se.agents.claude, CL({ model: 'opus', effort: 'medium', enabled: true }));
  assert.deepEqual(Object.keys(se.agents).slice(0, 3), ['claude', 'codex', 'gemini']);
  assert.equal(normalizeSettings({ agents: { codex: { bin: 'C:\\Tools\\codex.exe' } } }).agents.codex.bin, 'C:\\Tools\\codex.exe', 'Windows 絕對路徑');
  assert.equal(normalizeSettings({ defaultAgent: 'codex' }).defaultAgent, 'codex');
});

test('applySettingsPatch：agents 逐 id 逐欄位合併（不洗掉 effort 與別的 agent）；null 清掉 bin；未知鍵與 version 照舊不收', () => {
  const d = normalizeSettings({ agents: { claude: { model: 'sonnet', effort: 'high' }, codex: { enabled: true, bin: '/opt/x/codex' } } });
  const next = normalizeSettings(applySettingsPatch(structuredClone(d), { agents: { claude: { model: 'haiku' }, codex: { bin: null }, 'Bad Id': { enabled: true } }, nope: 1, version: 9, uiScale: 90 }));
  assert.deepEqual(next.agents.claude, CL({ model: 'haiku', effort: 'high', enabled: true }));
  assert.deepEqual(next.agents.codex, OT({ model: 'default', effort: 'default', enabled: true }));
  assert.equal('Bad Id' in next.agents, false); assert.equal('nope' in next, false); assert.equal(next.version, 1); assert.equal(next.uiScale, 90);
  assert.deepEqual(normalizeSettings(applySettingsPatch(structuredClone(d), { agents: 'x' })), d, '不是物件＝不動');
});

test('CC-74 autoCompactAt：只有 claude 有、預設 20 萬；0＝關閉；超出範圍夾住、壞值退回預設；設定頁選項都在範圍內', async () => {
  const { AUTO_COMPACT } = await import('../core/settings.js');
  const at = (v) => normalizeSettings({ agents: { claude: { autoCompactAt: v } } }).agents.claude.autoCompactAt;
  assert.equal(at(undefined), 200000); assert.equal(at(0), 0); assert.equal(at(150000), 150000);
  assert.equal(at(1000), AUTO_COMPACT.min); assert.equal(at(5e6), AUTO_COMPACT.max);
  assert.equal(at('120000'), 200000, '字串不收，退回預設'); assert.equal(at(null), 200000); assert.equal(at(-5), AUTO_COMPACT.min);
  assert.equal('autoCompactAt' in normalizeSettings({ agents: { codex: { autoCompactAt: 90000 } } }).agents.codex, false);
  const d = normalizeSettings({});
  assert.equal(normalizeSettings(applySettingsPatch(structuredClone(d), { agents: { claude: { autoCompactAt: 0 } } })).agents.claude.autoCompactAt, 0, '設定頁選「關閉」存得進去');
  const { COMPACT_OPTS } = await import('../web/js/agentpage-map.js');
  for (const [v] of COMPACT_OPTS) assert.equal(at(Number(v)), Number(v), `選項 ${v} 不會被夾掉`);
  assert.ok(COMPACT_OPTS.some(([v]) => Number(v) === AUTO_COMPACT.def) && COMPACT_OPTS.some(([v]) => v === '0'), '選項含預設與關閉');
});

test('AC4.4：舊 state 的 pins 啟動後變成 pinsByAgent.claude 同一份順序；沒有 pins＝用 adapter 的 defaultPins；[] 與沒存過分開；冪等', async () => {
  const old = ['b-clear', 'u-1', 'b-mode', 'gone'];
  writeRaw({ pluginBase: 'full' }, { actions: USER, pins: old, favCwds: ['/home/user/proj'] });
  const st = await state.get();
  assert.deepEqual(st.pinsByAgent, { claude: old });
  assert.equal('pins' in st, false);
  assert.deepEqual(st.favCwds, ['/home/user/proj'], '其他欄位不變');
  assert.deepEqual((await allActions('claude')).pins, ['b-clear', 'u-1', 'b-mode'], '不在清單上的 id 照舊不回');
  await state.update(() => {});
  assert.deepEqual(readDisk(P.STATE_FILE).pinsByAgent, { claude: old }, '落檔');
  assert.deepEqual(readDisk(P.STATE_FILE).pins, old, '#90：落檔時鏡射舊的 pins 給舊版讀');
  assert.equal('pins' in (await state.get()), false, '記憶體與 API 沒有舊鍵');

  writeRaw({ pluginBase: 'full' }, {});
  assert.deepEqual((await state.get()).pinsByAgent, {});
  assert.deepEqual((await allActions()).pins, [...agents.get('claude').catalog.defaultPins], '沒存過＝claude adapter 的 defaultPins');
  writeRaw({ pluginBase: 'full' }, { pins: [] });
  assert.deepEqual((await state.get()).pinsByAgent, { claude: [] });
  assert.deepEqual((await allActions()).pins, [], '清空過的不會變回預設');

  for (const s of [{ pins: old }, { pinsByAgent: { claude: ['b-mode'], codex: [] } }, { pinsByAgent: { claude: ['b-mode'] }, pins: old }]) {
    const once = normalizeState(s);
    assert.deepEqual(normalizeState(JSON.parse(JSON.stringify(once))), once, '冪等');
  }
  assert.deepEqual(normalizeState({ pinsByAgent: { claude: ['b-mode'] }, pins: old }).pinsByAgent.claude, ['b-mode'], '新位置優先於舊 pins');
  assert.deepEqual(normalizeState({ pinsByAgent: { codex: ['x'], 'Bad Id': ['y'], gemini: 'z' }, pins: old }).pinsByAgent, { codex: ['x'], claude: old }, '別的 agent 的與舊 pins 並存；壞 id／壞值丟掉');
  assert.deepEqual(mergePinsByAgent({ claude: ['a'], codex: ['b'] }, { codex: ['c'], gemini: null, 'Bad Id': ['x'] }), { claude: ['a'], codex: ['c'] });
  assert.deepEqual(mergePinsByAgent({ claude: ['a'], codex: ['b'] }, { codex: null }), { claude: ['a'] }, 'null＝回到預設');
});

test('ActionCatalog：claude adapter 的 catalog 沿用改動前的 b-* id 與順序、defaultPins 與舊 DEFAULT_PINS 相同；deep freeze', async () => {
  const { catalog } = agents.get('claude');
  assert.deepEqual(catalog.actions.map((a) => a.id), ['b-mode', 'b-compact', 'b-clear', 'b-context', 'b-model', 'b-rename', 'b-effort', 'b-advisor']);
  assert.deepEqual([...catalog.defaultPins], ['b-mode', 'b-compact', 'b-clear', 'b-wrap', 'b-kb-extract', 'b-resume-handoff', 'b-terminal']); // b-terminal：App 型動作「開 Terminal」（docs/AI/terminal.md）
  assert.ok(Object.isFrozen(catalog) && Object.isFrozen(catalog.actions) && Object.isFrozen(catalog.actions[0]) && Object.isFrozen(catalog.defaultPins));
  assert.ok(catalog.actions.every((a) => a.group === '對話' && (a.key || a.cmd) && !a.text), '目錄項是 canonical（key／cmd），文字查 TuiProfile');
  const { BUILTIN_ACTIONS, APP_ACTIONS, DEFAULT_PINS } = await import('../core/actions.js');
  assert.deepEqual(BUILTIN_ACTIONS.map((a) => a.id), [...catalog.actions.map((a) => a.id), ...APP_ACTIONS.map((a) => a.id)]);
  assert.ok(APP_ACTIONS.every((a) => !a.key && !a.cmd && (a.app ? !a.text : a.text)), 'App 動作與 agent 無關：純文字，或 App 型（app、不帶 text）');
  assert.equal(DEFAULT_PINS, catalog.defaultPins);
});

test('自訂動作的 agents 欄位：合法 id 才收、空的不寫鍵（舊動作的形狀不變）', () => {
  assert.deepEqual(normalizeAction({ id: 'u-x', name: 'a', text: 'b', agents: ['codex', 'Bad', 'codex', 3] }).agents, ['codex']);
  assert.equal('agents' in normalizeAction({ id: 'u-x', name: 'a', text: 'b', agents: [] }), false);
  assert.equal('agents' in normalizeAction({ id: 'u-x', name: 'a', text: 'b' }), false);
});

test('migrateV1：v1 prefs 的對話模型／思考強度寫進 agents.claude', async () => {
  writeRaw({ pluginBase: 'full' }, {});
  fs.writeFileSync(P.LEGACY_PREFS, JSON.stringify({ newConvModel: 'sonnet', newConvEffort: 'low', model: 'haiku' }));
  try {
    const { migrateV1 } = await import('../core/migrate.js');
    await migrateV1({ force: true });
    const se = await settings.get();
    assert.deepEqual(se.agents.claude, CL({ model: 'sonnet', effort: 'low', enabled: true, toolModel: 'haiku' }), 'v1 的 model（AI 工具模型）→ agents.claude.toolModel（#116）');
  } finally { fs.rmSync(P.LEGACY_PREFS, { force: true }); }
});

test('端到端：POST /api/settings 逐欄位合併（新對話的 --model 由 claude-launch.test.js 的快照守）；/api/state 的 pinsByAgent 只換那一格；刪除自訂動作清掉每個 agent 的釘選', async () => {
  writeRaw({ pluginBase: 'full', newConvModel: 'sonnet', newConvEffort: 'high' }, { actions: USER, pins: ['u-1', 'b-mode'] });
  const { start } = await import('../server/index.js');
  const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  const srv = await start({ port: 0, ptySpawn: fakePty });
  try {
    const H = { 'content-type': 'application/json', 'x-cc-token': srv.token };
    const call = async (p, body) => (await fetch(srv.url.replace(/\/$/, '') + p, body ? { method: 'POST', headers: H, body: JSON.stringify(body) } : { headers: H })).json();
    let r = await call('/api/settings');
    assert.deepEqual(r.settings.agents.claude, CL({ model: 'sonnet', effort: 'high', enabled: true }));
    r = await call('/api/settings', { agents: { claude: { model: 'haiku' } } });
    assert.deepEqual(r.settings.agents.claude, CL({ model: 'haiku', effort: 'high', enabled: true }), '只送 model 不洗掉 effort');
    r = await call('/api/settings', { toolModel: 'opus' });
    assert.equal(r.settings.agents.claude.toolModel, 'opus', '#116：舊鍵 toolModel（舊前端）寫到 agents.claude.toolModel');
    assert.equal('toolModel' in r.settings, false, '記憶體與 API 沒有舊鍵');
    r = await call('/api/settings', { agents: { claude: { toolModel: 'haiku' } }, toolModel: 'sonnet' });
    assert.equal(r.settings.agents.claude.toolModel, 'haiku', '同一次也送了新位置時新位置優先');
    // 啟動時 addNewPins 把新的內建動作補進已存過的釘選一次（migrate.js）
    assert.deepEqual((await call('/api/actions')).pins, ['u-1', 'b-mode', 'b-terminal']);
    assert.equal((await call('/api/actions')).agent, 'claude');
    r = await call('/api/state', { pinsByAgent: { codex: ['b-explain'] } });
    assert.deepEqual(r.state.pinsByAgent, { claude: ['u-1', 'b-mode', 'b-terminal'], codex: ['b-explain'] }, '別的 agent 的不動');
    r = await call('/api/state', { pins: ['b-clear'] });
    assert.deepEqual(r.state.pinsByAgent.claude, ['u-1', 'b-mode', 'b-terminal'], '舊的 pins 鍵不再收');
    await call('/api/actions/delete', { id: 'u-1' });
    assert.deepEqual((await call('/api/settings')).state.pinsByAgent, { claude: ['b-mode', 'b-terminal'], codex: ['b-explain'] });
  } finally { await srv.shutdown(); }
});

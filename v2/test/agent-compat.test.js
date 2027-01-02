// T-002 #90：Phase 0 審查修正——與舊版共用 cc-client 的舊鍵鏡射、agent id 不收原型名稱、背景回呼不讓行程崩潰、
// adapter 形狀檢查、前端 TuiProfile 缺席時的退路、設定 → 動作列出所有自訂動作。
// 全部用拋棄式 CC_HOME；假 agent 只在這個測試經 agents.register 掛上、用完拿掉。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-compat-'));
const UH = path.join(ROOT, 'home');
fs.mkdirSync(UH, { recursive: true });
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude

const P = await import('../core/paths.js');
const { settings, state, normalizeSettings, normalizeState, applySettingsPatch, mergePinsByAgent } = await import('../core/settings.js');
const agents = await import('../core/agents/index.js');
const { agentOf, AGENT_ID_RE } = await import('../core/agents/gate.js');
const { allActions } = await import('../core/actions.js');
const { TermManager } = await import('../core/pty.js');

after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const readDisk = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeRaw = (se, st) => {
  fs.mkdirSync(P.DATA_DIR, { recursive: true });
  for (const [f, v] of [[P.SETTINGS_FILE, se], [P.STATE_FILE, st]]) {
    for (const x of [f, f + '.bak']) fs.rmSync(x, { force: true });
    if (v) fs.writeFileSync(f, JSON.stringify(v));
  }
  settings.data = null; state.data = null;
};
const reload = () => { settings.data = null; state.data = null; };

// ── 模擬「舊版」（#79 之前的 Release）：只認得舊鍵，讀檔時沒寫的用舊預設，存檔時只寫自己認得的鍵（新鍵 agents／pinsByAgent／defaultAgent 被丟掉）。
// 鍵名寫死＝commit 3bc111b 的 normalizeSettings({})／normalizeState({}) 輸出的鍵（不從現在的 normalize 推，之後新增的鍵才不會被當成舊版也認得）
const OLD_SETTINGS_KEYS = ['version', 'theme', 'customThemes', 'uiScale', 'fontScale', 'termFont', 'termFontSize', 'termScrollback', 'termCursorBlink', 'newConvModel', 'newConvEffort', 'toolModel', 'defaultCwd', 'openMode', 'projectSort', 'confirmQuitBusy', 'confirmDelete', 'contextWindow', 'inspector', 'tabColorFill', 'tabAutoWidth', 'archiveAfterClear', 'updateCheck', 'editBeforeSend', 'plugins', 'pluginBase'];
const OLD_STATE_KEYS = ['version', 'lastCwd', 'favCwds', 'pinned', 'actions', 'pins', 'softkeyOrder', 'softkeyHidden', 'openTabs', 'collapsed', 'pinnedProjects', 'pinnedConvs', 'layout', 'updateDismissed', 'migratedV1', 'kbStudied', 'notes', 'harvested'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
const oldRead = () => {
  const se = pick(readDisk(P.SETTINGS_FILE), OLD_SETTINGS_KEYS), st = pick(readDisk(P.STATE_FILE), OLD_STATE_KEYS);
  return { se: { newConvModel: 'opus', newConvEffort: 'medium', ...se }, st: { pins: null, ...st } };
};
const oldWrite = ({ se, st }) => {
  fs.writeFileSync(P.SETTINGS_FILE, JSON.stringify(pick(se, OLD_SETTINGS_KEYS)));
  fs.writeFileSync(P.STATE_FILE, JSON.stringify(pick(st, OLD_STATE_KEYS)));
};

test('第 1 項：舊格式 → 新版讀寫一次，檔裡同時有新鍵與鏡射的舊鍵、值一致；記憶體與 API 沒有舊鍵', async () => {
  writeRaw({ newConvModel: 'sonnet', newConvEffort: 'high', theme: 'light' }, { pins: ['b-clear', 'b-mode'], favCwds: ['/home/user/proj'] });
  await settings.update(() => {}); await state.update(() => {});
  const se = readDisk(P.SETTINGS_FILE), st = readDisk(P.STATE_FILE);
  assert.deepEqual(se.agents.claude, { model: 'sonnet', effort: 'high', enabled: true, toolModel: 'sonnet', fastModel: 'haiku', autoCompactAt: 200000 });
  assert.equal(se.newConvModel, se.agents.claude.model); assert.equal(se.newConvEffort, se.agents.claude.effort);
  assert.equal(se.toolModel, se.agents.claude.toolModel, '#116：toolModel 也鏡射');
  assert.equal('toolModel' in (await settings.get()), false);
  assert.deepEqual(st.pinsByAgent, { claude: ['b-clear', 'b-mode'] });
  assert.deepEqual(st.pins, st.pinsByAgent.claude);
  assert.equal('newConvModel' in (await settings.get()), false, '記憶體（＝GET /api/settings）沒有舊鍵');
  assert.equal('pins' in (await state.get()), false);
});

test('第 1 項：新版改值 → 舊版讀得到；舊版改值並丟掉新鍵 → 新版從舊鍵還原，再寫一次又一致（來回兩輪）', async () => {
  writeRaw({ newConvModel: 'sonnet', newConvEffort: 'high' }, { pins: ['b-clear'] });
  // 新版改模型與釘選（經跟 API 同一條的合併函式）
  await settings.update((d) => applySettingsPatch(d, { agents: { claude: { model: 'haiku', toolModel: 'opus' }, codex: { enabled: true } } }));
  await state.update((d) => { d.pinsByAgent = mergePinsByAgent(d.pinsByAgent, { claude: ['b-mode', 'b-clear'], codex: ['b-explain'] }); });
  let old = oldRead();
  assert.equal(old.se.newConvModel, 'haiku', '舊版看到新版改的模型'); assert.equal(old.se.newConvEffort, 'high');
  assert.equal(old.se.toolModel, 'opus', '舊版看到新版改的 AI 工具模型（#116、AC10.2）');
  assert.deepEqual(old.st.pins, ['b-mode', 'b-clear'], '舊版看到新版改的釘選');

  for (const [model, effort, pins, tool] of [['opus', 'low', ['b-context'], 'haiku'], ['default', 'max', [], 'default']]) {
    old = oldRead();
    old.se.newConvModel = model; old.se.newConvEffort = effort; old.st.pins = pins; old.se.toolModel = tool;
    oldWrite(old); // 舊版存檔：agents／pinsByAgent 被丟掉
    assert.equal('agents' in readDisk(P.SETTINGS_FILE), false); assert.equal('pinsByAgent' in readDisk(P.STATE_FILE), false);
    reload();
    const se = await settings.get(), st = await state.get();
    assert.equal(se.agents.claude.model, model); assert.equal(se.agents.claude.effort, effort); assert.equal(se.agents.claude.toolModel, tool);
    assert.deepEqual(st.pinsByAgent.claude, pins, '[] 也照樣還原（清空過，不是回預設）');
    await settings.update(() => {}); await state.update(() => {});
    const dse = readDisk(P.SETTINGS_FILE), dst = readDisk(P.STATE_FILE);
    assert.equal(dse.newConvModel, dse.agents.claude.model); assert.equal(dse.newConvEffort, dse.agents.claude.effort); assert.equal(dse.toolModel, tool);
    assert.deepEqual(dst.pins, dst.pinsByAgent.claude);
  }
});

test('第 1 項：claude 的釘選沒存過＝鏡射成 null（舊版的「用預設」）；新版重設成預設不會被舊的鏡射值撈回來', async () => {
  writeRaw({}, { pins: ['b-clear'] });
  await state.update((d) => { d.pinsByAgent = mergePinsByAgent(d.pinsByAgent, { claude: null }); });
  assert.equal(readDisk(P.STATE_FILE).pins, null);
  reload();
  assert.equal(Object.hasOwn((await state.get()).pinsByAgent, 'claude'), false, '重新讀檔還是「沒存過」');
  assert.equal(oldRead().st.pins, null);
  // 新位置優先：兩邊不一致時（手動改檔）以新鍵為準
  writeRaw({ agents: { claude: { model: 'haiku' } }, newConvModel: 'opus' }, { pinsByAgent: { claude: ['b-mode'] }, pins: ['b-clear'] });
  assert.equal((await settings.get()).agents.claude.model, 'haiku');
  assert.deepEqual((await state.get()).pinsByAgent.claude, ['b-mode']);
});

test('第 2 項：agent id 不收原型名稱；header 帶 constructor／__proto__ 等於沒帶；設定不會寫進 agents.constructor／__proto__', async () => {
  for (const v of ['constructor', '__proto__', 'hasOwnProperty', 'toString']) assert.equal(AGENT_ID_RE.test(v), false, v);
  for (const v of ['claude', 'codex', 'gemini', 'my-agent', 'constructor2']) assert.equal(AGENT_ID_RE.test(v), true, v);
  assert.equal(agentOf({ headers: { 'x-cc-agent': 'constructor' } }), null);
  assert.equal(agentOf({ headers: { 'x-cc-agent': '__proto__' } }), null);
  writeRaw({}, { pins: ['b-clear'] });
  const r = await allActions('constructor'); // 直接呼叫（繞過 header 驗證）也不拋錯
  assert.deepEqual(r.pins, []); assert.ok(Array.isArray(r.list));
  const raw = JSON.parse('{"agents":{"constructor":{"model":"haiku","enabled":true},"__proto__":{"model":"haiku"}},"defaultAgent":"constructor"}');
  const se = normalizeSettings(raw);
  assert.equal(Object.hasOwn(se.agents, 'constructor'), false); assert.equal(Object.hasOwn(se.agents, '__proto__'), false);
  assert.equal(se.defaultAgent, 'claude');
  const d = normalizeSettings({});
  applySettingsPatch(d, raw);
  assert.equal(Object.hasOwn(d.agents, 'constructor'), false); assert.equal(Object.hasOwn(d.agents, '__proto__'), false);
  assert.equal({}.model, undefined, 'Object.prototype 沒被污染');
  const st = normalizeState(JSON.parse('{"pinsByAgent":{"constructor":["b-clear"],"__proto__":["b-mode"]}}'));
  assert.deepEqual(Object.keys(st.pinsByAgent), []);
  assert.deepEqual(Object.keys(mergePinsByAgent({}, JSON.parse('{"constructor":["x"],"__proto__":["y"]}'))), []);
});

test('第 4 項：registry 的形狀檢查——id／caps／launch 必填，store／tui／catalog／badge 選填；重複 id 拒絕；取消註冊後不留', () => {
  const launch = () => ({ bin: '/bin/true', args: [], env: {} });
  assert.throws(() => agents.register({ id: 'nolaunch', caps: {} }), /launch 必填/);
  assert.throws(() => agents.register({ id: 'nocaps', launch }), /caps 必填/);
  assert.throws(() => agents.register({ caps: {}, launch }), /id 必填/);
  assert.throws(() => agents.register({ id: 'constructor', caps: {}, launch }), /id 必填/);
  assert.throws(() => agents.register({ id: 'badstore', caps: {}, launch, store: 'x' }), /store 選填/);
  assert.throws(() => agents.register({ id: 'badlive', caps: {}, launch, live: () => {} }), /live 選填/); // #143
  assert.throws(() => agents.register({ id: 'claude', caps: {}, launch }), /已註冊/);
  const off = agents.register({ id: 'bare', caps: {}, launch });
  assert.equal(agents.get('bare').id, 'bare');
  assert.deepEqual(agents.list().map((a) => a.id), ['claude', 'codex', 'gemini', 'bare']);
  off();
  assert.equal(agents.get('bare'), null); assert.deepEqual(agents.list().map((a) => a.id), ['claude', 'codex', 'gemini']);
  for (const id of ['nolaunch', 'nocaps', 'badstore']) assert.equal(agents.has(id), false, '被拒的不會半註冊');
});

// 會拋錯的 SessionStore：sessionIdOf 同步拋、newSessionSince reject（其餘照契約回空的）
const flakyDir = path.join(ROOT, 'flaky-sessions');
fs.mkdirSync(flakyDir, { recursive: true });
const FLAKY_TUI = { keys: {}, paste: { wrapInject: false, imagePath: true }, newSessionCommands: [{ cmd: '/clear', args: false }], commands: {} };
const flakyStore = {
  agent: 'flaky',
  roots: () => [{ dir: flakyDir, recursive: false, match: /\.jsonl$/ }],
  sessionIdOf: () => { throw new Error('測試：sessionIdOf 壞了'); },
  list: async () => [], parse: async () => ({}), fileOf: async () => null, follow: async () => null,
  snapshot: async () => ({}),
  newSessionSince: async () => { throw new Error('測試：newSessionSince 壞了'); },
};
const fakeLaunch = () => ({ bin: '/bin/true', args: [], env: {} });
const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });

// 收集這段期間的 unhandled rejection／uncaught exception 與 console.warn
function trap() {
  const bad = [], warns = [];
  const onBad = (e) => bad.push(e);
  process.on('unhandledRejection', onBad); process.on('uncaughtException', onBad);
  const warn = console.warn; console.warn = (...a) => warns.push(a.join(' '));
  return { bad, warns, done: () => { process.off('unhandledRejection', onBad); process.off('uncaughtException', onBad); console.warn = warn; } };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('第 3 項：/clear 重綁時 store 拋錯／reject／沒有 store——不產生 unhandled rejection、write() 不拋、只記一次 log', async () => {
  const offs = [
    // preassignSessionId：/clear 監看要有 clearedFrom（#81 起 caps 沒寫＝新對話 sessionId:null，那條綁定是 #83 的事）
    agents.register({ id: 'flaky', caps: { preassignSessionId: true }, launch: fakeLaunch, store: flakyStore, tui: FLAKY_TUI }),
    agents.register({ id: 'nostore', caps: { preassignSessionId: true }, launch: fakeLaunch, tui: FLAKY_TUI }),
    agents.register({ id: 'badsnap', caps: { preassignSessionId: true }, launch: fakeLaunch, tui: FLAKY_TUI, store: { ...flakyStore, agent: 'badsnap', snapshot: () => { throw new Error('測試：snapshot 同步拋錯'); } } }),
  ];
  const tr = trap();
  try {
    const tm = new TermManager({ spawnFn: fakePty });
    const ids = ['flaky', 'nostore', 'badsnap'].map((agent) => tm.start({ agent, cwd: ROOT }).id);
    for (const id of ids) assert.equal(tm.write(id, '/clear\r'), true);
    await sleep(1000); // 800ms 第一次 tick
    await sleep(1000); // 第二次 tick 也照樣接住
    assert.deepEqual(tr.bad, []);
    assert.equal(tr.warns.filter((w) => w.includes('/clear 重綁')).length, 3, '每次 /clear 監看只記一次');
    assert.ok(tr.warns.some((w) => w.includes('newSessionSince 壞了')));
    tm.killAll();
  } finally { tr.done(); offs.forEach((f) => f()); }
});

test('第 3、4、2、6 項（端到端）：存檔監看回呼 store 拋錯不崩；缺 store／tui／catalog 的 adapter 下 /api/actions、/api/agents、清單照常；原型鍵 header 回 200', async () => {
  writeRaw({ pluginBase: 'full', agents: { flaky: { enabled: true } } }, { actions: [ // #83：只監看已啟用 agent 的存檔
    { id: 'u-all', name: '全部', text: 'echo all', group: '我的' },
    { id: 'u-codex', name: '只給 codex', text: 'echo codex', group: '我的', agents: ['codex'] },
  ], pins: ['u-all', 'b-clear'] });
  const offs = [
    agents.register({ id: 'flaky', caps: {}, launch: fakeLaunch, store: flakyStore, tui: FLAKY_TUI }),
    agents.register({ id: 'bare', caps: {}, launch: fakeLaunch }),
  ];
  const tr = trap();
  const { start } = await import('../server/index.js');
  const srv = await start({ port: 0, ptySpawn: fakePty });
  try {
    const H = { 'content-type': 'application/json', 'x-cc-token': srv.token };
    const get = async (p, agent) => { const r = await fetch(srv.url.replace(/\/$/, '') + p, { headers: agent ? { ...H, 'x-cc-agent': agent } : H }); return { status: r.status, body: await r.json() }; };
    // 第 3 項：存檔監看的回呼裡 sessionIdOf 拋錯
    fs.writeFileSync(path.join(flakyDir, 'a.jsonl'), '{}\n');
    await sleep(600);
    fs.appendFileSync(path.join(flakyDir, 'a.jsonl'), '{}\n');
    await sleep(600);
    assert.deepEqual(tr.bad, [], '沒有 uncaught exception／unhandled rejection');
    assert.ok(tr.warns.some((w) => w.includes('flaky 的 SessionStore 出錯')), '有記 log');
    assert.equal(tr.warns.filter((w) => w.includes('flaky 的 SessionStore 出錯')).length, 1, '同一個 store 只記一次');

    // 第 4 項：缺 store／tui／catalog 的 adapter
    const ag = await get('/api/agents');
    assert.equal(ag.status, 200); assert.deepEqual(ag.body.list.map((a) => a.id), ['claude', 'codex', 'gemini', 'flaky', 'bare']);
    const bare = await get('/api/actions', 'bare');
    assert.equal(bare.status, 200); assert.equal(bare.body.ok, true);
    assert.equal(bare.body.agent, 'bare'); assert.equal(bare.body.tui, null, '有 adapter 但沒有 TuiProfile＝null，不退回 claude 的');
    assert.deepEqual(bare.body.pins, [], '沒有 catalog＝沒有預設釘選');
    assert.ok(bare.body.list.some((a) => a.id === 'u-all') && !bare.body.list.some((a) => a.skill), '自訂動作照列、沒有 caps.skillsDir 就沒有 Skills');
    const convs = await get('/api/conversations');
    assert.equal(convs.status, 200); assert.equal(convs.body.ok, true);

    // 第 2 項：原型鍵 header
    const plain = await get('/api/actions');
    for (const bad of ['constructor', '__proto__']) {
      const r = await get('/api/actions', bad);
      assert.equal(r.status, 200); assert.deepEqual(r.body, plain.body, `${bad} 等於沒帶 header`);
    }
    const H2 = { ...H };
    const post = await fetch(srv.url.replace(/\/$/, '') + '/api/settings', { method: 'POST', headers: H2, body: '{"agents":{"constructor":{"model":"haiku"},"__proto__":{"model":"haiku"}}}' });
    assert.equal(post.status, 200);
    const se = (await get('/api/settings')).body.settings;
    assert.equal(Object.hasOwn(se.agents, 'constructor'), false); assert.equal(Object.hasOwn(se.agents, '__proto__'), false);

    // 第 6 項：設定 → 動作的編輯器用不過濾的自訂動作
    assert.equal(plain.body.list.some((a) => a.id === 'u-codex'), false, 'claude 分頁的 /api/actions 不列只給 codex 的');
    assert.deepEqual(plain.body.custom.map((a) => [a.id, a.user]), [['u-all', true], ['u-codex', true]], '/api/actions 的 custom＝全部自訂動作（不過濾）');
    assert.deepEqual((await get('/api/actions', 'codex')).body.custom, plain.body.custom, '任何 agent 的分頁拿到同一份');
    const { actionEditorGroups } = await import('../web/js/agents-map.js');
    const g = actionEditorGroups(plain.body.list, plain.body.custom);
    assert.deepEqual(g.我的動作.map((a) => [a.id, !!a.other]), [['u-all', false], ['u-codex', true]], '別的 agent 專用的也列、標 other');
    assert.equal(g.我的動作.find((a) => a.id === 'u-codex').agents[0], 'codex', '編輯時 agents 帶回去');
  } finally { await srv.shutdown(); tr.done(); offs.forEach((f) => f()); }
});

test('第 6 項（純函式）：actionEditorGroups——沒有 custom（舊 server／讀取失敗）時與改動前的分組相同；有 custom 時其他組不變', async () => {
  const { actionEditorGroups } = await import('../web/js/agents-map.js');
  const list = [
    { id: 'b-clear', builtin: true, cmd: 'clear', text: '/clear' }, { id: 'u-1', user: true, text: 'x' },
    { id: 'skill-a', skill: true, text: '/a' }, { id: 'b-explain', builtin: true, text: 'y' }, { id: 'u-2', user: true, text: 'z' },
  ];
  const before = {}; // 改動前 settings.js 的分組寫法
  for (const a of list) (before[a.skill ? 'Skills' : a.builtin ? '內建' : '我的動作'] ||= []).push(a);
  const g0 = actionEditorGroups(list, null);
  for (const k of ['我的動作', '內建', 'Skills']) assert.deepEqual(g0[k], before[k] || []);
  const g1 = actionEditorGroups(list, [{ id: 'u-2', text: 'z' }, { id: 'u-x', text: 'w', agents: ['codex'] }, { id: 'u-1', text: 'x' }]);
  assert.deepEqual(g1.我的動作.map((a) => a.id), ['u-2', 'u-x', 'u-1'], '照 state 裡的順序');
  assert.equal(g1.我的動作[0], list[4], '適用的那幾個用清單裡那份');
  assert.deepEqual(g1.內建, before.內建); assert.deepEqual(g1.Skills, before.Skills);
});

test('第 5 項（純函式）：tab.tui 整個不存在時 Shift+Enter、Ctrl+Enter、inject() 的位元組與 claude profile 相同；null＝不支援', async () => {
  const M = await import('../web/js/tui-map.js');
  const { softKeySeq } = await import('../web/js/softkeys-map.js');
  const { TUI } = await import('../core/agents/claude/tui.js');
  assert.deepEqual(JSON.parse(JSON.stringify(M.LEGACY_TUI)), JSON.parse(JSON.stringify(TUI)), 'LEGACY_TUI 與 claude 的 TuiProfile 逐欄相同');
  const bytes = (tui) => ({
    newline: M.newlineKey(tui), sendNow: M.sendNowPlan(tui), soft: softKeySeq('newline', { tui }),
    inject: M.injectPlan('hi', tui, { draft: true }), injectMulti: M.injectPlan('a\nb', tui, { draft: true }), injectNoSubmit: M.injectPlan('hi', tui, { submit: false }),
    draft: M.nextDraft(true, '', '\x13', tui), compact: M.tuiCommand(tui, 'compact'), image: M.imagePasteOk(tui),
  });
  const claude = bytes(TUI);
  assert.deepEqual(claude.newline, '\x1b\r'); assert.deepEqual(claude.sendNow.map((s) => s.d), ['\x18', '\x13']);
  assert.deepEqual(claude.inject.map((s) => s.d), ['\x13', 'hi', '\r']);
  // 舊 server：termInfo 沒有 tui → 退回 /api/actions 的 tui；兩邊都沒有 → LEGACY_TUI
  assert.deepEqual(bytes(M.tuiFor({ id: 't' }, TUI)), claude);
  assert.deepEqual(bytes(M.tuiFor({ id: 't' }, undefined)), claude);
  assert.deepEqual(bytes(M.tuiFor(null, undefined)), claude, '沒有作用中分頁、/api/actions 也沒有 tui');
  assert.equal(M.tuiFor({ tui: TUI }, null), TUI, '分頁有自己的 profile 就用它');
  // null＝這個 agent 沒有 profile：不退回 claude 的
  const none = M.tuiFor({ tui: null }, TUI);
  assert.equal(none, null);
  assert.equal(M.newlineKey(none), null); assert.deepEqual(M.sendNowPlan(none).map((s) => s.d), ['\r']);
  assert.deepEqual(M.injectPlan('hi', none, { draft: true }).map((s) => s.d), ['hi', '\r']);
  assert.equal(softKeySeq('newline', { tui: null }), '', '鍵列的換行也不送');
  assert.equal(softKeySeq('newline'), '\x1b\r', '不帶 tui 照舊預設');
});

test('領養還活著、尚未綁定存檔的 agent 終端：恢復新對話監看，之後冒出的存檔照樣綁上', async () => {
  const store = { ...flakyStore, agent: 'adoptbind', sessionIdOf: () => null, snapshot: async () => ({}), newSessionSince: async () => [{ sessionId: 'sess-adopted-new' }] };
  const off = agents.register({ id: 'adoptbind', caps: {}, launch: fakeLaunch, store, tui: FLAKY_TUI });
  try {
    const evs = [];
    const tm = new TermManager({ spawnFn: fakePty, rebindMs: 5000, onEvent: (t, ev) => evs.push(ev) });
    const proxy = { onData() {}, onExit() {}, write() {}, resize() {}, kill() {}, snapshotSeq: async () => ({ text: '', seq: 0 }) };
    const [t] = tm.adopt([{ id: 'adopt-1', proxy, alive: true, lastOutAt: 0, meta: { id: 'adopt-1', agent: 'adoptbind', sessionId: null, cwd: ROOT, pid: 4242 } }]);
    assert.ok(t.newWatch, '有恢復監看');
    const t0 = Date.now();
    while (!t.sessionId && Date.now() - t0 < 4000) await sleep(50);
    assert.equal(t.sessionId, 'sess-adopted-new');
    assert.ok(evs.some((e) => e.t === 'rebind' && e.reason === 'bind'));
    // 已綁定或已結束的不掛監看
    const [b, d] = tm.adopt([
      { id: 'adopt-2', proxy, alive: true, meta: { id: 'adopt-2', agent: 'adoptbind', sessionId: 'sess-x', cwd: ROOT, pid: 4243 } },
      { id: 'adopt-3', proxy, alive: false, meta: { id: 'adopt-3', agent: 'adoptbind', sessionId: null, cwd: ROOT, pid: 4244 } },
    ]);
    assert.ok(!b.newWatch && !d.newWatch);
    tm.killAll();
  } finally { off(); }
});

// T-002 S14（#117，spec R13、D19、AC9.9）：首次啟動偵測——全新安裝（沒有 v2-settings.json）依偵測啟用本機有的 agent；
// 既有使用者不偵測（claude 維持啟用）；CC_NO_FIRST_RUN 跳過偵測。全部用假指令（或指到不存在的路徑），不執行使用者機器上的 claude／codex／gemini。
// paths.js 在 import 時就定死 CC_HOME：每個情境在自己的子行程起一次真的 server（各自一個拋棄式 CC_HOME）。這個檔不設 CC_NO_FIRST_RUN。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { shouldDetect, firstRunPatch, applyFirstRun, detectAgents } from '../core/agents/firstrun.js';
import { createDetector } from '../core/agents/detect.js';

const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const SERVER = pathToFileURL(fileURLToPath(new URL('../server/index.js', import.meta.url))).href;
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-firstrun-')));
const POSIX = process.platform !== 'win32';

test('shouldDetect：只有設定檔原本不存在、而且沒設 CC_NO_FIRST_RUN 才偵測', () => {
  assert.equal(shouldDetect({ existed: false, env: {} }), true);
  assert.equal(shouldDetect({ existed: true, env: {} }), false, '既有使用者不偵測');
  assert.equal(shouldDetect({ existed: false, env: { CC_NO_FIRST_RUN: '1' } }), false, '測試與自檢跳過');
});

test('firstRunPatch：每個偵測過的都寫明確的 enabled；預設與背景 agent＝ADAPTERS 順序第一個啟用的；一個都沒有＝全部 false、不動指標', () => {
  const ids = ['claude', 'codex', 'gemini'];
  assert.deepEqual(firstRunPatch({ claude: false, codex: true, gemini: false }, ids),
    { agents: { claude: { enabled: false }, codex: { enabled: true }, gemini: { enabled: false } }, defaultAgent: 'codex', backgroundAgent: 'codex' });
  assert.deepEqual(firstRunPatch({ claude: true, codex: true, gemini: true }, ids).defaultAgent, 'claude');
  assert.deepEqual(firstRunPatch({ gemini: true, codex: true }, ['claude', 'codex', 'gemini']).defaultAgent, 'codex', '依 ids 順序，不依物件鍵順序');
  assert.deepEqual(firstRunPatch({ claude: false, codex: false, gemini: false }, ids), { agents: { claude: { enabled: false }, codex: { enabled: false }, gemini: { enabled: false } } });
  assert.deepEqual(firstRunPatch({ codex: true }, ['claude', 'codex', 'test']).agents, { codex: { enabled: true } }, '沒偵測的不寫');
  const d = { defaultAgent: 'claude', backgroundAgent: 'claude', agents: { claude: { model: 'opus', enabled: true }, codex: { model: 'default', enabled: false } } };
  applyFirstRun(d, firstRunPatch({ claude: false, codex: true }, ids));
  assert.deepEqual(d, { defaultAgent: 'codex', backgroundAgent: 'codex', agents: { claude: { model: 'opus', enabled: false }, codex: { model: 'default', enabled: true } } }, '只換 enabled，其他欄位留著');
});

test('detector.probe 認得 claude（binReady 為唯一來源、不設最低版本）；check()／launchable 對 claude 照舊直接算可用', async () => {
  const BIN = path.join(ROOT, 'probe', 'claude'); fs.mkdirSync(path.dirname(BIN), { recursive: true }); fs.writeFileSync(BIN, '');
  const ran = [];
  const exec = async (file, args) => { ran.push([file, ...args]); if (file === BIN) return '2.1.0 (Claude Code)\n'; throw Object.assign(new Error('boom'), { code: 'ENOENT' }); };
  const det = createDetector({ exec, which: async () => [], env: {} });
  const claudeAt = (b) => ({ id: 'claude', label: 'Claude Code', binReady: async () => b });
  assert.deepEqual(await det.check(claudeAt(BIN)), { agent: 'claude', ok: true, reason: 'ok', bin: null }, 'check() 不變：不執行 claude');
  assert.deepEqual(ran, []);
  const ok = await det.probe(claudeAt(BIN));
  assert.equal(ok.ok, true); assert.equal(ok.version, '2.1.0'); assert.equal(ok.bin, BIN); assert.equal(ok.source, 'path'); assert.equal(ok.min, null);
  assert.deepEqual(ran, [[BIN, '--version']]);
  assert.equal(await det.peek(claudeAt(BIN)), ok, 'peek 拿到同一份快取'); assert.equal(ran.length, 1);
  assert.equal(await det.probe(claudeAt(BIN)), ok, '同 key 走快取'); assert.equal(ran.length, 1);
  assert.deepEqual(await det.locate(claudeAt(BIN)), [BIN]); assert.equal(ran.length, 1, 'locate 不執行');
  const fresh = createDetector({ exec, which: async () => [], env: {} });
  const bare = await fresh.probe(claudeAt('claude')); // PATH 上沒有：findClaudeOnPath 回裸字串
  assert.equal(bare.ok, false); assert.equal(bare.reason, 'missing'); assert.match(bare.message, /PATH 上沒有 claude/);
  assert.deepEqual(await fresh.locate(claudeAt('claude')), []);
  const gone = await createDetector({ exec, which: async () => [], env: { CC_CLAUDE_BIN: '/nonexistent/claude' } }).probe(claudeAt('/nonexistent/claude'));
  assert.equal(gone.reason, 'missing'); assert.equal(gone.source, 'env'); assert.match(gone.message, /CC_CLAUDE_BIN/);
  const OTHER = path.join(ROOT, 'probe', 'broken'); fs.writeFileSync(OTHER, '');
  const broken = await createDetector({ exec, which: async () => [], env: {} }).probe(claudeAt(OTHER));
  assert.equal(broken.ok, false); assert.equal(broken.reason, 'broken', '--version 失敗＝無法執行');
  assert.equal(ran.length, 2, '只對存在的那支跑了 --version'); // BIN 一次＋OTHER 一次；bare／gone 沒執行
  // detectAgents：每個可偵測的平行查；兩者都沒有的 adapter（測試註冊的）不偵測、不寫
  const r = await detectAgents([claudeAt(BIN), { id: 'test-x' }], { detector: createDetector({ exec, which: async () => [], env: {} }) });
  assert.deepEqual(r.found, { claude: true });
});

test('找不到 claude 不快取：裝好之後「重新檢查」（probe refresh）不必重開 App 就找得到（PATH 定案後才快取找到的路徑）', { skip: !POSIX && '用 which 與 #!/bin/sh 假指令' }, () => {
  const dir = path.join(ROOT, 'later'), bin = path.join(dir, 'claude'); fs.mkdirSync(dir, { recursive: true });
  const LAUNCH = pathToFileURL(fileURLToPath(new URL('../core/agents/claude/launch.js', import.meta.url))).href;
  const code = `const { claudeBinReady } = await import(${JSON.stringify(LAUNCH)}); const fs = await import('node:fs');
const a = await claudeBinReady();
fs.writeFileSync(${JSON.stringify(bin)}, '#!/bin/sh\\necho 2.0.0\\n', { mode: 0o755 });
const b = await claudeBinReady(); const c = await claudeBinReady();
process.stdout.write(JSON.stringify([a, b, c]));`;
  const env = { ...process.env, PATH: `${dir}:/usr/bin:/bin`, CC_NO_SHELL_PATH: '1', HOME: path.join(ROOT, 'later-home') };
  delete env.CC_CLAUDE_BIN;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 20000 });
  assert.deepEqual(JSON.parse(r.stdout || 'null'), ['claude', bin, bin], r.stderr);
});

// ── 端到端：每個情境一個子行程、一個拋棄式 CC_HOME ──
// 子行程：起真的 server（假 PTY）→ 讀設定、/api/agents、claude 的 detect → 印成一行 JSON → 收掉
const CHILD = `
const { start } = await import(${JSON.stringify(SERVER)});
const srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
const H = { 'x-cc-token': srv.token };
const get = (p) => fetch(srv.url.replace(/\\/$/, '') + p, { headers: H }).then((r) => r.json());
const se = (await get('/api/settings')).settings;
const out = { agents: Object.fromEntries(Object.entries(se.agents).map(([k, v]) => [k, v.enabled])), defaultAgent: se.defaultAgent, backgroundAgent: se.backgroundAgent,
  pluginBase: se.pluginBase, default: (await get('/api/agents')).default, claudeDetect: await get('/api/agents/detect?id=claude') };
await srv.shutdown({ waitPty: true });
process.stdout.write('RESULT ' + JSON.stringify(out) + '\\n');
process.exit(0);
`;
let seq = 0;
function boot({ claude, codex, gemini, settings, noFirstRun = false }) {
  const dir = path.join(ROOT, 'case' + ++seq), cc = path.join(dir, 'cc'), home = path.join(dir, 'home'), calls = path.join(dir, 'calls.log');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(cc, { recursive: true });
  if (settings) { fs.mkdirSync(path.join(cc, 'cc-client'), { recursive: true }); fs.writeFileSync(path.join(cc, 'cc-client', 'v2-settings.json'), JSON.stringify(settings)); }
  // 'log:<版本>'＝被執行就記一行、印版本的假指令；'missing'＝不存在的路徑；其他＝原樣當路徑
  const bin = (name, spec) => {
    if (spec === 'missing') return path.join(dir, 'bin', name);
    if (typeof spec === 'string' && spec.startsWith('log:')) {
      const f = path.join(dir, 'bin', name); fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `#!/bin/sh\necho "${name} $@" >> '${calls}'\necho "${spec.slice(4)}"\n`, { mode: 0o755 });
      return f;
    }
    return spec;
  };
  const env = { ...process.env, CC_HOME: cc, HOME: home, USERPROFILE: home, CC_NO_UPDATE_CHECK: '1', CC_NO_SHELL_PATH: '1',
    CC_CLAUDE_BIN: bin('claude', claude), SP_CLAUDE_BIN: bin('claude', claude), CC_CODEX_BIN: bin('codex', codex), CC_GEMINI_BIN: bin('gemini', gemini),
    CODEX_HOME: path.join(dir, 'codex-home'), GEMINI_CLI_HOME: path.join(dir, 'gemini-home') };
  delete env.CC_NO_FIRST_RUN; delete env.CLAUDE_CONFIG_DIR;
  if (noFirstRun) env.CC_NO_FIRST_RUN = '1';
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], { env, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `子行程沒有結果：${r.status}\n${r.stdout}\n${r.stderr}`);
  let log = []; try { log = fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean); } catch { /* 沒被執行 */ }
  const written = JSON.parse(fs.readFileSync(path.join(cc, 'cc-client', 'v2-settings.json'), 'utf8'));
  return { ...JSON.parse(line.slice(7)), log, written };
}

test('AC9.9：全新安裝、claude 與 gemini 找不到、假 codex 版本合格 → 只啟用 codex，defaultAgent／backgroundAgent 皆 codex，pluginBase:full、pluginsTiered:true（T-038）', () => {
  const r = boot({ claude: 'missing', codex: FAKE_CODEX, gemini: 'missing' });
  assert.deepEqual(r.agents, { claude: false, codex: true, gemini: false });
  assert.equal(r.defaultAgent, 'codex'); assert.equal(r.backgroundAgent, 'codex'); assert.equal(r.default, 'codex');
  assert.equal(r.pluginBase, 'full'); assert.equal(r.written.pluginsTiered, true);
  assert.deepEqual([r.written.agents.claude.enabled, r.written.agents.codex.enabled, r.written.agents.gemini.enabled], [false, true, false], '寫進設定檔');
  assert.equal(r.claudeDetect.required, false); assert.equal(r.claudeDetect.enabled, false);
  assert.equal(r.claudeDetect.result.reason, 'missing', '首次偵測的結果留在快取，設定頁的 Claude 列直接用');
});

test('AC9.9：三個都找不到 → 全部 false（零啟用）、/api/agents default:null、伺服器照常起來', () => {
  const r = boot({ claude: 'missing', codex: 'missing', gemini: 'missing' });
  assert.deepEqual(r.agents, { claude: false, codex: false, gemini: false });
  assert.equal(r.default, null);
  assert.equal(r.pluginBase, 'full'); assert.equal(r.written.pluginsTiered, true);
});

test('AC9.9：codex 版本太舊不算有；claude 找得到且 --version 成功就啟用（不設最低版本），排第一', { skip: !POSIX && '假指令是 #!/bin/sh 腳本' }, () => {
  const r = boot({ claude: 'log:0.0.1 (Claude Code)', codex: 'log:codex-cli 0.1.0', gemini: 'missing' });
  assert.deepEqual(r.agents, { claude: true, codex: false, gemini: false });
  assert.equal(r.defaultAgent, 'claude'); assert.equal(r.backgroundAgent, 'claude');
  assert.deepEqual(r.log.sort(), ['claude --version', 'codex --version'], '只跑 --version，各一次');
});

test('AC9.9：設定檔已存在（沒有 agents 鍵）→ 不偵測（假指令 0 次）、claude 啟用、pluginBase:full', { skip: !POSIX && '假指令是 #!/bin/sh 腳本' }, () => {
  const r = boot({ claude: 'log:2.0.0 (Claude Code)', codex: 'log:codex-cli 0.170.0', gemini: 'missing', settings: { version: 1, theme: 'dark' } });
  assert.deepEqual(r.agents, { claude: true, codex: false, gemini: false });
  assert.equal(r.defaultAgent, 'claude'); assert.equal(r.pluginBase, 'full');
  assert.deepEqual(r.log, [], '既有使用者不偵測：claude／codex 都沒被執行');
  assert.equal(r.claudeDetect.result, null, 'claude 的 detect（GET）不執行 claude');
});

test('CC_NO_FIRST_RUN：全新安裝也不偵測、當成既有使用者的 agent 預設（claude 啟用）；pluginBase 為 full（T-038 全新安裝）', { skip: !POSIX && '假指令是 #!/bin/sh 腳本' }, () => {
  const r = boot({ claude: 'log:2.0.0 (Claude Code)', codex: 'log:codex-cli 0.170.0', gemini: 'missing', noFirstRun: true });
  assert.deepEqual(r.agents, { claude: true, codex: false, gemini: false });
  assert.equal(r.pluginBase, 'full'); assert.equal(r.written.pluginsTiered, true);
  assert.deepEqual(r.log, []);
});

test('Agent 頁（前端 agents-map.js）：最後一個啟用的開關停用（任何 agent 都一樣）；還沒載入不判斷；安裝方式依伺服器平台', async () => {
  const { isLastEnabled, installCmds } = await import('../web/js/agents-map.js');
  const info = { list: [{ id: 'claude' }, { id: 'codex' }, { id: 'gemini' }] };
  const se = (on) => ({ agents: Object.fromEntries(['claude', 'codex', 'gemini'].map((id) => [id, { enabled: on.includes(id) }])) });
  assert.equal(isLastEnabled(info, se(['claude']), 'claude'), true);
  assert.equal(isLastEnabled(info, se(['codex']), 'codex'), true, '只開 codex 的人也不能關 codex');
  assert.equal(isLastEnabled(info, se(['codex']), 'claude'), false, '沒啟用的可以打開');
  assert.equal(isLastEnabled(info, se(['claude', 'codex']), 'claude'), false);
  assert.equal(isLastEnabled(info, se([]), 'claude'), false, '零啟用：都可以打開');
  assert.equal(isLastEnabled({ list: [] }, se(['claude']), 'claude'), false, '還沒載入');
  assert.ok(installCmds('claude', 'win32').includes('irm https://claude.ai/install.ps1 | iex'));
  assert.ok(installCmds('claude', 'darwin').some((c) => c.startsWith('curl ')));
  assert.ok(installCmds('claude', 'darwin').includes('brew install --cask claude-code'));
  assert.ok(installCmds('codex', 'win32')[0].includes('chatgpt.com/codex/install.ps1'));
  for (const id of ['codex', 'gemini']) assert.ok(installCmds(id, 'linux').some((c) => c.startsWith('npm install -g ')), id);
  assert.deepEqual(installCmds('nope', 'linux'), []);
});

// AC12.7（#122）：只用 codex 的全新使用者。子行程起真的 server（假 PTY 記 spawn）→ /api/agents 帶 firstRun → codex 的帳號（假 codex login status）
// → 模擬在外部終端跑完 codex login（假 codex 的狀態檔）→ 再查變「已登入」→ WS start 不帶 agent＝開 codex 分頁。全程不設路徑、模型、思考強度、登入方式
const CHILD_127 = `
import fs from 'node:fs'; import path from 'node:path';
const WebSocket = (await import('ws')).default;
const { start } = await import(${JSON.stringify(SERVER)});
const spawned = [];
const srv = await start({ port: 0, ptySpawn: (bin, args) => { spawned.push([bin, ...args]); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; } });
const H = { 'x-cc-token': srv.token, 'x-cc-agent': 'codex' };
const get = (p) => fetch(srv.url.replace(/\\/$/, '') + p, { headers: H }).then((r) => r.json());
const info = await get('/api/agents');
const before = await get('/api/agents/codex/account');
if (process.env.CODEX_HOME) { fs.mkdirSync(process.env.CODEX_HOME, { recursive: true }); fs.writeFileSync(path.join(process.env.CODEX_HOME, 'fake-login'), 'chatgpt'); }
const after = await get('/api/agents/codex/account');
const ws = new WebSocket(srv.url.replace(/^http/, 'ws').replace(/\\/$/, '') + '/ws?token=' + srv.token);
await new Promise((r) => ws.once('open', r));
const started = await new Promise((r) => { ws.on('message', (m) => { const j = JSON.parse(m); if (j.t === 'started' || j.t === 'error') r(j); }); ws.send(JSON.stringify({ t: 'start', ref: 'a', cols: 80, rows: 24 })); });
ws.close();
const se = (await get('/api/settings')).settings;
await srv.shutdown({ waitPty: true });
process.stdout.write('RESULT ' + JSON.stringify({ firstRun: info.firstRun || null, before: before.login, after: after.login, startedAgent: started.term && started.term.agent, spawned, codex: se.agents.codex }) + '\\n');
process.exit(0);
`;
function boot127({ settings } = {}) {
  const dir = path.join(ROOT, 'case' + ++seq), cc = path.join(dir, 'cc'), home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(cc, { recursive: true });
  if (settings) { fs.mkdirSync(path.join(cc, 'cc-client'), { recursive: true }); fs.writeFileSync(path.join(cc, 'cc-client', 'v2-settings.json'), JSON.stringify(settings)); }
  const env = { ...process.env, CC_HOME: cc, HOME: home, USERPROFILE: home, CC_NO_UPDATE_CHECK: '1', CC_NO_SHELL_PATH: '1',
    CC_CLAUDE_BIN: path.join(dir, 'bin', 'claude'), SP_CLAUDE_BIN: path.join(dir, 'bin', 'claude'), CC_CODEX_BIN: FAKE_CODEX, CC_GEMINI_BIN: path.join(dir, 'bin', 'gemini'),
    CODEX_HOME: path.join(dir, 'codex-home'), GEMINI_CLI_HOME: path.join(dir, 'gemini-home'), FAKE_CODEX_AUTH_LOG: path.join(dir, 'codex.log') };
  delete env.CC_NO_FIRST_RUN; delete env.CLAUDE_CONFIG_DIR; delete env.CC_KEYSTORE_BIN; delete env.FAKE_CODEX_LOGIN;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD_127], { env, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `子行程沒有結果：${r.status}\n${r.stdout}\n${r.stderr}`);
  let log = []; try { log = fs.readFileSync(path.join(dir, 'codex.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* */ }
  return { ...JSON.parse(line.slice(7)), log };
}

test('AC12.7：只用 codex 的全新使用者——首次偵測啟用 codex、/api/agents 帶 firstRun；未登入 → 登入後（下一次查詢）變已登入；新對話不帶 agent 就開 codex；不必設登入方式', () => {
  const r = boot127();
  assert.ok(r.firstRun && typeof r.firstRun.at === 'string'); assert.deepEqual(r.firstRun.enabled, ['codex']);
  assert.deepEqual(r.before, { loggedIn: false, via: null }, '還沒登入：前端第一個畫面開 Agent 頁');
  assert.deepEqual(r.after, { loggedIn: true, via: 'chatgpt' });
  assert.equal(r.startedAgent, 'codex');
  assert.equal(r.spawned.length, 1); assert.equal(r.spawned[0][0], FAKE_CODEX, '新對話開的是 codex');
  assert.equal('authMethod' in r.codex, false, '全程沒有選登入方式'); assert.equal(r.codex.model, 'default');
  assert.ok(r.log.filter((l) => l.argv.join(' ') === 'login status').length >= 2);
});

test('AC12.7：既有使用者（設定檔存在）/api/agents 沒有 firstRun（前端第一個畫面照舊）', () => {
  const r = boot127({ settings: { version: 1, agents: { claude: { enabled: false }, codex: { enabled: true } }, defaultAgent: 'codex' } });
  assert.equal(r.firstRun, null);
});

test('onboardingAgent（前端純邏輯）：只在這次有首次偵測、這台還沒處理過、預設 agent 啟用且有帳號區時回那個 agent', async () => {
  const { onboardingAgent, loginOf } = await import('../web/js/agentpage-map.js');
  const info = { list: [{ id: 'claude' }, { id: 'codex' }, { id: 'gemini' }], firstRun: { at: '2026-11-21T00:00:00.000Z', enabled: ['codex'] } };
  const se = { defaultAgent: 'codex', agents: { claude: { enabled: false }, codex: { enabled: true }, gemini: { enabled: false } } };
  assert.equal(onboardingAgent(info, se, null), 'codex');
  assert.equal(onboardingAgent(info, se, info.firstRun.at), null, '這台處理過了');
  assert.equal(onboardingAgent({ ...info, firstRun: undefined }, se, null), null, '既有使用者');
  assert.equal(onboardingAgent(info, se, null, { hasAccount: () => false }), null);
  assert.equal(onboardingAgent(info, { ...se, defaultAgent: 'claude', agents: { ...se.agents, claude: { enabled: true } } }, null), null, '只用 Claude 的全新安裝：第一個畫面與改動前相同');
  assert.equal(loginOf('codex', { ok: true, login: { loggedIn: false, via: null }, auth: { env: [] } }, se).login, true, '未登入＝開 Agent 頁');
  assert.equal(loginOf('codex', { ok: true, login: { loggedIn: true, via: 'chatgpt' }, auth: { env: [] } }, se).login, false, '已登入＝不開');
});

test('收尾：清掉拋棄式資料夾', () => { fs.rmSync(ROOT, { recursive: true, force: true }); });

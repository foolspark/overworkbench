// T-002 #81：codex adapter 的啟動部分——caps、launch argv、指令偵測（找不到／版本太舊／PATH 上其他同名指令）、
// TermManager 以 sessionId:null 開分頁、偵測不過時不 spawn 只開一個顯示原因的分頁、新對話選 agent 的規則，
// 以及經真 server＋真 PTY＋假 codex（fake-codex.cjs）的端到端：開分頁 → 輸入 → 結束，全程只碰拋棄式 CODEX_HOME（AC8.1）。
// 不執行使用者機器上的 codex：偵測一律帶 CC_CODEX_BIN（設了就不掃 PATH）或注入假的 which／exec。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-codex-'));
const UH = path.join(ROOT, 'home');
const CODEX_HOME = path.join(ROOT, 'codex-home');
const PROJ = path.join(ROOT, 'work', 'proj');
for (const d of [UH, CODEX_HOME, PROJ]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude');
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE; // 設了就不掃 PATH：不會碰到使用者真的 codex

const agents = await import('../core/agents/index.js');
const codex = agents.get('codex');
const { createDetector, parseVersion, compareVersion } = await import('../core/agents/detect.js');
const { pickAgent, launchable } = await import('../core/agents/launchable.js');
const { TermManager } = await import('../core/pty.js');
const web = await import('../web/js/agents-map.js');
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const SID = '81818181-0000-4000-8000-000000000001';

test('registry：codex 註冊在 claude 之後；caps 依 spec（不預先指定 id、第一句後才有檔、唯讀、沒有 Skills）', () => {
  assert.deepEqual(agents.list().map((a) => a.id), ['claude', 'codex', 'gemini']); // gemini 在 codex 之後（#87）
  assert.equal(agents.LEGACY_AGENT, 'claude');
  assert.deepEqual(codex.caps, {
    preassignSessionId: false, sessionFileOn: 'firstMessage', contextWindow: 'rollout', model: true, effort: true,
    lifecycle: { archive: false }, skillsDir: false, store: { mayVanish: false },
  });
  assert.ok(Object.isFrozen(codex) && Object.isFrozen(codex.caps) && Object.isFrozen(codex.requires));
  assert.deepEqual(codex.requires, { cmd: 'codex', env: 'CC_CODEX_BIN', minVersion: '0.170.0' });
  assert.equal(codex.store?.agent, 'codex', 'store（#83）'); assert.ok(codex.tui && codex.catalog, 'tui／catalog（#84，值在 tui-profile.test.js）');
  assert.equal(codex.label, 'Codex CLI'); assert.equal(agents.get('claude').label, 'Claude Code');
});

test('launch：新對話 -m／-c model_reasoning_effort／prefill 最後；不認得的 effort 不帶；resume＝resume <id>；沒有 bin 拋錯', () => {
  const B = '/opt/fake/codex';
  assert.deepEqual(codex.launch({ bin: B, cwd: PROJ }).args, []);
  const r = codex.launch({ mode: 'new', bin: B, cwd: PROJ, model: 'gpt-x', effort: 'high', prefill: '看 README' });
  assert.equal(r.bin, B);
  assert.deepEqual(r.args, ['-m', 'gpt-x', '-c', 'model_reasoning_effort=high', '看 README']);
  assert.equal(r.env.CODEX_HOME, CODEX_HOME, 'CODEX_HOME 照原樣帶');
  assert.deepEqual(codex.launch({ bin: B, effort: 'medium-ish' }).args, [], '不在 efforts 的值不帶');
  assert.deepEqual(codex.launch({ bin: B, effort: 'default' }).args, []);
  assert.deepEqual(codex.launch({ mode: 'resume', sessionId: SID, bin: B, model: 'gpt-x', effort: 'high', prefill: '繼續' }).args, ['resume', SID, '繼續']);
  assert.deepEqual(codex.launch({ mode: 'resume', sessionId: SID, bin: B, target: 'external' }).args, ['resume', SID]);
  assert.deepEqual(codex.launch({ bin: B, target: 'external', model: 'x' }).args, []);
  assert.throws(() => codex.launch({ cwd: PROJ }), /找不到 codex 指令/);
  assert.throws(() => codex.launch({ mode: 'resume', bin: B }), /resume 需要 sessionId/);
  assert.throws(() => codex.launch({ mode: 'fork', bin: B }), /未知的啟動模式/);
});

test('parseVersion／compareVersion', () => {
  assert.equal(parseVersion('codex-cli 0.170.0\n'), '0.170.0');
  assert.equal(parseVersion('codex 0.4.0-alpha.1'), '0.4.0');
  assert.equal(parseVersion('nothing'), null);
  assert.ok(compareVersion('0.170.0', '0.170.0') === 0);
  assert.ok(compareVersion('0.4.0', '0.170.0') < 0);
  assert.ok(compareVersion('1.0.0', '0.170.0') > 0);
  assert.ok(compareVersion('0.171.2', '0.171.10') < 0, '逐段比數字，不是比字串');
});

// 假的 PATH：路徑 → --version 輸出（null＝執行失敗）
function fakeEnv(table, { env = {}, onPath = Object.keys(table) } = {}) {
  const calls = { exec: [], which: 0 };
  const det = createDetector({
    env, platform: 'darwin', exists: (p) => p in table, real: (p) => p,
    which: async () => { calls.which++; return onPath; },
    exec: async (file, args) => { calls.exec.push([file, ...args]); const v = table[file]; if (v == null) throw Object.assign(new Error('boom'), { code: 'EACCES' }); return v; },
  });
  return { det, calls };
}

test('偵測：PATH 上找不到 → missing，訊息「找不到 codex 指令」（AC1.3）', async () => {
  const { det } = fakeEnv({}, { onPath: [] });
  const r = await det.check(codex);
  assert.equal(r.ok, false); assert.equal(r.reason, 'missing'); assert.equal(r.bin, null);
  assert.match(r.message, /找不到 codex 指令/);
  assert.match(r.message, /0\.170\.0/);
});

test('偵測：版本太舊 → 訊息有下限、目前版本與路徑、PATH 上其他同名指令與版本，有合格的就提示可在設定指定（AC1.4）', async () => {
  const { det } = fakeEnv({ '/usr/local/bin/codex': 'codex-cli 0.4.0', '/opt/homebrew/bin/codex': 'codex-cli 0.171.0', '/home/user/.npm/bin/codex': 'codex-cli 0.100.0' });
  const r = await det.check(codex);
  assert.equal(r.ok, false); assert.equal(r.reason, 'old');
  assert.equal(r.bin, '/usr/local/bin/codex'); assert.equal(r.version, '0.4.0'); assert.equal(r.source, 'path');
  assert.match(r.message, /版本太舊，請升級到 0\.170\.0/);
  assert.match(r.message, /目前版本 0\.4\.0（\/usr\/local\/bin\/codex）/);
  assert.match(r.message, /\/opt\/homebrew\/bin\/codex　0\.171\.0（符合，可在「設定 → Agent」指定這一支）/);
  assert.match(r.message, /\/home\/user\/\.npm\/bin\/codex　0\.100\.0（太舊）/);
  assert.equal(r.hint, '/opt/homebrew/bin/codex');
  assert.deepEqual(r.candidates.map((c) => [c.path, c.version, c.ok]), [
    ['/usr/local/bin/codex', '0.4.0', false], ['/opt/homebrew/bin/codex', '0.171.0', true], ['/home/user/.npm/bin/codex', '0.100.0', false]]);
});

test('偵測：設定的路徑優先於 PATH；env 優先於設定且不掃 PATH；結果快取，refresh 或改路徑才重查', async () => {
  const table = { '/usr/local/bin/codex': 'codex-cli 0.4.0', '/opt/homebrew/bin/codex': 'codex-cli 0.171.0' };
  const { det, calls } = fakeEnv(table);
  const r = await det.check(codex, { settingBin: '/opt/homebrew/bin/codex' });
  assert.equal(r.ok, true); assert.equal(r.source, 'setting'); assert.equal(r.bin, '/opt/homebrew/bin/codex'); assert.equal(r.message, '');
  const n = calls.exec.length;
  await det.check(codex, { settingBin: '/opt/homebrew/bin/codex' });
  assert.equal(calls.exec.length, n, '同一組路徑設定：用快取，不再執行 --version');
  assert.equal((await det.peek(codex, { settingBin: '/opt/homebrew/bin/codex' })).ok, true);
  assert.equal(await det.peek(codex, { settingBin: '' }), null, '路徑設定不同：peek 不拿舊結果');
  await det.check(codex, { settingBin: '/opt/homebrew/bin/codex', refresh: true });
  assert.ok(calls.exec.length > n, 'refresh 重查');
  const old = await det.check(codex); // 改回沒有設定：重查，PATH 第一支是舊的
  assert.equal(old.reason, 'old');
  // 設定的路徑不存在：missing，訊息說是設定指定的
  const gone = await det.check(codex, { settingBin: '/nope/codex' });
  assert.equal(gone.reason, 'missing'); assert.match(gone.message, /設定指定的 \/nope\/codex 不存在/);
  assert.equal(gone.bin, '/nope/codex', '設定的路徑不存在：不偷偷改用 PATH 上的');
  assert.equal(gone.hint, '/opt/homebrew/bin/codex', '但 PATH 上合格的那支會出現在提示裡');
  assert.match(gone.message, /\/opt\/homebrew\/bin\/codex　0\.171\.0（符合/);
  // env：不掃 PATH
  const e = fakeEnv(table, { env: { CC_CODEX_BIN: '/opt/homebrew/bin/codex' } });
  const er = await e.det.check(codex, { settingBin: '/usr/local/bin/codex' });
  assert.equal(er.ok, true); assert.equal(er.source, 'env'); assert.equal(e.calls.which, 0, '設了 CC_CODEX_BIN 不掃 PATH');
  assert.deepEqual(er.candidates.map((c) => c.path), ['/opt/homebrew/bin/codex']);
  // --version 執行失敗：broken
  const b = fakeEnv({ '/x/codex': null });
  const br = await b.det.check(codex);
  assert.equal(br.reason, 'broken'); assert.match(br.message, /無法執行 codex（\/x\/codex）：EACCES/);
});

test('偵測：locate 只列路徑、不執行 codex；沒有 requires 的 adapter（claude）不查任何東西', async () => {
  const { det, calls } = fakeEnv({ '/usr/local/bin/codex': 'codex-cli 0.4.0' });
  assert.deepEqual(await det.locate(codex), ['/usr/local/bin/codex']);
  assert.equal(calls.exec.length, 0);
  const c = await det.check(agents.get('claude'));
  assert.equal(c.ok, true); assert.equal(calls.which, 1); assert.equal(calls.exec.length, 0, 'claude 不執行任何指令');
});

test('偵測：真的執行假 codex 的 --version（execFile、argv）；FAKE_CODEX_VERSION 控制版號', async () => {
  const det = createDetector({ env: { CC_CODEX_BIN: FAKE } });
  assert.equal((await det.check(codex)).version, '0.170.0');
  process.env.FAKE_CODEX_VERSION = '0.4.0';
  try { const r = await det.check(codex, { refresh: true }); assert.equal(r.reason, 'old'); assert.equal(r.bin, FAKE); }
  finally { delete process.env.FAKE_CODEX_VERSION; }
  process.env.FAKE_CODEX_VERSION_FAIL = '1';
  try { assert.equal((await det.check(codex, { refresh: true })).reason, 'broken'); }
  finally { delete process.env.FAKE_CODEX_VERSION_FAIL; }
});

test('pickAgent：明確選的要已註冊且啟用（claude 也要，R13）；沒選用 defaultAgent，沒啟用就退回第一個啟用的；一個都沒有就拋錯', () => {
  const se = (codexOn, def = 'claude', claudeOn = true) => ({ defaultAgent: def, agents: { claude: { enabled: claudeOn }, codex: { enabled: codexOn } } });
  assert.equal(pickAgent(undefined, se(false)), 'claude');
  assert.equal(pickAgent(undefined, se(false, 'codex')), 'claude', 'defaultAgent 沒啟用 → 退回 claude');
  assert.equal(pickAgent(undefined, se(true, 'codex')), 'codex');
  assert.equal(pickAgent(undefined, se(true, 'claude', false)), 'codex', 'claude 被關掉時開第一個啟用的');
  assert.equal(pickAgent('codex', se(true)), 'codex');
  assert.throws(() => pickAgent('codex', se(false)), /Codex CLI 還沒啟用/);
  assert.throws(() => pickAgent('claude', se(true, 'codex', false)), /Claude Code 還沒啟用/, 'R13：拿掉「預設 agent 免啟用」的例外');
  assert.throws(() => pickAgent(undefined, se(false, 'claude', false)), /還沒有啟用任何 agent/, '零啟用');
  assert.throws(() => pickAgent('nope', se(true)), /未知的 agent：nope/);
  // 前端同一條規則（agents-map.js）
  const info = { default: 'claude', list: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex CLI' }] };
  assert.deepEqual(web.enabledAgents(info, se(false)), ['claude'], '只啟用 claude：新對話框沒有 agent 欄');
  assert.deepEqual(web.enabledAgents(info, se(true)), ['claude', 'codex']);
  assert.deepEqual(web.enabledAgents(info, { agents: {} }), [], '都沒啟用 → []（R13：不再退回 claude）');
  for (const s of [se(false), se(false, 'codex'), se(true, 'codex'), se(true, 'claude', false), se(true)]) assert.equal(web.newConvAgent(info, s), pickAgent(undefined, s));
  assert.equal(web.newConvAgent(info, se(false, 'claude', false)), null, '零啟用：新對話框沒有預設');
  assert.equal(web.agentLabel(info, 'codex'), 'Codex CLI'); assert.equal(web.agentLabel(info, 'x'), 'x');
});

test('偵測（Windows）：.cmd shim 交給 cmd.exe、路徑是獨立一項；路徑含 cmd 特殊字元就不執行', async () => {
  const calls = [];
  const mk = (p) => createDetector({ env: {}, platform: 'win32', exists: () => true, real: (x) => x, which: async () => [p], exec: async (f, a) => { calls.push([f, ...a]); return 'codex-cli 0.171.0'; } });
  const ok = await mk('C:\\npm\\codex.cmd').check(codex);
  assert.equal(ok.ok, true);
  assert.deepEqual(calls.at(-1).slice(1), ['/d', '/c', 'C:\\npm\\codex.cmd', '--version']);
  const n = calls.length;
  const bad = await mk('C:\\a&b\\codex.cmd').check(codex);
  assert.equal(bad.reason, 'broken'); assert.equal(calls.length, n, '沒有執行');
  await mk('C:\\a&b\\codex.exe').check(codex);
  assert.deepEqual(calls.at(-1), ['C:\\a&b\\codex.exe', '--version'], '.exe 直接 execFile（不經 cmd，特殊字元無妨）');
});

test('launchable：快取說可用、但那支指令之後被移走 → 重查一次，給可讀的原因', async () => {
  let there = true;
  const det = createDetector({ env: {}, platform: 'darwin', exists: () => there, real: (p) => p, which: async () => ['/opt/x/codex'], exec: async () => 'codex-cli 0.171.0' });
  assert.equal((await launchable('codex', { agents: { codex: {} } }, { detector: det, exists: () => there })).bin, '/opt/x/codex');
  there = false;
  const r = await launchable('codex', { agents: { codex: {} } }, { detector: det, exists: () => there });
  assert.match(r.unavailable, /找不到 codex 指令/);
});

test('launchable：claude 不偵測；codex 偵測過才帶 bin，不過就回 unavailable 訊息', async () => {
  const { det, calls } = fakeEnv({ '/opt/homebrew/bin/codex': 'codex-cli 0.171.0' });
  assert.deepEqual(await launchable('claude', {}, { detector: det }), { agent: 'claude' }); // launchable 只管「能不能 spawn」，啟用與否是 pickAgent／resumeAgent 的事
  assert.equal(calls.which + calls.exec.length, 0);
  assert.deepEqual(await launchable('codex', { agents: { codex: {} } }, { detector: det }), { agent: 'codex', bin: '/opt/homebrew/bin/codex' });
  const miss = fakeEnv({}, { onPath: [] });
  const r = await launchable('codex', { agents: { codex: {} } }, { detector: miss.det });
  assert.equal(r.agent, 'codex'); assert.match(r.unavailable, /找不到 codex 指令/); assert.equal(r.bin, undefined);
  await assert.rejects(launchable('nope', {}), /未知的 agent/);
});

test('TermManager：codex 新對話以 sessionId:null 開、spawn 偵測到的 bin；unavailable 不 spawn、開一個已結束的分頁；bySession(null) 不配對', () => {
  const spawned = [];
  const tm = new TermManager({ spawnFn: (bin, args, opts) => { spawned.push({ bin, args, opts }); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; } });
  const t = tm.start({ agent: 'codex', cwd: PROJ, bin: '/opt/fake/codex', model: 'gpt-x', prefill: 'hi' });
  assert.equal(t.sessionId, null); assert.equal(t.agent, 'codex'); assert.equal(t.title, '新對話'); assert.equal(t.alive, true);
  assert.deepEqual(spawned[0].bin, '/opt/fake/codex'); assert.deepEqual(spawned[0].args, ['-m', 'gpt-x', 'hi']);
  assert.equal(spawned[0].opts.cwd, PROJ);
  const t2 = tm.start({ agent: 'codex', cwd: PROJ, bin: '/opt/fake/codex' });
  assert.equal(tm.bySession(null), null, '兩個 null 的分頁不互相撞');
  assert.notEqual(t.id, t2.id);
  tm.write(t.id, '/clear\r'); // codex 的 /clear 走 _watchNewSession（#84）：不進 claude 的 /clear 重綁計時器
  assert.equal(t.clearTimer, null); assert.equal(t.clearedFrom, null);
  // claude 照舊先給 UUID
  const c = tm.start({ cwd: PROJ });
  assert.match(c.sessionId, /^[0-9a-f-]{36}$/); assert.equal(spawned.at(-1).args[0], '--session-id');
  const n = spawned.length;
  const u = tm.start({ agent: 'codex', cwd: PROJ, unavailable: '找不到 codex 指令：PATH 上沒有 codex。\n第二行' });
  assert.equal(spawned.length, n, '不 spawn');
  assert.equal(u.alive, false); assert.equal(u.sessionId, null); assert.equal(u.agent, 'codex'); assert.equal(u.title, 'Codex CLI 無法啟動');
  assert.match(u.screen.snapshot(), /找不到 codex 指令/); assert.match(u.screen.snapshot(), /\r\n\x1b\[31m第二行/);
  assert.equal(tm.write(u.id, 'x'), false); assert.equal(tm.resize(u.id, 80, 20), false);
  assert.equal(tm.busy().length, 0);
  tm.kill(u.id); assert.equal(tm.get(u.id), null);
  tm.killAll();
});

test('沒有 tui 的 agent（#81 時的 codex；之後沒有 TuiProfile 的 adapter）：前端純函式拿到 undefined 時不送任何 claude 專屬按鍵（agents-tui.md「TuiProfile 形狀」的保證）', async () => {
  const m = await import('../web/js/tui-map.js'), sk = await import('../web/js/softkeys-map.js');
  assert.deepEqual(m.injectPlan('x', undefined), [{ d: 'x', wait: 0 }, { d: '\r', wait: m.SUBMIT_GAP_MS }], '不送 \\x13、單行不包 bracketed paste');
  assert.deepEqual(m.sendNowPlan(undefined), [{ d: '\r', wait: 0 }], 'Ctrl+Enter 只送 Enter，不送 \\x18\\x13');
  assert.equal(m.resolveAction({ cmd: 'compact' }, undefined), null, 'canonical 動作不顯示');
  assert.equal(m.resolveAction({ key: 'cycleMode' }, undefined), null);
  assert.deepEqual(m.resolveAction({ text: '解釋專案' }, undefined), { text: '解釋專案', submit: true }, '純文字 App 動作照常');
  assert.equal(m.newlineKey(undefined), null, 'Shift+Enter 交給 xterm');
  assert.equal(sk.softKeySeq('newline', {}), '\x1b\r', '手機鍵列換行：沒帶 tui 走預設 ESC+CR（三家都接受）');
  assert.equal(agents.get('claude').tui.keys.stash, '\x13', 'claude 不受影響');
});

// ── 端到端：真 server＋真 PTY＋假 codex ─────────────────────────────────────
let srv, port, base, H;
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());
const get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    got,
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 8000) => new Promise((resolve, reject) => { const hit = got.find(fn); if (hit) return resolve(hit); waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}
const outOf = (c, id) => c.got.filter((m) => (m.t === 'out' && m.id === id) || (m.t === 'replay' && m.id === id)).map((m) => m.d).join('');

before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown({ waitPty: true }); });

test('端到端：codex 沒啟用 → start 回可讀的錯；/api/agents 帶 label 與 efforts', async () => {
  const info = await get('/api/agents');
  assert.deepEqual(info.list.map((a) => [a.id, a.label]), [['claude', 'Claude Code'], ['codex', 'Codex CLI'], ['gemini', 'Gemini CLI']]);
  assert.equal(info.list[0].efforts, undefined, 'claude 用前端原本那份');
  assert.deepEqual(info.list[1].efforts, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  const d = await get('/api/agents/detect?id=codex');
  assert.equal(d.enabled, false); assert.equal(d.result, null, '沒啟用：不執行 codex'); assert.deepEqual(d.found, [FAKE]);
  // claude（#117）：required:false（開分頁不過偵測）；GET 不執行 claude，只給快取（沒查過＝null）與 binReady 找到的路徑（這裡的 CC_CLAUDE_BIN 不存在）
  assert.deepEqual(await get('/api/agents/detect?id=claude'), { ok: true, agent: 'claude', required: false, enabled: true, min: null, result: null, found: [], notice: null });
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'off', cwd: PROJ, agent: 'codex' });
  const e = await c.next((m) => m.ref === 'off');
  assert.equal(e.t, 'error'); assert.match(e.m, /Codex CLI 還沒啟用/);
  await c.close();
});

test('端到端（AC8.1）：CC_CODEX_BIN＝假 codex＋拋棄式 CODEX_HOME：開 codex 分頁（sessionId:null）→ 輸入 → 結束；不碰 ~/.codex', { skip: process.platform === 'win32' && '真 PTY＋假 codex（node 腳本）在 Windows 的 conpty 起不來' }, async () => {
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: true, model: 'gpt-x', effort: 'high' } } })).ok, true);
  const det = await post('/api/agents/detect', { id: 'codex' });
  assert.equal(det.result.ok, true); assert.equal(det.result.version, '0.170.0'); assert.equal(det.result.source, 'env');
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'cx', cols: 100, rows: 30, cwd: PROJ, agent: 'codex', prefill: '先看 README' });
  const st = await c.next((m) => m.ref === 'cx');
  assert.equal(st.t, 'started', st.m);
  assert.equal(st.term.agent, 'codex'); assert.equal(st.term.sessionId, null); assert.equal(st.term.title, '新對話'); assert.equal(st.term.alive, true);
  const id = st.term.id;
  await c.next(() => /FAKE-CODEX/.test(outOf(c, id)));
  assert.match(outOf(c, id), /args=-m gpt-x -c model_reasoning_effort=high 先看 README home=set/, 'model／effort 取 settings.agents.codex，prefill 最後');
  c.send({ t: 'in', id, d: 'hello codex\r' });
  await c.next(() => /hello codex/.test(outOf(c, id)));
  c.send({ t: 'in', id, d: '/quit\r' });
  const ex = await c.next((m) => m.t === 'exit' && m.id === id);
  assert.equal(ex.code, 0);
  await c.close();
  assert.ok(fs.existsSync(path.join(CODEX_HOME, 'fake-codex-touched')), '假 codex 只在拋棄式 CODEX_HOME 留下記號');
  assert.equal(fs.existsSync(path.join(UH, '.codex')), false, '家目錄底下沒有 .codex');
});

test('端到端（AC1.3／AC1.4）：找不到指令或版本太舊 → 不 spawn，分頁顯示原因；不改開 claude', { skip: process.platform === 'win32' && '假 codex 是 shebang 腳本，Windows 執行不了' }, async () => {
  const c = client(); await c.ready;
  const startDead = async (ref) => {
    c.send({ t: 'start', ref, cols: 100, rows: 30, cwd: PROJ, agent: 'codex' });
    const st = await c.next((m) => m.ref === ref);
    assert.equal(st.t, 'started', st.m);
    assert.equal(st.term.agent, 'codex', '不改開 claude'); assert.equal(st.term.alive, false); assert.equal(st.term.sessionId, null);
    const rp = await c.next((m) => m.t === 'replay' && m.id === st.term.id);
    return { st, text: rp.d };
  };
  process.env.FAKE_CODEX_VERSION = '0.4.0';
  try {
    const det = await post('/api/agents/detect', { id: 'codex' }); // 手動重新檢查
    assert.equal(det.result.reason, 'old');
    const { text } = await startDead('old');
    assert.match(text, /版本太舊，請升級到 0\.170\.0/); assert.match(text, /目前版本 0\.4\.0/); assert.ok(text.includes(FAKE), '目前用的路徑');
    assert.equal(fs.readFileSync(path.join(CODEX_HOME, 'fake-codex-touched'), 'utf8').trim().split('\n').length, 1, '沒有再啟動假 codex');
  } finally { delete process.env.FAKE_CODEX_VERSION; }
  const prev = process.env.CC_CODEX_BIN;
  process.env.CC_CODEX_BIN = path.join(ROOT, 'no-such', 'codex'); // env 值變了：快取的 key 不同，下一次自動重查
  try {
    const { st, text } = await startDead('missing');
    assert.match(text, /找不到 codex 指令/);
    assert.equal(st.term.title, 'Codex CLI 無法啟動');
    const d = await get('/api/agents/detect?id=codex');
    assert.equal(d.result.reason, 'missing');
  } finally { process.env.CC_CODEX_BIN = prev; }
  // 外部終端（沒有 PTY 時，只有 Windows）：codex 偵測不過就不開，也不改開 claude；偵測過了 wt.exe 跑的是 codex
  const require = createRequire(import.meta.url);
  const cp = require('node:child_process');
  const origSpawn = cp.spawn; const origPlat = Object.getOwnPropertyDescriptor(process, 'platform');
  const calls = [];
  cp.spawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { on() { return this; }, unref() {} }; };
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', { ...origPlat, value: 'win32' });
  try {
    process.env.CC_CODEX_BIN = path.join(ROOT, 'no-such', 'codex');
    const bad = await post('/api/external', { cwd: PROJ, agent: 'codex' });
    assert.equal(bad.ok, false); assert.equal(bad.unavailable, true); assert.match(bad.error, /找不到 codex 指令/);
    assert.equal(calls.length, 0, '沒有開任何終端');
    process.env.CC_CODEX_BIN = prev;
    const ok = await post('/api/external', { cwd: PROJ, agent: 'codex' });
    assert.equal(ok.ok, true);
    const wt = calls.filter((x) => x.cmd === 'wt.exe');
    assert.deepEqual(wt.map((x) => x.args), [['-d', PROJ, FAKE]]);
  } finally { Object.defineProperty(process, 'platform', origPlat); cp.spawn = origSpawn; syncBuiltinESMExports(); process.env.CC_CODEX_BIN = prev; }
  await c.close();
});

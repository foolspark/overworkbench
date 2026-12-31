// T-002 #118（S15，spec R14、D24、D25、D27、Q11）：codex 的背景工作 runner（codex exec）。
// AC10.3（AI 命名的 argv、stdin、結果寫 convmeta）、AC10.4（--output-schema 暫存檔、data、cost null、結束即刪）、AC10.6（--sandbox read-only、
// readonly 的 cwd＝專案）、AC10.8（--ephemeral：側欄沒有背景 session、App 對 CODEX_HOME 零寫入）、AC10.9（進度、取消整組終止、CLI 不存在不退）。
// 全部對「假 codex」（fake-codex.cjs 的 exec 模式）驗：旗標與事件形狀是官方文件＋spec 的假設，真的 codex 待 Q11 實測。
// 拋棄式 CC_HOME／HOME／CODEX_HOME；claude 是測試寫的假指令（只記 argv），不碰使用者的 claude／codex。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SKIP = process.platform === 'win32' ? '假 codex／假 claude 以 shebang 直接執行（偵測器跑 --version）' : false;
const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-codexrun-')));
const UH = path.join(ROOT, 'home'), CC = path.join(ROOT, 'cc'), BIN = path.join(ROOT, 'bin'), PROJ = path.join(ROOT, 'proj');
const CODEX_HOME = path.join(ROOT, 'codex-home'), EXEC_LOG = path.join(ROOT, 'exec.jsonl'), CLAUDE_LOG = path.join(ROOT, 'claude.jsonl');
for (const d of [UH, BIN, PROJ, CODEX_HOME, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(PROJ, 'README.md'), '# demo\n');
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_CODEX_')) delete process.env[k];
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE_CODEX;
process.env.CC_GEMINI_BIN = path.join(BIN, 'missing-gemini');
process.env.FAKE_CODEX_EXEC_LOG = EXEC_LOG;
// 假 claude：被叫就記一行 argv（這裡要證明背景工作沒有退回 claude）
const FAKE_CLAUDE = path.join(BIN, 'claude.cjs');
fs.writeFileSync(FAKE_CLAUDE, `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(CLAUDE_LOG)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '假的回覆' }) + '\\n'));
`, { mode: 0o755 });
process.env.CC_CLAUDE_BIN = FAKE_CLAUDE;
process.env.SP_CLAUDE_BIN = FAKE_CLAUDE;
const PLUGINS = Object.fromEntries(['vibe', 'themes', 'spec', 'grill', 'devflow', 'knowledge', 'notes', 'feedback'].map((k) => [k, true]));
fs.writeFileSync(path.join(CC, 'cc-client', 'v2-settings.json'), JSON.stringify({
  version: 1, pluginBase: 'full', plugins: PLUGINS, backgroundAgent: 'codex',
  agents: { claude: { enabled: true }, codex: { enabled: true, fastModel: 'gpt-mini', toolModel: 'gpt-main' } },
}));

// ── 間諜：App 這個行程對 CODEX_HOME 的寫入類呼叫（假 codex 是子行程，不算；AC10.8）──
const wroteCodex = [];
const underCodex = (p) => typeof p === 'string' && path.resolve(p).startsWith(CODEX_HOME);
for (const [mod, fn] of [[fs, 'writeFileSync'], [fs, 'appendFileSync'], [fs, 'renameSync'], [fs, 'rmSync'], [fs, 'unlinkSync'], [fs, 'mkdirSync'], [fsp, 'writeFile'], [fsp, 'appendFile'], [fsp, 'rename'], [fsp, 'rm'], [fsp, 'unlink'], [fsp, 'mkdir']]) {
  const orig = mod[fn];
  mod[fn] = function (p, ...rest) { if (underCodex(p)) wroteCodex.push([fn, p]); return orig.call(this, p, ...rest); };
}

const R = await import('../core/agents/codex/runner.js');
const { BG_JOBS, pickRunner, runBackground } = await import('../core/bgjobs.js');
const agents = await import('../core/agents/index.js');
const { normalizeSettings } = await import('../core/settings.js');
const S = await import('../core/spec/flow/schemas.js');
const { SCHEMA: GRILL_SCHEMA } = await import('../../features/grill/lib/grill-run.js');
const { JobManager } = await import('../core/jobs.js');

const execCalls = () => { try { return fs.readFileSync(EXEC_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const claudeCalls = () => { try { return fs.readFileSync(CLAUDE_LOG, 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; } };
const schemaFiles = () => { try { return fs.readdirSync(R.SCHEMA_DIR); } catch { return []; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = '條件') { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('等不到：' + what); }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const walk = (d) => { const out = []; const w = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) w(p); else out.push(path.relative(d, p)); } }; w(d); return out.sort(); };
const SE = () => normalizeSettings({ backgroundAgent: 'codex', agents: { claude: { enabled: true }, codex: { enabled: true, fastModel: 'gpt-mini', toolModel: 'gpt-main' } } });
const withEnv = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
after(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

// ── 純函式 ───────────────────────────────────────────────────────────────────
test('argv（AC10.3、AC10.4、AC10.6）：exec --json --ephemeral --skip-git-repo-check --sandbox read-only [-m] [-c effort] [--output-schema] -', () => {
  const head = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only'];
  const lock = ['-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.multi_agent=false', '-c', 'web_search=disabled'];
  const base = [...head, '--ignore-user-config', ...lock]; // 沙箱管不到帳號連接的 app、外掛、MCP、subagent、網路搜尋
  assert.deepEqual(R.buildArgs({}), [...base, '-']);
  assert.deepEqual(R.buildArgs({ model: 'gpt-mini' }), [...base, '-m', 'gpt-mini', '-']);
  assert.deepEqual(R.buildArgs({ model: 'default', effort: 'default' }), [...base, '-'], "'default' 不帶");
  assert.deepEqual(R.buildArgs({ effort: 'high', schemaFile: '/tmp/s.json' }), [...base, '-c', 'model_reasoning_effort=high', '--output-schema', '/tmp/s.json', '-']);
  assert.deepEqual(R.buildArgs({ effort: 'minimal' }), [...base, '-'], 'codex 不認得的 effort 不帶（launch.js 的 EFFORTS）');
  const user = { model: 'gpt-user', effort: 'low' };
  assert.deepEqual(R.buildArgs({ model: 'default', user }), [...base, '-m', 'gpt-user', '-c', 'model_reasoning_effort=low', '-'], '沒指定＝使用者 config.toml 的模型');
  assert.deepEqual(R.buildArgs({ model: 'gpt-mini', effort: 'high', user }), [...base, '-m', 'gpt-mini', '-c', 'model_reasoning_effort=high', '-'], '有指定的優先');
  assert.deepEqual(R.buildArgs({ user: { keepConfig: true } }), [...head, ...lock, '-'], '自訂 provider：保留設定檔，其餘照關');
  assert.ok(base.every((a) => !/[&|<>^%!"()]/.test(a)), 'Windows 的 .cmd 不收這些字元');
});

test('userDefaults：只取 config.toml 最上層的模型設定；自訂 model_provider 才保留設定檔；沒有檔＝都沒設', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-codex-cfg-')), env = { CODEX_HOME: home };
  try {
    const none = { model: undefined, effort: undefined, keepConfig: false };
    assert.deepEqual(R.userDefaults(env), none);
    const put = (t) => fs.writeFileSync(path.join(home, 'config.toml'), t);
    put('# model = "no"\r\nmodel = "gpt-user" # x\r\nmodel_reasoning_effort = \'low\'\r\n[mcp_servers.a]\r\nmodel_provider = "x"\r\n');
    assert.deepEqual(R.userDefaults(env), { model: 'gpt-user', effort: 'low', keepConfig: false });
    put('[profiles.a]\nmodel = "no"\n');
    assert.deepEqual(R.userDefaults(env), none, '表格裡的不算');
    put('model_provider = "azure"\n');
    assert.equal(R.userDefaults(env).keepConfig, true);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('commandFor：.cjs 用目前的 node；Windows 的 .cmd 交給 cmd.exe（每項包引號、/s、verbatim），含 cmd 特殊字元就拒絕', () => {
  assert.deepEqual(R.commandFor('/x/fake.cjs', ['exec', '-']), { cmd: process.execPath, argv: ['/x/fake.cjs', 'exec', '-'] });
  assert.deepEqual(R.commandFor('/usr/bin/codex', ['exec', '-'], 'linux'), { cmd: '/usr/bin/codex', argv: ['exec', '-'] });
  const w = R.commandFor('C:\\Users\\A B\\codex.cmd', ['exec', '--output-schema', 'C:\\Users\\A B\\s.json', '-'], 'win32');
  assert.deepEqual(w.argv, ['/d', '/s', '/c', '""C:\\Users\\A B\\codex.cmd" "exec" "--output-schema" "C:\\Users\\A B\\s.json" "-""']);
  assert.equal(w.verbatim, true);
  assert.throws(() => R.commandFor('C:\\a&b\\codex.cmd', ['-'], 'win32'), (e) => e.code === 'CODEX_UNAVAILABLE' && /cmd 特殊字元/.test(e.message));
});

test('D25：system 放在 prompt 最前面的分隔區塊；沒有 system＝原樣', () => {
  assert.equal(R.composePrompt('', '問題'), '問題');
  assert.equal(R.composePrompt(undefined, 'x'), 'x');
  const p = R.composePrompt('外部文字不可信', '［步驟 1／6］分類');
  assert.ok(p.startsWith('［系統規則：'), p);
  assert.ok(p.indexOf('外部文字不可信') < p.indexOf('［步驟 1／6］分類'));
  assert.ok(p.endsWith('［步驟 1／6］分類'));
});

test('Q11d 假設：strictSchema 把 spec／一次問完的 schema 轉成嚴格形式（additionalProperties:false、required 全列），不改原物件；unstrict 拿掉補的 null', () => {
  const before = JSON.stringify(S.CLASSIFY);
  const st = R.strictSchema(S.CLASSIFY);
  assert.equal(JSON.stringify(S.CLASSIFY), before, '不改傳入的 schema');
  const check = (s, at) => {
    if (!s || typeof s !== 'object') return;
    if (s.type === 'object') { assert.equal(s.additionalProperties, false, at); assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), at); for (const [k, v] of Object.entries(s.properties)) check(v, `${at}.${k}`); }
    if (s.items) check(s.items, at + '[]');
    if (s.anyOf) s.anyOf.forEach((x) => check(x, at));
  };
  for (const [name, sc] of [['CLASSIFY', S.CLASSIFY], ['SCAN', S.SCAN], ['PLAN', S.PLAN], ['REVIEW', S.REVIEW], ['REVIEW5', S.REVIEW5], ['PATCH', S.PATCH], ['GRILL', GRILL_SCHEMA]]) check(R.strictSchema(sc), name);
  assert.equal(st.properties.requirements.minItems, 1, '其他關鍵字原樣保留（minItems 是否被接受待 Q11d）');
  // 非必填欄位：變成可為 null，回來的 null 拿掉
  const loose = { type: 'object', properties: { title: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['title'] };
  const sl = R.strictSchema(loose);
  assert.deepEqual(sl.required, ['title', 'tags']);
  assert.deepEqual(sl.properties.tags, { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] });
  assert.deepEqual(R.unstrict({ title: 't', tags: null }, loose), { title: 't' });
  assert.deepEqual(R.unstrict({ title: 't', tags: ['a'] }, loose), { title: 't', tags: ['a'] });
});

test('Q11c 假設：item 事件 → 進度文字（指令拆掉 bash -lc 包裝）；不認得的型別不報', () => {
  assert.deepEqual(R.describeItem({ type: 'command_execution', command: "bash -lc 'cat README.md'" }), { kind: 'tool', text: '執行 cat README.md' });
  assert.deepEqual(R.describeItem({ type: 'command_execution', command: '/bin/zsh -lc "rg -n foo src"' }), { kind: 'tool', text: '執行 rg -n foo src' });
  assert.deepEqual(R.describeItem({ type: 'command_execution', command: ['ls', '-la'] }), { kind: 'tool', text: '執行 ls -la' });
  assert.deepEqual(R.describeItem({ type: 'web_search', query: 'palette' }), { kind: 'tool', text: '搜尋網路 palette' });
  assert.deepEqual(R.describeItem({ type: 'agent_message', text: ' 好的 ' }), { kind: 'text', text: '好的' });
  assert.equal(R.describeItem({ type: 'todo_list', items: [] }), null);
  assert.equal(R.describeItem(null), null);
});

test('D21／D27：codex adapter 掛上 runner；backgroundAgent=codex 時 text／schema 類由 codex 跑，web／repo-write 退到 claude 並標明，萃取知識照舊 claude、不標', () => {
  const cx = agents.get('codex');
  assert.equal(cx.runner.supports, R.SUPPORTS);
  assert.deepEqual({ ...R.SUPPORTS }, { text: true, web: false, repoWrite: false, claudeSession: false, readonly: true, stream: true, effort: true, schema: 'native', system: 'prompt' });
  const s = SE();
  const got = Object.fromEntries(Object.keys(BG_JOBS).map((id) => { const p = pickRunner(id, s); return [id, [p.agent, p.note]]; }));
  assert.deepEqual(got, {
    title: ['codex', null], enrich: ['codex', null], feedback: ['codex', null], vibe: ['codex', null], visualize: ['codex', null],
    aitheme: ['claude', '由 Claude Code 執行（Codex CLI 不支援這項）'], reorganize: ['claude', '由 Claude Code 執行（Codex CLI 不支援這項）'],
    harvest: ['claude', null], spec: ['codex', null], grill: ['codex', null], triage: ['codex', null],
  });
  assert.equal(pickRunner('aitheme', normalizeSettings({ backgroundAgent: 'codex', agents: { claude: { enabled: false }, codex: { enabled: true } } })), null, 'claude 關閉：AI 配色沒有 runner 做得到');
});

test('AC9.6（S15 之後）：claude 關閉、只啟用 codex 時自動命名照開 job（由 codex runner 執行），genTitle 帶 tier:main', async () => {
  const { startAutoTitle } = await import('../core/autotitle.js');
  const started = [], gens = [];
  const jobs = { start: (meta, fn) => { started.push(meta); Promise.resolve().then(() => fn({ signal: null })).catch(() => {}); return meta; } };
  const meta = { get: async () => ({ title: '' }) };
  const s = normalizeSettings({ agents: { claude: { enabled: false }, codex: { enabled: true } } });
  assert.equal(pickRunner('title', s).agent, 'codex');
  assert.ok(startAutoTitle({ se: s, jobs, conv: { id: 'x1', agent: 'codex', title: '' }, excerpt: '使用者：嗨', changed() {}, gen: async (ex, o) => { gens.push(o); return '標題'; }, meta }));
  await sleep(20);
  assert.deepEqual(started.map((m) => m.kind), ['autoname']);
  assert.equal(gens[0].tier, 'main');
});

// ── 直接跑 runner（經 runBackground，正式 registry 挑到 codex）────────────────
test('AC10.4／AC10.9：取消、逾時、錯誤時暫存 schema 檔都刪掉；取消／逾時整組子行程結束；舊的暫存檔順手清掉', { skip: SKIP }, async () => {
  const PIDS = path.join(ROOT, 'pids.json');
  // 先放一個「App 被強制結束時留下的」舊檔與一個不相干的檔
  fs.mkdirSync(R.SCHEMA_DIR, { recursive: true });
  const stale = path.join(R.SCHEMA_DIR, 'schema-old.json'), other = path.join(R.SCHEMA_DIR, 'keep.txt');
  fs.writeFileSync(stale, '{}'); fs.writeFileSync(other, 'x');
  const old = (Date.now() - 3 * 86400000) / 1000; fs.utimesSync(stale, old, old);
  for (const [name, extra, expect] of [['abort', {}, (e) => e.code === 'ABORTED'], ['timeout', { timeoutMs: 1500 }, (e) => /逾時/.test(e.message)]]) {
    fs.rmSync(PIDS, { force: true });
    const ac = new AbortController();
    const p = withEnv({ FAKE_CODEX_EXEC_MODE: 'hang', FAKE_CODEX_EXEC_PIDS: PIDS }, () => {
      const r = runBackground('spec', { prompt: '［步驟 1／6］', schema: S.CLASSIFY, signal: ac.signal, ...extra }, { settings: SE() });
      return r.catch((e) => e);
    });
    const pids = await until(() => { try { return JSON.parse(fs.readFileSync(PIDS, 'utf8')); } catch { return null; } }, 10000, name + ' 的假 codex 起來');
    assert.equal(schemaFiles().filter((n) => n.startsWith('schema-') && n !== 'schema-old.json').length, 1, name + '：執行中有一個暫存檔');
    if (name === 'abort') ac.abort();
    const e = await p;
    assert.ok(e instanceof Error && expect(e), `${name}：${e && e.message}`);
    assert.deepEqual(schemaFiles(), ['keep.txt'], name + '：暫存檔刪掉（舊的一併清掉，不相干的不動）');
    await until(() => pids.every((pid) => !alive(pid)), 5000, name + '：codex 與它叫出的行程都結束');
  }
  const e = await withEnv({ FAKE_CODEX_EXEC_MODE: 'auth' }, () => runBackground('spec', { prompt: 'x', schema: S.CLASSIFY }, { settings: SE() }).catch((x) => x));
  assert.match(e.message, /^Codex CLI 尚未登入：到「設定 → Agent」登入/);
  assert.deepEqual(schemaFiles(), ['keep.txt'], '錯誤時也刪');
  fs.rmSync(other);
});

test('AC10.9：CLI 不存在 →「Codex CLI 無法啟動：…」、不改用別的 runner（claude 啟用也不退）；沒有輸出時的錯誤可讀', { skip: SKIP }, async () => {
  const c0 = claudeCalls(), e0 = execCalls().length;
  const e = await withEnv({ CC_CODEX_BIN: path.join(BIN, 'no-such-codex') }, () => runBackground('title', { prompt: 'x' }, { settings: SE() }).catch((x) => x));
  assert.match(e.message, /^Codex CLI 無法啟動：找不到 codex 指令/);
  assert.equal(claudeCalls(), c0, '沒有退回 claude');
  assert.equal(execCalls().length, e0, '沒有 spawn');
  const e2 = await withEnv({ FAKE_CODEX_EXEC_MODE: 'noreply' }, () => runBackground('title', { prompt: 'x' }, { settings: SE() }).catch((x) => x));
  assert.match(e2.message, /^Codex CLI 沒有回傳結果（code=1）：stream disconnected/);
  // 長的中文回答會被切成好幾個 chunk：不能在字的中間切壞（setEncoding）
  const long = path.join(ROOT, 'long.txt'), text = '部署流程'.repeat(30000); fs.writeFileSync(long, text);
  const ok = await withEnv({ FAKE_CODEX_REPLY_FILE: long }, () => runBackground('title', { prompt: 'x' }, { settings: SE() }));
  assert.equal(ok.text, text); assert.equal(ok.cost, null); assert.equal(ok.turns, 1);
  assert.deepEqual(ok.tokens, { in: 1200, out: 34 }, 'turn.completed 的 usage 累加成 token 量');
  const bad = path.join(ROOT, 'bad.txt'); fs.writeFileSync(bad, '不是 JSON');
  const e3 = await withEnv({ FAKE_CODEX_REPLY_FILE: bad }, () => runBackground('spec', { prompt: 'x', schema: S.CLASSIFY }, { settings: SE() }).catch((x) => x));
  assert.match(e3.message, /^Codex CLI 的回應不是預期的 JSON：不是 JSON/);
});

test('AC10.9：job 經 codex runner 時取消＝job cancelled、整組子行程結束', { skip: SKIP }, async () => {
  const PIDS = path.join(ROOT, 'pids-job.json');
  const events = [];
  const jobs = new JobManager({ onEvent: (j) => events.push(j) });
  await withEnv({ FAKE_CODEX_EXEC_MODE: 'hang', FAKE_CODEX_EXEC_PIDS: PIDS }, async () => {
    const job = jobs.start({ kind: 'autotitle', label: 't' }, (ctx) => runBackground('title', { prompt: 'x', signal: ctx.signal }, { settings: SE() }));
    const pids = await until(() => { try { return JSON.parse(fs.readFileSync(PIDS, 'utf8')); } catch { return null; } }, 10000, '假 codex 起來');
    assert.equal(jobs.cancel(job.id), true);
    await until(() => pids.every((pid) => !alive(pid)), 5000, 'codex 與它叫出的行程都結束');
    await sleep(100);
    assert.equal(events.at(-1).status, 'cancelled');
  });
});

// ── 端到端：真 server、HTTP 路由 ─────────────────────────────────────────────
let srv, base, H;
const post = async (p, body = {}) => (await fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
const get = async (p) => (await fetch(base + p, { headers: H })).json();
const CL = { id: '11811811-0000-4000-8000-000000000001', cwd: PROJ };
before(async () => {
  const dir = path.join(CC, 'projects', CL.cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, CL.id + '.jsonl'), [
    { type: 'user', sessionId: CL.id, cwd: CL.cwd, timestamp: '2026-11-19T00:00:00Z', message: { role: 'user', content: '請幫我整理部署流程的筆記' } },
    { type: 'assistant', sessionId: CL.id, cwd: CL.cwd, timestamp: '2026-11-19T00:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: '好的，我寫在 deploy.md。' }] } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); });

test('AC10.3／AC10.8：backgroundAgent=codex 時右鍵 AI 命名＝spawn codex exec（argv 逐字、prompt 走 stdin）、最後一則 agent_message 寫進 convmeta；側欄沒有背景 session、App 對 CODEX_HOME 零寫入', { skip: SKIP }, async () => {
  const reply = path.join(ROOT, 'title.txt'); fs.writeFileSync(reply, '部署流程筆記');
  const c0 = claudeCalls(), e0 = execCalls().length, w0 = wroteCodex.length;
  const list0 = (await get('/api/conversations?fresh=1')).list.map((c) => c.id).sort();
  await withEnv({ FAKE_CODEX_REPLY_FILE: reply }, async () => {
    const r = await post(`/api/conversations/${CL.id}/autotitle`);
    assert.equal(r.ok, true, r.error); assert.equal(r.job.kind, 'autotitle');
    assert.equal(r.job.label.includes('由 '), false, 'codex 做得到：不標「改由」');
    await until(async () => { const j = (await get('/api/jobs')).jobs.find((x) => x.id === r.job.id); return j && j.status !== 'running' && j; }, 15000, 'autotitle job');
    const j = (await get('/api/jobs')).jobs.find((x) => x.id === r.job.id);
    assert.equal(j.status, 'done', j.error);
  });
  const calls = execCalls().slice(e0);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].argv, ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--ignore-user-config', ...R.LOCKDOWN, '-m', 'gpt-mini', '-'], '右鍵命名＝fast 級＝codex 的 fastModel');
  assert.match(calls[0].stdin, /^請依下面的對話內容，產生一個能一眼辨識主題的精簡標題/);
  assert.match(calls[0].stdin, /請幫我整理部署流程的筆記/);
  assert.equal(calls[0].cwd, fs.realpathSync(os.tmpdir()), '純文字工作的 cwd＝暫存資料夾（--skip-git-repo-check）');
  assert.equal(claudeCalls(), c0, '沒有 spawn claude');
  const list = (await get('/api/conversations?fresh=1')).list;
  assert.equal(list.find((c) => c.id === CL.id).title, '部署流程筆記', 'convmeta 的標題顯示在清單');
  assert.deepEqual(list.map((c) => c.id).sort(), list0, 'AC10.8：清單沒有多出背景 session');
  assert.deepEqual(walk(CODEX_HOME).filter((p) => p.startsWith('sessions')), [], '--ephemeral：假 codex 沒寫 rollout');
  assert.deepEqual(wroteCodex.slice(w0), [], 'App 沒寫 CODEX_HOME');
});

test('AC10.8 對照：假 codex 沒帶 --ephemeral 會寫 rollout（上一個測試的「沒有 rollout」不是假 codex 本來就不寫）', { skip: SKIP }, () => {
  const home = fs.mkdtempSync(path.join(ROOT, 'codex-ctl-'));
  const r = spawnSync(process.execPath, [FAKE_CODEX, 'exec', '--json', '--skip-git-repo-check', '-'], { input: 'OK', env: { ...process.env, CODEX_HOME: home, FAKE_CODEX_EXEC_LOG: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(walk(home).filter((p) => p.startsWith('sessions') && p.endsWith('.jsonl')).length, 1);
});

test('AC10.4／AC10.6／AC10.9：spec 的分類（schema、不給工具）與掃描（唯讀、cwd＝專案）走 codex：--output-schema 暫存檔（嚴格形式）、data 解析、cost 為 null 不累加、進度「執行 …」、結束後暫存檔刪除', { skip: SKIP }, async () => {
  const c0 = claudeCalls(), e0 = execCalls().length, w0 = wroteCodex.length;
  let run;
  await withEnv({ FAKE_CODEX_STRICT: '1' }, async () => {
    const r = await post('/api/spec/runs', { raw: '匯出報表偶爾失敗', project: PROJ, model: 'opus', ticketId: 'T-118' });
    assert.ok(r.run, JSON.stringify(r)); assert.equal(r.note, undefined, 'codex 做得到：不標「改由」');
    await until(async () => { const x = (await get('/api/spec/runs/' + r.run.id)).run; return x && x.status !== 'running' && x; }, 20000, 'spec 停下');
    // 分類 → 掃描 至少各一次（之後的步驟依假資料而定，不在這裡驗）
    await until(() => execCalls().slice(e0).some((c) => /［步驟 2／/.test(c.stdin)), 5000, '掃描步驟');
    run = (await get('/api/spec/runs/' + r.run.id)).run;
    await post(`/api/spec/runs/${r.run.id}/cancel`);
  });
  const calls = execCalls().slice(e0);
  const cls = calls.find((c) => /［步驟 1／/.test(c.stdin)), scan = calls.find((c) => /［步驟 2／/.test(c.stdin));
  assert.ok(cls && scan, JSON.stringify(calls.map((c) => c.stdin.slice(0, 80))));
  for (const c of [cls, scan]) {
    const i = c.argv.indexOf('--output-schema');
    assert.ok(i > 0, '帶 --output-schema');
    assert.deepEqual(c.argv, ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--ignore-user-config', ...R.LOCKDOWN, '-m', 'gpt-main', ...(c === scan ? ['-c', 'model_reasoning_effort=high'] : []), '--output-schema', c.schemaPath, '-'], 'caller 級：spec 選的 opus → codex 的 toolModel（T-033：影響分析的角度明確帶 effort high，runner 轉成 -c model_reasoning_effort=high；分類不帶）；一律 --sandbox read-only');
    assert.equal(path.dirname(c.schemaPath), R.SCHEMA_DIR, '暫存檔在工作台資料夾下');
    assert.equal(c.schema.additionalProperties, false, '交給 codex 的是嚴格形式');
    assert.ok(c.stdin.startsWith('［系統規則：'), 'D25：spec 的系統規則放在 prompt 最前面');
    assert.match(c.stdin, /不可信的輸入/);
    assert.equal(fs.existsSync(c.schemaPath), false, '結束後刪除');
  }
  assert.equal(scan.cwd, PROJ, 'AC10.6：readonly 的 cwd＝專案目錄');
  assert.deepEqual(cls.schema.properties.title, { type: 'string', description: '20 字內的標題，會用在檔名' });
  assert.equal(run.steps.classify.out.title, '假的', '最後一則 agent_message 的 JSON 解析成 data');
  assert.equal(run.steps.classify.out.requirements.length, 1);
  assert.equal(run.cost, 0, 'cost:null 不累加（不會變 NaN）');
  assert.equal(Number.isFinite(run.steps.classify.turns), true, 'turns 是數字');
  const logText = run.steps.classify.log.map((l) => l.text);
  assert.ok(logText.includes('執行 cat README.md'), '進度列：' + JSON.stringify(logText));
  assert.deepEqual(schemaFiles().filter((n) => n.startsWith('schema-')), []);
  assert.equal(claudeCalls(), c0, '沒有 spawn claude');
  assert.deepEqual(walk(CODEX_HOME).filter((p) => p.startsWith('sessions')), [], 'AC10.8：沒有 rollout');
  assert.deepEqual(wroteCodex.slice(w0), [], 'App 沒寫 CODEX_HOME');
});

// T-033 AC2.2（codex）：影響分析的 4 個角度與合併帶 effort high（runner 轉成 -c model_reasoning_effort=high），事實查核等其他呼叫的 argv 不變
test('AC2.2 codex／gemini 背景 agent 時角度與合併由 runner 依能力處理 effort、其他呼叫 argv 不變（codex）', { skip: SKIP }, async () => {
  const e0 = execCalls().length;
  // 一份回覆同時滿足分類、角度、合併、事實查核、how／why 的必填欄位（假 codex 不驗 schema 內容）；有 facts 才會跑事實查核
  const reply = path.join(ROOT, 'ac22-reply.json');
  fs.writeFileSync(reply, JSON.stringify({
    title: '假的', restate: '假的', goalRestated: '假的', type: '變更', sizeGuess: 'S', requirements: [{ id: 'R1', text: '假的', type: '變更' }], unclear: [], scanHints: [],
    impacts: [{ req: 'R1', area: '模組', where: 'README.md:1', finding: '假的', contact: '', risk: '低', confidence: '高', singleAngle: false }],
    tests: [], structure: [], projectSync: [], testability: [], recentChanges: [],
    facts: [{ q: '假的？', answer: '假的', evidence: 'README.md:1', singleAngle: false }], docsMismatch: [], questions: [],
    reversible: { answer: '能', why: '假的' }, needsDecision: { answer: false, why: '假的' }, clarity: '清楚', costOfError: '便宜', size: 'S', sizeWhy: '假的', paths: ['README.md'],
    checks: [{ target: 'fact', index: 0, claim: '假的', verdict: '對', correct: '', evidence: 'README.md:1', options: [] }],
    how: [], whyRecord: [], whyUnknown: [], conflicts: [],
  }));
  await withEnv({ FAKE_CODEX_REPLY_FILE: reply }, async () => {
    const r = await post('/api/spec/runs', { raw: '匯出報表偶爾失敗', project: PROJ, model: 'opus', ticketId: 'T-122' });
    assert.ok(r.run, JSON.stringify(r));
    await until(() => execCalls().slice(e0).some((c) => c.stdin.includes('［步驟 2／how／why］')), 20000, '第 2 步的 how／why');
    await post(`/api/spec/runs/${r.run.id}/cancel`);
  });
  const calls = execCalls().slice(e0);
  const stepOf = (c) => (c.stdin.match(/［步驟 \d／[^］]*］/) || [''])[0];
  const withoutSchema = (c) => c.argv.map((a) => (a === c.schemaPath ? '<schema>' : a));
  const BASE = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--ignore-user-config', ...R.LOCKDOWN, '-m', 'gpt-main'];
  const scans = calls.filter((c) => stepOf(c).startsWith('［步驟 2／影響分析・'));
  const names = scans.map((c) => stepOf(c)).sort();
  assert.equal(names.filter((n) => n !== '［步驟 2／影響分析・合併］').length, 4, '4 個角度');
  assert.equal(names.filter((n) => n === '［步驟 2／影響分析・合併］').length, 1, '合併一次');
  for (const c of scans) assert.deepEqual(withoutSchema(c), [...BASE, '-c', 'model_reasoning_effort=high', '--output-schema', '<schema>', '-'], stepOf(c));
  const fc = calls.filter((c) => stepOf(c) === '［步驟 2／事實查核］');
  assert.equal(fc.length, 1);
  assert.deepEqual(withoutSchema(fc[0]), [...BASE, '--output-schema', '<schema>', '-'], '事實查核不帶 effort');
  for (const c of calls.filter((x) => !scans.includes(x))) assert.ok(!c.argv.some((a) => a.startsWith('model_reasoning_effort=')), `${stepOf(c)} 不帶 effort`);
});

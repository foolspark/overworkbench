// T-002：agent registry 與各 adapter 的單元測試（拋棄式家目錄，不讀使用者真的 ~/.claude）。
// 端到端的 argv／env 快照在 claude-launch.test.js；這裡測 launch() 的契約本身。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-agents-'));
const UH = path.join(ROOT, 'home');
fs.mkdirSync(UH, { recursive: true });
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude');
const agents = await import('../core/agents/index.js');
const { pickClaudeBin, interactiveEnv } = await import('../core/agents/claude/launch.js');
const { openTerminal, macTerminalArgs } = await import('../core/reveal.js');
after(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

const SID = '76767676-1111-4000-8000-000000000001';
const CWD = path.join(ROOT, 'proj');
fs.mkdirSync(CWD, { recursive: true });
const claude = agents.get('claude');
const relayOf = (args) => { const i = args.indexOf('--settings'); return i < 0 ? null : JSON.parse(args[i + 1]).statusLine; };

test('registry：LEGACY_AGENT 是 claude；get() 沒有預設參數、不認得的 id 回 null；list 依註冊順序', () => {
  assert.equal(agents.LEGACY_AGENT, 'claude');
  assert.equal('DEFAULT_AGENT' in agents, false, '舊名在 S11（#115）刪掉：一律 LEGACY_AGENT 或 defaultAgentOf');
  assert.equal(agents.get(), null, 'R13：省略 id 不再等於 claude'); assert.equal(agents.get('claude'), claude); assert.equal(claude.id, 'claude');
  assert.equal(agents.get('codex').id, 'codex', '#81 註冊了 codex'); assert.equal(agents.has('claude'), true); assert.equal(agents.has('nope'), false);
  assert.equal(agents.get('nope'), null);
  assert.deepEqual(agents.list().map((a) => a.id), ['claude', 'codex', 'gemini']); // gemini：#87
  agents.list().push('x'); assert.equal(agents.list().length, 3, 'list() 回副本');
});

test('caps：claude 的值照現況，整份凍結、只含布林／枚舉', () => {
  assert.deepEqual(claude.caps, {
    preassignSessionId: true, sessionFileOn: 'spawn', contextWindow: 'relay', model: true, effort: true,
    lifecycle: { archive: true }, skillsDir: true, store: { mayVanish: false },
  });
  assert.ok(Object.isFrozen(claude.caps) && Object.isFrozen(claude.caps.lifecycle) && Object.isFrozen(claude.caps.store));
  assert.ok(Object.isFrozen(claude));
  const leaves = (o) => Object.values(o).flatMap((v) => (v && typeof v === 'object' ? leaves(v) : [v]));
  for (const v of leaves(claude.caps)) assert.ok(typeof v === 'boolean' || /^[a-z][A-Za-z]*$/.test(v), String(v));
});

test('launch 新對話：--session-id → --model → --effort → statusline relay → prefill 最後', () => {
  const r = claude.launch({ mode: 'new', sessionId: SID, cwd: CWD, model: 'opus', effort: 'high', prefill: 'hi' });
  assert.equal(r.bin, process.env.CC_CLAUDE_BIN);
  assert.deepEqual(r.args.slice(0, 6), ['--session-id', SID, '--model', 'opus', '--effort', 'high']);
  assert.equal(r.args[6], '--settings'); assert.equal(r.args[8], 'hi'); assert.equal(r.args.length, 9);
  const sl = relayOf(r.args);
  assert.equal(sl.type, 'command'); assert.match(sl.command, /statusline-relay\.cjs" "[^"]+"$/, '沒有使用者 statusLine：只掛轉接');
  // 沒有 model／effort／prefill：不帶對應旗標
  assert.deepEqual(claude.launch({ mode: 'new', sessionId: SID, cwd: CWD }).args.slice(0, 3), ['--session-id', SID, '--settings']);
  assert.equal(claude.launch({ sessionId: SID, cwd: CWD }).args[0], '--session-id', 'mode 預設 new');
});

test('launch resume：-r <id>、忽略 model／effort，prefill 照帶在最後', () => {
  const r = claude.launch({ mode: 'resume', sessionId: SID, cwd: CWD, model: 'opus', effort: 'max', prefill: '繼續' });
  assert.deepEqual([r.args[0], r.args[1], r.args[2], r.args.at(-1)], ['-r', SID, '--settings', '繼續']);
  assert.equal(r.args.length, 5); assert.ok(!r.args.includes('--model') && !r.args.includes('--effort'));
});

test('launch：relay 依 cwd 找使用者原本的 statusLine（專案層優先），組不出來不擋啟動', () => {
  const proj = path.join(ROOT, 'proj-sl');
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo p', padding: 1 } }));
  const sl = relayOf(claude.launch({ mode: 'new', sessionId: SID, cwd: proj }).args);
  assert.equal(sl.padding, 1);
  assert.equal(Buffer.from(sl.command.split(' ').pop(), 'base64').toString('utf8'), 'echo p');
  // cwd 不是字串 → ctxwin 拋錯 → 不帶 --settings，其餘照舊
  assert.deepEqual(claude.launch({ mode: 'new', sessionId: SID, cwd: 123, prefill: 'x' }).args, ['--session-id', SID, 'x']);
});

test('launch target external：新對話不帶任何旗標、resume 只帶 -r；不掛 relay', () => {
  assert.deepEqual(claude.launch({ mode: 'new', cwd: CWD, model: 'opus', prefill: 'x', target: 'external' }).args, []);
  assert.deepEqual(claude.launch({ mode: 'resume', sessionId: SID, cwd: CWD, target: 'external' }).args, ['-r', SID]);
});

test('launch：壞參數直接拋錯（不猜）', () => {
  assert.throws(() => claude.launch({ mode: 'fork', sessionId: SID }), /啟動模式/);
  assert.throws(() => claude.launch({ mode: 'resume' }), /sessionId/);
  assert.throws(() => claude.launch({ mode: 'resume', target: 'external' }), /sessionId/);
  assert.throws(() => claude.launch({ mode: 'new' }), /preassignSessionId/);
  assert.throws(() => claude.launch({ mode: 'new', sessionId: SID, target: 'tmux' }), /啟動目標/);
});

test('launch env：去掉上層 claude session 的身分變數、其餘保留、不動 process.env', () => {
  process.env.CLAUDECODE = '1'; process.env.CLAUDE_CODE_CHILD_SESSION = '1'; process.env.CC_AGENTS_KEEP = 'k';
  try {
    const { env } = claude.launch({ mode: 'new', sessionId: SID, cwd: CWD });
    assert.equal(env.CLAUDECODE, undefined); assert.equal(env.CLAUDE_CODE_CHILD_SESSION, undefined);
    assert.equal(env.CC_AGENTS_KEEP, 'k'); assert.equal(process.env.CLAUDECODE, '1');
    assert.deepEqual(interactiveEnv({ CLAUDE_PID: '9', A: 'b' }), { A: 'b' });
  } finally { delete process.env.CLAUDECODE; delete process.env.CLAUDE_CODE_CHILD_SESSION; delete process.env.CC_AGENTS_KEEP; }
});

test('CC-74 自動壓縮：觸發點換成視窗（＋33000）放進啟動環境；新對話與 resume 都帶；0／沒給／外部終端不帶', () => {
  const W = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
  const prev = process.env[W]; delete process.env[W];
  try {
    assert.equal(claude.launch({ mode: 'new', sessionId: SID, cwd: CWD, autoCompactAt: 120000 }).env[W], '153000');
    assert.equal(claude.launch({ mode: 'resume', sessionId: SID, cwd: CWD, autoCompactAt: 67000 }).env[W], '100000', '最小觸發點＝claude 收的最小視窗');
    assert.equal(W in claude.launch({ mode: 'new', sessionId: SID, cwd: CWD, autoCompactAt: 0 }).env, false, '0＝關閉，不帶變數');
    assert.equal(W in claude.launch({ mode: 'new', sessionId: SID, cwd: CWD }).env, false);
    assert.equal(W in claude.launch({ mode: 'resume', sessionId: SID, cwd: CWD, target: 'external', autoCompactAt: 120000 }).env, false, '外部終端不帶');
    assert.equal(claude.launch({ mode: 'new', sessionId: SID, cwd: CWD, autoCompactAt: 120000 }).args.some((a) => /COMPACT/.test(a)), false, '不上命令列');
  } finally { if (prev !== undefined) process.env[W] = prev; }
});

test('pickClaudeBin（Windows shim）：有 exe 用 exe；只有 npm shim 時改指 node_modules 裡的 claude.exe；都沒有沿用第一筆', () => {
  const npm = path.join(ROOT, 'npm');
  const real = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  fs.mkdirSync(path.dirname(real), { recursive: true });
  for (const f of [real, path.join(npm, 'claude'), path.join(npm, 'claude.cmd')]) fs.writeFileSync(f, '');
  const win = { platform: 'win32' };
  assert.equal(pickClaudeBin([path.join(ROOT, 'x', 'claude.exe'), path.join(npm, 'claude')], win), path.join(ROOT, 'x', 'claude.exe'));
  assert.equal(pickClaudeBin([path.join(npm, 'claude'), path.join(npm, 'claude.cmd')], win), real);
  assert.equal(pickClaudeBin([path.join(ROOT, 'nope', 'claude')], win), path.join(ROOT, 'nope', 'claude'));
  assert.equal(pickClaudeBin([path.join(npm, 'claude')], { platform: 'darwin' }), path.join(npm, 'claude'), '非 Windows 不找 shim');
});

test('openTerminal：Windows 開 wt.exe（argv＝-d <cwd> <bin> ...args，env 原樣交出）；Linux 不問 launch()', () => {
  const calls = []; const run = (...a) => { calls.push(a); return {}; };
  const l = claude.launch({ mode: 'resume', sessionId: SID, cwd: CWD, target: 'external' });
  assert.equal(openTerminal(CWD, () => l, { platform: 'win32', run }), true);
  assert.deepEqual(calls[0].slice(0, 2), ['wt.exe', ['-d', CWD, l.bin, '-r', SID]]);
  assert.equal(calls[0][2].env, l.env);
  openTerminal(undefined, () => ({ bin: 'b' }), { platform: 'win32', run });
  assert.deepEqual(calls[1][1], ['-d', '.', 'b']);
  let asked = 0;
  assert.equal(openTerminal(CWD, () => { asked++; return l; }, { platform: 'linux', run }), false);
  assert.equal(asked, 0, 'Linux 不找指令（只給複製）'); assert.equal(calls.length, 2);
});

// #122（D31）：macOS 經 osascript 叫 Terminal.app。一律注入假 spawn 斷言 argv（不可在這台開真的 Terminal.app）
test('openTerminal（macOS）：osascript＋macTerminalArgs、以結束碼判斷；unset 拼成 env -u 前綴、osascript 的 env 也拿掉；測試環境沒注入 run＝false 且不問 launch()', async () => {
  const { EventEmitter } = await import('node:events');
  const calls = [];
  const fake = (code) => (cmd, args, opts) => { calls.push({ cmd, args, opts }); const c = new EventEmitter(); setImmediate(() => c.emit('close', code)); return c; };
  const env = { PATH: '/usr/bin', OPENAI_API_KEY: 'x-sentinel-1', KEEP: '1' };
  assert.equal(await openTerminal('/tmp/proj', () => ({ bin: '/opt/codex', args: ['login'], env }), { platform: 'darwin', run: fake(0), unset: ['OPENAI_API_KEY', 'CODEX_API_KEY'] }), true);
  assert.equal(calls[0].cmd, 'osascript');
  assert.deepEqual(calls[0].args, macTerminalArgs('/tmp/proj', ['/opt/codex', 'login'], ['OPENAI_API_KEY', 'CODEX_API_KEY']));
  assert.match(calls[0].args[1], /env' '-u' 'OPENAI_API_KEY' '-u' 'CODEX_API_KEY' '\/opt\/codex' 'login'/);
  assert.deepEqual(Object.keys(calls[0].opts.env).sort(), ['KEEP', 'PATH']);
  assert.equal(await openTerminal('/tmp/proj', () => ({ bin: '/opt/codex', args: [] }), { platform: 'darwin', run: fake(1) }), false, '沒給「控制 Terminal」權限（非 0）＝false');
  assert.ok(!calls[1].args[1].includes('env'), '沒有要拿掉的＝沒有前綴');
  let asked = 0;
  assert.ok(process.env.CC_HOME, '這支測試在 CC_HOME 下跑');
  assert.equal(await openTerminal('/tmp/proj', () => { asked++; return { bin: 'x' }; }, { platform: 'darwin' }), false);
  assert.equal(asked, 0, 'fail-closed：不找指令、不 spawn osascript');
});

test('AC1.2：TermManager 不再直接引用 claude 的 bin／env／relay，也沒有 extraArgs', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../core/pty.js', import.meta.url)), 'utf8');
  for (const re of [/claudeBin/, /interactiveEnv/, /relayArgs/, /extraArgs/, /from '\.\/claude\.js'/, /from '\.\/ctxwin\.js'/]) assert.doesNotMatch(src, re);
  for (const f of ['../core/account.js', '../core/plugins.js', '../core/feedback.js', '../server/index.js', '../server/wshub.js', '../server/watchhub.js', '../server/routes/misc.js']) {
    const s = fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
    assert.doesNotMatch(s, /import \{[^}]*\b(claudeBin|interactiveEnv|relayArgs|openExternal)\b[^}]*\} from '[^']*claude\.js'/, f);
    assert.doesNotMatch(s, /import \{[^}]*\brelayArgs\b/, f);
  }
});

test('AC7.6 claude adapter 的 account 轉接成員通過 checkShape', async () => {
  const ad = agents.get('claude');
  assert.ok(ad.account && typeof ad.account === 'object', 'claude adapter 有 account 成員');
  for (const k of ['status', 'login', 'logout', 'test']) assert.ok(k === 'login' ? ad.account.login && Array.isArray(ad.account.login.args) : typeof ad.account[k] === 'function', `account.${k}`);
  // checkShape：用同一份 adapter 再註冊一個換 id 的副本，形狀檢查要過（id 不重複）
  const off = agents.register({ ...ad, id: 'claude-shape-probe' });
  off();
  // status：注入假的 core/account 函式（不碰登錄檔、不 spawn claude）
  const calls = [];
  const fakeAcc = {
    envScopes: async () => ({ User: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-' + 'a'.repeat(30) }, Machine: {}, Process: {} }),
    readEnvScopes: async () => ({}),
    envFor: (mode) => ({ mode }),
    authStatus: async (env, { signal } = {}) => { calls.push({ env, signal }); return { loggedIn: true, authMethod: 'oauth_token' }; },
    countClaudeProcs: async () => 2,
    tokenInfo: (v) => (v ? { set: true } : { set: false }),
  };
  const ac = new AbortController();
  const r = await ad.account.status({ bin: '/x/claude', env: {}, signal: ac.signal, deps: { account: fakeAcc, setAt: '2026-01-01T00:00:00.000Z' } });
  for (const k of ['token', 'stale', 'procs', 'effective', 'tokenDates']) assert.ok(k in r, `status 回的物件含 ${k}`);
  assert.equal(r.procs, 2);
  assert.equal(r.effective.loggedIn, true);
  assert.equal(r.tokenDates.setAt, '2026-01-01T00:00:00.000Z');
  assert.ok(r.tokenDates.expiresAt, 'expiresAt 有值');
  assert.equal(calls[0].signal, ac.signal, 'signal 傳到 authStatus');
});

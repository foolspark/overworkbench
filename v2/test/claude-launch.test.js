// T-002 #76：claude 啟動的 argv／env 基準快照（Phase 0 零行為差異的證據，spec AC1.1）。
// 走真的 server：WS start（新對話／resume／接續鏈／cwd 不存在／一次問完）與 POST /api/external（假裝 Windows），
// 假 PTY 與假 spawn 記下 (bin, args, opts)，正規化（拋棄式路徑、隨機 session id → 佔位字；env 只記與 process.env 的差異）
// 後與 claude-launch.snap.json 逐欄比對。這份測試不依賴任何內部 API，重構前後是同一份。
// 重錄基準（只有刻意改變啟動行為時才做）：CC_SNAPSHOT_UPDATE=1 node --test v2/test/claude-launch.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const SNAP = fileURLToPath(new URL('./claude-launch.snap.json', import.meta.url));
const APP = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-launch-'));
const CCH = path.join(ROOT, 'cc');          // CC_HOME（取代 ~/.claude）
const UH = path.join(ROOT, 'home');         // 家目錄：cwd 不存在時的退路、使用者層 statusLine 的位置
const BIN = path.join(ROOT, 'bin', 'claude');
fs.mkdirSync(UH, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.HOME = UH; process.env.USERPROFILE = UH; // os.homedir() 指到拋棄式目錄：不讀使用者真的 ~/.claude/settings.json
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; // 由工作台開的 claude 裡跑測試時會繼承這個（CC-74），留著 envDiff 就看不到新增
process.env.CC_CLAUDE_BIN = BIN;
// 從上層 claude session 繼承的身分變數（應被清掉）與一個該留下的變數
const PARENT = ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH'];
for (const k of PARENT) process.env[k] = 'from-parent';
process.env.CC_LAUNCH_SENTINEL = 'keep-me';

const PROJ = path.join(ROOT, 'work', 'proj');
const PROJ_SL = path.join(ROOT, 'work', 'proj-statusline'); // 專案層 statusLine（帶 padding）
const SID = '76767676-0000-4000-8000-000000000001';
const SID_A = '76767676-0000-4000-8000-00000000000a'; // 已被接續到 SID_B
const SID_B = '76767676-0000-4000-8000-00000000000b';
const NAMED = { [SID]: '<SID>', [SID_A]: '<SID_A>', [SID_B]: '<SID_B>' };
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function writeConv(id, cwd, extra = []) {
  const dir = path.join(CCH, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const rows = [{ type: 'user', sessionId: id, cwd, timestamp: '2026-11-19T00:00:00Z', message: { role: 'user', content: '測試' } }, { type: 'ai-title', aiTitle: '啟動快照', sessionId: id }, ...extra];
  fs.writeFileSync(path.join(dir, id + '.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

// 路徑換成佔位字（原生與正斜線兩種寫法都換），session id 換成名字
const PREFIX = [[CCH, '<CC_HOME>'], [UH, '<HOME>'], [ROOT, '<TMP>'], [APP, '<APP>']];
function normStr(s) {
  let out = String(s);
  for (const [p, tag] of PREFIX) for (const v of new Set([p, p.replace(/\\/g, '/')])) out = out.split(v).join(tag);
  out = out.replace(UUID_RE, (u) => NAMED[u.toLowerCase()] || '<NEW_SID>');
  if (/^<[A-Z_]+>/.test(out) && !out.includes('"')) out = out.replace(/\\/g, '/'); // 純路徑：Windows 的反斜線統一
  return out;
}
const SL_RE = /^node "([^"]+)" "([^"]+)"(?: (\S+))?$/;
function normArgs(args) {
  return args.map((a, i) => {
    if (args[i - 1] !== '--settings') return normStr(a);
    const j = JSON.parse(a); const sl = j.statusLine || {};
    const m = SL_RE.exec(sl.command || '');
    // relay 指令拆開：腳本、記錄資料夾、base64 原指令（解回原文方便看）
    const command = m ? { relay: normStr(m[1]), dir: normStr(m[2]), orig: m[3] ? Buffer.from(m[3], 'base64').toString('utf8') : null } : normStr(sl.command);
    return { ...j, statusLine: { ...sl, command } };
  });
}
function envDiff(env) {
  const removed = Object.keys(process.env).filter((k) => !(k in env)).sort();
  const added = {};
  for (const k of Object.keys(env).sort()) if (process.env[k] !== env[k]) added[k] = normStr(env[k]);
  return { removed, added };
}

let srv, port, base, H;
const spawned = [];
const fakePty = (bin, args, opts) => { spawned.push({ bin, args, opts }); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; };
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 3000) => new Promise((resolve, reject) => { waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}

const results = {};
async function startCase(c, name, msg) {
  const n = spawned.length;
  c.send({ t: 'start', ref: name, cols: 100, rows: 30, ...msg });
  const st = await c.next((m) => (m.t === 'started' || m.t === 'error') && m.ref === name);
  assert.equal(st.t, 'started', name + '：' + (st.m || ''));
  assert.equal(spawned.length, n + 1, name + '：只 spawn 一次');
  const { bin, args, opts } = spawned[n];
  const sidAt = args.indexOf('--session-id');
  if (sidAt >= 0) assert.equal(args[sidAt + 1], st.term.sessionId, name + '：--session-id 就是分頁的 sessionId');
  const { env, id: _id, meta: _meta, ...rest } = opts; // T-035 S8 加的 opts.id／opts.meta（主機領養用）不屬於啟動快照守護的範圍
  const term = st.term;
  results[name] = {
    bin: normStr(bin), args: normArgs(args),
    opts: Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === 'string' ? normStr(v) : v])),
    env: envDiff(env),
    term: { sessionId: normStr(term.sessionId), cwd: normStr(term.cwd), title: term.title, model: term.model, alive: term.alive },
  };
  c.send({ t: 'kill', id: term.id });
  await c.next((m) => m.t === 'term-closed' && m.id === term.id);
}

// 假裝 Windows 並攔下 child_process.spawn，記下外部終端（wt.exe）收到的參數
async function asWindows(fn) {
  const require = createRequire(import.meta.url);
  const cp = require('node:child_process');
  const origSpawn = cp.spawn; const origPlat = Object.getOwnPropertyDescriptor(process, 'platform');
  const calls = [];
  cp.spawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { on() { return this; }, unref() {} }; };
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', { ...origPlat, value: 'win32' });
  try { return { out: await fn(), calls }; }
  finally { Object.defineProperty(process, 'platform', origPlat); cp.spawn = origSpawn; syncBuiltinESMExports(); }
}

before(async () => {
  fs.mkdirSync(PROJ, { recursive: true });
  fs.mkdirSync(path.join(PROJ_SL, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(PROJ_SL, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo project-line', padding: 2 } }));
  writeConv(SID, PROJ);
  writeConv(SID_B, PROJ);
  writeConv(SID_A, PROJ, [{ type: 'continued-in', sessionId: SID_A, continuedInSessionId: SID_B }]);
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('claude 啟動快照：新對話／resume／接續鏈／model・effort／prefill／statusline relay／env 清洗／外部終端', async () => {
  const c = client(); await c.ready;
  // T-038 S10：全新安裝建議級全開，grill 預設是開的；基準快照是「一次問完關著」，先明確關掉（回歸：S10 改全新安裝判定造成快照多 CC_WB_ASK）
  assert.equal((await post('/api/settings', { plugins: { grill: false } })).ok, true);
  // 設定預設值（agents.claude：model=opus、effort=medium；#79 前是 newConvModel／newConvEffort，快照沒變）
  await startCase(c, 'new/settings-default', { cwd: PROJ });
  await startCase(c, 'new/explicit-model-effort-prefill', { cwd: PROJ, model: 'sonnet', effort: 'high', prefill: '請看 README' });
  await startCase(c, 'new/model-effort-default', { cwd: PROJ, model: 'default', effort: 'default' });
  assert.equal((await post('/api/settings', { agents: { claude: { model: 'haiku', effort: 'low' } } })).ok, true);
  await startCase(c, 'new/settings-haiku-low', { cwd: PROJ });
  assert.equal((await post('/api/settings', { agents: { claude: { model: 'default', effort: 'default' } } })).ok, true);
  await startCase(c, 'new/settings-default-default', { cwd: PROJ });
  await startCase(c, 'resume/prefill-ignores-model', { sessionId: SID, model: 'opus', effort: 'max', prefill: '繼續' });
  await startCase(c, 'resume/continued-in-chain', { sessionId: SID_A });
  await startCase(c, 'new/missing-cwd-falls-back-home', { cwd: path.join(ROOT, 'gone') });
  await startCase(c, 'new/project-statusline', { cwd: PROJ_SL });
  // 使用者層 statusLine（~/.claude/settings.json）：relay 帶 base64 原指令
  fs.mkdirSync(path.join(UH, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(UH, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo user-line' } }));
  await startCase(c, 'new/user-statusline', { cwd: PROJ });
  await startCase(c, 'resume/user-statusline', { sessionId: SID });
  // 一次問完插件開著：每個終端多一個 CC_WB_ASK，疊在清洗後的 env 上
  assert.equal((await post('/api/settings', { plugins: { grill: true } })).ok, true);
  await startCase(c, 'new/grill-env', { cwd: PROJ });
  await c.close();

  // 外部終端（沒有 PTY 時的退路，只有 Windows）：wt.exe -d <cwd> <claude> [-r <id>]
  await fetch(base + '/api/conversations', { headers: H }); // 先讓清單快照就緒
  for (const [name, body] of [['external/resume', { sessionId: SID }], ['external/new-cwd', { cwd: PROJ }], ['external/new-no-cwd', {}]]) {
    const { out, calls } = await asWindows(() => post('/api/external', body));
    assert.equal(out.ok, true, name);
    const wt = calls.filter((x) => x.cmd === 'wt.exe');
    assert.equal(wt.length, 1, name + '：開一次 wt.exe');
    const { env, ...rest } = wt[0].opts;
    results[name] = { cmd: wt[0].cmd, args: wt[0].args.map(normStr), opts: rest, env: envDiff(env) };
  }

  if (process.env.CC_SNAPSHOT_UPDATE) fs.writeFileSync(SNAP, JSON.stringify(results, null, 2) + '\n');
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  assert.deepEqual(Object.keys(results), Object.keys(snap), '情境清單與基準相同');
  for (const k of Object.keys(snap)) assert.deepEqual(results[k], snap[k], k);
});

test('Windows shim 挑選：有 exe 用 exe；只有 npm shim 時改指 node_modules 裡的 claude.exe；都沒有沿用第一筆', async () => {
  const { pickClaudeBin } = await import('../core/claude.js');
  const npm = path.join(ROOT, 'npm');
  const real = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  fs.mkdirSync(path.dirname(real), { recursive: true });
  for (const f of [real, path.join(npm, 'claude'), path.join(npm, 'claude.cmd')]) fs.writeFileSync(f, '');
  const { out } = await asWindows(() => [
    pickClaudeBin([path.join(ROOT, 'x', 'claude.exe'), path.join(npm, 'claude')]),
    pickClaudeBin([path.join(npm, 'claude'), path.join(npm, 'claude.cmd')]),
    pickClaudeBin([path.join(ROOT, 'nope', 'claude')]),
  ]);
  assert.deepEqual(out, [path.join(ROOT, 'x', 'claude.exe'), real, path.join(ROOT, 'nope', 'claude')]);
  // 非 Windows：沒有 exe 就用第一筆，不找 shim
  if (process.platform !== 'win32') assert.equal(pickClaudeBin([path.join(npm, 'claude')]), path.join(npm, 'claude'));
});

test('ctxRelay:false 不帶 --settings（不掛 statusline relay）；設定只存關掉，預設照掛', async () => {
  const { launch } = await import('../core/agents/claude/launch.js');
  const { normalizeSettings } = await import('../core/settings.js');
  const base = { mode: 'new', sessionId: '11111111-2222-3333-4444-555555555555', cwd: PROJ };
  assert.ok(launch(base).args.includes('--settings'), '預設照掛');
  assert.ok(!launch({ ...base, ctxRelay: false }).args.includes('--settings'), '關掉時不帶');
  assert.ok(!launch({ ...base, mode: 'resume', ctxRelay: false }).args.includes('--settings'), 'resume 也不帶');
  assert.equal('ctxRelay' in normalizeSettings({}).agents.claude, false, '沒寫過＝鍵不存在（設定檔與改動前相同）');
  assert.equal(normalizeSettings({ agents: { claude: { ctxRelay: false } } }).agents.claude.ctxRelay, false);
  assert.equal('ctxRelay' in normalizeSettings({ agents: { claude: { ctxRelay: true } } }).agents.claude, false, '打開＝刪鍵');
});

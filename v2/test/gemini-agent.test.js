// T-002 #87：gemini adapter——caps、launch argv（--session-id／--resume／-i）、指令偵測（AC1.3、AC1.4）、TuiProfile（AC3.2、AC3.3）、
// 動作目錄、SessionStore（只讀 projects.json 列出的新格式存檔、.project_root 驗 cwd、唯讀、會自己消失、resumable）、
// /clear 快照重綁（AC3.4），以及真 server＋真 PTY＋假 gemini（fake-gemini.cjs）的端到端（AC2.1、AC8.1、空 session 自刪、resume 依內容）。
// 全部用拋棄式 CC_HOME／GEMINI_CLI_HOME／HOME；不執行使用者機器上的 gemini（CC_GEMINI_BIN 設了就不掃 PATH，或注入假的 which／exec）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE = fileURLToPath(new URL('./fake-gemini.cjs', import.meta.url));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-gemini-')));
const UH = path.join(ROOT, 'home');
const GH = path.join(ROOT, 'gemini-home'); // GEMINI_CLI_HOME：gemini 的「家目錄」，底下才是 .gemini
const GD = path.join(GH, '.gemini');
const PROJ_A = path.join(ROOT, 'work', 'proj-a'); // claude 與 gemini 都有對話的專案
const PROJ_X = path.join(ROOT, 'work', 'proj-x'); // projects.json 有登記，但 .project_root 對不上
const PROJ_G = path.join(ROOT, 'work', 'proj-g'); // 端到端：假 gemini 第一次在這裡跑時才登記
const PROJ_C = path.join(ROOT, 'work', 'proj-c'); // TermManager 單元測試用
for (const d of [UH, GD, PROJ_A, PROJ_X, PROJ_G, PROJ_C]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude
process.env.CC_CODEX_BIN = path.join(ROOT, 'bin', 'codex');
process.env.GEMINI_CLI_HOME = GH;
process.env.CC_GEMINI_BIN = FAKE; // 設了就不掃 PATH：不會碰到使用者真的 gemini
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_GEMINI_')) delete process.env[k];

// ── 間諜：記下所有碰到 GEMINI_CLI_HOME 的檔案系統呼叫（沒啟用時完全不讀、不監看；App 任何時候都不寫）──
const touched = [];
let quiet = 0;
const own = (fn) => (...a) => { quiet++; try { return fn(...a); } finally { quiet--; } };
const raw = { writeFileSync: own(fs.writeFileSync.bind(fs)), mkdirSync: own(fs.mkdirSync.bind(fs)), rmSync: own(fs.rmSync.bind(fs)), statSync: own(fs.statSync.bind(fs)), readFileSync: own(fs.readFileSync.bind(fs)), existsSync: own(fs.existsSync.bind(fs)) };
const READS = [[fs, 'watch'], [fs, 'readdirSync'], [fs, 'existsSync'], [fs, 'statSync'], [fs, 'readFileSync'], [fsp, 'readdir'], [fsp, 'open'], [fsp, 'stat'], [fsp, 'readFile']];
const WRITES = [[fs, 'writeFileSync'], [fs, 'appendFileSync'], [fs, 'renameSync'], [fs, 'rmSync'], [fs, 'unlinkSync'], [fs, 'mkdirSync'], [fsp, 'writeFile'], [fsp, 'appendFile'], [fsp, 'rename'], [fsp, 'rm'], [fsp, 'unlink'], [fsp, 'copyFile'], [fsp, 'mkdir']];
const underGemini = (p) => typeof p === 'string' && path.resolve(p).startsWith(GH);
for (const [mod, fn] of [...READS, ...WRITES]) {
  const orig = mod[fn];
  mod[fn] = function (p, ...rest) {
    const r = orig.call(this, p, ...rest);
    if (!quiet && underGemini(p)) touched.push([fn, p]);
    return r;
  };
}
const wrote = () => touched.filter(([fn]) => WRITES.some(([, w]) => w === fn));

const agents = await import('../core/agents/index.js');
const gemini = agents.get('gemini');
const gstore = gemini.store;
const conv = await import('../core/conversations.js');
const { TermManager } = await import('../core/pty.js');
const { createDetector } = await import('../core/agents/detect.js');
const { allActions } = await import('../core/actions.js');
const M = await import('../web/js/tui-map.js');
const web = await import('../web/js/agents-map.js');
const P = await import('../core/paths.js');
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000, what = '條件') => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('等不到：' + what); };

// ── fixtures（測試直接寫檔，不經 App）──
const J = (o) => JSON.stringify(o);
const p2 = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}-${p2(d.getUTCMinutes())}`;
const projDir = (slug) => path.join(GD, 'tmp', slug);
function project(slug, cwd, root = cwd) { raw.mkdirSync(path.join(projDir(slug), 'chats'), { recursive: true }); raw.writeFileSync(path.join(projDir(slug), '.project_root'), root + '\n'); }
// 寫一份 chat：lines＝metadata 之後的每一行（物件）；回 { id, file }
function chat(slug, { id = randomUUID(), at = new Date(), lines = [], kind = 'main', summary } = {}) {
  const file = path.join(projDir(slug), 'chats', `session-${stamp(at)}-${id.slice(0, 8)}.jsonl`);
  raw.writeFileSync(file, [J({ sessionId: id, projectHash: 'h', startTime: at.toISOString(), lastUpdated: at.toISOString(), kind, ...(summary ? { summary } : {}) }), ...lines.map(J)].join('\n') + '\n');
  return { id, file };
}
const msg = (type, content, at, extra = {}) => ({ id: randomUUID(), timestamp: at.toISOString(), type, content, ...extra });
const T0 = new Date(Date.UTC(2026, 10, 18, 9, 0, 0));
const t = (min) => new Date(T0.getTime() + min * 60000);
project('proj-a', PROJ_A);
project('proj-x', PROJ_X, path.join(ROOT, 'work', 'somewhere-else'));
const UPD = randomUUID();
const GA = chat('proj-a', { at: T0, lines: [
  msg('info', '啟動訊息', t(0)),
  msg('user', [{ text: '幫我看 README' }], t(1)),
  { ...msg('gemini', '', t(1)), id: UPD, model: 'gemini-2.5-pro' },
  { $set: { lastUpdated: t(2).toISOString(), summary: '看 README' } }, // metadata 更新行：不是訊息
  { ...msg('gemini', '答：README 寫了安裝步驟', t(2)), id: UPD, model: 'gemini-2.5-pro' }, // 同一個 id 再出現＝以最後一次為準
  msg('user', '再跑一次測試', t(3)),
  msg('gemini', [{ text: '答：測試' }, { text: '全部通過' }], t(4), { model: 'gemini-2.5-flash', tokens: { input: 900, total: 1000 } }),
] });
const EMPTY = chat('proj-a', { at: t(10), lines: [msg('info', 'x', t(10)), msg('error', '[API Error: 429]', t(10))] }); // 沒有可接續內容
const TOOLONLY = chat('proj-a', { at: t(20), lines: [msg('user', '   ', t(20)), msg('gemini', '', t(21), { toolCalls: [{ id: 'c1', name: 'read_file' }] })] }); // 只有 toolCalls 也算
const SUB = chat('proj-a', { at: t(30), kind: 'subagent', lines: [msg('user', 'sub', t(30))] });
raw.writeFileSync(path.join(projDir('proj-a'), 'chats', 'session-2025-01-01T00-00-deadbeef.json'), J({ sessionId: randomUUID(), messages: [] })); // 舊格式 .json：不讀
const XFILE = chat('proj-x', { at: T0, lines: [msg('user', '不該出現', T0)] });
// 舊的 sha256 目錄（沒在 projects.json）、跳出 tmp/ 的 slug
const HASH = 'a'.repeat(64);
raw.mkdirSync(path.join(projDir(HASH), 'chats'), { recursive: true });
const HFILE = chat(HASH, { at: T0, lines: [msg('user', '舊目錄', T0)] });
raw.mkdirSync(path.join(GD, 'escape', 'chats'), { recursive: true }); raw.writeFileSync(path.join(GD, 'escape', '.project_root'), '/home/user/elsewhere');
raw.writeFileSync(path.join(GD, 'escape', 'chats', `session-${stamp(T0)}-12345678.jsonl`), J({ sessionId: '12345678-0000-4000-8000-000000000000' }) + '\n');
const writeProjects = (extra = {}) => raw.writeFileSync(path.join(GD, 'projects.json'), J({ projects: { [PROJ_A]: 'proj-a', [PROJ_X]: 'proj-x', '/home/user/elsewhere': '../escape', [path.join(ROOT, 'work', 'bad')]: 42, ...extra } }));
writeProjects();
// claude 的對話（同 PROJ_A）
const CL_ID = randomUUID();
fs.mkdirSync(path.join(P.PROJECTS_DIR, P.folderOf(PROJ_A)), { recursive: true });
fs.writeFileSync(path.join(P.PROJECTS_DIR, P.folderOf(PROJ_A), `${CL_ID}.jsonl`),
  J({ type: 'user', sessionId: CL_ID, cwd: PROJ_A, timestamp: T0.toISOString(), message: { role: 'user', content: 'claude 這邊' } }) + '\n');
const FIXTURES = [GA.file, EMPTY.file, TOOLONLY.file, XFILE.file, HFILE.file];
const prints = () => FIXTURES.map((f) => { const st = raw.statSync(f); return `${f}:${st.size}:${st.mtimeMs}`; });
const PRINTS0 = prints();

// ── adapter ──
test('registry：gemini 註冊在 codex 之後；caps 依 spec（預指定 id、/clear 等下一句、不顯示用量、唯讀、會自己消失）；徽章 sparkle #4885CF', () => {
  assert.deepEqual(agents.list().map((a) => a.id), ['claude', 'codex', 'gemini']);
  assert.deepEqual(gemini.caps, {
    preassignSessionId: true, sessionFileOn: 'firstMessage', contextWindow: 'none', model: true, effort: false,
    lifecycle: { archive: false }, skillsDir: false, store: { mayVanish: true },
  });
  assert.deepEqual(gemini.requires, { cmd: 'gemini', env: 'CC_GEMINI_BIN', minVersion: '0.68.0' });
  assert.deepEqual({ ...gemini.badge }, { icon: 'sparkle', color: '#4885CF', label: 'Gemini CLI' });
  assert.equal(gemini.label, 'Gemini CLI'); assert.equal(gemini.efforts, undefined, '沒有思考強度');
  assert.ok(Object.isFrozen(gemini) && Object.isFrozen(gemini.caps) && Object.isFrozen(gemini.tui) && Object.isFrozen(gemini.catalog) && Object.isFrozen(gstore));
  assert.equal(gstore.agent, 'gemini'); assert.equal(gstore.rename, undefined, '沒有 rename：改名寫 convmeta（#85）');
});

test('launch：新對話 --session-id <id> [-m] [-i 第一句]；resume＝--resume <id>；不帶思考強度、不加 --settings／hook、不改 env；沒有 bin／id 拋錯', () => {
  const B = '/opt/fake/gemini', ID = randomUUID();
  assert.deepEqual(gemini.launch({ bin: B, sessionId: ID, cwd: PROJ_A }).args, ['--session-id', ID]);
  const r = gemini.launch({ mode: 'new', bin: B, sessionId: ID, model: 'gemini-2.5-pro', effort: 'high', prefill: '看 README' });
  assert.equal(r.bin, B);
  assert.deepEqual(r.args, ['--session-id', ID, '-m', 'gemini-2.5-pro', '-i', '看 README'], '-i：互動式的第一句（positional 是一次性）');
  assert.deepEqual(r.env, { ...process.env }, 'env 原樣（不另外設 GEMINI_CLI_HOME、不掛任何東西）');
  assert.deepEqual(gemini.launch({ mode: 'resume', sessionId: ID, bin: B, model: 'x', prefill: '繼續' }).args, ['--resume', ID, '-i', '繼續']);
  assert.deepEqual(gemini.launch({ mode: 'resume', sessionId: ID, bin: B, target: 'external' }).args, ['--resume', ID]);
  assert.deepEqual(gemini.launch({ bin: B, sessionId: ID, target: 'external', model: 'x' }).args, []);
  assert.ok(!r.args.some((a) => /settings|hook/i.test(a)));
  assert.throws(() => gemini.launch({ sessionId: ID }), /找不到 gemini 指令/);
  assert.throws(() => gemini.launch({ bin: B }), /需要 sessionId/);
  assert.throws(() => gemini.launch({ mode: 'resume', bin: B }), /需要 sessionId/);
  assert.throws(() => gemini.launch({ mode: 'fork', bin: B, sessionId: ID }), /未知的啟動模式/);
});

function fakeEnv(table, { env = {}, onPath = Object.keys(table) } = {}) {
  const calls = { exec: [] };
  const det = createDetector({
    env, platform: 'darwin', exists: (p) => p in table, real: (p) => p,
    which: async () => onPath,
    exec: async (file, args) => { calls.exec.push([file, ...args]); const v = table[file]; if (v == null) throw Object.assign(new Error('boom'), { code: 'EACCES' }); return v; },
  });
  return { det, calls };
}
test('偵測（AC1.3）：PATH 上沒有 gemini → missing，訊息「找不到 gemini 指令」與下限 0.68.0', async () => {
  const r = await fakeEnv({}, { onPath: [] }).det.check(gemini);
  assert.equal(r.ok, false); assert.equal(r.reason, 'missing');
  assert.match(r.message, /找不到 gemini 指令/); assert.match(r.message, /0\.68\.0/);
});
test('偵測（AC1.4）：PATH 先找到 nvm 的 0.22.5 → 版本太舊、列出目前版本與路徑，Homebrew 的 0.68.0 提示可在設定指定', async () => {
  const { det } = fakeEnv({ '/home/user/.nvm/bin/gemini': '0.22.5\n', '/opt/homebrew/bin/gemini': '0.68.0\n' });
  const r = await det.check(gemini);
  assert.equal(r.reason, 'old'); assert.equal(r.version, '0.22.5'); assert.equal(r.bin, '/home/user/.nvm/bin/gemini');
  assert.match(r.message, /gemini 版本太舊，請升級到 0\.68\.0 以上。目前版本 0\.22\.5（\/home\/user\/\.nvm\/bin\/gemini）/);
  assert.match(r.message, /\/opt\/homebrew\/bin\/gemini　0\.68\.0（符合，可在「設定 → Agent」指定這一支）/);
  assert.equal(r.hint, '/opt/homebrew/bin/gemini');
  const ok = await fakeEnv({ '/x/gemini': '0.68.0' }, { env: { CC_GEMINI_BIN: '/x/gemini' } }).det.check(gemini);
  assert.equal(ok.ok, true); assert.equal(ok.source, 'env');
});

// ── TuiProfile 與動作目錄 ──
test('gemini TuiProfile：沒有 stash／sendNow、換行 ESC+CR、Shift+Tab、wrapInject、imagePath、/clear 開新 session、壓縮＝/compress、用量＝/stats', () => {
  const T = gemini.tui;
  assert.deepEqual(JSON.parse(JSON.stringify(T)), {
    keys: { newline: '\x1b\r', cycleMode: '\x1b[Z', interrupt: '\x1b' },
    paste: { wrapInject: true, imagePath: true },
    timing: { submitGapMs: 250 },
    newSessionCommands: [{ cmd: '/clear', args: false }],
    commands: { compact: '/compress', clear: '/clear', context: '/stats', model: '/model', memory: '/memory show', tools: '/tools', mcp: '/mcp' },
  });
  for (const k of ['rename', 'effort', 'advisor', 'review', 'color']) assert.equal(M.tuiCommand(T, k), null, k);
});

test('AC3.2（gemini）：inject 不送 \\x13／\\x18、單行包 bracketed paste、250ms 後 Enter；Ctrl+Enter 送 \\r；Shift+Enter／鍵列換行送 ESC+CR', () => {
  const T = gemini.tui;
  assert.deepEqual(M.injectPlan('/compress', T, { draft: true }), [{ d: '\x1b[200~/compress\x1b[201~', wait: 0 }, { d: '\r', wait: 250 }]);
  assert.deepEqual(M.injectPlan('兩行\n文字', T, { draft: true }), [{ d: '\x1b[200~兩行\n文字\x1b[201~', wait: 0 }, { d: '\r', wait: 250 }]);
  assert.deepEqual(M.injectPlan('只填入', T, { submit: false, draft: true }), [{ d: '\x1b[200~只填入\x1b[201~', wait: 0 }]);
  assert.deepEqual(M.sendNowPlan(T), [{ d: '\r', wait: 0 }]);
  const all = [...M.injectPlan('x', T, { draft: true }), ...M.sendNowPlan(T)].map((s) => s.d).join('');
  assert.ok(!all.includes('\x13') && !all.includes('\x18'), '不送 Ctrl+S（mouse mode）、Ctrl+X（外部編輯器）');
  assert.equal(M.newlineKey(T), '\x1b\r'); assert.equal(M.imagePasteOk(T), true);
});

test('AC3.3：gemini 分頁有「壓縮」並送 /compress、「內容用量」送 /stats；沒有顧問模型、思考強度、Skills；pins 第一次用 defaultPins', async () => {
  const a = await allActions('gemini');
  const ids = a.list.map((x) => x.id);
  assert.deepEqual(ids.filter((id) => id.startsWith('g-')), ['g-mode', 'g-compress', 'g-clear', 'g-stats', 'g-model', 'g-memory', 'g-tools', 'g-mcp']);
  assert.ok(!ids.some((id) => ['b-advisor', 'b-effort', 'b-compact', 'b-rename'].includes(id)), '不列 claude 的目錄');
  assert.ok(!a.list.some((x) => x.skill), '沒有 Skills');
  assert.deepEqual(a.pins, ['g-mode', 'g-compress', 'g-clear', 'g-stats', 'b-terminal']); // b-terminal：App 型動作「開 Terminal」
  assert.equal(a.agent, 'gemini'); assert.equal(a.tui, gemini.tui);
  const by = Object.fromEntries(M.actionsFor(a.list, a.tui).map((x) => [x.id, x]));
  assert.equal(by['g-compress'].text, '/compress'); assert.equal(by['g-compress'].name, '壓縮對話');
  assert.deepEqual(M.resolveAction(by['g-compress'], a.tui), { text: '/compress', submit: true });
  assert.deepEqual(M.resolveAction(by['g-stats'], a.tui), { text: '/stats', submit: true });
  assert.deepEqual(M.resolveAction(by['g-mode'], a.tui), { key: '\x1b[Z' });
  // claude 的 canonical 動作（資訊欄的壓縮也是查 compact）在 gemini 的 profile 下也解析成 /compress；顧問模型不支援
  const claudeCat = agents.get('claude').catalog.actions;
  assert.deepEqual(M.resolveAction(claudeCat.find((x) => x.id === 'b-compact'), a.tui), { text: '/compress', submit: true });
  assert.equal(M.resolveAction(claudeCat.find((x) => x.id === 'b-advisor'), a.tui), null);
  assert.equal(M.tuiCommand(a.tui, 'compact'), '/compress');
  const cat = new Set(gemini.catalog.actions.map((x) => x.id));
  assert.ok(![...cat].some((id) => agents.get('claude').catalog.actions.some((c) => c.id === id) || agents.get('codex').catalog.actions.some((c) => c.id === id)), 'id 不與 claude／codex 撞');
});

// ── SessionStore（單元）──
test('gemini store：只列 projects.json 登記、.project_root 對得上的 chats/session-*.jsonl；舊 sha256 目錄、跳出 tmp/ 的 slug、.json 不列', async () => {
  const files = (await gstore.list()).map((x) => x.file).sort();
  assert.deepEqual(files, [GA.file, EMPTY.file, TOOLONLY.file, SUB.file].sort());
  assert.ok((await gstore.list()).every((x) => x.state === 'recent'));
  assert.equal(gstore.notice(), null, '有 projects.json：沒有提示');
  const roots = gstore.roots();
  assert.deepEqual(roots.map((r) => [r.dir, r.recursive, !!r.resync]), [[GD, false, true], [projDir('proj-a'), true, false]]);
  assert.ok(roots[0].match.test('projects.json') && !roots[0].match.test('settings.json'));
  assert.ok(roots[1].match.test(path.join('chats', path.basename(GA.file))) && !roots[1].match.test('logs.json') && !roots[1].match.test(path.join('tool-outputs', 'x.jsonl')));
  assert.deepEqual(wrote(), []);
});

test('gemini store：parse 取 cwd（projects.json＋.project_root）、標題＝第一句、同 id 以最後一次為準、parts 陣列、model、resumable', async () => {
  const d = await gstore.parse(GA.file);
  assert.equal(d.sessionId, GA.id); assert.equal(d.cwd, PROJ_A);
  assert.equal(d.title, '幫我看 README'); assert.equal(d.titleSource, 'first-user');
  assert.equal(d.preview, '答：測試 全部通過'); assert.equal(d.model, 'gemini-2.5-flash');
  assert.equal(d.promptTs, t(3).toISOString()); assert.equal(d.replyTs, t(4).toISOString()); assert.equal(d.firstTs, T0.toISOString());
  assert.equal(d.resumable, true); assert.equal(d.color, null);
  const e = await gstore.parse(EMPTY.file);
  assert.equal(e.resumable, false, '只有 info／error：gemini 的 --resume 不認'); assert.equal(e.title, EMPTY.id); assert.equal(e.titleSource, 'id');
  assert.equal((await gstore.parse(TOOLONLY.file)).resumable, true, 'gemini 訊息有 toolCalls 也算');
  const ms = await gstore.messages(GA.file, '測試');
  assert.deepEqual(ms.map((m) => [m.role, m.text, m.hit]), [['user', '幫我看 README', false], ['assistant', '答：README 寫了安裝步驟', false], ['user', '再跑一次測試', true], ['assistant', '答：測試\n全部通過', true]]);
  assert.equal((await gstore.search(GA.file, 'readme')).count, 2);
  assert.equal(await gstore.search(GA.file, '不存在的字'), null);
  assert.equal(await gstore.usage(GA.file), null, '估不到分母：不顯示用量');
  assert.match(await gstore.excerpt(GA.file), /^使用者：幫我看 README\n助理：答：README/);
  assert.equal(await gstore.follow(GA.file), null);
  assert.equal(gstore.sessionIdOf(path.join('chats', path.basename(GA.file))), GA.id, '解析過的檔：檔名 → 完整 id');
  assert.equal(gstore.sessionIdOf('chats/session-x-00000000.jsonl'), null);
  assert.equal(await gstore.fileOf(PROJ_A, GA.id), GA.file);
  assert.equal(await gstore.fileOf(PROJ_A, TOOLONLY.id), TOOLONLY.file);
  assert.equal(await gstore.fileOf(PROJ_A, randomUUID()), null);
  assert.deepEqual(prints(), PRINTS0); assert.deepEqual(wrote(), []);
});

test('gemini store：metadata 的第一行還沒寫完也取得到 sessionId；沒有 metadata 的檔 parse 拋錯（清單記一筆錯誤，不崩）', async () => {
  const id = randomUUID(); const f = path.join(projDir('proj-a'), 'chats', `session-${stamp(t(40))}-${id.slice(0, 8)}.jsonl`);
  raw.writeFileSync(f, `{"sessionId":"${id}","projectHash":"h","startTime":"${t(40).toISOString()}","summary":"還沒寫`);
  assert.equal((await gstore.parse(f)).sessionId, id);
  raw.writeFileSync(f, J(msg('user', '沒有 metadata', t(40))) + '\n');
  await assert.rejects(gstore.parse(f), /metadata/);
  raw.rmSync(f);
});

test('沒有 projects.json：清單是空的、notice 提示「請先用新版 gemini 跑一次」；不建立任何檔', async () => {
  const pf = path.join(GD, 'projects.json'); const keep = raw.readFileSync(pf);
  raw.rmSync(pf);
  try {
    assert.deepEqual(await gstore.list(), []);
    assert.deepEqual(gstore.roots().map((r) => r.dir), [GD]);
    assert.match(gstore.notice(), /projects\.json.*0\.68 以上第一次執行時才會建立/);
    assert.equal(raw.existsSync(pf), false);
  } finally { raw.writeFileSync(pf, keep); }
  assert.deepEqual(wrote(), []);
});

test('activeStores：gemini 要 settings.agents.gemini.enabled===true 才掃描；唯讀：歸檔／還原／刪除在 core 直接拒絕', async () => {
  const ids = (se) => conv.activeStores(se).map((s) => s.agent);
  assert.deepEqual(ids(null), [], '沒給設定＝一個都沒有（#115）');
  assert.deepEqual(ids({ agents: { claude: { enabled: true } } }), ['claude']);
  assert.deepEqual(ids({ agents: { claude: { enabled: true }, gemini: { enabled: true } } }), ['claude', 'gemini']);
  assert.equal(conv.lifecycleOk({ agent: 'gemini' }), false);
  const c = { agent: 'gemini', id: GA.id, file: GA.file, state: 'recent', cwd: PROJ_A };
  await assert.rejects(conv.archive(c), /唯讀/);
  await assert.rejects(conv.restore({ ...c, state: 'archived' }), /唯讀/);
  let recycled = 0; await assert.rejects(conv.remove(c, { recycle: async () => { recycled++; } }), /唯讀/);
  assert.equal(recycled, 0); assert.deepEqual(prints(), PRINTS0); assert.deepEqual(wrote(), []);
});

test('scanAll：caps.store.mayVanish 的 agent 在解析前檔案消失（ENOENT）＝不列；其他 agent 照舊記一筆錯誤', async () => {
  const dir = path.join(ROOT, 'vanish'); fs.mkdirSync(dir, { recursive: true });
  const mk = (id, mayVanish) => {
    const file = path.join(dir, `${id}.jsonl`); fs.writeFileSync(file, '{}\n');
    const store = Object.freeze({ agent: id, roots: () => [], sessionIdOf: () => null, list: async () => [{ file, state: 'recent' }],
      parse: async () => { throw Object.assign(new Error('ENOENT: 檔案被 agent 刪了'), { code: 'ENOENT' }); } });
    return agents.register({ id, caps: { store: { mayVanish } }, launch: () => ({}), store });
  };
  const offs = [mk('vanishy', true), mk('steady', false)];
  try {
    const list = await conv.scanAll({ handoff: false, meta: null, stores: ['vanishy', 'steady'].map((id) => agents.get(id).store) });
    assert.deepEqual(list.map((c) => [c.agent, !!c.error]), [['steady', true]]);
  } finally { offs.forEach((f) => f()); }
});

// ── /clear 快照重綁（TermManager＋真的 gemini store＋假 PTY）──
function mkPty(onSubmit = () => {}) {
  return (bin, args, opts) => {
    const p = { args, line: '', onData() {}, onExit(fn) { p.exit = fn; }, resize() {}, kill() { p.exit?.({ exitCode: 0 }); } };
    // 模擬 gemini：一行送出（裸 \r）時建立／寫入 session 檔；/clear 只換 session、不建檔
    p.write = (d) => { for (const ch of d.replace(/\x1b\[20[01]~/g, '')) { if (ch === '\r') { onSubmit(p, p.line); p.line = ''; } else if (ch >= ' ') p.line += ch; } };
    return p;
  };
}
test('AC3.4（gemini）：/clear（inject 包的 bracketed paste）→ 快照、閒置不計時；下一句送出 → gemini 用新的隨機 id 建檔 → rebind（reason clear、from 舊 id）', async () => {
  project('proj-c', PROJ_C); writeProjects({ [PROJ_C]: 'proj-c' });
  const evs = []; const made = [];
  const tm = new TermManager({ rebindMs: 4000, onEvent: (tt, ev) => evs.push(ev), spawnFn: mkPty((p, l) => {
    if (l === '/clear') { p.sid = null; return; }
    if (!p.sid) { p.sid = made.length ? randomUUID() : p.args[1]; made.push(chat('proj-c', { id: p.sid, at: new Date(), lines: [msg('user', l, new Date())] })); }
  }) });
  const tt = tm.start({ agent: 'gemini', cwd: PROJ_C, bin: FAKE });
  assert.match(tt.sessionId, /^[0-9a-f-]{36}$/, '新對話預先指定 id'); assert.ok(!tt.newWatch, '預指定 id：不走綁定');
  tm.write(tt.id, '第一句\r');
  assert.equal(made[0].id, tt.sessionId);
  const first = tt.sessionId;
  tm.write(tt.id, '\x1b[200~/clear\x1b[201~'); tm.write(tt.id, '\r');
  assert.ok(tt.newWatch); assert.equal(tt.newWatch.until, 0, '閒置：還沒計時'); assert.equal(tt.newWatch.from, first);
  const sneaky = chat('proj-c', { at: new Date(), lines: [msg('user', '別人寫的', new Date())] }); // /clear 之後、下一句之前出現的：送出那一刻重拍的快照排除它
  await sleep(1200);
  assert.deepEqual(evs, []); assert.equal(tt.sessionId, first);
  tm.write(tt.id, '清空後的第一句\r');
  assert.equal(made.length, 2); assert.notEqual(made[1].id, first);
  const ev = await until(() => evs.find((e) => e.t === 'rebind'), 4000, 'rebind');
  assert.deepEqual(ev, { t: 'rebind', sessionId: made[1].id, from: first, reason: 'clear' });
  assert.equal(tt.sessionId, made[1].id); assert.equal(tt.newWatch, null);
  tm.killAll();
  for (const x of [...made, sneaky]) raw.rmSync(x.file);
  assert.deepEqual(wrote(), []);
});

test('AC2.3（gemini 版）：分頁開著時 store.follow 有回傳（agent 自己換 session）就 rebind（reason continued），與 claude 的 continued-in 相同', async () => {
  // 真的 gemini 沒有「接續」標記（follow 一律 null，上面測過）；這裡掛一個 gemini caps＋gemini store、只換掉 follow 的測試 agent，驗管線
  const nx = chat('proj-a', { at: t(90), lines: [msg('user', '接續到這裡', t(90))] });
  const store = Object.freeze({ ...gstore, agent: 'geminifollow', follow: async (file) => (file === GA.file ? { sessionId: nx.id, file: nx.file } : null) });
  const off = agents.register({ id: 'geminifollow', caps: gemini.caps, launch: gemini.launch, store });
  try {
    const evs = [];
    const tm = new TermManager({ spawnFn: mkPty(), onEvent: (tt, ev) => evs.push(ev) });
    const tt = tm.start({ agent: 'geminifollow', sessionId: GA.id, cwd: PROJ_A, bin: FAKE });
    assert.deepEqual(tt.pty.args, ['--resume', GA.id]);
    tm.noteFileChange(GA.id);
    const ev = await until(() => evs.find((e) => e.t === 'rebind'), 3000, 'rebind');
    assert.deepEqual(ev, { t: 'rebind', sessionId: nx.id, from: GA.id, reason: 'continued' });
    assert.equal(tt.sessionId, nx.id);
    tm.killAll();
  } finally { off(); raw.rmSync(nx.file); }
  assert.deepEqual(wrote(), []);
});

test('newSessionSince：cwd 用 realpath 也對得上；別的專案、kind 不是 main、快照裡的都不回；快照時還沒有 chats/ 也行', { skip: process.platform === 'win32' && '建 symlink 要開發人員模式或系統管理員權限（EPERM）' }, async () => {
  const link = path.join(ROOT, 'link-c'); fs.symlinkSync(PROJ_C, link);
  raw.rmSync(path.join(projDir('proj-c'), 'chats'), { recursive: true, force: true });
  const snap = await gstore.snapshot(link);
  assert.equal(snap.files.size, 0);
  raw.mkdirSync(path.join(projDir('proj-c'), 'chats'), { recursive: true });
  const a = chat('proj-c', { at: t(60), lines: [msg('user', 'a', t(60))] });
  chat('proj-c', { at: t(59), kind: 'subagent', lines: [msg('user', 'sub', t(59))] });
  chat('proj-a', { at: t(58), lines: [msg('user', '別的專案', t(58))] });
  const b = chat('proj-c', { at: t(61), lines: [msg('user', 'b', t(61))] });
  assert.deepEqual((await gstore.newSessionSince(link, snap)).map((x) => x.sessionId), [a.id, b.id]);
  const snap2 = await gstore.snapshot(PROJ_C);
  assert.deepEqual(await gstore.newSessionSince(PROJ_C, snap2), []);
  assert.deepEqual(await gstore.newSessionSince(path.join(ROOT, 'work', 'nope'), { at: 0, files: new Set() }), []);
});

// ── 端到端：真 server＋真 PTY＋假 gemini ──
let srv, port, base, H;
const post = (p, body) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body || {}) }).then((r) => r.json());
const get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (r) => { const m = JSON.parse(r.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    got,
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 8000) => new Promise((resolve, reject) => { const hit = got.find(fn); if (hit) return resolve(hit); waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}
const outOf = (c, id) => c.got.filter((m) => (m.t === 'out' || m.t === 'replay') && m.id === id).map((m) => m.d).join('');
const listed = async () => (await get('/api/conversations?fresh=1')).list;
const touchedFake = () => { try { return raw.readFileSync(path.join(GD, 'fake-gemini-touched'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

let startTouched = null;
before(async () => {
  touched.length = 0;
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  startTouched = touched.slice();
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown({ waitPty: true }); });

test('沒啟用 gemini：啟動、清單、搜尋、設定頁的偵測都不讀也不監看 GEMINI_CLI_HOME；開 gemini 分頁回「還沒啟用」', async () => {
  assert.deepEqual(startTouched, [], 'server 啟動沒碰 GEMINI_CLI_HOME');
  touched.length = 0;
  assert.deepEqual((await listed()).map((c) => [c.agent, c.id]), [['claude', CL_ID]]);
  await get('/api/search?q=README');
  const d = await get('/api/agents/detect?id=gemini');
  assert.equal(d.enabled, false); assert.equal(d.result, null, '沒啟用：不執行 gemini'); assert.deepEqual(d.found, [FAKE]); assert.equal(d.notice, null);
  assert.deepEqual(touched, []);
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'off', cwd: PROJ_G, agent: 'gemini' });
  const e = await c.next((m) => m.ref === 'off');
  assert.equal(e.t, 'error'); assert.match(e.m, /Gemini CLI 還沒啟用/);
  await c.close();
  assert.equal(touchedFake(), 0, '沒有執行假 gemini');
});

test('AC2.1：啟用 gemini → 清單同時有 claude 與 gemini（agent、cwd 各自正確；舊目錄、對不上的專案不列）；監看 projects.json 與專案目錄', async () => {
  assert.equal((await post('/api/settings', { agents: { gemini: { enabled: true } } })).ok, true);
  const det = await post('/api/agents/detect', { id: 'gemini' });
  assert.equal(det.result.ok, true); assert.equal(det.result.version, '0.68.0'); assert.equal(det.result.source, 'env'); assert.equal(det.notice, null);
  const list = await listed();
  const by = new Map(list.map((c) => [c.id, c]));
  assert.deepEqual([CL_ID, GA.id, EMPTY.id, TOOLONLY.id].map((id) => [by.get(id)?.agent, by.get(id)?.cwd]),
    [['claude', PROJ_A], ['gemini', PROJ_A], ['gemini', PROJ_A], ['gemini', PROJ_A]]);
  assert.ok(!by.has(XFILE.id) && !by.has(HFILE.id), '.project_root 對不上、舊 sha256 目錄都不列');
  assert.equal(by.get(GA.id).project, by.get(CL_ID).project, '同 cwd 的 claude 與 gemini 對話同一個專案');
  assert.equal(by.get(GA.id).title, '幫我看 README'); assert.equal(by.get(GA.id).resumable, true); assert.equal(by.get(EMPTY.id).resumable, false);
  assert.equal('resumable' in by.get(CL_ID), false, 'claude 的記錄沒有這個欄位（清單快照不變）');
  const u = await get(`/api/conversations/${GA.id}/usage`);
  assert.equal(u.ok, false, '估不到用量：不顯示');
  assert.equal((await get(`/api/conversations/${GA.id}/messages`)).messages[0].text, '幫我看 README');
  const watched = touched.filter(([fn]) => fn === 'watch').map(([, p]) => p);
  assert.deepEqual(watched.sort(), [GD, projDir('proj-a'), projDir('proj-c')].sort());
  assert.deepEqual(wrote(), []); assert.deepEqual(prints(), PRINTS0);
});

test('resume 依內容：沒有可接續內容的 gemini 對話 → start 回可讀的錯、不執行 gemini；前端同一條規則（resumeBlocked）', async () => {
  const n = touchedFake();
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'e', cols: 100, rows: 30, sessionId: EMPTY.id });
  const e = await c.next((m) => m.ref === 'e');
  assert.equal(e.t, 'error'); assert.match(e.m, /還沒有可接續的內容/);
  await c.close();
  assert.equal(touchedFake(), n, '沒有啟動 gemini');
  const info = await get('/api/agents');
  assert.equal(web.resumeBlocked({ agent: 'gemini', resumable: false }), true);
  assert.equal(web.resumeBlocked({ agent: 'gemini', resumable: true }), false);
  assert.equal(web.resumeBlocked({ agent: 'claude' }), false, '沒有這個欄位＝可以接續');
  assert.match(web.resumeBlockedText(info, { agent: 'gemini' }), /^Gemini CLI 的這筆對話還沒有可接續的內容/);
});

test('AC8.1＋AC2.1（端到端）：新 gemini 分頁 --session-id 預指定 → 第一句送出才建檔 → 清單出現（第一次在這個 cwd 跑也會被監看）→ 關掉後從側欄開＝--resume <id>；不碰 ~/.gemini', { skip: process.platform === 'win32' && '真 PTY＋假 gemini（node 腳本）在 Windows 的 conpty 起不來' }, async () => {
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'g1', cols: 100, rows: 30, cwd: PROJ_G, agent: 'gemini' });
  const st = await c.next((m) => m.ref === 'g1');
  assert.equal(st.t, 'started', st.m); assert.equal(st.term.agent, 'gemini');
  const id = st.term.id, sid = st.term.sessionId;
  assert.match(sid, /^[0-9a-f-]{36}$/); assert.equal(st.term.tui?.commands?.compact, '/compress', 'termInfo 帶 gemini 的 TuiProfile');
  await c.next(() => new RegExp(`FAKE-GEMINI .*args=--session-id ${sid} home=set`).test(outOf(c, id)));
  // 第一次在 PROJ_G 跑：假 gemini 改了 projects.json → server 重算監看，新專案的目錄也被監看
  const slug = await until(() => { try { return JSON.parse(raw.readFileSync(path.join(GD, 'projects.json'), 'utf8')).projects[fs.realpathSync(PROJ_G)]; } catch { return null; } }, 4000, '登記專案');
  await until(() => touched.some(([fn, p]) => fn === 'watch' && p === projDir(slug)), 6000, '監看新專案的目錄');
  assert.ok(!(await listed()).some((x) => x.id === sid), '還沒送出：沒有檔、不列');
  c.send({ t: 'in', id, d: '第一句話\r' });
  await c.next(() => new RegExp(`SESSION ${sid}`).test(outOf(c, id)));
  const item = await until(async () => (await get('/api/conversations')).list.find((x) => x.id === sid), 6000, '清單出現新對話（監看觸發，不是 fresh）');
  assert.equal(item.agent, 'gemini'); assert.equal(item.title, '第一句話'); assert.equal(item.resumable, true);
  assert.equal(fs.realpathSync(item.cwd), fs.realpathSync(PROJ_G));
  assert.ok(!c.got.some((m) => m.t === 'rebind' && m.id === id), '預指定 id：不走綁定');
  c.send({ t: 'kill', id }); await c.next((m) => m.t === 'term-closed' && m.id === id);
  await sleep(300);
  assert.ok(fs.existsSync(item.file), '有內容的 session 結束後留著');
  c.send({ t: 'start', ref: 'r1', cols: 100, rows: 30, sessionId: sid });
  const rs = await c.next((m) => m.ref === 'r1');
  assert.equal(rs.t, 'started', rs.m); assert.equal(rs.term.agent, 'gemini'); assert.equal(rs.term.sessionId, sid);
  await c.next(() => new RegExp(`args=--resume ${sid} home=set`).test(outOf(c, rs.term.id)));
  c.send({ t: 'in', id: rs.term.id, d: '接著問\r' });
  await until(async () => (await gstore.messages(item.file)).some((x) => x.text === '接著問'), 4000, 'resume 後寫進同一個檔');
  c.send({ t: 'kill', id: rs.term.id });
  await c.close();
  assert.equal(fs.existsSync(path.join(UH, '.gemini')), false, '家目錄底下沒有 .gemini');
  assert.deepEqual(wrote(), [], 'App 沒寫 GEMINI_CLI_HOME（檔都是假 gemini 寫的）'); assert.deepEqual(prints(), PRINTS0);
});

test('空 session 自刪（mayVanish）：只有錯誤訊息的 session 列為不可接續；gemini 結束時刪檔 → 監看到刪除、清單移除', { skip: process.platform === 'win32' && '真 PTY＋假 gemini（node 腳本）在 Windows 的 conpty 起不來' }, async () => {
  const c = client(); await c.ready;
  process.env.FAKE_GEMINI_API_ERROR = '1'; // 這一支假 gemini 送出時只記 error（像 429）
  c.send({ t: 'start', ref: 'v1', cols: 100, rows: 30, cwd: PROJ_G, agent: 'gemini' });
  const st = await c.next((m) => m.ref === 'v1');
  delete process.env.FAKE_GEMINI_API_ERROR;
  const id = st.term.id, sid = st.term.sessionId;
  await c.next(() => /FAKE-GEMINI/.test(outOf(c, id)));
  c.send({ t: 'in', id, d: '會失敗的一句\r' });
  await c.next(() => new RegExp(`SESSION ${sid}`).test(outOf(c, id)));
  const item = await until(async () => (await listed()).find((x) => x.id === sid), 6000, '清單出現');
  assert.equal(item.resumable, false);
  const n = c.got.filter((m) => m.t === 'changed').length;
  c.send({ t: 'kill', id }); await c.next((m) => m.t === 'term-closed' && m.id === id);
  await until(() => !fs.existsSync(item.file), 4000, '假 gemini 結束時刪檔');
  await c.next(() => c.got.filter((m) => m.t === 'changed').length > n, 6000);
  await until(async () => !(await get('/api/conversations')).list.some((x) => x.id === sid), 6000, '清單移除（監看觸發）');
  await c.close();
  assert.deepEqual(wrote(), []);
});

test('AC3.4（端到端，真 PTY＋假 gemini）：inject 的 /clear → 不建檔、不重綁 → 下一句 → 新的隨機 id → rebind reason clear；archiveAfterClear 也不搬 gemini 的檔', { skip: process.platform === 'win32' && '真 PTY＋假 gemini（node 腳本）在 Windows 的 conpty 起不來' }, async () => {
  assert.equal((await post('/api/settings', { archiveAfterClear: true })).ok, true);
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'k1', cols: 100, rows: 30, cwd: PROJ_G, agent: 'gemini' });
  const st = await c.next((m) => m.ref === 'k1');
  const id = st.term.id, first = st.term.sessionId;
  await c.next(() => /FAKE-GEMINI/.test(outOf(c, id)));
  c.send({ t: 'in', id, d: '第一句\r' });
  await c.next(() => new RegExp(`SESSION ${first}`).test(outOf(c, id)));
  const oldFile = await until(() => gstore.fileOf(PROJ_G, first), 4000, '舊檔');
  const before = raw.statSync(oldFile);
  // 前端 inject('/clear') 對 gemini 送的位元組（tui-map.js 的 injectPlan）：包 bracketed paste、250ms 後 Enter
  c.send({ t: 'in', id, d: '\x1b[200~/clear\x1b[201~' }); await sleep(250); c.send({ t: 'in', id, d: '\r' });
  await c.next(() => /CLEARED/.test(outOf(c, id)));
  await sleep(1500);
  assert.ok(!c.got.some((m) => m.t === 'rebind' && m.id === id), '/clear 後沒送訊息：沒有新檔、不重綁');
  c.send({ t: 'in', id, d: '清空後的第一句\r' });
  const rb = await c.next((m) => m.t === 'rebind' && m.id === id, 6000);
  assert.equal(rb.reason, 'clear'); assert.equal(rb.from, first); assert.notEqual(rb.sessionId, first);
  assert.match(outOf(c, id), new RegExp(`SESSION ${rb.sessionId}`), '新 id 是 gemini 自己發的');
  const term = await c.next((m) => m.t === 'term' && m.term.id === id && m.term.sessionId === rb.sessionId);
  assert.equal(term.term.agent, 'gemini');
  await sleep(500);
  const after = raw.statSync(oldFile);
  assert.equal(after.size, before.size, '舊檔沒被改寫、沒被歸檔'); assert.equal(after.mtimeMs, before.mtimeMs);
  c.send({ t: 'kill', id });
  await c.close();
  assert.deepEqual(wrote(), []);
  assert.equal((await post('/api/settings', { archiveAfterClear: false })).ok, true);
});

test('唯讀（API）：gemini 對話改名、改色只寫工作台的 convmeta；歸檔、還原、刪除回 unsupported；GEMINI_CLI_HOME 沒被改', async () => {
  const r1 = await post(`/api/conversations/${GA.id}/rename`, { title: '新名字' });
  assert.equal(r1.ok, true);
  assert.equal((await listed()).find((x) => x.id === GA.id).title, '新名字');
  const cm = JSON.parse(raw.readFileSync(path.join(process.env.CC_HOME, 'cc-client', 'convmeta.json'), 'utf8'));
  assert.equal(cm.items[`gemini:${GA.id}`].title, '新名字');
  const rc = await post(`/api/conversations/${GA.id}/color`, { color: 'green' }); // 分頁顏色（#85）：寫 convmeta，不寫 gemini 的檔
  assert.equal(rc.ok, true);
  assert.equal((await listed()).find((x) => x.id === GA.id).color, 'green');
  assert.equal(JSON.parse(raw.readFileSync(path.join(process.env.CC_HOME, 'cc-client', 'convmeta.json'), 'utf8')).items[`gemini:${GA.id}`].color, 'green');
  for (const op of ['archive', 'delete', 'restore']) {
    const r = await post(`/api/conversations/${GA.id}/${op}`, { force: true });
    assert.equal(r.ok, false, op); assert.equal(r.unsupported, true, op);
  }
  assert.deepEqual(prints(), PRINTS0); assert.deepEqual(wrote(), []);
});

test('AC1.3／AC1.4（端到端）：找不到 gemini、版本太舊 → 分頁顯示原因、不執行 gemini；設定頁的偵測結果同一段訊息', async () => {
  const n = touchedFake();
  const c = client(); await c.ready;
  const tryOpen = async (ref) => { c.send({ t: 'start', ref, cols: 100, rows: 30, cwd: PROJ_G, agent: 'gemini' }); const st = await c.next((m) => m.ref === ref); assert.equal(st.t, 'started', st.m); return st; };
  process.env.CC_GEMINI_BIN = path.join(ROOT, 'bin', 'gemini-missing');
  try {
    const d = await post('/api/agents/detect', { id: 'gemini' });
    assert.equal(d.result.reason, 'missing');
    const st = await tryOpen('m1');
    assert.equal(st.term.alive, false); assert.equal(st.term.title, 'Gemini CLI 無法啟動');
    await c.next(() => /找不到 gemini 指令/.test(outOf(c, st.term.id)));
    process.env.CC_GEMINI_BIN = FAKE; process.env.FAKE_GEMINI_VERSION = '0.22.5';
    const d2 = await post('/api/agents/detect', { id: 'gemini' });
    assert.equal(d2.result.reason, 'old'); assert.match(d2.result.message, /請升級到 0\.68\.0 以上。目前版本 0\.22\.5/);
    const st2 = await tryOpen('o1');
    await c.next(() => /版本太舊，請升級到 0\.68\.0/.test(outOf(c, st2.term.id)));
    c.send({ t: 'kill', id: st.term.id }); c.send({ t: 'kill', id: st2.term.id });
  } finally {
    process.env.CC_GEMINI_BIN = FAKE; delete process.env.FAKE_GEMINI_VERSION;
    await post('/api/agents/detect', { id: 'gemini' });
    await c.close();
  }
  assert.equal(touchedFake(), n, '偵測不過：沒有啟動 gemini');
});

test('設定頁：已啟用但沒有 projects.json → /api/agents/detect 帶 notice', async () => {
  const pf = path.join(GD, 'projects.json'); const keep = raw.readFileSync(pf);
  raw.rmSync(pf);
  try {
    const d = await get('/api/agents/detect?id=gemini');
    assert.match(d.notice, /請先在終端機用新版 gemini 跑一次/);
  } finally { raw.writeFileSync(pf, keep); }
});

// T-002 #83：codex 的 SessionStore（rollout 唯讀、側欄列出、resume）與「不預先指定 id 的新對話」綁定（R9）。
// AC2.1 兩邊都列、AC2.3 follow 有回傳就 rebind、AC6.1 閒置不逾時／送出後綁定／逾時不綁、AC6.2 同 cwd 兩分頁＋桌面版 rollout、
// 沒啟用 codex 時完全不碰 CODEX_HOME。全部用拋棄式 CC_HOME／CODEX_HOME／HOME；codex 一律是假的（fake-codex.cjs 或測試裡的假 PTY）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-cxstore-'));
const UH = path.join(ROOT, 'home');
const CODEX_HOME = path.join(ROOT, 'codex-home');
const SESS = path.join(CODEX_HOME, 'sessions');
const PROJ_A = path.join(ROOT, 'work', 'proj-a'); // claude 的專案，也是桌面版 thread 的 cwd
const PROJ_B = path.join(ROOT, 'work', 'proj-b'); // codex CLI 的專案
const PROJ_C = path.join(ROOT, 'work', 'proj-c'); // 綁定測試用
for (const d of [UH, CODEX_HOME, PROJ_A, PROJ_B, PROJ_C]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：不會碰到使用者的 claude
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE; // 設了就不掃 PATH：不會碰到使用者真的 codex
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_CODEX_')) delete process.env[k];

// ── 間諜：記下所有碰到 CODEX_HOME 的檔案系統呼叫（證明沒啟用時完全不讀、不監看；任何時候都不寫）──
const touched = []; // [fn, path]
const codexWatchers = []; // App 對 CODEX_HOME 開的 fs.watch（測 'error' 事件）
// 測試自己寫 fixture、量指紋用沒被包的原版（只有 App 的呼叫算數）
let quiet = 0; // >0：測試自己在動檔（rmSync 內部會呼叫被包的 unlinkSync），不記
const own = (fn) => (...a) => { quiet++; try { return fn(...a); } finally { quiet--; } };
const raw = { writeFileSync: own(fs.writeFileSync.bind(fs)), rmSync: own(fs.rmSync.bind(fs)), appendFileSync: own(fs.appendFileSync.bind(fs)), statSync: own(fs.statSync.bind(fs)) };
const READS = [[fs, 'watch'], [fs, 'readdirSync'], [fs, 'existsSync'], [fs, 'statSync'], [fsp, 'readdir'], [fsp, 'open'], [fsp, 'stat'], [fsp, 'readFile']];
const WRITES = [[fs, 'writeFileSync'], [fs, 'appendFileSync'], [fs, 'renameSync'], [fs, 'rmSync'], [fs, 'unlinkSync'], [fsp, 'writeFile'], [fsp, 'appendFile'], [fsp, 'rename'], [fsp, 'rm'], [fsp, 'unlink'], [fsp, 'copyFile']];
const underCodex = (p) => typeof p === 'string' && path.resolve(p).startsWith(CODEX_HOME);
for (const [mod, fn] of [...READS, ...WRITES]) {
  const orig = mod[fn];
  mod[fn] = function (p, ...rest) {
    const r = orig.call(this, p, ...rest);
    if (!quiet && underCodex(p)) { touched.push([fn, p]); if (fn === 'watch') codexWatchers.push(r); }
    return r;
  };
}
const codexCalls = () => touched.length;
const wrote = () => touched.filter(([fn]) => WRITES.some(([, w]) => w === fn));

const agents = await import('../core/agents/index.js');
const conv = await import('../core/conversations.js');
const { TermManager } = await import('../core/pty.js');
const codexStore = agents.get('codex').store;
const P = await import('../core/paths.js');
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000, what = '條件') => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('等不到：' + what); };

// ── fixtures（測試直接寫檔，不經 App）──
const p2 = (n) => String(n).padStart(2, '0');
const dayDir = (d) => path.join(SESS, String(d.getFullYear()), p2(d.getMonth() + 1), p2(d.getDate()));
const stampOf = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
const L = (ts, type, payload) => JSON.stringify({ timestamp: ts, type, payload });
// 寫一份 rollout；回 { id, file }
function rollout({ cwd, originator = 'codex_cli_rs', at = new Date(), id = randomUUID(), say = [], extra = {} }) {
  const dir = dayDir(at); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-${stampOf(at)}-${id}.jsonl`);
  const ts = at.toISOString();
  const ls = [
    L(ts, 'session_meta', { id, timestamp: ts, cwd, originator, cli_version: '0.170.0', source: 'cli', model_provider: 'openai', ...extra }),
    L(ts, 'turn_context', { cwd, model: 'gpt-5-codex', effort: 'medium' }),
    L(ts, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n<cwd>${cwd}</cwd>\n</environment_context>` }] }),
  ];
  for (const [i, s] of say.entries()) {
    const t = new Date(at.getTime() + (i + 1) * 60000).toISOString();
    ls.push(L(t, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: s }] }));
    ls.push(L(t, 'event_msg', { type: 'user_message', message: s, images: [] }));
    ls.push(L(t, 'event_msg', { type: 'agent_message', message: `答：${s}` }));
    ls.push(L(t, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `答：${s}` }] }));
    ls.push(L(t, 'event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 5000, output_tokens: 200, reasoning_output_tokens: 100, total_tokens: 5300 }, model_context_window: 272000 } }));
  }
  raw.writeFileSync(file, ls.join('\n') + '\n');
  return { id, file };
}
const T0 = new Date(2026, 10, 18, 9, 0, 0); // 本地時間 2026-11-18 09:00（過去的日期資料夾）
const CX = rollout({ cwd: PROJ_B, at: T0, say: ['幫我看 README', '再跑一次測試'] });
const DESK = rollout({ cwd: PROJ_A, at: new Date(T0.getTime() + 3600000), originator: 'Codex Desktop', say: ['桌面版的問題'] });
const FORK = rollout({ cwd: PROJ_B, at: new Date(T0.getTime() + 7200000), extra: { forked_from_id: CX.id, parent_thread_id: CX.id }, say: ['分叉出來的'] });
// 不該被列出的：壓縮檔、archived_sessions、session_index
raw.writeFileSync(path.join(dayDir(T0), `rollout-${stampOf(T0)}-${randomUUID()}.jsonl.zst`), 'zstd');
fs.mkdirSync(path.join(CODEX_HOME, 'archived_sessions'), { recursive: true });
raw.writeFileSync(path.join(CODEX_HOME, 'archived_sessions', `rollout-${stampOf(T0)}-${randomUUID()}.jsonl`), L(T0.toISOString(), 'session_meta', { id: randomUUID(), cwd: PROJ_B }) + '\n');
raw.writeFileSync(path.join(CODEX_HOME, 'session_index.jsonl'), JSON.stringify({ id: CX.id, thread_name: '幫我看 README', updated_at: T0.toISOString() }) + '\n');
// claude 的對話
const CL_ID = randomUUID();
fs.mkdirSync(path.join(P.PROJECTS_DIR, P.folderOf(PROJ_A)), { recursive: true });
fs.writeFileSync(path.join(P.PROJECTS_DIR, P.folderOf(PROJ_A), `${CL_ID}.jsonl`),
  JSON.stringify({ type: 'user', sessionId: CL_ID, cwd: PROJ_A, timestamp: T0.toISOString(), message: { role: 'user', content: 'claude 這邊' } }) + '\n');
// CODEX_HOME 裡 fixture 的指紋（之後比對：App 沒改過任何一個）
const FIXTURES = [CX.file, DESK.file, FORK.file, path.join(CODEX_HOME, 'session_index.jsonl')];
const prints = () => FIXTURES.map((f) => { const st = raw.statSync(f); return `${f}:${st.size}:${st.mtimeMs}`; });
const PRINTS0 = prints();

// ── 單元：store ──
test('codex store：只列 sessions/ 的 rollout-*.jsonl（不列 .zst、archived_sessions、session_index）；parse 取 session_meta 的 cwd 與 originator', async () => {
  const list = await codexStore.list();
  assert.deepEqual(list.map((e) => e.file).sort(), [CX.file, DESK.file, FORK.file].sort());
  assert.ok(list.every((e) => e.state === 'recent' && !e.folder), '唯讀 agent 一律 recent；folder 由 cwd 算');
  const d = await codexStore.parse(CX.file);
  assert.equal(d.sessionId, CX.id); assert.equal(d.cwd, PROJ_B); assert.equal(d.originator, 'codex_cli_rs'); assert.equal(d.cliVersion, '0.170.0');
  assert.equal(d.title, '幫我看 README', '標題＝第一句使用者訊息（不是 codex 注入的 environment_context）'); assert.equal(d.titleSource, 'first-user');
  assert.equal(d.preview, '答：再跑一次測試'); assert.equal(d.model, 'gpt-5-codex');
  assert.equal(d.promptTs, new Date(T0.getTime() + 120000).toISOString()); assert.equal(d.replyTs, d.promptTs); assert.equal(d.firstTs, T0.toISOString());
  assert.equal(d.color, null);
  assert.equal((await codexStore.parse(DESK.file)).originator, 'Codex Desktop');
  assert.equal(codexStore.sessionIdOf(path.relative(SESS, CX.file)), CX.id);
  assert.equal(codexStore.sessionIdOf('2026/11/18/rollout-x-' + CX.id + '.jsonl.zst'), null);
  assert.equal(await codexStore.fileOf('/somewhere/else', CX.id), CX.file, 'id 全域唯一：不比對 cwd');
  assert.equal(await codexStore.fileOf(PROJ_B, randomUUID()), null);
});

test('codex store：全文／搜尋／用量／摘錄；follow 一律 null（forked_from_id 不是接續）；沒有 rename；全程沒寫 CODEX_HOME', async () => {
  const before = touched.length;
  const msgs = await codexStore.messages(CX.file, '測試');
  assert.deepEqual(msgs.map((m) => [m.role, m.text, m.hit]), [['user', '幫我看 README', false], ['assistant', '答：幫我看 README', false], ['user', '再跑一次測試', true], ['assistant', '答：再跑一次測試', true]]);
  assert.deepEqual(await codexStore.search(CX.file, 'readme'), { count: 2, snippet: '幫我看 README…' });
  assert.equal(await codexStore.search(CX.file, '不存在的字'), null);
  assert.deepEqual(await codexStore.usage(CX.file), { tokens: 5200, model: 'gpt-5-codex', contextWindow: 272000 });
  assert.match(await codexStore.excerpt(CX.file), /^使用者：幫我看 README\n助理：答：幫我看 README/);
  assert.equal(await codexStore.follow(FORK.file), null);
  assert.equal(codexStore.rename, undefined, '沒有 rename：改名寫工作台的 convmeta.json（#85，convmeta.test.js）');
  assert.ok(touched.length > before);
  assert.deepEqual(wrote(), []); assert.deepEqual(prints(), PRINTS0);
});

test('codex store：第一行很長（session_meta 帶大段 instructions）或還沒寫完也取得到 cwd', async () => {
  const id = randomUUID();
  const big = rollout({ cwd: PROJ_B, at: new Date(T0.getTime() - 86400000), id, extra: { base_instructions: { text: 'x'.repeat(200 * 1024) } }, say: ['長的'] });
  const d = await codexStore.parse(big.file);
  assert.equal(d.cwd, PROJ_B); assert.equal(d.sessionId, id); assert.equal(d.title, '長的');
  const half = path.join(path.dirname(big.file), `rollout-2026-11-17T08-00-00-${randomUUID()}.jsonl`);
  const full = L(T0.toISOString(), 'session_meta', { id: 'x', cwd: PROJ_B, originator: 'codex_cli_rs', note: 'y'.repeat(100) });
  raw.writeFileSync(half, full.slice(0, full.length - 60)); // 寫到一半（note 還沒寫完）
  const { metaOf } = await import('../core/agents/codex/rollout.js');
  assert.equal(metaOf(fs.readFileSync(half, 'utf8')).cwd, PROJ_B, '不完整的第一行用 regex 撈');
  raw.rmSync(big.file); raw.rmSync(half);
});

test('codex store：只有 response_item（沒有 user_message／agent_message 事件）的 rollout 也能解析；codex 注入的 <environment_context> 不當標題', async () => {
  const id = randomUUID(), at = new Date(T0.getTime() - 3 * 86400000), ts = (m) => new Date(at.getTime() + m * 60000).toISOString();
  const dir = dayDir(at); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-${stampOf(at)}-${id}.jsonl`);
  raw.writeFileSync(file, [
    L(ts(0), 'session_meta', { id, timestamp: ts(0), cwd: PROJ_B, originator: 'codex_vscode' }),
    L(ts(0), 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n<cwd>x</cwd>\n</environment_context>' }] }),
    L(ts(0), 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for x' }] }),
    L(ts(1), 'event_msg', { type: 'task_started' }),
    L(ts(1), 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '舊格式的問題' }] }),
    L(ts(2), 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '舊格式的回答' }] }),
    L(ts(2), 'event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n');
  try {
    const d = await codexStore.parse(file);
    assert.equal(d.title, '舊格式的問題'); assert.equal(d.titleSource, 'first-user'); assert.equal(d.preview, '舊格式的回答');
    assert.equal(d.promptTs, ts(1)); assert.equal(d.replyTs, ts(2)); assert.equal(d.originator, 'codex_vscode');
    assert.deepEqual((await codexStore.messages(file)).map((m) => [m.role, m.text]), [['user', '舊格式的問題'], ['assistant', '舊格式的回答']]);
    assert.equal((await codexStore.search(file, '舊格式')).count, 2);
    assert.equal(await codexStore.excerpt(file), '使用者：舊格式的問題\n助理：舊格式的回答');
  } finally { raw.rmSync(file); }
});

test('codex store：檔尾被長工具輸出塞滿時往回找使用者訊息最多 SCAN_BACK_MAX，不整檔讀', async () => {
  const { SCAN_BACK_MAX, TAIL_BYTES } = await import('../core/agents/codex/rollout.js');
  const at = new Date(T0.getTime() - 4 * 86400000);
  const big = (n) => L(at.toISOString(), 'response_item', { type: 'function_call_output', output: 'z'.repeat(n) });
  const mk = (padBytes) => { const r = rollout({ cwd: PROJ_B, at, say: ['很早的問題'] }); raw.appendFileSync(r.file, big(padBytes) + '\n'); return r; };
  const near = mk(TAIL_BYTES * 2); // 使用者訊息在檔尾 128KB 之外、4MB 之內：找得到
  const far = mk(SCAN_BACK_MAX + 1024); // 在 4MB 之外：不讀整檔，promptTs 退回 null（activeAt 用 firstTs）
  try {
    assert.equal((await codexStore.parse(near.file)).promptTs, new Date(at.getTime() + 60000).toISOString());
    const d = await codexStore.parse(far.file);
    assert.equal(d.promptTs, null); assert.equal(d.firstTs, at.toISOString()); assert.equal(d.title, '很早的問題', '標題從檔頭取');
  } finally { raw.rmSync(near.file); raw.rmSync(far.file); }
});

test('activeStores：沒給設定＝一個都沒有（fail-closed，#115）；每個 agent（含 claude，R13）都要 enabled===true；原型鍵不算', () => {
  const ids = (se) => conv.activeStores(se).map((s) => s.agent);
  const on = { claude: { enabled: true } };
  assert.deepEqual(ids(), [], '不知道誰啟用＝不掃任何存檔（claude 關掉時也不會因為漏傳設定去讀 ~/.claude）');
  assert.deepEqual(ids(null), []); assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ agents: { ...on, codex: { enabled: false } } }), ['claude']);
  assert.deepEqual(ids({ agents: { ...on, codex: { enabled: 'yes' } } }), ['claude']);
  assert.deepEqual(ids({ agents: { ...on, codex: { enabled: true } } }), ['claude', 'codex']);
  assert.deepEqual(ids({ agents: Object.create({ ...on, codex: { enabled: true } }) }), [], '只認自己的鍵');
  assert.deepEqual(ids({ agents: { claude: { enabled: false } } }), [], 'claude 也要啟用（R13：不再一律啟用）');
  assert.deepEqual(ids({ agents: { claude: { enabled: false }, codex: { enabled: true } } }), ['codex']);
  assert.equal(conv.lifecycleOk({ agent: 'codex' }), false); assert.equal(conv.lifecycleOk({ agent: 'claude' }), true); assert.equal(conv.lifecycleOk({}), true);
});

test('唯讀：codex 對話的歸檔／還原／刪除在 core 直接拒絕，不搬不刪', async () => {
  const c = { agent: 'codex', id: CX.id, file: CX.file, state: 'recent', cwd: PROJ_B };
  await assert.rejects(conv.archive(c), /唯讀/);
  await assert.rejects(conv.restore({ ...c, state: 'archived' }), /唯讀/);
  let recycled = 0;
  await assert.rejects(conv.remove(c, { recycle: async () => { recycled++; } }), /唯讀/);
  assert.equal(recycled, 0); assert.deepEqual(prints(), PRINTS0); assert.deepEqual(wrote(), []);
});

// ── 單元：TermManager 的綁定（真的 codex store＋假 PTY：送出時「codex」才寫 rollout）──
// mkPty：write 收到裸 \r 時呼叫 onSubmit（模擬 codex 在第一句送出後建立 rollout）
function mkPty(onSubmit = () => {}) {
  return (bin, args, opts) => {
    const p = { writes: [], opts, onData() {}, onExit(fn) { p.exit = fn; }, resize() {}, kill() { p.exit?.({ exitCode: 0 }); } };
    p.write = (d) => { p.writes.push(d); if (/(^|[^\x1b])\r/.test(d) && !d.startsWith('\x1b[200~')) onSubmit(p); };
    return p;
  };
}
// 現在這一刻在今天的日期資料夾寫一份 codex 的 rollout（每次時間戳往後一秒，排序穩定）
let seq = 0;
const nowRollout = (cwd, opts = {}) => rollout({ cwd, at: new Date(Date.now() + 1000 * seq++), say: ['第一句'], ...opts });

test('AC6.1：新 codex 分頁 sessionId:null；閒置多久都不逾時（沒有計時器）；送出第一句後找到新檔就 rebind（reason bind、from null）', async () => {
  const evs = []; let made = null;
  const tm = new TermManager({ rebindMs: 400, spawnFn: mkPty(() => { made ??= nowRollout(PROJ_C); }), onEvent: (t, ev) => evs.push(ev) });
  const t = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE });
  assert.equal(t.sessionId, null); assert.equal(t.newWatch.until, 0); assert.equal(t.newWatch.timer, null, '閒置：沒有計時器');
  await sleep(1200); // 比逾時（400ms）久得多
  assert.equal(t.newWatch?.until, 0); assert.deepEqual(evs, []);
  tm.write(t.id, 'hello codex'); assert.equal(t.newWatch.until, 0, '還沒按 Enter');
  tm.write(t.id, '\r');
  assert.ok(made, '送出後 codex 才建立 rollout');
  const ev = await until(() => evs.find((e) => e.t === 'rebind'), 3000, 'rebind');
  assert.deepEqual(ev, { t: 'rebind', sessionId: made.id, from: null, reason: 'bind' });
  assert.equal(t.sessionId, made.id); assert.equal(t.newWatch, null, '綁到就停');
  assert.equal(tm.bySession(made.id), t);
  tm.killAll(); raw.rmSync(made.file);
});

test('AC6.1：送出後逾時仍沒有檔 → 不綁、回到閒置；之後別人寫的同 cwd rollout 不會被綁走；再送出才重新計時（快照重拍）', async () => {
  const evs = [];
  const tm = new TermManager({ rebindMs: 300, spawnFn: mkPty(), onEvent: (t, ev) => evs.push(ev) });
  const t = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE });
  tm.write(t.id, 'hi\r');
  assert.ok(t.newWatch.until > 0);
  await sleep(1300);
  assert.equal(t.newWatch.until, 0, '逾時：回到閒置'); assert.equal(t.sessionId, null); assert.equal(t.alive, true, '分頁仍可用');
  const other = nowRollout(PROJ_C); // 別的 codex（例：桌面版）之後才在同一個 cwd 寫的
  await sleep(1300);
  assert.deepEqual(evs, [], '沒有送出就不再找');
  tm.write(t.id, 'again\r'); // 重新計時，快照在這一刻重拍：other 已經存在，不算
  await sleep(1300);
  assert.deepEqual(evs, []); assert.equal(t.sessionId, null);
  tm.killAll(); raw.rmSync(other.file);
});

test('送出的判定：Alt+Enter（\\x1b\\r）、Ctrl+J、bracketed paste 裡的換行都不算；帶 prefill 時啟動就算送出', async () => {
  const tm = new TermManager({ rebindMs: 300, spawnFn: mkPty() });
  const t = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE });
  for (const d of ['\x1b\r', '\n', 'a\nb', '\x1b[200~line1\rline2\x1b[201~', '\x1b[I']) { tm.write(t.id, d); assert.equal(t.newWatch.until, 0, JSON.stringify(d)); }
  tm.write(t.id, '\x1b[200~貼上的\x1b[201~\r'); assert.ok(t.newWatch.until > 0, '貼上後按 Enter 算送出');
  const t2 = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE, prefill: '先看 README' });
  assert.ok(t2.newWatch.until > 0, 'prefill：codex 啟動就自己送出第一句');
  const t3 = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE, prefill: '   ' });
  assert.equal(t3.newWatch.until, 0);
  const cl = tm.start({ agent: 'claude', cwd: PROJ_C });
  assert.equal(cl.newWatch, undefined, 'claude（預先指定 id）沒有綁定監看'); assert.ok(cl.sessionId);
  const r = tm.start({ agent: 'codex', sessionId: CX.id, cwd: PROJ_B, bin: FAKE });
  assert.equal(r.newWatch, undefined, 'resume 不綁'); assert.equal(r.sessionId, CX.id);
  tm.killAll();
});

test('停用 agent：dropNewSessionWatches 收掉那個 agent 分頁的綁定監看，之後送出不再讀它的存檔', () => {
  const tm = new TermManager({ rebindMs: 300, spawnFn: mkPty() });
  const t = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE });
  tm.dropNewSessionWatches([codexStore]); assert.ok(t.newWatch, '還在啟用：不動');
  tm.dropNewSessionWatches(conv.activeStores({ agents: { claude: { enabled: true } } })); // 只剩 claude
  assert.equal(t.newWatch, null);
  const n = touched.length; tm.write(t.id, 'hi\r'); assert.equal(touched.length, n, '送出不再拍快照');
  tm.killAll();
});

test('AC6.2：同 cwd 兩個 codex 分頁＋桌面版 rollout（更早／別的 cwd／spawn 後送出前）→ 各綁各的、不綁同一筆、不綁桌面版', async () => {
  const early = nowRollout(PROJ_C, { originator: 'Codex Desktop' }); // spawn 前就在：在快照裡
  const evs = []; const mine = new Map(); // pty → rollout
  const real = fs.realpathSync(PROJ_C);
  const tm = new TermManager({
    rebindMs: 5000, onEvent: (t, ev) => evs.push([t.id, ev]),
    // A 的 codex 記 realpath（macOS /var → /private/var）、B 的記原字串：兩種都要認得
    spawnFn: mkPty((p) => { if (!mine.has(p)) mine.set(p, nowRollout(p.tag === 'A' ? real : PROJ_C)); }),
  });
  const A = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE }); A.pty.tag = 'A';
  const B = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE }); B.pty.tag = 'B';
  const otherCwd = nowRollout(PROJ_A, { originator: 'Codex Desktop' }); // spawn 後、別的 cwd
  const sneaky = nowRollout(PROJ_C, { originator: 'Codex Desktop' });   // spawn 後、送出前、同 cwd：送出那一刻重拍的快照排除它
  tm.write(A.id, 'A 的第一句\r');
  tm.write(B.id, 'B 的第一句\r');
  await until(() => A.sessionId && B.sessionId, 5000, '兩個分頁都綁到');
  assert.equal(A.sessionId, mine.get(A.pty).id); assert.equal(B.sessionId, mine.get(B.pty).id);
  assert.notEqual(A.sessionId, B.sessionId);
  for (const x of [early, otherCwd, sneaky]) assert.ok(![A.sessionId, B.sessionId].includes(x.id), '不綁桌面版');
  assert.equal(evs.filter(([, e]) => e.t === 'rebind').length, 2);
  tm.killAll();
  for (const x of [early, otherCwd, sneaky, ...mine.values()]) raw.rmSync(x.file);
});

test('AC6.2：兩個分頁幾乎同時送出、兩份 rollout 都在兩次送出之後才出現 → 仍然不會綁到同一筆', async () => {
  const made = [];
  const tm = new TermManager({ rebindMs: 5000, spawnFn: mkPty(() => { setTimeout(() => made.push(nowRollout(PROJ_C)), 30); }) });
  const A = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE });
  const B = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE });
  tm.write(A.id, 'A\r'); tm.write(B.id, 'B\r'); // 兩邊的快照都不含任何一份；兩邊的 tick 對齊
  await until(() => A.sessionId && B.sessionId, 5000, '兩個分頁都綁到');
  assert.notEqual(A.sessionId, B.sessionId);
  assert.deepEqual([A.sessionId, B.sessionId].sort(), made.map((x) => x.id).sort());
  tm.killAll(); for (const x of made) raw.rmSync(x.file);
});

test('逾時照第一次送出算：計時中再送出不延長', async () => {
  const tm = new TermManager({ rebindMs: 300, spawnFn: mkPty() });
  const t = tm.start({ agent: 'codex', cwd: PROJ_C, bin: FAKE });
  tm.write(t.id, 'a\r'); const u = t.newWatch.until;
  await sleep(50); tm.write(t.id, 'b\r');
  assert.equal(t.newWatch.until, u);
  tm.killAll();
});

test('AC3.4：已綁定的 codex 分頁 /clear（inject 包的 bracketed paste）→ 快照、閒置不計時；/clear 之後才出現的別人的 rollout 不算；下一句送出才找 → rebind（reason clear、from 舊 id）', async () => {
  const evs = []; const made = [];
  // 模擬 codex 0.170：/clear 不建檔，下一句送出才建立新 rollout
  const tm = new TermManager({ rebindMs: 4000, onEvent: (t, ev) => evs.push(ev), spawnFn: (bin, args, opts) => {
    const p = { line: '', onData() {}, onExit(fn) { p.exit = fn; }, resize() {}, kill() { p.exit?.({ exitCode: 0 }); } };
    p.write = (d) => { for (const ch of d.replace(/\x1b\[20[01]~/g, '')) { if (ch === '\r') { if (p.line && !/^\/clear/.test(p.line)) made.push(nowRollout(PROJ_C)); p.line = ''; } else if (ch >= ' ') p.line += ch; } };
    return p;
  } });
  const old = nowRollout(PROJ_C);
  const t = tm.start({ agent: 'codex', sessionId: old.id, cwd: PROJ_C, bin: FAKE });
  tm.write(t.id, '\x1b[200~/clear\x1b[201~'); tm.write(t.id, '\r');
  assert.ok(t.newWatch); assert.equal(t.newWatch.until, 0); assert.equal(t.newWatch.from, old.id);
  const sneaky = nowRollout(PROJ_C, { originator: 'Codex Desktop' }); // /clear 之後、下一句之前同 cwd 別人寫的：送出那一刻重拍的快照排除它
  await sleep(1200);
  assert.deepEqual(evs, [], '閒置：沒送出不找、不逾時'); assert.equal(t.sessionId, old.id);
  tm.write(t.id, '新的一句\r');
  assert.equal(made.length, 1);
  const ev = await until(() => evs.find((e) => e.t === 'rebind'), 4000, 'rebind');
  assert.deepEqual(ev, { t: 'rebind', sessionId: made[0].id, from: old.id, reason: 'clear' });
  assert.equal(t.sessionId, made[0].id); assert.equal(t.newWatch, null);
  assert.deepEqual(wrote(), [], 'App 沒寫 CODEX_HOME'); assert.ok(fs.existsSync(old.file));
  tm.killAll(); for (const x of [old, sneaky, ...made]) raw.rmSync(x.file);
});

test('AC2.3：codex 分頁綁定後，store.follow 有回傳（agent 自己換 session）就 rebind（reason continued），與 claude 的 continued-in 相同', async () => {
  // 真的 codex 沒有「接續」標記（follow 一律 null，上面測過）；這裡掛一個 codex caps＋codex store、只換掉 follow 的測試 agent，驗管線
  const next = new Map(); // 舊檔 → { sessionId, file }
  const store = Object.freeze({ ...codexStore, agent: 'codexfollow', follow: async (file) => next.get(file) || null, fileOf: codexStore.fileOf, list: codexStore.list });
  const off = agents.register({ id: 'codexfollow', caps: agents.get('codex').caps, launch: agents.get('codex').launch, store });
  try {
    const evs = []; let first = null;
    const tm = new TermManager({ rebindMs: 3000, spawnFn: mkPty(() => { first ??= nowRollout(PROJ_C); }), onEvent: (t, ev) => evs.push(ev) });
    const t = tm.start({ agent: 'codexfollow', cwd: PROJ_C, bin: FAKE });
    tm.noteFileChange(null); // 還沒綁：null 不配對任何分頁
    tm.write(t.id, '開始\r');
    await until(() => t.sessionId, 3000, '綁定');
    const second = nowRollout(PROJ_C);
    next.set(first.file, { sessionId: second.id, file: second.file });
    tm.noteFileChange(first.id); // server 的存檔監看看到舊檔被寫入
    const ev = await until(() => evs.find((e) => e.reason === 'continued'), 3000, 'continued');
    assert.deepEqual(ev, { t: 'rebind', sessionId: second.id, from: first.id, reason: 'continued' });
    assert.equal(t.sessionId, second.id);
    tm.killAll(); raw.rmSync(first.file); raw.rmSync(second.file);
  } finally { off(); }
});

test('綁定時 store 出錯：不從 start()／write()／計時器拋出，只記一次 log；沒有 store 的 agent 不綁也不報錯', async () => {
  const warns = []; const warn = console.warn; console.warn = (...a) => warns.push(a.join(' '));
  const bad = []; const onBad = (e) => bad.push(e); process.on('unhandledRejection', onBad);
  const boom = Object.freeze({ ...codexStore, agent: 'cxboom', snapshot: () => { throw new Error('snapshot 壞了'); } });
  const flaky = Object.freeze({ ...codexStore, agent: 'cxflaky', newSessionSince: async () => { throw new Error('newSessionSince 壞了'); } });
  const caps = agents.get('codex').caps, launch = agents.get('codex').launch;
  const offs = [agents.register({ id: 'cxboom', caps, launch, store: boom }), agents.register({ id: 'cxflaky', caps, launch, store: flaky }), agents.register({ id: 'cxbare', caps, launch })];
  try {
    const tm = new TermManager({ rebindMs: 2000, spawnFn: mkPty() });
    const a = tm.start({ agent: 'cxboom', cwd: PROJ_C, bin: FAKE });
    const b = tm.start({ agent: 'cxflaky', cwd: PROJ_C, bin: FAKE });
    const c = tm.start({ agent: 'cxbare', cwd: PROJ_C, bin: FAKE });
    assert.equal(c.newWatch, undefined);
    for (const t of [a, b, c]) assert.equal(tm.write(t.id, 'x\r'), true);
    await sleep(2100);
    assert.deepEqual(bad, []);
    assert.equal(warns.filter((w) => w.includes('綁定新對話')).length, 2, '每個監看只記一次');
    tm.killAll();
  } finally { offs.forEach((f) => f()); console.warn = warn; process.off('unhandledRejection', onBad); }
});

// ── 端到端：真 server＋真 PTY＋假 codex ──
let srv, port, base, H;
const post = (p, body) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body || {}) }).then((r) => r.json());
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
const outOf = (c, id) => c.got.filter((m) => (m.t === 'out' || m.t === 'replay') && m.id === id).map((m) => m.d).join('');
const listed = async () => (await get('/api/conversations?fresh=1')).list;

let startTouched = null;
before(async () => { // 在所有 test 之前跑（server 啟動時 codex 沒啟用）
  touched.length = 0;
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  startTouched = touched.slice();
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown({ waitPty: true }); });

test('沒啟用 codex：啟動、清單、搜尋都不讀也不監看 CODEX_HOME（間諜記錄為空），清單只有 claude', async () => {
  assert.deepEqual(startTouched, [], 'server 啟動沒碰 CODEX_HOME');
  touched.length = 0;
  const list = await listed();
  assert.deepEqual(list.map((c) => [c.agent, c.id]), [['claude', CL_ID]]);
  await get('/api/search?q=README');
  assert.equal(codexCalls(), 0, JSON.stringify(touched.slice(0, 5)));
});

test('AC2.1：啟用 codex → 清單同時有 claude 與 codex（agent、cwd 各自正確，桌面版也列並帶 originator）；監看 sessions/；停用就關掉', async () => {
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: true } } })).ok, true);
  assert.equal((await post('/api/agents/detect', { id: 'codex' })).result.ok, true); // 開分頁只用快取的偵測結果（#81）
  const list = await listed();
  const by = new Map(list.map((c) => [c.id, c]));
  assert.deepEqual([CL_ID, CX.id, DESK.id, FORK.id].map((id) => [by.get(id)?.agent, by.get(id)?.cwd]),
    [['claude', PROJ_A], ['codex', PROJ_B], ['codex', PROJ_A], ['codex', PROJ_B]]);
  assert.equal(by.get(DESK.id).originator, 'Codex Desktop'); assert.equal(by.get(CX.id).originator, 'codex_cli_rs');
  assert.equal(by.get(DESK.id).project, by.get(CL_ID).project, '同 cwd 的 claude 與桌面版 thread 同一個專案');
  assert.equal(by.get(CX.id).state, 'recent'); assert.equal(by.get(CX.id).title, '幫我看 README');
  assert.equal(list.length, 4, '沒有 .zst、archived_sessions');
  const u = await get(`/api/conversations/${CX.id}/usage`);
  assert.equal(u.ok, true); assert.equal(u.tokens, 5200); assert.equal(u.contextWindow, 272000); assert.equal(u.windowSource, 'rollout');
  const m = await get(`/api/conversations/${CX.id}/messages`);
  assert.equal(m.messages[0].text, '幫我看 README');
  // 監看：名稱索引所在家目錄（非遞迴）＋ sessions（遞迴）
  assert.deepEqual(touched.filter(([fn]) => fn === 'watch').map(([, p]) => p), [CODEX_HOME, SESS]);
  // 停用：清單只剩 claude，之後不再碰 CODEX_HOME
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: false } } })).ok, true);
  const n = codexCalls();
  assert.deepEqual((await listed()).map((c) => c.agent), ['claude']);
  rollout({ cwd: PROJ_B, at: new Date(T0.getTime() + 9000000), say: ['停用期間寫的'] }); // 停用中：監看已關，不會被讀
  await sleep(500);
  await listed();
  assert.equal(codexCalls(), n + 0, '停用後沒有任何讀取（包含監看回呼）');
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: true } } })).ok, true);
  assert.equal((await listed()).filter((c) => c.agent === 'codex').length, 4);
});

test('存檔監看的 fs.watch 發 error（資料夾被刪、權限）：行程不崩、記 log，下次設定改到 agents 時重建', async () => {
  const warns = []; const warn = console.warn; console.warn = (...a) => warns.push(a.join(' '));
  const bad = []; const onBad = (e) => bad.push(e); process.on('uncaughtException', onBad);
  try {
    const w = codexWatchers.at(-1);
    assert.ok(w, '啟用時有開監看');
    const n = codexWatchers.length;
    w.emit('error', Object.assign(new Error('EPERM：測試'), { code: 'EPERM' }));
    await sleep(50);
    assert.deepEqual(bad, []); assert.ok(warns.some((x) => x.includes('codex 的 SessionStore 出錯')));
    assert.equal((await get('/api/conversations')).ok, true, '清單照常');
    assert.equal((await post('/api/settings', { agents: { codex: { model: 'gpt-x' } } })).ok, true);
    assert.equal(codexWatchers.length, n + 1, '重建了一個');
    assert.deepEqual(touched.filter(([fn]) => fn === 'watch').map(([, p]) => p).at(-1), SESS);
    assert.equal((await post('/api/settings', { agents: { codex: { model: 'default' } } })).ok, true);
    assert.equal(codexWatchers.length, n + 1, '沒變的監看不重開');
  } finally { console.warn = warn; process.off('uncaughtException', onBad); }
});

test('不相干的設定存檔（字級、主題、插件開關、預設 agent…）不執行 agent 偵測、不重算存檔監看；patch 有 agents 才重算（#93）', async () => {
  const { detector } = await import('../core/agents/detect.js');
  const calls = [];
  const orig = { check: detector.check, peek: detector.peek, locate: detector.locate };
  for (const k of Object.keys(orig)) detector[k] = function (...a) { calls.push(k); return orig[k].apply(this, a); };
  const warn = console.warn; console.warn = () => {};
  try {
    // 先讓 codex 的監看「壞掉」（error 會把它從監看表拿掉）：之後只要有人呼叫 storeWatch.sync() 就會重建一個，數得出來
    const n = codexWatchers.length;
    codexWatchers.at(-1).emit('error', Object.assign(new Error('EPERM：測試'), { code: 'EPERM' })); // 同步處理：從監看表拿掉
    const se = (await get('/api/settings')).settings;
    const patches = [{ termFontSize: 15 }, { theme: 'light' }, { plugins: { ...se.plugins, notes: se.plugins.notes !== true } }, { plugins: se.plugins },
      { defaultAgent: se.defaultAgent }, { archiveAfterClear: !se.archiveAfterClear }, { termFontSize: se.termFontSize, theme: se.theme, archiveAfterClear: se.archiveAfterClear }];
    for (const patch of patches) assert.equal((await post('/api/settings', patch)).ok, true, JSON.stringify(patch));
    await sleep(100); // 路由本身會等 sync 做完；這段只是讓背景才觸發的路徑（若有）也有機會現形
    assert.deepEqual(calls, [], '沒有執行 agent 偵測');
    assert.equal(codexWatchers.length, n, '沒有重算存檔監看（壞掉的那個沒被重建）');
    // 對照：patch 有 agents（即使只改模型）才重算，壞掉的監看這時重建（#83 的復原路徑）
    assert.equal((await post('/api/settings', { agents: { codex: { model: 'default' } } })).ok, true);
    assert.equal(codexWatchers.length, n + 1, 'patch 有 agents 時重建');
    assert.deepEqual(calls, [], '存設定本身從不執行偵測（只有啟動與設定頁的重新檢查會）');
  } finally { Object.assign(detector, orig); console.warn = warn; }
});

test('唯讀（API）：codex 對話改名只寫工作台的 convmeta（#85）；歸檔、刪除都回錯，不關分頁、不動 CODEX_HOME 的檔', async () => {
  const r1 = await post(`/api/conversations/${CX.id}/rename`, { title: '新名字' });
  assert.equal(r1.ok, true); assert.equal(r1.title, '新名字');
  for (const op of ['archive', 'delete', 'restore']) {
    const r = await post(`/api/conversations/${CX.id}/${op}`, { force: true });
    assert.equal(r.ok, false, op); assert.match(r.error, /唯讀/);
  }
  assert.deepEqual(prints(), PRINTS0); assert.deepEqual(wrote(), []);
});

test('AC6.1（端到端）＋側欄 resume：新 codex 分頁閒置不綁 → 送出第一句 → 假 codex 才寫 rollout → rebind、清單出現 → 關掉後從側欄點開＝codex resume <id>', { skip: process.platform === 'win32' && '真 PTY＋假 codex（node 腳本）在 Windows 的 conpty 起不來' }, async () => {
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'n1', cols: 100, rows: 30, cwd: PROJ_C, agent: 'codex' });
  const st = await c.next((m) => m.ref === 'n1');
  assert.equal(st.t, 'started', st.m); assert.equal(st.term.sessionId, null);
  const id = st.term.id;
  await c.next(() => /FAKE-CODEX/.test(outOf(c, id)));
  await sleep(1500); // 閒置
  assert.ok(!c.got.some((m) => m.t === 'rebind'), '閒置不綁');
  assert.ok(!/ROLLOUT/.test(outOf(c, id)), '假 codex 還沒寫 rollout');
  c.send({ t: 'in', id, d: '第一句話\r' });
  const rb = await c.next((m) => m.t === 'rebind' && m.id === id, 6000);
  const made = /ROLLOUT ([0-9a-f-]{36})/.exec(outOf(c, id))[1];
  assert.equal(rb.sessionId, made); assert.equal(rb.from, null); assert.equal(rb.reason, 'bind');
  const term = await c.next((m) => m.t === 'term' && m.term.id === id && m.term.sessionId === made);
  assert.equal(term.term.agent, 'codex');
  const item = await until(async () => (await listed()).find((x) => x.id === made), 6000, '清單出現新對話');
  assert.equal(item.agent, 'codex'); assert.equal(item.title, '第一句話'); assert.ok(item.cwd && fs.realpathSync(item.cwd) === fs.realpathSync(PROJ_C));
  // 關掉分頁 → 從側欄點那筆（WS start 帶 sessionId）＝ codex resume <id>，接著寫同一個檔
  c.send({ t: 'kill', id }); await c.next((m) => m.t === 'term-closed' && m.id === id);
  const files0 = (await codexStore.list()).length;
  c.send({ t: 'start', ref: 'r1', cols: 100, rows: 30, sessionId: made });
  const rs = await c.next((m) => m.ref === 'r1');
  assert.equal(rs.t, 'started', rs.m); assert.equal(rs.term.agent, 'codex'); assert.equal(rs.term.sessionId, made);
  await c.next(() => new RegExp(`args=resume ${made} home=set`).test(outOf(c, rs.term.id)));
  c.send({ t: 'in', id: rs.term.id, d: '接著問\r' });
  await until(async () => (await codexStore.messages(item.file)).some((x) => x.text === '接著問'), 4000, 'resume 後寫進同一個 rollout');
  assert.equal((await codexStore.list()).length, files0, 'resume 不開新檔');
  assert.ok(!c.got.some((m) => m.t === 'rebind' && m.id === rs.term.id), 'resume 不走綁定');
  c.send({ t: 'kill', id: rs.term.id });
  await c.close();
  assert.equal(fs.existsSync(path.join(UH, '.codex')), false, '家目錄底下沒有 .codex');
  assert.deepEqual(prints(), PRINTS0); assert.deepEqual(wrote(), [], 'App 沒寫 CODEX_HOME（rollout 是假 codex 寫的）');
});

test('AC3.4（端到端，真 PTY＋假 codex）：綁定後 inject 的 /clear → 假 codex 不建檔、不重綁 → 下一句送出 → 新 rollout → rebind reason clear；舊 rollout 不被 App 改寫', { skip: process.platform === 'win32' && '真 PTY＋假 codex（node 腳本）在 Windows 的 conpty 起不來' }, async () => {
  // archiveAfterClear 開著：onRebind 會走到（8 秒後的歸檔嘗試由 lifecycleOk 擋掉，#83 測過；這裡不等那麼久）
  assert.equal((await post('/api/settings', { archiveAfterClear: true })).ok, true);
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'k1', cols: 100, rows: 30, cwd: PROJ_C, agent: 'codex' });
  const st = await c.next((m) => m.ref === 'k1');
  assert.equal(st.t, 'started', st.m); assert.ok(st.term.tui?.paste?.wrapInject, 'termInfo 帶 codex 的 TuiProfile');
  const id = st.term.id;
  await c.next(() => /FAKE-CODEX/.test(outOf(c, id)));
  c.send({ t: 'in', id, d: '第一句\r' });
  const b1 = await c.next((m) => m.t === 'rebind' && m.id === id, 6000);
  assert.equal(b1.reason, 'bind');
  const oldFile = await codexStore.fileOf(PROJ_C, b1.sessionId); const before = raw.statSync(oldFile);
  // 前端 inject('/clear') 對 codex 送的位元組（tui-map.js 的 injectPlan）：包 bracketed paste、250ms 後 Enter
  c.send({ t: 'in', id, d: '\x1b[200~/clear\x1b[201~' }); await sleep(250); c.send({ t: 'in', id, d: '\r' });
  await c.next(() => /CLEARED/.test(outOf(c, id)));
  await sleep(1500);
  assert.equal(c.got.filter((m) => m.t === 'rebind' && m.id === id).length, 1, '/clear 後沒送訊息：沒有新檔、不重綁');
  c.send({ t: 'in', id, d: '清空後的第一句\r' });
  const b2 = await c.next((m) => m.t === 'rebind' && m.id === id && m.reason === 'clear', 6000);
  assert.equal(b2.from, b1.sessionId); assert.notEqual(b2.sessionId, b1.sessionId);
  const ids = [...outOf(c, id).matchAll(/ROLLOUT ([0-9a-f-]{36})/g)].map((m) => m[1]);
  assert.deepEqual(ids, [b1.sessionId, b2.sessionId]);
  await sleep(300);
  const after = raw.statSync(oldFile);
  assert.equal(after.size, before.size, '舊 rollout 沒被改寫'); assert.equal(after.mtimeMs, before.mtimeMs);
  c.send({ t: 'kill', id });
  await c.close();
  assert.deepEqual(wrote(), [], 'App 沒寫 CODEX_HOME（rollout 是假 codex 寫的）'); assert.deepEqual(prints(), PRINTS0);
  assert.equal((await post('/api/settings', { archiveAfterClear: false })).ok, true);
});


test('codex 原生名稱：只改 session_index 也更新清單，快取不遮住改名；App 標題優先、缺檔退回原標題', async () => {
  const home = fs.mkdtempSync(path.join(ROOT, 'native-name-'));
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const id = randomUUID(), ts = '2026-12-11T00:00:00Z';
  const dir = path.join(home, 'sessions', '2026', '12', '11');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-11T00-00-00-${id}.jsonl`);
  raw.writeFileSync(file, [L(ts, 'session_meta', { id, cwd: PROJ_C, timestamp: ts }), L(ts, 'event_msg', { type: 'user_message', message: '第一句' })].join('\n') + '\n');
  const index = path.join(home, 'session_index.jsonl');
  const row = (name) => JSON.stringify({ id, thread_name: name, updated_at: ts }) + '\n';
  const stat = raw.statSync(file);
  const scan = async (meta = null) => (await conv.scanAll({ stores: [codexStore], handoff: false, meta, bg: null })).find((c) => c.id === id);
  try {
    assert.equal((await scan()).title, '第一句');
    raw.writeFileSync(index, row('清除後的新名稱'));
    assert.equal((await scan()).title, '清除後的新名稱');
    assert.equal((await scan()).titleSource, 'native');
    raw.appendFileSync(index, 'broken\n' + row('再次改名') + JSON.stringify({ id, thread_name: '尚未完成' }));
    assert.equal((await scan()).title, '再次改名', '未換行的最後一筆要等寫完');
    raw.appendFileSync(index, '\n');
    assert.equal((await scan()).title, '尚未完成');
    const appMeta = { apply(list) { for (const c of list) { c.title = 'App 名稱'; c.titleSource = 'app'; } } };
    assert.equal((await scan(appMeta)).title, 'App 名稱');
    const { startTitleJob } = await import('../core/autotitle.js');
    let changed = 0;
    const job = await startTitleJob({
      jobs: { start: (_opts, run) => run({ signal: new AbortController().signal }) },
      conv: { agent: 'codex', id }, excerpt: '測試', auto: true,
      gen: async () => '過時的 AI 名稱', meta: { get: async () => null }, changed: () => { changed++; },
    });
    assert.equal(job.skipped, true, 'AI 工作開始後才出現的原生名稱也不能被蓋掉');
    assert.equal(changed, 0);
    raw.writeFileSync(index, row('重寫'));
    assert.equal((await scan()).title, '重寫', '截短／取代後重讀');
    raw.rmSync(index);
    assert.equal((await scan()).title, '第一句', '缺檔不沿用舊名稱');
    assert.equal(raw.statSync(file).mtimeMs, stat.mtimeMs);
    assert.equal(raw.statSync(file).size, stat.size);
    assert.equal(wrote().length, 0, 'App 不寫 CODEX_HOME');
    const root = codexStore.roots().find((x) => x.dir === home);
    assert.ok(root && !root.recursive && root.match.test('session_index.jsonl'));
    assert.equal(root.match.test('state_5.sqlite-wal'), false);
    assert.equal(codexStore.sessionIdOf('session_index.jsonl'), null);
  } finally { process.env.CODEX_HOME = oldHome; }
});

test('codex 原生名稱：有名稱就不再開自動命名工作', async () => {
  const { createAutoNamer } = await import('../core/autotitle.js');
  let calls = 0, reads = 0;
  const c = { id: randomUUID(), agent: 'codex', title: '原生名稱', titleSource: 'native', turnEndTs: '2026-12-11T00:00:00Z' };
  const namer = createAutoNamer({ findConv: async () => c, start: () => { calls++; }, meta: { get: async () => { reads++; return null; } } });
  try { namer.watch(c.id); await namer.tick(); assert.equal(calls, 0); assert.equal(reads, 0); assert.equal(namer.pending.size, 0); }
  finally { namer.close(); }
});


test('codex 原生名稱：索引寫入觸發 WS changed，沒有 fresh 的清單也更新（rollout 不變）', async () => {
  await post('/api/settings', { agents: { codex: { enabled: true } } });
  const item = rollout({ cwd: PROJ_C, say: ['清除後的新對話'] });
  const before = raw.statSync(item.file);
  await listed();
  await sleep(2700); // 排空建立 rollout 的節流通知
  const c = client(); await c.ready;
  try {
    raw.appendFileSync(path.join(CODEX_HOME, 'session_index.jsonl'), JSON.stringify({ id: item.id, thread_name: '原生改名同步分頁', updated_at: new Date().toISOString() }) + '\n');
    await c.next((m) => m.t === 'changed' && m.what === 'conversations');
    const value = (await get('/api/conversations')).list.find((x) => x.id === item.id);
    assert.equal(value.title, '原生改名同步分頁');
    assert.equal(value.titleSource, 'native');
    assert.equal(raw.statSync(item.file).mtimeMs, before.mtimeMs);
    assert.equal(raw.statSync(item.file).size, before.size);
    assert.deepEqual(wrote(), []);
  } finally { await c.close(); }
});


test('codex 原生名稱：AI 命名期間停用 codex，完成時不讀名稱索引、不覆蓋標題', async () => {
  const { startTitleJob } = await import('../core/autotitle.js');
  await post('/api/settings', { agents: { codex: { enabled: true } } });
  let readsAtEnd = 0, changed = 0;
  const result = await startTitleJob({
    jobs: { start: (_opts, run) => run({ signal: new AbortController().signal }) },
    conv: { agent: 'codex', id: CX.id }, excerpt: '測試', auto: true,
    gen: async () => {
      await post('/api/settings', { agents: { codex: { enabled: false } } });
      readsAtEnd = codexCalls();
      return '過時的名稱';
    },
    meta: { get: async () => { throw new Error('停用後不應處理標題'); } }, changed: () => { changed++; },
  });
  assert.equal(result.skipped, true);
  assert.equal(codexCalls(), readsAtEnd, '停用後連 stat/read 都沒有');
  assert.equal(changed, 0);
});

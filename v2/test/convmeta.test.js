// T-002 #85：工作台自己的 convmeta.json（所有 agent 的改名、分頁顏色、AI 命名）。
// AC5.4 codex 改色（重啟後仍在）、AC5.5 claude 改色＋jsonl 的 /color 單向回寫、AC5.6 新 codex 對話第一回合後自動命名、AC7.1 codex 改名、
// 沒有 convmeta 紀錄的 claude 舊對話顯示不變（AC2.2 基準）。全部用拋棄式 CC_HOME／CODEX_HOME／HOME；codex 是 fake-codex.cjs、claude -p 是這裡寫的假指令。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.cjs', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-convmeta-'));
const UH = path.join(ROOT, 'home');
const CODEX_HOME = path.join(ROOT, 'codex-home');
const SESS = path.join(CODEX_HOME, 'sessions');
const PROJ = path.join(ROOT, 'work', 'proj');
const PROJ_NEW = path.join(ROOT, 'work', 'proj-new');
const BIN = path.join(ROOT, 'bin');
for (const d of [UH, SESS, PROJ, PROJ_NEW, BIN]) fs.mkdirSync(d, { recursive: true });
// 假 claude -p：記下 prompt（stdin）與參數，回固定標題（FAKE_TITLE_FAIL=1 時回錯）
const PROMPTS = path.join(ROOT, 'prompts.jsonl');
const FAKE_CLAUDE = path.join(BIN, 'fake-claude-p.cjs');
fs.writeFileSync(FAKE_CLAUDE, `#!/usr/bin/env node
let s = ''; process.stdin.on('data', (d) => { s += d; }); process.stdin.on('end', () => {
  require('node:fs').appendFileSync(${JSON.stringify(PROMPTS)}, JSON.stringify({ argv: process.argv.slice(2), prompt: s }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '自動取的標題' }));
});
`, { mode: 0o755 });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = FAKE_CLAUDE; // 背景的 claude -p（AI 命名）；這裡不開 claude 的 PTY
process.env.CODEX_HOME = CODEX_HOME;
process.env.CC_CODEX_BIN = FAKE_CODEX; // 設了就不掃 PATH：不會碰到使用者真的 codex
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_CODEX_')) delete process.env[k];

// ── 間諜：App 這個行程對 CODEX_HOME 的寫入類呼叫（假 codex 是子行程，不算）──
const wroteCodex = [];
const WRITES = [[fs, 'writeFileSync'], [fs, 'appendFileSync'], [fs, 'renameSync'], [fs, 'rmSync'], [fs, 'unlinkSync'], [fs, 'mkdirSync'], [fsp, 'writeFile'], [fsp, 'appendFile'], [fsp, 'rename'], [fsp, 'rm'], [fsp, 'unlink'], [fsp, 'copyFile'], [fsp, 'mkdir'], [fsp, 'utimes']];
let quiet = 0; // 測試自己寫 fixture 時不記
const underCodex = (p) => typeof p === 'string' && path.resolve(p).startsWith(CODEX_HOME);
for (const [mod, fn] of WRITES) {
  const orig = mod[fn];
  mod[fn] = function (p, ...rest) { if (!quiet && underCodex(p)) wroteCodex.push([fn, p]); return orig.call(this, p, ...rest); };
}
const mine = (fn) => { quiet++; try { return fn(); } finally { quiet--; } };
// CODEX_HOME 底下所有檔的「相對路徑:大小:mtime」（AC：檔名清單與 mtime 都不變）
const codexPrints = () => mine(() => {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const st = fs.statSync(p); out.push(`${path.relative(CODEX_HOME, p)}:${st.size}:${st.mtimeMs}`); } } };
  walk(CODEX_HOME); return out.sort();
});

const P = await import('../core/paths.js');
const conv = await import('../core/conversations.js');
const M = await import('../core/convmeta.js');
const AT = await import('../core/autotitle.js');
const agents = await import('../core/agents/index.js');
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000, what = '條件') => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(60); } throw new Error('等不到：' + what); };
const readMeta = () => JSON.parse(fs.readFileSync(M.CONVMETA_FILE, 'utf8'));

// ── fixtures ──
const p2 = (n) => String(n).padStart(2, '0');
const L = (ts, type, payload) => JSON.stringify({ timestamp: ts, type, payload });
function rollout({ cwd, at, id = randomUUID(), say = [] }) {
  const dir = path.join(SESS, String(at.getFullYear()), p2(at.getMonth() + 1), p2(at.getDate()));
  const stamp = `${at.getFullYear()}-${p2(at.getMonth() + 1)}-${p2(at.getDate())}T${p2(at.getHours())}-${p2(at.getMinutes())}-${p2(at.getSeconds())}`;
  const file = path.join(dir, `rollout-${stamp}-${id}.jsonl`);
  const ts = at.toISOString();
  const ls = [L(ts, 'session_meta', { id, timestamp: ts, cwd, originator: 'codex_cli_rs', cli_version: '0.170.0' }), L(ts, 'turn_context', { cwd, model: 'gpt-5-codex' })];
  for (const s of say) { ls.push(L(ts, 'event_msg', { type: 'user_message', message: s })); ls.push(L(ts, 'event_msg', { type: 'agent_message', message: `答：${s}` })); }
  mine(() => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, ls.join('\n') + '\n'); });
  return { id, file };
}
const T0 = new Date(2026, 10, 18, 9, 0, 0);
const CX = rollout({ cwd: PROJ, at: T0, say: ['整理 README'] });
// claude：一筆有 /color 輸出（舊對話，沒有 convmeta 紀錄）、一筆拿來測改色與回寫、一筆完全沒有顏色
const colorCmd = (out) => ({ type: 'system', subtype: 'local_command', uuid: randomUUID(), content: `<local-command-stdout>${out}</local-command-stdout>`, commandRun: { command: 'color' }, timestamp: new Date().toISOString() });
const CL_DIR = path.join(P.PROJECTS_DIR, P.folderOf(PROJ));
fs.mkdirSync(CL_DIR, { recursive: true });
function claudeConv(lines) {
  const id = randomUUID(), file = path.join(CL_DIR, `${id}.jsonl`);
  fs.writeFileSync(file, [{ type: 'user', sessionId: id, cwd: PROJ, timestamp: T0.toISOString(), message: { role: 'user', content: `claude 對話 ${id.slice(0, 4)}` } }, ...lines].map((o) => JSON.stringify(o)).join('\n') + '\n');
  return { id, file };
}
const CL_OLD = claudeConv([colorCmd('Session color set to: blue'), { type: 'agent-color', agentColor: 'blue' }]);
const CL = claudeConv([colorCmd('Session color set to: red'), { type: 'agent-color', agentColor: 'red' }]);
const CL_PLAIN = claudeConv([]);
const appendJsonl = (f, o) => fs.appendFileSync(f, JSON.stringify(o) + '\n');

// ── 單元：convmeta 的形狀驗證 ──
test('convmeta：key 只收 <合法 agent id>:<UUID>，原型名稱、亂碼、陣列都丟；title 清理並截 90 字；color 白名單；native 只在有 color 時保留', () => {
  const id = randomUUID();
  const raw = { items: {
    [`codex:${id}`]: { title: ` 第一行\n第二行 ${'長'.repeat(200)}`, color: 'green', native: null, extra: 1 },
    [`claude:${id}`]: { color: 'red', native: 'blue' },
    [`gemini:${id}`]: { title: '   ', color: 'magenta' }, // 都不合格 → 整筆丟
    [`constructor:${id}`]: { title: 'x' }, ['__proto__']: { title: 'x' }, [`codex:not-a-uuid`]: { title: 'x' }, [`Codex:${id}`]: { title: 'x' },
    [`codex:${randomUUID()}`]: [1, 2], [`codex:${randomUUID()}`]: { title: 42, color: 'blue', native: '<script>' },
  } };
  const n = M.normalizeConvMeta(raw);
  assert.equal(Object.getPrototypeOf(n.items), Object.prototype);
  const keys = Object.keys(n.items);
  assert.equal(keys.length, 3, keys.join(','));
  assert.deepEqual(n.items[`codex:${id}`], { title: '第一行 第二行 ' + '長'.repeat(90 - 8), color: 'green', native: null });
  assert.equal(n.items[`codex:${id}`].title.length, 90);
  assert.deepEqual(n.items[`claude:${id}`], { color: 'red', native: 'blue' });
  assert.deepEqual(Object.values(n.items).find((e) => e.color === 'blue'), { color: 'blue' }, 'native 不合格就不留（下次掃描重記基準）');
  assert.equal(Object.hasOwn(n.items, '__proto__'), false);
  assert.deepEqual(M.normalizeConvMeta(null), { v: 1, items: {} });
  assert.deepEqual(M.normalizeConvMeta({ items: [] }), { v: 1, items: {} });
  assert.equal(M.keyOf('codex', id), `codex:${id}`); assert.equal(M.keyOf('toString', id), null); assert.equal(M.keyOf('codex', '../x'), null); assert.equal(M.keyOf('codex', 42), null);
  for (const c of [...M.COLOR_NAMES, 'default']) assert.equal(M.isColor(c), true);
  for (const c of ['magenta', 'constructor', '', null, 'GREEN']) assert.equal(M.isColor(c), false, String(c));
});

test('convmeta：最多 MAX_ITEMS 筆，丟最舊的（最近改過的排在最後）', () => {
  const items = {};
  for (let i = 0; i < M.MAX_ITEMS + 3; i++) items[`codex:${randomUUID()}`] = { title: `t${i}` };
  const n = M.normalizeConvMeta({ items });
  assert.equal(Object.keys(n.items).length, M.MAX_ITEMS);
  assert.equal(Object.values(n.items)[0].title, 't3');
});

test('顏色名稱：server 的白名單與前端 CONV_COLORS 是同一組（沿用 Claude 的 /color）', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../web/js/store.js', import.meta.url)), 'utf8');
  const m = /export const CONV_COLORS = \{([^}]*)\}/.exec(src);
  assert.deepEqual([...m[1].matchAll(/(\w+):/g)].map((x) => x[1]), [...M.COLOR_NAMES]);
});

test('tabcolor 插件沒有 agent 限制（分頁顏色是 b 類、所有 agent 可用；被標成 claude 專屬時 codex 的色塊與色條會一起消失）', () => {
  const man = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../features/tabcolor/plugin.json', import.meta.url)), 'utf8'));
  assert.ok(!Array.isArray(man.agents) || !man.agents.length, JSON.stringify(man.agents));
});

// ── 單元：疊加與回寫（apply） ──
test('apply：沒有紀錄的記錄一個欄位都不動；有紀錄才疊 title／color（titleSource／colorSrc＝app）', async () => {
  const meta = M.createConvMeta({ file: path.join(ROOT, 'u1', 'convmeta.json') });
  const id1 = randomUUID(), id2 = randomUUID();
  const list = [{ agent: 'claude', id: id1, title: 'A', titleSource: 'custom', color: 'red', colorSrc: 'cmd' }, { agent: 'codex', id: id2, title: 'B', titleSource: 'first-user', color: null, colorSrc: 'meta' }];
  const copy = structuredClone(list);
  await meta.apply(list);
  assert.deepEqual(list, copy);
  assert.equal(fs.existsSync(meta.file), false, '沒有紀錄時不建檔');
  await meta.setTitle('codex', id2, '新標題'); await meta.setColor('codex', id2, 'green');
  await meta.apply(list);
  assert.deepEqual(list[0], copy[0]);
  assert.deepEqual(list[1], { ...copy[1], title: '新標題', titleSource: 'app', color: 'green', colorSrc: 'app' });
  await assert.rejects(meta.setTitle('codex', id2, ' \n '), /不可空白/);
  await assert.rejects(meta.setColor('codex', id2, 'magenta'), /不認得/);
  await assert.rejects(meta.setColor('nope!', id2, 'red'), /格式/);
});

test('apply 回寫：claude 的 /color 在 App 改色之後才變（指令輸出）→ 回寫；還是舊值不蓋掉 App 的；agent-color 變了只更新基準；不在白名單＝退回 jsonl', async () => {
  const meta = M.createConvMeta({ file: path.join(ROOT, 'u2', 'convmeta.json') });
  const id = randomUUID();
  const rec = (color, colorSrc = 'cmd') => [{ agent: 'claude', id, title: 'x', titleSource: 'custom', color, colorSrc }];
  await meta.apply(rec('red')); // 掃描記下 jsonl 現在是 red
  await meta.setColor('claude', id, 'green');
  assert.deepEqual((await meta.get('claude', id)), { color: 'green', native: 'red', mark: null, cmd: true });
  let l = rec('red'); await meta.apply(l); // jsonl 的 /color green 還沒寫進來：不可被舊的 red 蓋回去
  assert.equal(l[0].color, 'green'); assert.equal((await meta.get('claude', id)).color, 'green');
  l = rec('green'); await meta.apply(l); // 送出的 /color green 寫進來了
  assert.deepEqual(await meta.get('claude', id), { color: 'green', native: 'green', mark: null, cmd: true });
  l = rec('red'); await meta.apply(l); // 使用者自己在終端打 /color red
  assert.equal(l[0].color, 'red'); assert.equal(l[0].colorSrc, 'app');
  assert.deepEqual(M.normalizeConvMeta(JSON.parse(fs.readFileSync(meta.file, 'utf8'))).items[`claude:${id}`], { color: 'red', native: 'red', mark: null, cmd: true }, '回寫落檔');
  l = rec('purple', 'meta'); await meta.apply(l); // 只有 agent-color 變（claude 補寫的 metadata 可能帶舊色）：不回寫、只更新基準
  assert.equal(l[0].color, 'red'); assert.deepEqual(await meta.get('claude', id), { color: 'red', native: 'purple', mark: null });
  l = rec('default'); await meta.apply(l); // /color default
  assert.equal(l[0].color, 'default');
  l = rec('magenta'); await meta.apply(l); // 白名單外：拿掉 App 的顏色，退回 jsonl 的值
  assert.equal(await meta.get('claude', id), null); assert.equal(l[0].color, 'magenta'); assert.equal(l[0].colorSrc, 'cmd');
  // 還沒掃描過就設色（不知道 jsonl 的值）：下次掃描只記基準，不回寫
  const id2 = randomUUID();
  await meta.setColor('claude', id2, 'cyan');
  l = [{ agent: 'claude', id: id2, color: 'red', colorSrc: 'cmd' }]; await meta.apply(l);
  assert.equal(l[0].color, 'cyan'); assert.deepEqual(await meta.get('claude', id2), { color: 'cyan', native: 'red', mark: null, cmd: true });
});

test('apply 回寫看「新的」/color 輸出（mark）：App 點 green 沒送到終端、使用者又打了一次 /color red（與基準同色）也要回寫；mark 沒變不回寫', async () => {
  const meta = M.createConvMeta({ file: path.join(ROOT, 'u5', 'convmeta.json') });
  const id = randomUUID();
  const scan = async (color, mark, colorSrc = 'cmd') => { const l = [{ agent: 'claude', id, color, colorSrc }]; await meta.apply(l, new Map([[l[0], mark]])); return l[0]; };
  await scan('red', 'u-1');
  await meta.setColor('claude', id, 'green');
  assert.deepEqual(await meta.get('claude', id), { color: 'green', native: 'red', mark: 'u-1', cmd: true });
  assert.equal((await scan('red', 'u-1')).color, 'green', '同一行 /color red：不回寫');
  const r = await scan('red', 'u-2'); // 新的一行 /color red
  assert.equal(r.color, 'red'); assert.deepEqual(await meta.get('claude', id), { color: 'red', native: 'red', mark: 'u-2', cmd: true });
  // 基準沒有 mark（舊清單快取解析的）：mark 第一次出現、顏色相同 → 只補基準，不當成新指令
  const id2 = randomUUID();
  await meta.setColor('claude', id2, 'pink'); // 還沒掃描過：沒有基準
  const l = [{ agent: 'claude', id: id2, color: 'red', colorSrc: 'cmd' }]; await meta.apply(l); // 舊快取：沒有 mark
  const l2 = [{ agent: 'claude', id: id2, color: 'red', colorSrc: 'cmd' }]; await meta.apply(l2, new Map([[l2[0], 'u-9']]));
  assert.equal(l2[0].color, 'pink'); assert.deepEqual(await meta.get('claude', id2), { color: 'pink', native: 'red', mark: 'u-9', cmd: true });
  // 基準只有 agent-color（還沒有任何 /color 輸出）：之後出現的 /color 輸出一定是新的，即使與基準同色
  const id3 = randomUUID();
  const l3 = [{ agent: 'claude', id: id3, color: 'red', colorSrc: 'meta' }]; await meta.apply(l3);
  await meta.setColor('claude', id3, 'green');
  assert.deepEqual(await meta.get('claude', id3), { color: 'green', native: 'red', mark: null });
  const l4 = [{ agent: 'claude', id: id3, color: 'red', colorSrc: 'cmd' }]; await meta.apply(l4, new Map([[l4[0], 'u-10']]));
  assert.equal(l4[0].color, 'red'); assert.deepEqual(await meta.get('claude', id3), { color: 'red', native: 'red', mark: 'u-10', cmd: true });
});

// ── 單元：AI 命名 ──
test('AI 命名的文字走 store.messages()：只有 messages() 的 store 也能命名；結果寫 convmeta、不呼叫 store 的其他方法', async () => {
  const calls = [];
  const id = randomUUID();
  const off = agents.register({ id: 'cmfake', caps: {}, launch: () => ({ bin: 'x', args: [], env: {} }), store: {
    agent: 'cmfake', roots: () => [], sessionIdOf: () => null, list: async () => [], parse: async () => ({}),
    messages: async (file, q) => { calls.push(['messages', file, q]); return [{ role: 'user', text: '幫我修 bug  第一句' }, { role: 'assistant', text: '好的' }, { role: 'tool', text: '不算' }]; },
  } });
  try {
    const c = { agent: 'cmfake', id, file: '/tmp/cmfake.jsonl', title: '舊' };
    const ex = await AT.titleExcerpt(c);
    assert.equal(ex, '使用者：幫我修 bug 第一句\n助理：好的');
    assert.deepEqual(calls, [['messages', '/tmp/cmfake.jsonl', '']]);
    const meta = M.createConvMeta({ file: path.join(ROOT, 'u3', 'convmeta.json') });
    const { JobManager } = await import('../core/jobs.js');
    const jobs = new JobManager(); let changed = 0; const got = [];
    const job = AT.startTitleJob({ jobs, conv: c, excerpt: ex, changed: () => changed++, meta, gen: async (e) => { got.push(e); return '修 bug'; } });
    await until(() => jobs.get(job.id).status !== 'running', 3000, 'job 結束');
    assert.equal(jobs.get(job.id).status, 'done', jobs.get(job.id).error);
    assert.deepEqual(got, [ex]); assert.equal(changed, 1);
    assert.deepEqual(await meta.get('cmfake', id), { title: '修 bug' });
    assert.equal(AT.autoNameable(c), true, 'store 沒有 rename＝標題在 convmeta，可以自動命名');
    assert.equal(AT.autoNameable({ agent: 'claude', id }), false, 'claude 自己會寫 ai-title，不自動命名');
    // 自動命名：寫入前使用者已改名 → 不寫
    await meta.setTitle('cmfake', id, '使用者取的');
    const j2 = AT.startTitleJob({ jobs, conv: c, excerpt: ex, changed: () => changed++, meta, auto: true, gen: async () => 'AI 的' });
    await until(() => jobs.get(j2.id).status !== 'running', 3000, 'job 結束');
    assert.equal(jobs.get(j2.id).kind, 'autoname'); assert.equal(jobs.get(j2.id).result.skipped, true);
    assert.equal((await meta.get('cmfake', id)).title, '使用者取的');
  } finally { off(); }
});

test('自動命名的觸發：只看 watch 過的 id；回合結束（turnEndTs）前不開；結束後開一次；改過名不開；claude 不開；查不到或逾時放棄', async () => {
  const meta = M.createConvMeta({ file: path.join(ROOT, 'u4', 'convmeta.json') });
  const a = randomUUID(), b = randomUUID(), cl = randomUUID(), gone = randomUUID();
  const recs = new Map([[a, { agent: 'codex', id: a, file: CX.file, replyTs: new Date().toISOString(), turnEndTs: null }], [b, { agent: 'codex', id: b, file: CX.file, turnEndTs: 'x' }], [cl, { agent: 'claude', id: cl, file: CL.file, turnEndTs: 'x' }]]);
  await meta.setTitle('codex', b, '使用者先改了');
  const t = 0; const started = [];
  const n = AT.createAutoNamer({ findConv: async (id) => recs.get(id) || null, start: (c, ex) => started.push([c.id, ex]), meta, pollMs: 1e9, ttlMs: 100, now: () => t });
  for (const id of [a, b, cl, gone]) n.watch(id);
  await n.tick();
  assert.deepEqual(started, []); assert.deepEqual([...n.pending.keys()].sort(), [a, gone].sort(), 'b 已改名、claude 不自動命名；a 有回覆但回合還沒結束');
  recs.get(a).turnEndTs = 'now';
  await n.tick(); await n.tick();
  assert.deepEqual(started.map((x) => x[0]), [a], '只開一次'); assert.match(started[0][1], /^使用者：整理 README\n助理：答：整理 README/);
  for (let i = 0; i < 20 && n.pending.size; i++) await n.tick();
  assert.equal(n.pending.size, 0, '一直查不到的放棄（不等到 ttl）'); n.close();
  // 沒有回合結束訊號的存檔：有回覆而且 2 分鐘沒有新回覆才算
  const now = Date.parse('2026-11-19T00:10:00Z');
  assert.equal(AT.turnDone({ replyTs: '2026-11-19T00:09:00Z' }, now), false);
  assert.equal(AT.turnDone({ replyTs: '2026-11-19T00:07:00Z' }, now), true);
  assert.equal(AT.turnDone({ replyTs: null }, now), false);
  assert.equal(AT.turnDone({ turnEndTs: '2026-11-19T00:09:59Z' }, now), true);
});

// ── 端到端：真 server ──
let srv, port, base, H;
const post = (p, body) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body || {}) }).then((r) => r.json());
const get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
const listed = async () => (await get('/api/conversations?fresh=1')).list;
const byId = async (id) => (await listed()).find((c) => c.id === id);
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    got, ready: new Promise((r) => ws.once('open', r)), send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 10000) => new Promise((resolve, reject) => { const hit = got.find(fn); if (hit) return resolve(hit); waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}
let baseline = null; // 改色之前、沒有 convmeta 時的清單（claude 舊對話的基準）
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  assert.equal((await post('/api/settings', { agents: { codex: { enabled: true } } })).ok, true);
  assert.equal((await post('/api/agents/detect', { id: 'codex' })).result.ok, true);
  baseline = await listed();
});
after(async () => { await srv?.shutdown({ waitPty: true }); });

test('AC2.2 基準：沒有 convmeta 紀錄時清單與不疊 convmeta 完全相同；claude 舊對話的 /color 照舊', async () => {
  assert.equal(fs.existsSync(M.CONVMETA_FILE), false);
  const bare = await conv.scanAll({ stores: conv.activeStores({ agents: { claude: { enabled: true }, codex: { enabled: true } } }), meta: null });
  const strip = (l) => l.map(({ pinned, harvested, ...c }) => { void pinned; void harvested; return c; }).sort((x, y) => x.id.localeCompare(y.id));
  assert.deepEqual(strip(baseline), strip(bare));
  const old = baseline.find((c) => c.id === CL_OLD.id);
  assert.equal(old.color, 'blue'); assert.equal(old.colorSrc, 'cmd'); assert.equal(baseline.find((c) => c.id === CL_PLAIN.id).color, null);
});

test('AC5.4：codex 對話改色 green → convmeta.json 寫入、清單（分頁與側欄讀的記錄）是 green、CODEX_HOME 沒有任何檔被改；換一個 Store 從磁碟讀回仍是 green', async () => {
  const prints0 = codexPrints(); wroteCodex.length = 0;
  const r = await post(`/api/conversations/${CX.id}/color`, { color: 'green' });
  assert.deepEqual(r, { ok: true, color: 'green' });
  assert.deepEqual(readMeta().items[`codex:${CX.id}`], { color: 'green', native: null, mark: null });
  const c = await byId(CX.id);
  assert.equal(c.color, 'green'); assert.equal(c.colorSrc, 'app'); assert.equal(c.agent, 'codex');
  // 重啟：新的 convmeta 實例（沒有記憶體）從磁碟讀，清單照樣 green
  const fresh = M.createConvMeta({ file: M.CONVMETA_FILE });
  const again = await conv.scanAll({ stores: conv.activeStores({ agents: { claude: { enabled: true }, codex: { enabled: true } } }), meta: fresh });
  assert.equal(again.find((x) => x.id === CX.id).color, 'green');
  assert.equal((await post(`/api/conversations/${CX.id}/color`, { color: 'magenta' })).ok, false, '白名單外拒絕');
  assert.equal((await post(`/api/conversations/${CX.id}/color`, { color: { toString: 'red' } })).ok, false);
  assert.equal((await post(`/api/conversations/${randomUUID()}/color`, { color: 'red' })).ok, false, '不存在的對話 404');
  assert.deepEqual(codexPrints(), prints0); assert.deepEqual(wroteCodex, []);
});

test('AC7.1：codex 對話改名寫進 convmeta，清單（側欄）顯示新標題；CODEX_HOME 沒有任何檔被改', async () => {
  const prints0 = codexPrints(); wroteCodex.length = 0;
  const r = await post(`/api/conversations/${CX.id}/rename`, { title: '  codex 的新名字\n第二行 ' });
  assert.deepEqual(r, { ok: true, title: 'codex 的新名字 第二行' });
  assert.equal(readMeta().items[`codex:${CX.id}`].title, 'codex 的新名字 第二行');
  assert.equal(readMeta().items[`codex:${CX.id}`].color, 'green', '改名不洗掉顏色');
  const c = await byId(CX.id);
  assert.equal(c.title, 'codex 的新名字 第二行'); assert.equal(c.titleSource, 'app');
  assert.deepEqual(codexPrints(), prints0); assert.deepEqual(wroteCodex, []);
});

test('claude 改名照舊 append custom-title 進 jsonl（不寫 convmeta：終端裡的 /rename、claude 的 ai-title 之後才不會被蓋掉）', async () => {
  const r = await post(`/api/conversations/${CL_PLAIN.id}/rename`, { title: 'claude 新名' });
  assert.equal(r.ok, true);
  assert.match(fs.readFileSync(CL_PLAIN.file, 'utf8'), /"type":"custom-title","customTitle":"claude 新名"/);
  assert.equal(Object.hasOwn(readMeta().items, `claude:${CL_PLAIN.id}`), false);
  appendJsonl(CL_PLAIN.file, { type: 'custom-title', customTitle: '終端裡改的', sessionId: CL_PLAIN.id });
  assert.equal((await byId(CL_PLAIN.id)).title, '終端裡改的');
});

test('AC5.5：claude 對話改色 green → convmeta 寫入（jsonl 不被 App 改）；送出的 /color green 寫進 jsonl 之前不被舊的 red 蓋回；之後終端打 /color red → convmeta 回寫 red', async () => {
  assert.equal((await byId(CL.id)).color, 'red', '原本 jsonl 是 red');
  const size0 = fs.statSync(CL.file).size;
  assert.equal((await post(`/api/conversations/${CL.id}/color`, { color: 'green' })).ok, true);
  const base0 = readMeta().items[`claude:${CL.id}`];
  assert.equal(base0.color, 'green'); assert.equal(base0.native, 'red'); assert.match(base0.mark, /^[0-9a-f-]{36}$/, '基準記下那一行 /color red 的 uuid');
  assert.equal(fs.statSync(CL.file).size, size0, 'App 不寫 jsonl（/color 是前端送進終端的）');
  const c1 = await byId(CL.id);
  assert.equal(c1.color, 'green'); assert.equal(c1.colorSrc, 'app');
  // claude 收到 /color green 的輸出
  appendJsonl(CL.file, colorCmd('Session color set to: green')); appendJsonl(CL.file, { type: 'agent-color', agentColor: 'green' });
  assert.equal((await byId(CL.id)).color, 'green');
  assert.equal(readMeta().items[`claude:${CL.id}`].native, 'green'); assert.notEqual(readMeta().items[`claude:${CL.id}`].mark, base0.mark);
  // claude 補寫 metadata 帶回舊色（不是指令輸出）：不變
  appendJsonl(CL.file, { type: 'agent-color', agentColor: 'red' });
  assert.equal((await byId(CL.id)).color, 'green');
  // 使用者自己在終端打 /color red
  appendJsonl(CL.file, colorCmd('Session color set to: red'));
  const c2 = await until(async () => { const x = await byId(CL.id); return x.color === 'red' && x; }, 4000, '回寫 red');
  assert.equal(c2.colorSrc, 'app');
  assert.equal(readMeta().items[`claude:${CL.id}`].color, 'red', 'convmeta 回寫 red（落檔）');
  // 舊對話（沒有 convmeta）照舊
  assert.equal((await byId(CL_OLD.id)).color, 'blue'); assert.equal(Object.hasOwn(readMeta().items, `claude:${CL_OLD.id}`), false);
});

test('AC5.6：新 codex 對話第一回合結束後自動命名：文字經 store.messages()、背景 job 跑 claude -p、結果寫 convmeta 的 title、清單顯示；CODEX_HOME 只有假 codex 自己寫的檔', { skip: process.platform === 'win32' && '真 PTY＋假 codex（node 腳本）在 Windows 的 conpty 起不來' }, async () => {
  fs.rmSync(PROMPTS, { force: true });
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'n1', cols: 100, rows: 30, cwd: PROJ_NEW, agent: 'codex' });
  const st = await c.next((m) => m.ref === 'n1');
  assert.equal(st.t, 'started', st.m); assert.equal(st.term.sessionId, null);
  const tid = st.term.id;
  await c.next((m) => (m.t === 'out' || m.t === 'replay') && m.id === tid && /FAKE-CODEX/.test(m.d));
  wroteCodex.length = 0;
  c.send({ t: 'in', id: tid, d: '幫我寫一個排序函式\r' });
  const rb = await c.next((m) => m.t === 'rebind' && m.id === tid);
  assert.equal(rb.reason, 'bind');
  const job = await c.next((m) => m.t === 'job' && m.job.kind === 'autoname' && m.job.status !== 'running', 15000);
  assert.equal(job.job.status, 'done', job.job.error); assert.equal(job.job.result.title, '自動取的標題');
  const item = await until(async () => { const x = await byId(rb.sessionId); return x?.title === '自動取的標題' && x; }, 6000, '清單顯示新標題');
  assert.equal(item.agent, 'codex'); assert.equal(item.titleSource, 'app');
  assert.equal(readMeta().items[`codex:${rb.sessionId}`].title, '自動取的標題');
  const calls = fs.readFileSync(PROMPTS, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 1, '只命名一次');
  assert.ok(calls[0].argv.includes('-p'), calls[0].argv.join(' '));
  assert.equal(calls[0].argv[calls[0].argv.indexOf('--model') + 1], 'sonnet', '自動命名用設定的 toolModel（預設 sonnet）');
  assert.match(calls[0].prompt, /使用者：幫我寫一個排序函式\n助理：echo: 幫我寫一個排序函式/);
  const printsAfter = codexPrints();
  c.send({ t: 'in', id: tid, d: '第二句\r' });
  await until(async () => (await byId(rb.sessionId))?.preview === 'echo: 第二句', 6000, '第二句寫進 rollout');
  await sleep(2500);
  assert.equal(fs.readFileSync(PROMPTS, 'utf8').trim().split('\n').length, 1, '之後的回合不再命名');
  assert.notDeepEqual(codexPrints(), printsAfter, '（對照組）假 codex 有寫 rollout');
  assert.deepEqual(wroteCodex, [], 'App 沒寫 CODEX_HOME');
  // 側欄既有的 codex 對話（沒綁定過）不自動命名
  assert.equal((await byId(CX.id)).title, 'codex 的新名字 第二行');
  c.send({ t: 'kill', id: tid });
  await c.close();
});

test('右鍵「AI 命名」：codex 對話也能用（背景 job、寫 convmeta，不寫 CODEX_HOME）', async () => {
  const prints0 = codexPrints(); wroteCodex.length = 0;
  const c = client(); await c.ready;
  const r = await post(`/api/conversations/${CX.id}/autotitle`);
  assert.equal(r.ok, true); assert.equal(r.job.kind, 'autotitle');
  const done = await c.next((m) => m.t === 'job' && m.job.id === r.job.id && m.job.status !== 'running', 10000);
  assert.equal(done.job.status, 'done', done.job.error);
  const last = JSON.parse(fs.readFileSync(PROMPTS, 'utf8').trim().split('\n').at(-1));
  assert.equal(last.argv[last.argv.indexOf('--model') + 1], 'haiku', '右鍵 AI 命名照舊 haiku');
  assert.equal((await byId(CX.id)).title, '自動取的標題');
  assert.deepEqual(codexPrints(), prints0); assert.deepEqual(wroteCodex, []);
  await c.close();
});

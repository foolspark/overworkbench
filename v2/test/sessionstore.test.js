// T-002 #78：對話清單／全文／搜尋／用量／摘要的基準快照，與 /clear 重綁、continued-in 跟隨的端到端測試（spec AC2.2，Phase 0 零行為差異）。
// 走真的 server（假 PTY）：拋棄式 CC_HOME 放各種 claude jsonl（固定內容與 mtime），打 API 後把路徑換成佔位字，
// 與 sessionstore.snap.json 逐欄比對。基準是在搬程式（SessionStore）之前錄的（commit 78632ea）；之後只多一個 agent 欄位，比對前先拿掉另外驗。
// 後半是 claude SessionStore 各方法的契約、多個 store 合併、清單索引版號（v8）。
// 重錄基準（只有刻意改變清單內容時才做）：CC_SNAPSHOT_UPDATE=1 node --test v2/test/sessionstore.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const SNAP = fileURLToPath(new URL('./sessionstore.snap.json', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-store-'));
const CCH = path.join(ROOT, 'cc');   // CC_HOME（取代 ~/.claude）
const UH = path.join(ROOT, 'home');  // 家目錄
fs.mkdirSync(UH, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'claude'); // 不存在：任何 claude -p 都不會真的跑

const folderOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
const PROJECTS = path.join(CCH, 'projects');
const ARCHIVE = path.join(CCH, 'cc-client', 'archive');
const ARCHIVE_CONV = path.join(ARCHIVE, 'conversations');
// 清單用的假 cwd（只是字串，不必存在）；PTY 測試用的 cwd 要真的存在
const FX_A = '/tmp/cc-t002-fixture/專案 A';
const FX_B = '/tmp/cc-t002-fixture/proj-b';
const PROJ = path.join(ROOT, 'work', 'proj');
const id = (n) => `78787878-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1790000000; // 固定的 mtime（秒）：mtimeMs、activeAt 的 mtime 退路才會穩定

const user = (sid, cwd, ts, content, extra = {}) => ({ type: 'user', sessionId: sid, cwd, timestamp: ts, message: { role: 'user', content }, ...extra });
const reply = (sid, cwd, ts, text, extra = {}) => ({ type: 'assistant', sessionId: sid, cwd, timestamp: ts, message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 12, cache_read_input_tokens: 300, cache_creation_input_tokens: 7 } }, ...extra });
const toolUse = (sid, ts, n) => ({ type: 'assistant', sessionId: sid, timestamp: ts, message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'u' + n, name: 'Bash', input: {} }] } });
const toolResult = (sid, ts, n, size) => ({ ...user(sid, undefined, ts, [{ type: 'tool_result', tool_use_id: 'u' + n, content: 'x'.repeat(size) }]), toolUseResult: {} });
const colorCmd = (arg, out) => ({ type: 'system', subtype: 'local_command', content: `<local-command-stdout>${out}</local-command-stdout>`, commandRun: { command: 'color', args: arg } });
const jl = (rows) => rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
const work = (sid, ts, from, n) => Array.from({ length: n }, (_, i) => [toolUse(sid, ts, from + i), toolResult(sid, ts, from + i, 4000)]).flat();

function put(file, rows, t, { append = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (append) fs.appendFileSync(file, jl(rows)); else fs.writeFileSync(file, jl(rows));
  fs.utimesSync(file, t, t);
  return file;
}
const inProj = (cwd, sid) => path.join(PROJECTS, folderOf(cwd), `${sid}.jsonl`);

// 每一種清單欄位的來源都放一筆：標題（custom／ai／last-prompt／第一句／id）、顏色（指令／agent-color／重設／沒設）、
// replyTs 有無、promptTs 在檔尾之外（整檔往回找與沿用上次）、沒有 cwd、壞檔、歸檔／舊版歸檔／舊回收區檔名、同 id 兩處
function writeFixtures() {
  const s1 = id(1);
  put(inProj(FX_A, s1), [
    { type: 'mode', sessionId: s1 },
    user(s1, FX_A, '2026-10-01T00:00:00Z', '你好，幫我看 SQLite 資料庫的問題'),
    reply(s1, FX_A, '2026-10-01T00:00:05Z', '好的，先看 schema'),
    { type: 'ai-title', aiTitle: '修 SQLite 資料庫', sessionId: s1 },
  ], T0 + 10);
  const s2 = id(2);
  put(inProj(FX_A, s2), [
    { type: 'custom-title', customTitle: '檔頭的自訂標題', sessionId: s2 },
    user(s2, FX_A, '2026-10-02T00:00:00Z', '調整顏色'),
    { type: 'agent-color', agentColor: 'red', sessionId: s2 },
    colorCmd('green', 'Session color set to: green'),
    reply(s2, FX_A, '2026-10-02T00:00:09Z', '已設成綠色'),
    { type: 'agent-color', agentColor: 'red', sessionId: s2 }, // claude 補寫的舊色：不採用
    { type: 'ai-title', aiTitle: '檔尾的 AI 標題', sessionId: s2 },
    { type: 'custom-title', customTitle: '檔尾的自訂標題', sessionId: s2 },
    { type: 'last-prompt', lastPrompt: '最後一句', sessionId: s2 },
  ], T0 + 20);
  const s3 = id(3); // 只有 agent-color、Claude 沒有文字回覆（replyTs＝null）、標題退到 last-prompt
  put(inProj(FX_B, s3), [
    user(s3, FX_B, '2026-10-03T00:00:00Z', '跑一下測試'),
    toolUse(s3, '2026-10-03T00:00:02Z', 0),
    { type: 'agent-color', agentColor: 'blue', sessionId: s3 },
    { type: 'last-prompt', lastPrompt: '跑一下測試（last-prompt）', sessionId: s3 },
  ], T0 + 30);
  const s4 = id(4); // 剛開的新對話：沒有 cwd、沒有時間 → activeAt 退回 mtime；專案名沿用同資料夾
  put(inProj(FX_A, s4), [{ type: 'mode', sessionId: s4 }], T0 + 40);
  const s5 = id(5); // 工具輸出塞滿檔尾 128KB：promptTs 要整檔往回找
  put(inProj(FX_B, s5), [user(s5, FX_B, '2026-10-05T00:00:00Z', '長回合的問題'), ...work(s5, '2026-10-05T00:10:00Z', 0, 40)], T0 + 50);
  const s6 = id(6); // 壞檔：解析得到的只有檔名
  put(path.join(PROJECTS, folderOf(FX_B), `${s6}.jsonl`), ['not json', '{"type":"user", bad'], T0 + 60);
  const s7 = id(7); // 已歸檔
  put(path.join(ARCHIVE_CONV, `${s7}.jsonl`), [user(s7, FX_B, '2026-09-01T00:00:00Z', '歸檔的對話'), reply(s7, FX_B, '2026-09-01T00:00:03Z', '收到')], T0 + 70);
  const s8 = id(8); // 舊版封存（archive/ 底下直接放 jsonl）
  put(path.join(ARCHIVE, `${s8}.jsonl`), [user(s8, FX_A, '2026-08-01T00:00:00Z', '舊版封存的對話')], T0 + 80);
  const s9 = id(9); // 舊回收區檔名 <folder>__<id>.jsonl、沒有 cwd：資料夾從檔名推回
  put(path.join(ARCHIVE_CONV, `${folderOf(FX_A)}__${s9}.jsonl`), [{ type: 'ai-title', aiTitle: '沒有 cwd 的舊對話', sessionId: s9 }], T0 + 90);
  // 同 id 兩處：一般對話優先於歸檔副本
  put(path.join(ARCHIVE_CONV, `${s1}.jsonl`), [user(s1, FX_A, '2026-09-30T00:00:00Z', '舊的歸檔副本')], T0 + 100);
  const s10 = id(10); // /color 重設回預設
  put(inProj(FX_A, s10), [
    user(s10, FX_A, '2026-10-06T00:00:00Z', '換色再重設'),
    colorCmd('pink', 'Session color set to: pink'),
    colorCmd('default', 'Session color reset to default'),
    { type: 'agent-color', agentColor: 'pink', sessionId: s10 },
  ], T0 + 110);
  const s11 = id(11); // 背景通知、isMeta 不算使用者打的字；標題退到第一句
  put(inProj(FX_B, s11), [
    user(s11, FX_B, '2026-10-07T00:00:00Z', '第一句話'),
    reply(s11, FX_B, '2026-10-07T00:00:04Z', '回覆內容含 SQLite 字樣'),
    user(s11, FX_B, '2026-10-08T00:00:00Z', '<task-notification><task-id>x</task-id></task-notification>'),
    user(s11, FX_B, '2026-10-08T00:00:01Z', [{ type: 'text', text: '技能內容' }], { isMeta: true }),
  ], T0 + 120);
  fs.mkdirSync(path.join(CCH, 'handoff'), { recursive: true });
  fs.writeFileSync(path.join(CCH, 'handoff', `${s1}.md`), '---\nissues: T-1, T-2\n---\n📌 接續\n- 目前狀態：做完 A\n- 下一步：〔Claude〕改 B 檔\n- 待辦：\n  - [ ] T-3 〔我〕〔bug〕修 C｜優先：高\n');
  // PTY 測試用：真的存在的 cwd
  fs.mkdirSync(PROJ, { recursive: true });
  for (const n of [20, 21]) put(inProj(PROJ, id(n)), [user(id(n), PROJ, '2026-10-09T00:00:00Z', 'PTY 測試'), reply(id(n), PROJ, '2026-10-09T00:00:02Z', '好')], T0 + 200 + n);
}

// 路徑換佔位字；Windows 的反斜線統一
function norm(v) {
  if (typeof v === 'string') {
    let s = v;
    for (const p of new Set([CCH, CCH.replace(/\\/g, '/')])) s = s.split(p).join('<CC_HOME>');
    for (const p of new Set([ROOT, ROOT.replace(/\\/g, '/')])) s = s.split(p).join('<TMP>');
    return s.startsWith('<') ? s.replace(/\\/g, '/') : s;
  }
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
  return v;
}
// 基準錄在 SessionStore 之前：記錄多出來的 agent 另外驗（見下面的測試），這裡先拿掉；T-025 的 apiTs／compact 由 cachettl.test.js 驗
const strip = (c) => { const { agent, apiTs, compact, ...rest } = c; return rest; };
const fixtureOnly = (list) => list.filter((c) => c.id.startsWith('78787878-') && !['20', '21'].some((n) => c.id === id(n)) && c.projectCwd !== PROJ);

let srv, port, base, H;
const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
const get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = []; const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); got.push(m); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    ready: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 6000) => new Promise((resolve, reject) => { const hit = got.find(fn); if (hit) return resolve(hit); waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))), ms).unref(); }),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}

const CACHE_FILE = path.join(CCH, 'cache', 'cc-client-v2-index.json');
before(async () => {
  writeFixtures();
  // 舊版（v6）清單索引：sig 對得上但標題是假的。版號升了就不能沿用（v7 記錄多了 agent），要重新解析
  const f1 = inProj(FX_A, id(1)); const st1 = fs.statSync(f1);
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify({ v: 6, items: { [f1]: { sig: `${st1.mtimeMs}:${st1.size}`, data: { sessionId: id(1), title: '舊索引的標題', cwd: FX_A } } } }));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port; base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  // handoff 插件打開（清單帶 handoff）；/clear 後不自動歸檔（否則測試結束後還有 8 秒的計時）
  assert.equal((await post('/api/settings', { plugins: { handoff: true }, archiveAfterClear: false })).ok, true);
});
after(async () => { await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('清單快照（AC2.2）：欄位、排序、全文、搜尋、用量、摘要與基準相同', async () => {
  const results = {};
  const list = async () => {
    const l = fixtureOnly((await get('/api/conversations?fresh=1')).list);
    for (const c of l) assert.equal(c.agent, 'claude', `${c.id} 帶 agent`);
    return l;
  };
  results.list = norm((await list()).map(strip));
  assert.equal(results.list.find((c) => c.id === id(1)).title, '修 SQLite 資料庫', 'v6 索引不沿用');
  // 長回合：只長一點 → 沿用上次找到的 promptTs；一次長超過檔尾範圍 → 重新整檔找
  const f5 = inProj(FX_B, id(5));
  put(f5, [{ type: 'cost-state', sessionId: id(5) }], T0 + 51, { append: true });
  results.listAfterSmallAppend = norm((await list()).map(strip));
  put(f5, [user(id(5), FX_B, '2026-10-10T00:00:00Z', '再問一次'), ...work(id(5), '2026-10-10T00:10:00Z', 100, 40)], T0 + 52, { append: true });
  results.listAfterBigAppend = norm((await list()).map(strip));

  const msg = async (sid, q = '') => { const r = await get(`/api/conversations/${sid}/messages${q ? '?q=' + encodeURIComponent(q) : ''}`); return norm({ ...r, conv: strip(r.conv) }); };
  results.messages = { s1: await msg(id(1), 'SQLite'), s2: await msg(id(2)), s5: await msg(id(5)), s6: await msg(id(6)) };
  results.usage = { s1: await get(`/api/conversations/${id(1)}/usage`), s3: await get(`/api/conversations/${id(3)}/usage`) };
  results.search = { sqlite: await get('/api/search?q=SQLite'), color: await get('/api/search?q=' + encodeURIComponent('綠色')), short: await get('/api/search?q=x') };
  results.notFound = await get(`/api/conversations/${id(99)}/messages`);
  const { store } = (await import('../core/agents/index.js')).get('claude');
  results.excerpt = { s1: await store.excerpt(inProj(FX_A, id(1))), s2: await store.excerpt(inProj(FX_A, id(2))), s5: await store.excerpt(f5, 200), s6: await store.excerpt(path.join(PROJECTS, folderOf(FX_B), `${id(6)}.jsonl`)) };

  if (process.env.CC_SNAPSHOT_UPDATE) fs.writeFileSync(SNAP, JSON.stringify(results, null, 2) + '\n');
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  assert.deepEqual(Object.keys(results), Object.keys(snap), '情境清單與基準相同');
  for (const k of Object.keys(snap)) assert.deepEqual(results[k], snap[k], k);
});

test('AC7.3 sessionstore 快照的 handoff 形狀多了 topic／updatedAt／missedAt', () => {
  // T-028 S4：handoff 物件只多三個鍵，其餘鍵名與 T-028 之前相同（基準線 B8）
  const OLD_KEYS = ['done', 'next', 'step', 'todo', 'steps', 'issues', 'issueIds', 'structured', 'raw'];
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  const hs = JSON.stringify(snap).match(/"handoff":\s*\{/g) || [];
  assert.ok(hs.length >= 1);
  const found = [];
  (function walk(o) { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'handoff' && v) found.push(v); walk(v); } })(snap);
  assert.ok(found.length >= 1, '快照至少有一筆帶接續的對話');
  for (const h of found) {
    assert.deepEqual(Object.keys(h).sort(), [...OLD_KEYS, 'topic', 'updatedAt', 'missedAt'].sort());
    assert.equal(h.topic, null); assert.equal(h.updatedAt, null); assert.equal(h.missedAt, null); // 快照用舊格式、沒寫入時間
  }
});

test('continued-in（經 server 的檔案監看）：舊檔尾寫了接續標記 → 分頁 rebind 到新 session', async () => {
  const c = client(); await c.ready;
  const [a, b] = [id(20), id(21)];
  c.send({ t: 'start', ref: 'cont', sessionId: a, cols: 100, rows: 30 });
  const st = await c.next((m) => (m.t === 'started' || m.t === 'error') && m.ref === 'cont');
  assert.equal(st.t, 'started', st.m);
  assert.equal(st.term.sessionId, a);
  await new Promise((r) => setTimeout(r, 300));
  fs.appendFileSync(inProj(PROJ, a), JSON.stringify({ type: 'continued-in', sessionId: a, continuedInSessionId: b }) + '\n');
  const rb = await c.next((m) => m.t === 'rebind' && m.id === st.term.id);
  assert.deepEqual([rb.from, rb.sessionId, rb.reason], [a, b, 'continued']);
  const tm = await c.next((m) => m.t === 'term' && m.term.id === st.term.id && m.term.sessionId === b);
  assert.equal(tm.term.title, '');
  c.send({ t: 'kill', id: st.term.id });
  await c.next((m) => m.t === 'term-closed' && m.id === st.term.id);
  await c.close();
});

test('/clear（經 server 的輸入）：Enter 送出 /clear 後新冒出的 jsonl 就是新 session；/clear 之前就有的檔不算', async () => {
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 'clr', cwd: PROJ, cols: 100, rows: 30 });
  const st = await c.next((m) => (m.t === 'started' || m.t === 'error') && m.ref === 'clr');
  assert.equal(st.t, 'started', st.m);
  const old = st.term.sessionId;
  c.send({ t: 'in', id: st.term.id, d: '/clear' }); c.send({ t: 'in', id: st.term.id, d: '\x1b[I' }); c.send({ t: 'in', id: st.term.id, d: '\r' });
  await new Promise((r) => setTimeout(r, 300));
  const fresh = id(30);
  put(inProj(PROJ, fresh), [{ type: 'mode', sessionId: fresh }], T0 + 300);
  const rb = await c.next((m) => m.t === 'rebind' && m.id === st.term.id);
  assert.deepEqual([rb.from, rb.sessionId, rb.reason], [old, fresh, undefined]);
  c.send({ t: 'kill', id: st.term.id });
  await c.next((m) => m.t === 'term-closed' && m.id === st.term.id);
  await c.close();
});

test('清單索引：版號 v8（T-025），每筆記錄帶 agent；位置仍在 cache/（工作台資料根仍是 CC_HOME/cc-client）', async () => {
  const P = await import('../core/paths.js');
  assert.equal(P.CACHE_FILE, CACHE_FILE);
  assert.equal(P.DATA_DIR, path.join(CCH, 'cc-client'));
  assert.equal(P.CLAUDE_HOME, CCH); assert.equal(P.CLAUDE_DIR, CCH); assert.equal(P.PROJECTS_DIR, PROJECTS);
  let raw = null;
  for (let i = 0; i < 40 && raw?.v !== 8; i++) { await new Promise((r) => setTimeout(r, 250)); try { raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { /* 還沒寫 */ } }
  assert.equal(raw?.v, 8, '索引延後 5 秒寫入');
  const items = Object.values(raw.items);
  assert.ok(items.length >= 11);
  for (const it of items) { assert.equal(it.agent, 'claude'); assert.ok(it.sig && it.data && it.data.sessionId); }
});

test('claude SessionStore：roots／sessionIdOf／fileOf／follow／snapshot／newSessionSince 的契約', async () => {
  const { store } = (await import('../core/agents/index.js')).get('claude');
  assert.equal(store.agent, 'claude');
  assert.ok(Object.isFrozen(store));
  const roots = store.roots();
  assert.equal(roots.length, 1); assert.equal(roots[0].dir, PROJECTS); assert.equal(roots[0].recursive, true);
  for (const [rel, hit] of [['a/x.jsonl', true], ['a/memory/m.md', true], ['a/x.json', false]]) assert.equal(roots[0].match.test(rel), hit, rel);
  assert.equal(store.sessionIdOf(path.join('f', `${id(1)}.jsonl`)), id(1));
  assert.equal(store.sessionIdOf(path.join('f', 'memory', 'a.md')), null);

  const cwd = path.join(ROOT, 'work', 'unit');
  const [a, b, c] = [id(40), id(41), id(42)];
  assert.equal(await store.fileOf(cwd, a), null, '不存在回 null');
  const fa = put(inProj(cwd, a), [user(a, cwd, '2026-10-11T00:00:00Z', 'x')], T0 + 400);
  assert.equal(await store.fileOf(cwd, a), fa);
  assert.equal(await store.follow(fa), null, '沒有 continued-in');
  assert.equal(await store.follow(path.join(ROOT, 'nope.jsonl')), null, '讀不到不拋錯');
  fs.appendFileSync(fa, JSON.stringify({ type: 'continued-in', sessionId: a, continuedInSessionId: b }) + '\n');
  assert.deepEqual(await store.follow(fa), { sessionId: b, file: null }, '新檔還沒寫出來：file＝null');
  const fb = put(inProj(cwd, b), [user(b, cwd, '2026-10-11T00:00:01Z', 'y')], T0 + 401);
  assert.deepEqual(await store.follow(fa), { sessionId: b, file: fb });

  const gone = path.join(ROOT, 'work', 'never-made');
  assert.deepEqual([...(await store.snapshot(gone))], [], '資料夾不存在＝空快照');
  assert.deepEqual(await store.newSessionSince(gone, new Set()), []);
  const snap = await store.snapshot(cwd);
  assert.deepEqual(await store.newSessionSince(cwd, snap), [], '快照裡的不算');
  const fc = inProj(cwd, c); fs.writeFileSync(fc, JSON.stringify({ type: 'mode', sessionId: c }) + '\n');
  await new Promise((r) => setTimeout(r, 30));
  const d = id(43); const fd = inProj(cwd, d); fs.writeFileSync(fd, JSON.stringify({ type: 'mode', sessionId: d }) + '\n');
  const later = Date.now() / 1000 + 3600; fs.utimesSync(fc, later, later); // c 之後又被寫入（mtime 較新）也不影響：看建立時間
  fs.writeFileSync(path.join(path.dirname(fc), 'note.txt'), 'x'); // 不是對話檔
  const got = await store.newSessionSince(cwd, snap);
  assert.deepEqual(got.map((x) => [x.sessionId, x.file]), [[c, fc], [d, fd]], '依建立時間由早到晚');
  assert.ok(got.every((x) => typeof x.born === 'number'));

  // claude 專屬：萃取知識前把對話複製到拋棄式 cwd 的 projects 資料夾，結束後清掉（原檔不動）
  let seen = null;
  const r = await store.withResumableCopy({ id: a, file: fa }, async (tmpCwd) => {
    const copy = inProj(tmpCwd, a);
    seen = { tmpCwd, copy, cwdExists: fs.existsSync(tmpCwd), same: fs.readFileSync(copy, 'utf8') === fs.readFileSync(fa, 'utf8') };
    return 'done';
  });
  assert.equal(r, 'done');
  assert.ok(seen.cwdExists && seen.same);
  assert.ok(!fs.existsSync(seen.tmpCwd) && !fs.existsSync(path.dirname(seen.copy)), '結束後清掉');
  assert.ok(fs.existsSync(fa));
});

test('scanAll：多個 store 合併，每筆帶各自的 agent；folder 沒給時由 cwd 算；讀不到的檔不擋清單', async () => {
  const conv = await import('../core/conversations.js');
  const agentsMod = await import('../core/agents/index.js');
  const claudeStore = agentsMod.get('claude').store;
  const dir = path.join(ROOT, 'fake-agent');
  fs.mkdirSync(dir, { recursive: true });
  const cwd = '/tmp/cc-t002-fixture/fake-proj';
  const mk = (sid, ts) => { const f = path.join(dir, `rollout-${sid}.jsonl`); fs.writeFileSync(f, JSON.stringify({ sid, cwd, ts }) + '\n'); fs.utimesSync(f, T0, T0); return f; };
  const fx = mk(id(50), '2026-10-04T12:00:00Z');
  const broken = path.join(dir, 'rollout-broken.jsonl'); fs.writeFileSync(broken, '');
  const fake = {
    agent: 'fake',
    roots: () => [],
    sessionIdOf: (f) => (path.basename(f).match(/^rollout-(.+)\.jsonl$/) || [])[1] || null,
    list: async () => [{ file: fx, state: 'recent' }, { file: broken, state: 'recent' }],
    parse: async (file) => {
      if (file === broken) throw new Error('壞掉');
      const o = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { sessionId: o.sid, cwd: o.cwd, title: '假 agent 的對話', titleSource: 'id', preview: '', color: null, colorSrc: 'meta', firstTs: o.ts, lastTs: null, promptTs: o.ts, replyTs: null, model: null, bytes: 1 };
    },
  };
  const list = await conv.scanAll({ handoff: false, stores: [claudeStore, fake] });
  const f = list.find((c) => c.id === id(50));
  assert.equal(f.agent, 'fake'); assert.equal(f.folder, folderOf(cwd)); assert.equal(f.project, 'fake-proj'); assert.equal(f.state, 'recent');
  const bad = list.find((c) => c.id === 'broken');
  assert.equal(bad.agent, 'fake'); assert.match(bad.error, /壞掉/);
  assert.equal(list.find((c) => c.id === id(1)).agent, 'claude');
  // 依 activeAt 交錯排序（10-04 的假對話排在 claude 10-03 與 10-05 之間）
  const order = list.map((c) => c.id);
  assert.ok(order.indexOf(id(50)) > order.indexOf(id(10)) && order.indexOf(id(50)) < order.indexOf(id(3)), order.join(','));
  assert.equal(conv.storeOf({ agent: 'claude' }), claudeStore);
  assert.equal(conv.storeOf({}), claudeStore, '沒帶 agent＝預設 agent');
  assert.throws(() => conv.storeOf({ agent: 'nope' }), /不支援/);
});

test('呼叫端不再自己拼 claude 的存檔路徑：pty.js、server、對話路由都經 SessionStore', () => {
  const read = (f) => fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
  for (const f of ['../core/pty.js', '../server/index.js', '../server/wshub.js', '../server/watchhub.js', '../server/routes/conversations.js', '../core/conversations.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /from '[^']*jsonl\.js'/, f);
    assert.doesNotMatch(src, /\bcontinuedIn\b|\bparseSession\b|\breadMessages\b|\bsearchFile\b|\blastUsage\b|\bbuildExcerpt\b|\bappendCustomTitle\b/, f);
  }
  for (const f of ['../core/pty.js', '../server/index.js', '../server/wshub.js', '../server/watchhub.js', '../core/harvest.js']) assert.doesNotMatch(read(f), /PROJECTS_DIR/, f);
  // store 只往下依賴 paths.js 與自己的 jsonl.js
  const st = read('../core/agents/claude/store.js');
  for (const m of st.matchAll(/from '([^']+)'/g)) assert.ok(/^node:|^\.\.\/\.\.\/paths\.js$|^\.\/jsonl\.js$/.test(m[1]), m[1]);
});

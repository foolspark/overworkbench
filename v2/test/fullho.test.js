// T-026（CC-73）詳細接續：既有接續過濾、擷取與寫檔（CC-82：壓縮過用壓縮摘要；CC-83：否則擷取＋最後幾則回覆，都不叫模型）、路由守門。
// 全部在拋棄式 CC_HOME 跑：終端是假 spawnFn（只記錄寫入、用來證明零注入），不叫模型，不碰真的對話、真的 ~/.claude 與真的 API。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { listenLocal } from '../server/badport.js';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-fullho-'));
process.env.CC_HOME = HOME;
process.env.HOME = process.env.USERPROFILE = path.join(HOME, 'userhome'); fs.mkdirSync(process.env.HOME); delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_NO_FIRST_RUN = '1'; process.env.CC_NO_UPDATE_CHECK = '1';
const P = await import('../core/paths.js');
const conv = await import('../core/conversations.js');
const { TermManager } = await import('../core/pty.js');

const fakePtys = () => {
  const ptys = [];
  const spawnFn = () => {
    const p = { writes: [], dataFn: null, exitFn: null, onData(f) { p.dataFn = f; }, onExit(f) { p.exitFn = f; }, write(d) { p.writes.push(d); }, resize() {}, kill() {}, emit(d) { p.dataFn(d); }, exit(code = 0) { p.exitFn({ exitCode: code }); } };
    ptys.push(p); return p;
  };
  return { ptys, spawnFn };
};

test('AC8.1 既有接續不讀 full／brief 檔', async () => {
  const id = '1a2b3c4d-0000-4000-8000-000000000001';
  const cwd = path.join(HOME, 'work', 'proj-ho');
  const dir = path.join(P.PROJECTS_DIR, P.folderOf(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    { type: 'user', sessionId: id, cwd, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: '你好' } },
    { type: 'assistant', sessionId: id, cwd, timestamp: '2026-12-01T00:00:05Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: '好' }], usage: { input_tokens: 10, cache_read_input_tokens: 1, cache_creation_input_tokens: 1 } } },
  ];
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const ho = P.HANDOFF_DIR;
  fs.mkdirSync(ho, { recursive: true });
  fs.writeFileSync(path.join(ho, `${id}.md`), '📌 接續\n- 目前狀態：從一般接續來的\n- 下一步：〔Claude〕一般接續的下一步\n');
  fs.writeFileSync(path.join(ho, `${id}-full.md`), '---\nsource: auto\n---\n## 下一步\n詳細版的下一步\n');
  fs.writeFileSync(path.join(ho, `${id}-brief.md`), '---\nsource: brief\n---\n## 下一步\n備援版的下一步\n');
  const list = await conv.scanAll({ handoff: true });
  const c = list.find((x) => x.id === id);
  assert.ok(c && c.handoff, '有接續');
  assert.match(c.handoff.next, /一般接續的下一步/);
  const map = await conv.loadHandoffs();
  assert.equal(map.has(`${id}-full`), false);
  assert.equal(map.has(`${id}-brief`), false);
  assert.equal(map.has(id), true);
});

const { extractFacts, factsText, BRIEF_INPUT_MAX, REPLIES } = await import('../../features/handoff/lib/fullho.js');
const { MASK } = await import('../web/js/fullho-map.js');
// 假憑證在執行期串接，追蹤檔裡不留完整 token 字面值（T-017 公開閘門 D15）
const FAKE_GH = 'gh' + 'p_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const iso = (ms) => new Date(ms).toISOString();
let seq = 0;
const LEGACY_PROMPT = '（工作台自動訊息）這個對話已閒置約 50 分鐘，提示快取快過期。請直接在回覆裡寫一份詳細接續。';

// ── S4：擷取與寫檔、路由（git 與 ISSUES 用拋棄式專案） ──
const { execFileSync } = await import('node:child_process');
const SECRET_LINES = (id, cwd, t0) => [
  { type: 'user', timestamp: iso(t0), message: { role: 'user', content: '請幫我修登入頁的 bug' } },
  { type: 'assistant', timestamp: iso(t0 + 1000), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'THINKING-SECRET' }, { type: 'tool_use', id: 'u1', name: 'Edit', input: { file_path: path.join(cwd, 'src', 'login.js'), old_string: 'OLD-SECRET', new_string: 'SECRET-CONTENT' } }] } },
  { type: 'user', timestamp: iso(t0 + 2000), toolUseResult: { stdout: 'x' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'SECRET-OUTPUT' }] } },
  { type: 'assistant', timestamp: iso(t0 + 3000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u2', name: 'Write', input: { file_path: path.join(cwd, 'docs', 'note.md'), content: 'SECRET-CONTENT-2' } }] } },
  { type: 'assistant', timestamp: iso(t0 + 4000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u3', name: 'Bash', input: { command: 'npm test' } }] } },
  { type: 'user', timestamp: iso(t0 + 5000), isMeta: true, message: { role: 'user', content: 'META-SECRET 不是使用者打的' } },
  { type: 'user', timestamp: iso(t0 + 6000), message: { role: 'user', content: LEGACY_PROMPT } },
  { type: 'user', timestamp: iso(t0 + 7000), message: { role: 'user', content: [{ type: 'text', text: '改好了，順便看一下註冊頁' }] } },
  { type: 'user', timestamp: iso(t0 + 8000), message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'IMAGE-SECRET' } }] } },
];
function convFile(lines, { id = `3c4d5e6f-0000-4000-8000-${String(++seq).padStart(12, '0')}`, cwd } = {}) {
  cwd ||= path.join(HOME, 'work', `proj-s4-${seq}`); fs.mkdirSync(cwd, { recursive: true });
  const dir = path.join(P.PROJECTS_DIR, P.folderOf(cwd)); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.map((o) => JSON.stringify({ sessionId: id, cwd, ...o })).join('\n') + '\n');
  return { id, cwd, file };
}

test('AC4.1 擷取事實不帶工具輸出與檔案內容', async () => {
  const t0 = Date.now() - 3600000;
  const id = `3c4d5e6f-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const cwd = path.join(HOME, 'work', `proj-s4-${seq}`);
  const c = convFile(SECRET_LINES(id, cwd, t0), { id, cwd });
  const f = await extractFacts(c.file, {});
  assert.deepEqual(f.users, ['請幫我修登入頁的 bug', '改好了，順便看一下註冊頁']);
  assert.deepEqual(f.files, [path.join(cwd, 'src', 'login.js'), path.join(cwd, 'docs', 'note.md')]);
  assert.deepEqual(f.commands, ['npm test']);
  const text = factsText(f);
  for (const bad of ['SECRET-OUTPUT', 'SECRET-CONTENT', 'OLD-SECRET', 'THINKING-SECRET', 'META-SECRET', 'IMAGE-SECRET', '工作台自動訊息']) assert.ok(!text.includes(bad), bad);
  assert.ok(text.includes('npm test') && text.includes('login.js') && text.includes('請幫我修登入頁的 bug'));
});

test('AC4.2 憑證片段遮蔽', async () => {
  const t0 = Date.now() - 3600000;
  const c = convFile([
    { type: 'user', timestamp: iso(t0), message: { role: 'user', content: '我的 token 是 ' + FAKE_GH + ' 先用著' } },
    { type: 'assistant', timestamp: iso(t0 + 1000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u', name: 'Bash', input: { command: 'curl -H "Authorization: Bearer xyz" https://example.com' } }] } },
  ]);
  const text = factsText(await extractFacts(c.file, {}));
  assert.ok(!text.includes('ghp_ABCDEF') && !text.includes('Bearer xyz'), text);
  assert.ok((text.match(/［已遮蔽］/g) || []).length >= 2);
});

test('AC4.3 輸入上限與截斷順序', () => {
  const users = Array.from({ length: 200 }, (_, i) => `原話${String(i).padStart(3, '0')}` + '字'.repeat(294));
  const commands = Array.from({ length: 500 }, (_, i) => `cmd-${i} ` + 'x'.repeat(190));
  const files = Array.from({ length: 50 }, (_, i) => `/proj/src/file-${i}.js`);
  const text = factsText({ users, commands, files, issues: [], log: [], status: [], since: null, cwd: '/proj' });
  assert.equal(BRIEF_INPUT_MAX, 24000);
  assert.ok(text.length <= BRIEF_INPUT_MAX, String(text.length));
  assert.ok(!text.includes('cmd-'), '指令先被砍光');
  assert.ok(text.includes('原話199'), '最新的原話留著');
  assert.ok(!text.includes('原話000'), '較舊的原話被砍');
  assert.ok(text.includes('/proj/src/file-0.js'), '原話還沒砍完就不動檔案清單');
});

test('AC4.4 待辦、git 近況與 since', async () => {
  const proj = path.join(HOME, 'work', 'proj-git'); fs.mkdirSync(proj, { recursive: true });
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: proj, stdio: 'pipe' });
  g('init', '-q');
  for (const n of [1, 2, 3]) { fs.writeFileSync(path.join(proj, `f${n}.txt`), String(n)); g('add', '.'); g('commit', '-q', '-m', `第 ${n} 筆`); }
  fs.writeFileSync(path.join(proj, 'f2.txt'), 'DIFF-SECRET 改過');
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), '- [ ] PG-01 〔負責：Claude〕〔執行〕做 A｜優先：高｜下一步：寫測試\n- [~] PG-02 〔負責：我〕〔決策〕選 B｜優先：中｜下一步：回覆\n- [x] PG-03 〔負責：Claude〕〔執行〕做完的事｜優先：低｜下一步：無\n');
  const t0 = Date.now() - 3600000;
  const c = convFile([
    { type: 'user', timestamp: iso(t0), message: { role: 'user', content: '早的原話' } },
    { type: 'assistant', timestamp: iso(t0 + 1000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'early-cmd' } }] } },
    { type: 'user', timestamp: iso(t0 + 60000), message: { role: 'user', content: '晚的原話' } },
    { type: 'assistant', timestamp: iso(t0 + 61000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'late-cmd' } }] } },
  ], { cwd: proj });
  const f = await extractFacts(c.file, { dir: proj });
  assert.equal(f.issues.length, 2);
  assert.ok(f.issues.some((l) => l.includes('PG-01')) && f.issues.some((l) => l.includes('PG-02')) && !f.issues.some((l) => l.includes('PG-03')));
  assert.equal(f.log.length, 3);
  assert.ok(f.log.some((l) => l.includes('第 3 筆')));
  assert.deepEqual(f.status, ['f2.txt', 'ISSUES.md'].filter((x) => f.status.includes(x)));
  assert.ok(f.status.includes('f2.txt'));
  assert.ok(!factsText(f).includes('DIFF-SECRET'), '沒有 diff 內容');
  const late = await extractFacts(c.file, { dir: proj, since: t0 + 30000 });
  assert.deepEqual(late.users, ['晚的原話']);
  assert.deepEqual(late.commands, ['late-cmd']);
  // 沒給已知目錄：不讀待辦與 git
  const none = await extractFacts(c.file, {});
  assert.deepEqual([none.issues, none.log, none.status], [[], [], []]);
});

test('CC-81 extractFacts 的 replies：只收最後幾則 claude 回覆文字、遮蔽，factsText 列成一節', async () => {
  const t0 = Date.now() - 3600000;
  const c = convFile([
    { type: 'user', timestamp: iso(t0), message: { role: 'user', content: '幫我把 A 模組重構完' } },
    { type: 'assistant', timestamp: iso(t0 + 1000), message: { role: 'assistant', content: [{ type: 'thinking', thinking: '思考內容不收' }, { type: 'text', text: '試過用 B 方案但 CI 會掛，卡在測試金鑰 sk-ant-abc123def456ghi789 過期' }] } },
  ]);
  const f = await extractFacts(c.file, { replies: 3 });
  assert.equal(f.replies.length, 1);
  assert.ok(f.replies[0].includes('試過用 B 方案') && f.replies[0].includes(MASK));
  assert.ok(factsText(f).includes('## claude 最後幾則回覆') && !factsText(f).includes('思考內容不收'));
  const none = await extractFacts(c.file, {});
  assert.deepEqual(none.replies, [], '沒要就不收');
  // 上限：回覆很長時仍在 max 內，最新的那則留著
  const big = { users: ['u'], commands: [], files: [], replies: Array.from({ length: 6 }, (_, i) => `回覆${i}` + '字'.repeat(5000)), issues: [], log: [], status: [], since: null, cwd: '/p' };
  const t = factsText(big);
  assert.ok(t.length <= BRIEF_INPUT_MAX && t.includes('回覆5') && !t.includes('回覆0'));
});

// 壓縮過的對話：壓縮前的原話與指令、一份壓縮摘要（isCompactSummary）、壓縮後的原話與回覆
const COMPACT_LINES = (t0) => [
  { type: 'user', timestamp: iso(t0), message: { role: 'user', content: '壓縮前的原話' } },
  { type: 'assistant', timestamp: iso(t0 + 1000), message: { role: 'assistant', content: [{ type: 'text', text: '壓縮前的回覆' }, { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'before-cmd' } }] } },
  { type: 'user', timestamp: iso(t0 + 60000), isCompactSummary: true, message: { role: 'user', content: '舊的壓縮摘要' } },
  { type: 'user', timestamp: iso(t0 + 120000), isCompactSummary: true, message: { role: 'user', content: [{ type: 'text', text: 'This session is being continued. 摘要：目標是修登入頁，金鑰 ' + FAKE_GH }] } },
  { type: 'user', timestamp: iso(t0 + 180000), message: { role: 'user', content: '壓縮後的原話' } },
  { type: 'assistant', timestamp: iso(t0 + 181000), message: { role: 'assistant', content: [{ type: 'text', text: '壓縮後的回覆' }, { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'after-cmd' } }] } },
];

test('CC-82 extractFacts 的 compact：記最後一份壓縮摘要（遮蔽），只留它之後的事實', async () => {
  const t0 = Date.now() - 3600000;
  const c = convFile(COMPACT_LINES(t0));
  const f = await extractFacts(c.file, { compact: true, replies: REPLIES });
  assert.ok(f.compact.startsWith('This session is being continued.') && f.compact.includes(MASK) && !f.compact.includes('ghp_'));
  assert.deepEqual(f.users, ['壓縮後的原話']);
  assert.deepEqual(f.commands, ['after-cmd']);
  assert.deepEqual(f.replies, ['壓縮後的回覆']);
  assert.equal(f.since, t0 + 120000);
  // 沒要 compact：照舊整段擷取、摘要不算原話
  const all = await extractFacts(c.file, {});
  assert.equal(all.compact, null);
  assert.deepEqual(all.users, ['壓縮前的原話', '壓縮後的原話']);
  // 沒壓縮過：compact 是 null
  assert.equal((await extractFacts(convFile(COMPACT_LINES(t0).filter((o) => !o.isCompactSummary)).file, { compact: true })).compact, null);
});

// 路由掛在拋棄式 express 上：假 TermManager；遠端用 header 模擬（isRemote 由測試給）
const express = (await import('express')).default;
const { JobManager } = await import('../core/jobs.js');
const { default: mountHandoffFull } = await import('../../features/handoff/server/handoff-full.js');
async function routeEnv(lines = SECRET_LINES) {
  const t0 = Date.now() - 3 * 3600000;
  const id = `4d5e6f70-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const cwd = path.join(HOME, 'work', `proj-s4-${seq}`);
  const c = convFile(lines(id, cwd, t0), { id, cwd });
  const conv = { id, agent: 'claude', file: c.file, cwd, projectCwd: cwd, apiTs: iso(t0 + 9000), compact: null, promptTs: iso(t0 + 7000), title: '登入頁' };
  const codexId = '5e6f7081-0000-4000-8000-000000000001';
  const { ptys, spawnFn } = fakePtys();
  const terms = new TermManager({ spawnFn });
  terms.start({ agent: 'claude', sessionId: id, cwd });
  const jobs = new JobManager();
  const app = express(); app.use(express.json());
  mountHandoffFull(app, { terms, jobs, findConv: async (x) => (x === id ? conv : x === codexId ? { id: codexId, agent: 'codex' } : null), convs: async () => [conv], isRemote: (req) => req.headers['x-test-remote'] === '1' });
  const srv = await listenLocal(http.createServer(app), 0); // CC-87：避開 bad port
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, headers = {}) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers } }); return { status: r.status, body: await r.json() }; };
  const waitJob = async (jid) => { for (let i = 0; i < 200; i++) { const j = jobs.get(jid); if (j.status !== 'running') return j; await new Promise((r) => setTimeout(r, 20)); } throw new Error('job 沒結束'); };
  return { id, codexId, conv, cwd, pty: ptys[0], call, waitJob, close: () => new Promise((r) => srv.close(r)) };
}

test('CC-83 詳細接續不叫模型：fullho.js 與路由都不碰背景工作', () => {
  for (const f of ['../../features/handoff/lib/fullho.js', '../../features/handoff/server/handoff-full.js']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/bgjobs|runBackground|startBgJob/.test(src), f);
  }
});

test('AC5.1（CC-83）沒壓縮過：擷取的事實直接寫 brief 檔（source: facts）', async () => {
  const e = await routeEnv();
  try {
    const r = await e.call('POST', `/api/handoff/${e.id}/brief`);
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    const j = await e.waitJob(r.body.job.id);
    assert.equal(j.status, 'done', j.error);
    const bf = path.join(P.HANDOFF_DIR, `${e.id}-brief.md`);
    assert.deepEqual([j.result.path, j.result.source], [bf, 'facts']);
    const text = fs.readFileSync(bf, 'utf8');
    assert.match(text, /\nsource: facts\n/);
    assert.match(text, /沒有經過摘要/);
    assert.ok(text.includes(factsText(await extractFacts(e.conv.file, { dir: e.cwd, replies: REPLIES }))), '本文含完整擷取結果');
    for (const bad of ['SECRET-CONTENT', 'SECRET-OUTPUT', 'THINKING-SECRET', 'IMAGE-SECRET', 'META-SECRET']) assert.ok(!text.includes(bad), bad);
    assert.deepEqual(e.pty.writes, [], '零注入');
  } finally { await e.close(); }
});

test('CC-82 壓縮過：直接用壓縮摘要＋壓縮之後的事實寫 brief，不叫模型', async () => {
  const e = await routeEnv((id, cwd, t0) => COMPACT_LINES(t0));
  try {
    const r = await e.call('POST', `/api/handoff/${e.id}/brief`);
    const j = await e.waitJob(r.body.job.id);
    assert.equal(j.status, 'done', j.error);
    assert.equal(j.result.source, 'compact');
    const text = fs.readFileSync(j.result.path, 'utf8');
    assert.match(text, /\nsource: compact\n/);
    assert.ok(text.includes('目標是修登入頁') && text.includes('壓縮後的原話') && text.includes('壓縮後的回覆') && text.includes('after-cmd'));
    for (const bad of ['壓縮前的原話', 'before-cmd', '舊的壓縮摘要', 'ghp_']) assert.ok(!text.includes(bad), bad);
    assert.deepEqual(e.pty.writes, [], '零注入');
  } finally { await e.close(); }
});

test('AC5.3 路由守門', async () => {
  const e = await routeEnv();
  try {
    for (const [m, p] of [['POST', '/brief']]) {
      assert.equal((await e.call(m, `/api/handoff/..%2Fx${p}`)).status, 400, `${m} ../x`);
      assert.equal((await e.call(m, `/api/handoff/not-a-uuid${p}`)).status, 400);
      assert.equal((await e.call(m, `/api/handoff/${e.codexId}${p}`)).status, 404, `${m} codex`);
      assert.equal((await e.call(m, `/api/handoff/6f708192-0000-4000-8000-000000000009${p}`)).status, 404, `${m} 不存在`);
      assert.equal((await e.call(m, `/api/handoff/${e.id}${p}`, { 'x-test-remote': '1' })).status, 403, `${m} 遠端`);
    }
  } finally { await e.close(); }
});

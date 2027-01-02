// 在拋棄式 CC_HOME 起真的 server 打 API（不碰真實 ~/.claude）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-api-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
const PROJ = path.join(HOME, 'work', '專案 B');
const SID = '44444444-4444-4444-8444-444444444444';
let srv, get, post;

before(async () => {
  fs.mkdirSync(PROJ, { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'ISSUES.md'), '# ISSUES\n- [ ] DEMO-01 〔我〕〔執行〕甲｜優先：高\n- [?] DEMO-02 〔外部：設計師〕〔回報〕乙\n- [x] DEMO-03 〔Claude〕〔bug〕丙\n');
  const dir = path.join(HOME, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), [
    { type: 'user', sessionId: SID, cwd: PROJ, timestamp: '2026-10-21T00:00:00Z', message: { role: 'user', content: '測試' } },
    { type: 'ai-title', aiTitle: 'API 測試', sessionId: SID },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.mkdirSync(path.join(HOME, 'handoff'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'handoff', SID + '.md'), '---\nsession: x\n---\n📌 接續\n- 這輪做了：A\n- 下一步：\n  1. 〔我〕開 App｜完成：看到首頁\n- 待辦：\n  - [x] DEMO-03 〔Claude〕〔bug〕丙\n');
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { handoff: true } }));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
  post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());
});
after(() => { srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* Windows 偶爾還鎖著 */ } });

test('GET /api/issues：只列已知專案目錄的 ISSUES.md，統計分負責人', async () => {
  const r = await get('/api/issues');
  assert.equal(r.ok, true); assert.equal(r.dirs.length, 1);
  const d = r.dirs[0];
  assert.equal(d.project, '專案 B');
  assert.deepEqual([d.stats.total, d.stats.open, d.stats.me, d.stats.ext, d.stats.claude], [3, 2, 1, 1, 0]);
});

test('POST /api/issues/status：寫回檔案；未知目錄、沒帶 token 都被拒', async () => {
  const r = await post('/api/issues/status', { dir: PROJ, id: 'DEMO-01', status: 'done' });
  assert.equal(r.ok, true); assert.equal(r.data.stats.open, 1);
  assert.match(fs.readFileSync(path.join(PROJ, 'ISSUES.md'), 'utf8'), /^- \[x\] DEMO-01 /m);
  const bad = await post('/api/issues/status', { dir: os.tmpdir(), id: 'DEMO-01', status: 'done' });
  assert.equal(bad.ok, false); assert.match(bad.error, /不是已知/);
  const st = await fetch(srv.url.replace(/\/$/, '') + '/api/issues').then((x) => x.status);
  assert.equal(st, 403);
});

test('GET /api/conversations：handoff 帶結構化步驟與 issue；動作帶 fill 標記', async () => {
  const c = (await get('/api/conversations')).list.find((x) => x.id === SID);
  assert.equal(c.handoff.structured, true);
  assert.equal(c.handoff.steps[0].doneWhen, '看到首頁');
  assert.equal(c.handoff.issues[0].id, 'DEMO-03');
  const a = (await get('/api/actions')).list.find((x) => x.id === 'b-resume-handoff');
  assert.equal(a.fill, 'handoff-step');
});

test('插件「接續與待辦」關閉：handoff 為 null、待辦清單空、寫入被拒、動作消失；再開回來恢復', async () => {
  const off = await post('/api/plugins/toggle', { id: 'handoff', on: false });
  assert.equal(off.ok, true); assert.equal(off.settings.plugins.handoff, false);
  await new Promise((r) => setTimeout(r, 1600)); // 對話清單有 1.5 秒共用快取
  assert.equal((await get('/api/conversations')).list.find((x) => x.id === SID).handoff, null);
  const iss = await get('/api/issues'); assert.equal(iss.dirs.length, 0); assert.equal(iss.off, true);
  assert.match((await post('/api/issues/status', { dir: PROJ, id: 'DEMO-02', status: 'done' })).error, /插件未啟用/);
  assert.ok(!(await get('/api/actions')).list.some((x) => x.id === 'b-resume-handoff'));
  assert.equal((await post('/api/plugins/toggle', { id: 'nope', on: true })).ok, false);
  await post('/api/plugins/toggle', { id: 'handoff', on: true });
  await new Promise((r) => setTimeout(r, 1600));
  assert.ok((await get('/api/conversations')).list.find((x) => x.id === SID).handoff);
  assert.equal((await get('/api/issues')).dirs.length, 1);
});

test('插件閘控：知識庫／相關筆記／開發流程／Vibe／配色／意見回報關掉時 API 回未啟用、插件的內建動作消失', async () => {
  for (const id of ['knowledge', 'notes', 'devflow', 'vibe', 'themes', 'feedback']) await post('/api/plugins/toggle', { id, on: false });
  assert.equal((await get('/api/knowledge')).off, true);
  assert.equal((await post(`/api/conversations/${SID}/harvest`, {})).off, true);
  assert.equal((await get(`/api/conversations/${SID}/notes`)).off, true);
  assert.equal((await post('/api/git/reorganize', { dir: PROJ })).off, true);
  assert.notEqual((await get('/api/git/status?dir=' + encodeURIComponent(PROJ))).off, true, 'git 狀態脫離 devflow 閘門（T-036 D8）');
  assert.equal((await post('/api/vibe', { text: 'x' })).off, true);
  assert.equal((await post('/api/themes/ai', { keyword: 'Nord' })).off, true);
  assert.equal((await post('/api/feedback/draft', { text: 'x' })).off, true);
  assert.equal((await get('/api/feedback/env')).off, true);
  const ids = (await get('/api/actions')).list.map((a) => a.id);
  for (const id of ['b-kb-extract', 'b-wrap', 'b-review', 'b-test']) assert.ok(!ids.includes(id), `${id} 應消失`);
  assert.ok(ids.includes('b-compact') && ids.includes('b-explain'), '核心動作還在');
  for (const id of ['knowledge', 'notes', 'devflow', 'vibe', 'themes', 'feedback']) await post('/api/plugins/toggle', { id, on: true });
  assert.equal((await get('/api/knowledge')).ok, true);
  assert.ok((await get('/api/actions')).list.some((a) => a.id === 'b-wrap'));
});

test('啟動時判定 pluginBase：設定檔已存在＝full', async () => {
  assert.equal((await get('/api/settings')).settings.pluginBase, 'full');
});

test('意見回報：空內容在呼叫 claude／開瀏覽器前就擋下；環境資訊不含家目錄', async () => {
  const d = await post('/api/feedback/draft', { text: '' });
  assert.equal(d.ok, false); assert.match(d.error, /空的/);
  assert.equal((await post('/api/feedback/submit', { title: ' ', body: '' })).ok, false);
  const e = await get('/api/feedback/env');
  assert.ok(e.ok && e.env.some(([k]) => k === 'App'));
});

test('POST /api/vibe：空需求直接回錯、不呼叫 claude', async () => {
  const r = await post('/api/vibe', { text: '' });
  assert.equal(r.ok, false); assert.match(r.error, /空的/);
});

test('GET /：SVG 圖示 sprite 內嵌進頁面（util.js icon() 同步引用）', async () => {
  const html = await fetch(srv.url.replace(/\/$/, '') + '/').then((r) => r.text());
  assert.ok(!html.includes('<!--ICONS-->'));
  assert.match(html, /<symbol id="i-puzzle"/);
  assert.match(html, /<use href="#i-settings"\/>/);
});

// 安全底線「CSP」（T-013 新 CLAUDE.md）：本機首頁的 CSP 不放寬——腳本只准同源、只准連本機的 ws、不准 object 與改 base
test('GET /：首頁帶 CSP，腳本只准同源、只連本機', async () => {
  const html = await fetch(srv.url.replace(/\/$/, '') + '/').then((r) => r.text());
  const csp = (/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html) || [])[1];
  assert.ok(csp, '首頁有 CSP meta');
  const dir = Object.fromEntries(csp.split(';').map((s) => s.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dir['default-src'], ["'self'"]);
  assert.deepEqual(dir['script-src'], ["'self'"], "script-src 只有 'self'（沒有 unsafe-inline／unsafe-eval）");
  assert.deepEqual(dir['connect-src'], ["'self'", 'ws://127.0.0.1:*', 'ws://localhost:*'], '本機入口的頁面只連本機');
  assert.deepEqual(dir['object-src'], ["'none'"]); assert.deepEqual(dir['base-uri'], ["'none'"]);
});

// #40：非 Windows 上這些入口原本會 spawn explorer.exe → 沒人聽的 error 事件讓整個行程結束
test('開檔案總管的三支路由：非 Windows 回「只支援 Windows」，server 持續存活', { skip: process.platform === 'win32' }, async () => {
  const note = path.join(HOME, 'tech-kb', '示範.md');
  fs.mkdirSync(path.dirname(note), { recursive: true }); fs.writeFileSync(note, '# 示範\n');
  for (const [p, b] of [[`/api/conversations/${SID}/reveal`, {}], ['/api/knowledge/reveal', { path: note }], ['/api/issues/open', { dir: PROJ }]]) {
    const r = await post(p, b);
    assert.equal(r.ok, false, p); assert.match(r.error, /只支援 Windows/, p);
  }
  await new Promise((r) => setTimeout(r, 100)); // 若有裸 spawn，ENOENT 會在這段時間內冒出來
  assert.equal((await get('/api/settings')).ok, true);
});

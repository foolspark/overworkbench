// node --test v2/test/spec-rebase-only.test.js — T-027 S4：無漂移時只換基準（POST rebase-only、engine.rebaseOnly）、
// POST drift、只換基準後推播帶新的 drift，以及結果面板落後列的純邏輯（spec-rebase-map.js）。
// 拋棄式 CC_HOME 真的起 v2 server；run.json 直接寫進拋棄式 spec 資料夾，目標專案是暫存 git repo（英文資料夾名），不碰真的專案。
// 假 claude 用 spec-fake-claude.js，FAKE_ARGS_LOG 記每次呼叫：只換基準全程不能叫到它。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-spec-rebaseonly-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_HOME = HOME;
const TMP = path.join(HOME, 'work');
const CALLS = path.join(HOME, 'fake-claude-calls.log');
let srv, get, post, ws, events = [];

before(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  // handoff 開著：syncTicket 真的會寫 ISSUES.md（AC10.2 要看它沒寫）。每筆 run 都先填好 result.issue，GET 時不補寫 ticket
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { spec: true, handoff: true } }));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '20';
  process.env.FAKE_ARGS_LOG = CALLS;
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  get = (p) => fetch(base + p, { headers: H }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  post = (p, b = {}) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${srv.token}`);
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'spec') events.push(m.ev); };
  await new Promise((r) => { ws.onopen = r; });
});
function rmTree(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) { for (const n of fs.readdirSync(p)) rmTree(path.join(p, n)); try { fs.rmdirSync(p); } catch { /* */ } }
  else { try { fs.chmodSync(p, 0o666); fs.unlinkSync(p); } catch { /* */ } }
}
after(() => { try { ws?.close(); } catch { /* */ } srv?.shutdown(); delete process.env.FAKE_ARGS_LOG; rmTree(HOME); });

const claudeCalls = () => { try { return fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

// ── 暫存 git repo 與直接寫入的 run ──
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const put = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const TEN = Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join('\n') + '\n';
function repo(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  put(dir, 'src/a.js', TEN); put(dir, 'other/x.txt', 'x\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, rel, text, msg = `c ${rel}`) => { put(dir, rel, text); git(dir, 'add', '-A', '--', rel); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD'); };
const headOf = (dir) => git(dir, 'rev-parse', 'HEAD');
const short = (dir, h) => git(dir, 'rev-parse', '--short', h);
const specOut = () => ({ title: 'x', requirements: [{ id: 'R1', text: 'x' }], acceptance: [], baseline: [], impactMap: [{ req: 'R1', where: 'src/a.js', contact: 'c', risk: '低', evidence: 'e' }] });

const MANUAL = '人手動加的一段話：這裡不能被改到。';
// renderSpec 產出的樣子（檔頭兩處 hash、需求、定案審查、相關測試，最後可選的變更紀錄段）；手動加的段落在中間
function specText(ticketId, h7, { log = null } = {}) {
  const L = [
    `# SPEC ${ticketId} ${log ? 'v1.1' : 'v1'}：x`, '',
    `> 凍結：2026-12-10｜負責人：foolspark｜基準 commit：\`${h7}\`｜模式：全自動`,
    `> 程式碼才是現況，這份只記「要做什麼、為什麼、誰決定的」。下次分析同一塊時先跑 \`git log ${h7}..HEAD -- src/a.js\`，撈出中間沒走流程的改動。`,
    '', '## 需求', '- **R1** x', '', MANUAL,
    '', '## 定案審查', '**結論：可以只靠這份 spec 開工。** 審查全部通過。', '',
    '- ✅ （程式檢查）編號格式正確、不重複',
    '', '## 相關測試', '- `src/a.js`：測 a',
  ];
  if (log) L.push('', '## 變更紀錄', ...log);
  return L.join('\n') + '\n';
}
let seq = 0;
// spec 檔放在 repo 外（不影響 commit 計數）
function writeRun(dir, base, { v11 = false, extra = {} } = {}) {
  const id = `202612140000-s4${String(++seq).padStart(4, '0')}`;
  const ticketId = `T-${String(600 + seq).padStart(3, '0')}`;
  const file = path.join(TMP, 'specs', `${ticketId}_x.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const log = v11 ? ['- v1 2026-12-10 初版（需求規格；模式：全自動；模型：opus）', '- v1.1 2026-12-11 調整：AC1.1 改成 60 秒（無新決策）'] : null;
  const markdown = specText(ticketId, short(dir, base), { log });
  fs.writeFileSync(file, markdown);
  const run = {
    id, createdAt: `2026-12-14T00:00:${String(seq % 60).padStart(2, '0')}.000Z`, updatedAt: '2026-12-14T01:00:00.000Z', status: 'done', waiting: null,
    input: { raw: '原始需求文字', project: dir, ticketId, mode: 'auto', model: 'opus' },
    steps: { classify: { status: 'done', out: { title: `標題 ${seq}` } }, spec: { status: 'done', out: specOut(), markdown, log: [] } },
    decisions: [],
    result: { file, version: v11 ? 'v1.1' : 'v1', date: v11 ? '2026-12-11' : '2026-12-10', head: base, issue: { skipped: 'test' } },
    ...(v11 ? { versions: [{ version: 'v1', date: '2026-12-10' }], adjustments: [{ version: 'v1.1', date: '2026-12-11', text: 'AC1.1 改成 60 秒', decisions: [] }] } : {}),
    ...extra,
  };
  saveRun(run);
  return run;
}
const runFile = (id) => path.join(HOME, 'cc-client', 'spec', 'runs', id, 'run.json');
function saveRun(run) { fs.mkdirSync(path.dirname(runFile(run.id)), { recursive: true }); fs.writeFileSync(runFile(run.id), JSON.stringify(run, null, 1)); }
const readRun = (id) => JSON.parse(fs.readFileSync(runFile(id), 'utf8'));
const trashFiles = (id) => { try { return fs.readdirSync(path.join(HOME, 'cc-client', 'spec', 'trash')).filter((n) => n.startsWith(id)); } catch { return []; } };
const today = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const listed = async (id) => (await get('/api/spec/runs')).runs.find((r) => r.id === id);
// 原檔 vs 改寫後：把新檔的兩處 hash 換回舊的、拿掉變更紀錄段，剩下要逐字相同
const sectionOf = (text, title) => { const L = text.split('\n'), i = L.indexOf(`## ${title}`); if (i < 0) return null; let j = i + 1; while (j < L.length && !L[j].startsWith('## ')) j++; return L.slice(i + 1, j).filter(Boolean); };
// 拿掉「空行＋## 標題＋內容」，段尾的空行（下一段前或檔尾的換行）留著
const dropSection = (text, title) => {
  const L = text.split('\n'), i = L.indexOf(`## ${title}`); if (i < 0) return text;
  let j = i + 1; while (j < L.length && !L[j].startsWith('## ')) j++;
  let k = j - 1; while (k > i && L[k] === '') k--;
  L.splice(i - 1, k - i + 2); return L.join('\n');
};
async function waitPush(id, pred = () => true) {
  for (let i = 0; i < 150; i++) { const ev = events.find((e) => e.type === 'run' && e.run.id === id && pred(e)); if (ev) return ev; await new Promise((r) => setTimeout(r, 20)); }
  return null;
}
const routesMod = () => import('../../features/spec/server/spec.js');
const mapMod = () => import('../web/js/spec-rebase-map.js');

// B5（overwrite 進 trash）、B13（調整升版才 syncTicket）由既有 spec-api.test.js／spec-gapsync.test.js 鎖住；這裡的 AC10.1、AC10.2 再看只換基準這條路

// ── AC10：只換基準 ─────────────────────────────────────────────
test('AC10.1 無漂移時只換基準不升版且其他內容不動', async () => {
  const dir = repo('ac101');
  const A = headOf(dir), A7 = short(dir, A);
  const run = writeRun(dir, A, { v11: true });
  const before = fs.readFileSync(run.result.file, 'utf8');
  const calls = claudeCalls();
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.ok, true, res.error);
  assert.equal(claudeCalls(), calls, '假 claude 呼叫次數 0');
  const text = fs.readFileSync(run.result.file, 'utf8');
  assert.ok(text.includes(`基準 commit：\`${A7}\``) && A.startsWith(A7));
  assert.ok(text.includes(`git log ${A7}..HEAD`));
  const saved = readRun(run.id);
  assert.equal(saved.result.head, A);
  assert.equal(saved.result.version, 'v1.1');
  const last = saved.adjustments.at(-1);
  assert.equal(saved.adjustments.length, 2);
  assert.deepEqual({ kind: last.kind, rebaseOnly: last.rebaseOnly, version: last.version, from: last.from, to: last.to, decisions: last.decisions }, { kind: '重審', rebaseOnly: true, version: 'v1.1', from: A, to: A, decisions: [] });
  assert.deepEqual(sectionOf(text, '變更紀錄'), [
    '- v1 2026-12-10 初版（需求規格；模式：全自動；模型：opus）', '- v1.1 2026-12-11 調整：AC1.1 改成 60 秒（無新決策）',
    `- v1.1 ${today()} 重審：自 ${A.slice(0, 7)}..${A.slice(0, 7)}，無漂移`,
  ]);
  assert.ok(text.includes(MANUAL), '手動加的那段還在');
  assert.equal(dropSection(text, '變更紀錄'), dropSection(before, '變更紀錄'), '檔頭與變更紀錄以外逐字相同');
  assert.equal(trashFiles(run.id).length, 1, 'trash 有舊檔');
  assert.equal(fs.readFileSync(path.join(HOME, 'cc-client', 'spec', 'trash', trashFiles(run.id)[0]), 'utf8'), before);
});

test('AC10.2 只換基準不同步 ISSUES 版本', async () => {
  const { upsertSpecTicket } = await import('../core/issues.js');
  const dir = repo('ac102');
  const run = writeRun(dir, headOf(dir), { v11: true });
  const r = await upsertSpecTicket(dir, { id: run.input.ticketId, title: 'x', spec: 'docs/specs/x.md', acCount: 0 });
  run.result.issue = { id: r.id, created: true, file: r.file }; // 還沒同步過 v1.1：這時推播會觸發 syncTicket 的話，版本欄就會被寫
  saveRun(run);
  const issues0 = fs.readFileSync(path.join(dir, 'ISSUES.md'), 'utf8');
  events = [];
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.ok, true, res.error);
  assert.ok(await waitPush(run.id), '有推播');
  await new Promise((x) => setTimeout(x, 300));
  assert.equal(fs.readFileSync(path.join(dir, 'ISSUES.md'), 'utf8'), issues0, 'ISSUES.md 沒變');
  assert.equal(readRun(run.id).result.issue.version, undefined, 'syncTicket 沒有寫入');
});

test('AC10.3 不能重審時只換基準回 409', async () => {
  const dir = repo('ac103');
  const run = writeRun(dir, headOf(dir), { extra: { dev: { at: '2026-12-14T00:00:00.000Z' } } });
  const f0 = fs.readFileSync(run.result.file, 'utf8'), j0 = fs.readFileSync(runFile(run.id), 'utf8');
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.status, 409);
  assert.equal(res.error, '開發中');
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0);
});

test('AC10.4 影響路徑有 commit 時不能只換基準', async () => {
  const dir = repo('ac104');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN + 'x\n');
  const run = writeRun(dir, A);
  const f0 = fs.readFileSync(run.result.file, 'utf8'), j0 = fs.readFileSync(runFile(run.id), 'utf8');
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.status, 409);
  assert.equal(res.error, '影響路徑有 1 筆 commit，需要 AI 判讀');
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0);
});

test('AC10.5 只換基準的守門與檔頭格式檢查', async () => {
  const { specLogging } = await routesMod();
  const dir = repo('ac105');
  const A = headOf(dir);
  const same = (run, f0, j0) => { assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0); assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0); };
  const snap = (run) => [fs.readFileSync(run.result.file, 'utf8'), fs.readFileSync(runFile(run.id), 'utf8')];
  // (a) 調整進行中
  const a = writeRun(dir, A, { extra: { adjusting: { n: 1, text: 'x', base: {} } } });
  let s = snap(a), res = await post(`/api/spec/runs/${a.id}/rebase-only`);
  assert.equal(res.status, 409); same(a, ...s);
  // (b) 判讀中
  const b = writeRun(dir, A, { extra: { rebase: { status: 'running', token: 't', from: A, to: A, at: '2026-12-14T00:00:00.000Z', judge: null } } });
  s = snap(b); res = await post(`/api/spec/runs/${b.id}/rebase-only`);
  assert.equal(res.status, 409); assert.equal(res.error, '判讀中'); same(b, ...s);
  // (c) ISSUES.md 正在 logging
  const c = writeRun(dir, A);
  s = snap(c); specLogging.add(c.id);
  try { res = await post(`/api/spec/runs/${c.id}/rebase-only`); } finally { specLogging.delete(c.id); }
  assert.equal(res.status, 409); same(c, ...s);
  // (d) 檔頭找不到基準 commit 那一行（result.head 還在，偵測照樣成功）
  const d = writeRun(dir, A);
  fs.writeFileSync(d.result.file, fs.readFileSync(d.result.file, 'utf8').replace(/基準 commit：`[0-9a-f]+`/, '基準：（被手動刪掉）'));
  s = snap(d); res = await post(`/api/spec/runs/${d.id}/rebase-only`);
  assert.equal(res.status, 409); assert.equal(res.error, '檔頭格式無法改寫'); same(d, ...s);
});

test('AC3.4 rebase-only：基準不在目前分支上時回 409', async () => {
  const dir = repo('ac34');
  git(dir, 'checkout', '-q', '-b', 'side');
  const X = commit(dir, 'other/x.txt', 'side\n', 'side');
  git(dir, 'checkout', '-q', '-');
  commit(dir, 'other/x.txt', 'main\n', 'main');
  const run = writeRun(dir, X);
  const f0 = fs.readFileSync(run.result.file, 'utf8'), j0 = fs.readFileSync(runFile(run.id), 'utf8');
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.status, 409);
  assert.equal(res.error, '基準不在目前分支上');
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0);
});

// ── AC11.2：影響路徑 0、全部 >0 時選「只換基準」──────────────────
test('AC11.2 選只換基準沿用無漂移路徑並補變更紀錄段', async () => {
  const dir = repo('ac112');
  const A = headOf(dir);
  for (let i = 1; i <= 4; i++) commit(dir, 'other/x.txt', `x${i}\n`, `chore: other ${i}`);
  const C = headOf(dir), C7 = short(dir, C), A7 = short(dir, A);
  const run = writeRun(dir, A);
  const before = fs.readFileSync(run.result.file, 'utf8');
  assert.equal(sectionOf(before, '變更紀錄'), null, '原檔沒有變更紀錄段');
  const s = await listed(run.id);
  assert.equal(s.drift.paths, 0); assert.equal(s.drift.all, 4);
  const calls = claudeCalls();
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.ok, true, res.error);
  assert.equal(claudeCalls(), calls, '假 claude 呼叫次數 0');
  const text = fs.readFileSync(run.result.file, 'utf8');
  assert.ok(text.includes(`基準 commit：\`${C7}\``) && C.startsWith(C7));
  assert.ok(text.includes(`git log ${C7}..HEAD`));
  const saved = readRun(run.id);
  assert.equal(saved.result.head, C);
  assert.equal(saved.result.version, 'v1');
  const last = saved.adjustments.at(-1);
  assert.deepEqual({ kind: last.kind, rebaseOnly: last.rebaseOnly, version: last.version, from: last.from, to: last.to }, { kind: '重審', rebaseOnly: true, version: 'v1', from: A, to: C });
  assert.deepEqual(sectionOf(text, '變更紀錄'), ['- v1 2026-12-10 初版（需求規格；模式：全自動；模型：opus）', `- v1 ${today()} 重審：自 ${A.slice(0, 7)}..${C.slice(0, 7)}，無漂移`]);
  // 新段插在「相關測試」（renderSpec 順序中變更紀錄的前一段）的結尾＝檔尾
  assert.ok(text.indexOf('## 變更紀錄') > text.indexOf('## 相關測試'));
  const back = dropSection(text, '變更紀錄').split(C7).join(A7);
  assert.equal(back, before, '除了檔頭兩處 hash 和新插入的這一段，其他逐字相同');
});

test('AC16.4 沒有 versions 時仍輸出初版行', async () => {
  const dir = repo('ac164');
  const A = headOf(dir);
  const run = writeRun(dir, A);
  assert.equal(readRun(run.id).versions, undefined);
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.ok, true, res.error);
  const log = sectionOf(fs.readFileSync(run.result.file, 'utf8'), '變更紀錄');
  assert.equal(log[0], '- v1 2026-12-10 初版（需求規格；模式：全自動；模型：opus）', '第一行是 v1 初版行（日期是 run.result.date）');
  assert.equal(log[1], `- v1 ${today()} 重審：自 ${A.slice(0, 7)}..${A.slice(0, 7)}，無漂移`);
  assert.equal(readRun(run.id).versions, undefined, 'run.json 仍然沒有 versions');
});

test('R22 只換基準開始時清掉 run.rebase', async () => {
  const dir = repo('r22');
  const A = headOf(dir);
  const run = writeRun(dir, A, { extra: { rebase: { status: 'cancelled', token: 't', from: A, to: A, judge: null } } });
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.ok, true, res.error);
  assert.equal(readRun(run.id).rebase, undefined);
});

// ── AC7.6：只換基準後推播帶新的 drift ─────────────────────────────
test('AC7.6 只換基準後推播帶新的落後欄位', async () => {
  const dir = repo('ac76');
  const A = headOf(dir);
  for (let i = 1; i <= 4; i++) commit(dir, 'other/x.txt', `y${i}\n`);
  const run = writeRun(dir, A);
  const s = await listed(run.id);
  assert.deepEqual([s.drift.paths, s.drift.all], [0, 4]);
  events = [];
  assert.equal((await post(`/api/spec/runs/${run.id}/rebase-only`)).ok, true);
  const ev = await waitPush(run.id, (e) => e.drift && e.run.adjustments?.length);
  assert.ok(ev, '推播的摘要帶 drift');
  assert.equal(ev.drift.all, 0);
  assert.equal(ev.drift.paths, 0);
  // 前端：推播帶 drift 就直接換掉列表裡的 drift（不用重新整理）
  const { mergeSummary } = await import('../web/js/spec-list-map.js');
  assert.equal(mergeSummary(s, { id: run.id, status: 'done', dev: null, drift: ev.drift }).drift.all, 0);
});

// ── AC19.2：落後 0 時 HEAD 前進也不自動換基準 ────────────────────────
test('AC19.2 落後 0 時 HEAD 前進也不自動換基準', async () => {
  const dir = repo('ac192');
  const A = headOf(dir);
  const run = writeRun(dir, A);
  const other = writeRun(dir, A);
  const f0 = fs.readFileSync(run.result.file, 'utf8'), j0 = readRun(run.id);
  const calls = claudeCalls();
  assert.deepEqual([(await listed(run.id)).drift.paths, (await listed(run.id)).drift.all], [0, 0]);
  commit(dir, 'other/x.txt', 'z1\n'); commit(dir, 'other/x.txt', 'z2\n');
  events = [];
  for (let i = 0; i < 3; i++) {
    const s = await listed(run.id);
    assert.deepEqual([s.drift.paths, s.drift.all], [0, 2]);
    if (i === 1) { assert.equal((await post(`/api/spec/runs/${other.id}/dev`)).ok, true); assert.ok(await waitPush(other.id), '期間有 ws 推播'); }
  }
  await new Promise((x) => setTimeout(x, 200));
  const j1 = readRun(run.id);
  assert.equal(j1.result.head, j0.result.head);
  assert.deepEqual(j1.adjustments, j0.adjustments);
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0, '檔頭基準 commit 與 spec 檔都沒變');
  assert.equal(claudeCalls(), calls, '假 claude 呼叫次數 0');
});

// ── POST drift（R18：不寫 run.json）─────────────────────────────────
test('R18 drift 回偵測結果與能否重審且不寫 run.json', async () => {
  const dir = repo('drift');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN + 'x\n'); commit(dir, 'other/x.txt', 'q\n');
  const run = writeRun(dir, A);
  const j0 = fs.readFileSync(runFile(run.id), 'utf8');
  const res = await post(`/api/spec/runs/${run.id}/drift`);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.detect.ok, true);
  assert.equal(res.detect.paths.count, 1);
  assert.equal(res.detect.all.count, 2);
  assert.deepEqual(res.canRebase, { ok: true, reason: '' });
  assert.equal(res.sinceJudge, null, '沒有 done 的判讀時是 null');
  assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0);
  // 判讀 done：sinceJudge＝rebase.to..HEAD 的筆數
  const T = headOf(dir);
  const done = writeRun(dir, A, { extra: { rebase: { status: 'done', token: 't', from: A, to: T, judge: { items: [], overturned: [], conflicts: [] } } } });
  commit(dir, 'other/x.txt', 'r\n'); commit(dir, 'other/x.txt', 's\n');
  assert.equal((await post(`/api/spec/runs/${done.id}/drift`)).sinceJudge, 2);
});

test('GAP 非 git 專案的列表 drift 與 rebase-only 原因寫「非 git 專案」', async () => {
  const dir = path.join(TMP, 'plain-nogit');
  fs.mkdirSync(dir, { recursive: true });
  const id = `202612140000-s4${String(++seq).padStart(4, '0')}`, ticketId = `T-${600 + seq}`;
  const file = path.join(TMP, 'specs', `${ticketId}_x.md`);
  fs.writeFileSync(file, `# SPEC ${ticketId} v1：x\n\n> 凍結：2026-12-10｜負責人：—｜基準 commit：非 git 專案｜模式：全自動\n`);
  saveRun({ id, createdAt: '2026-12-14T00:00:00.000Z', status: 'done', waiting: null, input: { raw: 'x', project: dir, ticketId, mode: 'auto' }, steps: { classify: { status: 'done', out: { title: 't' } }, spec: { status: 'done', out: specOut(), markdown: '', log: [] } }, decisions: [], result: { file, version: 'v1', date: '2026-12-10', issue: { skipped: 'test' } } });
  const s = await listed(id);
  assert.equal(s.drift.canRebase, false);
  assert.equal(s.drift.reason, '非 git 專案');
  const res = await post(`/api/spec/runs/${id}/rebase-only`);
  assert.equal(res.status, 409);
  assert.equal(res.error, '非 git 專案');
});

// ── AC9：結果面板的落後列（純邏輯）───────────────────────────────
test('AC9.1 結果面板顯示落後列與重審按鈕', async () => {
  const { rebaseRow, rebaseRowHtml } = await mapMod();
  const drift = { base: 'abc1234', paths: 2, all: 5, canRebase: true, reason: '' };
  const row = rebaseRow(drift);
  assert.equal(row.text, '基準落後 2 筆（全部 5 筆）');
  assert.equal(row.disabled, false);
  assert.equal(row.action, 'judge');
  const html = rebaseRowHtml(drift);
  assert.ok(html.includes('基準落後 2 筆（全部 5 筆）'));
  const btn = html.match(/<button id="o-rebase"[^>]*>([^<]*)<\/button>/);
  assert.ok(btn, html);
  assert.equal(btn[1], '重審這份 spec');
  assert.ok(!/disabled/.test(btn[0]), '可以按');
  // 影響路徑 0、全部 >0 → 讓人選；兩個都是 0 → 直接只換基準
  assert.equal(rebaseRow({ ...drift, paths: 0, all: 4 }).action, 'choose');
  assert.equal(rebaseRow({ ...drift, paths: 0, all: 0 }).action, 'only');
  const choice = rebaseRowHtml({ ...drift, paths: 0, all: 4 }, { choosing: true });
  assert.ok(/<button id="o-rebase-only"[^>]*>只換基準<\/button>/.test(choice) && /<button id="o-rebase-judge"[^>]*>仍要 AI 判讀<\/button>/.test(choice), choice);
});

test('AC9.2 不能重審時按鈕停用並寫原因', async () => {
  const { rebaseRow, rebaseRowHtml } = await mapMod();
  for (const [drift, reason] of [
    [{ base: 'abc1234', paths: 2, all: 5, canRebase: false, reason: '開發中' }, '開發中'],
    [{ base: null, paths: null, all: null, canRebase: false, reason: '非 git 專案' }, '非 git 專案'],
  ]) {
    const row = rebaseRow(drift);
    assert.equal(row.disabled, true);
    assert.equal(row.reason, reason);
    const html = rebaseRowHtml(drift);
    assert.match(html, /<button id="o-rebase"[^>]*disabled[^>]*>重審這份 spec<\/button>/);
    assert.ok(html.includes(reason), `寫出原因：${reason}`);
  }
  // 沒有 drift（還沒取得）也停用、不能按
  assert.equal(rebaseRow(undefined).disabled, true);
  // 原因文字會跳脫
  assert.ok(!rebaseRowHtml({ canRebase: false, reason: '<x>' }).includes('<x>'));
});

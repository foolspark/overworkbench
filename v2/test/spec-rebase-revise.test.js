// node --test v2/test/spec-rebase-revise.test.js — T-027 S6：照判讀修訂（POST rebase-revise、engine.rebaseRevise）、判讀摘要、
// 調整提示詞的判讀段落（只在 kind==='重審' 時附加，一般調整的輸出用快照鎖住）、adjustments 的 kind、一般調整／寫回讓舊判讀失效。
// 拋棄式 CC_HOME 真的起 v2 server；目標專案是暫存 git repo（英文資料夾名），不碰真的專案。
// 會跑第 3–5 步的案例用 POST /api/spec/runs（全自動、假 claude）先跑出一份真的 done run，再把 run.rebase 寫成判讀完成；
// 只測守門的案例直接寫 run.json。假 claude 用 spec-fake-claude.js，FAKE_PROMPT_LOG 記提示詞。
// 快照：SNAP_UPDATE=1 時重寫 spec-rebase-revise.snap.json（只在改動前的程式上產生一次，之後一律比對）
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-spec-revise-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_HOME = HOME;
const TMP = path.join(HOME, 'work');
const PROMPTS = path.join(HOME, 'fake-claude-prompts.log');
const SNAP = path.join(HERE, 'spec-rebase-revise.snap.json');
let srv, get, post;

before(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  // handoff 開著：spec 寫出後 logTicket 在目標專案的 ISSUES.md 記一行，調整升版後 syncTicket 同步版本欄（B13）
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { spec: true, handoff: true } }));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  process.env.FAKE_EASY = '1';
  process.env.FAKE_PROMPT_LOG = PROMPTS;
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  get = (p) => fetch(base + p, { headers: H }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  post = (p, b = {}) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
});
// 逐檔 unlink 再 rmdir：Node 25 的 rmSync 遇到中文檔名（docs/specs 底下的 spec 檔）會靜默失敗
function rmTree(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) { for (const n of fs.readdirSync(p)) rmTree(path.join(p, n)); try { fs.rmdirSync(p); } catch { /* */ } }
  else { try { fs.chmodSync(p, 0o666); fs.unlinkSync(p); } catch { /* */ } }
}
after(() => {
  srv?.shutdown();
  for (const k of ['FAKE_PROMPT_LOG', 'FAKE_EASY']) delete process.env[k];
  setTimeout(() => rmTree(HOME), 300).unref?.();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const routesMod = () => import('../../features/spec/server/spec.js');
const mapMod = () => import('../web/js/spec-rebase-map.js');
const engineOf = async () => (await routesMod()).specEngineRef.engine;

// ── 暫存 git repo ──
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const put = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
function repo(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  put(dir, 'src/a.js', 'export const a = 1;\n'); put(dir, 'other/x.txt', 'x\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, rel, text = `${Date.now()}-${Math.random()}\n`, msg = `c ${rel}`) => { put(dir, rel, text); git(dir, 'add', '-A', '--', rel); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD'); };
const headOf = (dir) => git(dir, 'rev-parse', 'HEAD');
const headerHash = (md) => (String(md).match(/基準 commit：`([0-9a-f]+)`/) || [])[1];
const logHash = (md) => (String(md).match(/`git log ([0-9a-f]+)\.\.HEAD/) || [])[1];
const changelog = (md) => { const L = String(md).split('\n'), i = L.indexOf('## 變更紀錄'); if (i < 0) return []; let j = i + 1; while (j < L.length && !L[j].startsWith('## ')) j++; return L.slice(i + 1, j).filter(Boolean); };
const today = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

const runFile = (id) => path.join(HOME, 'cc-client', 'spec', 'runs', id, 'run.json');
const readRun = (id) => JSON.parse(fs.readFileSync(runFile(id), 'utf8'));
function saveRun(run) { fs.mkdirSync(path.dirname(runFile(run.id)), { recursive: true }); fs.writeFileSync(runFile(run.id), JSON.stringify(run, null, 1)); }

// 等到 run 不在跑、引擎沒佔著、ISSUES.md 已寫完（result.issue 有值）
async function settle(id, { issue = true, ms = 30000 } = {}) {
  const engine = await engineOf(), { specLogging } = await routesMod();
  for (let t = 0; t < ms; t += 30) {
    const r = readRun(id);
    if (r.status !== 'running' && !engine.active.has(id) && !specLogging.has(id) && (!issue || r.status !== 'done' || r.result?.issue)) return r;
    await sleep(30);
  }
  throw new Error('等太久：' + id);
}
// 全自動跑出一份真的 done run（假 claude 跑完五步）
async function doneRun(dir, ticketId) {
  const res = await post('/api/spec/runs', { raw: '匯出報表很慢，有時候還會失敗。', project: dir, ticketId, mode: 'auto', model: 'haiku' });
  assert.equal(res.ok, true, res.error);
  const r = await settle(res.run.id);
  assert.equal(r.status, 'done', r.error);
  return r;
}
// 把 run.rebase 寫成判讀完成（判讀本身是 S5 的範圍，這裡直接給結果）
function judged(id, { from, to, items, overturned = [], conflicts = [], ratio = 0.25, suggest = 'revise', status = 'done', extra = {} }) {
  const r = readRun(id);
  r.rebase = { status, token: `t-${id}`, from, to, detect: { ok: true, reason: '', base: from, head: to }, judge: { items, overturned, conflicts }, ratio, suggest, error: null, at: new Date().toISOString(), ...extra };
  saveRun(r);
  return r;
}
const acIdsOf = (run) => run.steps.spec.out.acceptance.map((a) => a.id);
const NEED = '匯出逾時的閘道設定已經改成 60 秒，AC 的秒數要跟著改';
const itemsOf = (run, need = 1) => acIdsOf(run).map((id, i) => ({ id, verdict: i < need ? '需改' : '不受影響', commits: [], reason: i < need ? NEED : '沒有相關改動' }));

// 只測守門的 run：直接寫 run.json（五步都標 done）
let seq = 0;
function writeRun(dir, base, { extra = {} } = {}) {
  const id = `202612140000-s6${String(++seq).padStart(4, '0')}`;
  const ticketId = `T-${String(800 + seq).padStart(3, '0')}`;
  const file = path.join(TMP, 'specs', `${ticketId}_x.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const h7 = base.slice(0, 7);
  const markdown = [`# SPEC ${ticketId} v1：x`, '', `> 凍結：2026-12-10｜負責人：foolspark｜基準 commit：\`${h7}\`｜模式：全自動`,
    `> 程式碼才是現況。下次分析同一塊時先跑 \`git log ${h7}..HEAD -- src/a.js\`，撈出中間沒走流程的改動。`, '', '## 需求', '- **R1** x', ''].join('\n');
  fs.writeFileSync(file, markdown);
  const DONE = (out) => ({ status: 'done', log: [], ...(out ? { out } : {}) });
  const run = {
    id, createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T01:00:00.000Z', status: 'done', waiting: null, error: null,
    input: { raw: '原始需求文字', project: dir, ticketId, mode: 'auto', model: 'opus' },
    steps: { classify: DONE({ title: 'x' }), scan: DONE({ how: [], whyRecord: [], conflicts: [] }), ask: DONE(), plan: DONE(),
      spec: { ...DONE({ title: 'x', requirements: [{ id: 'R1', text: 'x' }], acceptance: [{ id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: 't', test: 'AC1.1 t' }], baseline: [], impactMap: [{ req: 'R1', where: 'src/a.js', contact: 'c', risk: '低', evidence: 'e' }] }), markdown } },
    questions: [], decisions: [],
    result: { file, version: 'v1', date: '2026-12-10', head: base, issue: { skipped: 'test' } },
    ...extra,
  };
  saveRun(run);
  return run;
}
const ITEM = [{ id: 'AC1.1', verdict: '需改', commits: [], reason: 'x' }];

// ════ AC15.2：一般調整的提示詞快照（改動前產生、寫死）════
// 固定的 run：沒有 rebase 的一般調整（第 1 次調整），schema 與版號表用固定的小物件，避免別處改 schema 讓快照失效
const SCHEMA = { type: 'object', properties: { x: { type: 'string' } } };
function adjustFixture() {
  const spec = { title: '匯出', summary: '分批匯出', requirements: [{ id: 'R1', text: '匯出不逾時' }], acceptance: [{ id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: 't', test: 'AC1.1 t' }] };
  return {
    input: { raw: '匯出報表很慢，有時候還會失敗。', source: { who: '企劃', when: '12-14', channel: '聊天' }, ticketId: 'T-900', mode: 'gate' },
    notes: ['使用者補充一句'],
    steps: { classify: { out: {} }, scan: { out: {} }, ask: { rerunNotes: ['問題少一點'] }, plan: { rerunNotes: ['大綱短一點'] }, spec: {} },
    decisions: [{ id: 'D1', q: 'Q1', question: '要不要背景處理？', choice: 'B', text: '背景處理', by: '我', basis: '回答' }],
    adjusting: { n: 1, text: '把 AC1.1 的逾時改成 60 秒', date: '2026-12-14', base: { steps: { spec: { out: spec, markdown: '# SPEC T-900 v1：匯出\n\n## 需求\n- **R1** 匯出不逾時\n' } }, decisions: [] } },
  };
}
const VT = { head: 'abc1234', versions: [{ file: 'package.json', version: '0.16.1', name: 'x' }] };

test('AC15.2 一般調整提示詞不受重審影響', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const now = { ask: P.adjustAskPrompt(adjustFixture(), SCHEMA), plan: P.adjustPlanPrompt(adjustFixture(), SCHEMA, VT) };
  if (process.env.SNAP_UPDATE === '1') fs.writeFileSync(SNAP, JSON.stringify(now, null, 1) + '\n');
  const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  assert.equal(now.ask, snap.ask, 'adjustAskPrompt 和改動前的快照逐字相同');
  assert.equal(now.plan, snap.plan, 'adjustPlanPrompt 和改動前的快照逐字相同');
  // 同一份 run 帶著判讀完成的 run.rebase，但這次是一般調整（kind 不是重審）：輸出照樣逐字不變
  const withRebase = () => ({ ...adjustFixture(), rebase: { status: 'done', from: 'a'.repeat(40), to: 'b'.repeat(40), judge: { items: ITEM, overturned: [], conflicts: [] } } });
  assert.equal(P.adjustAskPrompt(withRebase(), SCHEMA), snap.ask);
  assert.equal(P.adjustPlanPrompt(withRebase(), SCHEMA, VT), snap.plan);
  // 重審（kind==='重審'）才多出判讀段落，而且是附在原本內容之中、不改動其他段
  const rb = withRebase();
  rb.adjusting = { ...rb.adjusting, kind: '重審', rebase: { from: 'a'.repeat(40), to: 'b'.repeat(40) } };
  const ask = P.adjustAskPrompt(rb, SCHEMA), plan = P.adjustPlanPrompt(rb, SCHEMA, VT);
  assert.notEqual(ask, snap.ask); assert.notEqual(plan, snap.plan);
  for (const p of [ask, plan]) { assert.match(p, /重審判讀/); assert.ok(p.includes('aaaaaaa..bbbbbbb'), '寫出判讀範圍'); }
});

// ════ B6 特性與 R16：一般調整／寫回的變更紀錄輸出照舊，紀錄多記 kind ════
test('B6 特性：一般調整與寫回寫出的變更紀錄照舊是「調整：」', async () => {
  const dir = repo('b6');
  const r0 = await doneRun(dir, 'T-961');
  assert.equal((await post(`/api/spec/runs/${r0.id}/adjust`, { text: '把 AC2.1 的時間改成 60 秒' })).ok, true);
  const a = await settle(r0.id);
  assert.equal(a.result.version, 'v1.1', a.error);
  const engine = await engineOf();
  const w = await engine.writeback(r0.id, [{ gap: 'GAP-1', question: 'GAP-1〔切片 S1〕通知寄給誰？', choice: 'B', text: '主管' }]);
  await settle(r0.id);
  const cl = changelog(fs.readFileSync(w.result.file, 'utf8'));
  assert.match(cl[1], new RegExp(`^- v1\\.1 ${today()} 調整：把 AC2\\.1 的時間改成 60 秒（(新決策 D\\d+(–D\\d+)?|無新決策)）$`));
  assert.match(cl[2], new RegExp(`^- v1\\.2 ${today()} 調整：寫回待辦回覆：GAP-1（新決策 D\\d+）$`));
});

test('R16 一般調整與寫回的紀錄帶 kind', async () => {
  const dir = repo('r16');
  const r0 = await doneRun(dir, 'T-962');
  assert.equal((await post(`/api/spec/runs/${r0.id}/adjust`, { text: '把 AC2.1 的時間改成 60 秒' })).ok, true);
  await settle(r0.id);
  const engine = await engineOf();
  await engine.writeback(r0.id, [{ gap: 'GAP-1', question: 'GAP-1〔切片 S1〕通知寄給誰？', choice: 'B', text: '主管' }]);
  const r = await settle(r0.id);
  assert.deepEqual(r.adjustments.map((x) => [x.version, x.kind]), [['v1.1', '調整'], ['v1.2', '寫回']]);
});

test('R22 寫回開始時刪掉 run.rebase', async () => {
  const dir = repo('r22wb');
  const r0 = await doneRun(dir, 'T-963');
  const A = headOf(dir);
  judged(r0.id, { from: A, to: A, items: itemsOf(r0) });
  const engine = await engineOf();
  const w = await engine.writeback(r0.id, [{ gap: 'GAP-1', question: 'GAP-1〔切片 S1〕通知寄給誰？', choice: 'B', text: '主管' }]);
  assert.equal(w.rebase, undefined);
  assert.equal((await settle(r0.id)).rebase, undefined);
});

// ════ AC15：照判讀修訂 ════
test('AC15.1 照判讀修訂升版並以 rebase.to 為新基準', async () => {
  const dir = repo('ac151');
  const A = headOf(dir);
  const r0 = await doneRun(dir, 'T-951');
  assert.equal(r0.result.head, A);
  const T = commit(dir, 'src/a.js', 'export const a = 2;\n', 'feat: 逾時改 60 秒');
  const items = itemsOf(r0);
  judged(r0.id, { from: A, to: T, items, ratio: 0.25, suggest: 'revise' });
  const U = commit(dir, 'other/x.txt', 'u\n', 'chore: 判讀之後又一筆');
  assert.notEqual(U, T);
  fs.rmSync(PROMPTS, { force: true });
  const res = await post(`/api/spec/runs/${r0.id}/rebase-revise`);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.run.adjusting.kind, '重審');
  assert.deepEqual(res.run.adjusting.rebase, { from: A, to: T });
  const r = await settle(r0.id);
  assert.equal(r.status, 'done', r.error);
  // 第 3 步（依調整出題）與第 4 步（依調整修訂）的提示詞都帶判讀的需改條目
  const ps = lines(PROMPTS);
  const ask = ps.find((x) => x.step === '3' && x.name === '依調整出題')?.prompt || '';
  const plan = ps.find((x) => x.step === '4' && x.name === '依調整修訂')?.prompt || '';
  assert.ok(ask.includes(NEED), '第 3 步提示詞含判讀的需改條目');
  assert.ok(plan.includes(NEED), '第 4 步提示詞含判讀的需改條目');
  // 升 v1.1、新基準是 T（不是判讀之後的 U）
  assert.equal(r.result.version, 'v1.1');
  assert.equal(r.result.head, T);
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(T.startsWith(headerHash(md)), `檔頭 ${headerHash(md)} 是 T`);
  assert.ok(T.startsWith(logHash(md)), 'git log 指令是 T');
  assert.ok(!U.startsWith(headerHash(md)));
  const last = r.adjustments.at(-1);
  assert.equal(last.kind, '重審');
  assert.equal(last.version, 'v1.1');
  assert.equal(last.from, A);
  assert.equal(last.to, T);
  assert.equal(last.ratio, 0.25);
  assert.equal(last.suggest, 'revise');
  assert.equal(last.items, items.length);
  assert.equal(last.overturned, 0);
  assert.ok(changelog(md).some((l) => l.startsWith(`- v1.1 ${today()} 重審：自 ${A.slice(0, 7)}..${T.slice(0, 7)}（`)), changelog(md).join('\n'));
  assert.equal(r.rebase.status, 'applied');
  assert.equal(r.rebase.appliedVersion, 'v1.1');
  assert.deepEqual(r.rebase.judge.items, items, '判讀保留供查看');
  // B13：重審升版後照既有 syncTicket 同步 ISSUES.md 的版本欄
  let line = '';
  for (let i = 0; i < 100 && !/版本：v1\.1/.test(line); i++) { line = fs.readFileSync(path.join(dir, 'ISSUES.md'), 'utf8').split('\n').find((l) => l.includes(' T-951 ')) || ''; await sleep(30); }
  assert.match(line, /｜版本：v1\.1/);
});

test('AC15.3 沒有完成的判讀時不能修訂', async () => {
  const dir = repo('ac153');
  const A = headOf(dir);
  for (const rebase of [undefined, 'error', 'cancelled', 'running']) {
    const run = writeRun(dir, A, { extra: rebase ? { rebase: { status: rebase, token: 't', from: A, to: A, detect: null, judge: null, ratio: null, suggest: null, error: null, at: '2026-12-14T00:00:00.000Z' } } : {} });
    const j0 = fs.readFileSync(runFile(run.id), 'utf8'), f0 = fs.readFileSync(run.result.file, 'utf8');
    const res = await post(`/api/spec/runs/${run.id}/rebase-revise`);
    assert.equal(res.status, 409, `${rebase}：${res.error}`);
    assert.equal(res.ok, false);
    assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0, `${rebase}：run 沒變`);
    assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  }
});

test('AC15.4 判讀後開始開發就不能套用判讀', async () => {
  const dir = repo('ac154');
  const A = headOf(dir);
  const run = writeRun(dir, A);
  judged(run.id, { from: A, to: A, items: ITEM });
  assert.equal((await post(`/api/spec/runs/${run.id}/dev`)).ok, true);
  const j0 = fs.readFileSync(runFile(run.id), 'utf8'), f0 = fs.readFileSync(run.result.file, 'utf8');
  for (const action of ['rebase-revise', 'rebase-rerun']) {
    const res = await post(`/api/spec/runs/${run.id}/${action}`);
    assert.equal(res.status, 409, action);
    assert.equal(res.error, '開發中', action);
  }
  assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0);
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
});

test('AC15.5 同一份判讀只能套用一次', async () => {
  const { rebaseSectionHtml } = await mapMod();
  const dir = repo('ac155');
  const A = headOf(dir);
  const run = writeRun(dir, A, { extra: { versions: [{ version: 'v1', date: '2026-12-10' }], adjustments: [{ kind: '重審', version: 'v1.1', date: '2026-12-14', from: A, to: A, decisions: [], ratio: 0.25, suggest: 'revise', items: 1, overturned: 0 }] } });
  const r1 = readRun(run.id); r1.result.version = 'v1.1'; saveRun(r1);
  judged(run.id, { from: A, to: A, items: ITEM, status: 'applied', extra: { appliedVersion: 'v1.1' } });
  const j0 = fs.readFileSync(runFile(run.id), 'utf8');
  for (const action of ['rebase-revise', 'rebase-rerun']) {
    const res = await post(`/api/spec/runs/${run.id}/${action}`);
    assert.equal(res.status, 409, action);
  }
  const after = readRun(run.id);
  assert.equal(after.result.version, 'v1.1');
  assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0);
  const html = rebaseSectionHtml(after, { canRebase: true, paths: 0, all: 0, base: A.slice(0, 7), reason: '' });
  assert.ok(html.includes('已套用於 v1.1'), html);
  assert.ok(!html.includes('o-rebase-revise') && !html.includes('o-rebase-rerun'), '沒有「照判讀修訂」「整份重跑」按鈕');
  assert.ok(!html.includes('照判讀修訂</button>') && !html.includes('整份重跑</button>'));
});

test('AC15.7 判讀無需改條目時仍可照判讀修訂', async () => {
  const dir = repo('ac157');
  const A = headOf(dir);
  const r0 = await doneRun(dir, 'T-957');
  const T = commit(dir, 'src/a.js', 'export const a = 3;\n', 'refactor: 小改');
  judged(r0.id, { from: A, to: T, items: itemsOf(r0, 0), ratio: 0, suggest: 'revise' });
  const res = await post(`/api/spec/runs/${r0.id}/rebase-revise`);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.run.adjusting.text, `重審：自 ${A.slice(0, 7)}..${T.slice(0, 7)}，判讀無需改條目`);
  assert.equal(res.run.adjusting.kind, '重審');
  const r = await settle(r0.id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.rebase.status, 'applied');
});

test('AC22.8 一般調整讓舊判讀失效', async () => {
  const dir = repo('ac228');
  const A = headOf(dir);
  const r0 = await doneRun(dir, 'T-958');
  const T = commit(dir, 'src/a.js', 'export const a = 4;\n');
  judged(r0.id, { from: A, to: T, items: itemsOf(r0) });
  const adj = await post(`/api/spec/runs/${r0.id}/adjust`, { text: '把 AC2.1 的時間改成 60 秒' });
  assert.equal(adj.ok, true, adj.error);
  assert.equal(adj.run.rebase, undefined, '一般調整開始後 run.rebase 就不存在');
  const r = await settle(r0.id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.rebase, undefined);
  const res = await post(`/api/spec/runs/${r0.id}/rebase-revise`);
  assert.equal(res.status, 409, res.error);
  // 一般調整中途取消：run.rebase 還原成 done
  const before = judged(r0.id, { from: A, to: T, items: itemsOf(r) }).rebase;
  const adj2 = await post(`/api/spec/runs/${r0.id}/adjust`, { text: '再改一次' });
  assert.equal(adj2.ok, true, adj2.error);
  assert.equal(adj2.run.rebase, undefined);
  assert.equal((await post(`/api/spec/runs/${r0.id}/cancel`)).ok, true);
  const c = await settle(r0.id);
  assert.equal(c.status, 'done');
  assert.equal(c.adjusting, null);
  assert.deepEqual(c.rebase, before);
});

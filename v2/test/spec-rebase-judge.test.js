// node --test v2/test/spec-rebase-judge.test.js — T-027 S5：AI 重審判讀（POST rebase-judge／rebase-cancel、engine.rebaseJudge）、
// 判讀提示詞與 schema、hash 正規化、AC 完整性與門檻建議、run.rebase 狀態／token／取消／中斷復原、判讀中 409、判讀報告面板的純邏輯。
// 拋棄式 CC_HOME 真的起 v2 server；run.json 直接寫進拋棄式 spec 資料夾，目標專案是暫存 git repo（英文資料夾名），不碰真的專案。
// 假 claude 用 spec-fake-claude.js（「［步驟 6／重審判讀］」→ judge）；FAKE_ARGS_LOG 記每次呼叫、FAKE_PROMPT_LOG 記提示詞，
// FAKE_DELAY 模擬延遲回應、FAKE_FAIL=6 模擬錯誤回應；晚到回應在引擎層用不理 abort 的假 runClaude 模擬。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-spec-judge-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_HOME = HOME;
const TMP = path.join(HOME, 'work');
const CALLS = path.join(HOME, 'fake-claude-calls.log');
const PROMPTS = path.join(HOME, 'fake-claude-prompts.log');
let srv, get, post, ws, events = [];

before(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { spec: true, handoff: true } }));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '20';
  process.env.FAKE_ARGS_LOG = CALLS;
  process.env.FAKE_PROMPT_LOG = PROMPTS;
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
after(() => {
  try { ws?.close(); } catch { /* */ }
  srv?.shutdown();
  for (const k of ['FAKE_ARGS_LOG', 'FAKE_PROMPT_LOG', 'FAKE_JUDGE', 'FAKE_JUDGE_FILE', 'FAKE_FAIL']) delete process.env[k];
  setTimeout(() => rmTree(HOME), 300).unref?.();
});

const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const judgeCalls = () => lines(CALLS).filter((c) => c.step === '6').length;
const allCalls = () => lines(CALLS).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 環境變數暫時改掉（server 在同一個行程，假 claude spawn 時繼承當下的 process.env）
async function withEnv(env, fn) {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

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
const ACS = ['AC1.1', 'AC1.2', 'AC2.1'];
const specOut = (acs = ACS) => ({
  title: 'x',
  requirements: [{ id: 'R1', text: '匯出不逾時' }, { id: 'R2', text: '匯出更快' }],
  acceptance: acs.map((id) => ({ id, req: `R${id[2]}`, kind: '正向', given: 'g', when: 'w', then: `then-${id}`, test: `${id} t` })),
  baseline: [{ id: 'B1', text: '舊行為', where: 'src/a.js:2', verify: '既有測試' }],
  impactMap: [{ req: 'R1', where: 'src/a.js', contact: '匯出流程', risk: '低', evidence: 'src/a.js:2' }],
});
function specText(ticketId, h7) {
  return [`# SPEC ${ticketId} v1：x`, '', `> 凍結：2026-12-10｜負責人：foolspark｜基準 commit：\`${h7}\`｜模式：全自動`,
    `> 程式碼才是現況。下次分析同一塊時先跑 \`git log ${h7}..HEAD -- src/a.js\`，撈出中間沒走流程的改動。`, '', '## 需求', '- **R1** 匯出不逾時', ''].join('\n');
}
let seq = 0;
const DONE = (out) => ({ status: 'done', log: [], ...(out ? { out } : {}) });
// spec 檔放在 repo 外（不影響 commit 計數）；五步都標 done（之後調整才跑得動）
function writeRun(dir, base, { acs = ACS, mode = 'auto', extra = {} } = {}) {
  const id = `202612140000-s5${String(++seq).padStart(4, '0')}`;
  const ticketId = `T-${String(700 + seq).padStart(3, '0')}`;
  const file = path.join(TMP, 'specs', `${ticketId}_x.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const markdown = specText(ticketId, short(dir, base));
  fs.writeFileSync(file, markdown);
  const run = {
    id, createdAt: `2026-12-14T00:00:${String(seq % 60).padStart(2, '0')}.000Z`, updatedAt: '2026-12-14T01:00:00.000Z', status: 'done', waiting: null, error: null,
    input: { raw: '原始需求文字', project: dir, ticketId, mode, model: 'opus' },
    steps: { classify: DONE({ title: `標題 ${seq}` }), scan: DONE({ how: [], whyRecord: [], conflicts: [] }), ask: DONE(), plan: DONE(), spec: { ...DONE(specOut(acs)), markdown } },
    questions: [], decisions: [{ id: 'D1', q: 'Q1', question: '匯出要不要背景處理？', choice: 'B', text: '背景處理', by: '我' }],
    result: { file, version: 'v1', date: '2026-12-10', head: base, issue: { skipped: 'test' } },
    ...extra,
  };
  saveRun(run);
  return run;
}
const runFile = (id) => path.join(HOME, 'cc-client', 'spec', 'runs', id, 'run.json');
function saveRun(run) { fs.mkdirSync(path.dirname(runFile(run.id)), { recursive: true }); fs.writeFileSync(runFile(run.id), JSON.stringify(run, null, 1)); }
const readRun = (id) => JSON.parse(fs.readFileSync(runFile(id), 'utf8'));
// 影響路徑有 2 筆、全部 3 筆的 run
function drifted(name, opts) {
  const dir = repo(name);
  const A = headOf(dir);
  const c1 = commit(dir, 'src/a.js', TEN + 'x\n', 'feat: 匯出改分批');
  commit(dir, 'other/x.txt', 'y\n', 'chore: 其他');
  const c2 = commit(dir, 'src/a.js', TEN + 'xy\n', 'fix: 匯出逾時');
  return { dir, A, c1, c2, run: writeRun(dir, A, opts) };
}
async function settle(id, ms = 8000) {
  for (let t = 0; t < ms; t += 40) { const r = readRun(id); if (r.rebase && r.rebase.status !== 'running') return r; await sleep(40); }
  return readRun(id);
}
async function waitPush(id, pred = () => true) {
  for (let i = 0; i < 150; i++) { const ev = events.find((e) => e.type === 'run' && e.run.id === id && pred(e)); if (ev) return ev; await sleep(20); }
  return null;
}
// 沒有能跑 spec 的 bg runner：另啟用一個沒有 runner 的假 agent（至少要啟用一個 agent），再關掉 claude；做完還原
async function withoutRunner(fn) {
  const agents = await import('../core/agents/index.js');
  const off = agents.register({ id: 'bgnone5', label: 'No Runner', caps: {}, launch() { throw new Error('不開分頁'); } });
  try {
    assert.equal((await post('/api/settings', { agents: { bgnone5: { enabled: true } } })).ok, true);
    const r = await post('/api/settings', { agents: { claude: { enabled: false } } });
    assert.equal(r.ok, true, r.error);
    return await fn();
  } finally {
    await post('/api/settings', { agents: { claude: { enabled: true }, bgnone5: { enabled: false } }, backgroundAgent: 'claude', defaultAgent: 'claude' });
    off();
  }
}
const routesMod = () => import('../../features/spec/server/spec.js');
const mapMod = () => import('../web/js/spec-rebase-map.js');
const rebaseMod = () => import('../core/spec/flow/rebase.js');

// ── AC11.1：影響路徑 0、全部 >0 時按重審只讓人選 ──────────────────
test('AC11.1 影響路徑 0 但全部大於 0 時讓人選', async () => {
  const { rebaseClick, rebaseRowHtml } = await mapMod();
  const dir = repo('ac111');
  const A = headOf(dir);
  for (let i = 1; i <= 4; i++) commit(dir, 'other/x.txt', `o${i}\n`);
  const run = writeRun(dir, A);
  const f0 = fs.readFileSync(run.result.file, 'utf8'), j0 = fs.readFileSync(runFile(run.id), 'utf8'), calls = allCalls();
  const drift = (await get('/api/spec/runs')).runs.find((r) => r.id === run.id).drift;
  assert.deepEqual([drift.paths, drift.all, drift.canRebase], [0, 4, true]);
  const click = rebaseClick(drift);
  assert.deepEqual(click, { call: null, choosing: true }, '按下去只切成選擇，不呼叫任何 API');
  const html = rebaseRowHtml(drift, { choosing: click.choosing });
  assert.match(html, /<button id="o-rebase-only">只換基準<\/button>/);
  assert.match(html, /<button id="o-rebase-judge">仍要 AI 判讀<\/button>/);
  await sleep(200);
  assert.equal(allCalls(), calls, '假 claude 呼叫次數 0');
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0, '沒有自動換基準');
  assert.equal(fs.readFileSync(runFile(run.id), 'utf8'), j0);
  // 影響路徑 >0 才直接叫判讀、兩個都是 0 才直接只換基準
  assert.deepEqual(rebaseClick({ ...drift, paths: 2 }), { call: 'rebase-judge', choosing: false });
  assert.deepEqual(rebaseClick({ ...drift, all: 0 }), { call: 'rebase-only', choosing: false });
  assert.deepEqual(rebaseClick({ ...drift, canRebase: false }), { call: null, choosing: false });
});

// ── AC12：提示詞、schema、截斷、hash 正規化 ─────────────────────────
test('AC12.1 判讀提示詞輸入完整且不帶 diff', async () => {
  const { dir, run, c1, c2 } = drifted('ac121');
  fs.rmSync(PROMPTS, { force: true });
  const res = await post(`/api/spec/runs/${run.id}/rebase-judge`);
  assert.equal(res.ok, true, res.error);
  const saved = await settle(run.id);
  assert.equal(saved.rebase.status, 'done', saved.rebase.error);
  const p = lines(PROMPTS).find((x) => x.step === '6').prompt;
  assert.ok(p.startsWith('［步驟 6／重審判讀］'), p.slice(0, 40));
  for (const s of [short(dir, c1).slice(0, 7), c2.slice(0, 7), 'feat: 匯出改分批', 'fix: 匯出逾時', 'src/a.js', 'chore: 其他']) assert.ok(p.includes(s), `含 ${s}`);
  for (const s of ['R1', 'R2', 'AC1.1', 'AC1.2', 'AC2.1', 'B1', 'M1', 'D1', '匯出要不要背景處理']) assert.ok(p.includes(s), `含 ${s}`);
  assert.match(p, /B1.*src\/a\.js:2.*(same|changed|missing|out-of-range)/, '含基準線偵測結果');
  assert.ok(!p.includes('diff --git') && !p.includes('@@ '), '不帶 diff');
  assert.ok(Array.isArray(saved.rebase.judge.items) && Array.isArray(saved.rebase.judge.overturned) && Array.isArray(saved.rebase.judge.conflicts));
  assert.deepEqual(saved.rebase.judge.items.map((x) => x.id), ACS);
});

test('AC12.2 判讀輸出不符 schema 時標錯誤', async () => {
  const { run } = drifted('ac122');
  const f0 = fs.readFileSync(run.result.file, 'utf8');
  const saved = await withEnv({ FAKE_JUDGE: 'bad' }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    return settle(run.id);
  });
  assert.equal(saved.rebase.status, 'error');
  assert.ok(saved.rebase.error && /verdict|看不懂/.test(saved.rebase.error), saved.rebase.error);
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0, 'spec 檔沒變');
  // 結構本身不對（缺 overturned、commits 不是陣列）也是錯誤
  const { judgeOutcome } = await rebaseMod();
  const d = { paths: { count: 0, commits: [] }, all: { count: 0, titles: [], hashes: [] } };
  assert.equal(judgeOutcome({ items: [], conflicts: [] }, d, []).status, 'error');
  assert.equal(judgeOutcome({ items: [{ id: 'R1', verdict: '需改', commits: 'abc', reason: '' }], overturned: [], conflicts: [] }, d, []).status, 'error');
  assert.equal(judgeOutcome(null, d, []).status, 'error');
});

test('AC12.3 commit 標題與檔案清單超過上限時截斷', async () => {
  const { rebaseJudgePrompt } = await import('../core/spec/flow/prompts.js');
  const { REBASE_TITLES_MAX, REBASE_FILES_MAX, REBASE_SUMMARY_MAX } = await rebaseMod();
  assert.deepEqual([REBASE_TITLES_MAX, REBASE_FILES_MAX, REBASE_SUMMARY_MAX], [200, 20, 2000]);
  const hex = (i) => (0xa000000 + i).toString(16);
  const files = Array.from({ length: 300 }, (_, i) => `src/f${i}.js`);
  const detect = {
    ok: true, reason: '', base: 'a'.repeat(40), head: 'b'.repeat(40),
    paths: { count: 1, commits: [{ hash: hex(0), title: '漂移 0', files }] },
    all: { count: 250, titles: Array.from({ length: 250 }, (_, i) => `標題 ${i}`), hashes: Array.from({ length: 250 }, (_, i) => hex(i)) },
    baseline: [], versions: [],
  };
  const run = { input: { raw: 'x', ticketId: 'T-1' }, steps: { spec: { out: specOut() } }, decisions: [] };
  const p = rebaseJudgePrompt(run, detect);
  assert.ok(p.includes('標題 199') && !p.includes('標題 200'), '全部 commit 標題剛好 200 筆');
  assert.ok(p.includes('…另有 50 筆'));
  assert.ok(p.includes('src/f19.js') && !p.includes('src/f20.js'), '漂移 commit 只列 20 個檔');
  assert.ok(p.includes('…另有 280 個檔'));
});

test('AC12.4 判讀引用的 hash 正規化並過濾', async () => {
  const { run, c1, c2 } = drifted('ac124');
  const jf = path.join(HOME, 'judge-ac124.json');
  const cite = [c1.toUpperCase(), c2.slice(0, 7), 'deadbee0123456789deadbee0123456789deadbe'];
  fs.writeFileSync(jf, JSON.stringify({
    items: ACS.map((id, i) => ({ id, verdict: i ? '不受影響' : '需改', commits: i ? [] : cite, reason: 'r' })),
    overturned: [{ decision: 'D1', commits: cite, reason: 'r' }], conflicts: [{ text: '新衝突', commits: cite }],
  }));
  const saved = await withEnv({ FAKE_JUDGE_FILE: jf }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    return settle(run.id);
  });
  assert.equal(saved.rebase.status, 'done', saved.rebase.error);
  const want = [c1.slice(0, 7), c2.slice(0, 7)];
  assert.deepEqual(saved.rebase.judge.items[0].commits, want);
  assert.deepEqual(saved.rebase.judge.overturned[0].commits, want);
  assert.deepEqual(saved.rebase.judge.conflicts[0].commits, want);
});

// ── AC13：判讀完停下、報告面板 ─────────────────────────────────────
test('AC13.1 判讀完停下並顯示報告', async () => {
  const { run } = drifted('ac131');
  const jf = path.join(HOME, 'judge-ac131.json');
  fs.writeFileSync(jf, JSON.stringify({
    items: ACS.map((id, i) => ({ id, verdict: ['需改', '已被取代', '不受影響'][i], commits: [], reason: `理由 ${id}` })),
    overturned: [{ decision: 'D1', commits: [], reason: '背景處理被推翻' }], conflicts: [{ text: '和 T-099 的匯出格式衝突', commits: [] }],
  }));
  await withEnv({ FAKE_JUDGE_FILE: jf }, async () => { assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true); await settle(run.id); });
  const got = (await get(`/api/spec/runs/${run.id}`)).run;
  assert.equal(got.status, 'done');
  assert.ok(!got.adjusting, '沒有 run.adjusting');
  assert.equal(got.rebase.status, 'done');
  assert.equal(got.rebase.suggest, 'rerun');
  const { rebaseSectionHtml } = await mapMod();
  const html = rebaseSectionHtml(got, { canRebase: true, paths: 2, all: 3, base: 'abc1234', reason: '' });
  for (const s of ['AC1.1', 'AC1.2', 'AC2.1', '理由 AC1.1', 'D1', '背景處理被推翻', '和 T-099 的匯出格式衝突', '整份重跑']) assert.ok(html.includes(s), `報告含 ${s}`);
  assert.match(html, /<button id="o-rebase-revise"[^>]*>照判讀修訂<\/button>/);
  assert.match(html, /<button id="o-rebase-rerun"[^>]*>整份重跑<\/button>/);
});

test('AC13.2 判讀後 HEAD 前進只提示不擋', async () => {
  const { dir, run } = drifted('ac132');
  assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
  const saved = await settle(run.id);
  assert.equal(saved.rebase.status, 'done');
  commit(dir, 'other/x.txt', 'p\n'); commit(dir, 'other/x.txt', 'q\n');
  const d = await post(`/api/spec/runs/${run.id}/drift`);
  assert.equal(d.sinceJudge, 2);
  const { rebaseSectionHtml } = await mapMod();
  const html = rebaseSectionHtml(saved, { canRebase: true, paths: 2, all: 5 }, { sinceJudge: d.sinceJudge });
  assert.ok(html.includes('判讀後又有 2 筆 commit，修訂後列表會再顯示落後'));
  const btn = html.match(/<button id="o-rebase-revise"[^>]*>/);
  assert.ok(btn && !/disabled/.test(btn[0]), '照判讀修訂不是 disabled');
  assert.ok(!rebaseSectionHtml(saved, null, { sinceJudge: 0 }).includes('判讀後又有'), '0 筆不提示');
});

test('AC13.3 原型確認：判讀報告可讀性', async () => {
  // 原型確認要人看截圖；這裡只鎖結構：建議在最前面、依需改／已被取代／不受影響分組、每條都有 commit 證據與理由
  const { judgeReportHtml } = await mapMod();
  const V = ['需改', '已被取代', '不受影響'];
  const items = Array.from({ length: 10 }, (_, i) => ({ id: `AC${i + 1}.1`, verdict: V[i % 3], commits: [`abc12${i}${i}`], reason: `理由 ${i}` }));
  const html = judgeReportHtml({ status: 'done', judge: { items, overturned: [], conflicts: [{ text: '衝突一', commits: ['abc1200'] }] }, ratio: 0.7, suggest: 'rerun' });
  const at = (s) => html.indexOf(s);
  assert.ok(at('sp-judge-suggest') >= 0 && at('sp-judge-suggest') < at('AC1.1'), '建議放在逐條判讀前面');
  assert.ok(at('需改') < at('已被取代') && at('已被取代') < at('不受影響'), '依判定分組');
  for (const it of items) { assert.ok(html.includes(it.commits[0]), `${it.id} 有 commit`); assert.ok(html.includes(it.reason), `${it.id} 有理由`); }
  assert.ok(html.includes('衝突一'));
});

test('AC13.4 判讀中面板顯示進度與取消', async () => {
  const { rebaseSectionHtml, panelLocks, rebaseRowHtml } = await mapMod();
  const at = new Date(2026, 11, 14, 14, 5).toISOString();
  const running = { status: 'done', rebase: { status: 'running', token: 't', at, judge: null } };
  const drift = { canRebase: true, paths: 2, all: 3, base: 'abc1234', reason: '' };
  const html = rebaseSectionHtml(running, drift);
  assert.ok(html.includes('判讀中…（自 14:05 起）'), html);
  assert.match(html, /<button id="o-rebase-cancel">取消判讀<\/button>/);
  assert.match(html, /<button id="o-rebase"[^>]*disabled[^>]*>重審這份 spec<\/button>/);
  assert.deepEqual(panelLocks(running), { rebase: true, adjust: true, writeback: true, apply: true });
  assert.deepEqual(panelLocks({ status: 'done' }), { rebase: false, adjust: false, writeback: false, apply: false });
  // 真的判讀中按取消 → cancelled，面板回到落後列與可以按的重審
  const { run } = drifted('ac134');
  await withEnv({ FAKE_DELAY: '6000' }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    const c = await post(`/api/spec/runs/${run.id}/rebase-cancel`);
    assert.equal(c.ok, true, c.error);
    assert.equal(c.run.rebase.status, 'cancelled');
    assert.equal(readRun(run.id).rebase.status, 'cancelled');
    const back = rebaseSectionHtml(readRun(run.id), drift);
    assert.equal(back, rebaseRowHtml(drift));
    assert.match(back, /<button id="o-rebase">重審這份 spec<\/button>/);
  });
});

// ── AC14：門檻建議與 AC 完整性 ─────────────────────────────────────
const D0 = { paths: { count: 0, commits: [] }, all: { count: 0, titles: [], hashes: [] } };
const items = (vs) => vs.map(([id, verdict]) => ({ id, verdict, commits: [], reason: 'r' }));
test('AC14.1 推翻決策時建議整份重跑', async () => {
  const { judgeOutcome } = await rebaseMod();
  const o = judgeOutcome({ items: items(ACS.map((id) => [id, '不受影響'])), overturned: [{ decision: 'D1', commits: [], reason: 'r' }], conflicts: [] }, D0, ACS);
  assert.equal(o.status, 'done');
  assert.equal(o.suggest, 'rerun');
  assert.equal(o.ratio, 0);
});

test('AC14.2 三分之一門檻與比例紀錄', async () => {
  const { judgeOutcome } = await rebaseMod();
  const one = judgeOutcome({ items: items([['AC1.1', '需改'], ['AC1.2', '不受影響'], ['AC2.1', '不受影響']]), overturned: [], conflicts: [] }, D0, ACS);
  assert.ok(Math.abs(one.ratio - 1 / 3) < 0.001, String(one.ratio));
  assert.equal(one.suggest, 'revise');
  const two = judgeOutcome({ items: items([['AC1.1', '需改'], ['AC1.2', '已被取代'], ['AC2.1', '不受影響']]), overturned: [], conflicts: [] }, D0, ACS);
  assert.ok(Math.abs(two.ratio - 2 / 3) < 0.001, String(two.ratio));
  assert.equal(two.suggest, 'rerun');
  assert.equal(two.ratio, 2 / 3, '存原始數值、不四捨五入');
});

test('AC14.3 沒有 AC 時不除以零', async () => {
  const { judgeOutcome } = await rebaseMod();
  const o = judgeOutcome({ items: items([['R1', '需改'], ['B1', '已被取代']]), overturned: [], conflicts: [] }, D0, []);
  assert.equal(o.status, 'done');
  assert.equal(o.ratio, 0);
  assert.equal(o.suggest, 'revise');
});

test('AC14.4 判讀漏掉 AC 時標錯誤', async () => {
  const { run } = drifted('ac144');
  const f0 = fs.readFileSync(run.result.file, 'utf8');
  const saved = await withEnv({ FAKE_JUDGE: 'miss' }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    return settle(run.id);
  });
  assert.equal(saved.rebase.status, 'error');
  assert.ok(saved.rebase.error.includes('AC2.1'), saved.rebase.error);
  assert.equal(saved.rebase.suggest, null);
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
});

// ── 判讀無需改條目：建議只換基準，不再走調整重跑第 4、5 步 ─────────────────
test('判讀全部不受影響時建議只換基準', async () => {
  const { judgeOutcome } = await rebaseMod();
  const none = judgeOutcome({ items: items(ACS.map((id) => [id, '不受影響'])), overturned: [], conflicts: [] }, D0, ACS);
  assert.equal(none.suggest, 'none');
  assert.equal(none.ratio, 0);
  const conf = judgeOutcome({ items: items(ACS.map((id) => [id, '不受影響'])), overturned: [], conflicts: [{ text: '新衝突', commits: [] }] }, D0, ACS);
  assert.equal(conf.suggest, 'revise', '有新衝突仍要修訂');
  const nonAc = judgeOutcome({ items: items([...ACS.map((id) => [id, '不受影響']), ['R1', '需改']]), overturned: [], conflicts: [] }, D0, ACS);
  assert.equal(nonAc.suggest, 'revise', 'AC 以外的條目需改仍要修訂');
});

test('判讀無需改條目時只換到判讀的 HEAD、不升版、不叫 AI', async () => {
  const { dir, run } = drifted('judgednone');
  const jf = path.join(HOME, 'judge-none.json');
  fs.writeFileSync(jf, JSON.stringify({ items: ACS.map((id) => ({ id, verdict: '不受影響', commits: [], reason: '沒碰到' })), overturned: [], conflicts: [] }));
  const saved = await withEnv({ FAKE_JUDGE_FILE: jf }, async () => { assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true); return settle(run.id); });
  assert.equal(saved.rebase.suggest, 'none');
  const { rebaseSectionHtml } = await mapMod();
  const html = rebaseSectionHtml(saved, { canRebase: true, paths: 2, all: 3, base: 'abc1234', reason: '' });
  assert.match(html, /<button id="o-rebase-only" class="primary">只換基準<\/button>/);
  assert.ok(!/id="o-rebase-revise" class="primary"/.test(html), '照判讀修訂不是主要按鈕');
  assert.ok(html.includes('建議：只換基準'));
  const to = saved.rebase.to;
  commit(dir, 'src/a.js', TEN + 'later\n', 'feat: 判讀後才有的改動');
  const before = allCalls();
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.ok, true, res.error);
  assert.equal(allCalls(), before, '不叫 AI');
  const got = readRun(run.id);
  assert.equal(got.result.version, 'v1');
  assert.equal(got.result.head, to, '基準換成判讀時的 HEAD，不是判讀後的新 commit');
  assert.equal(got.rebase.status, 'applied');
  assert.ok(!got.adjusting);
  const rec = got.adjustments.at(-1);
  assert.equal(rec.rebaseOnly, true);
  assert.equal(rec.judged, true);
  const text = fs.readFileSync(run.result.file, 'utf8');
  assert.ok(text.includes(`\`${short(dir, to)}\``), '檔頭換成判讀的 HEAD');
  assert.match(text, /重審：自 \w{7}\.\.\w{7}，判讀無需改條目/);
});

test('判讀建議不是只換基準時，影響路徑有 commit 仍不能只換基準', async () => {
  const { run } = drifted('judgedrevise');
  const saved = await (async () => { assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true); return settle(run.id); })();
  assert.equal(saved.rebase.suggest, 'revise');
  const res = await post(`/api/spec/runs/${run.id}/rebase-only`);
  assert.equal(res.status, 409);
  assert.equal(res.error, '影響路徑有 2 筆 commit，需要 AI 判讀');
});

// ── AC18：閘控與守門 ──────────────────────────────────────────────
test('AC18.1 叫 AI 的重審動作受 assertBgRunner 閘控', async () => {
  const { BG_UNSUPPORTED_TEXT } = await import('../core/bgjobs.js');
  const { run } = drifted('ac181');
  const calls = allCalls();
  await withoutRunner(async () => {
    for (const a of ['rebase-judge', 'rebase-revise', 'rebase-rerun']) {
      const r = await post(`/api/spec/runs/${run.id}/${a}`);
      assert.deepEqual({ ok: r.ok, unsupported: r.unsupported, error: r.error }, { ok: false, unsupported: true, error: BG_UNSUPPORTED_TEXT }, a);
    }
    // 和 answer 同一個回應
    const ans = await post(`/api/spec/runs/${run.id}/answer`);
    assert.deepEqual(ans, { status: 200, ok: false, unsupported: true, error: BG_UNSUPPORTED_TEXT });
  });
  await sleep(150);
  assert.equal(allCalls(), calls);
  assert.equal(readRun(run.id).rebase, undefined);
});

test('AC18.2 判讀擋 logging、active 與非 done', async () => {
  const { specLogging, specEngineRef } = await routesMod();
  const calls = judgeCalls();
  // (a) ISSUES.md 還在寫
  const a = drifted('ac182a').run;
  specLogging.add(a.id);
  let r;
  try { r = await post(`/api/spec/runs/${a.id}/rebase-judge`); } finally { specLogging.delete(a.id); }
  assert.equal(r.status, 409); assert.equal(readRun(a.id).rebase, undefined);
  // (b) engine.active 被佔用
  const b = drifted('ac182b').run;
  specEngineRef.engine.active.set(b.id, new AbortController());
  try { r = await post(`/api/spec/runs/${b.id}/rebase-judge`); } finally { specEngineRef.engine.active.delete(b.id); }
  assert.equal(r.status, 409); assert.equal(readRun(b.id).rebase, undefined);
  // (c) run.status 不是 done
  const c = drifted('ac182c', { extra: { status: 'error' } }).run;
  r = await post(`/api/spec/runs/${c.id}/rebase-judge`);
  assert.equal(r.status, 409); assert.equal(readRun(c.id).rebase, undefined);
  await sleep(100);
  assert.equal(judgeCalls(), calls);
});

test('AC18.3 不叫 AI 的重審動作不需 runner', async () => {
  const dir = repo('ac183');
  const A = headOf(dir);
  const run = writeRun(dir, A);
  await withoutRunner(async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).unsupported, true, '確認這時真的沒有 runner');
    const d = await post(`/api/spec/runs/${run.id}/drift`);
    assert.equal(d.ok, true, d.error);
    assert.equal(d.detect.ok, true);
    const o = await post(`/api/spec/runs/${run.id}/rebase-only`);
    assert.equal(o.ok, true, o.error);
    assert.equal(readRun(run.id).adjustments.at(-1).rebaseOnly, true);
  });
});

// ── AC19：不會自動重審 ────────────────────────────────────────────
test('AC19.1 列表與 HEAD 變動不會自動重審', async () => {
  const dir = repo('ac191');
  const A = headOf(dir);
  for (let i = 1; i <= 3; i++) commit(dir, 'src/a.js', TEN + `${i}\n`);
  const run = writeRun(dir, A), other = writeRun(dir, A);
  const f0 = fs.readFileSync(run.result.file, 'utf8'), calls = allCalls();
  events = [];
  for (let i = 0; i < 5; i++) {
    const s = (await get('/api/spec/runs')).runs.find((x) => x.id === run.id);
    assert.equal(s.drift.paths, i < 2 ? 3 : 5);
    if (i === 1) { commit(dir, 'src/a.js', TEN + 'p\n'); commit(dir, 'src/a.js', TEN + 'q\n'); assert.equal((await post(`/api/spec/runs/${other.id}/dev`)).ok, true); assert.ok(await waitPush(other.id), '期間有 ws 推播'); }
  }
  await sleep(300);
  assert.equal(allCalls(), calls, '假 claude 呼叫次數 0');
  assert.equal(readRun(run.id).rebase, undefined);
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
});

test('AC19.3 偵測與打開面板不會觸發判讀', async () => {
  const one = drifted('ac193a').run;
  const two = drifted('ac193b', { extra: { rebase: { status: 'done', token: 'x', from: 'a'.repeat(40), to: 'b'.repeat(40), detect: null, judge: { items: [], overturned: [], conflicts: [] }, ratio: 0, suggest: 'revise', error: null, at: '2026-12-14T00:00:00.000Z' } } }).run;
  const snap = (r) => [fs.readFileSync(r.result.file, 'utf8'), fs.readFileSync(runFile(r.id), 'utf8')];
  const s1 = snap(one), s2 = snap(two), calls = allCalls();
  for (const r of [one, two]) {
    assert.equal((await post(`/api/spec/runs/${r.id}/drift`)).ok, true);
    assert.equal((await get(`/api/spec/runs/${r.id}`)).ok, true);
  }
  await get('/api/spec/runs'); await get('/api/spec/runs');
  await sleep(300);
  assert.equal(allCalls(), calls, '假 claude 呼叫次數 0');
  assert.equal(readRun(one.id).rebase, undefined);
  assert.deepEqual(snap(one), s1);
  assert.deepEqual(snap(two), s2, 'run.rebase 的 status、judge、to 與 spec 檔都沒變');
});

// ── AC22：判讀狀態、取消、失敗、409、中斷復原、晚到結果 ─────────────
test('AC22.1 判讀中狀態維持 done 並持久化結果', async () => {
  const { specEngineRef } = await routesMod();
  const { run } = drifted('ac221');
  events = [];
  await withEnv({ FAKE_DELAY: '2400' }, async () => {
    const res = await post(`/api/spec/runs/${run.id}/rebase-judge`);
    assert.equal(res.ok, true, res.error);
    const mid = readRun(run.id);
    assert.equal(mid.status, 'done');
    assert.equal(mid.rebase.status, 'running');
    for (const k of ['from', 'to', 'detect', 'at', 'token']) assert.ok(mid.rebase[k], `rebase.${k} 有值`);
    assert.equal(mid.rebase.judge, null);
    assert.ok(specEngineRef.engine.active.has(run.id), 'engine.active 佔著');
    assert.ok(await waitPush(run.id, (e) => e.run.rebase?.status === 'running'), '至少廣播一次判讀中的 run');
    const done = await settle(run.id);
    assert.equal(done.rebase.status, 'done');
    assert.ok(done.rebase.judge.items.length > 0);
    assert.ok(!specEngineRef.engine.active.has(run.id), '結束後釋放');
  });
});

test('AC22.2 取消判讀不改 spec', async () => {
  const { specEngineRef } = await routesMod();
  const { run } = drifted('ac222');
  const f0 = fs.readFileSync(run.result.file, 'utf8'), adj0 = JSON.stringify(readRun(run.id).adjustments ?? null);
  await withEnv({ FAKE_DELAY: '6000' }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    const c = await post(`/api/spec/runs/${run.id}/rebase-cancel`);
    assert.equal(c.ok, true, c.error);
  });
  const saved = readRun(run.id);
  assert.equal(saved.rebase.status, 'cancelled');
  assert.ok(!specEngineRef.engine.active.has(run.id), 'engine.active 已釋放');
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  assert.equal(JSON.stringify(saved.adjustments ?? null), adj0);
});

test('AC22.3 判讀失敗不改 spec', async () => {
  const { run } = drifted('ac223');
  const f0 = fs.readFileSync(run.result.file, 'utf8'), res0 = JSON.stringify(readRun(run.id).result);
  const saved = await withEnv({ FAKE_FAIL: '6' }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    return settle(run.id);
  });
  assert.equal(saved.rebase.status, 'error');
  assert.ok(saved.rebase.error);
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  assert.equal(JSON.stringify(saved.result), res0);
  assert.equal(saved.status, 'done');
});

test('AC22.4 判讀中擋調整、寫回、開發與只換基準', async () => {
  const { run } = drifted('ac224');
  const f0 = fs.readFileSync(run.result.file, 'utf8'), adj0 = JSON.stringify(readRun(run.id).adjustments ?? null);
  await withEnv({ FAKE_DELAY: '6000' }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    try {
      for (const [a, b] of [['adjust', { text: '改一下' }], ['writeback', {}], ['dev', {}], ['rebase-only', {}]]) {
        const r = await post(`/api/spec/runs/${run.id}/${a}`, b);
        assert.equal(r.status, 409, `${a}：${r.error}`);
      }
      assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).status, 409, '判讀中不能再叫一次判讀');
    } finally { await post(`/api/spec/runs/${run.id}/rebase-cancel`); }
  });
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  assert.equal(JSON.stringify(readRun(run.id).adjustments ?? null), adj0);
  assert.equal(readRun(run.id).dev, undefined);
});

test('AC22.5 判讀中側欄分類不變', async () => {
  const { runCategory, countRuns } = await import('../web/js/spec-list-map.js');
  const { run } = drifted('ac225');
  const sum = async () => (await get('/api/spec/runs')).runs.find((x) => x.id === run.id);
  const before = await sum();
  await withEnv({ FAKE_DELAY: '6000' }, async () => {
    assert.equal((await post(`/api/spec/runs/${run.id}/rebase-judge`)).ok, true);
    try {
      const mid = await sum();
      assert.equal(mid.status, 'done');
      assert.equal(runCategory(mid), runCategory(before));
      assert.notEqual(runCategory(mid), 'active', '不會歸到「產生中」');
      assert.deepEqual(countRuns([mid]), countRuns([before]));
    } finally { await post(`/api/spec/runs/${run.id}/rebase-cancel`); }
  });
});

test('AC22.6 判讀中斷後可以恢復', async () => {
  const stale = (A) => ({ rebase: { status: 'running', token: 'old', from: A, to: A, detect: null, judge: null, ratio: null, suggest: null, error: null, at: '2026-12-14T00:00:00.000Z' } });
  const dir = repo('ac226');
  const A = headOf(dir);
  const run = writeRun(dir, A, { mode: 'step', extra: stale(A) });
  const f0 = fs.readFileSync(run.result.file, 'utf8'), res0 = JSON.stringify(readRun(run.id).result);
  events = [];
  const got = (await get(`/api/spec/runs/${run.id}`)).run;
  assert.equal(got.rebase.status, 'error');
  assert.equal(got.rebase.error, '判讀中斷（伺服器重啟）');
  assert.equal(readRun(run.id).rebase.status, 'error', '已寫回 run.json');
  assert.equal(readRun(run.id).rebase.error, '判讀中斷（伺服器重啟）');
  assert.ok(await waitPush(run.id, (e) => e.run.rebase?.status === 'error'), '廣播一次');
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
  assert.equal(JSON.stringify(readRun(run.id).result), res0);
  const adj = await post(`/api/spec/runs/${run.id}/adjust`, { text: '改一下' });
  assert.notEqual(adj.status, 409, adj.error);
  assert.equal(adj.ok, true, adj.error);
  for (let i = 0; i < 100 && readRun(run.id).status === 'running'; i++) await sleep(40);
  await post(`/api/spec/runs/${run.id}/cancel`);
  // 另一筆同樣狀態的 run 直接按取消判讀
  const other = writeRun(dir, A, { extra: stale(A) });
  const c = await post(`/api/spec/runs/${other.id}/rebase-cancel`);
  assert.equal(c.ok, true, c.error);
  assert.equal(readRun(other.id).rebase.status, 'cancelled');
  // 伺服器啟動（recover）時也一樣改成 error
  const { createStore } = await import('../core/spec/store.js');
  const { createEngine } = await import('../core/spec/flow/pipeline.js');
  const sdir = path.join(HOME, 'engine-ac226');
  const store = createStore(sdir);
  const r0 = { ...readRun(run.id), ...stale(A), status: 'done', adjusting: null };
  store.saveRun(r0);
  const pushed = [];
  createEngine({ store, runClaude: async () => { throw new Error('不該被叫到'); }, emit: (ev) => pushed.push(ev) }).recover();
  assert.equal(store.loadRun(r0.id).rebase.status, 'error');
  assert.equal(store.loadRun(r0.id).rebase.error, '判讀中斷（伺服器重啟）');
  assert.equal(store.loadRun(r0.id).status, 'done');
  assert.ok(pushed.some((e) => e.type === 'run' && e.run.id === r0.id), '啟動時也廣播');
});

test('AC22.7 取消後晚到的判讀結果被丟棄', async () => {
  // 不理 abort、晚一點才回合法結果的假 runClaude（模擬子行程來不及被砍、結果晚到）
  const { createStore } = await import('../core/spec/store.js');
  const { createEngine } = await import('../core/spec/flow/pipeline.js');
  const { run, c1 } = drifted('ac227');
  const store = createStore(path.join(HOME, 'engine-ac227'));
  store.saveRun(readRun(run.id));
  let release, n = 0;
  const late = new Promise((r) => { release = r; });
  const runClaude = async () => { n++; await late; return { data: { items: ACS.map((id) => ({ id, verdict: '不受影響', commits: [], reason: 'r' })), overturned: [], conflicts: [] }, cost: 0.01 }; };
  const engine = createEngine({ store, runClaude });
  const detect = { ok: true, reason: '', base: run.result.head, head: c1, paths: { count: 1, commits: [{ hash: c1.slice(0, 7), title: 't', files: ['src/a.js'] }] }, all: { count: 1, titles: ['t'], hashes: [c1.slice(0, 7)] }, baseline: [], versions: [] };
  const f0 = fs.readFileSync(run.result.file, 'utf8');
  engine.rebaseJudge(run.id, { detect });
  assert.equal(store.loadRun(run.id).rebase.status, 'running');
  engine.rebaseCancel(run.id);
  assert.equal(store.loadRun(run.id).rebase.status, 'cancelled');
  assert.ok(!engine.active.has(run.id));
  release();
  await sleep(100);
  assert.equal(n, 1);
  const saved = store.loadRun(run.id);
  assert.equal(saved.rebase.status, 'cancelled');
  assert.equal(saved.rebase.judge, null);
  assert.equal(fs.readFileSync(run.result.file, 'utf8'), f0);
});

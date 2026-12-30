// node --test v2/test/spec-rebase-list.test.js — T-027 S3：列表 API 的落後欄位（drift）、HEAD／spec 檔指紋快取、ws 推播帶 drift，
// 以及前端純邏輯（upsert 沿用規則 mergeSummary、側欄落後 badge driftBadge）。
// 拋棄式 CC_HOME 真的起 v2 server；run.json 直接寫進拋棄式 spec 資料夾，目標專案是暫存 git repo（英文資料夾名），不碰真的專案。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-spec-drift-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_HOME = HOME;
const TMP = path.join(HOME, 'work');
let srv, get, post, ws, events = [];

before(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  // handoff 關著：GET 時的 backfillTickets 不去目標專案寫 ISSUES.md
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { spec: true, handoff: false } }));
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
after(() => { try { ws?.close(); } catch { /* */ } srv?.shutdown(); rmTree(HOME); });

// ── 暫存 git repo 與直接寫入的 run ──
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const put = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const TEN = Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join('\n') + '\n';
function repo(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  put(dir, 'src/a.js', TEN); put(dir, 'src/b.js', TEN); put(dir, 'other/x.txt', 'x\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, rel, text, msg = `c ${rel}`) => { put(dir, rel, text); git(dir, 'add', '-A', '--', rel); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD'); };
const headOf = (dir) => git(dir, 'rev-parse', 'HEAD');
const specOf = (where) => ({ requirements: [{ id: 'R1', text: 'x' }], acceptance: [], baseline: [], impactMap: where.map((w) => ({ req: 'R1', where: w, contact: 'c', risk: '低', evidence: 'e' })) });
let seq = 0;
// spec 檔放在 repo 外（不影響 commit 計數）；result.issue 先填好，GET 時不補寫 ticket
function writeRun(dir, base, where, extra = {}) {
  const id = `202612140000-s3${String(++seq).padStart(4, '0')}`;
  const ticketId = `T-${String(500 + seq).padStart(3, '0')}`;
  const file = path.join(TMP, 'specs', `${ticketId}_x.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# SPEC ${ticketId} v1：x\n\n> 基準 commit：\`${base.slice(0, 7)}\`\n`);
  const run = {
    id, createdAt: `2026-12-14T00:00:${String(seq).padStart(2, '0')}.000Z`, updatedAt: '2026-12-14T01:00:00.000Z', status: 'done', waiting: null,
    input: { raw: '原始需求文字', project: dir, ticketId, mode: 'auto' },
    steps: { classify: { status: 'done', out: { title: `標題 ${seq}` } }, spec: { status: 'done', out: specOf(where), markdown: '' } },
    result: { file, version: 'v1', date: '2026-12-14', head: base, issue: { skipped: 'test' } },
    ...extra,
  };
  saveRun(run);
  return run;
}
const runFile = (id) => path.join(HOME, 'cc-client', 'spec', 'runs', id, 'run.json');
function saveRun(run) { fs.mkdirSync(path.dirname(runFile(run.id)), { recursive: true }); fs.writeFileSync(runFile(run.id), JSON.stringify(run, null, 1)); }
const listed = async (id) => (await get('/api/spec/runs')).runs.find((r) => r.id === id);
const OLD_KEYS = ['id', 'createdAt', 'updatedAt', 'status', 'waiting', 'ticketId', 'title', 'project', 'mode', 'file', 'version', 'adjusting', 'dev', 'issueStatus', 'metrics'];
const oldFields = (run) => ({
  id: run.id, createdAt: run.createdAt, updatedAt: run.updatedAt, status: 'done', waiting: null, ticketId: run.input.ticketId, title: run.steps.classify.out.title,
  project: run.input.project, mode: 'auto', file: run.result.file, version: 'v1', adjusting: null, dev: run.dev?.at || null, issueStatus: null,
  metrics: { follow: null, assumed: 0, escapes: 0, rounds: null, passed: null },
});
const withoutDrift = (s) => { const { drift, cost, ...rest } = s; return rest; }; // cost 是 T-039 S11 新增的鍵，既有欄位比對時一併拿掉
const routesMod = () => import('../../features/spec/server/spec.js');
const listMod = () => import('../web/js/spec-list-map.js');

// ── 特性測試（改動前就要綠）B12 ──────────────────────────────────
test('B12 列表摘要既有欄位與值不變', async () => {
  const dir = repo('b12');
  const run = writeRun(dir, headOf(dir), ['src/a.js']);
  const s = await listed(run.id);
  assert.ok(s, '列表裡有這筆');
  assert.deepEqual(Object.keys(withoutDrift(s)), OLD_KEYS);
  assert.deepEqual(withoutDrift(s), oldFields(run));
});

// ── T-039 AC4.1：列表摘要的 cost ─────────────────────────────────
const COST_KEYS = ['at', 'devOutput', 'devTotal', 'flowOutput', 'flowTotal', 'rounds'];
const bucket = (n) => ({ calls: 1, input: n, cacheWrite: n, cacheRead: n, output: n, total: 4 * n });
test('AC4.1 runs 清單 summary 多帶 cost 且既有欄位不變', async () => {
  const dir = repo('ac41');
  const base = headOf(dir);
  const call = (input, cacheWrite, cacheRead, output) => ({ step: 's', input, cacheWrite, cacheRead, output });
  // (a) run.calls 兩筆（合計 1+2+3+4 + 10+20+30+40＝110、輸出 44）；devCost slices 1 與 2、main、finish、unassigned
  const a = writeRun(dir, base, ['src/a.js'], {
    calls: [call(1, 2, 3, 4), call(10, 20, 30, 40)],
    devCost: { at: '2026-12-20T00:00:00.000Z', rounds: 2, sessions: ['x', 'y'], agent: 'claude', complete: true, slices: [{ id: 'S1', ...bucket(1) }, { id: 'S2', ...bucket(2) }], main: bucket(3), finish: bucket(4), unassigned: bucket(5) },
  });
  const b = writeRun(dir, base, ['src/a.js']);
  const c = writeRun(dir, base, ['src/a.js'], { tokensUnknown: true, calls: [call(1, 1, 1, 1)] });
  const d = writeRun(dir, base, ['src/a.js'], { calls: [], devCost: { at: '2026-12-21T00:00:00.000Z', rounds: 1, agent: 'codex', complete: true, slices: [], main: bucket(1), finish: bucket(1), unassigned: bucket(1) } });
  const [sa, sb, sc, sd] = [await listed(a.id), await listed(b.id), await listed(c.id), await listed(d.id)];
  for (const [s, run] of [[sa, a], [sb, b], [sc, c], [sd, d]]) {
    assert.deepEqual(Object.keys(s.cost).sort(), COST_KEYS, '六個鍵固定');
    const { cost, drift, ...rest } = s;
    assert.deepEqual(rest, oldFields(run), '拿掉 cost 後既有欄位逐鍵相同');
    assert.deepEqual(Object.keys(rest), OLD_KEYS);
    for (const v of Object.values(cost)) assert.ok(v === null || typeof v === 'string' || Number.isInteger(v));
  }
  assert.deepEqual(sa.cost, { flowTotal: 110, flowOutput: 44, devTotal: 4 * (1 + 2 + 3 + 4 + 5), devOutput: 15, rounds: 2, at: '2026-12-20T00:00:00.000Z' });
  assert.deepEqual(sb.cost, { flowTotal: null, flowOutput: null, devTotal: null, devOutput: null, rounds: null, at: null });
  assert.deepEqual(sc.cost, { flowTotal: null, flowOutput: null, devTotal: null, devOutput: null, rounds: null, at: null }, 'tokensUnknown → 流程為 null');
  assert.deepEqual(sd.cost, { flowTotal: 0, flowOutput: 0, devTotal: null, devOutput: null, rounds: 1, at: '2026-12-21T00:00:00.000Z' }, '空 calls 為 0；非 claude 的開發段為 null');
});

// ── AC7：列表摘要的 drift 與快取 ─────────────────────────────────
test('AC7.1 列表摘要帶落後欄位且既有欄位不變', async () => {
  const dir = repo('ac71');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN.replace('line5', 'five'), 'feat: 改 a');
  commit(dir, 'other/x.txt', 'y\n', 'chore: 改其他');
  commit(dir, 'src/b.js', TEN + 'more\n', 'feat: 改 b');
  const run = writeRun(dir, A, ['src/a.js:3', 'src/b.js']);
  const s = await listed(run.id);
  assert.deepEqual(s.drift, { base: A.slice(0, 7), paths: 2, all: 3, canRebase: true, reason: '' });
  assert.deepEqual(withoutDrift(s), oldFields(run));
});

test('AC7.2 HEAD 未變時命中快取', async () => {
  const { driftDeps } = await routesMod();
  const G = driftDeps.git;
  let n = 0;
  driftDeps.git = { ...G, commitsSince: (...a) => { n++; return G.commitsSince(...a); } };
  try {
    const dir = repo('ac72');
    const A = headOf(dir);
    commit(dir, 'src/a.js', TEN + 'x\n');
    const run = writeRun(dir, A, ['src/a.js']);
    const first = await listed(run.id);
    assert.equal(first.drift.paths, 1);
    const after1 = n;
    assert.ok(after1 >= 1, '第一次有算');
    const second = await listed(run.id);
    assert.equal(n, after1, '第二次 commitsSince 不再被呼叫');
    assert.deepEqual(second.drift, first.drift);
  } finally { driftDeps.git = G; }
});

test('AC7.3 HEAD 變動時快取失效重算', async () => {
  const dir = repo('ac73');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN + 'x\n');
  const run = writeRun(dir, A, ['src/a.js']);
  assert.equal((await listed(run.id)).drift.paths, 1);
  commit(dir, 'src/a.js', TEN + 'y\n');
  const s = await listed(run.id);
  assert.equal(s.drift.paths, 2);
  assert.equal(s.drift.all, 2);
});

test('AC7.5 影響地圖變動時快取失效', async () => {
  const dir = repo('ac75');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN + 'x\n');
  commit(dir, 'src/b.js', TEN + 'x\n');
  const run = writeRun(dir, A, ['src/a.js']);
  const before = (await listed(run.id)).drift.paths, H = headOf(dir);
  assert.equal(before, 1);
  // 一般調整：影響地圖多一個路徑（底下有 1 筆基準之後的 commit），spec 檔被覆寫；HEAD 不變
  run.steps.spec.out = specOf(['src/a.js', 'src/b.js']);
  saveRun(run);
  fs.writeFileSync(run.result.file, fs.readFileSync(run.result.file, 'utf8') + '\n## 影響地圖\n| R1 | src/b.js |\n');
  assert.equal(headOf(dir), H, 'HEAD 沒變');
  assert.equal((await listed(run.id)).drift.paths, before + 1);
});

test('AC3.4 基準不在目前分支上時不能偵測也不能換基準', async () => {
  // S3 這一半：列表 drift.canRebase 是 false（detect 那一半在 spec-rebase-detect.test.js，rebase-only 409 由 S4 補）
  const dir = repo('ac34');
  git(dir, 'checkout', '-q', '-b', 'side');
  const X = commit(dir, 'src/a.js', TEN + 'side\n', 'side');
  git(dir, 'checkout', '-q', '-');
  commit(dir, 'src/a.js', TEN + 'main\n', 'main');
  const run = writeRun(dir, X, ['src/a.js']);
  const s = await listed(run.id);
  assert.equal(s.drift.canRebase, false);
  assert.equal(s.drift.reason, '基準不在目前分支上');
  assert.equal(s.drift.paths, null);
  assert.equal(s.drift.all, null);
  assert.equal(s.drift.base, X.slice(0, 7));
});

test('R7 ws 推播 run 時帶同一份 drift（按開發後 canRebase 變 false）', async () => {
  const dir = repo('wsdrift');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN + 'x\n');
  const run = writeRun(dir, A, ['src/a.js']);
  assert.equal((await listed(run.id)).drift.canRebase, true);
  events = [];
  assert.equal((await post(`/api/spec/runs/${run.id}/dev`)).ok, true);
  let ev;
  for (let i = 0; i < 100 && !(ev = events.find((e) => e.type === 'run' && e.run.id === run.id)); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ev, '有收到推播');
  assert.deepEqual(ev.drift, { base: A.slice(0, 7), paths: 1, all: 1, canRebase: false, reason: '開發中' });
});

// ── AC7.4：前端 upsert 的沿用規則（純函式）──────────────────────────
test('AC7.4 ws upsert 只在推播沒有 drift 時沿用', async () => {
  const { mergeSummary, driftBadge } = await listMod();
  const prev = { id: 'r', status: 'done', issueStatus: 'todo', dev: null, drift: { base: 'abc1234', paths: 2, all: 3, canRebase: true, reason: '' } };
  // 情況一：推播沒有 drift、也沒有 dev
  const a = mergeSummary(prev, { id: 'r', status: 'done', dev: null });
  assert.equal(a.drift.paths, 2);
  assert.equal(a.drift.canRebase, true);
  assert.equal(a.issueStatus, 'todo', '照舊沿用 issueStatus');
  // 情況二：推播沒有 drift，但 run.dev 已寫入
  const b = mergeSummary(prev, { id: 'r', status: 'done', dev: '2026-12-14T00:00:00.000Z' });
  assert.equal(b.drift.paths, 2);
  assert.equal(b.drift.all, 3);
  assert.equal(b.drift.base, 'abc1234');
  assert.equal(b.drift.canRebase, false);
  assert.equal(b.drift.reason, '開發中');
  assert.equal(driftBadge(b), '');
  assert.equal(prev.drift.canRebase, true, '不改到舊摘要');
  // 情況三：推播帶 drift
  const c = mergeSummary(prev, { id: 'r', status: 'done', dev: null, drift: { base: 'abc1234', paths: 0, all: 0, canRebase: true, reason: '' } });
  assert.equal(c.drift.paths, 0);
  // 沒有舊摘要時原樣加入
  assert.deepEqual(mergeSummary(undefined, { id: 'n', status: 'running' }), { id: 'n', status: 'running' });
});

// ── AC8：側欄落後 badge ──────────────────────────────────────────
test('AC8.1 能重審且落後時顯示落後 badge', async () => {
  const { driftBadge } = await listMod();
  const html = driftBadge({ status: 'done', drift: { base: 'abc1234', paths: 3, all: 5, canRebase: true, reason: '' } });
  const m = html.match(/^<span class="([^"]*)" title="([^"]*)">([^<]*)<\/span>$/);
  assert.ok(m, html);
  assert.deepEqual(m[1].split(/\s+/).sort(), ['badge', 'drift']);
  assert.equal(m[2], '基準 abc1234 之後影響路徑有 3 筆 commit');
  assert.equal(m[3], '落後 3');
});

test('AC8.2 badge 只看 canRebase 與影響路徑', async () => {
  const { driftBadge } = await listMod();
  // 讀了 status／issueStatus（runCategory、devStatus 會讀）就記一筆
  let reads = 0;
  const watch = (o) => Object.defineProperties(o, {
    status: { get() { reads++; return 'done'; }, enumerable: true },
    issueStatus: { get() { reads++; return o._is; }, enumerable: true },
  });
  assert.equal(driftBadge(watch({ drift: { base: 'abc1234', paths: 0, all: 4, canRebase: true, reason: '' } })), '');
  assert.equal(driftBadge(watch({ drift: { base: 'abc1234', paths: 5, all: 5, canRebase: false, reason: '開發中' } })), '');
  assert.equal(driftBadge(watch({})), '');
  const html = driftBadge(watch({ _is: 'wait', drift: { base: 'abc1234', paths: 2, all: 2, canRebase: true, reason: '' } }));
  assert.match(html, />落後 2<\/span>$/);
  assert.match(html, /class="badge drift"/);
  assert.equal(reads, 0, '判斷時沒有呼叫 runCategory（沒讀 status／issueStatus）');
});

test('R8 落後 badge 的 base 文字會跳脫', async () => {
  const { driftBadge } = await listMod();
  assert.ok(!driftBadge({ drift: { base: '"><x>', paths: 1, canRebase: true } }).includes('<x>'));
});

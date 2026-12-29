// T-031 S7：盤點路由（features/handoff/server/issues.js 的 GET/POST /api/issues/triage、POST /api/issues/triage/retry）。
// 拋棄式 CC_HOME／HOME 起 server（假 PTY）；AI 一律用測試註冊的假 agent（bgtriage）的 runner，不打真的 claude。
// 測試順序有意義：AC1.3（不寫檔）→ AC11.3（斷言 triage/ 下只有一個子目錄）→ AC11.2（自己放結果檔）。
import './fake-env.js'; // 第一個載入：憑證庫 fail-closed、git 不跑使用者 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-triageroute-'));
const UH = path.join(ROOT, 'home');
const CC = path.join(ROOT, 'cc');
const DIR_A = path.join(ROOT, 'work', 'projA'); // AC11.2 目錄甲
const DIR_B = path.join(ROOT, 'work', 'projB'); // AC11.2 目錄乙
const DIR_D = path.join(ROOT, 'work', 'ProjD'); // AC11.3 的 D（大小寫混合，D2 才有差）
const DIR_E = path.join(ROOT, 'work', 'projE'); // 在白名單、沒有結果檔
const DIR_U = path.join(ROOT, 'work', 'unknown'); // 真實存在但不在白名單
for (const d of [UH, path.join(CC, 'cc-client'), DIR_A, DIR_B, DIR_D, DIR_E, DIR_U]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'no-such-claude.cjs'); // 不存在：不會碰到使用者的 claude
process.env.SP_CLAUDE_BIN = path.join(ROOT, 'bin', 'no-such-claude.cjs');
fs.writeFileSync(path.join(CC, 'cc-client', 'v2-settings.json'), JSON.stringify({ version: 1, plugins: { handoff: true } }));

const P = await import('../core/paths.js');
const { triageKey } = await import('../../features/handoff/lib/triage.js');
const agents = await import('../core/agents/index.js');

// 每個目錄一筆 claude 對話，讓它進 knownDirs 白名單
for (const d of [DIR_A, DIR_B, DIR_D, DIR_E]) {
  const id = randomUUID();
  const pd = path.join(P.PROJECTS_DIR, P.folderOf(d));
  fs.mkdirSync(pd, { recursive: true });
  fs.writeFileSync(path.join(pd, `${id}.jsonl`), JSON.stringify({ type: 'user', sessionId: id, cwd: d, timestamp: new Date().toISOString(), message: { role: 'user', content: '盤點用的對話' } }) + '\n');
}

const TRIAGE_ROOT = path.join(P.DATA_DIR, 'triage');
const sub = (dir) => path.join(TRIAGE_ROOT, P.folderOf(triageKey(dir)));
const ls = (d) => { try { return fs.readdirSync(d).sort(); } catch { return []; } };
const walk = (d) => { const out = []; const go = (x) => { for (const n of ls(x)) { const p = path.join(x, n); if (fs.statSync(p).isDirectory()) go(p); else out.push(p); } }; go(d); return out.sort(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 8000) {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error('等不到條件'); await sleep(20); }
}

// 假 runner：只計「［盤點］」開頭的呼叫（其他背景工作如自動命名不算）；gate 設了就卡住直到放行
const OK_DATA = { order: [{ issueIds: ['T-9'], owner: '我', reason: '新的順序', title: '標題', state: '待辦', next: '', blocks: [], acceptance: { steps: [], pass: '' } }], verdicts: [], mismatches: [] };
const calls = [];
let gate = null;
const hold = () => { let open; const p = new Promise((r) => { open = r; }); gate = { p, open }; };
const release = () => { const g = gate; gate = null; g?.open(); };
const triageCalls = () => calls.filter((o) => String(o.prompt || '').startsWith('［盤點］')).length;
const off = agents.register({ id: 'bgtriage', label: '盤點假 runner', caps: {}, launch() { throw new Error('不開分頁'); },
  runner: { supports: { text: true, schema: 'native', readonly: true }, run: async (o) => { calls.push(o); if (gate) await gate.p; return { text: '', data: OK_DATA }; } } });

let srv, base, H;
const call = async (method, p, body, headers = H) => {
  const r = await fetch(base + p, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const jobOf = async (id) => (await call('GET', '/api/jobs')).body.jobs.find((j) => j.id === id);
const waitJob = (id) => until(async () => (await jobOf(id))?.status !== 'running');

before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  const r = await call('POST', '/api/settings', { agents: { bgtriage: { enabled: true } }, backgroundAgent: 'bgtriage' });
  assert.equal(r.body.ok, true);
});
after(async () => { release(); off(); await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const GOOD_NAME = '2026-01-01T00-00-00-000Z.json';
const three = (dir) => [
  ['GET', '/api/issues/triage?dir=' + encodeURIComponent(dir), null],
  ['POST', '/api/issues/triage', { dir }],
  ['POST', '/api/issues/triage/retry', { dir, file: GOOD_NAME }],
];

test('AC1.3 盤點 API 遇未知目錄或插件關閉一律拒絕、不寫檔不開 job', async () => {
  // 未知目錄：錯誤與既有 /api/issues/status 的 resolveDir 拒絕一致
  const ref = await call('POST', '/api/issues/status', { dir: DIR_U, id: 'X-1', status: 'done' });
  assert.equal(ref.body.ok, false);
  for (const [m, p, b] of three(DIR_U)) {
    const r = await call(m, p, b);
    assert.equal(r.status, ref.status, p); assert.deepEqual(r.body, ref.body, p);
  }
  for (const bad of ['', null, 123, '../x']) {
    const r = await call('POST', '/api/issues/triage', { dir: bad });
    assert.deepEqual(r.body, ref.body, String(bad));
  }
  // 插件關閉：回應與既有 /api/issues 寫入類的關閉回應一致
  assert.equal((await call('POST', '/api/plugins/toggle', { id: 'handoff', on: false })).body.ok, true);
  try {
    const offRef = await call('POST', '/api/issues/status', { dir: DIR_A, id: 'X-1', status: 'done' });
    assert.equal(offRef.body.ok, false); assert.match(offRef.body.error, /未啟用/);
    for (const [m, p, b] of three(DIR_A)) {
      const r = await call(m, p, b);
      assert.equal(r.status, offRef.status, p); assert.deepEqual(r.body, offRef.body, p);
    }
  } finally {
    assert.equal((await call('POST', '/api/plugins/toggle', { id: 'handoff', on: true })).body.ok, true);
  }
  // token／Host 守門照舊（安全底線 1）
  for (const [m, p, b] of three(DIR_A)) {
    assert.equal((await call(m, p, b, { 'content-type': 'application/json' })).status, 403, '沒帶 token ' + p);
    assert.equal((await call(m, p, b, { ...H, 'x-cc-token': 'wrong' })).status, 403, '錯的 token ' + p);
  }
  const host = await fetch(base + '/api/issues/triage?dir=' + encodeURIComponent(DIR_A), { headers: { ...H, origin: 'http://evil.example' } });
  assert.equal(host.status, 403, '跨來源 Origin 被擋');
  assert.deepEqual(walk(TRIAGE_ROOT), [], 'cc-client/triage/ 下沒有新檔');
  assert.equal(calls.length, 0, 'runner 沒被呼叫');
  assert.equal((await call('GET', '/api/jobs')).body.jobs.filter((j) => j.kind === 'triage').length, 0, '沒開 job');
});

test('AC11.3 同目錄不同寫法接上執行中的 job、結束後開新 job、retry 檔名不合法回 400', async () => {
  const D = DIR_D, D2 = D.toLowerCase().replace(/\\/g, '/');
  hold();
  // 1～3：同一筆 running job
  const r1 = await call('POST', '/api/issues/triage', { dir: D });
  assert.equal(r1.status, 200); assert.equal(r1.body.ok, true, JSON.stringify(r1.body));
  assert.ok(r1.body.jobId); assert.match(r1.body.file, /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/);
  const r2 = await call('POST', '/api/issues/triage', { dir: D2 });
  assert.equal(r2.status, 200); assert.equal(r2.body.ok, true, JSON.stringify(r2.body));
  assert.equal(r2.body.jobId, r1.body.jobId); assert.equal(r2.body.file, r1.body.file);
  const r3 = await call('POST', '/api/issues/triage/retry', { dir: D, file: r1.body.file });
  assert.equal(r3.status, 200, '不是 409'); assert.equal(r3.body.ok, true);
  assert.equal(r3.body.jobId, r1.body.jobId); assert.equal(r3.body.file, r1.body.file);
  await until(() => triageCalls() === 1);
  // 跑著時 GET：pending 不改成 AI 中斷，並帶出那筆 job
  const g = await call('GET', '/api/issues/triage?dir=' + encodeURIComponent(D2));
  assert.equal(g.body.file, r1.body.file); assert.equal(g.body.result.ai.status, 'pending');
  assert.deepEqual(g.body.job, { id: r1.body.jobId, file: r1.body.file });
  assert.equal(triageCalls(), 1, 'runner 只被呼叫 1 次');
  assert.deepEqual(ls(TRIAGE_ROOT), [P.folderOf(triageKey(D))], '只有一個子目錄');
  assert.deepEqual(ls(sub(D)), [r1.body.file], '只有一份結果檔');
  // 4：放行、等結束後再觸發 → 新 job
  release();
  await waitJob(r1.body.jobId);
  assert.equal((await jobOf(r1.body.jobId)).status, 'done');
  assert.deepEqual((await jobOf(r1.body.jobId)).result, { file: r1.body.file, status: 'ok' }, 'job 結果帶結果檔的檔名');
  await sleep(5); // 新一輪的 at 與上一份不同毫秒
  const r4 = await call('POST', '/api/issues/triage', { dir: D });
  assert.equal(r4.body.ok, true); assert.notEqual(r4.body.jobId, r1.body.jobId, '已結束的 job 不接');
  await waitJob(r4.body.jobId);
  assert.equal(triageCalls(), 2, 'runner 第 2 次被呼叫');
  // 5：retry 檔名不合法 → 400，不開 job、不寫檔
  const before5 = walk(path.dirname(TRIAGE_ROOT));
  for (const file of ['../x.json', 'abc.json', GOOD_NAME, '..\\' + GOOD_NAME, 'sub/' + GOOD_NAME]) {
    const r = await call('POST', '/api/issues/triage/retry', { dir: D, file });
    assert.equal(r.status, 400, file); assert.equal(r.body.ok, false, file);
  }
  assert.equal(triageCalls(), 2, 'runner 沒有多被呼叫');
  assert.deepEqual(walk(path.dirname(TRIAGE_ROOT)), before5, 'triage 子目錄以外沒有新檔');
  assert.equal(fs.existsSync(path.join(TRIAGE_ROOT, 'x.json')), false);
});

const snapOf = (dir, at) => ({ dir, key: triageKey(dir), at, conversations: [], issues: { open: [{ id: 'T-9', status: 'todo', owner: 'me', priority: '', next: '', waits: [] }], closed: [] }, git: { unpushed: 0, unpublished: false, commits: [], subjects: [], changes: [], changedCount: 0 } });
const resultOf = (dir, at, ai) => ({ version: 1, dir, key: triageKey(dir), at, snapshot: snapOf(dir, at), classified: [{ id: 'c-1', category: '保留', reason: '程式分類' }], trimmed: 0, ai });
const put = (dir, name, obj) => { fs.mkdirSync(sub(dir), { recursive: true }); fs.writeFileSync(path.join(sub(dir), name), JSON.stringify(obj)); };

test('AC11.2 重試 AI 只覆寫載入的那份、pending 但沒 job 在跑的當 AI 中斷照常重試、GET 帶上次比較', async () => {
  // 目錄甲：F1 較舊 ok、F2 較新 failed
  const F1 = '2026-12-01T10-00-00-000Z.json', F2 = '2026-12-02T10-00-00-000Z.json';
  put(DIR_A, F1, resultOf(DIR_A, '2026-12-01T10:00:00.000Z', { status: 'ok', order: [{ issueIds: ['T-9'], owner: '我', reason: '舊順序' }], verdicts: [], mismatches: [], startedAt: 'x', finishedAt: 'y' }));
  put(DIR_A, F2, resultOf(DIR_A, '2026-12-02T10:00:00.000Z', { status: 'failed', error: '逾時（10 分鐘）', startedAt: 'x', finishedAt: 'y' }));
  const f1Before = fs.readFileSync(path.join(sub(DIR_A), F1), 'utf8');
  const clsBefore = JSON.parse(fs.readFileSync(path.join(sub(DIR_A), F2), 'utf8')).classified;
  const n0 = triageCalls();
  const ra = await call('POST', '/api/issues/triage/retry', { dir: DIR_A, file: F2 });
  assert.equal(ra.status, 200); assert.equal(ra.body.ok, true, JSON.stringify(ra.body)); assert.equal(ra.body.file, F2);
  await waitJob(ra.body.jobId);
  assert.equal(triageCalls(), n0 + 1);
  const f2After = JSON.parse(fs.readFileSync(path.join(sub(DIR_A), F2), 'utf8'));
  assert.equal(f2After.ai.status, 'ok'); assert.deepEqual(f2After.classified, clsBefore, '程式分類和重試前相同');
  assert.equal(fs.readFileSync(path.join(sub(DIR_A), F1), 'utf8'), f1Before, 'F1 內容不變');
  assert.deepEqual(ls(sub(DIR_A)), [F1, F2], '檔案數量不變');
  const ga = await call('GET', '/api/issues/triage?dir=' + encodeURIComponent(DIR_A));
  assert.equal(ga.body.ok, true); assert.equal(ga.body.file, F2); assert.equal(ga.body.result.ai.status, 'ok');
  assert.equal(ga.body.compare.top.file, F1); assert.deepEqual(ga.body.compare.top.issueIds, ['T-9']);
  assert.equal(ga.body.job, null);

  // 目錄乙：F3 pending、沒有 job 在跑（模擬重啟）
  const F3 = '2026-12-03T10-00-00-000Z.json';
  put(DIR_B, F3, resultOf(DIR_B, '2026-12-03T10:00:00.000Z', { status: 'pending', startedAt: '2026-12-03T10:00:01.000Z' }));
  const gb = await call('GET', '/api/issues/triage?dir=' + encodeURIComponent(DIR_B));
  assert.equal(gb.body.file, F3); assert.equal(gb.body.result.ai.status, 'failed'); assert.equal(gb.body.result.ai.error, 'AI 中斷');
  assert.deepEqual(gb.body.compare, { stillOpen: [], top: { none: true } });
  assert.equal(JSON.parse(fs.readFileSync(path.join(sub(DIR_B), F3), 'utf8')).ai.status, 'pending', 'GET 不改檔');
  const n1 = triageCalls();
  const rb = await call('POST', '/api/issues/triage/retry', { dir: DIR_B, file: F3 });
  assert.equal(rb.status, 200, '不是 409'); assert.equal(rb.body.ok, true, JSON.stringify(rb.body)); assert.equal(rb.body.file, F3);
  await waitJob(rb.body.jobId);
  assert.equal(triageCalls(), n1 + 1, 'runner 被呼叫 1 次');
  assert.equal(JSON.parse(fs.readFileSync(path.join(sub(DIR_B), F3), 'utf8')).ai.status, 'ok');
  assert.deepEqual(ls(sub(DIR_B)), [F3], '子目錄沒有新增檔');
  // 大小寫不同仍是同一鍵；白名單內但還沒有結果檔的目錄回 null 三件
  const ge = await call('GET', '/api/issues/triage?dir=' + encodeURIComponent(DIR_B.toUpperCase()));
  assert.equal(ge.body.file, F3, '大小寫不同仍是同一鍵');
  const gn = await call('GET', '/api/issues/triage?dir=' + encodeURIComponent(DIR_E));
  assert.equal(gn.body.ok, true);
  assert.deepEqual({ file: gn.body.file, result: gn.body.result, compare: gn.body.compare, job: gn.body.job }, { file: null, result: null, compare: null, job: null });
});

// ===== T-032 S4：AC8.3 舊格式結果檔照樣讀得到 =====
test('AC8.3 GET 讀得到舊格式結果檔', async () => {
  const OLD = '2026-12-10T10-00-00-000Z.json';
  const ai = { status: 'ok', order: [{ issueIds: ['T-9'], owner: '我', reason: '舊格式' }], verdicts: [], mismatches: [], startedAt: 'x', finishedAt: 'y' };
  put(DIR_E, OLD, resultOf(DIR_E, '2026-12-10T10:00:00.000Z', ai));
  const g = await call('GET', '/api/issues/triage?dir=' + encodeURIComponent(DIR_E));
  assert.equal(g.status, 200);
  assert.equal(g.body.ok, true);
  assert.deepEqual(g.body.result.ai.order, ai.order);
  assert.equal(g.body.result.ai.route, undefined);
});

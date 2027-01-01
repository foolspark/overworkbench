// node --test v2/test/spec-devcost-routes.test.js — T-039 AC3.7：路由整份存檔點（logTicket、syncTicket、dev 動作）存檔後磁碟上的 devCost 仍在
// 拋棄式 CC_HOME 起真的 v2 server＋假 claude；usage-cli 在引擎外把 devCost 寫進磁碟，這裡在 await ISSUES.md 的空檔模擬那個寫入
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-devcost-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_HOME = HOME;
const RUNS = path.join(HOME, 'cc-client', 'spec', 'runs');
const DEV = { at: '2026-12-02T00:00:00.000Z', rounds: 1, sessions: ['a'], agent: 'claude', complete: true, slices: [{ id: 'S1', calls: 3, input: 1, cacheWrite: 2, cacheRead: 3, output: 4, total: 10 }], main: { calls: 1 }, finish: { calls: 2 }, unassigned: { calls: 0 } };
let srv, get, post, ws;
let onRun = () => {}; // 每次 WS 推來 run 事件時呼叫

const runJson = (id) => path.join(RUNS, id, 'run.json');
const onDisk = (id) => JSON.parse(fs.readFileSync(runJson(id), 'utf8'));
// usage-cli 的寫法：只寫 runs/<id>/devcost.json（不碰 run.json）
const putDev = (id) => fs.writeFileSync(path.join(RUNS, id, 'devcost.json'), JSON.stringify({ devCost: DEV }, null, 1));
// ticket 寫入替身：等測試把成本落盤（release）後才丟錯，錯誤分支一定在成本寫入之後才存檔
const routesMod = () => import('../../features/spec/server/spec.js');
async function failingTicket(kind) {
  const { specTicketIO } = await routesMod();
  const orig = specTicketIO[kind];
  let release, called = false;
  const gate = new Promise((r) => { release = r; });
  specTicketIO[kind] = async () => { called = true; await gate; throw new Error('假的 ISSUES.md 寫入失敗'); };
  return { release, called: () => called, restore: () => { specTicketIO[kind] = orig; } };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newProj = (name, issues) => {
  const dir = path.join(HOME, 'work', name);
  fs.mkdirSync(path.join(dir, 'docs', 'specs'), { recursive: true });
  if (issues !== undefined) fs.writeFileSync(path.join(dir, 'ISSUES.md'), issues);
  return fs.realpathSync(dir);
};
const BIG = '# ISSUES\n' + `${'無關的筆記 '.repeat(2000)}\n`.repeat(500); // 放大：讓 ISSUES.md 的讀寫拉長到看得到「還在寫」的那段時間
const settle = async (id) => {
  let r;
  for (let i = 0; i < 1000; i++) {
    r = (await get('/api/spec/runs/' + id)).run;
    if (r.status === 'waiting' && r.waiting?.confirm) { await post(`/api/spec/runs/${id}/answer`, {}); continue; }
    if (r.status === 'waiting' && r.waiting?.kind === 'continue' && r.waiting.step === 'plan' && r.input.mode === 'gate') { await post(`/api/spec/runs/${id}/continue`, {}); continue; }
    if (r.status !== 'running') break;
    await sleep(30);
  }
  return r;
};
const until = async (fn) => { let v; for (let i = 0; i < 300; i++) { v = fn(); if (v) return v; await sleep(30); } return v; };
const startRun = async (proj) => {
  const s = await post('/api/spec/runs', { raw: '匯出報表很慢', project: proj, mode: 'gate', model: 'haiku' });
  assert.equal(s.ok, true, s.error);
  return s.run.id;
};

before(async () => {
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { spec: true, handoff: true } }));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '20';
  process.env.FAKE_EASY = '1';
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  get = (p) => fetch(base + p, { headers: H }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  post = (p, b = {}) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${srv.token}`);
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'spec' && m.ev.type === 'run') onRun(m.ev.run); };
  await new Promise((r) => { ws.onopen = r; });
});
after(() => { try { ws?.close(); } catch { /* */ } srv?.shutdown(); delete process.env.FAKE_EASY; try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* Windows 偶爾還鎖著 */ } });

test('AC3.7 任一路由存檔都保留 devCost：原始碼斷言＋存檔點清單', () => {
  const src = fs.readFileSync(path.join(ROOT, 'features/spec/server/spec.js'), 'utf8').split(/\r?\n/);
  const sites = [];
  src.forEach((l, i) => { if (/store\.saveRun\(/.test(l)) sites.push({ line: i + 1, text: l.trim() }); });
  assert.equal(sites.length, 5, 'logTicket 2、syncTicket 2、dev 動作 1');
  for (const s of sites) assert.match(s.text, /^store\.mergeDevCost\(run\); store\.saveRun\(run\);$/, `spec.js:${s.line} 存檔前要先 mergeDevCost`);
  // 路由整份存檔只能用 run（記憶體物件）；清單附進證據
  console.log('AC3.7 spec.js 的 store.saveRun 呼叫點：\n' + sites.map((s) => `  spec.js:${s.line}  ${s.text}`).join('\n'));
});

test('AC3.7 logTicket（await upsertSpecTicket 期間磁碟寫入 devCost）：成功存檔後 devCost 仍在', async () => {
  const proj = newProj('lt-ok', BIG);
  let injected = false;
  onRun = (r) => { if (!injected && r.status === 'done' && !r.result?.issue) { injected = true; putDev(r.id); } };
  const id = await startRun(proj);
  await settle(id);
  const r = await until(() => { const x = onDisk(id); return x.result?.issue?.id && x; });
  onRun = () => {};
  assert.ok(injected, '有在 logTicket 還沒完成時寫入 devCost');
  assert.ok(r.result.issue.id, 'ticket 欄位照常寫入');
  assert.deepStrictEqual(r.devCost, DEV);
});

test('AC3.7 logTicket：upsertSpecTicket 丟錯的 catch 存檔後 devCost 仍在', async () => {
  const proj = newProj('lt-err', undefined);
  const stub = await failingTicket('upsert');
  try {
    const id = await startRun(proj);
    await settle(id);
    assert.ok(await until(() => stub.called()), 'logTicket 呼叫了 ticket 寫入');
    putDev(id); // 成本落盤（logTicket 正卡在 ticket 寫入）
    stub.release(); // 之後才丟錯
    const r = await until(() => { const x = onDisk(id); return x.result?.issue?.error && x; });
    assert.ok(r, '走到 catch，result.issue.error 有寫入');
    assert.match(r.result.issue.error, /假的 ISSUES\.md 寫入失敗/);
    assert.deepStrictEqual(r.devCost, DEV);
  } finally { stub.restore(); }
});

// 調整到 v1.1：回傳 run id；done 的推送（引擎最後一次存檔之後）到時呼叫 inject
async function adjustedRun(proj, inject) {
  const id = await startRun(proj);
  await settle(id);
  await until(() => onDisk(id).result?.issue);
  let r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  let injected = false;
  onRun = (x) => { if (!injected && x.id === id && x.status === 'done' && x.result?.version === 'v1.1' && x.result?.issue?.version !== 'v1.1') { injected = true; inject(id); } };
  assert.equal((await post(`/api/spec/runs/${id}/adjust`, { text: '把 AC2.1 的時間改成 60 秒' })).status, 200);
  r = await settle(id);
  if (r.waiting?.kind === 'questions') { await post(`/api/spec/runs/${id}/answer`, { endAsk: true }); r = await settle(id); }
  assert.equal(r.status, 'done', r.error);
  return { id, injected: () => injected };
}

test('AC3.7 syncTicket（await syncSpecTicket 期間磁碟寫入 devCost）：成功存檔後 devCost 仍在', async () => {
  const proj = newProj('st-ok', BIG);
  const { id, injected } = await adjustedRun(proj, putDev);
  const r = await until(() => { const x = onDisk(id); return x.result?.issue?.version === 'v1.1' && x; });
  onRun = () => {};
  assert.ok(injected(), '有在 syncTicket 還沒完成時寫入 devCost');
  assert.ok(r, '版本欄同步完成（ticket 欄位照常寫入）');
  assert.deepStrictEqual(r.devCost, DEV);
});

test('AC3.7 syncTicket：syncSpecTicket 丟錯的 catch 存檔後 devCost 仍在', async () => {
  const proj = newProj('st-err', BIG);
  // 替身在調整前就換上：syncTicket 進來後卡在替身，等 v1.1 done 推播時測試先把成本落盤、再放行丟錯
  const stub = await failingTicket('sync');
  try {
    const { id, injected } = await adjustedRun(proj, (rid) => { assert.ok(stub.called(), 'syncTicket 已在等替身'); putDev(rid); stub.release(); });
    const r = await until(() => { const x = onDisk(id); return x.result?.issue?.error && x; });
    onRun = () => {};
    assert.ok(injected());
    assert.ok(r, '走到 catch，result.issue.error 有寫入');
    assert.match(r.result.issue.error, /假的 ISSUES\.md 寫入失敗/);
    assert.deepStrictEqual(r.devCost, DEV);
  } finally { onRun = () => {}; stub.restore(); }
});

test('T-039 usage-cli 在工作台之外回填成本（devcost.json）：伺服器推送更新後的 run 給開著的面板', async () => {
  const proj = newProj('cost-watch', undefined);
  const id = await startRun(proj);
  await settle(id);
  await until(() => onDisk(id).result?.issue);
  let got = null;
  onRun = (r) => { if (r.id === id && r.devCost) got = r; };
  try {
    putDev(id);
    const r = await until(() => got);
    assert.ok(r, '收到帶 devCost 的 run 推送');
    assert.deepStrictEqual(r.devCost, DEV);
  } finally { onRun = () => {}; }
});

test('AC3.7 dev 動作：整份存檔後 devCost 仍在；沒有 devCost 的 run 不多出 devCost 鍵', async () => {
  const proj = newProj('dev', undefined);
  const id = await startRun(proj);
  await settle(id);
  await until(() => onDisk(id).result?.issue);
  assert.ok(!('devCost' in onDisk(id)), '沒有 devCost：存檔後仍沒有這個鍵');
  assert.equal((await post(`/api/spec/runs/${id}/dev`)).status, 200);
  assert.ok(onDisk(id).dev?.at, '開發時間照舊寫入');
  assert.ok(!('devCost' in onDisk(id)), '沒有 devCost：dev 存檔後不多出鍵');
  const id2 = await startRun(newProj('dev2', undefined));
  await settle(id2);
  await until(() => onDisk(id2).result?.issue);
  putDev(id2);
  assert.equal((await post(`/api/spec/runs/${id2}/dev`)).status, 200);
  assert.ok(onDisk(id2).dev?.at);
  assert.deepStrictEqual(onDisk(id2).devCost, DEV);
});

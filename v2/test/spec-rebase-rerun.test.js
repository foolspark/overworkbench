// node --test v2/test/spec-rebase-rerun.test.js — T-027 S7：整份重跑（POST rebase-rerun → engine.rebaseRerun → 含新需求調整 adjust full）
// 與判讀摘要 judgeSummary 的截斷、篩選（R17）。
// 拋棄式 CC_HOME 真的起 v2 server；目標專案是暫存 git repo（英文資料夾名），不碰真的專案；假 claude 用 spec-fake-claude.js。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgeSummary, REBASE_SUMMARY_MAX } from '../core/spec/flow/rebase.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-spec-rerun-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_HOME = HOME;
const TMP = path.join(HOME, 'work');
let srv, post;

before(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { spec: true, handoff: true } }));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  process.env.FAKE_EASY = '1';
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  post = (p, b = {}) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
});
// 逐檔 unlink 再 rmdir：Node 25 的 rmSync 遇到中文檔名會靜默失敗
function rmTree(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) { for (const n of fs.readdirSync(p)) rmTree(path.join(p, n)); try { fs.rmdirSync(p); } catch { /* */ } }
  else { try { fs.chmodSync(p, 0o666); fs.unlinkSync(p); } catch { /* */ } }
}
after(() => {
  srv?.shutdown();
  delete process.env.FAKE_EASY;
  setTimeout(() => rmTree(HOME), 300).unref?.();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const routesMod = () => import('../../features/spec/server/spec.js');
const engineOf = async () => (await routesMod()).specEngineRef.engine;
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
const commit = (dir, rel, text, msg) => { put(dir, rel, text); git(dir, 'add', '-A', '--', rel); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD'); };
const headerHash = (md) => (String(md).match(/基準 commit：`([0-9a-f]+)`/) || [])[1];
const changelog = (md) => { const L = String(md).split('\n'), i = L.indexOf('## 變更紀錄'); if (i < 0) return []; let j = i + 1; while (j < L.length && !L[j].startsWith('## ')) j++; return L.slice(i + 1, j).filter(Boolean); };
const today = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const runFile = (id) => path.join(HOME, 'cc-client', 'spec', 'runs', id, 'run.json');
const readRun = (id) => JSON.parse(fs.readFileSync(runFile(id), 'utf8'));
const saveRun = (run) => fs.writeFileSync(runFile(run.id), JSON.stringify(run, null, 1));

async function settle(id, ms = 40000) {
  const engine = await engineOf(), { specLogging } = await routesMod();
  for (let t = 0; t < ms; t += 30) {
    const r = readRun(id);
    if (r.status !== 'running' && !engine.active.has(id) && !specLogging.has(id) && (r.status !== 'done' || r.result?.issue)) return r;
    await sleep(30);
  }
  throw new Error('等太久：' + id);
}

test('AC17.1 整份重跑接到含新需求調整並以 T 為基準', async () => {
  const dir = repo('ac171');
  const A = git(dir, 'rev-parse', 'HEAD');
  const res0 = await post('/api/spec/runs', { raw: '匯出報表很慢，有時候還會失敗。', project: dir, ticketId: 'T-971', mode: 'auto', model: 'haiku' });
  assert.equal(res0.ok, true, res0.error);
  const r0 = await settle(res0.run.id);
  assert.equal(r0.status, 'done', r0.error);
  assert.equal(r0.result.version, 'v1');
  assert.equal(r0.result.head, A);
  const T = commit(dir, 'src/a.js', 'export const a = 2;\n', 'feat: 匯出改成背景工作');
  // 判讀完成（判讀本身是 S5 的範圍，這裡直接寫結果）：一半以上 AC 需改 → 建議整份重跑
  const ids = r0.steps.spec.out.acceptance.map((a) => a.id);
  const items = ids.map((id, i) => ({ id, verdict: i % 2 === 0 ? '需改' : '不受影響', commits: [], reason: i % 2 === 0 ? '匯出改成背景工作，同步回應的 AC 要改' : '沒有相關改動' }));
  const ratio = items.filter((x) => x.verdict === '需改').length / ids.length;
  const r1 = readRun(r0.id);
  r1.rebase = { status: 'done', token: 't-171', from: A, to: T, detect: { ok: true, reason: '', base: A, head: T }, judge: { items, overturned: [{ decision: 'D1', reason: '改成背景工作', commits: [] }], conflicts: [] }, ratio, suggest: 'rerun', error: null, at: new Date().toISOString() };
  saveRun(r1);
  const U = commit(dir, 'other/x.txt', 'u\n', 'chore: 判讀之後又一筆');
  assert.notEqual(U, T);

  const res = await post(`/api/spec/runs/${r0.id}/rebase-rerun`);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.run.adjusting.full, true, 'engine 用 full:true 開始調整');
  assert.equal(res.run.adjusting.kind, '重審');
  assert.deepEqual(res.run.adjusting.rebase, { from: A, to: T });
  assert.equal(res.run.adjusting.text, judgeSummary(r1.rebase), 'text 是判讀摘要');
  assert.ok(['pending', 'running'].includes(res.run.steps.classify.status), `從第 1 步重跑（${res.run.steps.classify.status}）`);
  const r = await settle(r0.id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.result.version, 'v1.1');
  assert.equal(r.result.head, T, 'run.result.head 是 T（不是判讀之後的 U）');
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(T.startsWith(headerHash(md)), `檔頭 ${headerHash(md)} 是 T 的前綴`);
  assert.ok(!U.startsWith(headerHash(md)));
  const last = r.adjustments.at(-1);
  assert.equal(last.kind, '重審');
  assert.equal(last.full, true);
  assert.equal(last.from, A);
  assert.equal(last.to, T);
  assert.equal(last.version, 'v1.1');
  assert.equal(last.ratio, ratio);
  assert.equal(last.suggest, 'rerun');
  const cl = changelog(md);
  assert.ok(cl.some((l) => new RegExp(`^- v1\\.1 ${today()} 重審（整份重跑）：自 ${A.slice(0, 7)}\\.\\.${T.slice(0, 7)}（(新決策 D\\d+(–D\\d+)?|無新決策)）$`).test(l)), cl.join('\n'));
  assert.equal(r.rebase.status, 'applied');
  assert.equal(r.rebase.appliedVersion, 'v1.1');
});

// 判讀摘要（R17）：只放需改／已被取代、推翻、衝突，每條一行，總長 ≤ REBASE_SUMMARY_MAX，超過時結尾「…其餘見判讀報告」
const reason80 = (i) => `第 ${i} 條：${'匯出逾時的閘道設定已改成六十秒並改為背景工作，這條 AC 的秒數與回應方式都要跟著修改，'.repeat(2)}`.slice(0, 80);
const rb = (judge) => ({ status: 'done', from: 'a'.repeat(40), to: 'b'.repeat(40), judge });

test('AC17.2 重跑摘要截在 2000 字內', () => {
  assert.equal(REBASE_SUMMARY_MAX, 2000);
  const items = Array.from({ length: 60 }, (_, i) => ({ id: `AC${i + 1}.1`, verdict: '需改', commits: [], reason: reason80(i + 1) }));
  assert.equal(items[0].reason.length, 80);
  const s = judgeSummary(rb({ items, overturned: [], conflicts: [] }));
  assert.ok(s.length <= 2000, `長度 ${s.length}`);
  assert.ok(s.endsWith('…其餘見判讀報告'), s.slice(-30));
  assert.ok(s.split('\n').length > 2, '截斷前仍放進多條');
});

test('AC17.3 重跑摘要只放需改、取代、推翻與衝突', () => {
  const items = [
    { id: 'AC1.1', verdict: '需改', commits: [], reason: '秒數改了' },
    { id: 'AC1.2', verdict: '需改', commits: [], reason: '回應改成背景工作' },
    { id: 'AC2.1', verdict: '已被取代', commits: [], reason: '功能已另外做掉' },
    { id: 'AC2.2', verdict: '不受影響', commits: [], reason: 'UNAFFECTED-1' },
    { id: 'AC3.1', verdict: '不受影響', commits: [], reason: 'UNAFFECTED-2' },
    { id: 'AC3.2', verdict: '不受影響', commits: [], reason: 'UNAFFECTED-3' },
  ];
  const s = judgeSummary(rb({ items, overturned: [{ decision: 'D2', reason: '改成背景工作', commits: [] }], conflicts: [{ text: '新的匯出排程和 R3 衝突', commits: [] }] }));
  const L = s.split('\n');
  assert.equal(L.length, 5, s);
  assert.ok(!/UNAFFECTED|AC2\.2|AC3\.1|AC3\.2/.test(s), '不含不受影響的條目');
  for (const k of ['AC1.1', 'AC1.2', 'AC2.1', 'D2', '新的匯出排程和 R3 衝突']) assert.ok(s.includes(k), k);
});

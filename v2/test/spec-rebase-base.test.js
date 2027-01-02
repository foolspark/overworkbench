// node --test v2/test/spec-rebase-base.test.js — T-027 S1：基準 commit 存進 run.result.head、舊紀錄解析基準（resolveBase）、
// 調整／寫回沿用原基準（baseFor）、版號 nextMinor（rebaseOnly 不計）、取消調整依 hadVersions 還原 versions。
// 前段是特性測試（B1–B5、B17，鎖住改動前的行為），後段是 AC 測試。只碰拋棄式 CC_HOME、暫存 git repo 與假 claude。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import * as PL from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const rebaseMod = () => import('../core/spec/flow/rebase.js'); // 新模組：動態載入，還沒實作時只讓用到它的測試紅
let tmp, store, engine, promptLog;
const ENV_KEYS = ['FAKE_FAIL', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_STALE_VER', 'FAKE_FOLLOWUP', 'FAKE_FIX', 'FAKE_ESCAPE', 'FAKE_FIX5'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, o); };

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-rebase-base-'));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  delete process.env.FAKE_ARGS_LOG;
  promptLog = path.join(tmp, 'prompt.log');
  process.env.FAKE_PROMPT_LOG = promptLog;
  store = createStore(path.join(tmp, 'data'));
  engine = PL.createEngine({ store, runClaude });
});
// 逐檔 unlink 再 rmdir：Node 25 的 rmSync 遇到中文檔名（docs/specs 底下的 spec 檔）會靜默失敗、留下暫存資料夾
function rmTree(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) { for (const n of fs.readdirSync(p)) rmTree(path.join(p, n)); try { fs.rmdirSync(p); } catch { /* */ } }
  else { try { fs.chmodSync(p, 0o666); fs.unlinkSync(p); } catch { /* */ } }
}
after(() => { setEnv(); delete process.env.FAKE_PROMPT_LOG; rmTree(tmp); });

// ── 暫存 git repo ──
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const put = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const CL = 'v2/plugins/x/claude/.claude-plugin/plugin.json';
function repo(name, files = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  put(dir, 'src/a.js', 'export const a = 1;\n');
  for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, rel = 'other/x.txt', text = String(Date.now() + Math.random())) => { put(dir, rel, text); git(dir, 'add', '.'); git(dir, 'commit', '-qm', `c ${rel}`); return git(dir, 'rev-parse', 'HEAD'); };
const fullHead = (dir) => git(dir, 'rev-parse', 'HEAD');
const headerHash = (md) => (String(md).match(/基準 commit：`([0-9a-f]+)`/) || [])[1];
const logHash = (md) => (String(md).match(/`git log ([0-9a-f]+)\.\.HEAD/) || [])[1];

// ── 跑流程（gate＋FAKE_EASY：只有一題可回頭的題，照預設帶過）──
async function until(id, ok, ms = 30000) {
  const t0 = Date.now();
  for (;;) {
    const r = store.loadRun(id);
    if (r && ok(r) && !engine.active.has(id)) return r;
    if (Date.now() - t0 > ms) throw new Error('等太久：' + JSON.stringify({ status: r?.status, waiting: r?.waiting, error: r?.error }));
    await new Promise((res) => setTimeout(res, 20));
  }
}
const settle = (id) => until(id, (x) => x.status !== 'running');
const finish = async (id) => {
  let r = await settle(id);
  for (let i = 0; i < 20 && r.status === 'waiting'; i++) {
    if (r.waiting.kind === 'continue') engine.cont(id, {});
    else if (r.waiting.kind === 'review') engine.reviewChoice(id, { choice: 'write' });
    else engine.answer(id, { endAsk: true });
    r = await settle(id);
  }
  return r;
};
const input = (project, ticketId) => ({ raw: '匯出報表很慢，有時候還會失敗。', source: {}, project, ticketId, mode: 'gate', model: 'haiku', owner: '測試者' });
async function doneRun(project, ticketId, env = { FAKE_EASY: '1' }) {
  setEnv(env);
  const r = await finish(engine.start(input(project, ticketId)).id);
  assert.equal(r.status, 'done', r.error);
  return r;
}
async function adjustDone(id, opts = { text: '把 AC2.1 的時間改成 60 秒' }, env = { FAKE_EASY: '1' }) {
  setEnv(env);
  engine.adjust(id, opts);
  const r = await finish(id);
  assert.equal(r.status, 'done', r.error);
  return r;
}
const REPLY = [{ gap: 'GAP-1', question: 'GAP-1〔切片 S1〕通知寄給誰？', choice: 'B', text: '主管' }];
const promptCount = () => (fs.existsSync(promptLog) ? fs.readFileSync(promptLog, 'utf8').split('\n').filter(Boolean).length : 0);
const trashCount = () => { const t = path.join(store.dataDir, 'trash'); return fs.existsSync(t) ? fs.readdirSync(t).length : 0; };
const rejects = async (fn, status, re) => assert.rejects(async () => fn(), (e) => e.status === status && re.test(e.message));

// ════ 特性測試（改動前就該是綠燈）════
test('B1 特性：一般調整只收 done、內容必填且有上限，從第 3 步重跑並覆寫原檔升 v1.1', async () => {
  const dir = repo('b1');
  const r0 = await doneRun(dir, 'T-901');
  await rejects(() => engine.adjust(r0.id, { text: '  ' }), 400, /請先寫要調整的內容/);
  await rejects(() => engine.adjust(r0.id, { text: 'x'.repeat(2001) }), 400, /上限 2000 字/);
  setEnv({ FAKE_EASY: '1' });
  const pending = engine.start(input(dir, 'T-902'));
  await rejects(() => engine.adjust(pending.id, { text: '改一下' }), 409, /只有已完成的 spec 才能調整/);
  await settle(pending.id);
  const classify0 = r0.steps.classify, scan0 = r0.steps.scan;
  const r = await adjustDone(r0.id);
  assert.deepEqual(r.steps.classify, classify0, '分類保留');
  assert.deepEqual(r.steps.scan, scan0, '掃描保留');
  assert.equal(r.result.file, r0.result.file, '覆寫原檔');
  assert.equal(r.result.version, 'v1.1');
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /^# SPEC T-901 v1\.1：/);
  assert.ok(r.decisions.length >= r0.decisions.length && r0.decisions.every((d, i) => r.decisions[i].id === d.id), '原決策保留');
});

test('B2 特性：第一次調整就取消時完整還原並刪掉 versions', async () => {
  const r0 = await doneRun(repo('b2'), 'T-903');
  setEnv({ FAKE_EASY: '1' });
  engine.adjust(r0.id, { text: '把 AC2.1 的時間改成 60 秒' });
  const w = await settle(r0.id);
  assert.equal(w.status, 'waiting');
  const c = engine.cancel(r0.id);
  assert.equal(c.status, 'done'); assert.equal(c.adjusting, null);
  assert.equal(c.versions, undefined);
  assert.deepEqual(c.result, r0.result);
  assert.deepEqual(c.decisions, r0.decisions);
});

test('B3 特性：含新需求的調整從步驟 1 重跑', async () => {
  const r0 = await doneRun(repo('b3'), 'T-904');
  setEnv({ FAKE_EASY: '1' });
  const r = engine.adjust(r0.id, { text: '新增需求：匯出完成後也要寄信', full: true });
  assert.equal(r.adjusting.full, true);
  assert.ok(['pending', 'running'].includes(r.steps.classify.status), '分類回到待跑');
  assert.ok(r.adjusting.carry, '帶上次的題目與決策供沿用');
  const d = await finish(r0.id);
  assert.equal(d.status, 'done', d.error);
  assert.equal(d.result.version, 'v1.1');
});

test('B4 特性：寫回待辦回覆不叫 AI、回覆寫成決策並升 v1.n', async () => {
  const r0 = await doneRun(repo('b4'), 'T-905');
  const n0 = promptCount();
  const r = await engine.writeback(r0.id, REPLY);
  assert.equal(promptCount(), n0, '沒有呼叫 claude');
  assert.equal(r.result.version, 'v1.1');
  const d = r.decisions[r.decisions.length - 1];
  assert.deepEqual([d.q, d.choice, d.basis], ['GAP-1', 'B', '待辦回覆']);
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /- v1\.1 \S+ 調整：寫回待辦回覆：GAP-1/);
});

test('B5 特性：覆寫先備份到 trash，原檔不存在就略過備份照寫', async () => {
  const r0 = await doneRun(repo('b5'), 'T-906');
  const t0 = trashCount();
  await engine.writeback(r0.id, REPLY);
  assert.equal(trashCount() - t0, 1, '舊檔進 trash');
  fs.unlinkSync(r0.result.file); // 不用 rmSync：Node 25 刪中文路徑會靜默失敗
  assert.ok(!fs.existsSync(r0.result.file));
  const r = await engine.writeback(r0.id, [{ ...REPLY[0], gap: 'GAP-2' }]);
  assert.equal(trashCount() - t0, 1, '原檔不存在不備份');
  assert.ok(fs.existsSync(r.result.file), '照寫');
});

test('B17 特性：版號 v1.n 依序遞增（調整 v1.1、寫回 v1.2）', async () => {
  const r0 = await doneRun(repo('b17'), 'T-907');
  const a = await adjustDone(r0.id);
  assert.equal(a.result.version, 'v1.1');
  const b = await engine.writeback(r0.id, REPLY);
  assert.equal(b.result.version, 'v1.2');
  assert.deepEqual(b.adjustments.map((x) => x.version), ['v1.1', 'v1.2']);
});

// ════ AC 測試 ════
const HDR = (h) => `# SPEC T-1 v1：x\n\n> 凍結：2026-12-14｜負責人：t｜基準 commit：${h}｜模式：全自動\n> 程式碼才是現況。\n\n## 需求\n- **R1** x\n`;

test('AC1.1 寫檔時把 HEAD 存進 run.result.head', async () => {
  const dir = repo('ac11');
  const X = fullHead(dir);
  const r = await doneRun(dir, 'T-911');
  assert.equal(r.result.head, X);
  const h = headerHash(fs.readFileSync(r.result.file, 'utf8'));
  assert.ok(h && X.startsWith(h), `檔頭 ${h} 是 ${X} 的前綴`);
});

test('AC1.2 舊紀錄依序從 result.head、磁碟檔頭、markdown 解析基準', async () => {
  const { resolveBase } = await rebaseMod();
  const dir = repo('ac12');
  const A = fullHead(dir), B = commit(dir), H = commit(dir);
  let touched = 0;
  const gitObj = { get head() { touched++; return A; } };
  const file = path.join(tmp, 'ac12-spec.md');
  fs.writeFileSync(file, HDR(`\`${B.slice(0, 7)}\``));
  // 情況一：磁碟檔頭 B、markdown 檔頭 A
  const one = { input: { project: dir }, git: gitObj, result: { file, version: 'v1', date: '2026-12-14' }, steps: { spec: { markdown: HDR(`\`${A.slice(0, 7)}\``) } } };
  assert.deepEqual(await resolveBase(one, dir), { hash: B, source: 'file', reason: '' });
  // 情況二：磁碟檔已刪，markdown 檔頭 A
  const two = { ...one, result: { ...one.result, file: path.join(tmp, 'ac12-gone.md') } };
  assert.deepEqual(await resolveBase(two, dir), { hash: A, source: 'markdown', reason: '' });
  // 情況三：result.head＝H
  const three = { ...one, result: { ...one.result, head: H } };
  assert.deepEqual(await resolveBase(three, dir), { hash: H, source: 'result', reason: '' });
  assert.equal(touched, 0, '沒有讀 run.git.head');
});

test('AC1.3 基準 commit 不存在時當作沒有基準', async () => {
  const { resolveBase } = await rebaseMod();
  const dir = repo('ac13');
  const file = path.join(tmp, 'ac13-spec.md');
  fs.writeFileSync(file, HDR('`deadbee`'));
  const run = { input: { project: dir }, result: { file, version: 'v1' }, steps: { spec: {} } };
  const r = await resolveBase(run, dir);
  assert.equal(r.hash, null);
  assert.equal(r.reason, '基準 commit 不存在（可能已 rebase）');
  // 完整 40 碼也一樣
  fs.writeFileSync(file, HDR('`' + 'deadbeef'.repeat(5) + '`'));
  assert.equal((await resolveBase(run, dir)).reason, '基準 commit 不存在（可能已 rebase）');
});

test('AC1.4 非 git 專案、格式壞掉或檔案不存在時不能偵測', async () => {
  const { resolveBase } = await rebaseMod();
  const plain = path.join(tmp, 'ac14-plain');
  fs.mkdirSync(plain, { recursive: true });
  const dir = repo('ac14');
  const A = fullHead(dir);
  const f = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };
  // (a) 非 git 專案（檔頭還寫著 hash 也一樣）
  const a = await resolveBase({ input: { project: plain }, result: { file: f('ac14a.md', HDR(`\`${A.slice(0, 7)}\``)) }, steps: { spec: {} } }, plain);
  // (b) 檔頭寫「非 git 專案」
  const b = await resolveBase({ input: { project: dir }, result: { file: f('ac14b.md', HDR('非 git 專案')) }, steps: { spec: {} } }, dir);
  // (c) 檔頭基準 commit 被改成無法解析的格式
  const c = await resolveBase({ input: { project: dir }, result: { file: f('ac14c.md', HDR('`這不是-hash!`')) }, steps: { spec: {} } }, dir);
  // (d) 沒有 result.head、沒有 markdown、result.file 已刪
  const d = await resolveBase({ input: { project: dir }, result: { file: path.join(tmp, 'ac14-gone.md') }, steps: { spec: {} } }, dir);
  for (const x of [a, b, c, d]) assert.equal(x.hash, null);
  assert.deepEqual([a.reason, b.reason, c.reason, d.reason], ['非 git 專案', '非 git 專案', '檔頭基準 commit 無法解析', '找不到基準 commit']);
});

test('AC2.1 一般調整沿用原基準不前移', async () => {
  const dir = repo('ac21');
  const A = fullHead(dir);
  const r0 = await doneRun(dir, 'T-921');
  const C = commit(dir);
  assert.notEqual(C, A);
  const r = await adjustDone(r0.id);
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(A.startsWith(headerHash(md)), `檔頭 ${headerHash(md)} 仍是 A`);
  assert.ok(A.startsWith(logHash(md)), 'git log 指令仍是 A');
  assert.equal(r.result.head, A);
  assert.equal(r.result.version, 'v1.1');
});

test('AC2.2 寫回待辦回覆沿用原基準', async () => {
  const dir = repo('ac22');
  const A = fullHead(dir);
  const r0 = await doneRun(dir, 'T-922');
  commit(dir);
  const r = await engine.writeback(r0.id, REPLY);
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(A.startsWith(headerHash(md)), `檔頭 ${headerHash(md)} 仍是 A（不是寫回當下的 HEAD）`);
  assert.equal(r.result.head, A);
  assert.equal(store.loadRun(r0.id).result.head, A);
});

test('AC2.3 一般調整的版號表與 heads.write 用原基準', async () => {
  const X = '1.0.6', Y = '1.0.7'; // X＝假 claude 在 FAKE_STALE_VER 下修訂後寫死的版號
  const dir = repo('ac23', { [CL]: JSON.stringify({ name: 'cc-x', version: X }) });
  const A = fullHead(dir);
  const r0 = await doneRun(dir, 'T-923');
  put(dir, CL, JSON.stringify({ name: 'cc-x', version: Y })); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'bump');
  // 第 5 步的 spec 寫死 X：FAKE_STALE_VER 讓細分多一條 AC 寫死 Claude 端 plugin.json 的版號（修訂後是 X）
  setEnv({ FAKE_EASY: '1', FAKE_STALE_VER: '1' });
  engine.adjust(r0.id, { text: '把 AC2.1 的時間改成 60 秒' });
  const r = await finish(r0.id);
  assert.equal(r.status, 'done', r.error);
  const lint = r.steps.spec.lint;
  const ver = lint.find((x) => x.item === '寫死的版號符合基準 commit');
  assert.ok(ver, '有版號表（versionTable 收到原基準）' + JSON.stringify(lint));
  assert.equal(ver.ok, true, '版號檢查沒有 fail');
  assert.ok(!lint.some((x) => x.item === '掃描和寫檔時的基準 commit 相同'), 'heads.write 等於掃描時的原基準 A，不提醒 HEAD 不同');
  assert.ok(A.startsWith(headerHash(fs.readFileSync(r.result.file, 'utf8'))));
});

test('AC2.4 含新需求的整份重跑前移基準', async () => {
  const dir = repo('ac24');
  const r0 = await doneRun(dir, 'T-924');
  const C = commit(dir);
  const r = await adjustDone(r0.id, { text: '新增需求：匯出完成後也要寄一份到共用信箱', full: true });
  assert.ok(C.startsWith(headerHash(fs.readFileSync(r.result.file, 'utf8'))), '檔頭基準變成 C');
  assert.equal(r.result.head, C);
});

test('AC2.5 原基準不存在時調整退回當下 HEAD', async () => {
  const dir = repo('ac25', { 'package.json': JSON.stringify({ name: 'p', version: '0.1.0' }) });
  const A = fullHead(dir);
  const r0 = await doneRun(dir, 'T-925');
  const C = commit(dir);
  const ghost = 'deadbeef'.repeat(5);
  // 檔頭（磁碟檔與 markdown）改成 repo 裡不存在的 hash，拿掉 result.head
  const swap = (md) => md.replaceAll(headerHash(md), ghost);
  fs.writeFileSync(r0.result.file, swap(fs.readFileSync(r0.result.file, 'utf8')));
  const x = store.loadRun(r0.id);
  x.steps.spec.markdown = swap(x.steps.spec.markdown);
  delete x.result.head;
  store.saveRun(x);
  const r = await adjustDone(r0.id);
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(C.startsWith(headerHash(md)), `檔頭 ${headerHash(md)} 是 C 的前綴`);
  assert.equal(r.result.head, C);
  assert.equal(r.adjustments[r.adjustments.length - 1].baseLost, true);
  const lint = r.steps.spec.lint;
  assert.ok(lint.find((l) => l.item === '寫死的版號符合基準 commit'), 'versionTable 收到 C（版號表不是空的）');
  const short = git(dir, 'rev-parse', '--short', C);
  const w = lint.find((l) => l.item === '掃描和寫檔時的基準 commit 相同');
  assert.ok(w && w.note.includes(short) && !/null|undefined/.test(w.note), 'heads.write 是 C、不是 null：' + JSON.stringify(w));
  assert.ok(!A.startsWith(headerHash(md)));
});

// ── 版號與 versions（R21）──
const ONLY = (from, to) => ({ kind: '重審', rebaseOnly: true, version: 'v1', date: '2026-12-14', from, to, decisions: [] });
const injectRebaseOnly = (id, dir) => { const x = store.loadRun(id); const h = fullHead(dir); x.adjustments = [...(x.adjustments || []), ONLY(h, h)]; store.saveRun(x); return x; };

test('nextMinor：rebaseOnly 不計入版號', () => {
  assert.equal(typeof PL.nextMinor, 'function', 'pipeline.js export nextMinor');
  assert.equal(PL.nextMinor({}), 'v1.1');
  assert.equal(PL.nextMinor({ adjustments: [ONLY('a', 'a')] }), 'v1.1');
  assert.equal(PL.nextMinor({ adjustments: [{ version: 'v1.1' }, ONLY('a', 'a'), { version: 'v1.2' }] }), 'v1.3');
});

test('AC21.1 只換基準不佔版號', async () => {
  const dir = repo('ac211');
  const r0 = await doneRun(dir, 'T-931');
  injectRebaseOnly(r0.id, dir);
  const a = await adjustDone(r0.id);
  assert.equal(a.result.version, 'v1.1');
  const b = await engine.writeback(r0.id, REPLY);
  assert.equal(b.result.version, 'v1.2');
});

test('AC21.2 先只換基準再第一次調整取消時刪掉 versions', async () => {
  const dir = repo('ac212');
  const r0 = await doneRun(dir, 'T-932');
  const x = injectRebaseOnly(r0.id, dir);
  assert.equal(x.versions, undefined, 'rebaseOnly 不建立 run.versions');
  setEnv({ FAKE_EASY: '1' });
  engine.adjust(r0.id, { text: '把 AC2.1 的時間改成 60 秒' });
  assert.equal((await settle(r0.id)).status, 'waiting');
  const c = engine.cancel(r0.id);
  assert.equal(c.versions, undefined, 'hadVersions=false → 刪掉 versions');
  assert.equal(c.adjustments.length, 1);
  assert.equal(c.adjustments[0].rebaseOnly, true);
  assert.equal(c.result.version, 'v1');
  assert.equal(store.loadRun(r0.id).versions, undefined);
});

test('AC21.3 已有 versions 時取消不刪', async () => {
  const dir = repo('ac213');
  const r0 = await doneRun(dir, 'T-933');
  const a = await adjustDone(r0.id);
  assert.ok(a.versions);
  const v0 = structuredClone(a.versions);
  setEnv({ FAKE_EASY: '1' });
  engine.adjust(r0.id, { text: '把 AC2.2 也改一下' });
  assert.equal((await settle(r0.id)).status, 'waiting');
  const c = engine.cancel(r0.id);
  assert.deepEqual(c.versions, v0);
  assert.equal(c.result.version, 'v1.1');
});

test('AC21.4 舊快照沒有 hadVersions 時照舊判斷', async () => {
  const dir = repo('ac214');
  const r0 = await doneRun(dir, 'T-934');
  setEnv({ FAKE_EASY: '1' });
  engine.adjust(r0.id, { text: '把 AC2.1 的時間改成 60 秒' });
  assert.equal((await settle(r0.id)).status, 'waiting');
  const x = store.loadRun(r0.id);
  delete x.adjusting.base.hadVersions; delete x.adjusting.base.rebase; // 模擬升級前就開始的調整
  assert.equal(x.versions.length, 1);
  assert.equal((x.adjustments || []).length, 0);
  store.saveRun(x);
  const c = engine.cancel(r0.id);
  assert.equal(c.versions, undefined);
  assert.equal(c.status, 'done');
});

test('restoreAdjust：快照存 hadVersions 與調整前的 run.rebase，取消時還原 run.rebase', async () => {
  const dir = repo('rst');
  const r0 = await doneRun(dir, 'T-935');
  const x = store.loadRun(r0.id);
  const h = fullHead(dir);
  x.rebase = { status: 'done', token: 't1', from: h, to: h, detect: null, judge: null, ratio: 0, suggest: 'revise', error: null, at: '2026-12-14T00:00:00Z' };
  store.saveRun(x);
  setEnv({ FAKE_EASY: '1' });
  const a = engine.adjust(r0.id, { text: '把 AC2.1 的時間改成 60 秒' });
  assert.equal(a.adjusting.base.hadVersions, false);
  assert.deepEqual(a.adjusting.base.rebase, x.rebase);
  await settle(r0.id);
  const y = store.loadRun(r0.id); y.rebase = { ...y.rebase, status: 'cancelled' }; store.saveRun(y); // 調整中被改掉也要還原
  const c = engine.cancel(r0.id);
  assert.deepEqual(c.rebase, x.rebase);
});

// node --test v2/test/spec-howwhy.test.js — T-007 S2：掃描的 how／why（git 查證 whyRecord 來源、渲染、步驟 2 卡片、假 claude 新欄位）
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSources, traceSource, gitInfo, recentLog } from '../core/spec/git.js';
import { renderSpec } from '../core/spec/flow/render.js';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { howWhyHtml } from '../web/js/spec-howwhy.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, repo, X, Y;
const git = (dir, args, env = {}) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
const commit = (dir, msg, when) => git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', msg], { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when });

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-why-'));
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  fs.writeFileSync(path.join(repo, 'f.js'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x\ny\nz\n');
  git(repo, ['add', '.']);
  commit(repo, '加入 f.js', '2026-01-01T10:00:00');
  X = git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo, 'f.js'), 'const a = 1;\nconst b = 22;\nconst c = 3;\n');
  commit(repo, '改 f.js 第 2 行', '2026-02-01T10:00:00');
  Y = git(repo, ['rev-parse', 'HEAD']);
  // b/c.js 還沒 commit（未追蹤）
  fs.mkdirSync(path.join(repo, 'b'));
  fs.writeFileSync(path.join(repo, 'b', 'c.js'), '1\n2\n3\n4\n5\n');
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const fakeRun = (scan) => ({
  input: { ticketId: 'T-1', raw: 'x', mode: 'gate', model: 'haiku', source: {} },
  steps: { classify: { out: { title: 't' } }, scan: { out: scan } }, decisions: [],
});
const minSpec = () => ({ title: 't', summary: '', requirements: [], acceptance: [], outOfScope: [], baseline: [], impactMap: [], slices: [], assumptions: [], commitExample: '' });

test('AC1.2 範圍來源取 blame 最早的 commit', async () => {
  const t = (await traceSource(repo, 'f.js:1-3'));
  assert.notEqual(X, Y);
  assert.equal(t.commit, X);
  assert.equal(t.verified, true);
  assert.equal(t.subject, '加入 f.js');
  assert.equal(t.date, '2026-01-01');
  const md = renderSpec(fakeRun({ whyRecord: [{ claim: '為什麼有 f.js', source: 'f.js:1-3', kind: 'quote', trace: t }] }), minSpec());
  assert.ok(md.includes(X.slice(0, 7)), 'spec 顯示前 7 碼');
  assert.ok(!md.includes(X), '不顯示完整 SHA');
});

test('AC1.3 非 git 專案 why 來源標未查證', async () => {
  const proj = path.join(tmp, 'nogit');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'a.js'), 'x\n');
  // B6：非 git 資料夾呼叫 gitInfo／recentLog／traceSource 都不丟錯
  assert.deepEqual((await gitInfo(proj)), { isRepo: false });
  assert.equal((await recentLog(proj)), '');
  const t = (await traceSource(proj, 'a.js:1；abc1234'));
  assert.equal(t.verified, null);
  assert.ok(t.refs.every((r) => r.verified === null));
  // 整條流程：假 claude 回 3 條 whyRecord，跑完每條 verified===null，spec 顯示「未查證」
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '0';
  const store = createStore(path.join(tmp, 'data-nogit'));
  const engine = createEngine({ store, runClaude });
  const run = engine.start({ raw: 'x', source: {}, project: proj, ticketId: 'T-1', mode: 'auto', model: 'haiku', owner: '' });
  let r;
  for (let i = 0; i < 500; i++) { r = store.loadRun(run.id); if (r.status !== 'running' && !engine.active.has(run.id)) break; await new Promise((s) => setTimeout(s, 30)); }
  // T-010 D21：全自動會在定案審查後停一次問完 ⚠ 題；照建議全部帶過再等跑完（只改前置，斷言不動）
  if (r.waiting?.final) { engine.answer(run.id, { acceptRest: true }); for (let i = 0; i < 500; i++) { r = store.loadRun(run.id); if (r.status !== 'running' && !engine.active.has(run.id)) break; await new Promise((s) => setTimeout(s, 30)); } }
  assert.equal(r.status, 'done', r.error);
  const why = r.steps.scan.out.whyRecord;
  assert.ok(why.length >= 1);
  assert.ok(why.every((w) => w.trace && w.trace.verified === null), JSON.stringify(why.map((w) => w.trace)));
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /未查證/);
});

test('AC1.4 查不到的來源標 verified=false', async () => {
  for (const src of ['nope.js:1', 'f.js:99', 'deadbeef12', 'abcdef1234567890abcdef1234567890abcdef12']) {
    const t = (await traceSource(repo, src));
    assert.equal(t.verified, false, src);
    const md = renderSpec(fakeRun({ whyRecord: [{ claim: 'c', source: src, kind: 'inference', trace: t }] }), minSpec());
    assert.match(md, /來源查不到/, src);
  }
});

test('CC-46 檔名含「、」「,」不被切開，「:82,141」認成同檔兩行', async () => {
  const name = 'docs/T-004_列表分組、防重號,狀態.md';
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, name), Array.from({ length: 150 }, (_, i) => `l${i + 1}`).join('\n') + '\n');
  execFileSync('git', ['add', '--', name], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'cc46'], { cwd: repo });
  const t = (await traceSource(repo, `${name}:82,141；a.js:3`));
  assert.deepEqual(t.refs.map((r) => [r.kind, r.file, r.start]), [['file', name, 82], ['file', name, 141], ['file', 'a.js', 3]]);
  assert.ok(t.refs.every((r) => r.verified === true), JSON.stringify(t.refs.map((r) => r.note)));
  // 不存在的組合照舊切開
  assert.deepEqual((await traceSource(repo, '沒有這檔、a.js:3')).refs.map((r) => r.kind), ['unknown', 'file']);
});

test('AC1.5 多來源、反斜線、PR 號與 SHA 解析', async () => {
  const src = 'a.js:3；b\\c.js:5、#123,PR 45,1234567,abc1234';
  const refs = parseSources(src);
  assert.deepEqual(refs.map((r) => r.kind), ['file', 'file', 'pr', 'pr', 'unknown', 'sha']);
  assert.equal(refs[1].file, 'b/c.js');
  assert.equal(refs[1].start, 5);
  assert.deepEqual([refs[2].pr, refs[3].pr], [123, 45]);
  const t = (await traceSource(repo, src));
  assert.equal(t.refs.length, 6);
  const [a, bc, pr1, pr2, num, sha] = t.refs;
  assert.equal(a.verified, true);
  assert.equal(a.commit, X);
  assert.match(a.commit, /^[0-9a-f]{40}$/, 'commit 欄存完整 SHA');
  assert.equal(bc.file, 'b/c.js');
  assert.equal(bc.verified, null);
  assert.match(bc.note, /尚未 commit/);
  assert.equal(pr1.verified, null);
  assert.equal(pr2.verified, null);
  assert.equal(num.kind, 'unknown');
  assert.equal(num.verified, null);
  assert.equal(sha.kind, 'sha');
  // 整條的摘要取第一個查證成功的 ref
  assert.equal(t.commit, X);
  assert.equal(t.verified, true);
});

test('AC1.7 步驟 2 卡片顯示 how／why', () => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = howWhyHtml({
    howItWorks: '匯出走 exportReport()，一次載入全部資料。',
    whyRecord: [
      { claim: '一次載入是為了簡單', source: 'src/a.js:3', kind: 'inference', trace: { verified: true, commit: X, subject: 's', date: '2026-01-01', refs: [] } },
      { claim: '<script>', source: '', kind: 'quote', trace: { verified: null, refs: [] } },
    ],
    whyUnknown: ['當初為什麼選 csv'],
  }, esc);
  for (const s of ['運作說明', '匯出走 exportReport()', '為什麼長這樣', 'claim', '來源', '原話或推論', '查證', '推論', '原話', X.slice(0, 7), '未查證', '查不到的事', '當初為什麼選 csv']) assert.ok(html.includes(s), `缺：${s}`);
  assert.ok(!html.includes('<script>'), '外部文字要跳脫');
  assert.match(html, /class="tbl-scroll"/, '表格外層可以橫向捲動');
  const css = fs.readFileSync(path.join(HERE, '..', 'web', 'style.css'), 'utf8');
  assert.match(css, /\.tbl-scroll\s*\{[^}]*overflow-x:\s*auto/, 'style.css 有 .tbl-scroll 的橫向捲動');
  // 舊紀錄（沒有新欄位）整段不顯示
  assert.equal(howWhyHtml({ impacts: [] }, esc), '');
});

// 假 claude：不設新開關時既有欄位和改動前相同（spec-fake-claude.base.json＝改動前的輸出），只多了新欄位
// 例外（GAP-24，已自動套用 A）：第 5 步的 checklist 是 S4 照影響地圖同步成新審查清單（假 claude 直接用 prompts.js 的 CHECKLIST），基準檔那一欄跟著換，其餘欄位仍逐字比對
function fake(step, env = {}, name = 'x') {
  const r = execFileSync(process.execPath, [path.join(HERE, 'spec-fake-claude.js')], { input: `［步驟 ${step}／${name}］`, env: { ...process.env, FAKE_DELAY: '0', FAKE_BRIEF: '', FAKE_EASY: '', FAKE_GAPS: '', ...env }, encoding: 'utf8' });
  return r.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'result').structured_output;
}
test('AC12.4 假 claude 新欄位不影響既有測試', () => {
  const base = JSON.parse(fs.readFileSync(path.join(HERE, 'spec-fake-claude.base.json'), 'utf8'));
  // T-015：步驟 2 的 how／why 搬到第 2 次呼叫（［步驟 2／how／why］），影響分析多回 paths；審查（舊第 5 步）改成第 4 步的自我審查，不在基準檔裡
  const NEW = { 1: ['goalRestated'], 2: ['paths'] };
  for (const n of [1, 2, 3, 4, 6]) {
    const out = fake(n);
    const extra = Object.keys(out).filter((k) => !(k in base[n]));
    assert.deepEqual(extra.sort(), (NEW[n] || []).sort(), `步驟 ${n} 多出的欄位`);
    for (const k of Object.keys(base[n])) assert.deepEqual(out[k], base[n][k], `步驟 ${n} 的 ${k} 變了`);
  }
  const hw = fake(2, {}, 'how／why');
  assert.equal(hw.whyRecord.length, 3);
  assert.ok(hw.whyRecord.some((w) => !String(w.source || '').trim()), '含一條缺 source');
  assert.deepEqual(hw.conflicts, [], '沒設 FAKE_CONFLICT 時沒有衝突');
  const withBrief = fake(2, { FAKE_BRIEF: '1' }).questions;
  assert.equal(withBrief.length, base[2].questions.length + 1, 'FAKE_BRIEF=1 時第 2 步多一題');
});

// CC-65 改良 1：git 查詢非同步，查詢期間事件迴圈照常（同步 execFileSync 會讓計時器排在查詢之後）
test('CC-65 git 查詢不會卡住事件迴圈', async () => {
  for (const q of [() => gitInfo(repo), () => recentLog(repo), () => traceSource(repo, 'f.js:1-3')]) {
    const order = [];
    setTimeout(() => order.push('timer'), 0);
    const p = q();
    assert.ok(p instanceof Promise, '回傳 Promise');
    await p.then(() => order.push('git'));
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(order, ['timer', 'git']);
  }
});

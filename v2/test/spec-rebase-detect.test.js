// node --test v2/test/spec-rebase-detect.test.js — T-027 S2：程式偵測（rebase.detect）與能否重審（rebase.canRebase）。
// 前段是特性測試：touchedPaths（B7）與 lintSpec／lintOutline 的版號檢查（B9）輸出逐字不變（預期值是拆函式前用原本的 render.js 產生的）。
// 後段是 AC 測試。只碰暫存 git repo（英文資料夾名；中文檔名用 unlinkSync 刪），不碰真的專案。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { touchedPaths, lintSpec, lintOutline } from '../core/spec/flow/render.js';
import { CASES, VSPEC, VSPEC_OK, VERS, OUTLINE } from './spec-rebase-detect.fixtures.js';

const rebaseMod = () => import('../core/spec/flow/rebase.js');
const gitMod = () => import('../core/spec/git.js');
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-rebase-detect-')); });
// 逐檔 unlink 再 rmdir：Node 25 的 rmSync 遇到中文檔名會靜默失敗
function rmTree(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) { for (const n of fs.readdirSync(p)) rmTree(path.join(p, n)); try { fs.rmdirSync(p); } catch { /* */ } }
  else { try { fs.chmodSync(p, 0o666); fs.unlinkSync(p); } catch { /* */ } }
}
after(() => rmTree(tmp));

// ── 暫存 git repo ──
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const put = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const TEN = Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join('\n') + '\n';
function repo(name, files = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  put(dir, 'src/a.js', TEN);
  put(dir, 'src/b.js', TEN);
  put(dir, 'other/x.txt', 'x\n');
  for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, rel, text, msg = `c ${rel}`) => { put(dir, rel, text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD'); };
const headOf = (dir) => git(dir, 'rev-parse', 'HEAD');
const plainDir = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };
const specOf = ({ where = ['src/a.js:3'], baseline = [], acceptance = [] } = {}) => ({
  requirements: [{ id: 'R1', text: 'x' }], acceptance, baseline,
  impactMap: where.map((w) => ({ req: 'R1', where: w, contact: 'c', risk: '低', evidence: 'e' })),
});
const runOf = (dir, base, spec) => ({ id: 'r1', input: { project: dir, ticketId: 'T-099' }, result: { file: path.join(dir, 'nope.md'), version: 'v1', date: '2026-12-14', ...(base ? { head: base } : {}) }, steps: { spec: { out: spec } } });

// ── 特性測試（改動前就要綠）──────────────────────────────────────
const TP_BEFORE = [['src/a.ts', 'src/b.ts'], ['v2/core/spec/render.js'], ['v2/web/js/ui/spec.js:64-66；v2/b.js'], ['prompts.js'], ['foo.js', 'bar.js)', 'q.js', 'r.js', 'package.json'], ['a/1.js', 'b/2.js', 'c/3.js', 'd/4.js', 'e/5.js', 'f/6.js', 'g/7.js', 'h/8.js'], ['docs/specs/T-001_中文', '檔.md', 'docs/specs/T-001_中文檔.md', 'x.md'], ['v2/a.js']];
test('B7 touchedPaths 改用共用切段函式後輸出逐字不變', () => {
  assert.deepEqual(CASES.map((w) => touchedPaths({ impactMap: w.map((x) => ({ where: x })) })), TP_BEFORE);
});

const VER_ITEM = '寫死的版號符合基準 commit';
const LINT_FAIL_NOTE = 'B1：寫 1.0.5，基準 commit 的 v2/plugins/x/claude/.claude-plugin/plugin.json 是 1.0.7；影響地圖第 1 列（R1）：寫 1.0.0，基準 commit 的 package.json 是 1.2.3；AC1.1：寫 1.0.1，同一行提到多個檔（v2/plugins/x/plugin.json 是 1.0.2、v2/plugins/x/claude/.claude-plugin/plugin.json 是 1.0.7），對不上哪一個；AC1.2：寫 1.1.0，同一行提到多個檔（package.json 是 1.2.3、v2/plugins/x/plugin.json 是 1.0.2），對不上哪一個';
const LINT_ITEMS = ['編號格式正確、不重複', '每條需求都有驗收條件', '每條驗收條件都對得到需求', '每條驗收條件都被切片涵蓋', '切片引用的 AC 與擋住關係都存在、沒有循環', '每條需求都有正向和邊界（或失敗）案例', '「不做什麼」每條都有理由', '有接觸舊行為的地方就有基準線', '會擋住進度的問題都有答案', '沒有低信心的假設'];
const okItem = (item) => ({ ok: true, warn: false, item, note: '' });
const LINT_BEFORE = [...LINT_ITEMS.map(okItem), { ok: false, warn: false, item: VER_ITEM, note: LINT_FAIL_NOTE }];
const LINT_OK_BEFORE = [...LINT_ITEMS.map(okItem), okItem(VER_ITEM)];
const OUTLINE_BEFORE = [okItem('編號格式正確、不重複'), okItem('至少一條需求'), okItem('每個切片都有標題'), { ok: false, warn: false, item: '「不做什麼」有寫', note: '一條都沒有' }, okItem('有接觸舊行為的地方就有基準線'), okItem('會擋住進度的問題都有答案'), okItem('沒有低信心的假設'), { ok: false, warn: false, item: VER_ITEM, note: 'B1：寫 1.0.0，基準 commit 的 v2/plugins/x/plugin.json 是 1.0.2；影響地圖第 1 列（—）：寫 1.0.0，基準 commit 的 package.json 是 1.2.3' }];
test('B9 lintSpec 與 lintOutline 的版號檢查輸出逐字不變', () => {
  assert.deepEqual(lintSpec(VSPEC, { versions: VERS }), LINT_BEFORE);
  assert.deepEqual(lintSpec(VSPEC_OK, { versions: VERS }), LINT_OK_BEFORE);
  assert.deepEqual(lintOutline(OUTLINE, { versions: VERS }), OUTLINE_BEFORE);
});

// ── AC3：基準範圍的 commit ─────────────────────────────────────
test('AC3.1 偵測影響路徑與全部 commit 數', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac31');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN.replace('line5', 'five'), 'feat: 改 a');
  commit(dir, 'other/x.txt', 'y\n', 'chore: 改其他');
  commit(dir, 'src/b.js', TEN + 'more\n', 'feat: 改 b');
  const d = await detect(runOf(dir, A, specOf({ where: ['src/a.js:3', 'src\\b.js'] })), dir);
  assert.equal(d.ok, true);
  assert.equal(d.reason, '');
  assert.equal(d.base, A);
  assert.equal(d.head, headOf(dir));
  assert.equal(d.paths.count, 2);
  assert.equal(d.paths.commits.length, 2);
  for (const c of d.paths.commits) {
    assert.match(c.hash, /^[0-9a-f]{7}$/);
    assert.ok(c.title);
    assert.ok(Array.isArray(c.files) && c.files.length);
  }
  assert.deepEqual(d.paths.commits.map((c) => c.title), ['feat: 改 b', 'feat: 改 a']);
  assert.deepEqual(d.paths.commits.map((c) => c.files), [['src/b.js'], ['src/a.js']]);
  assert.equal(d.all.count, 3);
  assert.deepEqual(d.all.titles, ['feat: 改 b', 'chore: 改其他', 'feat: 改 a']);
  const s = JSON.stringify(d);
  assert.ok(!s.includes('diff --git') && !s.includes('@@ '), '結果不帶 diff');
});

test('AC3.2 基準等於 HEAD 時落後 0 筆', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac32');
  const d = await detect(runOf(dir, headOf(dir), specOf()), dir);
  assert.equal(d.ok, true);
  assert.equal(d.paths.count, 0);
  assert.deepEqual(d.paths.commits, []);
  assert.equal(d.all.count, 0);
  assert.deepEqual(d.all.titles, []);
});

test('AC3.3 非 git 專案偵測不丟錯', async () => {
  const { detect } = await rebaseMod();
  const dir = plainDir('ac33');
  const d = await detect(runOf(dir, null, specOf({ baseline: [{ id: 'B1', where: 'src/a.js:1' }] })), dir);
  assert.equal(d.ok, false);
  assert.equal(d.reason, '非 git 專案');
  assert.equal(d.paths, null);
  assert.equal(d.all, null);
  assert.deepEqual(d.baseline, []);
  assert.deepEqual(d.versions, []);
});

test('AC3.4 基準不在目前分支上時不能偵測也不能換基準', async () => {
  // S2 只驗 detect 這一半；列表 drift.canRebase（S3）與 POST rebase-only 回 409（S4）由後面的切片補
  const { detect } = await rebaseMod();
  const dir = repo('ac34');
  git(dir, 'checkout', '-q', '-b', 'side');
  const X = commit(dir, 'src/a.js', TEN + 'side\n', 'side');
  git(dir, 'checkout', '-q', '-');
  commit(dir, 'src/a.js', TEN + 'main\n', 'main');
  const d = await detect(runOf(dir, X, specOf()), dir);
  assert.equal(d.ok, false);
  assert.equal(d.reason, '基準不在目前分支上');
  assert.equal(d.base, X);
  assert.equal(d.paths, null);
  assert.equal(d.all, null);
});

test('AC3.5 反斜線路徑與正斜線結果相同', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac35');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN + 'x\n');
  commit(dir, 'src/b.js', TEN + 'x\n');
  const back = await detect(runOf(dir, A, specOf({ where: ['src\\a.js:3', 'src\\b.js'] })), dir);
  const fwd = await detect(runOf(dir, A, specOf({ where: ['src/a.js:3', 'src/b.js'] })), dir);
  assert.ok(back.paths.count > 0);
  assert.equal(back.paths.count, fwd.paths.count);
  assert.equal(back.paths.count, 2);
});

test('AC3.6 中文檔名的 commit 正確計入', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac36');
  const A = headOf(dir);
  const rel = 'docs/specs/T-099_中文需求.md';
  commit(dir, rel, '# 中文\n', 'docs: 中文 spec');
  commit(dir, 'other/x.txt', 'z\n');
  const d = await detect(runOf(dir, A, specOf({ where: [rel] })), dir);
  assert.equal(d.paths.count, 1);
  assert.deepEqual(d.paths.commits[0].files, [rel]);
  assert.ok(!/\\\d{3}|"/.test(d.paths.commits[0].files[0]), '沒有八進位跳脫也沒有引號');
});

// ── AC4：基準線 file:line ───────────────────────────────────────
test('AC4.1 基準線行內容相同標 same', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac41');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN.replace('line9', 'nine'));
  const d = await detect(runOf(dir, A, specOf({ baseline: [{ id: 'B1', text: 't', where: 'src/a.js:3' }] })), dir);
  assert.deepEqual(d.baseline, [{ id: 'B1', where: 'src/a.js:3', status: 'same' }]);
});

test('AC4.2 基準線內容改變或超過檔尾', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac42');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN.replace('line3', 'three'));
  const d = await detect(runOf(dir, A, specOf({ baseline: [{ id: 'B1', where: 'src/a.js:3' }, { id: 'B2', where: 'src/b.js:99' }] })), dir);
  assert.deepEqual(d.baseline.map((b) => [b.id, b.status]), [['B1', 'changed'], ['B2', 'out-of-range']]);
});

test('AC4.3 基準線檔案刪除或格式不符', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac43', { 'src/gone.js': 'g\n' });
  const A = headOf(dir);
  git(dir, 'rm', '-q', 'src/gone.js'); git(dir, 'commit', '-qm', 'rm gone');
  const d = await detect(runOf(dir, A, specOf({ baseline: [{ id: 'B3', where: 'src/gone.js:1' }, { id: 'B4', where: '推測：大概在 src/a.js 附近' }] })), dir);
  assert.deepEqual(d.baseline.map((b) => [b.id, b.status]), [['B3', 'missing'], ['B4', 'skip']]);
});

test('AC4.4 基準線 where 的分隔符號與反斜線正規化', async () => {
  const { detect, parseWhereRefs } = await rebaseMod();
  const dir = repo('ac44');
  const A = headOf(dir);
  commit(dir, 'src/a.js', TEN.replace('line9', 'nine'));
  const messy = '`src\\a.js:3`（主要那行，見 src/zz.js:1），`src/b.js:2-4`';
  const clean = 'src/a.js:3、src/b.js:2-4';
  const refs = [{ file: 'src/a.js', start: 3, end: 3 }, { file: 'src/b.js', start: 2, end: 4 }];
  assert.deepEqual(parseWhereRefs(messy), refs);
  assert.deepEqual(parseWhereRefs(clean), refs);
  assert.deepEqual(parseWhereRefs('src\\a.js:3；7-8'), [{ file: 'src/a.js', start: 3, end: 3 }, { file: 'src/a.js', start: 7, end: 8 }], '只有行號的段沿用前一段的檔');
  const d = await detect(runOf(dir, A, specOf({ baseline: [{ id: 'B5', where: messy }, { id: 'B6', where: clean }] })), dir);
  assert.deepEqual(d.baseline.map((b) => [b.id, b.status]), [['B5', 'same'], ['B6', 'same']]);
});

// ── AC5：用 HEAD 重比版號 ──────────────────────────────────────
const PJ = 'v2/plugins/spec/plugin.json';
const verRepo = (name, v) => { const dir = repo(name, { [PJ]: JSON.stringify({ name: 'spec', version: '1.6.0' }) }); commit(dir, PJ, JSON.stringify({ name: 'spec', version: v })); return dir; };
const acWith = (then) => [{ id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then, test: 't' }];

test('AC5.1 HEAD 版號表重比列出對不上的版號', async () => {
  const { detect } = await rebaseMod();
  const dir = verRepo('ac51', '1.7.0');
  const d = await detect(runOf(dir, headOf(dir), specOf({ acceptance: acWith(`${PJ} 是 1.6.0`) })), dir);
  assert.equal(d.versions.length, 1);
  assert.deepEqual(d.versions[0], { id: 'AC1.1', file: PJ, wrote: '1.6.0', head: '1.7.0', level: 'fail' });
});

test('AC5.2 版號一致時無差異且 lintSpec 不變', async () => {
  const { detect } = await rebaseMod();
  const dir = repo('ac52', { 'package.json': JSON.stringify({ name: 'root', version: '1.2.3' }), 'v2/plugins/x/plugin.json': JSON.stringify({ name: '範例', version: '1.0.2' }), 'v2/plugins/x/claude/.claude-plugin/plugin.json': JSON.stringify({ name: 'cc-x', version: '1.0.7' }) });
  const d = await detect(runOf(dir, headOf(dir), VSPEC_OK), dir);
  assert.deepEqual(d.versions, []);
  assert.deepEqual(lintSpec(VSPEC_OK, { versions: VERS }), LINT_OK_BEFORE);
  assert.deepEqual(lintSpec(VSPEC, { versions: VERS }), LINT_BEFORE);
});

test('AC5.3 比 HEAD 新的目標版號不列入', async () => {
  const { detect } = await rebaseMod();
  const dir = verRepo('ac53', '1.7.0');
  const d = await detect(runOf(dir, headOf(dir), specOf({ acceptance: acWith(`${PJ} 升到 1.8.0`) })), dir);
  assert.deepEqual(d.versions, []);
});

// ── AC6：能否重審 ──────────────────────────────────────────────
let cleanRepo;
const clean = () => (cleanRepo ||= repo('ac6-clean'));
const r6 = (dir, extra = {}) => ({ id: 'r6', input: { project: dir, ticketId: 'T-099' }, ...extra });

test('AC6.1 未開發的 spec 可以重審', async () => {
  const { canRebase } = await rebaseMod();
  assert.deepEqual(await canRebase(r6(clean()), clean(), null), { ok: true, reason: '' });
});

test('AC6.2 todo 與 wait 狀態可以重審', async () => {
  const { canRebase } = await rebaseMod();
  for (const s of ['todo', 'wait']) assert.deepEqual(await canRebase(r6(clean()), clean(), s), { ok: true, reason: '' }, s);
});

test('AC6.3 ISSUES 狀態不符時不能重審', async () => {
  const { canRebase } = await rebaseMod();
  const got = [];
  for (const s of ['doing', 'done', 'cancel']) got.push(await canRebase(r6(clean()), clean(), s));
  assert.deepEqual(got, [{ ok: false, reason: '開發中' }, { ok: false, reason: '已完成' }, { ok: false, reason: '已取消' }]);
});

test('AC6.4 有 run.dev 或 AC commit 時不能重審', async () => {
  const { canRebase } = await rebaseMod();
  const { hasTicketCommits } = await gitMod();
  assert.deepEqual(await canRebase(r6(clean(), { dev: { at: '2026-12-14T00:00:00Z' } }), clean(), null), { ok: false, reason: '開發中' });
  const dir = repo('ac64');
  commit(dir, 'src/a.js', TEN + 'dev\n', 'feat: x [T-099 AC1.1]');
  assert.equal(fs.existsSync(path.join(dir, 'ISSUES.md')), false, 'ISSUES.md 沒有這一行（整個檔都沒有）');
  assert.equal(await hasTicketCommits(dir, 'T-099'), true, '直接查 git');
  assert.equal(await hasTicketCommits(clean(), 'T-099'), false);
  assert.deepEqual(await canRebase(r6(dir), dir, null), { ok: false, reason: '開發中' });
});

test('AC6.5 git 查詢失敗時不能重審', async () => {
  const { canRebase } = await rebaseMod();
  const { hasTicketCommits } = await gitMod();
  const dir = plainDir('ac65');
  assert.equal(await hasTicketCommits(dir, 'T-099'), null);
  assert.deepEqual(await canRebase(r6(dir), dir, null), { ok: false, reason: '查不到 commit 紀錄' });
});

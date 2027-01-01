// node --test v2/test/t041-docs-sync.test.js — T-041 S9：README、docs/AI、sidebar 宣告、features.md 與分層登記同步（AC9.1）。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, loadDecls, renderFeatures } from '../../tools/features.mjs';
import { LAYERS } from '../../tools/test-layers.mjs';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const NEW_FILES = ['v2/web/js/home-map.js', 'v2/web/js/status-map.js', 'v2/web/js/ui/home.js', 'v2/web/js/ui/worktasks.js', 'v2/web/js/ui/tasktab.js', 'v2/web/js/ui/statuscard.js'];
const NEW_TESTS = ['home-map', 'home-ui', 'worktasks', 'task-entry', 'task-view', 'status-map', 'status-card', 't041-docs-sync'].map((n) => `v2/test/${n}.test.js`);

test('AC9.1 README 說明工作區首頁、任務視圖、狀態元件，六名詞照舊', () => {
  const r = read('README.md');
  for (const k of ['工作區首頁', '任務視圖', '狀態元件']) assert.ok(r.includes(k), `README 有 ${k}`);
  for (const n of ['工作區（專案）', '對話', '任務', '需求流程', '文件', '動作']) assert.ok(r.includes(n), `名詞 ${n}`);
  assert.ok(r.includes('脈絡（狀態／任務／文件）'), '脈絡那一行照舊');
});

test('AC9.1 sidebar.md 的 emptyRecent 位置與 INDEX.md 的說法', () => {
  const s = read('docs/AI/sidebar.md');
  assert.ok(!s.includes('emptyRecent`，`app.js`'), '失敗檢查點：不再寫 emptyRecent，app.js');
  assert.ok(s.includes('emptyRecent') && s.includes('sidebar-map.js') && s.includes('ui/home.js'));
  assert.ok(s.includes('CC-92'), '保留 CC-92');
  assert.ok(!read('docs/AI/INDEX.md').includes('資訊欄'), '失敗檢查點：INDEX.md 不寫資訊欄');
  // 手寫檔不出現「資訊欄」「對話資訊」（features.md 由工具產生，不在範圍）
  for (const f of fs.readdirSync(path.join(REPO, 'docs/AI')).filter((x) => x.endsWith('.md') && x !== 'features.md')) {
    const t = read(`docs/AI/${f}`);
    assert.ok(!t.includes('資訊欄') && !t.includes('對話資訊'), `${f} 不含資訊欄／對話資訊`);
  }
});

test('AC9.1 sidebar.module.json 登記新檔與新測試，features.md 等於工具輸出', () => {
  const m = JSON.parse(read('v2/modules/sidebar.module.json'));
  for (const f of NEW_FILES) assert.ok(m.files.includes(f), `files 含 ${f}`);
  for (const t of NEW_TESTS) assert.ok(m.tests.includes(t), `tests 含 ${t}`);
  for (const f of m.files) assert.ok(fs.existsSync(path.join(REPO, f)), `${f} 存在`);
  assert.ok(m.invariants.join('').includes('CC-92'));
  assert.equal(read('docs/AI/features.md'), renderFeatures(loadDecls()).replace(/\r\n/g, '\n'), 'features.md 與工具輸出一致');
  // 邊界：handoff 維持 1.6.0（plugin.json 描述的「資訊欄接續卡片」是留給 T-042 的已知落差）
  assert.equal(JSON.parse(read('features/handoff/plugin.json')).version, '1.6.0');
});

test('AC9.1 新測試登記在 test-layers 與 list-sets', () => {
  const sets = JSON.parse(read('v2/test/fixtures/t037/list-sets.json'));
  const flat = JSON.stringify(sets);
  for (const t of NEW_TESTS) {
    assert.ok(LAYERS[t], `${t} 登記在 test-layers`);
    assert.ok(flat.includes(`"${t}"`), `${t} 在 list-sets`);
  }
});

// ---- T-041 S10：原地改守門（AC8.1）與 ISSUES 待確認（AC10.1）。用到 git（淺 clone 沒基準 commit 就退回寫死的數字），登記為 integration ----
const SPEC_GLOB = () => fs.readdirSync(path.join(REPO, 'docs/specs')).filter((f) => /^T-041_.*\.md$/.test(f) && !/_(回顧|PR|最終報告)\.md$/.test(f));
// 基準 a2bd9bc 的 index.html id 集合減 fb-btn（寫死；T-040 已把 fb-btn 移出頂列）
const BASE_IDS_NO_FB = ['actionbar', 'center', 'convlist', 'empty', 'grill-btn', 'insp-toggle', 'inspector', 'issues-btn', 'jobs', 'kb-btn', 'layers', 'm-scrim', 'main', 'model-sel', 'more-btn', 'new-btn', 'palette-btn', 'pc-btn', 'pc-row', 'settings-btn', 'side-toggle', 'sidebar', 'softkeys', 'spec-btn', 'tabs', 'terms', 'toasts', 'top', 'usage', 'vibe-btn'];
const ROUTE_SRC = '\\b[a-zA-Z_]+\\.(get|post|put|delete|patch|all)\\(\\s*[\'"`]/';
const BASE_ROUTES = 119; // b813bea 的 v2/server 與 features/*/server 路由註冊呼叫數（寫死）
const jsFiles = (d) => fs.existsSync(path.join(REPO, d)) ? fs.readdirSync(path.join(REPO, d), { withFileTypes: true }).flatMap((e) => { const p = `${d}/${e.name}`; return e.isDirectory() ? jsFiles(p) : /\.m?js$/.test(e.name) ? [p] : []; }) : [];
const routeCount = () => [...jsFiles('v2/server'), ...fs.readdirSync(path.join(REPO, 'features')).flatMap((f) => jsFiles(`features/${f}/server`))]
  .reduce((n, f) => n + (read(f).match(new RegExp(ROUTE_SRC, 'g')) || []).length, 0);
const gitHas = (c) => { try { execFileSync('git', ['cat-file', '-e', `${c}^{commit}`], { cwd: REPO, stdio: 'ignore', windowsHide: true }); return true; } catch { return false; } };
const badSrc = (s) => s.includes('__CC_TOKEN__') || (s.match(/https?:\/\/[^\s'"`)]+/g) || []).some((u) => !/^https?:\/\/(localhost|127\.0\.0\.1|www\.w3\.org)/.test(u));

test('AC8.1 六個新檔存在且不進 index.html、id 與行數不變、頁籤不帶數字、計數 id 與路由數不變', () => {
  const html = read('v2/web/index.html');
  for (const f of NEW_FILES) {
    assert.ok(fs.existsSync(path.join(REPO, f)), `${f} 存在`);
    assert.ok(!html.includes(path.basename(f)), `${f} 的檔名沒有出現在 index.html`);
    assert.ok(!badSrc(read(f)), `${f} 不含 __CC_TOKEN__ 或白名單外的網址`);
  }
  // 71 → 69：依據 T-042（S4），頂列三顆需求鈕（vibe-btn／grill-btn／spec-btn）收成一顆 req-btn；id 集合同步換掉，其他 id 照舊不准增減
  const T042 = ['vibe-btn', 'grill-btn', 'spec-btn'];
  assert.equal(html.split('\n').length - (html.endsWith('\n') ? 1 : 0), 69, 'index.html 是 69 行（依據 T-042）');
  assert.deepEqual([...new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))].sort(), [...BASE_IDS_NO_FB.filter((i) => !T042.includes(i)), 'req-btn'].sort(), 'id 集合＝a2bd9bc 減 fb-btn，再依 T-042 換成 req-btn');
  const labels = [...read('v2/web/js/inspector-tabs-map.js').matchAll(/label:\s*'([^']*)'/g)].map((m) => m[1]);
  assert.equal(labels.length, 3);
  for (const l of labels) assert.ok(!/\d/.test(l), `頁籤 ${l} 不帶數字`);
  const usage = read('v2/core/usage.js');
  const s = usage.indexOf('USAGE_IDS = Object.freeze([');
  assert.equal((usage.slice(s, usage.indexOf(']);', s)).match(/'[\w.]+'/g) || []).length, 30, 'USAGE_IDS 30 個');
  assert.equal(routeCount(), BASE_ROUTES, '路由註冊數與 b813bea 相同（寫死）');
  if (gitHas('b813bea')) {
    const out = execFileSync('git', ['grep', '-hE', ROUTE_SRC, 'b813bea', '--', 'v2/server', ':(glob)features/*/server/**'], { cwd: REPO, encoding: 'utf8', windowsHide: true });
    assert.equal(out.split('\n').filter(Boolean).length, BASE_ROUTES, '寫死的路由數與 b813bea 一致');
  }
  // 失敗檢查點：新檔含 __CC_TOKEN__ 或白名單外網址要被抓到（判斷式自測）
  assert.ok(badSrc('x __CC_TOKEN__') && badSrc('fetch("https://evil.example/a")') && !badSrc('const a = 1'));
});

test('AC8.1 spec 含『T-040 已就位：三分頁、脈絡、瘦頂列』（缺 spec 只略過這一項）', (t) => {
  const SAID = 'T-040 已就位：三分頁、脈絡、瘦頂列';
  assert.ok(!'沒有這句的 spec'.includes(SAID), '判斷式自測：沒這句會被抓到');
  const f = fs.existsSync(path.join(REPO, 'docs/specs')) ? SPEC_GLOB() : [];
  if (!f.length) return t.skip('docs/specs 只在本機（已 gitignore）：略過 spec 句斷言（依據 T-041 AC8.1）');
  assert.ok(read(`docs/specs/${f[0]}`).includes(SAID), 'spec 含逐字句');
});

// ---- AC10.1 ----
const issueBlock = (md, id) => { const s = md.search(new RegExp(`^- \\[.\\] ${id} `, 'm')); if (s < 0) return ''; const rest = md.slice(s); const e = rest.slice(1).search(/\n- \[.\] /); return e < 0 ? rest : rest.slice(0, e + 1); };
const D_IDS = [...Array(12).keys()].map((i) => i + 1).concat(15, 16);
/** T-041 條目的檢查：D1～D12、D15、D16 每題一列、有 AI 推薦（→ 或「推薦」），條目有待確認 */
const t041IssueErrors = (md) => {
  const block = issueBlock(md, 'T-041');
  if (!block) return ['沒有 T-041 條目'];
  const rows = block.split('\n').filter((l) => /^ {4}\d+\. /.test(l));
  const errs = [];
  if (!block.includes('待確認')) errs.push('條目沒有待確認');
  for (const n of D_IDS) {
    const row = rows.find((l) => new RegExp(`^ {4}\\d+\\. D${n}(?!\\d)`).test(l));
    if (!row) errs.push(`缺 D${n} 列`);
    else if (!/推薦|→/.test(row)) errs.push(`D${n} 列沒有 AI 推薦`);
  }
  return errs;
};
const NOT_DO_NEED = ['O-04', '移除舊殼'];
const notDoOf = (spec) => { const s = spec.indexOf('\n## 不做什麼\n'); return s < 0 ? '' : spec.slice(s, spec.indexOf('\n## ', s + 1)); };
const notDoErrors = (spec) => { const lines = notDoOf(spec).split('\n'); return NOT_DO_NEED.filter((k) => !lines.some((l) => l.includes(k) && l.includes('留給：T-042'))).map((k) => `不做段缺 ${k} 或沒寫留給：T-042`); };

test('AC10.1 T-041 條目檢查函式：缺 D 題、缺推薦、缺待確認都抓得到', () => {
  const mk = (rows, head = '  - 待確認：') => `# I\n- [ ] T-041 x\n${head}\n${rows.map((r, i) => `    ${i + 1}. ${r}`).join('\n')}\n`;
  const full = D_IDS.map((n) => `D${n} 題？→ 推薦 A`);
  assert.deepEqual(t041IssueErrors(mk(full)), []);
  assert.ok(t041IssueErrors(mk(full.filter((r) => !r.startsWith('D12 ')))).includes('缺 D12 列'));
  assert.ok(t041IssueErrors(mk(full.map((r) => (r.startsWith('D16 ') ? 'D16 題？' : r)))).includes('D16 列沒有 AI 推薦'));
  assert.ok(t041IssueErrors(mk(full, '  - 別的：')).includes('條目沒有待確認'));
  assert.deepEqual(t041IssueErrors('# I\n'), ['沒有 T-041 條目']);
  assert.deepEqual(notDoErrors('\n## 不做什麼\n- O-04 x。留給：T-042\n- 移除舊殼、y。留給：T-042\n\n## z\n'), []);
  assert.equal(notDoErrors('\n## 不做什麼\n- O-04 x。留給：T-042\n- 移除舊殼、y\n\n## z\n').length, 1);
});

test('AC10.1 本機 ISSUES.md 的 T-041 條目與 spec 不做段（缺檔 skip；依據 T-041）', (t) => {
  if (!fs.existsSync(path.join(REPO, 'ISSUES.md'))) return t.skip('ISSUES.md 只在本機（已 gitignore）：略過（依據 T-041 AC10.1）');
  const md = read('ISSUES.md');
  assert.deepEqual(t041IssueErrors(md), []);
  // T-040 條目 D1～D21 不變：條目還在，D1、D21 列都在
  const b40 = issueBlock(md, 'T-040');
  for (const n of [1, 21]) assert.ok(new RegExp(`\\bD${n}(?!\\d)`).test(b40), `T-040 條目仍含 D${n}`);
  const f = fs.existsSync(path.join(REPO, 'docs/specs')) ? SPEC_GLOB() : [];
  if (!f.length) return t.skip('docs/specs 只在本機：略過不做段斷言');
  assert.deepEqual(notDoErrors(read(`docs/specs/${f[0]}`)), []);
});

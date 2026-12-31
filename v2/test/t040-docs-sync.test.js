// node --test v2/test/t040-docs-sync.test.js — T-040 S5：module.json 的 index.html 行號、docs/AI 路徑與拆檔登記（AC10.1、AC10.2）。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as WS from './web-src.js';
import { REPO, loadDecls, renderFeatures, FEATURES_MD, evidenceErrors } from '../../tools/features.mjs';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');

// 回傳 [{decl, what, at, line, id?}]：每個指向 index.html:N 的證據
const htmlAts = (decls) => decls.flatMap((d) => (d.entry || []).map((e) => ({ d, e })).filter(({ e }) => /^v2\/web\/index\.html:\d+$/.test(e.at || '')));
// 從 what 抽 id：頂列 fb-btn、#convlist、(#inspector)、pc-btn
const idOf = (what) => {
  const m = what.match(/#([\w-]+)/) || what.match(/\b([a-z]+(?:-[a-z]+)*-btn|convlist|inspector)\b/);
  return m && m[1];
};

test('AC10.1 module.json 的 index.html 行號與文件路徑同步', () => {
  const decls = loadDecls();
  const html = read('v2/web/index.html').split('\n');
  const ats = htmlAts(decls);
  // 9 → 8：依據 T-040 S9（GAP-4），feedback 入口從頂列 #fb-btn 改指設定 → 關於，不再指 index.html
  assert.ok(ats.length >= 8, '至少 8 個 index.html 入口，避免空集合假綠燈');
  for (const { d, e } of ats) {
    const n = Number(e.at.split(':')[1]);
    const id = idOf(e.what);
    assert.ok(id, `${d.id}：${e.what} 抽不出 id`);
    assert.ok((html[n - 1] || '').includes(`id="${id}"`), `${d.id}：${e.at} 第 ${n} 行應含 id="${id}"`);
  }
  // 檢查點（邊界）：motion 入口指到實際放 tokens 的 style.css，且檔裡真有 :root 的 --motion-fast
  const motion = decls.find((d) => d.id === 'motion');
  assert.ok(motion.entry.some((e) => e.at === 'v2/web/style.css'));
  assert.match(WS.css(),/--motion-fast\s*:/);
  // 失敗檢查點：行號差 1 時偵測得到
  const bad = ats[0];
  const n = Number(bad.e.at.split(':')[1]) + 1;
  assert.ok(!(html[n - 1] || '').includes(`id="${idOf(bad.e.what)}"`), '差 1 行的假行號會被抓到');
  // docs/AI 手寫文件的 v2/web 路徑都存在（features.md 由工具產生，不在此列）
  const docs = fs.readdirSync(path.join(REPO, 'docs/AI')).filter((f) => f.endsWith('.md') && f !== 'features.md');
  const missing = [];
  for (const f of docs) {
    for (const m of read(`docs/AI/${f}`).matchAll(/v2\/web\/[A-Za-z0-9_./-]*[A-Za-z0-9_]/g)) {
      const p = m[0].replace(/\/$/, '');
      if (!fs.existsSync(path.join(REPO, p))) missing.push(`${f}：${p}`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'docs/AI 引用的 v2/web 路徑都存在');
  // 拆檔位置：描述門面加子資料夾
  const need = { 'docs/AI/INDEX.md': ['css/', 'tabs/', 'ui/spec/'], 'docs/AI/mobile.md': ['css/mobile.css'], 'docs/AI/termshare.md': ['tabs/'], 'docs/AI/terminal.md': ['tabs/'], 'docs/AI/motion.md': ['v2/web/style.css'] };
  for (const [p, ks] of Object.entries(need)) for (const k of ks) assert.ok(read(p).includes(k), `${p} 提到 ${k}`);
  // electron 註解指向拆檔後的位置說明
  for (const p of ['electron/main.js', 'electron/preload.cjs']) {
    const t = read(p);
    assert.ok(/style\.css（?門面|style\.css 與 css\/|css\/\*/.test(t), `${p} 的 style.css 註解標明門面與 css/ 子檔`);
  }
  // features.md 與工具輸出逐字相同、證據路徑都存在
  assert.equal(read(FEATURES_MD), renderFeatures(decls));
  assert.deepEqual(evidenceErrors(decls), []);
});

test('AC10.2 拆出的子檔都登記在模組宣告', () => {
  const decls = loadDecls();
  const files = new Set(decls.flatMap((d) => d.files || []));
  for (const dir of ['v2/web/css', 'v2/web/js/tabs', 'v2/web/js/ui/spec']) {
    const abs = path.join(REPO, dir);
    assert.ok(fs.existsSync(abs), `${dir} 存在`);
    const list = fs.readdirSync(abs).filter((f) => fs.statSync(path.join(abs, f)).isFile());
    assert.ok(list.length > 0, `${dir} 非空`);
    const un = list.map((f) => `${dir}/${f}`).filter((p) => !files.has(p));
    assert.deepEqual(un, [], `${dir} 的子檔都登記在某個 module.json 的 files`);
  }
});

// ---- S11：AC12.1（原地改不新增新殼）、AC13.1（ISSUES.md 並存）----
const SPEC = 'docs/specs/T-040_T-040 六名詞、脈絡三分頁、頂列瘦身與拆檔.md';
// 基準 a2bd9bc 的 v2/web/index.html 元素 id 集合（含 fb-btn；寫死在測試裡，CI 淺層 clone 沒有基準 commit 也能跑）
const BASE_IDS = ['actionbar', 'center', 'convlist', 'empty', 'fb-btn', 'grill-btn', 'insp-toggle', 'inspector', 'issues-btn', 'jobs', 'kb-btn', 'layers', 'm-scrim', 'main', 'model-sel', 'more-btn', 'new-btn', 'palette-btn', 'pc-btn', 'pc-row', 'settings-btn', 'side-toggle', 'sidebar', 'softkeys', 'spec-btn', 'tabs', 'terms', 'toasts', 'top', 'usage', 'vibe-btn'];
const idSet = (html) => [...new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))].sort();
/** spec 的「## 不做什麼」段 */
const notDoSection = (spec) => { const s = spec.indexOf('\n## 不做什麼\n'); return s < 0 ? '' : spec.slice(s, spec.indexOf('\n## ', s + 1)); };
const noShellInNotDo = (spec) => /並行新殼[^\n]*切換開關[^\n]*取消/.test(notDoSection(spec));

test('AC12.1 原地改不新增新殼且不做段寫明取消', (t) => {
  // id 集合＝基準減 fb-btn，沒有新增 shell 容器 id（CI 也跑）
  const now = idSet(read('v2/web/index.html'));
  // 依據 T-042（S4）：頂列 vibe-btn／grill-btn／spec-btn 收成一顆 req-btn，集合再減這三個、加 req-btn（仍不准有其他新 id）
  const T042 = ['vibe-btn', 'grill-btn', 'spec-btn'];
  assert.deepEqual(now, [...BASE_IDS.filter((i) => i !== 'fb-btn' && !T042.includes(i)), 'req-btn'].sort(), 'index.html 的 id 集合＝a2bd9bc 減 fb-btn，再依 T-042 換成 req-btn');
  // v2/web 底下只有一份 index.html
  const found = [];
  const walk = (d) => { for (const f of fs.readdirSync(path.join(REPO, d), { withFileTypes: true })) { const p = `${d}/${f.name}`; if (f.isDirectory()) walk(p); else if (/^index.*\.html?$/i.test(f.name)) found.push(p); } };
  walk('v2/web');
  assert.deepEqual(found, ['v2/web/index.html'], 'v2/web 只有一份 index.html');
  // 設定鍵沒有新增 shell 切換鍵
  assert.ok(!/shell/i.test(read('v2/core/settings.js')), 'settings.js 沒有 shell 切換鍵');
  // 失敗檢查點：多一個容器 id 會被抓到
  assert.notDeepEqual(idSet(read('v2/web/index.html').replace('id="inspector"', 'id="inspector"></div><div id="shell-root"')), now, '多了新容器 id 偵測得到');
  // 「不做」段的判斷函式自測，再對本機 spec 跑（CI 沒有 docs/specs 就略過）
  assert.ok(noShellInNotDo('\n## 不做什麼\n- 並行新殼與新舊殼切換開關（x） — 理由：已經取消\n\n## 下一段\n'));
  assert.ok(!noShellInNotDo('\n## 不做什麼\n- 別的事\n\n## 下一段\n- 並行新殼與切換開關已取消\n'), '寫在別段不算');
  if (!fs.existsSync(path.join(REPO, SPEC))) return t.skip('docs/specs 只在本機（已 gitignore）：略過 spec 段斷言');
  assert.ok(noShellInNotDo(read(SPEC)), 'spec 的不做段寫明並行新殼與切換開關已取消');
});

/** 取 ISSUES.md 裡 id 對應的條目（到下一個「- [.] 」列為止） */
const issueBlock = (md, id) => { const s = md.search(new RegExp(`^- \\[.\\] ${id} `, 'm')); if (s < 0) return ''; const rest = md.slice(s); const e = rest.slice(1).search(/\n- \[.\] /); return e < 0 ? rest : rest.slice(0, e + 1); };
const IMG = ['desktop.jpg', 'mobile.jpg', 'terminal.jpg', 'empty.jpg'];
/** T-040 條目的檢查，回傳錯誤清單 */
const t040IssueErrors = (md) => {
  const block = issueBlock(md, 'T-040');
  if (!block) return ['沒有 T-040 條目'];
  const rows = block.split('\n').filter((l) => /^ {4}\d+\. /.test(l));
  const errs = [];
  for (const n of [...Array(19).keys()].map((i) => i + 1).concat(21)) {
    const row = rows.find((l) => new RegExp(`\\bD${n}(?!\\d)`).test(l));
    if (!row) errs.push(`缺 D${n} 列`);
    else if (!/推薦|→/.test(row)) errs.push(`D${n} 列沒有推薦`);
  }
  const d20 = rows.find((l) => /\bD20(?!\d)/.test(l));
  if (!d20 || !(d20.includes('t038') && d20.includes('AC15') && d20.includes('t039') && d20.includes('AC8.1') && d20.includes('互斥'))) errs.push('D20 列沒註明 t038 AC15.x 與 t039 AC8.1 互斥的處理方式');
  const ac34 = rows.find((l) => l.includes('T-040 AC3.4'));
  if (!ac34) errs.push('沒有含「T-040 AC3.4」的列');
  else if (!(ac34.includes('轉人工') || (ac34.includes('截圖待人工覆核') && IMG.every((i) => ac34.includes(i))))) errs.push('AC3.4 列沒有「截圖待人工覆核＋四張截圖路徑」或「轉人工」');
  return errs;
};

test('AC13.1 ISSUES.md 中 T-039 與 T-040 待確認並存', (t) => {
  // 判斷函式自測（CI 沒有 ISSUES.md 也跑）：缺 AC3.4 列、缺 D 列、缺 D20 註明都會被抓到
  const mk = (rows) => `# ISSUES\n- [?] T-039 x\n    1. a\n- [ ] T-040 y\n  - 待確認：\n${rows.map((r, i) => `    ${i + 1}. ${r}`).join('\n')}\n`;
  const full = [...[...Array(19).keys()].map((i) => `D${i + 1} 題 → 推薦 A`), 'D20 題 → 照 A；t038 AC15.x 與 t039 AC8.1 互斥，t039 放寬為 T-039 仍在', 'D21 題 → 推薦 A', 'T-040 AC3.4 截圖待人工覆核：' + IMG.join('、')];
  assert.deepEqual(t040IssueErrors(mk(full)), []);
  assert.ok(t040IssueErrors(mk(full.slice(0, -1))).some((e) => e.includes('AC3.4')), '缺 AC3.4 列要紅');
  assert.ok(t040IssueErrors(mk(full.filter((r) => !r.startsWith('D5 ')))).includes('缺 D5 列'));
  assert.ok(t040IssueErrors(mk(full.map((r) => r.replace('互斥', '')))).some((e) => e.includes('D20')));
  assert.deepEqual(t040IssueErrors(mk(full.map((r) => (r.startsWith('T-040 AC3.4') ? 'T-040 AC3.4 轉人工：截不到圖' : r)))), [], '截不到圖時含「轉人工」即可');
  assert.deepEqual(t040IssueErrors('# ISSUES\n- [?] T-039 x\n'), ['沒有 T-040 條目']);
  if (!fs.existsSync(path.join(REPO, 'ISSUES.md'))) return t.skip('ISSUES.md 只在本機（已 gitignore）：缺檔 skip，檔案存在時強度不變（依據 T-041 AC10.1）');
  const md = read('ISSUES.md');
  assert.deepEqual(t040IssueErrors(md), []);
  assert.ok(issueBlock(md, 'T-039').includes('T-039'), 'T-039 條目仍在');
  // 截圖路徑指到的檔案存在（有 docs/specs 才查）
  if (fs.existsSync(path.join(REPO, 'docs/specs/T-040_evidence'))) for (const i of IMG) assert.ok(fs.existsSync(path.join(REPO, 'docs/specs/T-040_evidence/inspector-tabs', i)), `${i} 存在`);
});

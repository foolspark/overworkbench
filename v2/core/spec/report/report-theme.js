// v2/core/spec/report/report-theme.js — 開發報告的版面範本（樣式＋互動 JS）與走樣檢查。
// 版面以使用者定案的報告 html 為準（12-11 逐輪確認的那一份）：樣式與 JS 由 report-theme-cli.js 抽成 report-theme/theme.css、theme.js，
// report.js 組報告時嵌進去；產生的報告也帶同樣的 <style id="cc-report-css">／<script id="cc-report-js">，改好的報告可以再抽回來。
// 走樣檢查：範本 CSS 用到的 class、JS 會找的 id 與 class，產生器的輸出都要有，不然樣式套不上、互動會壞（CC-95 之後的教訓：版面只照文字規格重寫，外觀跑掉沒人擋）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from './report.js';

// CC_REPORT_THEME_DIR 只給測試用：指到暫存資料夾，--from 才不會覆寫真的範本
export const THEME_DIR = process.env.CC_REPORT_THEME_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'report-theme');
export const THEME_CSS = path.join(THEME_DIR, 'theme.css');
export const THEME_JS = path.join(THEME_DIR, 'theme.js');

/** 從報告 html 抽出樣式與 JS：先找帶 id 的（產生器輸出），沒有就取第一個 <style> 與第一個沒有 src 的 <script>（手寫的定案稿） */
export function extractTheme(html) {
  const pick = (tag, id) => {
    const byId = html.match(new RegExp(`<${tag}[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
    if (byId) return byId[1];
    for (const m of html.matchAll(new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi'))) if (!/\bsrc\s*=/.test(m[1] || '')) return m[2];
    return null;
  };
  return { css: pick('style', 'cc-report-css'), js: pick('script', 'cc-report-js') };
}

// CSS 選擇器裡的 class（@media 等 at-rule 的條件、@keyframes 的 from／to 不算；宣告區塊裡的值不會被當成選擇器）
export function cssClasses(css) {
  const out = new Set(), src = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of src.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1].trim();
    if (!sel || sel.startsWith('@') || /^(from|to|\d+%)/.test(sel)) continue;
    for (const c of sel.matchAll(/\.([a-zA-Z_][\w-]*)/g)) out.add(c[1]);
  }
  return out;
}

// JS 字串常值：裡面的選擇器會用到的 id（#x、getElementById）與 class（.x）；只用字串拼出來的（'d-'+v）不算
function jsLiterals(js) {
  return [...String(js || '').matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1] ?? m[2]);
}
export function jsRefs(js) {
  const ids = new Set(), classes = new Set(), literals = new Set();
  const src = String(js || '');
  for (const m of src.matchAll(/getElementById\(\s*['"]([\w-]+)['"]/g)) ids.add(m[1]);
  for (const s of jsLiterals(src)) {
    literals.add(s);
    if (/^[\w-]+$/.test(s)) continue; // 單一個字（'on'、'sel'）是 classList 用的名稱，不是選擇器
    for (const m of s.matchAll(/(?:^|[\s>+~,(\]a-z0-9])#([a-zA-Z_][\w-]*)/g)) ids.add(m[1]);
    for (const m of s.matchAll(/(?:^|[\s>+~,(\]a-z0-9])\.([a-zA-Z_][\w-]*)/g)) classes.add(m[1]);
  }
  return { ids, classes, literals };
}

function htmlRefs(html) {
  const classes = new Set(), ids = new Set();
  const body = String(html || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '');
  for (const m of body.matchAll(/\sclass="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c) classes.add(c);
  for (const m of body.matchAll(/\sid="([^"]*)"/g)) ids.add(m[1]);
  return { classes, ids };
}

/**
 * 走樣檢查：回 { css: [範本 CSS 有、輸出沒有的 class], jsIds: [JS 會找、輸出沒有的 id], jsClasses: [JS 選擇器用到、輸出沒有的 class] }。
 * JS 在執行時才加上的 class（以單字字串常值出現在 JS 裡，例 'on'、'sel'、'flash'）不算缺。
 */
export function themeDrift({ css, js, html }) {
  const h = htmlRefs(html), j = jsRefs(js);
  const dynamic = (c) => j.literals.has(c);
  return {
    css: [...cssClasses(css)].filter((c) => !h.classes.has(c) && !dynamic(c)).sort(),
    jsIds: [...j.ids].filter((i) => !h.ids.has(i)).sort(),
    jsClasses: [...j.classes].filter((c) => !h.classes.has(c) && !dynamic(c)).sort(),
  };
}

/** 走樣檢查用的示範報告：五種判定、實機有圖／缺圖、題號與決策題、收尾資料、驗收違反項都有，範本用到的元素才會全部出現 */
export function sampleReport() {
  const id = 'T-0';
  const acs = [
    ['AC1.1', '原型確認', 'pass', 'manual'], ['AC1.2', '正向', 'pass', 'auto'], ['AC1.3', '邊界', 'wait', 'manual'],
    ['AC2.1', '失敗', 'fail', 'auto'], ['AC2.2', '正向', 'na', 'auto'], ['AC2.3', '正向', 'todo', 'auto'],
  ];
  const plan = {
    title: '示範',
    slices: [{ id: 'S1', title: '第一片', acs: ['AC1.1', 'AC1.2', 'AC1.3'], blockedBy: [] }, { id: 'S2', title: '第二片', acs: ['AC2.1', 'AC2.2', 'AC2.3'], blockedBy: ['S1'] }, { id: 'S3', title: '空切片', acs: [], blockedBy: [] }],
    acceptance: acs.map(([a, kind]) => ({ id: a, kind, given: '前提', when: '動作', then: `${a} 預期`, test: `T_${a}` })),
    baseline: [{ id: 'B1', text: '舊行為', verify: '比對' }],
  };
  const row = ([a, , verdict, mode]) => ({ id: a, verdict, mode, plain: `${a} {v:1} {e:按鈕} {k:條件}`, tests: [`T_${a}`], evidence: a === 'AC1.1' ? ['s.jpg', 'n.txt'] : [], red: 'r.txt', green: 'g.txt', detail: '說明', waitFor: verdict === 'wait' ? '實機看' : '' });
  const slices = [
    { file: 'S1.json', data: { slice: 'S1', title: '第一片', status: 'done', group: 'user', summary: '看得到的改變', acs: acs.slice(0, 3).map(row), decisions: [{ gap: 'GAP-1', q: 2, ac: 'AC1.2', text: '預設', why: '推薦', revert: '改回' }], selfRepairs: [{ ac: 'AC1.2', hypothesis: '假設', change: '改法', result: '過' }], baseline: [{ title: '基準', text: '不變', verify: '比對' }], handoff: { files: [{ path: 'a.js', symbols: ['f'] }], publicMembers: ['f'], notes: ['注意'] }, model: 'sonnet', tempFiles: ['t.txt'] } },
    { file: 'S2.json', data: { slice: 'S2', title: '第二片', status: 'partial', group: 'internal', summary: '內部改變', acs: acs.slice(3, 5).map(row) } },
  ];
  const final = { brief: { why: '需求', headline: '公告', result: '結果', next: '之後', items: ['新功能', '改進', '修正', '底層'].map((tag) => ({ tag, text: tag })) }, conclusion: '結論', done: ['完成一件'], notDone: ['還差一件'], watch: ['留意一件'], humanSteps: ['push'], fullTest: { cmd: 'npm test', pass: 1, fail: 0, log: 'full.txt', note: '全過' }, evidence: ['sum.png'], notes: ['收尾'], retro: ['回顧'], worktree: '無', overlap: '無' };
  const verify = { model: 'opus', checked: ['N1'], violations: [{ clause: 'N1', file: 'a.js', line: 1, what: '改了', why: '違反', confidence: 'high' }], notes: ['看過'] };
  const asks = [{ text: 'AC1.1 實機看畫面' }, { text: 'GAP-1 預設值？', def: 'A', settled: true }, { text: 'AC1.3 手動切換', answer: '符合' }];
  return buildReport({ id, plan, slices, final, verify, asks, commits: { 'AC1.1': ['abc1234'] }, exists: (f) => !f.endsWith('n.txt'), errors: ['示範問題'] }).html;
}

export const readTheme = () => ({ css: fs.readFileSync(THEME_CSS, 'utf8'), js: fs.readFileSync(THEME_JS, 'utf8') });

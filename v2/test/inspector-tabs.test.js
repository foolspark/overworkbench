// 脈絡（右欄 #inspector）原位三分頁的接線、樣式位置與資料管線不變（T-040 S7）。
// node 內沒有 DOM，DOM 接線、CSS 位置、資料管線都用原始碼斷言守；外觀靠截圖覆核（AC3.4）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as WS from './web-src.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const raw = (rel) => fs.readFileSync(path.join(WS.WEB, rel), 'utf8').replace(/\r\n/g, '\n');
const insp = () => raw('js/ui/inspector.js');
const quota = () => raw('js/ui/quota.js');

// 函式本文：從 `function name(` 到第一個行首的 `}`
function fnBody(src, name) {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `找不到 function ${name}`);
  const j = src.indexOf('\n}\n', i);
  return src.slice(i, j + 2);
}
function refreshBody(src) {
  const i = src.indexOf('const refreshSoon = debounce(');
  assert.ok(i >= 0, '找不到 refreshSoon');
  const j = src.indexOf('\n}, ', i);
  return src.slice(i, src.indexOf('\n', j + 1));
}
const count = (s, w) => s.split(w).length - 1;

// a2bd9bc 的基準（CI 可能沒有那個 commit，所以寫死）
const VISIBLE = "() => document.visibilityState === 'visible' && (isMobile() ? document.body.classList.contains('m-insp') : !document.body.classList.contains('no-insp'));";
const GATES = [
  "plug.on('tabcolor.color-swatches') && colorSwatches(t, c)",
  "const hoOk = plug.fits('handoff.handoff-card');",
  "plug.on('notes.notes') && !isShell(t)",
  "plug.on('knowledge.related') && !isShell(t)",
  "plug.on('devflow.git-buttons') && bgOk('reorganize') ? gitButtons(",
  "if (plug.on('devflow.reorg'))",
  "c && plug.on('knowledge.harvest') && bgOk('harvest')",
];

function checkTabsWiring(src) {
  assert.match(src, /import \{[^}]*\} from '\.\.\/inspector-tabs-map\.js';/, '要 import inspector-tabs-map.js');
  assert.match(src, /^let inspTab = DEFAULT_TAB;/m, '模組層 let inspTab = DEFAULT_TAB');
  assert.match(src, /^const inspScroll = \{ status: 0, task: 0, doc: 0 \};/m, '模組層 inspScroll');
  assert.match(src, /h\('div\.insp-tabs', \{ role: 'tablist'/, '頁籤列 div.insp-tabs[role=tablist]');
  assert.match(src, /h\('button\.insp-tab', \{[^\n]*role: 'tab',[^\n]*dataset: \{ tab: key \}/, 'button.insp-tab[role=tab][data-tab]');
  assert.match(src, /h\('div\.insp\.insp-panel', \{[^\n]*role: 'tabpanel',[^\n]*dataset: \{ tab: key \}/, 'div.insp-panel[role=tabpanel][data-tab]');
  assert.match(src, /for \(const \{ key, label \} of TABS\)/, '頁籤按鈕依 TABS 產生（status／task／doc）');
  const body = fnBody(src, 'renderInspector');
  assert.ok(!body.includes("'status'") && !body.includes('"status"'), 'renderInspector 不得用字面值 status 決定面板');
  assert.match(body, /hidden: key !== inspTab/, '面板顯示由 inspTab 決定');
  const rc = body.indexOf('replaceChildren(');
  const st = body.indexOf('scrollTop');
  assert.ok(rc > 0 && st > 0, '要有 replaceChildren 與 scrollTop');
  assert.ok(st < rc, '讀 scrollTop 要在 replaceChildren 之前');
  assert.match(body.slice(0, rc), /inspScroll\[inspTab\] = prev\.scrollTop/, '重繪前存進 inspScroll[舊 inspTab]');
  assert.match(body.slice(rc), /panels\[inspTab\]\.scrollTop = inspScroll\[inspTab\]/, '重繪後寫回新面板的 scrollTop');
  assert.equal(count(body, 'replaceChildren('), 1, 'renderInspector 只有一處 replaceChildren');
}

test('AC3.2 右欄原位產生脈絡三分頁並在重繪時保留選中頁籤與捲動位置', () => {
  const src = insp();
  checkTabsWiring(src);
  // 邊界：手機標題列每次重繪都排在頁籤列之前（mobileHead 寫法照舊）
  assert.match(src, /h\('div\.insp-head\.m-only'/);
  assert.match(fnBody(src, 'renderInspector'), /replaceChildren\(mobileHead\(\), tabBar\(panels\)/);
  // 邊界：SESSION／PID／CONTEXT 照舊
  assert.match(src, /h\('h3', 'SESSION'\)/);
  assert.match(src, /h\('h3', 'PID'\)/);
  assert.match(src, /h\('h3', `CONTEXT \$\{pct\}%`\)/);
  assert.match(src, /h\('h3', 'CONTEXT'\)/);
  // 邊界：7 個閘控 key 仍在原本的判斷式
  for (const g of GATES) assert.ok(src.includes(g), `閘控不見：${g}`);
  // 沒有新增 localStorage 鍵與版面存檔呼叫（a2bd9bc：inspector.js 5 處 localStorage、mobile.js 0 處）
  assert.equal(count(src, 'localStorage'), 5, 'inspector.js 不新增 localStorage');
  const mob = raw('js/mobile.js');
  assert.equal(count(mob, 'localStorage'), 0, 'mobile.js 不新增 localStorage');
  // T-041 R5：只有任務頁入口 openTaskTab 可以展開右欄並存版面（saveLayout({insp:true})），其餘仍不得出現
  const noEntry = src.replace(/export function openTaskTab[\s\S]*?\n\}\n/, '');
  assert.equal(count(src, 'saveLayout('), 1, 'saveLayout 只在 openTaskTab 呼叫一次');
  for (const s of [noEntry, mob]) assert.ok(!/saveLayout|saveAppState/.test(s.replace(/import \{[^}]*\} from '\.\.\/store\.js';/, '')), '不新增 saveLayout／saveAppState');
  // #inspector 仍是空的 <aside>
  assert.match(raw('index.html'), /<aside id="inspector"[^>]*><\/aside>/);
  // 邊界：沒有新增計數 id 與圖示
  try {
    execFileSync('git', ['cat-file', '-e', 'a2bd9bc^{commit}'], { cwd: ROOT, stdio: 'ignore' });
    const diff = execFileSync('git', ['diff', '--name-only', 'a2bd9bc', '--', 'v2/core/usage.js', 'tools/icons.mjs'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(diff.trim(), '', 'usage.js／icons.mjs 不得改動');
  } catch (e) { if (e instanceof assert.AssertionError) throw e; /* 淺 clone 沒有基準 commit：略過這一項 */ }
});

test('AC3.2 檢查點（失敗）：用字面值 status 或在 replaceChildren 之後才讀 scrollTop 時斷言轉紅', () => {
  const src = insp();
  checkTabsWiring(src);
  const lit = src.replace('hidden: key !== inspTab', "hidden: key !== 'status'");
  assert.throws(() => checkTabsWiring(lit), /字面值 status/);
  const body = fnBody(src, 'renderInspector');
  const lines = body.split('\n');
  const si = lines.findIndex((l) => l.includes('prev.scrollTop'));
  const ri = lines.findIndex((l) => l.includes('replaceChildren('));
  const moved = [...lines];
  const [ln] = moved.splice(si, 1);
  moved.splice(ri, 0, ln); // 搬到 replaceChildren 之後
  const prevDecl = moved.findIndex((l) => l.includes("const prev = box.querySelector"));
  moved.splice(prevDecl, 1);
  assert.throws(() => checkTabsWiring(src.replace(body, moved.join('\n'))), /scrollTop/);
  assert.throws(() => checkTabsWiring(src.replace('let inspTab = DEFAULT_TAB;', "let inspTab = 'status';")), /inspTab/);
});

// 去掉 @media 區塊後剩下的內容（桌面規則）
function stripMedia(css) {
  let out = '', i = 0;
  while (i < css.length) {
    const m = css.indexOf('@media', i);
    if (m < 0) { out += css.slice(i); break; }
    out += css.slice(i, m);
    let d = 0, j = css.indexOf('{', m);
    for (; j < css.length; j++) { if (css[j] === '{') d++; else if (css[j] === '}' && --d === 0) break; }
    i = j + 1;
  }
  return out;
}
function mediaOnly(css) {
  const rest = stripMedia(css);
  return css.length - rest.length > 0 ? css.replace(rest, '') : '';
}
function ruleBodies(css, sel) {
  const re = new RegExp(`(^|[,}\\s])${sel.replace(/[.[\]"=]/g, '\\$&')}(?=[\\s,{:\\[])[^{]*\\{([^}]*)\\}`, 'g');
  return [...css.matchAll(re)].map((m) => m[2]);
}

test('AC3.3 脈絡頁籤樣式位置、44px 觸控與 motion tokens', () => {
  const ic = raw('css/inspector.css'), mc = raw('css/mobile.css');
  const desk = stripMedia(ic);
  for (const s of ['.insp-tabs', '.insp-tab', '.insp-panel']) assert.ok(ruleBodies(desk, s).length, `inspector.css 桌面規則缺 ${s}`);
  assert.ok(!mediaOnly(ic).includes('.insp-tab'), 'inspector.css 的頁籤規則不得在 @media 內');
  // 手機規則只在 mobile.css 的 @media 內
  assert.ok(!stripMedia(mc).includes('.insp-tab'), 'mobile.css 的頁籤規則要在 @media 內');
  const mob = ruleBodies(mediaOnly(mc), '.insp-tab').join(';');
  const px = (k) => { const m = new RegExp(`${k}:\\s*(\\d+)px`).exec(mob); return m ? +m[1] : 0; };
  assert.ok(px('min-height') >= 44, `手機 .insp-tab min-height ≥ 44px（實得 ${px('min-height')}）`);
  assert.ok(px('min-width') >= 44, `手機 .insp-tab min-width ≥ 44px（實得 ${px('min-width')}）`);
  // 其他 CSS 檔不放頁籤規則
  for (const f of fs.readdirSync(path.join(WS.WEB, 'css'))) {
    if (f === 'inspector.css' || f === 'mobile.css') continue;
    assert.ok(!raw('css/' + f).includes('.insp-tab'), `${f} 不得有頁籤規則`);
  }
  assert.ok(!raw('style.css').includes('.insp-tab'), 'style.css 不得有頁籤規則');
  // motion：頁籤相關的 transition／animation 只用 var(--motion-*)
  const all = WS.css();
  const tabRules = [...all.matchAll(/[^{}]*\.insp-(?:tabs?|panel)[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(tabRules.length >= 3);
  for (const b of tabRules) {
    for (const d of b.match(/(?:transition|animation)[a-z-]*\s*:[^;]*/g) || []) {
      assert.ok(!/(^|[\s,(:])\d*\.?\d+m?s\b/.test(d.replace(/var\(--motion-[a-z-]+\)/g, '')), `寫死時長：${d}`);
      assert.match(d, /var\(--motion-/, `要用 motion tokens：${d}`);
    }
  }
  assert.equal(count(all, 'prefers-reduced-motion'), 1, '不新增 prefers-reduced-motion');
  // 邊界：@media 之前 768px、500px 各 1 處
  const pre = all.slice(0, all.lastIndexOf('@media'));
  assert.equal(count(pre, 'max-width: 768px'), 1);
  assert.equal(count(pre, 'max-height: 500px'), 1);
  // 失敗情況：串接結果要找得到 .insp-tabs
  assert.ok(all.includes('.insp-tabs'));
});

function checkPipeline(src, q) {
  const rb = refreshBody(src);
  assert.match(rb, /\n\}, 300\);$/, '去抖 300ms');
  assert.ok(rb.includes('updateUsageChip(u)') && rb.includes('updateUsageChip(null)'), 'refreshSoon 仍更新 #usage chip');
  const paths = [...rb.matchAll(/api\.get\((['`])(\/api\/[^'`?$]*)/g)].map((m) => m[2]);
  assert.deepEqual(paths, ['/api/conversations/', '/api/knowledge/related', '/api/branch', '/api/git/status'], 'refreshSoon 的 API 清單與順序');
  assert.equal(count(rb, 'await loadNotes('), 1, '筆記仍經 loadNotes 抓');
  assert.equal(count(rb, 'api.'), 4, 'refreshSoon 不新增請求');
  assert.equal(count(src, 'api.get('), 5, 'inspector.js 的 GET 請求數同 a2bd9bc');
  assert.equal(count(src, 'fetch('), 0, '不另開 fetch');
  // apiError：模組層旗標，只在既有失敗分支設 true、成功路徑設 false
  assert.match(src, /^let apiError = false;/m, '模組層 let apiError');
  assert.equal(count(rb, 'apiError'), 2, 'refreshSoon 只有兩處 apiError');
  assert.match(rb, /if \(u\.ok\) \{ usage = u; apiError = false; \} else \{ usage = null; apiError = true; \}/, 'apiError 只在 u.ok 的成功／失敗分支賦值');
  assert.ok(!/if \(!?apiError|apiError \?|apiError &&|&& apiError|\|\| apiError/.test(rb), 'refreshSoon 不得依 apiError 增減請求');
  // git 狀態仍只抓 1 次且受閘控
  assert.equal(count(src, '/api/git/status'), 1);
  const gl = src.split('\n').find((l) => l.includes("api.get('/api/git/status"));
  const gi = src.split('\n').indexOf(gl);
  assert.ok((src.split('\n')[gi - 1] + gl).includes("plug.on('devflow.git-buttons')"), 'git 狀態受 devflow.git-buttons 閘控');
  // 可見判斷不看頁籤，quota.js 的 visible() 與 a2bd9bc 逐字相同
  assert.ok(src.includes('const inspVisible = ' + VISIBLE), 'inspVisible 不動');
  assert.ok(q.includes('const visible = ' + VISIBLE), 'quota.js visible() 不動');
  assert.ok(!/inspTab|insp-tab|頁籤/.test(VISIBLE));
  // 額度卡：同一個節點搬進狀態頁
  assert.equal(count(src, 'quotaCard()'), 1, 'quotaCard() 只呼叫一次');
  assert.match(src, /const qc = quotaCard\(\);/);
  assert.match(src, /put\('quota', qc\)/);
  assert.match(fnBody(src, 'renderInspector'), /panels\[tabOfBlock\(name\)\]\.appendChild\(node\)/, '用 appendChild 搬同一個節點');
  assert.ok(!src.includes("h('div.quota'"), '不得新建額度卡');
  // quota.js 檔頭註解
  const head = q.split('\n')[1];
  assert.ok(head.includes('資訊欄開著時查') && !q.includes('只在卡片看得到時查'), 'quota.js 檔頭註解改成「資訊欄開著時查」');
}

test('AC5.1 分頁化不改資料管線與額度卡節點', () => {
  const src = insp(), q = quota();
  checkPipeline(src, q);
  // 檢查點（邊界）：停在任務頁也不跳過 fetch
  assert.ok(!/inspTab/.test(refreshBody(src)), 'refreshSoon 不看頁籤');
  // 檢查點（失敗）：重複呼叫 quotaCard、新增 fetch → 斷言轉紅
  assert.throws(() => checkPipeline(src.replace('const qc = quotaCard();', 'const qc = quotaCard(); quotaCard();'), q), /quotaCard/);
  const extra = src.replace("const r = await api.get('/api/knowledge/related", "if (apiError) await api.get('/api/retry'); const r = await api.get('/api/knowledge/related");
  assert.throws(() => checkPipeline(extra, q));
  assert.throws(() => checkPipeline(src, q.replace('資訊欄開著時查', '只在卡片看得到時查')), /檔頭註解/);
});

test('AC2.3 額度卡空狀態字改用脈絡用語', () => {
  const q = quota();
  const m = /if \(!res\) body\.push\(h\('div\.kv', busy \? '讀取中…' : '([^']*)'\)\);/.exec(q);
  assert.ok(m, '找不到額度卡空狀態字');
  assert.ok(m[1].includes('脈絡'), `空狀態字要含「脈絡」：${m[1]}`);
  assert.ok(!q.includes('開啟資訊欄時會查詢額度'));
  // 邊界：斷言只比對那句字串，檔頭註解寫「資訊欄開著時查」照樣綠
  const withHead = q.replace(/^(\/\/[^\n]*\n)[^\n]*/, '$1// 資訊欄開著時查');
  assert.ok(!withHead.includes('開啟資訊欄時會查詢額度'));
});

// 手機版面（T-001 R10）的靜態守門：畫面本身靠 Electron 自檢截圖驗（CC_BOOT_SIZE＋CC_BOOT_SHOT_SCRIPT），
// 這裡只擋「之後改壞了也不會有測試紅」的幾件事：viewport、斷點只有一個且前後端一致、手機樣式不混進桌面規則、手機開合不寫進 layout。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8');
// 手機版面的條件（#47）：窄視窗，或觸控裝置的矮視窗（手機橫向）。JS、手機區塊、.m-only 的反向規則三處同一個
const BREAK = '(max-width: 768px), (pointer: coarse) and (max-height: 500px)';
const NOT_BREAK = '@media not all and (max-width: 768px) { @media not all and (pointer: coarse) and (max-height: 500px) {';

test('index.html 有 viewport，而且沒有擋掉使用者縮放 [T-001 AC10.1]', () => {
  const m = /<meta name="viewport" content="([^"]*)">/.exec(read('index.html'));
  assert.ok(m, '缺 viewport meta');
  const parts = m[1].split(',').map((x) => x.trim());
  assert.ok(parts.includes('width=device-width') && parts.includes('initial-scale=1') && parts.includes('viewport-fit=cover'), m[1]);
  assert.ok(!/maximum-scale|user-scalable/i.test(m[1]), '不可用 maximum-scale／user-scalable 擋縮放');
});

test('手機樣式集中在 style.css 尾端同一個斷點區塊，之前的桌面規則不含這個斷點 [T-001 AC10.3]', () => {
  const css = read('style.css');
  const at = css.indexOf(`@media ${BREAK} {`);
  assert.ok(at > 0, '找不到手機版面的 @media 區塊');
  const before = css.slice(0, at);
  // 區塊之前唯一跟手機有關的規則：.m-only 在桌面寬度不顯示
  assert.equal(before.split('max-width: 768px').length - 1, 1, '桌面規則區只該有 .m-only 那一條提到手機斷點');
  assert.equal(before.split('max-height: 500px').length - 1, 1, '桌面規則區只該有 .m-only 那一條提到手機斷點');
  // 反面＝兩段都不成立：兩層 @media（AND）。寫成 `not all and (A), not all and (B)` 是「或」，手機直向（B 不成立）會把 .m-only 藏掉
  assert.ok(before.includes(`${NOT_BREAK} .m-only { display: none !important; } } }`), '.m-only 的隱藏條件要是手機斷點的反面（不留 768～769px 的空隙）');
  // 斷點之後只剩手機區塊，沒有再接桌面規則（減少動態效果只有檔頭的全域規則，見 motion.test.js）
  const tail = css.slice(at).replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0; const tops = [];
  for (let i = 0, start = 0; i < tail.length; i++) {
    if (tail[i] === '{') { if (depth === 0) tops.push(tail.slice(start, i).trim()); depth++; } else if (tail[i] === '}') { depth--; if (depth === 0) start = i + 1; }
  }
  assert.equal(depth, 0, '大括號沒對齊');
  assert.ok(tops.length >= 1 && tops.every((t) => t.startsWith(`@media ${BREAK}`)), '斷點區塊之後出現別的規則：' + tops.join(' | '));
});

test('JS 用同一個斷點判斷手機版面，不看 user agent；手機的開合不寫進 layout [T-001 AC10.1]', () => {
  const js = read('js/mobile.js');
  assert.ok(js.includes(`MOBILE_MQ = '${BREAK}'`), 'mobile.js 的斷點要跟 style.css 一致');
  assert.ok(!/userAgent/.test(js), '不可用 user agent 判斷');
  assert.ok(!/saveLayout|saveAppState|localStorage/.test(js), '手機的抽屜／資訊欄開合不可寫進桌面的 layout');
  const app = read('js/app.js');
  assert.match(app, /'toggle-side': \(\) => \(isMobile\(\) \? toggleDrawer\(\) : toggleLayout\('side', 'no-side'\)\)/);
  assert.match(app, /'toggle-insp': \(\) => \(isMobile\(\) \? toggleMobileInspector\(\) : toggleLayout\('insp', 'no-insp'\)\)/);
});

test('只給手機用的元素都標了 .m-only（桌面寬度不顯示） [T-001 AC10.3]', () => {
  const html = read('index.html');
  for (const id of ['more-btn', 'm-scrim']) assert.match(html, new RegExp(`id="${id}" class="[^"]*\\bm-only\\b`), id);
  assert.match(read('js/ui/inspector.js'), /h\('div\.insp-head\.m-only'/);
  assert.match(read('js/ui/palette.js'), /h\('button\.icon\.m-only'/);
});

test('手機的分頁列、動作列按鈕高 30px（#53 刻意的例外；特殊鍵列在 softkeys.test.js），全站的 button 規則仍是 44px', () => {
  const css = read('style.css');
  const block = css.slice(css.indexOf(`@media ${BREAK} {`));
  assert.ok(block.includes('button, select { min-height: 44px; }'), '全站按鈕在手機上仍至少 44px');
  assert.match(block, /\n  \.tab, body\.tab-auto \.tab \{[^}]*min-width: 104px;[^}]*min-height: 30px;/);
  assert.match(block, /\n  \.tab \.x \{ min-width: 44px; min-height: 30px; \}/);
  assert.match(block, /\n  #tabs \.newtab \{ min-width: 44px; min-height: 30px; \}/);
  assert.match(block, /\n  #actionbar button \{[^}]*min-height: 30px;/);
});

test('手機頂列的搜尋框與用量鈕高 30px（#65），寬仍 ≥ 44px；桌面規則沒有這條', () => {
  const css = read('style.css');
  const block = css.slice(css.indexOf(`@media ${BREAK} {`));
  assert.match(block, /\n  #palette-btn, #usage \{ min-height: 30px; height: 30px;[^}]*align-self: center; \}/);
  assert.match(block, /\n  #palette-btn \{ flex: 1 1 44px; min-width: 44px; \}/);
  assert.match(block, /button\.icon, button\.chip[^{]*\{ min-width: 44px; \}/, '#usage 是 button.chip，寬仍至少 44px');
  assert.ok(!css.slice(0, css.indexOf(`@media ${BREAK} {`)).includes('#palette-btn, #usage'));
});

// 底部面板（#58）：openLayer({ sheet: true }) 在 .layer 加 sheet；樣式只在手機區塊（桌面照常是置中的對話框），其他全螢幕圖層不受影響
test('底部面板：openLayer 的 sheet 選項掛 .layer.sheet，樣式只寫在手機區塊，鍵盤開著時貼在可視範圍底部 (#58)', () => {
  const layer = read('js/ui/layer.js');
  assert.match(layer, /export function openLayer\(\{[^)]*\bsheet = false\b/);
  assert.match(layer, /h\('div\.layer', \{ class: sheet \? 'sheet' : null \}/);
  const css = read('style.css');
  const at = css.indexOf(`@media ${BREAK} {`);
  assert.ok(!css.slice(0, at).includes('.sheet'), '桌面規則區不可有 .sheet 的樣式');
  const block = css.slice(at);
  assert.match(block, /\n  \.layer\.sheet \{[^}]*justify-content: flex-end;/);
  assert.match(block, /\n  \.layer\.sheet \.box \{[^}]*border-radius: 14px 14px 0 0;/);
  assert.match(block, /\n  \.layer\.sheet \.box \{[^}]*padding-bottom: env\(safe-area-inset-bottom\);/);
  // 鍵盤開著（html.kb-open）時用 --vvh／--vvtop，body 有 zoom 要除回 --ui
  assert.match(block, /\n  html\.kb-open \.layer\.sheet \{[^}]*height: calc\(var\(--vvh\) \/ var\(--ui\)\);/);
});

test('「更多」在手機版面是沒有搜尋欄的底部面板，而且不 focus 輸入框（不叫出螢幕鍵盤） (#58)', () => {
  const js = read('js/ui/palette.js');
  assert.match(js, /const sheet = lock && scope === 'action' && isMobile\(\);/);
  assert.match(js, /openLayer\(\{ cls: 'palette', sheet,/);
  assert.match(js, /!sheet && h\('div\.pin'/, '底部面板不渲染搜尋列');
  // 所有 focus 都經過 focusSearch()，它在底部面板不做事
  assert.match(js, /const focusSearch = \(\) => \{ if \(!sheet\) input\.focus\(\); \};/);
  assert.equal(js.split('input.focus()').length - 1, 1, '只有 focusSearch() 裡可以直接呼叫 input.focus()');
});

test('觸控上拖曳排序：把手 touch-action: none、拿起後擋 touchmove（否則瀏覽器接手捲動、發 pointercancel） (#58)', () => {
  const css = read('style.css');
  const block = css.slice(css.indexOf(`@media ${BREAK} {`));
  assert.match(block, /\n  \.palette \.it \.grip \{[^}]*touch-action: none;[^}]*min-width: 44px;/);
  const ds = read('js/ui/dragsort.js');
  assert.match(ds, /addEventListener\('touchmove', [a-zA-Z]+, \{ capture: true, passive: false \}\)/);
});

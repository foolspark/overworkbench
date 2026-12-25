// cursorjump-map.js — 桌面輸入框快速移動游標（#140）的純邏輯：不碰 DOM、不 import 其他模組，node 測試直接 import（v2/test/cursorjump.test.js）。
// 接線在 tabs.js（按鍵在 attachCustomKeyEventHandler、點擊在 pane 的 click）。
//
// 依據（claude 2.1.332 的輸入框按鍵處理，從執行檔讀出，未實機驗證）：
// - ctrl／meta＋←→ 已經是跳詞、meta／ctrl＋Backspace 是刪詞：xterm 送的 ESC[1;3D、ESC[1;5D、ESC DEL 都會被認，不必攔。
// - ⌘（superKey）＋← 是 startOfLine、＋→ 是 End 同一條路、＋Backspace 是 Ctrl+U：xterm 對 ⌘＋方向鍵什麼都不送，所以由這裡轉成 Home／End／Ctrl+U。
// - Ctrl+Home／End、⌘↑↓ claude 都沒有「整段開頭／結尾」：改成一步一步上下移到框的第一／最後一列再 Home／End。
//   不連送 ←：輸入框空的時候 claude 的 ← 有「再按一次 ←」的雙按動作。也不在第一列送 ↑：會叫出歷史訊息蓋掉草稿。
//
// 列模型：row(y) 回該列的格子陣列 [{ ch, w }]（xterm 的 getChars()／getWidth()；全形字第一格 w=2、第二格 w=0 且 ch 是空字串），
// y 是可見畫面的列號（跟 buffer.cursorY 同一套）。

/** 按鍵 → 要做的事；null＝不攔（交給 xterm）。mac：⌘ 組合；其他平台：Ctrl+Home／End。 */
export function cursorKeyFor(e, { mac }) {
  if (!e || e.isComposing || e.altKey || e.shiftKey) return null;
  if (mac) {
    if (!e.metaKey || e.ctrlKey) return null;
    return { ArrowLeft: 'lineStart', ArrowRight: 'lineEnd', Backspace: 'killLineStart', ArrowUp: 'inputStart', ArrowDown: 'inputEnd' }[e.key] || null;
  }
  if (!e.ctrlKey || e.metaKey) return null;
  return { Home: 'inputStart', End: 'inputEnd' }[e.key] || null;
}

const RULE_CH = new Set(['─', '━', '═', '╭', '╮', '╰', '╯', '┌', '┐', '└', '┘']);
const SIDE_CH = new Set(['│', '┃', '║']);
const isBlank = (c) => !c || c.ch === ' ' || c.ch === '';

/** 整列（去掉空白）只有框線字元，而且至少 8 個、佔整列六成以上：輸入框的上下框線（claude 畫滿整列；輸入內容裡短的 ──── 不算）。 */
export function isRuleRow(cells) {
  if (!cells) return false;
  let n = 0;
  for (const c of cells) {
    if (isBlank(c)) continue;
    if (!RULE_CH.has(c.ch)) return false;
    n++;
  }
  return n >= 8 && n >= cells.length * 0.6;
}

const PROMPT_CH = new Set(['\u276f', '>', '\u203a', '!']); // 提示符號：claude 的 U+276F、U+203A、舊版的 >、bash 模式的 !
const MAX_SCAN = 60; // 框最高幾列；超過就當找不到

// 這一列以提示符號加一個空白開頭（前面可有空白與側邊框線）：回內文第一欄，否則 -1
function promptStart(cells) {
  let x = 0;
  while (x < cells.length && (isBlank(cells[x]) || SIDE_CH.has(cells[x].ch))) x++;
  return x < cells.length && PROMPT_CH.has(cells[x].ch) && isBlank(cells[x + 1]) ? x + 2 : -1;
}

/**
 * 游標所在的輸入框：{ top, bottom, startCol }（top～bottom 是框內的列，startCol 是內文第一欄）；找不到回 null。
 * 條件：游標列不是框線、往上往下 MAX_SCAN 列內各有一條框線、框的第一列有提示符號（PROMPT_CH）加一個空白。
 * 往上找到的框線下一列沒有提示符號＝那是輸入內容裡的線，繼續往上找。往下沒辦法這樣驗（框下面是提示列），靠 isRuleRow 的寬度門檻。
 * 續行的縮排假設與提示符號同寬（claude 現況），所以每列都用同一個 startCol。
 */
export function inputBox(row, rows, cy) {
  if (!row(cy) || isRuleRow(row(cy))) return null;
  let top = -1, bottom = -1, startCol = -1;
  for (let y = cy - 1; y >= 0 && cy - y <= MAX_SCAN; y--) {
    if (!isRuleRow(row(y))) continue;
    startCol = promptStart(row(y + 1));
    if (startCol >= 0) { top = y + 1; break; }
  }
  for (let y = cy + 1; y < rows && y - cy <= MAX_SCAN; y++) if (isRuleRow(row(y))) { bottom = y - 1; break; }
  if (top < 0 || bottom < 0) return null;
  return { top, bottom, startCol };
}

// 內文尾（游標能停的最右欄）：最後一個非空白、非側邊框線的格子之後
function contentEnd(cells, startCol) {
  let end = cells.length;
  while (end > startCol && (isBlank(cells[end - 1]) || SIDE_CH.has(cells[end - 1].ch))) end--;
  return end;
}

/**
 * 上下移動的下一步：游標在第 cy 列、要到第 ty 列，回 'up'／'down'／null（到了、或再走會出框）。
 * 一次只走一步、每步看重畫後的游標再決定：不假設一下 ↑ 剛好移一列（長行換行時若 claude 照邏輯行移動，連送會在第一列多按 ↑ 叫出歷史）。
 */
export function rowStep(box, cy, ty) {
  if (!box || cy < box.top || cy > box.bottom || ty < box.top || ty > box.bottom || cy === ty) return null;
  return ty < cy ? 'up' : 'down';
}

/**
 * 點擊第二段（游標已在目標列）：從游標欄 cx 到點擊欄 tx 要按幾下 ←（負）／→（正）。
 * 按字元算：只數寬度大於 0 的格子，全形字一下。cx、tx 都夾在 [startCol, 內文尾]。
 */
export function colSteps(cells, cx, tx, box) {
  const end = Math.max(box.startCol, contentEnd(cells, box.startCol));
  const clamp = (x) => Math.min(Math.max(x, box.startCol), end);
  const t = clamp(tx), c = clamp(cx); // 游標也夾：停在內文尾之後的空白不是字元
  const lo = Math.min(c, t), hi = Math.max(c, t);
  let n = 0;
  for (let x = lo; x < hi; x++) if (cells[x] && cells[x].w > 0) n++;
  return t >= c ? n : -n;
}

/** 跳整段開頭（which='start'）／結尾（'end'）：上下走到框的第一／最後一列（rowStep），再 Home／End。 */
export function edgeTarget(box, which) {
  if (!box) return null;
  return which === 'start' ? { y: box.top, then: 'home' } : { y: box.bottom, then: 'end' };
}

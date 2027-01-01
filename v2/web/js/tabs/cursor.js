// tabs/cursor.js — 桌面輸入框快速移動游標（#140）與 IME 組字框不超出終端（T-040 R8 從 tabs.js 拆出）
import { tabTui } from '../store.js';
import { softKeySeq } from '../softkeys-map.js';
import { inputBox, rowStep, colSteps, edgeTarget } from '../cursorjump-map.js';
import { isShell } from './state.js';
import { feed } from './feed.js';
import { following } from './share.js';

// ── 桌面輸入框快速移動游標（#140）──
// 換算在 cursorjump-map.js（依據與 claude 按鍵處理的出處寫在那裡）。只對有 TuiProfile 的 agent 分頁；點擊定位與跳頭尾還要 tui.input.box（claude）。
// 前提：xterm 的游標停在 agent 輸入框的插入點（claude 為了 IME 會把真實游標擺在那裡）。找不到框就不動作。

// 可見畫面的列模型：row(y) 的 y 跟 buffer.cursorY 同一套（從 baseY 起算，與捲動位置無關）
function viewOf(term) {
  const b = term.buffer.active, cache = new Map();
  const row = (y) => {
    if (y < 0 || y >= term.rows) return null;
    if (!cache.has(y)) {
      const line = b.getLine(b.baseY + y), cells = [];
      for (let x = 0; x < term.cols; x++) { const c = line?.getCell(x); cells.push(c ? { ch: c.getChars(), w: c.getWidth() } : { ch: ' ', w: 1 }); }
      cache.set(y, cells);
    }
    return cache.get(y);
  };
  return { row, rows: term.rows, cx: b.cursorX, cy: b.cursorY };
}
const arrows = (tab, id, n) => softKeySeq(id, { appCursor: tab.term.modes.applicationCursorKeysMode }).repeat(n);
const hasBox = (tab) => !isShell(tab) && tabTui(tab)?.input?.box === 'rules';

// 回 true＝攔下了（不交給 xterm）
export function cursorKey(tab, what) {
  const tui = tabTui(tab);
  if (!tui || isShell(tab) || !tab.alive) return false;
  if (what === 'lineStart' || what === 'lineEnd') { feed(tab, arrows(tab, what === 'lineStart' ? 'home' : 'end', 1)); return true; }
  if (what === 'killLineStart') { const k = tui.keys?.killLineStart; if (!k) return false; feed(tab, k); return true; }
  // 跳整段開頭／結尾：一步一步上下走到框的第一／最後一列再 Home／End。找不到框（權限詢問、選單…）不攔：送 Home／End 可能動到選單的選項
  if (!hasBox(tab) || tab.moving) return false;
  const v = viewOf(tab.term), box = inputBox(v.row, v.rows, v.cy);
  const tg = edgeTarget(box, what === 'inputStart' ? 'start' : 'end');
  if (!tg) return false;
  moving(tab, async () => { if (await stepRows(tab, box, tg.y)) feed(tab, arrows(tab, tg.then, 1)); });
  return true;
}

// 同一個分頁一次只跑一個移動（等重畫期間不接受新的點擊／跳頭尾）
async function moving(tab, fn) {
  tab.moving = true;
  try { await fn(); } finally { tab.moving = false; }
}

// 送出後等游標離開 from 這一格、而且 agent 重畫完（最後一批輸出之後安靜 QUIET_MS）；逾時游標都沒動回 false。
// 看 onWriteParsed（一批輸出解析完）不看 onCursorMove（重畫中途會經過別的列）；重畫可能分好幾批，所以要等安靜
const QUIET_MS = 40;
function waitMoved(term, from, ms = 500) {
  return new Promise((resolve) => {
    const b = () => term.buffer.active;
    const moved = () => b().cursorX !== from.x || b().cursorY !== from.y;
    let quiet = 0;
    const done = (ok) => { sub.dispose(); clearTimeout(quiet); clearTimeout(limit); resolve(ok); };
    const sub = term.onWriteParsed(() => { clearTimeout(quiet); quiet = setTimeout(() => { if (moved()) done(true); }, QUIET_MS); });
    const limit = setTimeout(() => done(moved()), ms);
  });
}

// 一步一步上下走到第 ty 列：每送一下 ↑↓ 就等重畫、看實際落點再決定下一步（rowStep：到了或再走會出框就停）。回 true＝停在 ty
async function stepRows(tab, box, ty) {
  const b = () => tab.term.buffer.active;
  for (let i = 0; i <= box.bottom - box.top + 2; i++) {
    const from = { x: b().cursorX, y: b().cursorY };
    const dir = rowStep(box, from.y, ty);
    if (!dir) return from.y === ty;
    feed(tab, arrows(tab, dir, 1));
    if (!(await waitMoved(tab.term, from))) return false; // 游標沒動（agent 沒照預期移）：不再送
  }
  return false;
}

// 單擊輸入框把游標移過去：先一步一步 ↑↓ 到那一列，再在同一列按字元數送 ←→（claude 上下移動有目標欄記憶，落點要看重畫後的游標）。
// 只認滑鼠（觸控是捲動與長按選單）、同一點按下放開、沒產生選取。等過雙擊間隔才動，期間再按下就取消（雙擊選字照舊、不先移游標）。
// xterm 內建的 Alt+點擊按格數算（全形字算兩下），有框的分頁關掉改走這裡。
const DBLCLICK_MS = 250;
export function wireClickMove(tab) {
  const { term, pane } = tab;
  if (hasBox(tab)) term.options.altClickMovesCursor = false;
  let down = null, pending = 0;
  pane.addEventListener('pointerdown', (e) => {
    clearTimeout(pending); pending = 0;
    down = e.pointerType === 'mouse' && e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
  }, true);
  pane.addEventListener('click', (e) => {
    const d = down; down = null;
    if (!d || e.detail !== 1 || Math.abs(e.clientX - d.x) > 3 || Math.abs(e.clientY - d.y) > 3 || e.timeStamp - d.t > 500) return;
    if (!hasBox(tab)) return;
    const scr = term.element?.querySelector('.xterm-screen'); if (!scr || scr.classList.contains('xterm-cursor-pointer')) return;
    const r = scr.getBoundingClientRect();
    const col = Math.floor((e.clientX - r.left) / (r.width / term.cols)), srow = Math.floor((e.clientY - r.top) / (r.height / term.rows));
    if (col < 0 || col >= term.cols || srow < 0 || srow >= term.rows) return;
    const vp = term.buffer.active.viewportY;
    pending = setTimeout(() => {
      pending = 0;
      if (term.hasSelection() || tab.moving || !tab.alive || following(tab) || term.modes.mouseTrackingMode !== 'none') return;
      const b = term.buffer.active;
      if (b.viewportY !== vp) return; // 等的期間畫面捲動了：點的那格已經不是原本的字
      clickMove(tab, col, vp + srow - b.baseY);
    }, DBLCLICK_MS);
  });
}

function clickMove(tab, tx, ty) {
  const v = viewOf(tab.term), box = inputBox(v.row, v.rows, v.cy);
  if (!box || ty < box.top || ty > box.bottom) return; // 點在框外
  moving(tab, async () => {
    if (!(await stepRows(tab, box, ty))) return; // 沒走到那一列：不再送左右
    const w = viewOf(tab.term);
    const n = colSteps(w.row(ty), w.cx, tx, box);
    if (n) feed(tab, arrows(tab, n < 0 ? 'left' : 'right', Math.abs(n)));
  });
}

// xterm 把 IME 組字框放在游標處、只往右長；游標靠近右緣時長字串會超出終端（根元素 overflow:clip 會把它裁掉）。
// 超出時把組字框往左挪到貼齊終端右緣；比整個終端還寬就從最左邊開始換行。textarea 跟著搬，IME 候選窗才會貼著組字處。
// xterm 在 compositionupdate、其後的 setTimeout(0)、每次 render 都會重設位置，所以這裡排在它們之後再修。
export function keepCompositionInView(term) {
  const ta = term.textarea;
  const view = term.element?.querySelector('.composition-view');
  const screen = term.element?.querySelector('.xterm-screen');
  if (!ta || !view || !screen) return;
  const clamp = () => {
    if (!view.classList.contains('active')) return;
    const max = screen.clientWidth;
    // 組字框所在的 .xterm-helpers 寬度是 0，max-width 撐不開，換行要直接給 width
    view.style.whiteSpace = ''; view.style.width = ''; view.style.height = view.style.lineHeight;
    const left = parseFloat(view.style.left) || 0;
    const w = view.offsetWidth;
    if (w > max) { view.style.left = '0px'; view.style.width = max + 'px'; view.style.whiteSpace = 'normal'; view.style.height = 'auto'; }
    else if (left + w > max) view.style.left = (max - w) + 'px';
    else return;
    ta.style.left = view.style.left; ta.style.width = view.offsetWidth + 'px'; ta.style.height = view.offsetHeight + 'px';
  };
  ta.addEventListener('compositionupdate', () => setTimeout(clamp, 0));
  term.onRender(clamp);
}

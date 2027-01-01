// tabs/share.js — 多個前端共用一個終端的尺寸跟隨（#49）與分頁 fit（T-040 R8 從 tabs.js 拆出）
import { $, h, icon } from '../util.js';
import { bus, wsSend } from '../api.js';
import { termPlan, keepRowVisible } from '../termshare-map.js';
import { T, activeTab } from './state.js';

// ── 多個前端共用一個終端（#49）──
// PTY 只有一個尺寸，以最近操作的前端（owner）為準；誰是 owner 由伺服器決定（core/termshare.js），這裡只照伺服器推來的 tab.share 做：
// owner（或還不知道）→ 照自己的版面 fit 並送 size，跟只有一個前端時完全一樣；不是 owner → 欄列數設成 PTY 的實際尺寸，不 fit、不送 size，
// 放不下就捲動（.pane.follow），並顯示提示條。接手＝在這裡輸入（伺服器收到輸入時判定，feed／inject 不必知道）、點終端、按提示條的按鈕（送 claim）。
export const following = (t) => termPlan(t.share).mode === 'follow';
export function wireShare(tab) {
  tab.pane.addEventListener('click', () => { if (following(tab)) wsSend({ t: 'claim', id: tab.id }); });
  // 跟著別人的尺寸、自己放不下全部的列時，游標那一列留在看得到的地方
  tab.term.onWriteParsed(() => { if (!tab.cursorRaf && tab.pane.classList.contains('follow')) tab.cursorRaf = requestAnimationFrame(() => { tab.cursorRaf = 0; keepCursor(tab); }); });
}
function keepCursor(t) {
  const scr = t.pane.querySelector('.xterm-screen'); if (!scr || !t.pane.classList.contains('follow')) return;
  const cellH = scr.offsetHeight / t.term.rows;
  t.pane.scrollTop = keepRowVisible({ cursorTop: t.term.buffer.active.cursorY * cellH, cellH, viewH: t.pane.clientHeight, scrollTop: t.pane.scrollTop });
}
function followTab(t, plan) {
  t.pane.classList.add('follow');
  if (t.term.cols !== plan.cols || t.term.rows !== plan.rows) { try { t.term.resize(plan.cols, plan.rows); } catch { /* */ } }
  t.sentCols = t.sentRows = null; // 變回 owner 時一定要把自己的尺寸送出去
  requestAnimationFrame(() => keepCursor(t));
}
// 伺服器給的狀態（started／replay 的 size、tsize）。不在前景的分頁也要馬上套欄列數：之後的輸出要照 PTY 的欄數排。
export function setShare(t, size) {
  const was = following(t);
  t.share = size || null;
  const plan = termPlan(t.share);
  if (t.id === T.active) syncShareBar(); // 先收／放提示條，下面的 fit 才量得到對的高度
  if (plan.mode === 'follow') followTab(t, plan);
  else if (was) {
    t.pane.classList.remove('follow'); t.pane.scrollTop = 0; t.pane.scrollLeft = 0;
    if (t.id === T.active) fitTab(t); // 不在前景的等切過來再 fit（activate）
  }
}
// 提示條只有一條，跟著目前分頁；它佔的高度由 CSS 固定（#terms.sharing .pane.follow 的 top），不必量
let shareBar = null;
function syncShareBar() {
  if (!shareBar) return;
  const t = activeTab(); const plan = termPlan(t && t.share);
  const on = plan.mode === 'follow' && plan.banner;
  shareBar.hidden = !on; $('#terms').classList.toggle('sharing', on);
}
export function wireShareBar() {
  shareBar = h('div#sharebar', { hidden: true, role: 'status' },
    icon('monitor'), h('span.msg', '這個對話同時開在另一個裝置上，目前照它的畫面寬度顯示'),
    h('button', { type: 'button', on: { click: () => { const t = activeTab(); if (!t) return; wsSend({ t: 'claim', id: t.id }); if (!document.body.classList.contains('touch')) t.term.focus(); } } }, '改用這個裝置的寬度')); // 觸控裝置不主動聚焦：會叫出螢幕鍵盤、馬上又改一次尺寸
  $('#terms').append(shareBar);
  bus.on('active', syncShareBar);
}
// 切分頁／改尺寸／取得焦點會讓 claude 重畫畫面，這段輸出不算「執行中」
export const REDRAW_MS = 700;
export function fitTab(t) {
  const plan = termPlan(t.share);
  if (plan.mode === 'follow') return followTab(t, plan); // 不是 owner：照 PTY 的尺寸，不 fit、不送 size（#49）
  try { t.fit.fit(); } catch { return; }
  const { cols, rows } = t.term;
  if (t.sentCols === cols && t.sentRows === rows) return;
  t.sentCols = cols; t.sentRows = rows;
  t.quietUntil = Date.now() + REDRAW_MS;
  wsSend({ t: 'size', id: t.id, cols, rows });
}

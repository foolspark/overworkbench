// longpress.js — 觸控長按開右鍵選單（#48）。iOS Safari 長按不發 contextmenu，只掛 contextmenu 的選單在手機上叫不出來。
// onContextMenu(el, open)：滑鼠右鍵照舊（contextmenu → open）；觸控按住約 500ms 不動也呼叫同一個 open。判定在 longpress-map.js。
// 只用在「手機上沒有其他入口」的元素（分頁、專案標題、相關筆記）。終端（xterm）不用：那裡的觸控手勢是捲動與系統的文字選取。
// 元素會被加上 class longpress：style.css 的 body.touch .longpress 關掉 -webkit-touch-callout／user-select，免得 iOS 長按跳出文字選取或系統選單。
import { createLongPress, menuAnchor, LONG_PRESS_GRACE } from './longpress-map.js';

const WATCH = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragstart', 'scroll', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'click'];
const CLICK_NEAR = 24; // px：補發的 mousedown／mouseup／click 落在按壓位置這麼近以內才擋

/**
 * @param {HTMLElement} el
 * @param {(x: number, y: number) => void} open  開選單；x、y 是視窗座標
 */
export function onContextMenu(el, open) {
  el.classList.add('longpress'); // style.css：body.touch .longpress 關掉 iOS 長按的文字選取與系統選單
  // 選單貼在元素下緣開，不開在手指底下（menuAnchor）
  const lp = createLongPress({ fire: (p) => { const a = menuAnchor(p, el.isConnected ? el.getBoundingClientRect() : null); open(a.x, a.y); } });
  let at = null, active = false, on = false, seen = null, timer = 0; // at＝按下的位置；active＝手指還按著；on＝window 上的 listener 掛著
  // 按壓期間元素可能被重畫換掉（renderTabs／renderSidebar 的 replaceChildren），掛在元素上的 listener 會收不到後續事件：
  // 後續事件一律掛 window capture，按下才掛、餘波過了就拆
  const unwatch = () => { clearTimeout(timer); active = false; if (!on) return; on = false; for (const t of WATCH) window.removeEventListener(t, onEvent, true); };
  // 結束一次按壓。處理過的（選單開了）：留到餘波（放開後補發的 click）過了再拆
  const settle = (done) => { active = false; if (done) { clearTimeout(timer); timer = setTimeout(unwatch, LONG_PRESS_GRACE + 100); } else unwatch(); };
  // 作廢還沒成立的按壓。選單已經開了就不動：手指還按著，要等它放開（touchend）才開始算餘波，否則按久一點再放開就擋不到補發的 click
  const abort = () => { if (lp.handled()) return; lp.cancel(); settle(false); };
  const finish = (done) => { lp.cancel(); settle(done); };
  function onEvent(e) {
    switch (e.type) {
      // 還按著、選單還沒開又來一指（雙指縮放）＝作廢。其餘＝下一次操作（含選單開了之後一直沒收到 touchend，例如被原生拖曳接手）：
      // 忘掉這次按壓與餘波，否則按選單第一項（就在按壓位置附近）的 click 會被當成餘波吞掉
      case 'pointerdown': if (active && !lp.handled()) { seen = e; abort(); } else { lp.reset(); unwatch(); } break;
      case 'pointermove': if (active) lp.move({ id: e.pointerId, x: e.clientX, y: e.clientY }); break;
      case 'pointerup': if (active) finish(lp.up({ id: e.pointerId }) || lp.handled()); break; // 不是這一指的 up 也一併結束，不留計時器
      case 'pointercancel': case 'dragstart': if (active) abort(); break; // 瀏覽器接手捲動、開始原生拖曳
      case 'scroll': if (active && e.target.contains?.(el)) abort(); break; // 所在的清單在捲（終端輸出造成的捲動不算）
      // 長按完放開：瀏覽器會補發 mousedown／mouseup／click——mousedown 會關掉剛開的選單、click 會切換分頁或收合專案。
      // 擋 touchend 的預設行為就不補發；click 再擋一次當保險（只擋落在按壓位置附近的那一下，不吃到選單裡的點選）
      case 'touchend': case 'touchcancel': { const done = lp.handled(); if (done && e.cancelable) e.preventDefault(); if (active) finish(done); break; } // 選單開了之後被瀏覽器接手（pointercancel）就不會有 pointerup，在這裡收尾
      // touchend 不一定擋得住（cancelable 為 false：瀏覽器已判定捲動、或已接手），補發的 mousedown 會被 layer.js 的 document capture 當成點在選單外而關掉選單：
      // 在 window capture（比它早）擋掉落在按壓位置附近的 mousedown／mouseup／click
      case 'mousedown': case 'mouseup':
      case 'click': if (lp.handled() && at && Math.hypot(e.clientX - at.x, e.clientY - at.y) <= CLICK_NEAR) { e.preventDefault(); e.stopImmediatePropagation(); } break;
    }
  }
  el.addEventListener('pointerdown', (e) => {
    if (e === seen || !e.isPrimary) return; // 第二指（第一指在這個元素上或別處，例如雙指縮放）不當成新的按壓
    unwatch();
    if (!lp.down({ id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY })) return;
    at = { x: e.clientX, y: e.clientY }; active = on = true;
    for (const t of WATCH) window.addEventListener(t, onEvent, { capture: true, passive: false });
  });
  // 元素被換掉後 touchend 只發給原本那個（已經不在文件裡的）元素，window 收不到：元素上也掛一份（同一個事件兩邊都收到時，第二次已經收尾過、不做事）
  el.addEventListener('touchend', onEvent); el.addEventListener('touchcancel', onEvent);
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (lp.contextmenu()) return; // 這次長按已經開過選單（Android 長按也會發 contextmenu）
    open(e.clientX, e.clientY);
  });
}

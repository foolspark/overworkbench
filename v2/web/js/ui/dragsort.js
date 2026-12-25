// dragsort.js — 拖曳排序：長按 HOLD ms（或按住把手立即）「拿起」項目——浮起、跟著游標走，其他項目滑開讓位；放開時落回空位。
// 用於動作列按鈕（左右；手機版面不啟用，actionbar.js）、「全部動作」面板的「動作列」區段（上下）與手機特殊鍵列的設定清單（上下，softkeys.js）。長按期間移動超過 6px 就當一般點擊／捲動放掉。
// 觸控：拿起後擋 touchmove，瀏覽器不會接手捲動（否則發 pointercancel、拖不動）；按下就要拿起的把手另需 CSS touch-action: none。
// 位置一律用 offsetTop/offsetLeft（不受 transform／動畫影響，換位判斷不會抖）。
// 視覺：.holding（長按蓄力，CSS 用 --hold 對齊時長）→ .dragging（浮起，CSS 的 scale 屬性）→ flashDrop（落定閃一下）。
// 跟游標走用 CSS `translate` 屬性而不是 transform：translate 先於 scale 套用，位移不會被浮起的放大倍率放大。

import { animOpts } from '../motion-map.js';

const HOLD = 350;
const AX = {
  x: { pos: 'offsetLeft', size: 'offsetWidth', client: 'clientX', scroll: 'scrollLeft', tr: (d) => `${d}px 0`, flip: 'translateX', lo: 'left', hi: 'right' },
  y: { pos: 'offsetTop', size: 'offsetHeight', client: 'clientY', scroll: 'scrollTop', tr: (d) => `0 ${d}px`, flip: 'translateY', lo: 'top', hi: 'bottom' },
};

/**
 * @param {PointerEvent} e  pointerdown 事件
 * @param {HTMLElement} el  被按下的項目
 * @param {object} o
 * @param {HTMLElement} o.box  捲動容器（游標停在邊緣時自動捲動）
 * @param {() => HTMLElement[]} o.items  所有可排序項目（DOM 順序，含 el，且同一個父節點）
 * @param {'x'|'y'} [o.axis]
 * @param {boolean} [o.now]  立即拿起（按在拖曳把手上），不等長按
 * @param {() => void} [o.onStart]  拿起時呼叫
 * @param {() => Promise<void>|void} o.onDrop  落定後呼叫（DOM 已是新順序，由呼叫端讀出並存檔）
 */
export function holdToSort(e, el, { box, items, axis = 'y', now = false, onStart, onDrop }) {
  if (e.button !== 0) return;
  const A = AX[axis], x0 = e.clientX, y0 = e.clientY, p0 = e[A.client];
  const title = el.getAttribute('title'); let on = false, p = p0, k = 1, start = 0, scroll0 = 0, lastScroll = 0, raf = 0, timer = 0;
  const done = () => { clearTimeout(timer); cancelAnimationFrame(raf); el.classList.remove('holding'); window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true); window.removeEventListener('touchmove', hold, true); };
  // 觸控：拿起之後擋 touchmove 的預設行為，瀏覽器才不會接手捲動並發 pointercancel（捲動容器裡的列、touch-action 允許平移的元素都會；#58）。
  // 拿起之前不擋：還沒長按到就移動＝捲動清單
  const hold = (ev) => { if (on && ev.cancelable) ev.preventDefault(); };
  function begin() {
    on = true; getSelection()?.removeAllRanges(); el.removeAttribute('title');
    onStart?.();
    // body（--ui）與面板／動作列（--fs）都有 zoom：量出 1 個元素 CSS px 等於多少螢幕 px，游標位移才換算得準
    const r0 = el.getBoundingClientRect()[A.lo]; el.style.translate = A.tr(100);
    k = (el.getBoundingClientRect()[A.lo] - r0) / 100 || 1; el.style.translate = '';
    start = el[A.pos]; scroll0 = lastScroll = box[A.scroll];
    el.classList.remove('holding'); el.classList.add('dragging'); box.classList.add('sorting'); place();
    raf = requestAnimationFrame(tick);
  }
  function place() {
    const all = items(), sibs = all.filter((x) => x !== el), len = el[A.size];
    const lo = Math.min(...all.map((x) => x[A.pos])), hi = Math.max(...all.map((x) => x[A.pos] + x[A.size])) - len;
    const want = Math.max(lo, Math.min(hi, start + (p - p0) / k + box[A.scroll] - scroll0)); // 浮起項目的目標前緣，限制在可排序範圍內
    const mid = (x) => x[A.pos] + x[A.size] / 2, at = el[A.pos];
    // 往後：浮起項目的後緣越過後方某項的中線就換到它後面；往前：前緣越過前方某項的中線就換到它前面
    const fwd = sibs.filter((x) => x[A.pos] > at && want + len > mid(x));
    const back = fwd.length ? [] : sibs.filter((x) => x[A.pos] < at && want < mid(x));
    const ref = fwd.length ? fwd[fwd.length - 1].nextElementSibling : back[0];
    if (ref !== undefined && ref !== el && el.nextElementSibling !== ref) {
      const before = new Map(sibs.map((x) => [x, x[A.pos]]));
      el.parentNode.insertBefore(el, ref);
      for (const [x, t] of before) { const d = t - x[A.pos]; if (d) x.animate([{ transform: `${A.flip}(${d}px)` }, { transform: 'none' }], animOpts('base')); }
    }
    el.style.translate = A.tr(want - el[A.pos]);
  }
  function tick() { // 游標停在邊緣時持續捲動；滾輪捲動時也讓浮起項目跟上
    const r = box.getBoundingClientRect(), d = p > r[A.hi] - 28 ? 8 : p < r[A.lo] + 28 ? -8 : 0;
    if (d) box[A.scroll] += d;
    if (box[A.scroll] !== lastScroll) { lastScroll = box[A.scroll]; place(); }
    raf = requestAnimationFrame(tick);
  }
  const move = (ev) => {
    if (!on) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) done(); return; }
    ev.preventDefault(); p = ev[A.client]; place();
  };
  const up = async () => {
    const was = on; done(); if (!was) return;
    const eat = (ev) => { ev.stopImmediatePropagation(); ev.preventDefault(); };
    el.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => el.removeEventListener('click', eat, true), 50); // 放開後若沒有 click（游標已離開項目）就撤掉，免得吃到下一次點擊
    const from = el.style.translate || '0 0'; el.style.translate = '';
    await el.animate([{ translate: from }, { translate: '0 0' }], animOpts('base')).finished.catch(() => {}); // 落回空位
    el.classList.remove('dragging'); box.classList.remove('sorting'); if (title !== null) el.setAttribute('title', title);
    await onDrop();
  };
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true);
  window.addEventListener('touchmove', hold, { capture: true, passive: false });
  if (now) { e.preventDefault(); begin(); } // 把手：不等長按；preventDefault 免得按下時開始圈選
  else { el.style.setProperty('--hold', `${HOLD}ms`); el.classList.add('holding'); timer = setTimeout(begin, HOLD); }
}

// 落定確認：順序有變並存好之後，讓（重繪後的）那一項閃一下
export function flashDrop(el) {
  if (!el) return;
  el.classList.remove('drop-flash'); void el.offsetWidth; el.classList.add('drop-flash');
  el.addEventListener('animationend', () => el.classList.remove('drop-flash'), { once: true });
}

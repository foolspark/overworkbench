// listfx.js — 分頁與對話清單項目的進出場（#106，spec #99）。判定在純邏輯的 listfx-map.js；規範見 docs/AI/motion.md「分頁與清單項目」。
// 分頁列與側欄每次都整片重畫，元素一直被換掉，所以：
// - 進場：呼叫端在事件源頭 enter(key)；之後每次重畫出來的新元素經 decorate() 加 `.entering`，animation-delay 設成負的經過時間，
//   接著播、不從頭重播；自己的 animationend（或逾時）就拿掉。
// - 退場：leave(el) 在元素被重畫掉之前複製一份（拿掉 data-id／active／draggable 這類會被別的程式當成真元素的屬性，加 `.leaving`＋inert），
//   記下前後鄰居；之後每次重畫經 restore(root) 插回原位（同樣接著播），時間到就移除。狀態（T.tabs、S.convs、焦點）早就換好了，這裡只管視覺。
// 減少動態＝什麼都不做：不加 class、不留複本，DOM 變動與沒有動畫時完全相同。
import { createFxClock, placeGhost } from './listfx-map.js';
import { LEAVE_SLACK_MS, leaveDeadline, motionMs, prefersReducedMotion } from './motion-map.js';
import { whenAnimationDone } from './leave.js';

const STRIP = ['data-id', 'data-cpin', 'data-ppin', 'data-cid', 'draggable', 'title', 'id', 'tabindex'];
const STRIP_CLS = ['active', 'entering', 'dragging', 'holding', 'drop-before', 'drop-after', 'drop-flash']; // drop-flash 有自己的 animation，會蓋掉退場
const fxKey = (el) => el?.dataset?.fx ?? null;
// 鄰居要找「有 data-fx 的元素」（跳過「更多」、新分頁鈕這類），退場中的複本也算（連續關幾個時彼此當錨點）
function neighbor(el, dir) {
  for (let n = el[dir]; n; n = n[dir]) if (fxKey(n) != null) return fxKey(n);
  return null;
}

/** level：與 CSS 的進場同檔（退場用 -out）；enterName／leaveName：進場／退場的 @keyframes 名稱（只認自己的、名稱相符的 animationend）。 */
export function createListFx({ level = 'base', enterName = null, leaveName = null, reduced = prefersReducedMotion } = {}) {
  const clock = createFxClock({ now: () => performance.now(), enterMs: motionMs(level), leaveMs: motionMs(level, { out: true }) }); // 退場播完就不再插回（逾時保險只用在移除複本）
  const shown = new Map(); // key → { node, off }：目前插在畫面上的複本與它的等待（換掉時取消）
  const unshow = (key) => { const v = shown.get(key); if (!v) return; v.off(); v.node.remove(); shown.delete(key); };
  let seq = 0;
  const sel = (key) => `[data-fx="${CSS.escape(key)}"]`;
  return {
    enter(key) {
      if (reduced()) return;
      unshow(key);
      clock.enter(key);
    },
    /** el：還在畫面上的那個元素（要有 data-fx）。在它被重畫掉之前呼叫。 */
    leave(el) {
      const key = fxKey(el);
      if (key == null || reduced() || !el.isConnected) return;
      const tpl = el.cloneNode(true);
      for (const a of STRIP) tpl.removeAttribute(a);
      for (const n of tpl.querySelectorAll('*')) for (const a of STRIP) n.removeAttribute(a);
      tpl.classList.remove(...STRIP_CLS);
      tpl.classList.add('leaving');
      tpl.inert = true;
      tpl.setAttribute('aria-hidden', 'true');
      tpl.style.animationDelay = '';
      const token = ++seq;
      clock.leave(key, { tpl, anchor: { prev: neighbor(el, 'previousElementSibling'), next: neighbor(el, 'nextElementSibling') }, token });
      unshow(key);
    },
    /** 重畫出來的新元素：key 正在進場就接著播。 */
    decorate(el, key = fxKey(el)) {
      if (key == null) return;
      if (el.dataset.fx !== key) el.dataset.fx = key; // 已經有就不寫（寫同一個值也算一次 DOM 變動）
      const ms = clock.entering(key);
      if (ms === null) return;
      el.classList.add('entering');
      el.style.animationDelay = `${-Math.round(ms)}ms`;
      whenAnimationDone(el, enterName, motionMs(level) - ms + LEAVE_SLACK_MS, () => { el.classList.remove('entering'); el.style.animationDelay = ''; });
    },
    /** 收掉所有退場中的複本（不再插回）。 */
    clear() {
      for (const g of clock.ghosts()) clock.drop(g.key);
      for (const key of [...shown.keys()]) unshow(key);
    },
    /** 整片重畫之後：把還在退場的複本插回原位。fallback(node)：前後鄰居都不在畫面上時怎麼辦（不給＝不插，直接消失）。 */
    restore(root, { fallback = null } = {}) {
      let todo = clock.ghosts().filter((g) => !root.querySelector(`${sel(g.key)}:not(.leaving)`)); // 同一個鍵已經有真元素（回來了）就不插
      for (let pass = 0; pass < 3 && todo.length; pass++) { // 連續關掉的幾個彼此當錨點，多跑幾輪
        const left = [];
        for (const g of todo) {
          const spot = placeGhost(g.payload.anchor, (k) => !!root.querySelector(sel(k)));
          if (!spot) { left.push(g); continue; }
          const ref = root.querySelector(sel(spot.key));
          const node = put(g);
          ref.parentNode.insertBefore(node, spot.where === 'after' ? ref.nextSibling : ref);
        }
        todo = left;
      }
      if (fallback) for (const g of todo) fallback(put(g));
      function put(g) {
        const node = g.payload.tpl.cloneNode(true); // inert、.leaving 都在 tpl 上，複製時一起帶過去
        node.style.animationDelay = `${-Math.round(g.elapsed)}ms`;
        unshow(g.key);
        // 播完（或逾時）就拿掉，並結束這個鍵的退場，之後的重畫不再插回；被下一次重畫換掉時 unshow 會取消這個等待
        const token = g.payload.token;
        const off = whenAnimationDone(node, leaveName, Math.max(0, leaveDeadline(level) - g.elapsed), () => {
          if (shown.get(g.key)?.node === node) shown.delete(g.key);
          node.remove();
          if (clock.ghosts().some((x) => x.key === g.key && x.payload.token === token)) clock.drop(g.key);
        });
        shown.set(g.key, { node, off });
        return node;
      }
    },
  };
}

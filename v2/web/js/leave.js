// leave.js — 「先退場再移除」的共用模式（#104，沿用於 #99 之後的票）。規範見 docs/AI/motion.md。
// 呼叫端的狀態與回呼要在呼叫 leave() 之前就處理完（堆疊、onClose、Esc 對象都立即生效），這裡只管視覺：
// 加 class `leaving`（CSS 播 *-out 動畫、pointer-events:none）、設 inert（焦點與鍵盤事件不再進入），
// 等該元素自己的 animationend（或逾時保險）才 remove()。減少動態或沒有 animate 能力時同步移除，不留殘影。
import { leaveDeadline, prefersReducedMotion } from './motion-map.js';

/** 等 el「自己」的 animationend（子元素冒泡上來的不算；有給 name 時還要動畫名稱相符）或 ms 逾時，先到的那個呼叫 fn 一次。
 *  回傳取消函式（取消後 fn 不會被呼叫）。常駐元素的「先退場再隱藏」（panelfx.js，#105）也用它。 */
export function whenAnimationDone(el, name, ms, fn) {
  let done = false;
  const off = () => { done = true; clearTimeout(timer); el.removeEventListener('animationend', onEnd); };
  const finish = () => { if (done) return; off(); fn(); };
  const onEnd = (e) => { if (e.target === el && (!name || e.animationName === name)) finish(); };
  el.addEventListener('animationend', onEnd);
  const timer = setTimeout(finish, ms);
  return off;
}

/** el：要移除的元素；level：'fast'｜'base'｜'slow'（與進場同檔）；回傳 Promise，移除後 resolve（可不等）。 */
export function leave(el, level = 'base', { reduced = prefersReducedMotion() } = {}) {
  if (!el || el.dataset?.leaving) return Promise.resolve();
  if (reduced) { el.remove(); return Promise.resolve(); }
  el.dataset.leaving = '1';
  el.inert = true;
  el.classList.add('leaving');
  return new Promise((resolve) => { whenAnimationDone(el, null, leaveDeadline(level), () => { el.remove(); resolve(); }); });
}

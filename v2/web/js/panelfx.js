// panelfx.js — 桌面側欄／資訊欄開關的進出場（#105，spec #99）。規範見 docs/AI/motion.md「與終端 refit 的關係」。
// 版面一步到位，只動面板內容的 transform／opacity（style.css 的 .entering／.leaving）：
// 開＝立刻拿掉 body 的 no-side／no-insp（#terms 只變一次、終端只 fit 一次）再讓內容滑入淡入；
// 關＝先播退場（.leaving＋inert），等面板自己的 animationend（或逾時保險）才加 class，終端那時才 fit。
// 退場中再按＝取消退場（版面從頭到尾沒動）；進場中再按＝直接轉退場。減少動態＝同步切換，與沒有動畫時完全相同。
// 狀態（layout 存檔）由呼叫端在按下當下就存；這裡只管 class 何時切。只用 classList／inert／animationend，node 測試用假元素。
import { LEAVE_SLACK_MS, leaveDeadline, motionMs, prefersReducedMotion } from './motion-map.js';
import { whenAnimationDone } from './leave.js';

export const PANEL_ANIM = { in: 'panel-in', out: 'panel-out' }; // 與 style.css 的 @keyframes 同名
const LEVEL = 'slow'; // 與 style.css 的 panel-in（--motion-slow）／panel-out（--motion-slow-out）同檔，逾時保險跟著它算
const runs = new WeakMap(); // 面板 → 進行中的 { kind: 'in'|'out', off }

function stop(el) {
  const r = runs.get(el);
  if (!r) return;
  runs.delete(el); r.off();
  el.classList.remove('entering', 'leaving');
  el.inert = false;
}

/** 'open'｜'entering'｜'leaving'｜'closed'。 */
export function panelState(el, body, cls) {
  const k = runs.get(el)?.kind;
  if (k === 'out') return 'leaving';
  if (body.classList.contains(cls)) return 'closed';
  return k === 'in' ? 'entering' : 'open';
}
/** 使用者眼中的開關狀態（退場中＝已關）；決定下一次切換的方向用它，不要看 body 的 class。 */
export function panelShown(el, body, cls) { const s = panelState(el, body, cls); return s === 'open' || s === 'entering'; }

/** show：要開或關。onLayout：版面 class 真的變了才呼叫（開＝當下、關＝退場結束時），一次切換最多一次。 */
export function setPanel(el, body, cls, show, { reduced = prefersReducedMotion(), onLayout = () => {} } = {}) {
  if (show === panelShown(el, body, cls)) return;
  stop(el);
  const hidden = body.classList.contains(cls);
  if (show) {
    if (hidden) { body.classList.remove(cls); onLayout(); }
    if (reduced) return;
    el.classList.add('entering');
    runs.set(el, { kind: 'in', off: whenAnimationDone(el, PANEL_ANIM.in, motionMs(LEVEL) + LEAVE_SLACK_MS, () => { runs.delete(el); el.classList.remove('entering'); }) });
    return;
  }
  if (reduced) { body.classList.add(cls); onLayout(); return; }
  el.classList.add('leaving');
  el.inert = true;
  runs.set(el, { kind: 'out', off: whenAnimationDone(el, PANEL_ANIM.out, leaveDeadline(LEVEL), () => {
    runs.delete(el);
    body.classList.add(cls); // 同一個 task 裡先切版面再拿掉 .leaving，中間不會畫出「退場完又閃回」的一幀
    el.classList.remove('leaving'); el.inert = false;
    onLayout();
  }) });
}

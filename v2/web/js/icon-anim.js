// icon-anim.js — 點擊圖示的動態回饋（#107，spec #95）：文件層級單一事件委派，不逐處改呼叫點。規範見 docs/AI/icon-anim.md。
// 只在 click 時對被點按鈕裡「已登記動畫」的圖示掛一次 class，自己的 animationend（或逾時）拿掉；連點先拿掉、強制 reflow 再掛以重播。
// 不 preventDefault／stopPropagation、不動焦點與版面（動畫只用 transform）。減少動態、disabled、轉圈中的圖示不播。
import { iconAnim, iconNameFromHref, ICON_ANIMS } from './icon-anim-map.js';
import { motionMs, prefersReducedMotion } from './motion-map.js';
import { whenAnimationDone } from './leave.js';

const cancels = new WeakMap(); // svg → 目前等待結束的取消函式

/** 對一個圖示 svg 播一次動畫（已播的先停掉重來）；回傳是否有播。 */
export function playIcon(svg, { reduced = prefersReducedMotion() } = {}) {
  const name = iconNameFromHref(svg.querySelector('use')?.getAttribute('href'));
  const btn = svg.closest('button, [role="button"]');
  const cls = iconAnim(name, { reduced, disabled: !!(btn && (btn.disabled || btn.getAttribute('aria-disabled') === 'true')), spinning: svg.classList.contains('spin') });
  if (!cls) return false;
  cancels.get(svg)?.();
  for (const c of Object.values(ICON_ANIMS)) svg.classList.remove(c);
  void svg.getBoundingClientRect(); // 強制 reflow，同一個 class 才會從頭重播
  svg.classList.add(cls);
  const done = () => { svg.classList.remove(cls); cancels.delete(svg); };
  cancels.set(svg, whenAnimationDone(svg, cls, motionMs('slow') + 200, done));
  return true;
}

export function wireIconAnim(doc = document) {
  doc.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button, [role="button"]') : null;
    if (!btn) return;
    const svg = btn.querySelector('svg.ic');
    if (svg) playIcon(svg);
  }, true);
}

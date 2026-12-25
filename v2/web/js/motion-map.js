// motion-map.js — JS 動畫的共用時長（純邏輯，不碰 DOM）。數值必須與 style.css 開頭 :root 的 motion tokens 一致
// （motion.test.js 會對照）；減少動態時一律 0，等同 CSS 那條全域 prefers-reduced-motion 把三檔歸零。規範見 docs/AI/motion.md。
export const DURATIONS = { fast: 100, base: 160, slow: 240 };
export const OUT_RATIO = 0.65; // 退場＝進場 × 0.65，與 --motion-*-out 同源
export const EASINGS = {
  out: 'cubic-bezier(.2, .8, .2, 1)', in: 'cubic-bezier(.4, 0, 1, 1)', inOut: 'cubic-bezier(.4, 0, .2, 1)',
};
export const DEFAULT_LEVEL = 'base';

/** 毫秒數。level：'fast'｜'base'｜'slow'；opts.out＝退場；reduced＝是否減少動態。未知類別回 base，不拋錯。 */
export function motionMs(level, { reduced = false, out = false } = {}) {
  if (reduced) return 0;
  const ms = Object.hasOwn(DURATIONS, level) ? DURATIONS[level] : DURATIONS[DEFAULT_LEVEL];
  return out ? Math.round(ms * OUT_RATIO) : ms;
}
/** easing 字串；未知回 out。 */
export function motionEase(name) { return Object.hasOwn(EASINGS, name) ? EASINGS[name] : EASINGS.out; }

/** 目前是否減少動態（沒有 matchMedia 的環境視為否）。 */
export function prefersReducedMotion(mm = globalThis.matchMedia) {
  try { return !!mm?.call(globalThis, '(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
/** element.animate() 的選項：{ duration, easing }，時長依目前是否減少動態。 */
export function animOpts(level, { ease = 'out', out = false, reduced = prefersReducedMotion() } = {}) {
  return { duration: motionMs(level, { reduced, out }), easing: motionEase(ease) };
}

export const LEAVE_SLACK_MS = 80; // 退場保險：animationend 沒來（分頁在背景、元素被 display:none）時，等退場時長再多這麼久就強制移除
/** 「先退場再移除」的等待上限（毫秒）。減少動態＝0（呼叫端直接同步移除，不等 animationend）。 */
export function leaveDeadline(level, { reduced = false } = {}) {
  return reduced ? 0 : motionMs(level, { out: true }) + LEAVE_SLACK_MS;
}

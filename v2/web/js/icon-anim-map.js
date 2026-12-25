// icon-anim-map.js — 點擊圖示的動態回饋（#107，spec #95）。純邏輯，不碰 DOM：圖示名稱＋環境 → 要掛的動畫 class 或 null。
// 新增一個動畫＝在 ICON_ANIMS 登記「圖示名稱 → 動畫名稱」，並在 style.css 寫同名 @keyframes 與 class（icon-anim.test.js 會對照）。
// 動畫素材移植自 lucide-animated 與 Ultra Lab（皆 MIT，見 icons.anim.LICENSE），只用 transform，時長取 motion tokens。規範見 docs/AI/icon-anim.md。
export const ICON_ANIMS = {
  'refresh-cw': 'ic-anim-refresh', // lucide-animated refresh-cw：旋轉 50deg（spring）再回正
  // 第一批（#108）。素材只能動 svg 根元素（sprite 的 <use> 內部樣式表碰不到），所以內部分件動畫改成整顆圖示的 transform
  copy: 'ic-anim-copy', // lucide-animated
  check: 'ic-anim-check', // lucide-animated
  settings: 'ic-anim-settings', // lucide-animated
  download: 'ic-anim-download', // lucide-animated
  'rotate-ccw': 'ic-anim-rotate-ccw', // lucide-animated
  sparkles: 'ic-anim-sparkles', // Ultra Lab spark
  search: 'ic-anim-search', // Ultra Lab search
  'scan-search': 'ic-anim-scan', // Ultra Lab scan
};

/** 圖示 `<use href="#i-名稱">` 的 href → 名稱；格式不符回 null。 */
export function iconNameFromHref(href) {
  const m = /^#i-(.+)$/.exec(String(href ?? ''));
  return m ? m[1] : null;
}

/** 這次點擊要播哪個動畫（class 名稱）；不播回 null。
 *  reduced＝系統減少動態；disabled＝按鈕停用；spinning＝圖示本身在轉圈（`spin`，載入中不被打斷）。未知名稱、空值不拋錯。 */
export function iconAnim(name, { reduced = false, disabled = false, spinning = false } = {}) {
  if (reduced || disabled || spinning) return null;
  return typeof name === 'string' && Object.hasOwn(ICON_ANIMS, name) ? ICON_ANIMS[name] : null;
}

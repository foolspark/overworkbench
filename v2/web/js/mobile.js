// mobile.js — 手機版面的開合狀態。條件＝視窗寬 ≤ 768px，或觸控裝置且視窗高 ≤ 500px（手機橫向：寬度超過 768px、高度只有 400px 上下，#47）。
// 與 style.css 尾端的 @media、.m-only 的反向規則是同一個條件，三處要一起改；不看 user agent、不分遠端與本機。
// 側欄＝抽屜（body.m-side）、資訊欄＝全螢幕圖層（body.m-insp）。兩個狀態只掛在 body class、不寫進 layout：
// layout 存在伺服器、桌面與手機共用，手機上開開關關不可以改到桌面記住的側欄／資訊欄狀態與寬度。
// 抽屜與資訊欄都是蓋在上面的圖層，不改 #terms 的大小，所以開合不必重新 fit 終端。
import { $ } from './util.js';
import { bus } from './api.js';
import { hasLayer } from './ui/layer.js';

export const MOBILE_MQ = '(max-width: 768px), (pointer: coarse) and (max-height: 500px)';
const mq = window.matchMedia(MOBILE_MQ);
export const isMobile = () => mq.matches;

const cl = document.body.classList;
export function closeDrawer() { cl.remove('m-side'); }
export function closeMobileInspector() { cl.remove('m-insp'); }
const closePanels = () => cl.remove('m-side', 'm-insp');
export function toggleDrawer() { cl.remove('m-insp'); cl.toggle('m-side'); }
export function toggleMobileInspector() { cl.remove('m-side'); cl.toggle('m-insp'); }

export function wireMobile() {
  $('#m-scrim').addEventListener('click', closeDrawer);
  // 開了對話（tabs.js 的 openConversation 發 'conv-open'）→ 收起抽屜，回到內容
  bus.on('conv-open', closeDrawer);
  // 從抽屜開了圖層（新對話、知識庫、待辦、全文、重新命名…）也收起：關掉圖層後直接回到內容。
  // 看 #layers 有沒有長出新圖層，不逐一綁按鈕（側欄裡的按鈕多半會 stopPropagation，委派接不到）
  new MutationObserver((muts) => { if (muts.some((m) => m.addedNodes.length)) closeDrawer(); }).observe($('#layers'), { childList: true });
  // 分頁列在手機是單列橫向捲動：換分頁時把目前分頁捲進可見範圍（'tabs' 很頻繁，只在 'active' 做）
  bus.on('active', () => { if (isMobile()) requestAnimationFrame(() => $('#tabs .tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })); });
  // 拉寬回桌面版面時清掉手機的開合狀態；#terms 大小改變由 tabs.js 的 ResizeObserver 重新 fit
  mq.addEventListener('change', closePanels);
  // Esc：手機版面且抽屜或資訊欄開著時才攔（沒有圖層時的 Esc 要留給 claude）；圖層與選單由 layer.js 先處理（它處理過會 preventDefault，同一下 Esc 不再往下關）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !isMobile() || hasLayer() || !(cl.contains('m-side') || cl.contains('m-insp'))) return;
    closePanels(); e.preventDefault(); e.stopPropagation();
  }, true);
}

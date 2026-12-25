// termscroll.js — 終端右下角的「捲到最下面」浮動按鈕（#54）。要不要顯示的判定在 termscroll-map.js（有單元測試）。
// 只有一顆，掛在 #terms 底下（不放進 .pane：.pane.follow 會捲動、pane 上的 click 會送 claim），跟著目前分頁的狀態。
// 每個分頁的 term 各自掛捲動／輸出／切緩衝區的通知，只有目前分頁的才更新按鈕；切分頁時依新分頁重算。
// 按下只呼叫 term.scrollToBottom()：純前端捲動，不經 feed、不送任何東西進 PTY；
// pointerdown／mousedown 擋掉預設行為，終端不失焦、螢幕鍵盤開著不收起、收著不叫出（同 softkeys.js 的鍵列）。
import { $, h, icon } from './util.js';
import { bus } from './api.js';
import { activeTab } from './tabs.js';
import { showScrollBottom } from './termscroll-map.js';

let btn = null, raf = 0;
function sync() {
  raf = 0;
  const t = activeTab();
  btn.hidden = !(t && showScrollBottom(t.term.buffer.active));
}
const schedule = () => { if (btn && !raf) raf = requestAnimationFrame(sync); };

function watchTab(t) {
  const ifActive = () => { if (activeTab() === t) schedule(); };
  t.term.onScroll(ifActive); // 滾輪、捲軸、觸控捲動（scrollLines）、scrollToBottom 都會發
  t.term.onWriteParsed(ifActive); // 新輸出：在底部時跟著捲、往上捲時 baseY 長大
  t.term.onResize(ifActive);
  t.term.buffer.onBufferChange(ifActive); // 進出 alternate screen
}

export function wireScrollBottom() {
  btn = h('button#scroll-bottom', { type: 'button', tabindex: '-1', hidden: true, title: '捲到最下面', 'aria-label': '捲到最下面' }, icon('arrow-down-to-line'));
  btn.addEventListener('pointerdown', (e) => e.preventDefault());
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // 焦點轉移是 mousedown 的預設行為（觸控點一下也會補發）
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  btn.addEventListener('click', () => { const t = activeTab(); if (t) t.term.scrollToBottom(); schedule(); });
  $('#terms').append(btn);
  bus.on('tab-created', watchTab);
  bus.on('active', schedule);
}

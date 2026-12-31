// tabs/zoom.js — 終端外觀設定、Ctrl／Cmd＋滾輪調字級並持久化、分頁列滾輪橫捲（T-040 R8 從 tabs.js 拆出；門面 re-export applyTermSettings）
import { $, debounce } from '../util.js';
import { S, saveSettings } from '../store.js';
import { T } from './state.js';
import { fitTab } from './share.js';

export const termTheme = () => ({ background: getComputedStyle(document.body).getPropertyValue('--term-bg').trim() || '#12131a', foreground: getComputedStyle(document.body).getPropertyValue('--fg').trim() });

export function applyTermSettings() {
  const se = S.settings;
  for (const t of T.tabs) {
    Object.assign(t.term.options, { fontFamily: se.termFont, fontSize: se.termFontSize, cursorBlink: se.termCursorBlink, scrollback: se.termScrollback, theme: termTheme() });
    fitTab(t);
  }
}

// Ctrl（Windows）／Cmd（macOS）＋滾輪縮放終端字級：立即套用到所有分頁，停 600ms 才存設定（範圍同設定頁 8–28）。
// capture＋preventDefault：不讓 xterm 捲動、也不讓 Electron／瀏覽器縮放整頁。觸控板的 delta 很碎，累積到一格才換一級。
const FS_MIN = 8, FS_MAX = 28, FS_STEP_PX = 50;
const saveTermFontSize = debounce((v) => saveSettings({ termFontSize: v }), 600);
let zoomAcc = 0;
export function wireTermZoom() {
  $('#terms').addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault(); e.stopPropagation();
    zoomAcc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (Math.abs(zoomAcc) < FS_STEP_PX) return;
    const dir = zoomAcc < 0 ? 1 : -1; zoomAcc = 0; // 往上滾＝放大
    const cur = S.settings.termFontSize || 13;
    const next = Math.min(FS_MAX, Math.max(FS_MIN, cur + dir));
    if (next === cur) return;
    S.settings = { ...S.settings, termFontSize: next };
    applyTermSettings();
    saveTermFontSize(next);
  }, { capture: true, passive: false });
}

// 分頁列只能橫向捲：滑鼠滾輪的上下換成左右（觸控板本來就有 deltaX，橫向為主的照原生處理）
export function wireTabsWheel() {
  const bar = $('#tabs');
  bar.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (bar.scrollWidth <= bar.clientWidth) return;
    e.preventDefault();
    bar.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * bar.clientWidth : e.deltaY;
  }, { passive: false });
}

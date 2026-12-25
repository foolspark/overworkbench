// resize.js — 拖拉邊界調整側欄／對話資訊欄寬度、分頁欄高度、分頁寬度
import { layoutState, saveLayout } from './store.js';
const PANES = {
  side: { el: '#sidebar', v: '--side-w', min: 180, max: 600, axis: 'x', dir: 1 },
  insp: { el: '#inspector', v: '--insp-w', min: 220, max: 700, axis: 'x', dir: -1 },
  tabs: { el: '#tabs', v: '--tabs-h', min: 28, max: 64, axis: 'y', dir: 1 },
  tab: { v: '--tab-w', min: 80, max: 480, axis: 'x', dir: 1 },
};
function saveW(k, w) { const ws = { ...layoutState().w }; if (w) ws[k] = w; else delete ws[k]; saveLayout({ w: ws }); }
const root = document.documentElement;
const fit = () => requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
const cssNum = (v) => parseFloat(getComputedStyle(root).getPropertyValue(v)) || 1;

function setW(k, w) {
  const p = PANES[k];
  w = Math.round(Math.min(p.max, Math.max(p.min, w)));
  root.style.setProperty(p.v, w + 'px');
  return w;
}

function startDrag(g, k, target, e) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const p = PANES[k]; const x = p.axis === 'x';
  g.setPointerCapture(e.pointerId);
  const scale = cssNum('--ui') * cssNum('--fs'); // 三個面板都在 body zoom(--ui) 內、自身 zoom(--fs)，指標座標要換回 CSS px
  const at = (ev) => (x ? ev.clientX : ev.clientY);
  const r = target.getBoundingClientRect();
  const w0 = (x ? r.width : r.height) / scale; const p0 = at(e);
  let w = w0, raf = 0;
  document.body.classList.add('resizing', x ? 'resizing-x' : 'resizing-y');
  g.classList.add('dragging');
  const move = (ev) => {
    w = setW(k, w0 + p.dir * (at(ev) - p0) / scale);
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; window.dispatchEvent(new Event('resize')); });
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    document.body.classList.remove('resizing', 'resizing-x', 'resizing-y');
    g.classList.remove('dragging');
    saveW(k, w);
    fit();
  };
  // 掛在 window：分頁拖到一半可能因狀態更新被重繪，把手節點會被換掉
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

function reset(k) {
  root.style.removeProperty(PANES[k].v);
  saveW(k, 0);
  fit();
}

export function wireResizers() {
  const ws = layoutState().w;
  for (const k of Object.keys(PANES)) if (ws[k]) setW(k, ws[k]);
  for (const g of document.querySelectorAll('.gutter')) {
    const k = g.dataset.for;
    g.addEventListener('pointerdown', (e) => startDrag(g, k, document.querySelector(PANES[k].el), e));
    g.addEventListener('dblclick', () => reset(k));
  }
  // 分頁每次重繪都會重建，把手用委派接；mousedown 要擋，否則會觸發分頁本身的 HTML5 拖拉排序
  const bar = document.querySelector('#tabs');
  bar.addEventListener('pointerdown', (e) => { const g = e.target.closest('.tab .rz'); if (g) startDrag(g, 'tab', g.parentElement, e); });
  bar.addEventListener('mousedown', (e) => { if (e.target.closest('.tab .rz')) e.preventDefault(); });
  bar.addEventListener('click', (e) => { if (e.target.closest('.tab .rz')) e.stopPropagation(); }, true);
  bar.addEventListener('dblclick', (e) => { if (e.target.closest('.tab .rz')) reset('tab'); });
}

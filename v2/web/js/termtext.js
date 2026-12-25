// termtext.js — 終端「選取文字」檢視（#59）：手機上 xterm 的文字圈選不了（觸控沒有選取手勢、單指滑動是捲動），
// 這裡把目前分頁的緩衝區攤成原生可選取的 <pre>，交給 iOS／Android 自己的長按選取與「拷貝」。文字整理在 termtext-map.js（有單元測試）。
// 只取開啟當下的快照（選到一半內容不會跳），「重新整理」再取一次。純前端：不經 feed、不送任何東西進 PTY；內容只經 textContent 放進去。
// 開啟時讓終端失焦：檢視是全螢幕、唯讀的，螢幕鍵盤留著的話打的字會進到底下的 claude（softkeys.js 的 pointerup 對「選取」鍵也不補焦點）。
import { h, icon, toast, copyText } from './util.js';
import { openLayer } from './ui/layer.js';
import { bufferText } from './termtext-map.js';

let open = null; // 開著的檢視；同時只開一個

export function openTermText(t) {
  if (!t || open) return;
  if (t.pane.contains(document.activeElement)) document.activeElement.blur();
  const pre = h('pre.tt-text');
  pre.style.fontFamily = t.term.options.fontFamily || '';
  let text = '';
  // first：開啟時捲到終端目前的位置；重新整理時留在使用者在檢視裡讀到的地方（原本在最底就跟到新的最底）
  const load = (first) => {
    const b = L.body, wasBottom = b.scrollTop + b.clientHeight >= b.scrollHeight - 4, keep = b.scrollTop;
    let r, atBottom;
    try {
      const buf = t.term.buffer.active;
      r = bufferText(buf);
      atBottom = !(buf.viewportY < buf.baseY);
    } catch { return void toast('讀不到這個分頁的終端內容（分頁可能已關閉）', { err: true }); }
    text = r.text;
    const mark = h('span.tt-mark'); // 放在 viewport 頂端那一行的開頭，用它的位置捲過去
    if (!text) pre.replaceChildren(h('span.dim', '（終端裡沒有文字）'));
    else pre.replaceChildren(r.lines.slice(0, r.top).map((s) => s + '\n').join(''), mark, r.lines.slice(r.top).join('\n'));
    requestAnimationFrame(() => {
      if (!first) b.scrollTop = wasBottom ? b.scrollHeight : keep;
      else b.scrollTop = atBottom ? b.scrollHeight : mark.offsetTop;
    });
  };
  const btn = (ic, label, fn, cls = '') => h('button.tt-btn', { type: 'button', class: cls || null, title: label, 'aria-label': label, on: { click: fn } }, icon(ic), h('span', label));
  // 複製全部：先在點按的手勢內走 clipboard API（iOS Safari 的 copyText 是 readonly textarea＋select()，可能選不到東西），失敗才退回 copyText
  const copyAll = () => {
    const fallback = () => { const ok = copyText(text); toast(ok ? '已複製全部文字' : '複製失敗：請長按文字選取後用系統的「拷貝」', { err: !ok }); };
    if (!text) return void toast('沒有文字可以複製');
    if (!(window.isSecureContext && navigator.clipboard?.writeText)) return fallback();
    navigator.clipboard.writeText(text).then(() => toast('已複製全部文字'), fallback);
  };
  const L = openLayer({ title: '選取文字', icon: 'text-select', wide: true, cls: 'termtext',
    headExtra: h('div.tt-acts', btn('refresh-cw', '重新整理', () => load(false), 'tt-reload'), btn('copy', '複製全部', copyAll)),
    onClose: () => { open = null; } });
  L.body.append(h('div.dim.tt-hint', '長按文字叫出選取把手，拖曳範圍後按「拷貝」。'), pre);
  open = L;
  load(true);
  return L;
}

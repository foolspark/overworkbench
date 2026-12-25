// infotip.js — info 提示 浮出提示（#120，spec R15、AC11.8）：段落標題與欄位旁的說明一律收進這裡，畫面上不留常駐說明行。
// 開合規則在純邏輯的 agentpage-map.js 的 tipNext（同時最多一個；滑鼠 hover、鍵盤 focus 是暫時的，點一下釘住、再點一下收；點別處、Esc 收）。
// 不用 CSS :hover 顯示：那樣 hover 一顆時另一顆可能還釘著，畫面上會有兩個。觸控不送 hover（pointerType 只認 mouse），點一下就是 tap。
// Esc 掛在 window 的 capture：早於 layer.js 在 document capture 關最上層圖層的那個——有提示開著時只收提示，不關掉整個設定。
import { h, icon } from '../util.js';
import { tipNext } from '../agentpage-map.js';

let state = null, seq = 0;
function apply() {
  for (const b of document.querySelectorAll('.info[data-tip]')) {
    const open = !!state && b.dataset.tip === state.id;
    if (open) { const r = b.getBoundingClientRect(); b.classList.toggle('tip-r', r.left + r.width / 2 > window.innerWidth / 2); } // 右半邊的往左開，不撐出橫向捲動
    b.setAttribute('aria-expanded', String(open));
  }
}
const send = (ev) => { const n = tipNext(state, ev); if (n === state) return; state = n; apply(); };

/** text＝提示內容（字串或節點）；label＝按鈕的 aria-label */
export function infoTip(text, label = '說明') {
  const id = 'tip-' + (++seq);
  const b = h('button.info', { type: 'button', 'aria-expanded': 'false', 'aria-describedby': id, 'aria-label': label, dataset: { tip: id } },
    icon('info'), h('span.tip', { role: 'tooltip', id }, text));
  b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') send({ type: 'enter', id }); });
  b.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') send({ type: 'leave', id }); });
  b.addEventListener('focus', () => send({ type: 'focus', id }));
  b.addEventListener('blur', () => send({ type: 'blur', id }));
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); send({ type: 'tap', id }); }); // 不冒泡：在列頭裡時不展開那一列
  return b;
}
export const closeTips = () => send({ type: 'outside' });

if (typeof window !== 'undefined') {
  document.addEventListener('click', (e) => { if (state && !e.target?.closest?.('.info')) send({ type: 'outside' }); }, true);
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !state) return;
    send({ type: 'esc' });
    if (document.activeElement?.classList?.contains('info')) document.activeElement.blur();
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
}

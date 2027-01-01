// layer.js — 圖層堆疊（關上層回到下一層，不會一路退回主畫面）、對話框、右鍵選單。
import { $, h, icon, withIcon } from '../util.js';
import { leave } from '../leave.js';
import { track } from '../track.js';

const stack = [];
export const hasLayer = () => stack.length > 0 || !!openMenu;

// beforeClose()：回傳 false 可阻止關閉（例：編輯中未存檔）
// icon：標題前的 SVG 圖示名稱（見 util.js icon()）
// sheet：手機版面改成貼底的底部面板（.layer.sheet，高度依內容、太多才接近滿版、點背景關閉；#58）。桌面照常是置中的對話框
// track（選用，T-034 R8）：使用計數 id，只給沒經過已計數入口的開啟路徑（面板內子視窗、右鍵選單打開的層）；沒帶就不記，不拿 title 當 id
export function openLayer({ title = '', icon: ic = '', wide = false, cls = '', sheet = false, headExtra = null, beforeClose = null, onClose = null, track: tid = null } = {}) {
  if (tid) track(tid);
  const body = h('div.box-b');
  const foot = h('div.box-f.hide');
  const titleEl = h('div.bt');
  const setTitle = (t) => titleEl.replaceChildren(...(ic ? [withIcon(ic, t)] : [t]));
  setTitle(title);
  const box = h('div.box', { class: [wide ? 'wide' : '', cls].join(' ') },
    h('div.box-h', titleEl, headExtra, h('button.icon', { title: '關閉（Esc）', 'aria-label': '關閉', on: { click: () => L.close() } }, icon('x'))), body, foot);
  const layer = h('div.layer', { class: sheet ? 'sheet' : null }, box);
  layer.addEventListener('mousedown', (e) => { if (e.target === layer) L.close(); });
  $('#layers').append(layer);
  const L = {
    el: box, body, foot, layer,
    setTitle,
    setFoot: (...btns) => { foot.replaceChildren(...btns); foot.classList.toggle('hide', !btns.length); },
    close: async (v) => {
      if (beforeClose && (await beforeClose()) === false) return;
      const i = stack.indexOf(L); if (i < 0) return;
      // 堆疊、Esc 對象、回呼立即生效；只有視覺延後（先退場再移除，期間 inert＋pointer-events:none）。先 leave 再 onClose，onClose 要搶焦點才不會被 inert 洗掉
      stack.splice(i, 1); leave(layer, 'slow'); onClose?.(v);
    },
  };
  stack.push(L);
  return L;
}

export function closeAllLayers() { for (const L of [...stack].reverse()) L.close(); }

// ask：訊息／輸入框／確認。回傳 輸入值｜true（無輸入的確認）｜null（取消）
export function ask({ title = '確認', icon: ic = '', message = '', input = null, multiline = false, placeholder = '', ok = '確定', cancel = '取消', danger = false, extra = null } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const L = openLayer({ title, icon: ic, onClose: () => { if (!done) resolve(null); } });
    let field = null;
    if (message) L.body.append(h('div.msg', message));
    if (input !== null) {
      field = multiline ? h('textarea', { placeholder }) : h('input.full', { type: 'text', placeholder });
      field.value = input; field.style.marginTop = message ? '10px' : '0';
      L.body.append(field);
    }
    if (extra) L.body.append(extra);
    const okBtn = h('button', { class: danger ? 'danger' : 'primary', on: { click: () => finish(true) } }, ok);
    const finish = (yes) => { done = true; L.close(); resolve(yes ? (field ? field.value : true) : null); };
    L.setFoot(h('button', { on: { click: () => finish(false) } }, cancel), okBtn);
    // 焦點在按鈕／下拉時讓它自己處理 Enter（否則停在「取消」按 Enter 會變確定）；IME 選字的 Enter 不算送出
    L.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.target.closest('button, select, a')) return;
      if (e.target.tagName === 'TEXTAREA' && !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault(); finish(true);
    });
    setTimeout(() => (field || okBtn).focus(), 0);
    if (field && !multiline) field.select();
  });
}
export const confirmBox = (message, opts = {}) => ask({ title: opts.title || '確認', message, ...opts }).then((v) => v === true);

// 右鍵選單：items = [{label, icon, fn, danger, disabled, hint, cur, note, track} | 'sep']；icon 為 SVG 圖示名稱
// track（選用，T-034 R8）：點了這一項時記的使用計數 id；沒帶就不記
// hint：靠右的淡色小字（例「離線」）；cur：目前選中的那一項；note：只是一句說明（配 disabled）
// sub（選用，T-042）：label 之後的淡色副標；dot（選用）：'working'｜'ready' 在列尾畫狀態點（脈動／紅點），其他值不畫
// side：{ icon, title, fn } 同一列尾端另一顆只有圖示的按鈕（例：切換電腦的「在新視窗開啟」），點它不觸發整列的 fn
// anchor（選用）：打開選單的那顆按鈕。再點同一顆＝收起（toggleMenu），不會關掉又馬上重開
let openMenu = null, openAnchor = null, closedOnAnchor = null;
export function closeMenu() {
  if (openMenu) { leave(openMenu, 'base'); openMenu = null; }
  openAnchor = null;
  document.documentElement.classList.remove('menu-open');
}
// 給按鈕的 click 用：這一下是要收起 anchor 的選單時回 true（並收起），呼叫端就不要再開。
// mousedown 已先把選單關掉（下面的全域監聽），所以要記住「是在 anchor 上按下關掉的」；鍵盤（Enter／空白鍵）沒有 mousedown，看 openAnchor
export function toggleMenu(anchor) {
  if (closedOnAnchor === anchor) { closedOnAnchor = null; return true; }
  if (openMenu && openAnchor === anchor) { closeMenu(); return true; }
  return false;
}
export function menu(x, y, items, { anchor = null } = {}) {
  closeMenu();
  const m = h('div.menu');
  for (const it of items) {
    if (!it) continue;
    if (it === 'sep') { m.append(h('hr')); continue; }
    const b = h('button', { class: [it.danger && 'danger', it.cur && 'cur', it.note && 'note', it.hint && 'has-hint'].filter(Boolean).join(' '), disabled: !!it.disabled, on: { click: () => { closeMenu(); if (it.track) track(it.track); it.fn(); } } },
      it.icon ? withIcon(it.icon, it.label) : it.label, it.sub && h('span.msub', it.sub), it.hint && h('span.mhint', it.hint),
        (it.dot === 'working' || it.dot === 'ready') && h('span.mdot', { class: it.dot }));
    const sd = it.side;
    m.append(sd ? h('div.mrow', b, h('button.mside', { title: sd.title || '', 'aria-label': sd.title || '', disabled: !!it.disabled, on: { click: () => { closeMenu(); sd.fn(); } } }, icon(sd.icon))) : b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect(), z = parseFloat(getComputedStyle(m).zoom) || 1;
  m.style.left = Math.max(4, Math.min(x / z, innerWidth / z - r.width - 6)) + 'px';
  m.style.top = Math.max(4, Math.min(y / z, innerHeight / z - r.height - 6)) + 'px';
  openMenu = m; openAnchor = anchor;
  // 開著時頂列不當拖曳區（html.tb-inset #top 的 -webkit-app-region: drag 會吃掉 mousedown，點頂列空白處關不掉選單）
  document.documentElement.classList.add('menu-open');
}
document.addEventListener('mousedown', (e) => {
  closedOnAnchor = null;
  if (!openMenu || openMenu.contains(e.target)) return;
  if (openAnchor && openAnchor.contains(e.target)) closedOnAnchor = openAnchor;
  closeMenu();
}, true);
window.addEventListener('blur', closeMenu); // 切到別的 App、點到疊上來的遠端畫面時一併收起

// Esc：先關選單，再關最上層；沒有圖層時不攔（終端裡的 Esc 要留給 claude 中斷用）
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (openMenu) { closeMenu(); e.preventDefault(); e.stopPropagation(); return; }
  if (stack.length) { stack[stack.length - 1].close(); e.preventDefault(); e.stopPropagation(); }
}, true);

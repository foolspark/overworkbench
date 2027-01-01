// softkeys.js — 手機終端輸入（T-001 R11）：特殊鍵列、螢幕鍵盤避讓、觸控捲動。純邏輯在 softkeys-map.js（有單元測試）。
// 鍵列送的每個鍵都走 tabs.js 的同一個輸入咽喉（feed；貼上鍵走 pasteInto，最後也進 feed），跟實體鍵盤經 xterm onData 進來的路徑一樣；這裡不直接寫 PTY，
// 也不帶「來自剪貼簿」旗標——escape 序列與控制字元不可進貼上去重（連按方向鍵的第二下會被吃掉）。
// 顯示條件是觸控裝置（pointer: coarse → body.touch），不看寬度：平板橫向也要有，桌面窄視窗用滑鼠時不顯示。
import { $, h, icon, debounce, toast } from './util.js';
import { bus } from './api.js';
import { S, saveAppState, tabTui } from './store.js';
import { activeTab, feed, pasteInto, openUploadPicker, openWebLink } from './tabs.js';
import { holdToSort, flashDrop } from './ui/dragsort.js';
import { openLayer } from './ui/layer.js';
import { openTermText } from './termtext.js';
import { linkAtPoint } from './chat-links.js';
import { SOFT_KEYS, softKeySeq, createRepeater, keyboardInset, panLines, mergeSoftKeyOrder, visibleSoftKeys, normalizeSoftKeyHidden, toggleSoftKeyHidden, isDefaultSoftKeys } from './softkeys-map.js';

const KEY = new Map(SOFT_KEYS.map((k) => [k.id, k]));
const termFocused = (t) => !!t && t.pane.contains(document.activeElement);
const keyFace = (k) => [k.label, k.icon && icon(k.icon)].filter(Boolean);
const idList = (keys) => keys.map((k) => k.id).join();

// 存鍵列設定（#55）：patch 是 { softkeyOrder?, softkeyHidden? }（null＝預設）。清單的拖曳落定、顯示切換、還原與設定頁的還原共用這一支。
// 存成功後 store 發 bus 'app'，鍵列與開著的清單照新設定重畫。
async function saveSoftKeys(patch) {
  let r; try { r = await saveAppState(patch); } catch (e) { r = { ok: false, error: String(e.message || e) }; } // fetch 斷線會 reject
  if (!r.ok) toast('鍵列設定沒有存成功：' + (r.error || '連線問題'), { err: true });
  return r.ok;
}
export async function resetSoftKeys() {
  const ok = await saveSoftKeys({ softkeyOrder: null, softkeyHidden: null });
  if (ok) toast('已還原手機特殊鍵列的預設順序與顯示', { ms: 1500 });
  return ok;
}

// 鍵列設定清單（#55 定案）：齒輪鈕開的直式清單，#58 的底部面板（手機版面貼底；平板、桌面是置中的對話框）。
// 每列一個鍵：按把手立即拿起、長按整列也可以 → holdToSort 上下換位；右側眼睛切換鍵列上顯示或隱藏（隱藏的仍在清單裡、變淡，照常可拖）。
// Enter 固定在最右（SOFT_KEYS 的 last）：沒有把手、不在 items 裡；齒輪鈕（keep）不能隱藏，否則沒有入口改回來。
// 不移動焦點：整個圖層擋 mousedown 的預設行為（openLayer 本來就不 focus）——終端有焦點、螢幕鍵盤開著時照樣開著。
let redrawSheet = null; // 開著的清單的重畫函式；null＝沒開
function openSoftKeySheet() {
  if (redrawSheet) return;
  const list = h('div.skl', { role: 'list' });
  const reset = h('button', { on: { click: async () => { reset.disabled = true; await resetSoftKeys(); draw(); } } }, '還原預設順序與顯示');
  const L = openLayer({ title: '特殊鍵列', icon: 'settings', sheet: true, cls: 'skl-box',
    headExtra: h('button.primary.skl-done', { on: { click: () => L.close() } }, '完成'), onClose: () => { redrawSheet = null; } });
  L.layer.addEventListener('mousedown', (e) => e.preventDefault());
  L.layer.addEventListener('contextmenu', (e) => e.preventDefault()); // 長按整列不跳系統選單
  const dragging = () => L.body.classList.contains('sorting'); // holdToSort 拖曳中掛在 box 上
  const sort = (e, r, now) => {
    if (dragging()) return; // 第二指不另起一個拖曳（holdToSort 的 window 事件不分 pointerId）
    holdToSort(e, r, { box: L.body, items: () => [...list.querySelectorAll('.skl-row:not(.fixed)')], axis: 'y', now,
      onDrop: async () => {
        const ids = [...list.children].map((x) => x.dataset.k);
        if (ids.join() === idList(mergeSoftKeyOrder(S.app.softkeyOrder))) return;
        if (await saveSoftKeys({ softkeyOrder: ids })) flashDrop(list.querySelector(`.skl-row[data-k="${CSS.escape(r.dataset.k)}"]`));
        else draw(); // 失敗：照存檔的順序畫回去
      } });
  };
  // 存檔中再點不算：兩次都從存檔前的 softkeyHidden 算，第二下會切不回來
  let busy = false;
  const toggle = async (id) => {
    if (busy) return; busy = true;
    try { if (!(await saveSoftKeys({ softkeyHidden: toggleSoftKeyHidden(S.app.softkeyHidden, id) }))) draw(); } finally { busy = false; }
  };
  const row = (k, hidden) => {
    const r = h('div.skl-row', { role: 'listitem', class: [hidden && 'off', k.last && 'fixed'].filter(Boolean).join(' ') || null, dataset: { k: k.id } },
      h('span.skl-grip', k.last ? { title: '固定在最右側' } : { title: '拖曳調整順序' }, k.last ? icon('pin') : icon('grip-vertical')),
      h('span.skl-face', keyFace(k)),
      h('span.skl-name', k.aria !== k.label ? k.aria : '', k.last && h('span.dim', '（固定在最右側）'), k.keep && h('span.dim', { title: '沒有它就沒有入口改回來' }, '（不能隱藏）')),
      h('button.icon.skl-eye', { type: 'button', 'aria-label': '在鍵列上顯示：' + k.aria, 'aria-pressed': String(!hidden), disabled: !!k.keep,
        // 停用的按鈕不吃指標事件（CSS），齒輪鈕的說明寫在列上
        title: k.keep ? null : hidden ? '目前隱藏，按一下顯示' : '按一下從鍵列隱藏', on: { click: () => toggle(k.id) } }, icon(hidden ? 'eye-off' : 'eye')));
    if (!k.last) r.addEventListener('pointerdown', (e) => {
      const grip = !!e.target.closest('.skl-grip');
      if (grip || !e.target.closest('button')) sort(e, r, grip);
    });
    return r;
  };
  const draw = () => {
    if (dragging() || list.querySelector('.holding')) return; // 拖曳中、長按蓄力中不動 DOM（holdToSort 會拿起被換掉的列），落定存完再畫
    const off = new Set(normalizeSoftKeyHidden(S.app.softkeyHidden));
    list.replaceChildren(...mergeSoftKeyOrder(S.app.softkeyOrder).map((k) => row(k, off.has(k.id))));
    reset.disabled = isDefaultSoftKeys(S.app.softkeyOrder, S.app.softkeyHidden);
  };
  L.body.append(h('div.dim.skl-hint', '拖曳左側把手（或長按整列）調整順序；右側眼睛切換鍵列上顯示或隱藏。'), list);
  L.setFoot(reset);
  redrawSheet = draw;
  draw();
}

// 動作列的開合（#56）：觸控裝置上動作列平時收著（style.css：html 沒有 acts-open 時藏），按鍵列的「動作」鍵叫出／收起。
// 狀態只掛在 html 的 class，不動 #actionbar.hidden（app.js 用它表示「沒有作用中的對話」，兩件事不混用），也不存伺服器（只是當下的開合）。
// 鍵盤開著（html.kb-open）時一律收起、「動作」鍵也藏（使用者定案：打字時不顯示動作列）；終端高度改變交給 tabs.js 既有的 ResizeObserver 重新 fit。
const actionsOpen = () => document.documentElement.classList.contains('acts-open');
function setActions(on) {
  document.documentElement.classList.toggle('acts-open', on);
  $('#softkeys button[data-k="actions"]')?.setAttribute('aria-pressed', String(on));
}
// 鍵列只有點按、連發、左右滑動捲動（#55 定案：拖曳排序會跟左右滑動打架，改到齒輪鈕的清單裡做）。畫的是 visibleSoftKeys：順序照 softkeyOrder、去掉 softkeyHidden。
function wireBar() {
  const bar = $('#softkeys');
  let press = null; // 目前按著的鍵：{ b: 按鈕, pid: pointerId, focus: 按下當下終端有沒有焦點 }
  let clicked = ''; // 剛完成一次點按的「開圖層」鍵（齒輪鈕、選取；滑出按鈕、被捲動搶走的不算）
  const want = () => visibleSoftKeys(S.app.softkeyOrder, S.app.softkeyHidden);
  const shown = () => [...bar.querySelectorAll('button[data-k]')].map((x) => x.dataset.k).join();
  const render = () => {
    bar.replaceChildren(...want().map((k) => h('button', { type: 'button', tabindex: '-1', 'aria-label': k.aria, 'data-k': k.id,
      'aria-pressed': k.id === 'actions' ? String(actionsOpen()) : null }, keyFace(k))));
  };
  // 存了 app state（bus 'app'，清單裡的拖曳／切換、別的裝置）：鍵列要畫的鍵變了才重畫；開著的清單也重畫
  bus.on('app', () => { if (shown() !== idList(want())) render(); redrawSheet?.(); });
  render();
  const fire = (id) => {
    const t = activeTab(); if (!t) return;
    if (id === 'kbd') {
      // 聚焦終端＝叫出螢幕鍵盤、失焦＝收起（收起來看輸出）。要在觸控手勢的處理函式裡同步做，iOS 才肯叫出鍵盤。
      // 「鍵盤開著嗎」優先看避讓那邊量到的（kbKey）：Android 用返回鍵收鍵盤後焦點還留在終端，只看焦點會以為還開著。
      // 沒有 visualViewport 的環境退回看焦點。（鍵盤是縮版面而不是縮可視範圍的瀏覽器量不到鍵盤：這顆鈕在那裡只能叫出、收起要用系統的收鍵盤手勢。）
      const focused = !!(press && press.focus);
      if (kbKey || (focused && !canMeasureKb())) return void document.activeElement?.blur();
      if (focused) document.activeElement?.blur(); // 有焦點但鍵盤收著：先放掉再聚焦，鍵盤才會再出來
      t.term.focus();
      return;
    }
    // 貼上鍵（#50）：讀手機的剪貼簿，走跟 Ctrl+V 同一條 pasteInto（帶 fromPaste、含換行包 bracketed、圖片上傳）。
    // 這裡在 pointerup 的處理函式裡同步執行（rep.up() → fire），剪貼簿 API 才算在使用者手勢內，iOS 才肯跳「貼上」泡泡。
    if (id === 'paste') return void pasteInto(t);
    if (id === 'actions') return void setActions(!actionsOpen()); // 不送序列；焦點與螢幕鍵盤照舊（mousedown 擋焦點、pointerup 補焦點）
    if (id === 'settings' || id === 'select' || id === 'upload') return void (clicked = id); // 開圖層的鍵在下面的 click 才開；這裡只記「這一下是完整的點按」
    const seq = softKeySeq(id, { appCursor: t.term.modes.applicationCursorKeysMode, tui: tabTui(t) });
    if (seq) feed(t, seq);
  };
  const rep = createRepeater({ fire });
  const release = () => { if (press) press.b.classList.remove('down'); press = null; };
  const cancel = () => { rep.cancel(); release(); };
  bar.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    cancel(); clicked = '';
    press = { b, pid: e.pointerId, focus: termFocused(activeTab()) };
    try { b.setPointerCapture(e.pointerId); } catch { /* */ } // 滑鼠按住後滑出鍵列再放開也收得到 pointerup（觸控本來就會）
    b.classList.add('down');
    rep.down(b.dataset.k, !!KEY.get(b.dataset.k)?.repeat);
  });
  // 焦點轉移是 mousedown 的預設行為（觸控點一下也會補發）：擋掉，終端不失焦、螢幕鍵盤不收起
  bar.addEventListener('mousedown', (e) => e.preventDefault());
  // 齒輪鈕、「選取」鍵與「上傳」鍵在 click 才開圖層／選擇器，不在 pointerup（fire）：圖層蓋住鍵列，pointerup 就開的話觸控補發的 mousedown／click 會落在圖層的按鈕上
  // （#56 的「動作」鍵遇過同一種事）。只認 fire() 記下的完整點按：滑鼠按住滑出再放開，click 仍會派給 pointer capture 的按鈕，要跟其他鍵一樣不算。
  bar.addEventListener('click', (e) => {
    const id = clicked; clicked = '';
    if (!id || !e.target.closest(`button[data-k="${id}"]`)) return;
    // 上傳鍵：系統的檔案選擇器只肯在使用者手勢裡開，click 是一定算數的那一個
    if (id === 'settings') openSoftKeySheet(); else if (id === 'upload') openUploadPicker(activeTab()); else openTermText(activeTab());
  });
  bar.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.pid) return;
    const r = press.b.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cancel(); // 滑出按鈕＝不送、連發停
  });
  bar.addEventListener('pointerup', (e) => {
    if (!press || e.pointerId !== press.pid) return;
    const { focus, b } = press;
    rep.up(); // 還沒連發過的在這裡送一次（fire 要讀 press，先送再清）
    release();
    // 保險：有些瀏覽器還是會把焦點移走。只在「按下當下終端本來就有焦點」時放回去——使用者收起鍵盤看輸出時，點 Esc／方向鍵不可把鍵盤叫回來
    const t = activeTab();
    // 「選取」鍵開全螢幕的唯讀檢視、會讓終端失焦（#59），也不補
    if (focus && b.dataset.k !== 'kbd' && b.dataset.k !== 'select' && t && !termFocused(t)) t.term.focus();
  });
  // 觸控被橫向捲動搶走、來電、切走分頁：一律停（卡住的連發會一直對 claude 送方向鍵）
  bar.addEventListener('pointercancel', cancel);
  bar.addEventListener('contextmenu', (e) => e.preventDefault()); // 長按不跳系統選單
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', cancel);
  bus.on('active', () => { cancel(); setActions(false); });
  $('#terms').addEventListener('pointerdown', () => setActions(false), true); // 點終端＝收起動作列（照常聚焦）
  bus.on('action-run', (e) => { if (!e?.keep) setActions(false); }); // 執行了動作就收起（動作列的按鈕、「更多」面板裡點的都經 palette.js 的 runAction）；只開「更多」不收；按鍵型動作（切換模式，#66）帶 keep 不收：常要連按
}

// 螢幕鍵盤避讓：鍵盤彈出時多數手機瀏覽器只縮 visualViewport、版面不動，終端下半（游標列）會被鍵盤蓋住。
// 把 body 釘在可視範圍（html.kb-open＋--vvh／--vvtop，樣式在 style.css）：#terms 跟著變矮，tabs.js 既有的 ResizeObserver 會重新 fit
// 並把新尺寸送給 PTY（那邊已有 60ms 防抖與「尺寸沒變就不送」），這裡不另開 fit 的路。沒有 visualViewport 的環境不做事。
// vv 參數只有 Electron 自檢會傳（餵假的 visualViewport 值驗版面；桌面沒有螢幕鍵盤）。
let kbKey = ''; // 目前套用的「高度:位移」，空字串＝鍵盤沒開
const KB_TIGHT = 400; // 鍵盤上方剩不到這麼高（手機橫向）：打字時先收起分頁列與動作列，終端才有幾行可看（html.kb-tight）
const canMeasureKb = () => !!window.visualViewport;
export function applyKeyboardInset(vv = window.visualViewport) {
  const on = !!vv && document.body.classList.contains('touch');
  const k = on ? keyboardInset({ layoutH: window.innerHeight, vvH: vv.height, vvTop: vv.offsetTop, scale: vv.scale }) : { open: false };
  if (!k) return; // 使用者正在縮放頁面：維持現狀
  const key = k.open ? k.height + ':' + k.top : '';
  if (key === kbKey) return;
  kbKey = key;
  const root = document.documentElement;
  root.classList.toggle('kb-open', k.open);
  root.classList.toggle('kb-tight', k.open && k.height < KB_TIGHT);
  if (k.open) setActions(false); // 打字時不顯示動作列（#56）：先前展開的也收起，鍵盤收起後回到收著的狀態
  if (k.open) { root.style.setProperty('--vvh', k.height + 'px'); root.style.setProperty('--vvtop', k.top + 'px'); } else {
    root.style.removeProperty('--vvh'); root.style.removeProperty('--vvtop');
    window.scrollTo(0, 0); // iOS 收起鍵盤後偶爾留著被推上去的位移
  }
}
function wireViewport() {
  const vv = window.visualViewport; if (!vv) return;
  // 鍵盤動畫期間 resize／scroll 會連發：停下來才套用，終端尺寸不來回抖
  const later = debounce(() => applyKeyboardInset(), 100);
  vv.addEventListener('resize', later);
  vv.addEventListener('scroll', later);
}

const SLOP = 8;
const TAP_MAX_MS = 500;
function wireTouchScroll() {
  const box = $('#terms');
  let pan = null;
  const end = () => { pan = null; };
  const openTappedLink = (e) => {
    const press = pan; end();
    if (!press || press.on || !e.cancelable || e.timeStamp - press.at > TAP_MAX_MS) return;
    const url = linkAtPoint(press.t, press.x0, press.y0);
    if (!url) return;
    e.preventDefault();
    openWebLink(url);
  };
  box.addEventListener('touchstart', (e) => {
    const t = activeTab();
    const p = e.touches[0];
    pan = (document.body.classList.contains('touch') && e.touches.length === 1 && t && t.pane.contains(e.target)) ? { t, at: e.timeStamp, x0: p.clientX, y0: p.clientY, y: p.clientY, rem: 0, on: false } : null;
  }, { passive: true });
  box.addEventListener('touchmove', (e) => {
    if (!pan) return;
    if (e.touches.length !== 1) return end();
    const p = e.touches[0];
    if (!pan.on) {
      const dx = Math.abs(p.clientX - pan.x0), dy = Math.abs(p.clientY - pan.y0);
      if (dx > SLOP && dx > dy) return end();
      if (dy < SLOP) return;
      pan.on = true; pan.y = p.clientY;
    }
    if (e.cancelable) e.preventDefault();
    const { t } = pan;
    const screen = t.pane.querySelector('.xterm-screen');
    const n = panLines(pan, p.clientY - pan.y, screen ? screen.getBoundingClientRect().height / t.term.rows : 0);
    pan.y = p.clientY;
    if (n && t.term.buffer.active.type === 'normal') t.term.scrollLines(n);
  }, { passive: false });
  box.addEventListener('touchend', openTappedLink, { passive: false });
  box.addEventListener('touchcancel', end, { passive: true });
}

export function wireSoftKeys() {
  const coarse = window.matchMedia('(pointer: coarse)');
  const sync = () => { document.body.classList.toggle('touch', coarse.matches); applyKeyboardInset(); };
  coarse.addEventListener('change', sync);
  sync();
  wireBar(); wireViewport(); wireTouchScroll();
}

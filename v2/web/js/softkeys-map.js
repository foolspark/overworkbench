// softkeys-map.js — 手機終端輸入（T-001 R11）的純邏輯：不碰 DOM、只 import 純 *-map.js（action-registry-map.js，序列鍵的位元組表），node 測試直接 import（v2/test/softkeys.test.js）。
// 畫面與事件在 softkeys.js。
import { KEY_SEQ, CURSOR_FINAL } from './action-registry-map.js';

// 特殊鍵列的鍵，依顯示順序。icon＝Lucide 圖示名（方向鍵不可用箭頭字元）、label＝文字標籤、
// aria＝給讀屏的名稱、repeat＝長按連發、last＝固定在最右側、不參與排序（Enter，#56）、keep＝不能隱藏（齒輪鈕：沒有它就沒有入口改回來，#55）。
// 不送序列的鍵：'kbd' 叫出／收起螢幕鍵盤；'actions' 切換動作列的顯示（#56，觸控裝置上動作列平時收著）；
// 'paste' 不送 \x16（claude 的 Ctrl+V 讀的是電腦那端的剪貼簿），softkeys.js 改走 tabs.js 的 pasteInto 讀手機的剪貼簿（#50）；
// 'upload' 開系統的檔案選擇器（照片／影片／檔案），上傳成電腦上的副本再貼路徑（tabs.js 的 openUploadPicker）；
// 'settings' 開鍵列的順序與顯示清單（#55）；'select' 開「選取文字」檢視（#59，手機上圈選不了 xterm 的文字，攤成原生可選取的文字）。
// Ctrl+C 很少用，#50 移除（中斷用 Esc）；Tab 也在 #50 移除，#55 追加時使用者要回來、放回 Esc 後面。
// #56 使用者留言：鍵盤鈕預設放第一個、Enter 常駐最右側。「模式」（Shift+Tab）#66 移到動作（core/actions.js 的 b-mode），存檔裡的 shift-tab 合併時丟掉。
// 這是預設順序；使用者排過的順序存在 app state 的 softkeyOrder，經 mergeSoftKeyOrder 合併（新增的鍵自動接在最後、last 的鍵之前）；
// 隱藏的鍵存在 softkeyHidden，經 normalizeSoftKeyHidden 篩選（新增的鍵預設顯示）。
export const SOFT_KEYS = [
  { id: 'kbd', icon: 'keyboard', aria: '叫出或收起螢幕鍵盤' },
  { id: 'actions', label: '動作', aria: '顯示或收起動作列' },
  { id: 'esc', label: 'Esc', aria: 'Esc（中斷、取消）' },
  { id: 'tab', label: 'Tab', aria: 'Tab' },
  { id: 'paste', label: '貼上', aria: '貼上（讀這台裝置的剪貼簿）' },
  { id: 'upload', label: '上傳', aria: '上傳檔案（照片、影片或其他檔案）' },
  { id: 'select', label: '選取', aria: '選取文字（開出可圈選、複製的終端文字）' },
  { id: 'up', icon: 'arrow-up', aria: '上', repeat: true },
  { id: 'down', icon: 'arrow-down', aria: '下', repeat: true },
  { id: 'left', icon: 'arrow-left', aria: '左', repeat: true },
  { id: 'right', icon: 'arrow-right', aria: '右', repeat: true },
  { id: 'shift-left', label: 'Shift', icon: 'arrow-left', aria: 'Shift＋左方向鍵（codex 回答問題、編輯排隊訊息）' },
  { id: 'home', label: 'Home', aria: 'Home（到行首）' },
  { id: 'end', label: 'End', aria: 'End（到行尾）' },
  { id: 'newline', label: '換行', aria: '換行（不送出）' },
  { id: 'settings', icon: 'settings', aria: '調整鍵列順序與顯示', keep: true },
  { id: 'enter', label: 'Enter', aria: 'Enter（送出、確認）', last: true },
];

// 序列表（esc、tab、newline、enter、方向鍵與 Home／End）在 action-registry-map.js 的 KEY_SEQ、CURSOR_FINAL
// newline＝桌面 Shift+Enter 送的 ESC+CR（tabs.js），claude 當成換行不送出；手機螢幕鍵盤的 Enter 一律是 \r，沒有別的換行方法
const SEQ = KEY_SEQ;
const CURSOR = CURSOR_FINAL;
// 鍵 → 送進 PTY 的序列，與實體鍵盤經 xterm 送出的相同。appCursor＝終端裡的程式開了 application cursor keys（DECCKM）：
// 實體方向鍵與 Home／End 這時送 ESC O x 而不是 ESC [ x（xterm 6 同一套規則），鍵列跟著走（claude 的信任提示畫面沒開，實測）。不認得的鍵回空字串。
// tui＝目前分頁 agent 的 TuiProfile（T-002 #77）：「換行」查 tui.keys.newline（沒有就不送）；tui 為 null＝agent 沒有 profile，也不送（#90）；
// 不帶 tui（undefined）照上面的預設
export function softKeySeq(id, { appCursor = false, tui } = {}) {
  if (CURSOR[id]) return (appCursor ? '\x1bO' : '\x1b[') + CURSOR[id];
  if (id === 'newline' && tui !== undefined) return (tui && tui.keys && tui.keys.newline) || '';
  return SEQ[id] || '';
}

// 點按與長按連發。down(id, repeat, hold)：按下（不馬上送——鍵列可以橫向滑動，按下就送會在滑動時誤送 Esc／Enter）；
// up()：放開，還沒連發過就送一次；cancel()：滑出按鈕、觸控被捲動搶走、失焦——停下來而且不送。
// repeat 的鍵按住超過 delay 開始每 interval 送一次，直到 up／cancel。計時器可注入（測試用假時鐘）。
export function createRepeater({ fire, setTimeout: st = setTimeout, clearTimeout: ct = clearTimeout, delay = 400, interval = 80 }) {
  let cur = null, timer = null, fired = false;
  const stop = () => { if (timer !== null) ct(timer); timer = null; cur = null; };
  return {
    down(id, repeat) {
      stop(); cur = id; fired = false;
      if (!repeat) return;
      const tick = () => { fired = true; timer = st(tick, interval); fire(id); };
      timer = st(tick, delay);
    },
    up() { const id = cur, was = fired; stop(); if (id !== null && !was) fire(id); },
    cancel: stop,
  };
}

// 鍵列順序（#55）：saved＝app state 存的 id 陣列（可能是舊版存的、被手改過）。以 keys 為準：
// 不認得的 id 與重複的丟掉，存檔裡沒有的鍵（之後新增的鍵）依 keys 的順序接在最後。回傳鍵物件的新陣列，不改傳入的東西。
// 標 last 的鍵（Enter，#56：常常要按，常駐在最右側）不參與排序：不管存檔把它排到哪，一律排在最後。
export function mergeSoftKeyOrder(saved, keys = SOFT_KEYS) {
  const byId = new Map(keys.map((k) => [k.id, k])), out = new Set();
  for (const id of Array.isArray(saved) ? saved : []) if (byId.has(id) && !byId.get(id).last) out.add(byId.get(id));
  for (const k of keys) if (!k.last) out.add(k);
  for (const k of keys) if (k.last) out.add(k);
  return [...out];
}
// 存的順序合併後是不是就是預設（isDefaultSoftKeys 用）：存了陣列也可能等於預設——拖回原位、只剩已移除的舊鍵
export const isDefaultSoftKeyOrder = (saved, keys = SOFT_KEYS) => mergeSoftKeyOrder(saved, keys).every((k, i) => k === keys[i]);

// 隱藏的鍵（#55 追加）：saved＝app state 的 softkeyHidden（id 陣列；null／[]＝全部顯示）。只留 keys 認得、而且不是 keep 的 id
// （齒輪鈕被手改進存檔也不算隱藏），依 keys 的順序回傳 id 陣列；之後新增的鍵不在存檔裡＝顯示。
export function normalizeSoftKeyHidden(saved, keys = SOFT_KEYS) {
  const set = new Set(Array.isArray(saved) ? saved : []);
  return keys.filter((k) => !k.keep && set.has(k.id)).map((k) => k.id);
}
// 鍵列實際要畫的鍵：合併後的順序去掉隱藏的。Enter 隱藏時鍵列就沒有固定最右的那一顆
export function visibleSoftKeys(order, hidden, keys = SOFT_KEYS) {
  const off = new Set(normalizeSoftKeyHidden(hidden, keys));
  return mergeSoftKeyOrder(order, keys).filter((k) => !off.has(k.id));
}
// 清單上的顯示切換：回傳新的 softkeyHidden（不改傳入的）；keep 與不認得的 id 不變
export function toggleSoftKeyHidden(hidden, id, keys = SOFT_KEYS) {
  const cur = normalizeSoftKeyHidden(hidden, keys);
  return normalizeSoftKeyHidden(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id], keys);
}
// 順序與顯示都是預設（「還原預設順序與顯示」要不要停用）
export const isDefaultSoftKeys = (order, hidden, keys = SOFT_KEYS) => isDefaultSoftKeyOrder(order, keys) && !normalizeSoftKeyHidden(hidden, keys).length;

// 螢幕鍵盤避讓：layoutH＝版面視窗高（window.innerHeight）、vvH／vvTop／scale＝visualViewport 的 height／offsetTop／scale。
// 可視高度比版面矮超過 KB_MIN 才算鍵盤開著（網址列伸縮的差距不算）。
// 回傳 { open, height, top }：版面要縮成的高度與要補的位移（iOS Safari 鍵盤彈出時會把頁面往上推＝offsetTop）。
// 使用者 pinch-zoom 時（scale≠1）可視高度也會變小，分不出是不是鍵盤：回 null＝維持現狀，不縮也不還原（免得一縮放終端尺寸就跳）。
const KB_MIN = 100;
export function keyboardInset({ layoutH, vvH, vvTop = 0, scale = 1 }) {
  const closed = { open: false, height: 0, top: 0 };
  if (Math.abs(scale - 1) > 0.01) return null;
  if (!(layoutH > 0) || !(vvH > 0)) return closed;
  if (layoutH - vvH < KB_MIN) return closed;
  return { open: true, height: Math.round(vvH), top: Math.max(0, Math.round(vvTop || 0)) };
}

// 觸控位移 → 終端要捲的行數（給 term.scrollLines）。dy＝這次 touchmove 手指往下移的 px（往上為負）、cellH＝一行的高度。
// 手指往下＝內容跟著往下＝往回看，所以行數是負的。不足一行的位移留在 state.rem 累積。
export function panLines(state, dy, cellH) {
  if (!(cellH > 0)) return 0;
  const total = (state.rem || 0) + dy;
  const n = Math.trunc(total / cellH);
  state.rem = total - n * cellH;
  return n ? -n : 0;
}

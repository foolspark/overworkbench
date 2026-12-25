// winmode.js — 這一頁是主視窗還是分頁拖出來的額外視窗（#67），以及只屬於這個視窗前端的狀態（sessionStorage）。
// 原則：App 只是前端，視窗狀態不與資料耦合。額外視窗的分頁與版面只存在這裡，不寫回任何工作台伺服器（本機或遠端）的 app state；
// 主視窗照舊用伺服器的 openTabs／layout。window.ccWin 只有 Electron 的 preload 有（本機畫面與遠端畫面都有），cc web 沒有 → 不提供拖出。
import { parseWin, withoutTerm, normalizeWinTabs } from './winmode-map.js';
import { isMobile } from './mobile.js';

export const WIN = parseWin(location.search);

// 只帶過一次的 term（拖出時要接上的終端 id，#135）：讀到就從網址拿掉，Ctrl+R 不會把已經關掉的分頁再接回來
export function takeTerm() {
  const id = WIN.term; WIN.term = null;
  if (id) { try { history.replaceState(history.state, '', location.pathname + withoutTerm(location.search) + location.hash); } catch { /* */ } }
  return id;
}

const ssGet = (k, d) => { try { const v = sessionStorage.getItem('cc2.' + k); return v ? JSON.parse(v) : d; } catch { return d; } };
const ssSet = (k, v) => { try { sessionStorage.setItem('cc2.' + k, JSON.stringify(v)); } catch { /* */ } };

// 額外視窗的分頁：[{ id（終端 id，/clear 換 session 也不變）, sessionId }]，順序＝分頁順序
export const loadWinTabs = () => normalizeWinTabs(ssGet('winTabs', []));
export const saveWinTabs = (tabs) => ssSet('winTabs', normalizeWinTabs(tabs));
// 額外視窗的版面（側欄／資訊欄開關、寬度）；第一次用時由 store.js 複製伺服器的那份
export const loadWinLayout = () => { const v = ssGet('winLayout', null); return v && typeof v === 'object' ? v : null; };
export const saveWinLayout = (v) => ssSet('winLayout', v);
// 主視窗自己開著的終端 id：同一個對話兩個視窗都開時，ws:hello 靠它認回來（不被 foreign 擋掉）
export const loadMainIds = () => new Set(ssGet('mainTabs', []).filter((x) => typeof x === 'string').slice(0, 200));
export const saveMainIds = (ids) => ssSet('mainTabs', ids.slice(0, 200));
// 主視窗拖出去的終端 id：ws:hello（Ctrl+R、斷線重連）不再接回來；從側欄再開同一個對話時拿掉
export const hiddenIds = () => new Set(ssGet('tabsOut', []).filter((x) => typeof x === 'string').slice(-200));
export function setHidden(id, on) {
  const s = hiddenIds(); if (on) s.add(id); else if (!s.delete(id)) return;
  ssSet('tabsOut', [...s]);
}

// 能不能拖出：Electron 桌面 App（有 preload 的 ccWin）、不是觸控裝置、不是手機版面
export const canTabOut = () => !!window.ccWin?.tabOut && !document.body.classList.contains('touch') && !isMobile();

// 交給主行程開新視窗（id＝終端 id，#135）；ok＝開了（原視窗這時才關分頁）。merged＝這次拖曳已經被別的視窗的分頁列接走，不開新視窗、也不算失敗
export async function requestTabOut(id, at) {
  try { const r = await window.ccWin.tabOut({ id, x: at?.x, y: at?.y }); return { ok: !!r?.ok, merged: !!r?.merged }; } catch { return { ok: false, merged: false }; }
}

// 分頁拖回另一個視窗的分頁列＝合併（主行程 tabMerge 仲裁；條件同 canTabOut，呼叫端先判斷）。沒有 preload 的 ccWin 時全部什麼都不做
const cw = (fn, ...a) => { try { return window.ccWin?.[fn]?.(...a); } catch { return undefined; } };
// id＝終端 id（#135）；sessionId 只給還沒升級的目標頁面（遠端那台）用，可為 null
export const announceTabDrag = (id, sessionId) => cw('tabDrag', { id, sessionId });
export const announceTabDragEnd = () => cw('tabDragEnd');
// 目標視窗放開：主行程判給這裡才回終端 id（#135），否則 null
export async function requestTabIn() {
  try { const r = await window.ccWin.tabIn(); return r?.ok && typeof r.id === 'string' ? r.id : null; } catch { return null; }
}
export const tabInDone = (ok) => cw('tabInDone', ok);
export const winEmpty = () => cw('winEmpty');
export const onForeignTabDrag = (cb) => cw('onTabDrag', cb);
export const onTabMoved = (cb) => cw('onTabMoved', cb);
// 切換電腦的「在新視窗開啟」：與拖出同樣的條件（Electron 桌面 App、非觸控、非手機版面）。本機畫面與遠端畫面都有
export const canPeerWindow = () => !!window.ccWin?.peerWindow && !document.body.classList.contains('touch') && !isMobile();
// 交給主行程開新視窗操作那台電腦（url＝電腦清單裡那台的網址；主行程只認它自己清單裡的電腦或這台自己）
export async function requestPeerWindow(url) {
  try { const r = await window.ccWin.peerWindow(url); return !!r?.ok; } catch { return false; }
}
// 把這個視窗開著的終端告訴主行程（額外視窗的分頁不讓主視窗在 Ctrl+R 時接走）；不是 Electron 就什麼都不做
export function reportTerms(ids) { try { window.ccWin?.report?.(ids); } catch { /* */ } }
// 其他額外視窗正開著的終端 id（主視窗的 ws:hello 用）。ws:hello 是同步處理的：開頁時（app.js 在 connect 前）與每次斷線時先抓好
let foreign = new Set();
export const foreignNow = () => foreign;
export async function refreshForeign() {
  if (WIN.extra || !window.ccWin?.foreign) return;
  try { const r = await window.ccWin.foreign(); foreign = new Set(Array.isArray(r) ? r : []); } catch { /* 拿不到就當沒有：照舊全部接上 */ }
}

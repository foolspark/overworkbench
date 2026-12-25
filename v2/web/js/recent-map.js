// recent-map.js — 最近專案 chips 的純邏輯（T-008）。不碰 DOM，node 測試直接載入。
// 後端的 core/spec/recent.js 瀏覽器 import 不到（只公開 web/），排序與預設專案放這裡。
import { projKey } from './spec-list-map.js';

const list = (a) => (Array.isArray(a) ? a : []);

// chips 的順序：釘選的照順序排前面，最近清單排除已釘選的；用 projKey 去重（不分大小寫、忽略結尾斜線）
export function chipOrder(prefs) {
  const seen = new Set(), out = [];
  const add = (dir, pinned) => { const k = projKey(dir); if (!dir || seen.has(k)) return; seen.add(k); out.push({ dir, pinned }); };
  list(prefs?.pinnedProjects).forEach((d) => add(d, true));
  list(prefs?.recentProjects).forEach((d) => add(d, false));
  return out;
}

// 需求規格新表單預設帶的專案：第一個釘選的，沒有就最近第一筆，都沒有＝''
export function defaultProject(prefs) {
  return list(prefs?.pinnedProjects)[0] || list(prefs?.recentProjects)[0] || '';
}

// chip 右鍵選單（需求規格與需求問答共用）：send({ dir, action }) 由呼叫端打各自的 POST …/prefs/recent
export function recentMenu(dir, pinned, send) {
  return [
    pinned ? { icon: 'pin-off', label: '取消釘選', fn: () => send({ dir, action: 'unpin' }) } : { icon: 'pin', label: '釘選（排到最前面）', fn: () => send({ dir, action: 'pin' }) },
    { icon: 'x', label: '從清單移除', fn: () => send({ dir, action: 'remove' }) },
  ];
}

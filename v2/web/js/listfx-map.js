// listfx-map.js — 分頁與對話清單項目的進出場判定（#106，spec #99；純邏輯，不碰 DOM）。規範見 docs/AI/motion.md「分頁與清單項目」。
// 分頁列與側欄每次都整片 replaceChildren 重畫（活動標記、convs、active 一直在觸發），所以「誰該播進場／退場」不能看畫出來的元素，
// 要看事件源頭（分頁）或資料的差異（側欄）：
// - changedIds：拿上一份與這一份資料的鍵（側欄是 `id|state`）比，回傳新增與消失的 id；沒有上一份＝第一次 render，一律不算。
// - planRows：在「資料有變的那幾個 id」裡，挑出這次新出現的列（進場）與不再出現的列（退場）；同一個 id 的其他列（例如最愛的那一列）不動。
// - createFxClock：記每個鍵的進場／退場起點，回傳經過的毫秒數（重畫出來的新元素用負 animation-delay 接著播，不從頭重播）；過了時間窗就清掉。
// - placeGhost：退場的列插回哪裡（記下的前一列之後、否則後一列之前、都不在就交給呼叫端）。

/** prev／next：資料鍵陣列（`id|其他`，id 取第一個 | 之前）。回傳 { added:Set<id>, removed:Set<id> }。狀態改變（同 id 不同鍵）的 id 兩邊都有。 */
export function changedIds(prev, next) {
  const idOf = (k) => String(k).split('|')[0];
  const added = new Set(), removed = new Set();
  if (!prev) return { added, removed };
  const a = new Set(prev), b = new Set(next);
  for (const k of b) if (!a.has(k)) added.add(idOf(k));
  for (const k of a) if (!b.has(k)) removed.add(idOf(k));
  return { added, removed };
}

export const MAX_ROW_FX = 10; // 一次變動超過這麼多列＝整批換清單（開關 agent、伺服器重啟後重新載入、全部歸檔），不算逐筆增刪，直接切換
/** oldRows／newRows：[{ key, id }]（key＝列在畫面上的唯一鍵）。回傳 { enter:[key], leave:[key] }；進退場合計超過 max 時兩者皆空。 */
export function planRows({ added, removed, oldRows, newRows, max = MAX_ROW_FX }) {
  const oldKeys = new Set(oldRows.map((r) => r.key)), newKeys = new Set(newRows.map((r) => r.key));
  const enter = newRows.filter((r) => added.has(r.id) && !oldKeys.has(r.key)).map((r) => r.key);
  const leave = oldRows.filter((r) => removed.has(r.id) && !newKeys.has(r.key)).map((r) => r.key);
  return enter.length + leave.length > max ? { enter: [], leave: [] } : { enter, leave };
}

/** now：時鐘；enterMs／leaveMs：進場與退場的時間窗（毫秒）。 */
export function createFxClock({ now = () => Date.now(), enterMs, leaveMs }) {
  const enters = new Map(), leaves = new Map(); // key → 起點；退場另帶 payload
  const live = (map, key, win) => {
    const t = map.get(key); if (t === undefined) return null;
    const at = map === leaves ? t.at : t;
    const ms = now() - at;
    if (ms >= win) { map.delete(key); return null; }
    return ms;
  };
  return {
    /** 開始進場（同一個鍵正在退場就取消退場：關了又馬上回來）。 */
    enter(key) { leaves.delete(key); enters.set(key, now()); },
    /** 開始退場，payload 原樣交回（DOM 層放複本與位置）。 */
    leave(key, payload) { enters.delete(key); leaves.set(key, { at: now(), payload }); },
    /** 進場經過的毫秒數；不在進場中或已過時間窗回 null。 */
    entering(key) { return live(enters, key, enterMs); },
    /** 還在退場時間窗裡的 [{ key, payload, elapsed }]（過期的順便清掉）。 */
    ghosts() {
      const out = [];
      for (const [key, v] of [...leaves]) { const ms = live(leaves, key, leaveMs); if (ms !== null) out.push({ key, payload: v.payload, elapsed: ms }); }
      return out;
    },
    drop(key) { enters.delete(key); leaves.delete(key); },
  };
}

/** anchor：{ prev, next }（退場當下的前後鄰居鍵）；has(key)：畫面上找不找得到。回傳 { key, where:'after'|'before' } 或 null。 */
export function placeGhost(anchor, has) {
  if (anchor?.prev != null && has(anchor.prev)) return { key: anchor.prev, where: 'after' };
  if (anchor?.next != null && has(anchor.next)) return { key: anchor.next, where: 'before' };
  return null;
}

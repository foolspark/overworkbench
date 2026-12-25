// termshare-map.js — 多個前端共用一個終端時，這個前端的終端該用哪個欄列數（#49）。純邏輯，不碰 DOM，node 測試直接載入。
// share＝伺服器推來的狀態 { cols, rows, owner, shared }（WS started／replay 的 size 欄位與 tsize 訊息）；前端不自己猜誰是 owner。
//   fit    ：照自己的版面 fit 並把尺寸送給伺服器（owner；還沒收到狀態時也是——伺服器會丟掉不是 owner 送的尺寸）
//   follow ：欄列數設成 PTY 的實際尺寸，不 fit、不送尺寸；banner＝要不要顯示「同時開在另一個裝置」的提示條
const ok = (n) => Number.isInteger(n) && n > 0;
export function termPlan(share) {
  if (!share || share.owner || !ok(share.cols) || !ok(share.rows)) return { mode: 'fit' };
  return { mode: 'follow', cols: share.cols, rows: share.rows, banner: !!share.shared };
}

// 跟著別人的尺寸時，自己的可視範圍放不下全部的列：把游標那一列留在可視範圍內（回傳新的 scrollTop）。
// cursorTop／cellH＝游標列的上緣與列高（px，相對於捲動內容）；viewH＝可視高度；scrollTop＝目前的捲動位置。
export function keepRowVisible({ cursorTop, cellH, viewH, scrollTop }) {
  if (!(cellH > 0) || !(viewH > 0)) return scrollTop;
  if (cursorTop < scrollTop) return Math.max(0, Math.floor(cursorTop));
  // 游標下面多留一列（claude 的狀態列在輸入框下面）
  const bottom = cursorTop + cellH * 2;
  if (bottom > scrollTop + viewH) return Math.max(0, Math.ceil(bottom - viewH));
  return scrollTop;
}

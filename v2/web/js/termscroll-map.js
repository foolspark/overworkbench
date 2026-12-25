// termscroll-map.js — 終端「捲到最下面」按鈕（#54）的純邏輯：不碰 DOM、不 import 其他模組，node 測試直接 import（v2/test/termscroll.test.js）。
// 畫面與事件在 termscroll.js。

// buf＝xterm 的 term.buffer.active（type／viewportY／baseY）。往上捲過（視窗頂端在最後一頁之上）才顯示按鈕。
// alternate screen（全螢幕 TUI）沒有回看緩衝，一律不顯示；空緩衝（baseY 0）本來就在底部。
export function showScrollBottom(buf) {
  if (!buf || buf.type !== 'normal') return false;
  const { viewportY, baseY } = buf;
  return Number.isFinite(viewportY) && Number.isFinite(baseY) && viewportY < baseY;
}

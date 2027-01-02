// bench-probe.js — 給 CC_BOOT_PROBE 用（tools/bench.mjs 設定）：default 匯出一段在畫面裡執行的程式碼字串。
// 每 100 ms 輪詢 window.__ccConvlistAt（electron/main.js 在側欄第一筆對話出現時記下的 epoch ms），最多等 30 秒；
// 拿到之後再停 8 秒讓記憶體能取樣約 16 筆；不點任何按鈕。
export default `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 300 && window.__ccConvlistAt == null; i++) await sleep(100);
  if (window.__ccConvlistAt != null) await sleep(8000);
  return { __ccConvlistAt: window.__ccConvlistAt == null ? null : window.__ccConvlistAt, nowEpoch: Date.now(), timeOrigin: performance.timeOrigin };
})()`;

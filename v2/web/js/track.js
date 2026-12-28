// track.js — 本機使用計數的前端送出點（T-034 R8、D7）。首屏小模組：不 import 延後載入的面板。
// track(id)：送 POST /api/usage {ids:[id]}，fire-and-forget（回傳 undefined、吞掉所有錯誤、不提示）。
// 只記「功能入口」id（白名單在 core/usage.js 的 USAGE_IDS，原始碼斷言守在 v2/test/usage-track.test.js）；
// 入口是唯一記錄點：run() 依 cmd→id 對照表記，不經 run() 直接開 openXxx 的入口自己記，openXxx 本身不記。
// 送出重用 api.js 的 api.post（自動帶 x-cc-token）；用動態 import，這支在 node 測試裡可以不碰 DOM 直接載入。
let transport = (ids) => import('./api.js').then((m) => m.api.post('/api/usage', { ids }));

// 測試用：換掉送出函式（收到 ids 陣列，可回 Promise）
export function setTransport(fn) { transport = fn; }

export function track(id) {
  if (typeof id !== 'string' || !id) return;
  try {
    const p = transport([id]);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* 計數失敗不影響操作 */ }
}

// 升級遷移（T-038 O-15／R7）：把舊規則（7855689）下每包的有效開關凍結成明確布林。純函式，不 import 任何東西、不讀寫檔、不改輸入。
// 呼叫端（plugins.js 的 ensureTiers）傳 manifests＝[{id,tier}]，拿結果用 settings 的內部寫入函式一次寫入。
// 回傳：已遷移（pluginsTiered===true）→ null；全新安裝（pluginsTiered 未設，且 pluginBase 為 null／未設）→ { pluginsTiered:true, pluginBase:'full' }；
//       既有安裝 → { plugins, pluginsTiered:true }。可重複執行：寫入成功後再呼叫回 null。
// 與 plugins.js 的 LEGACY_DEFAULT_ON 同值（該檔有逐格比對的測試防漂移）
export const LEGACY_DEFAULT_ON = Object.freeze(['feedback']);

export function migrateTiers(settings, { manifests } = {}) {
  const se = settings && typeof settings === 'object' ? settings : {};
  if (se.pluginsTiered === true) return null;
  const base = se.pluginBase;
  if (se.pluginsTiered == null && (base === null || base === undefined)) return { pluginsTiered: true, pluginBase: 'full' };
  const cur = se.plugins && typeof se.plugins === 'object' && !Array.isArray(se.plugins) ? se.plugins : {};
  const plugins = { ...cur };
  for (const m of Array.isArray(manifests) ? manifests : []) {
    if (!m || typeof m.id !== 'string' || m.tier === 'core') continue;
    if (typeof cur[m.id] === 'boolean') continue; // 原本就是布林：原樣保留
    // 非布林：以舊規則的有效值取代。optional（舊 explicit）只認明確 true；其餘 pluginBase full 開、null 時 LEGACY_DEFAULT_ON 開
    plugins[m.id] = m.tier === 'optional' ? false : base === 'full' || (base == null && LEGACY_DEFAULT_ON.includes(m.id));
  }
  return { plugins, pluginsTiered: true };
}

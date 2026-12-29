// 前端的插件 registry（純邏輯，不碰 DOM；node 測試直接載入）。與 core/plugins.js 的 registry 同一套規則（registry.test.js 逐格比）。
// reg＝GET /api/plugins/registry 的 list（[{ id, tier?, explicit, contributes, agents? }]）；null＝還沒到。
// 還沒到時每一包都當 explicit（只認明確的 true，D11）：pluginBase:'full' 的 quota、remote 不會在開機那一刻閃出來；
// 其他沒開關過的插件等資料到了才照 pluginBase 出現。
// key＝'<包 id>' 或 '<包 id>.<入口 id>'（入口 id 寫在 manifest 的 contributes；資料到了之後沒宣告的入口一律當關）。
import { pluginFits, bgPick } from './agents-map.js';

const split = (key) => { const s = String(key); const i = s.indexOf('.'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };
const find = (reg, id) => (reg || []).find((m) => m.id === id) || null;
const declared = (m, item) => Object.values(m.contributes || {}).some((v) => Array.isArray(v) && v.includes(item));

// 舊 defaultOn 的推導來源（＝core/plugins.js 的 LEGACY_DEFAULT_ON；前端不能 import core，內嵌一份，registry.test／tier.test 逐格比對防漂移）
export const LEGACY_DEFAULT_ON = Object.freeze(['feedback']);
/** 插件本身的開關（＝core 的 switchOn）：① tier=core 一律開 ② explicit（optional）只認 === true ③ 明確布林優先 ④ pluginsTiered 設了時 recommended 開
 * ⑤ 其餘舊規則：pluginBase === 'full' 開；pluginBase 為 null 時 LEGACY_DEFAULT_ON 開。資料到了但沒有這包（或入口沒宣告）＝關 */
export function switchOf(reg, settings, key) {
  const [id, item] = split(key);
  const v = settings?.plugins?.[id];
  if (!reg) return v === true;
  const m = find(reg, id);
  if (!m || (item && !declared(m, item))) return false;
  if (m.tier === 'core') return true;
  if (m.explicit) return v === true;
  if (typeof v === 'boolean') return v;
  if (settings?.pluginsTiered === true && m.tier === 'recommended') return true;
  return settings?.pluginBase === 'full' || (settings?.pluginBase === null && LEGACY_DEFAULT_ON.includes(id));
}
/** 入口出不出現（＝core 的 registry.on／activeOn）：開關 && manifest 的 agents（info＝/api/agents，agent 為 null＝不看分頁）&& 入口有宣告 */
export function onOf(reg, info, settings, key, agent) {
  const [id, item] = split(key);
  if (reg && item) { const m = find(reg, id); if (!m || !declared(m, item)) return false; }
  return switchOf(reg, settings, id) && pluginFits(info, id, agent, settings);
}
/** 整個插件就是一項背景工作的入口（vibe、spec、需求問答）：onOf && 有 runner 做得到（bgPick；插件 id＝背景工作 id，#116） */
export function bgOf(reg, info, settings, key, agent) {
  return onOf(reg, info, settings, key, agent) && !!bgPick(info, settings, split(key)[0]);
}
/** 只看 manifest 的 agents、不看開關（＝原本的 pluginFitsAgent）；入口同樣要有宣告 */
export function fitsOf(reg, info, settings, key, agent) {
  const [id, item] = split(key);
  if (reg && item) { const m = find(reg, id); if (!m || !declared(m, item)) return false; }
  return pluginFits(info, id, agent, settings);
}

/** 設定頁插件分頁的三區分組：依 tier 分成 core／recommended／optional；null、非陣列回三組空陣列；
 * 沒有或不認得的 tier 一律落在 optional（和 registry 為 null 時一律當 explicit 的規則一致） */
export function tierGroups(list) {
  const g = { core: [], recommended: [], optional: [] };
  for (const p of Array.isArray(list) ? list : []) g[p?.tier === 'core' || p?.tier === 'recommended' ? p.tier : 'optional'].push(p);
  return g;
}

// 前端的插件 registry（純邏輯，不碰 DOM；node 測試直接載入）。與 core/plugins.js 的 registry 同一套規則（registry.test.js 逐格比）。
// reg＝GET /api/plugins/registry 的 list（[{ id, explicit, contributes, agents? }]）；null＝還沒到。
// 還沒到時每一包都當 explicit（只認明確的 true，D11）：pluginBase:'full' 的 quota、remote 不會在開機那一刻閃出來；
// 其他沒開關過的插件等資料到了才照 pluginBase 出現。
// key＝'<包 id>' 或 '<包 id>.<入口 id>'（入口 id 寫在 manifest 的 contributes；資料到了之後沒宣告的入口一律當關）。
import { pluginFits, bgPick } from './agents-map.js';

const split = (key) => { const s = String(key); const i = s.indexOf('.'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };
const find = (reg, id) => (reg || []).find((m) => m.id === id) || null;
const declared = (m, item) => Object.values(m.contributes || {}).some((v) => Array.isArray(v) && v.includes(item));

/** 插件本身的開關（＝core 的 switchOn）：explicit 只認 === true；其餘明確布林優先，沒有就看 pluginBase === 'full'。資料到了但沒有這包（或入口沒宣告）＝關 */
export function switchOf(reg, settings, key) {
  const [id, item] = split(key);
  const v = settings?.plugins?.[id];
  if (!reg) return v === true;
  const m = find(reg, id);
  if (!m || (item && !declared(m, item))) return false;
  return m.explicit ? v === true : typeof v === 'boolean' ? v : settings?.pluginBase === 'full';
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

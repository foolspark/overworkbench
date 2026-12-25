// 開分頁前的兩個判斷（spec T-002 R7、R8、AC1.3、AC1.4；docs/AI/agents.md「指令偵測與「開哪個 agent」」）：
// pickAgent／resumeAgent：這次要開哪個 agent（新對話＝選的或預設 agent；接續＝記錄的 agent），沒註冊或沒啟用時怎麼處理。
// launchable：這個 agent 現在能不能 spawn（有 requires 的 adapter 看 agents/detect.js 的偵測結果；claude 沒有 requires，不查）。
import fs from 'node:fs';
import * as registry from './index.js';
import { detector as defaultDetector } from './detect.js';

/** settings.agents[id].bin（沒設＝''）：偵測快取的 key 之一，所有呼叫偵測器的地方都用它。 */
export const binSetting = (se, id) => (se && se.agents && se.agents[id] && se.agents[id].bin) || '';
const labelOf = (ad, id) => (ad && ad.label) || id;

/**
 * 新對話開哪個 agent。requested：前端明確選的（WS start 的 m.agent）——沒註冊或沒啟用就拋可讀的錯（不偷偷改開別的 agent；
 * claude 也一樣要啟用，R13 拿掉了「預設 agent 免啟用」的例外）。沒給：defaultAgentOf(se)；一個都沒啟用時拋 NO_AGENT_TEXT。
 */
export function pickAgent(requested, se, { agents = registry } = {}) {
  if (requested) {
    const ad = agents.get(requested);
    if (!ad) throw new Error(`未知的 agent：${requested}`);
    if (!agents.isEnabled(se, requested)) throw new Error(`${labelOf(ad, requested)} 還沒啟用：到「設定 → Agent」打開`);
    return requested;
  }
  const id = agents.defaultAgentOf(se);
  if (!id) throw new Error(agents.NO_AGENT_TEXT);
  return id;
}

/**
 * 接續一筆對話開哪個 agent：那筆記錄自己的 agent（缺欄位＝LEGACY_AGENT，不是預設 agent——舊記錄只可能是 claude，AC9.3）。
 * 那個 agent 沒啟用就拋「<label> 未啟用」（不 spawn；已經開著的分頁照常跑，WS start 在這之前就接上了）。
 */
export function resumeAgent(conv, se, { agents = registry } = {}) {
  const id = (conv && conv.agent) || agents.LEGACY_AGENT, ad = agents.get(id);
  if (!ad) throw new Error(`未知的 agent：${id}`);
  if (!agents.isEnabled(se, id)) throw new Error(`${labelOf(ad, id)} 未啟用：到「設定 → Agent」打開後再接續這筆對話`);
  return id;
}

/**
 * → { agent, bin? , unavailable? }：可以 spawn 時帶偵測到的 bin（沒有 requires 的 adapter 不帶，launch 照舊自己找）；
 * 不行時 unavailable＝給人看的訊息（TermManager 開一個不 spawn 的分頁顯示它）。結果用偵測器的快取（啟動與手動重新檢查時才重查）。
 */
export async function launchable(id, se, { agents = registry, detector = defaultDetector, exists = fs.existsSync } = {}) {
  const ad = agents.get(id);
  if (!ad) throw new Error(`未知的 agent：${id}`);
  if (!ad.requires) return { agent: id };
  const settingBin = binSetting(se, id);
  let det = await detector.check(ad, { settingBin });
  // 快取說可用、但那支指令之後被移走了：重查一次，給可讀的原因，不讓 spawn 才失敗
  if (det.ok && det.bin && !exists(det.bin)) det = await detector.check(ad, { settingBin, refresh: true });
  return det.ok ? { agent: id, bin: det.bin } : { agent: id, unavailable: det.message };
}

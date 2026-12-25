// 首次啟動偵測（spec T-002 R13、D19、AC9.9；#117）：全新安裝（設定檔原本不存在）時查一次本機有哪些 agent，
// 找得到且版本合格的才啟用；defaultAgent／backgroundAgent＝依 ADAPTERS 順序第一個啟用的。一個都沒有＝全部關閉（零啟用是合法狀態）。
// 既有使用者（設定檔存在）不偵測；CC_NO_FIRST_RUN（測試與自檢）跳過偵測、當成既有使用者（AGENT_DEFAULTS：claude 啟用）。
// 之後 PATH 變動不偷偷改設定，使用者自己到「設定 → Agent」開關。細節見 docs/AI/agents-enable.md「露出開關、首次啟動偵測、安裝檔」。
import { detector as defaultDetector, probesBin } from './detect.js';

/** 要不要跑首次偵測：設定檔原本不存在、而且沒設 CC_NO_FIRST_RUN。 */
export const shouldDetect = ({ existed, env = process.env } = {}) => !existed && !env.CC_NO_FIRST_RUN;

/** 這個 adapter 能不能偵測（有 requires：codex／gemini；有 binReady：claude）。兩者都沒有的（測試註冊的）不偵測、不寫它的設定。 */
const detectable = (ad) => !!ad && (!!ad.requires || probesBin(ad));

/**
 * 偵測結果 → 設定 patch（純函式）。found：{ [id]: boolean }；ids：ADAPTERS 順序的 id。
 * 每個偵測過的 agent 都寫明確的 enabled（沒寫的 claude 會被 normalize 補成 true）；一個都沒有時不動 defaultAgent／backgroundAgent
 * （defaultAgentOf／pickRunner 會因為沒有啟用的而回 null）。
 * @returns {{ agents: Record<string, { enabled: boolean }>, defaultAgent?: string, backgroundAgent?: string }}
 */
export function firstRunPatch(found, ids) {
  const agents = {};
  for (const id of ids) if (Object.hasOwn(found || {}, id)) agents[id] = { enabled: found[id] === true };
  const first = ids.find((id) => agents[id]?.enabled);
  return first ? { agents, defaultAgent: first, backgroundAgent: first } : { agents };
}

/** 把 patch 套進 settings.update 的草稿（agents 逐 id 合併，其他欄位不動）。 */
export function applyFirstRun(d, patch) {
  for (const [id, a] of Object.entries(patch.agents)) d.agents[id] = { ...d.agents[id], ...a };
  if (patch.defaultAgent) d.defaultAgent = patch.defaultAgent;
  if (patch.backgroundAgent) d.backgroundAgent = patch.backgroundAgent;
  return d;
}

/**
 * 平行偵測每個可偵測的 adapter（detector.probe：claude 找指令＋--version、codex／gemini 含最低版本）；出錯一律算沒有。
 * @returns {Promise<{ found: Record<string, boolean> }>}
 */
export async function detectAgents(list, { detector = defaultDetector } = {}) {
  const ads = list.filter(detectable);
  const rs = await Promise.all(ads.map((ad) => detector.probe(ad).catch(() => null)));
  const found = {};
  ads.forEach((ad, i) => { found[ad.id] = !!rs[i]?.ok; });
  return { found };
}

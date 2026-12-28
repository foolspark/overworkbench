// c 類功能的 agent 閘門（#80，spec R5／D13）：插件 manifest、內建／自訂動作可帶 agents:[…] 宣告只適用哪些 agent（沒寫＝全部）。
// 請求用 header 宣告「目前分頁的 agent」；沒帶就不做 agent 判斷（全域面板、背景呼叫、改動前的前端都不帶，行為與以前相同）。
// 這只是能力閘門、不是安全邊界：header 是前端自己報的，安全仍靠前面的 token 與遠端閘門。前端同一條規則在 web/js/agents-map.js。
export const AGENT_HEADER = 'x-cc-agent';
// settings.js 的 agents／pinsByAgent 鍵也用這條（#79）。物件原型上的名稱（constructor 等）不收：拿去查表會查到原型而不是 undefined（#90）
const PROTO_NAMES = Object.getOwnPropertyNames(Object.prototype).join('|');
export const AGENT_ID_RE = new RegExp(`^(?!(?:${PROTO_NAMES})$)[a-z][a-z0-9-]{0,30}$`);

/** 請求宣告的分頁 agent；沒帶或格式不合法 → null（＝不判斷）。不查 registry：不認得的 id 照樣會被 agents 清單擋下。 */
export function agentOf(req) {
  const v = typeof req?.get === 'function' ? req.get(AGENT_HEADER) : req?.headers?.[AGENT_HEADER];
  return typeof v === 'string' && AGENT_ID_RE.test(v) ? v : null;
}

/** decl.agents 不是非空陣列＝適用所有 agent；agent 為 null＝不判斷。與 web/js/agents-map.js 的 agentFits 同一條規則（測試有守）。 */
export const agentFits = (decl, agent) => !agent || !Array.isArray(decl?.agents) || !decl.agents.length || decl.agents.includes(agent);

/** 不支援這個 agent 時的統一回應（前端當成讀取失敗，自然不顯示）。 */
export const unsupported = (name, agent) => ({ ok: false, unsupported: true, error: `「${name}」不支援這個分頁的 agent（${agent}）` });

// ── 宣告的 agent 至少一個已啟用（R13、D20）──────────────────────────────────────────────
/** 這個 agent 在設定裡有沒有啟用：只認 agents[id].enabled === true（hasOwn，原型上的名稱不算）。不查 registry。se 缺 agents＝沒有啟用的（fail-closed）。 */
export const isEnabled = (se, id) => !!(se && se.agents && typeof id === 'string' && Object.hasOwn(se.agents, id) && se.agents[id]?.enabled === true);
const declared = (decl) => Array.isArray(decl?.agents) && decl.agents.length > 0;
/**
 * c 類入口（manifest、FEATURES、動作）在這裡能不能用（D20）：沒宣告 agents＝真；宣告了＝清單上至少一個已啟用，且（有 agent 時）agent 在清單上。
 * 沒帶 header（agent 為 null：設定頁、全域面板）也要過「至少一個已啟用」——claude 關掉時 claude 專屬的 API 不能因為沒帶 header 就跑。
 * 前端 web/js/agents-map.js 的 declOn 同一條規則（agent-gate.test.js 逐格比）。
 */
export const declOn = (decl, agent, se) => agentFits(decl, agent) && (!declared(decl) || decl.agents.some((id) => isEnabled(se, id)));
/** declOn 不成立時的回應（null＝放行）：agent 不在清單上＝unsupported(name, agent)；清單上沒有啟用的＝「需要啟用」。 */
export function declGate(decl, agent, se, name) {
  if (declOn(decl, agent, se)) return null;
  if (!agentFits(decl, agent)) return unsupported(name, agent);
  return needsEnabled(name, decl.agents);
}
/** 宣告的 agent 一個都沒啟用時的統一回應（D20；declGate、/api/models、quota 第二層、插件開關共用）。ids＝需要的 agent id */
export const needsEnabled = (name, ids) => ({ ok: false, unsupported: true, error: `「${name}」需要先在「設定 → Agent」啟用：${ids.join('／')}` });

// 不屬於任何插件的 c 類入口（#86，spec R5）：與 manifest 同一個 agents 欄位。前端從 GET /api/agents 的 features 拿到同一份（store.js 的 featureOn）。
// account＝設定 → 帳號（claude 的 /login 與長效 token，/api/agents/claude/account/*；舊 /api/account/* 是別名）；marketplace＝設定 → 插件裡的 Claude 端安裝／移除／更新與「其他 Claude Code 插件」
// （代跑 claude plugin …，/api/plugins/claude、/api/plugins/external）。插件本身的 App 端開關不在此列（#80：不看分頁 agent）。
export const FEATURES = Object.freeze({
  account: Object.freeze({ name: '帳號', agents: Object.freeze(['claude']) }),
  marketplace: Object.freeze({ name: 'Claude Code 插件安裝', agents: Object.freeze(['claude']) }),
});
/**
 * 掛在路由前（與 apiGate 同一條規則，D20）：請求宣告的分頁 agent 不在 FEATURES[id].agents 上，或清單上沒有已啟用的 agent → 回 unsupported。
 * getSettings 必填（() => settings.get()）：沒有設定就不知道 claude 開了沒，不能放行。
 */
export const featureGate = (id, getSettings) => {
  if (typeof getSettings !== 'function') throw new Error(`featureGate(${id})：getSettings 必填`);
  return async (req, res, next) => {
    const f = FEATURES[id], no = declGate(f, agentOf(req), await getSettings(), f.name);
    return no ? res.json(no) : next();
  };
};

// Agent registry（spec T-002）：工作台能在 PTY 裡託管的終端 AI 程式。其他程式只經這裡認識 agent。
// 新增 agent＝在 agents/<id>/ 寫一個 adapter，加進 ADAPTERS（形狀見 docs/AI/agents.md「registry 與 adapter」）。
import claude from './claude/index.js';
import codex from './codex/index.js';
import gemini from './gemini/index.js';

// 「claude」寫死的三種意思分開（spec T-002 R13、D17；docs/AI/agents-enable.md「'claude' 的三種意思」）：
// LEGACY_AGENT＝記錄、終端、請求「缺 agent 欄位」時的退路（#78 之前只有 claude），永遠是 'claude'，不跟著設定走；
// 「沒指定時用誰」一律 defaultAgentOf(se)；「這是不是 claude」直接比 'claude'。
export const LEGACY_AGENT = 'claude';
const ADAPTERS = [claude, codex, gemini];
const byId = new Map(ADAPTERS.map((a) => [a.id, a]));

// 形狀檢查（#90）：id／caps／launch 必填，store／tui／catalog／badge／home／runner／auth／live 選填（呼叫端對選填成員一律保守，例 ad?.store、ad?.caps?.skillsDir）。
// 不合格的 adapter 在載入／註冊當下就拋錯，不要等到某個 API 才炸
import { AGENT_ID_RE, isEnabled } from './gate.js';
const OPTIONAL = ['store', 'tui', 'catalog', 'badge', 'home', 'runner', 'auth', 'live'];
function checkShape(a) {
  const id = a && typeof a === 'object' ? a.id : undefined;
  const bad = (why) => new Error(`agent adapter 形狀不對（${typeof id === 'string' ? id : '?'}）：${why}`);
  if (typeof id !== 'string' || !AGENT_ID_RE.test(id)) throw bad('id 必填，且要符合 AGENT_ID_RE');
  if (!a.caps || typeof a.caps !== 'object') throw bad('caps 必填（物件）');
  if (typeof a.launch !== 'function') throw bad('launch 必填（函式）');
  for (const k of OPTIONAL) if (a[k] != null && typeof a[k] !== 'object') throw bad(`${k} 選填，有給就要是物件`);
}
for (const a of ADAPTERS) checkShape(a);
if (byId.size !== ADAPTERS.length) throw new Error('ADAPTERS 裡有重複的 agent id');

/**
 * 執行期註冊一個 adapter（先檢查形狀、id 不可重複），回傳取消註冊的函式。
 * 正式的 agent 一律寫進上面的 ADAPTERS；這個入口給測試掛假 agent（用完呼叫回傳的函式拿掉）。
 * 注意：actions.js 的目錄動作與 server 的存檔監看在載入／啟動當下就取好，之後才註冊的 adapter 不會補上那兩樣。
 */
export function register(a) {
  checkShape(a);
  if (byId.has(a.id)) throw new Error(`agent 已註冊：${a.id}`);
  ADAPTERS.push(a); byId.set(a.id, a);
  return () => { if (byId.get(a.id) !== a) return; byId.delete(a.id); ADAPTERS.splice(ADAPTERS.indexOf(a), 1); };
}

/** 不認得的 id（含省略）回 null（呼叫端決定怎麼報錯）。沒有預設參數：要 claude 就寫 get('claude')，缺欄位的記錄寫 get(c.agent || LEGACY_AGENT)。 */
export function get(id) { return (typeof id === 'string' && byId.get(id)) || null; }
export function has(id) { return byId.has(id); }
/** 所有已註冊的 adapter（註冊順序；「已啟用」的篩選之後由設定決定）。 */
export function list() { return [...ADAPTERS]; }

// ── 啟用規則（R13：claude 也受 settings.agents.claude.enabled 控制）─────────────────────────────
// se＝settings（normalize 過的或測試的部分物件）；adapters 可注入（測試），預設＝已註冊的全部（ADAPTERS 順序）。
/** 這個 agent 在設定裡有沒有啟用（定義在 gate.js：declOn 也用它，gate.js 不能反過來 import 這裡）。 */
export { isEnabled };
/** 已註冊且啟用的 agent id，ADAPTERS 順序（設定裡有、但沒有 adapter 的 id 不算）。 */
export const enabledIds = (se, adapters = ADAPTERS) => adapters.map((a) => a.id).filter((id) => isEnabled(se, id));
/**
 * 預設 agent＝「沒指定時用誰」：settings.defaultAgent（已註冊且啟用）→ 第一個啟用的（ADAPTERS 順序）→ null（一個都沒啟用，合法狀態）。
 * 用在 pickAgent 的退路、allActions 沒帶 header、GET /api/agents 的 default；前端 agents-map.js 的 defaultAgentOf 同一條規則（測試逐格比）。
 * 缺 agent 欄位的記錄不要用它（那是 LEGACY_AGENT）。
 */
export function defaultAgentOf(se, adapters = ADAPTERS) {
  const on = enabledIds(se, adapters), d = se && se.defaultAgent;
  return on.includes(d) ? d : on[0] ?? null;
}
export const NO_AGENT_TEXT = '還沒有啟用任何 agent：到「設定 → Agent」打開一個'; // 前端 agents-map.js 有同一句（測試守）
export const LAST_AGENT_TEXT = '至少要啟用一個 agent';
// 指向「某個 agent」的設定鍵：關掉它指的 agent 時同一次存檔移到第一個仍啟用的（D18；backgroundAgent 是 #116）
const AGENT_POINTERS = ['defaultAgent', 'backgroundAgent'];
/**
 * POST /api/settings 的不變式（D18；不放 normalizeSettings：零啟用要能表示、舊版 App 寫回的檔不在讀取時被改值）。
 * before＝存檔前、after＝已套用 patch 的設定（就地改 after 的 AGENT_POINTERS）。
 * 回傳 null＝可以存；字串＝拒絕的原因（呼叫端不存檔）。只拒絕「本來有啟用的、這次變成一個都沒有」：已經是零啟用時存別的設定照常。
 * 只移「這次被關掉的」那個 agent 的指標；本來就指到沒啟用 agent 的 defaultAgent 不在這裡修（pickAgent 會退到下一順位）。
 */
export function settleAgentSwitch(before, after, adapters = ADAPTERS) {
  const was = enabledIds(before, adapters), now = enabledIds(after, adapters);
  if (was.length && !now.length) return LAST_AGENT_TEXT;
  for (const k of AGENT_POINTERS) if (was.includes(after[k]) && !now.includes(after[k])) after[k] = now[0];
  return null;
}

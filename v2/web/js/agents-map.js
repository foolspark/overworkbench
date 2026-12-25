// agents-map.js — 依「目前分頁的 agent」決定入口要不要出現（#80，spec R5／D13）的純邏輯：不碰 DOM、不 import 其他模組，
// node 測試直接 import（v2/test/agent-gate.test.js）。狀態與接線在 store.js（agentCan、plug）。

// decl.agents 不是非空陣列＝適用所有 agent；agent 沒給＝不判斷。與 core/agents/gate.js 的 agentFits 同一條規則，改了要同步（測試有守）
export const agentFits = (decl, agent) => !agent || !Array.isArray(decl?.agents) || !decl.agents.length || decl.agents.includes(agent);

// info＝GET /api/agents 的 { default, list:[{ id, caps }], plugins:{ <插件 id>: [agent…] } }。
// cap 是 caps 裡的路徑（'model'、'lifecycle.archive'）：值為 true 或非 'none' 的非空字串才算能；false、'none'、查不到（不認得的 agent 或欄位）一律不能。
export function agentCan(info, agent, cap) {
  const a = (info?.list || []).find((x) => x && x.id === agent);
  let v = a ? a.caps : undefined;
  for (const k of String(cap || '').split('.')) v = v && typeof v === 'object' ? v[k] : undefined;
  return v === true || (typeof v === 'string' && v !== '' && v !== 'none');
}

// ── 宣告的 agent 至少一個已啟用（R13、D20；與 core/agents/gate.js 的 declOn 同一條規則，agent-gate.test.js 逐格比）──
// 例外只有一個：settings.agents 還不是物件（/api/settings 還沒回）＝當作只有 claude 啟用（與改動前相同，開機那一刻 claude 專屬入口不閃掉）；
// 伺服器那邊沒有設定一律不放行。
const enabledIn = (settings, id) => {
  const ag = settings && settings.agents && typeof settings.agents === 'object' ? settings.agents : { [LEGACY_AGENT]: { enabled: true } };
  return typeof id === 'string' && Object.hasOwn(ag, id) && ag[id]?.enabled === true;
};
const declared = (decl) => Array.isArray(decl?.agents) && decl.agents.length > 0;
/** c 類入口能不能用：沒宣告 agents＝真；宣告了＝清單上至少一個已啟用，且（有 agent 時）agent 在清單上。沒給 agent（設定頁、全域面板）也要過「至少一個已啟用」 */
export const declOn = (decl, agent, settings) => agentFits(decl, agent) && (!declared(decl) || decl.agents.some((id) => enabledIn(settings, id)));
/** 設定 → 插件的旁註：宣告了 agents 但一個都沒啟用 → 「需要啟用 <名稱>」（多個用「或」）；其他情況回 ''（開關照常） */
export const needsAgentText = (info, decl, settings) => (declared(decl) && !declOn(decl, null, settings) ? `需要啟用 ${decl.agents.map((id) => agentLabel(info, id)).join('或')}` : '');

// 插件在這個 agent 的分頁算不算開：先看插件本身的開關（on），再看 manifest 的 agents（info.plugins 只列有宣告的插件）＋宣告的 agent 有沒有啟用（settings，D20）
export const pluginFits = (info, id, agent, settings) => declOn({ agents: info?.plugins?.[id] }, agent, settings);
// 不屬於插件的 c 類入口（#86：設定 → 帳號）在這個 agent 的分頁出不出現：info.features 只列有宣告的入口（core/agents/gate.js 的 FEATURES）
export const featureFits = (info, id, agent, settings) => declOn({ agents: info?.features?.[id] }, agent, settings);

// 設定 → 動作的分組（#90）：內建／Skills 照目前分頁 agent 的清單（list：/api/actions 的、已過濾）；「我的動作」一律列全部自訂動作
// （custom：/api/actions 回的 custom，不依 agent 過濾），否則標了 agents:[…] 的動作在別的 agent 的分頁就無法編輯或刪除。
// 不在 list 裡的自訂動作標 other:true（不適用目前的 agent：釘選是每個 agent 一份，這頁只寫目前 agent 那份，所以不能在這裡釘）。
// custom 拿不到（舊 server、讀取失敗）時退回 list 裡的自訂動作（與改動前相同）。順序：各組照來源順序。
export function actionEditorGroups(list, custom) {
  const groups = { 我的動作: [], 內建: [], Skills: [] };
  const mine = [];
  for (const a of list || []) (a.skill ? groups.Skills : a.builtin ? groups.內建 : mine).push(a);
  if (!Array.isArray(custom)) groups.我的動作 = mine;
  else {
    const here = new Map(mine.map((a) => [a.id, a]));
    groups.我的動作 = custom.map((a) => here.get(a.id) || { ...a, user: true, other: true });
  }
  return groups;
}

// ── 預設 agent 與 LEGACY_AGENT（R13、D17；與 core/agents/index.js 同一套規則，agent-default.test.js 逐格比）──────────
// LEGACY_AGENT：記錄、終端缺 agent 欄位時的退路（舊清單快取、舊 server 只有 claude），永遠是 'claude'，不跟著預設 agent 走。
export const LEGACY_AGENT = 'claude';
export const NO_AGENT_TEXT = '還沒有啟用任何 agent：到「設定 → Agent」打開一個'; // 與 core/agents/index.js 同一句
// 還沒載入（info.list 空＝/api/agents 還沒回或失敗；settings.agents 不是物件＝/api/settings 還沒回）：當作只有 claude（與改動前相同）
const loaded = (info, settings) => !!info?.list?.length && !!settings?.agents && typeof settings.agents === 'object';
// 新對話可以開的 agent（#81）：已註冊（info.list 裡有）且 settings.agents[id].enabled，info.list 順序（＝伺服器 ADAPTERS 順序）。
// 一個都沒啟用回 []（R13：不再退回 claude）
export function enabledAgents(info, settings) {
  if (!loaded(info, settings)) return [LEGACY_AGENT];
  return info.list.map((a) => a.id).filter((id) => Object.hasOwn(settings.agents, id) && settings.agents[id]?.enabled === true);
}
// 預設 agent＝「沒指定時用誰」：settings.defaultAgent（有啟用）→ 第一個啟用的 → null（一個都沒啟用）。curAgent()、新對話框預設選誰、送不送 agent 都用它
export function defaultAgentOf(info, settings) {
  const on = enabledAgents(info, settings), d = settings?.defaultAgent;
  return on.includes(d) ? d : on[0] ?? null;
}
// 舊名（#81）：新對話框預設選哪個＝預設 agent
export const newConvAgent = defaultAgentOf;
// 載入完成、一個 agent 都沒啟用：新對話的入口改成「到設定 → Agent」（R13 零啟用）
export const noAgentEnabled = (info, settings) => loaded(info, settings) && !enabledAgents(info, settings).length;
// 動作清單要預先載入哪些 agent（#92，store.js 的 preloadActions）：已啟用、不是目前分頁的（那份由 loadActions 抓）、快取裡還沒有的。
// 只啟用一個 agent（或 info 還沒載入：enabledAgents 只有預設 agent）而它就是目前的 → []，不多發請求
export const preloadTargets = (info, settings, cur, have = () => false) => enabledAgents(info, settings).filter((id) => id !== cur && !have(id));
// 給人看的名稱（adapter 的 label；沒有就用 id）
export const agentLabel = (info, id) => (info?.list || []).find((a) => a.id === id)?.label || id;
// 插件卡「適用」一行：agents 非空＝列出清單；空或沒寫＝通用；通用但帶 Claude 端（skill／hook）時註明那一半只在 Claude Code 有作用
export const agentScopeText = (info, decl) => (declared(decl) ? `適用：${decl.agents.map((id) => agentLabel(info, id)).join('、')}`
  : decl?.claude ? '適用：所有 agent（Claude 端的 skill／hook 只在 Claude Code 有作用）' : '適用：所有 agent');

// ── 背景工作由誰跑（#116，spec R14／D22；與 core/bgjobs.js 的 bgFits／pickRunner 同一條規則，bg-pick.test.js 逐格比）──────────
// info.list[i].runner＝該 agent runner 的 supports（沒有＝沒有 runner），info.bgJobs＝{ 背景工作 id: needs }。
export const BG_UNSUPPORTED_TEXT = '沒有已啟用的 agent 做得到這項背景工作：到「設定 → Agent」打開一個做得到的'; // 與 core/bgjobs.js 同一句
const NEED_KEY = { text: 'text', web: 'web', 'repo-write': 'repoWrite', 'claude-session': 'claudeSession', schema: 'schema', readonly: 'readonly', stream: 'stream', system: 'system' };
export const bgFits = (needs, supports) => !!supports && typeof supports === 'object' && needs.every((n) => { const v = supports[NEED_KEY[n]]; return v === true || (typeof v === 'string' && v !== ''); });
const runnerOf = (info, id) => (info?.list || []).find((a) => a && a.id === id)?.runner || null;
// 背景工作可以跑的 agent（已啟用且有 runner），info.list 順序。設定頁「背景工作 → 執行」的選項
export const bgAgents = (info, settings) => enabledAgents(info, settings).filter((id) => runnerOf(info, id));
// 有效背景 agent（D22）：bgAgents 裡 backgroundAgent → 預設 agent → 第一個 → null。設定頁「執行」下拉顯示它（不是某項工作實際的執行者）
export function bgAgentOf(info, settings) {
  const on = bgAgents(info, settings), d = defaultAgentOf(info, settings), b = settings?.backgroundAgent;
  return on.includes(b) ? b : on.includes(d) ? d : on[0] ?? null;
}
// 交叉審查的第二家候選（T-014 R1）：已啟用、有 runner、做得到需求規格（bgJobs.spec 的 needs），扣掉主 AI；沒有候選＝表單不出現交叉審查欄
export const crossCandidates = (info, settings, primary) => {
  const needs = info?.bgJobs?.spec;
  if (!Array.isArray(needs)) return [];
  return bgAgents(info, settings).filter((id) => id !== primary && bgFits(needs, runnerOf(info, id)));
};
// 交叉審查的第二家預設（T-014 R2、D8）：上次選的那家還在候選裡就帶它，不然帶候選第一家
export const defaultCrossAgent = (prefs, candidates) => (candidates.includes(prefs?.crossAgent) ? prefs.crossAgent : candidates[0] ?? null);
/**
 * → { agent, from, note } | null（沒有做得到的＝入口隱藏）。還沒載入（或舊 server 沒有 bgJobs）＝當作只有 claude、什麼都做得到（與改動前相同）。
 * 不認得的工作 id → null。
 */
export function bgPick(info, settings, jobId) {
  if (!loaded(info, settings) || !info.bgJobs || typeof info.bgJobs !== 'object') return { agent: LEGACY_AGENT, from: null, note: null };
  const needs = Object.hasOwn(info.bgJobs, jobId) ? info.bgJobs[jobId] : null;
  if (!Array.isArray(needs)) return null;
  const on = bgAgents(info, settings), pref = bgAgentOf(info, settings);
  if (!pref) return null;
  const can = (id) => bgFits(needs, runnerOf(info, id));
  const agent = can(pref) ? pref : on.find(can);
  if (!agent) return null;
  const from = agent !== pref && needs[0] !== 'claude-session' ? pref : null;
  return { agent, from, note: from ? `由 ${agentLabel(info, agent)} 執行（${agentLabel(info, from)} 不支援這項）` : null };
}
// 設定頁「背景工作」下方那一行（spec 附錄 C、D22）：選的 agent 做不到、改由別人跑（moved：[工作名, 改由的 agent]）或沒人做得到（none）的工作。
// 萃取知識換人不算（claude-session 本來就只屬於 claude，與 bgPick 的 note 同一條）
export const BG_JOB_LABEL = { title: 'AI 命名', enrich: '補關鍵字', feedback: '意見回報整理', vibe: '需求簡報', visualize: '視覺化 html', aitheme: 'AI 配色', reorganize: '整理 commit', harvest: '萃取知識', spec: '需求規格', grill: '需求問答', triage: '工作台盤點' };
export function bgGaps(info, settings) {
  const moved = [], none = [];
  for (const id of Object.keys(info?.bgJobs || {})) {
    const p = bgPick(info, settings, id), name = BG_JOB_LABEL[id] || id;
    if (!p) none.push(name); else if (p.from) moved.push([name, p.agent]);
  }
  return { moved, none };
}
// 終端結束訊息（#92，spec R6：終端畫不了 SVG，用 agent 的全名）；agent 沒給＝LEGACY_AGENT
export const exitNotice = (info, agent, code) => `[${agentLabel(info, agent || LEGACY_AGENT)} 已結束 code=${code}]　關閉分頁，或從側欄再開一次即可接續`;

// ── 不能接續的對話（#87，spec Q10）──────────────────────────────────────────────
// store 在記錄上標 resumable:false（gemini：沒有可接續的內容，gemini 的 --resume 不認它）→ 側欄灰掉、點了不開新分頁，只說明原因。
// 沒有這個欄位（claude、codex、舊 server）＝可以接續。已經開著的分頁照常切過去（呼叫端先看 tabOf，這裡不管）。
export const resumeBlocked = (c) => !!c && c.resumable === false;
export const resumeBlockedText = (info, c) => `${agentLabel(info, c?.agent || LEGACY_AGENT)} 的這筆對話還沒有可接續的內容，無法開啟（沒有內容的 session 結束後會被它自己刪掉）`;

// ── agent 徽章（#82，spec R6／D6；#92 改規則）──────────────────────────────────────
// 分頁、側欄對話列、資訊欄標題要畫哪個徽章：→ { icon, color, label } | null。
// 畫的條件（#92）：啟用兩個以上 agent，或這一列的 agent 不是唯一啟用的那個——停用 codex 後還開著的 codex 分頁、側欄的 codex 列照樣看得出來。
// 只啟用 claude、這一列也是 claude 時一律 null＝畫面與沒有徽章時逐字相同。
// agent 沒給（舊記錄、舊 server）＝LEGACY_AGENT；不認得、沒宣告 badge、info 還沒載入回 null。
// color 會寫進 style 的 --agent-color：只收 #RRGGBB，其他一律不畫；label 沒給退回 id（放 title 提示）。
const BADGE_COLOR = /^#[0-9A-Fa-f]{6}$/;
export function badgeFor(info, settings, agent) {
  const id = agent || LEGACY_AGENT;
  const on = enabledAgents(info, settings);
  if (on.length === 1 && on[0] === id) return null;
  const b = (info?.list || []).find((a) => a && a.id === id)?.badge;
  if (!b || typeof b.icon !== 'string' || !b.icon || typeof b.color !== 'string' || !BADGE_COLOR.test(b.color)) return null;
  return { icon: b.icon, color: b.color, label: typeof b.label === 'string' && b.label ? b.label : id };
}
// badgeFor 的結果只取決於啟用的 agent 集合（與 info）：app.js 存設定後在這個值變了才補重畫分頁與資訊欄（只用 claude 時存設定不多畫）
export const badgeKey = (info, settings) => [...enabledAgents(info, settings)].sort().join(',');

// ── Agent 頁的開關（#117，spec R13、D18）──────────────────────────────────────────────
// 「這是最後一個啟用的」：開關停用並旁註 LAST_AGENT_HINT（伺服器的 settleAgentSwitch 同樣會拒絕，這裡只是不讓使用者按到才知道）
export const isLastEnabled = (info, settings, id) => { if (!loaded(info, settings)) return false; const on = enabledAgents(info, settings); return on.length === 1 && on[0] === id; };
export const LAST_AGENT_HINT = '至少要啟用一個 agent：先打開另一個，才能關掉這個。';
// 安裝方式（找不到指令時顯示；platform＝伺服器所在那台的 process.platform，agent 是在那台跑）。來源：Claude Code 官方安裝文件、spec 附錄 C 的 codex／gemini README；
// 改了要同步 tools/install.ps1 的 $Agents（Windows）。正式版面與升級指令是 #120
export function installCmds(id, platform) {
  const win = platform === 'win32', mac = platform === 'darwin';
  if (id === 'claude') return [win ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash', ...(mac ? ['brew install --cask claude-code'] : []), 'npm install -g @anthropic-ai/claude-code'];
  if (id === 'codex') return [win ? 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', 'npm install -g @openai/codex', ...(mac ? ['brew install --cask codex'] : [])];
  if (id === 'gemini') return ['npm install -g @google/gemini-cli', ...(mac ? ['brew install gemini-cli'] : [])];
  return [];
}

// ── 模型清單（#130）──
// 新對話框與 Agent 頁「對話模型」的選項：claude＝S.models（/api/models，與 /model 同源）；有清單的 agent（codex）＝S.agentModels[id]
// （/api/agents/models）；拿不到或沒有清單來源（gemini，D10）＝只有 CLI 預設。'default' 一律排第一、名稱一律「CLI 預設」。
// claude：照改動前的對照（'default' 那一項改名「CLI 預設」、說明照留，不另外補，與 Agent 頁的 claudeModelOpts 一致）；
// 其他 agent：'default'（CLI 預設）補在最前。
// st＝{ models, agentModels }（前端傳 S）。回傳 [{ value, name, desc?, efforts? }]
export const DEFAULT_MODEL = Object.freeze({ value: 'default', name: 'CLI 預設' });
export function modelOptions(id, st) {
  const src = id === 'claude' ? st?.models : st?.agentModels?.[id];
  const list = (Array.isArray(src) ? src : []).filter((m) => m && typeof m.value === 'string' && m.value)
    .map((m) => (m.value === 'default' ? { ...m, name: DEFAULT_MODEL.name } : m));
  return id === 'claude' || list.some((m) => m.value === 'default') ? list : [{ ...DEFAULT_MODEL }, ...list];
}

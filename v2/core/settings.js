// 設定與狀態的 schema 單一來源（預設值＋驗證＋夾範圍），讀寫共用同一個 normalize。
// settings＝使用者偏好；state＝App 運作狀態。分兩檔，避免頻繁的狀態寫入波及設定。
import path from 'node:path';
import { Store } from './store.js';
import { SETTINGS_FILE, STATE_FILE } from './paths.js';
import { THEMES, MAX_CUSTOM, normalizeCustomTheme, PACK_THEME_RE } from './themes.js';
import { AGENT_ID_RE } from './agents/gate.js';

const num = (v, d, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
const str = (v, d, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const MODEL_RE = /^[a-z][\w.\-]*(\[1m\])?$/i;
const model = (v, d) => (typeof v === 'string' && (v === 'default' || (MODEL_RE.test(v) && v.length <= 64)) ? v : d);
export const EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
// claude 自動壓縮的觸發點（CC-74，token 數）：0＝關閉（不帶變數，照 claude 自己的設定）；其餘夾在 claude 收的視窗 10 萬～100 萬換算出的範圍（換算見 agents/claude/launch.js 的 compactEnv）
export const AUTO_COMPACT = { def: 200000, min: 67000, max: 967000 };
const autoCompactAt = (v, d) => (v === 0 ? 0 : num(v, d, AUTO_COMPACT.min, AUTO_COMPACT.max));

export function normalizeSettings(s) {
  s = s && typeof s === 'object' ? s : {};
  const customThemes = (Array.isArray(s.customThemes) ? s.customThemes : []).map(normalizeCustomTheme).filter(Boolean)
    .filter((t, i, a) => a.findIndex((x) => x.id === t.id) === i).slice(0, MAX_CUSTOM);
  return {
    version: 1,
    theme: typeof s.theme === 'string' && PACK_THEME_RE.test(s.theme) ? s.theme : oneOf(s.theme, [...THEMES.map((t) => t.key), ...customThemes.map((t) => t.id)], 'dark'), // 內建模板 key、自訂模板 id，或使用者包配色（pack-<包 id>-<原 id>，T-011 D13）
    customThemes,
    uiScale: num(s.uiScale, 100, 80, 150),
    fontScale: num(s.fontScale, 100, 80, 160),
    termFont: str(s.termFont, 'Cascadia Code, Consolas, monospace', 120),
    termFontSize: num(s.termFontSize, 13, 8, 28),
    termScrollback: num(s.termScrollback, 5000, 100, 100000),
    termCursorBlink: bool(s.termCursorBlink, true),
    defaultAgent: agentId(s.defaultAgent, 'claude'),     // 新對話預設的 agent（#79 只存；新對話框選 agent 是 #81）
    backgroundAgent: agentId(s.backgroundAgent, 'claude'), // 背景工作由哪個 agent 跑（R14／D22；實際挑選與退路在 core/bgjobs.js 的 pickRunner）
    agents: normalizeAgents(s),                          // 每個 agent 的設定 { [id]: { model, effort, enabled, toolModel, fastModel, bin?, autoCompactAt（只有 claude） } }；取代舊的 newConvModel／newConvEffort（#79）、toolModel（#116）
    defaultCwd: str(s.defaultCwd, 'last', 400),          // 'home' | 'last' | 絕對路徑
    openMode: oneOf(s.openMode, ['single', 'double'], 'single'),
    projectSort: oneOf(s.projectSort, ['talk', 'updated', 'name'], 'talk'), // 側欄專案順序：最後對話／最後更新（檔案修改）／名稱；專案內的對話一律依最後對話
    confirmQuitBusy: bool(s.confirmQuitBusy, true),     // 關閉 App 時若有進行中的本機對話先確認（#68）；對話框勾「不再提醒」會設成 false
    confirmDelete: bool(s.confirmDelete ?? s.confirmTrash, true), // 刪除（送進資源回收筒／垃圾桶）前確認；confirmTrash 為改名前的舊鍵
    contextWindow: num(s.contextWindow, 200000, 1000, 2000000),
    modelShown: modelShownOf(s.modelShown),             // claude 模型選單要顯示哪些（#127）：null＝預設（只顯示 alias）；{ 模型 ID: boolean }＝表態過的
    inspector: bool(s.inspector, true),
    sessionInfo: bool(s.sessionInfo, true),              // 資訊欄的「SESSION」分類（模型／session 名稱／session ID）；false＝整段不顯示
    codexLive: bool(s.codexLive, false),                 // codex 即時狀態（連本機 codex app-server daemon）；只有明確 true 才連（daemon 的 originator 風險，docs/AI/livestatus.md）
    tabColorFill: bool(s.tabColorFill, true),            // 分頁顏色插件：分頁底色帶 /color 的顏色；false＝只有上框色條
    tabAutoWidth: bool(s.tabAutoWidth, false),          // 分頁平分分頁欄寬度（越多越窄）；關閉時用手動拖拉的固定寬度
    archiveAfterClear: bool(s.archiveAfterClear, true),  // /clear 後把被清空的舊對話自動歸檔
    autoTitle: bool(s.autoTitle, true),                  // 新對話第一回合後自動 AI 命名（背景呼叫，只對沒有原生改名的 agent）；false＝只能手動 AI 命名
    updateCheck: bool(s.updateCheck, true),              // 自動檢查更新（啟動時與每 5 分鐘）；關閉後仍可手動檢查
    editBeforeSend: bool(s.editBeforeSend, true),        // 接續選項／交給 Claude 送出前先跳輸入框微調；false＝直接送
    plugins: normalizePlugins(s.plugins),                // 插件開關 { [id]: bool }；沒列到的跟著 pluginBase（見 core/plugins.js）
    pluginBase: oneOf(s.pluginBase, ['full', 'minimal'], null), // null＝尚未判定，伺服器啟動時決定一次
    ...(typeof s.pluginsTiered === 'boolean' ? { pluginsTiered: s.pluginsTiered } : {}), // 升級遷移旗標（T-038 R7）：只收布林；只由 writeTierMigration 寫，POST /api/settings 一律忽略
  };
}
// modelShown（#127）：只收物件，值是 boolean。鍵只用來在前端比對 claude 回報的 ID（不進 argv），所以只擋空白與控制字元、
// 不套 MODEL_RE（Bedrock／Vertex 的 ID 帶 ':'、'/'，也可能很長）；先篩再取最後 300 項（新寫入的在後面）。不是物件＝null（回到預設）
const SHOWN_KEY_RE = /^[\x21-\x7e]{1,200}$/;
function modelShownOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  return Object.fromEntries(Object.entries(v).filter(([k, b]) => typeof b === 'boolean' && SHOWN_KEY_RE.test(k)).slice(-300));
}
// agent id 用 gate.js 的 AGENT_ID_RE（與 x-cc-agent header 同一條規則；不查 registry：還沒有 adapter 的 agent 設定照樣保留）
const agentId = (v, d) => (typeof v === 'string' && AGENT_ID_RE.test(v) ? v : d);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// 各 agent 的預設：claude＝改動前 newConvModel／newConvEffort 的預設；codex／gemini 預設關閉（spec R8）；表上沒有的 id 用 OTHER_AGENT
// toolModel／fastModel：背景工作的兩級模型（D23；claude＝改動前的全域 toolModel 預設與寫死的 haiku）
const AGENT_DEFAULTS = {
  claude: { model: 'opus', effort: 'medium', enabled: true, toolModel: 'sonnet', fastModel: 'haiku' },
  codex: { model: 'default', effort: 'default', enabled: false, toolModel: 'default', fastModel: 'default' },
  gemini: { model: 'default', effort: 'default', enabled: false, toolModel: 'default', fastModel: 'default' },
};
const OTHER_AGENT = { model: 'default', effort: 'default', enabled: false, toolModel: 'default', fastModel: 'default' };
const EFFORT_RE = /^[a-z][a-z0-9-]{0,20}$/;
// claude 照舊只收 EFFORTS；其他 agent 只驗形狀（各家名稱不同，例 codex 有 minimal），由 adapter 決定認不認得
const effortOf = (id, v, d) => (id === 'claude' ? oneOf(v, EFFORTS, d) : typeof v === 'string' && (v === 'default' || EFFORT_RE.test(v)) ? v : d);
// model 會進 argv：一律過 MODEL_RE。claude 的 model／effort 逐欄位取「新位置 → 舊的 newConvModel／newConvEffort → 預設」（舊設定檔遷移，AC5.3）
// bin：選用的指令完整路徑（只收絕對路徑；#79 只存，找指令時讀它是 #81）
function normalizeAgents(s) {
  const src = isObj(s.agents) ? s.agents : {};
  const ids = [...new Set([...Object.keys(AGENT_DEFAULTS), ...Object.keys(src).filter((k) => AGENT_ID_RE.test(k))])].slice(0, 20);
  const out = {};
  for (const id of ids) {
    const v = Object.hasOwn(src, id) && isObj(src[id]) ? src[id] : {}, d = Object.hasOwn(AGENT_DEFAULTS, id) ? AGENT_DEFAULTS[id] : OTHER_AGENT;
    // 舊鍵只有 claude 有：其他 agent 的退路直接是預設
    const legacyModel = id === 'claude' ? model(s.newConvModel, d.model) : d.model;
    const legacyEffort = id === 'claude' ? effortOf(id, s.newConvEffort, d.effort) : d.effort;
    const legacyTool = id === 'claude' ? model(s.toolModel, d.toolModel) : d.toolModel; // 舊的全域 toolModel（#116 之前）只屬於 claude
    const a = { model: model(v.model, legacyModel), effort: effortOf(id, v.effort, legacyEffort), enabled: bool(v.enabled, d.enabled),
      toolModel: model(v.toolModel, legacyTool), fastModel: model(v.fastModel, d.fastModel) };
    const bin = typeof v.bin === 'string' ? v.bin.trim() : '';
    if (bin && bin.length <= 1000 && (path.posix.isAbsolute(bin) || path.win32.isAbsolute(bin))) a.bin = bin;
    const creds = normalizeCreds(v.creds);
    if (creds) a.creds = creds;
    if (id === 'claude') a.autoCompactAt = autoCompactAt(v.autoCompactAt, AUTO_COMPACT.def);
    if (id === 'claude' && v.ctxRelay === false) a.ctxRelay = false; // 不掛 statusline relay（core/ctxwin.js）：鍵不存在＝掛（預設），只存關掉
    if (authMethodsOf(id).includes(v.authMethod)) a.authMethod = v.authMethod; // 登入方式（R17）：沒有預設值，鍵不存在＝未指定；不合法（含 null）＝刪鍵
    out[id] = a;
  }
  return out;
}
// authMethod 的合法值（T-002 R17）：token（長效 OAuth token）只有 claude 有。與各 adapter 的 auth.methods 同一份（agent-auth.test.js 守），
// 這裡不 import registry（agents/claude/index.js 會 import settings.js，反過來會循環）
const AUTH_METHODS = { claude: ['account', 'token', 'key'] };
export const authMethodsOf = (id) => (Object.hasOwn(AUTH_METHODS, id) ? AUTH_METHODS[id] : ['account', 'key']);
// creds：系統憑證庫裡那筆金鑰的末 4 碼與儲存日期（T-002 R18；金鑰本身不在這裡）。只有 core/keystore.js 寫；空的時候不產生鍵
const CRED_TAIL_RE = /^[A-Za-z0-9._~+/=-]{4}$/;
function normalizeCreds(c) {
  if (!isObj(c)) return null;
  const out = {};
  for (const k of ['token', 'key']) {
    const r = c[k];
    if (isObj(r) && typeof r.tail === 'string' && CRED_TAIL_RE.test(r.tail) && typeof r.savedAt === 'string' && r.savedAt.length <= 40 && Number.isFinite(Date.parse(r.savedAt))) out[k] = { tail: r.tail, savedAt: r.savedAt };
  }
  return Object.keys(out).length ? out : null;
}
// POST /api/settings 的合併：一般鍵整個換掉（未知鍵與 version 不收，與改動前相同）；agents 逐 id、逐欄位合併
// （只送 { agents: { claude: { model } } } 不會洗掉 effort 或別的 agent；欄位給 null＝清掉，例 bin）
// 舊鍵 toolModel（#116 之前的前端、遠端裝置上還沒重新整理的頁面）＝agents.claude.toolModel；同一次也送了新位置時新位置優先
export function applySettingsPatch(d, patch) {
  if (isObj(patch) && Object.hasOwn(patch, 'toolModel') && isObj(d.agents?.claude)) d.agents.claude = { ...d.agents.claude, toolModel: patch.toolModel };
  for (const [k, v] of Object.entries(isObj(patch) ? patch : {})) {
    if (k === 'version' || k === 'pluginsTiered' || !(k in d)) continue;
    if (k !== 'agents') { d[k] = v; continue; }
    // creds 不收（伺服器端的紀錄，只由 core/keystore.js 寫；前端與遠端裝置不能偽造或清掉）
    if (isObj(v)) for (const [id, a] of Object.entries(v)) if (AGENT_ID_RE.test(id) && isObj(a)) { const { creds, ...rest } = a; d.agents[id] = { ...d.agents[id], ...rest }; }
  }
  return d;
}
// POST /api/state 的 pinsByAgent：逐 agent 換掉那一份（null＝回到 adapter 的預設釘選），其他 agent 的不動
export function mergePinsByAgent(cur, v) {
  const out = { ...cur };
  if (isObj(v)) for (const [id, pins] of Object.entries(v)) if (AGENT_ID_RE.test(id)) { if (Array.isArray(pins)) out[id] = pins; else delete out[id]; }
  return out;
}
// 每個 agent 一份動作列釘選（#79）：沒有那個 agent 的鍵＝沒存過（用 adapter 的 catalog.defaultPins）；[]＝使用者清空，要與沒存過分開。
// 舊版的 pins（只有 claude）在 pinsByAgent.claude 不存在時搬過去（AC4.4）
export const MAX_PINS = 30; // 每個 agent 的釘選上限（存檔正規化截掉超過的）
function normalizePinsByAgent(s) {
  const out = {};
  for (const [id, v] of Object.entries(isObj(s.pinsByAgent) ? s.pinsByAgent : {}).slice(0, 20)) if (AGENT_ID_RE.test(id) && Array.isArray(v)) out[id] = strArr(v, MAX_PINS);
  if (!Object.hasOwn(out, 'claude') && Array.isArray(s.pins)) out.claude = strArr(s.pins, MAX_PINS);
  return out;
}
export const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{0,30}$/;
function normalizePlugins(v) {
  const out = {};
  if (v && typeof v === 'object') for (const [k, b] of Object.entries(v)) if (PLUGIN_ID_RE.test(k) && typeof b === 'boolean') out[k] = b;
  return out;
}

const strArr = (v, max = 200) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, max) : []);
export function normalizeAction(a) {
  if (!a || typeof a !== 'object') return null;
  const name = str(a.name, '', 60), text = typeof a.text === 'string' ? a.text.slice(0, 8000) : '';
  const agents = Array.isArray(a.agents) ? [...new Set(a.agents.filter((x) => typeof x === 'string' && AGENT_ID_RE.test(x)))].slice(0, 20) : [];
  if (!name || !text.trim()) return null;
  return {
    id: str(a.id, 'u-' + Math.random().toString(36).slice(2, 10), 80),
    name, text,
    desc: typeof a.desc === 'string' ? a.desc.slice(0, 300) : '',
    group: str(a.group, '我的', 30),
    submit: typeof a.submit === 'boolean' ? a.submit : !/<[^<>\n]{1,30}>/.test(text), // 含 <佔位> 預設只填入不送出
    ...(agents.length ? { agents } : {}), // 只給這些 agent 的分頁（#80 的 agents 欄位語意）；沒寫＝全部，鍵不出現
  };
}
export function normalizeState(s) {
  s = s && typeof s === 'object' ? s : {};
  return {
    version: 1,
    lastCwd: typeof s.lastCwd === 'string' ? s.lastCwd : null,
    favCwds: strArr(s.favCwds, 50),
    pinned: strArr(s.pinned, 200),                 // 「最愛」的對話 id（側欄最上方獨立一段）
    actions: (Array.isArray(s.actions) ? s.actions : []).map(normalizeAction).filter(Boolean).slice(0, 300),
    pinsByAgent: normalizePinsByAgent(s),          // 動作列順序，每個 agent 一份 { [agent]: [動作 id] }；取代舊的 pins（#79）
    softkeyOrder: Array.isArray(s.softkeyOrder) ? strArr(s.softkeyOrder, 50) : null, // 手機特殊鍵列的鍵 id 順序（#55）；null＝預設，前端 mergeSoftKeyOrder 合併
    softkeyHidden: Array.isArray(s.softkeyHidden) ? strArr(s.softkeyHidden, 50) : null, // 鍵列隱藏的鍵 id（#55）；null＝全部顯示，前端 normalizeSoftKeyHidden 丟掉不認得的
    openTabs: strArr(s.openTabs, 30),              // 上次開著的對話 id（重開 App 時可恢復）
    collapsed: strArr(s.collapsed, 300),           // 側邊收合的群組 key
    pinnedProjects: strArr(s.pinnedProjects, 100), // 側欄釘選的專案（資料夾名），依此順序排在最上面
    pinnedConvs: strArr(s.pinnedConvs, 300),       // 專案內釘選的對話 id，依此順序排在各自專案最上面
    layout: s.layout ? normalizeLayout(s.layout) : null, // null＝沒存過，前端改讀舊的 localStorage
    updateDismissed: str(s.updateDismissed, null, 80), // 「略過這版」的更新目標 id（遠端 commit sha 或 tag）
    migratedV1: bool(s.migratedV1, false),
    pinsAdded: strArr(s.pinsAdded, 50),            // 已經補進使用者存過的釘選的新內建動作 id（migrate.js 的 addNewPins：每個只補一次，之後拿掉不會再補回）
    kbStudied: strArr(s.kbStudied, 1000),          // 已用「教我」學過的知識檔
    notes: normalizeNotes(s.notes),                // 相關筆記：{ [sessionId]: { hidden:{key:移除時間}, renamed:{舊key:新路徑} } }
    harvested: normalizeHarvested(s.harvested),    // 萃取過知識的對話：{ [sessionId]: { at:萃取時間, size:當時 jsonl 大小 } }
  };
}
// Electron 每次啟動換埠＝換 origin，localStorage 會清空，所以版面要存在伺服器
const LAYOUT_W = ['side', 'insp', 'tabs', 'tab'];
function normalizeLayout(v) {
  v = v && typeof v === 'object' ? v : {};
  const w = {};
  for (const k of LAYOUT_W) { const n = Number(v.w?.[k]); if (Number.isFinite(n) && n > 0 && n < 4000) w[k] = Math.round(n); }
  return { side: bool(v.side, true), insp: bool(v.insp, true), w };
}
// 只留最近 1000 筆
function normalizeHarvested(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [id, x] of Object.entries(v).slice(-1000)) if (x && Number.isFinite(x.at) && Number.isFinite(x.size)) out[id] = { at: x.at, size: x.size };
  return out;
}
// 相關筆記的使用者調整；只留最近 300 筆對話
function normalizeNotes(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [id, n] of Object.entries(v).slice(-300)) {
    if (!n || typeof n !== 'object') continue;
    const hidden = {}, renamed = {};
    for (const [k, t] of Object.entries(n.hidden || {})) if (Number.isFinite(t)) hidden[k] = t;
    for (const [k, p] of Object.entries(n.renamed || {})) if (typeof p === 'string' && p) renamed[k] = p;
    if (Object.keys(hidden).length || Object.keys(renamed).length) out[id] = { hidden, renamed };
  }
  return out;
}

// 與舊版（#79 之前的 Release）共用同一個 cc-client 時的相容（#90）：落檔時把舊鍵鏡射回去，舊版才讀得到同一份模型／思考強度／釘選。
// 只作用在磁碟上那份（記憶體與 API 回應沒有舊鍵）；讀取時新位置優先，舊版存檔丟掉新鍵後由 normalize 的同一套遷移從舊鍵還原。
// 舊版的 pins：null＝用預設，所以 pinsByAgent.claude 沒存過時寫 null（不是 []）
export const withLegacySettings = (s) => ({ ...s, newConvModel: s.agents.claude.model, newConvEffort: s.agents.claude.effort, toolModel: s.agents.claude.toolModel });
export const withLegacyState = (s) => ({ ...s, pins: Object.hasOwn(s.pinsByAgent, 'claude') ? s.pinsByAgent.claude : null });

export const settings = new Store(SETTINGS_FILE, normalizeSettings, withLegacySettings);
export const state = new Store(STATE_FILE, normalizeState, withLegacyState);
// 升級遷移的內部寫入（只給伺服器內部呼叫，不接 HTTP）：result 是 migrateTiers 的回傳；一次寫入，寫入失敗會拋出由呼叫端捕捉
// also（選用）：同一次寫入再套的草稿修改（首次啟動偵測的 agent 啟用，避免分兩次寫）
export const writeTierMigration = (result, also) => settings.update((d) => {
  if (!result || typeof result !== 'object') return;
  if (result.plugins) d.plugins = result.plugins;
  if (result.pluginBase) d.pluginBase = result.pluginBase;
  if (result.pluginsTiered === true) d.pluginsTiered = true;
  if (typeof also === 'function') also(d);
});

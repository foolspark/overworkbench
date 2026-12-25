// store.js — 前端唯一狀態。改動後 bus.emit 對應事件，各區塊自行重繪。
import { api, bus, setAgentSource } from './api.js';
import { agentCan as canOf, featureFits, preloadTargets, defaultAgentOf, LEGACY_AGENT, bgPick as bgPickOf } from './agents-map.js';
import { WIN, loadWinLayout, saveWinLayout } from './winmode.js';
import { switchOf, onOf, fitsOf, bgOf } from './registry-map.js';
import { tuiFor } from './tui-map.js';

export const S = {
  settings: {}, app: {},          // 伺服器的 settings 與 state
  convs: [], byId: new Map(),
  pty: true,
  actions: { list: [], pins: [], agent: null }, // GET /api/actions：目前分頁 agent 的清單與釘選（agent＝這份屬於誰，存釘選寫回這格，#79）
  models: [],
  agentModels: {},                // claude 以外有模型清單的 agent（#130，目前只有 codex）：id → [{ value, name, desc, efforts }]，GET /api/agents/models
  update: null,                   // 更新檢查狀態（見 core/update.js）
  jobs: new Map(),
  issues: new Map(),              // 待辦：dirKey → { dir, project, items, stats }（各目錄的 ISSUES.md）
  themes: { list: [], vars: [], kinds: {}, maxCustom: 30 }, // 內建配色模板（伺服器給，唯讀）
  agents: { default: 'claude', list: [], plugins: {}, features: {} }, // GET /api/agents：各 agent 的 caps、manifest 宣告了 agents 的插件（#80）、不屬於插件的 c 類入口（#86）
  registry: null,                 // GET /api/plugins/registry：[{ id, explicit, contributes, agents? }]；null＝還沒到（explicit 當關，T-011 D11）
};

// 目前分頁的 agent（#80）：app.js 在切換作用中分頁時呼叫 setTabAgent(tab.agent)（#79 接線）；沒設＝預設 agent（defaultAgentOf，跟著 S.settings；
// 設定還沒載入＝claude；一個都沒啟用＝null：REST 不帶 x-cc-agent、動作清單是空的）
// 只有 curAgent() 真的變了才發 bus 'agent'（從「沒設」變成預設 agent 不算），聽它的人（動作清單重抓）不會白跑。
// 沒有分頁時改了預設 agent（設定）也會變：loadSettings／saveSettings 之後經 agentMaybeChanged 補發
let tabAgent = null;
export const curAgent = () => tabAgent || defaultAgentOf(S.agents, S.settings);
let shownAgent = curAgent();
export function setTabAgent(id) { tabAgent = id || null; agentMaybeChanged(); }
function agentMaybeChanged() {
  if (curAgent() === shownAgent) return;
  shownAgent = curAgent();
  // 切到別的 agent 的分頁：先換成上次抓到的那個 agent 的清單與釘選（有的話），動作列不必等 /api/actions 回來（#84）；聽 'agent' 的人照樣重抓
  if (actionsCache.has(curAgent())) { S.actions = actionsCache.get(curAgent()); bus.emit('actions'); }
  bus.emit('agent', curAgent());
}
// S.actions 是不是目前分頁 agent 的：切到第一次見到的 agent、/api/actions 還沒回來時不是（#84）——這段期間動作列與「更多」不列任何動作，
// 免得列出上一個 agent 的釘選與 Skills。舊 server 的回應沒有 agent 欄位＝當作是（那時只有 claude）
export const actionsReady = () => !S.actions.agent || S.actions.agent === curAgent();
// 這個 agent 的設定（settings.agents[id]：model／effort／enabled／bin，#79）；沒有記錄回空物件
export const agentPrefs = (id = curAgent()) => (S.settings.agents && Object.hasOwn(S.settings.agents, id) && S.settings.agents[id]) || {};
// 分頁的 TuiProfile（#90）：tab.tui 整個不存在（舊 server）退回 /api/actions 的那份（目前分頁 agent 的；舊 server 只有 claude），再退回 LEGACY_TUI；null＝這個 agent 沒有 profile。
// tab 省略＝沒有作用中分頁。送進 PTY 的按鍵與指令一律經這裡取 profile（規則在 tui-map.js 的 tuiFor）
export const tabTui = (tab) => tuiFor(tab, S.actions.tui, S.actions.agent); // 分頁的 agent 與這份清單的不同（還沒重抓完）時不借用它的 tui（#84）
setAgentSource(curAgent); // 每個 REST 請求都帶目前分頁的 agent（x-cc-agent）
// 這個 agent 有沒有某項能力：cap＝caps 路徑（'model'、'lifecycle.archive'）；不認得的 agent 或欄位一律 false（規則在 agents-map.js）
export const agentCan = (cap, agent = curAgent()) => canOf(S.agents, agent, cap);
// 這筆對話能不能歸檔／還原／刪除（R10，#86）：看對話自己的 agent（不是作用中分頁的）。agent 資訊沒載入（/api/agents 失敗）時
// 只給 claude（LEGACY_AGENT；缺 agent 的記錄也是）的對話：claude 的入口不會消失、別的 agent 也不會冒出來（伺服器另外會擋）
export const canLifecycle = (c) => { const ag = (c && c.agent) || LEGACY_AGENT; return S.agents.list.length ? agentCan('lifecycle.archive', ag) : ag === LEGACY_AGENT; };
let agentsLoaded = false;
export async function loadAgents() {
  const r = await api.get('/api/agents');
  if (r.ok) { S.agents = { default: r.default, list: r.list, plugins: r.plugins || {}, features: r.features || {}, ...(r.bgJobs ? { bgJobs: r.bgJobs } : {}), ...(r.firstRun ? { firstRun: r.firstRun } : {}) }; agentsLoaded = true; } // firstRun：這次啟動做過首次偵測（#122，AC12.7）
}
// 背景工作（#116）：這項由誰跑（{ agent, from, note }）／有沒有人做得到（入口出不出現）。跟著 S.settings 算（backgroundAgent、啟用），不必重抓 /api/agents
export const bgPick = (jobId) => bgPickOf(S.agents, S.settings, jobId);
export const bgOk = (jobId) => !!bgPick(jobId);
// 整個插件就是一項背景工作的入口（vibe、spec、一次問完的面板版）：插件開著、而且有 runner 做得到才顯示入口（#116；插件 id＝背景工作 id）。
// 頂列入口與 T-007 的升級按鈕共用（bgPlugOn 要在 pluginOn 之後定義，下面 export）

// 插件開不開一律問 registry（T-011 R1；規則在 registry-map.js，與 core/plugins.js 的 registry 同步）。
// S.registry＝GET /api/plugins/registry（開機和 /api/agents 一起抓；插件增減時重抓）；還沒到＝null，explicit 一律當關（D11）。
// 下面是舊名的薄轉接（T-011 S3 起 UI 檔改用 plug）：
// pluginSwitch＝插件本身的開關（不看分頁 agent；設定頁顯示開關狀態用）。pluginOn 再看 manifest 的 agents（#80）：
// agent 省略＝目前分頁的 agent；側欄這種一列一個對話的地方要傳那個對話的 agent。S.settings：宣告的 agent 都沒啟用（claude 關掉）＝關（D20）
export const pluginSwitch = (id) => switchOf(S.registry, S.settings, id);
export const pluginOn = (id, agent = curAgent()) => onOf(S.registry, S.agents, S.settings, id, agent);
export const bgPlugOn = (id) => pluginOn(id) && bgOk(id);
// 只看 manifest 的 agents、不看插件開關（#86）：原本就不經 pluginOn 的入口（資訊欄的接續卡片、目錄待辦）在 codex 分頁也要藏，
// 但不能因此改變 claude 分頁在插件關閉時的顯示
export const pluginFitsAgent = (id, agent = curAgent()) => fitsOf(S.registry, S.agents, S.settings, id, agent);
// UI 檔一律經 plug 問（T-011 R1）：key＝'<包 id>.<入口 id>'（入口寫在 manifest 的 contributes，沒宣告＝關）；agent 省略＝目前分頁的。
// on＝入口出不出現；bg＝on 而且有背景工作 runner 做得到（vibe、spec、需求問答）；fits＝只看 manifest 的 agents、不看開關；switch＝插件本身的開關
export const plug = Object.freeze({
  on: (key, agent = curAgent()) => onOf(S.registry, S.agents, S.settings, key, agent),
  bg: (key, agent = curAgent()) => bgOf(S.registry, S.agents, S.settings, key, agent),
  fits: (key, agent = curAgent()) => fitsOf(S.registry, S.agents, S.settings, key, agent),
  switch: (key) => switchOf(S.registry, S.settings, key),
});
// 不屬於插件的 c 類入口（設定 → 帳號）在這個 agent 的分頁出不出現（#86）
// agent:null＝不看分頁、只看宣告的 agent 有沒有啟用（設定 → 插件的 Claude 端安裝區：claude 開著就照常，D20）
export const featureOn = (id, agent = curAgent()) => featureFits(S.agents, id, agent, S.settings);

// /color 的顏色名稱 → 分頁、側欄與資訊欄色塊的標示色（插件 tabcolor）。名稱與色碼取自 claude 2.1.322（深淺預設主題同一組），
// 跟終端裡 claude 自己顯示的顏色一致；不跟 App 主題變。順序＝claude 的顏色清單順序。
export const CONV_COLORS = { red: 'rgb(220,38,38)', blue: 'rgb(106,155,204)', green: 'rgb(22,163,74)', yellow: 'rgb(202,138,4)', purple: 'rgb(130,125,189)', orange: 'rgb(217,119,87)', pink: 'rgb(196,102,134)', cyan: 'rgb(8,145,178)' };
export const convColor = (c) => (plug.on('tabcolor.tab-color') && typeof c?.color === 'string' && Object.hasOwn(CONV_COLORS, c.color) && CONV_COLORS[c.color]) || null; // hasOwn：'constructor' 之類不可查到原型（#90）

// 路徑比對用：Windows 不分大小寫、斜線方向與結尾斜線不影響
export const dirKey = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

export const FALLBACK_MODELS = [['default', 'CLI 預設'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']]
  .map(([value, name]) => ({ value, resolved: value, name, desc: '' }));

// 內容沒變就不發 'convs'（省掉整輪重繪與資訊欄重抓）；但至少每 25 秒發一次，「幾分鐘前」才會走
let convsSig = '', convsAt = 0;
export async function loadConvs(fresh = false) {
  const r = await api.get('/api/conversations' + (fresh ? '?fresh=1' : ''));
  if (!r.ok) return;
  const sig = JSON.stringify([r.list, r.pty]);
  if (sig === convsSig && Date.now() - convsAt < 25000) return;
  convsSig = sig; convsAt = Date.now();
  S.convs = r.list; S.byId = new Map(r.list.map((c) => [c.id, c])); S.pty = r.pty;
  bus.emit('convs');
}
let issuesSig = '';
export async function loadIssues() {
  const r = await api.get('/api/issues');
  // 目前分頁的 agent 不適用「接續與待辦」（#86）：與插件關閉時同樣當成沒有待辦；切回 claude 分頁時 app.js 會重抓
  if (r.unsupported) { if (issuesSig !== '') { issuesSig = ''; S.issues = new Map(); bus.emit('issues'); } return; }
  if (!r.ok) return;
  const sig = r.dirs.map((d) => d.dir + ':' + d.mtimeMs).join('|');
  if (sig === issuesSig) return;
  issuesSig = sig; S.issues = new Map(r.dirs.map((d) => [dirKey(d.dir), d]));
  bus.emit('issues');
}
// 插件 registry（T-011 D11）：開機時和 /api/agents 一起抓；使用者包增減（changed/plugins）時 reloadForPlugins 再抓一次
export async function loadRegistry() {
  const r = await api.get('/api/plugins/registry');
  if (r.ok && Array.isArray(r.list)) S.registry = r.list;
}
export async function loadSettings() {
  const [r] = await Promise.all([api.get('/api/settings'), agentsLoaded ? null : loadAgents().catch(() => {}), S.registry ? null : loadRegistry().catch(() => {})]); // agent 資訊只在第一次載（manifest 與 caps 重啟才會變）
  if (r.ok) { S.settings = r.settings; S.app = r.state; if (r.themes) S.themes = r.themes; if (r.platform) S.platform = r.platform; bus.emit('settings'); }
  agentMaybeChanged();
}
export async function saveSettings(patch) {
  const r = await api.post('/api/settings', patch);
  if (r.ok) { S.settings = r.settings; bus.emit('settings'); agentMaybeChanged(); }
  return r;
}
export async function saveAppState(patch) {
  const r = await api.post('/api/state', patch);
  if (r.ok) { S.app = r.state; bus.emit('app'); }
  return r;
}
// 版面（側欄／資訊欄開關、各處寬度）；伺服器沒存過時沿用舊版存在 localStorage 的值。
// 分頁拖出來的額外視窗（#67）：版面只存在那個視窗（sessionStorage），第一次用時複製主視窗（伺服器）的那份，不寫回伺服器
export function layoutState() {
  if (WIN.extra) { const w = loadWinLayout(); if (w) return w; }
  if (S.app.layout) return S.app.layout;
  const ls = (k) => { try { return localStorage.getItem('cc2.' + k); } catch { return null; } };
  const w = {};
  for (const k of ['side', 'insp', 'tabs', 'tab']) { const n = Number(ls(k + 'W')); if (n > 0) w[k] = n; }
  return { side: ls('side') !== '0', insp: ls('insp') !== '0', w };
}
export function saveLayout(patch) {
  const next = { ...layoutState(), ...patch };
  if (WIN.extra) { saveWinLayout(next); return Promise.resolve({ ok: true }); }
  S.app.layout = next;
  return saveAppState({ layout: next });
}
// 請求帶目前分頁的 agent（x-cc-agent），回來的是那個 agent 的清單與 pins。切分頁連續重抓時只認最後一次的回應
let actionsSeq = 0, actionsApplied = 0;
const toActions = (r) => ({ list: r.list, pins: r.pins, tui: r.tui, agent: r.agent, custom: r.custom }); // /api/actions 回應 → S.actions 的形狀
const actionsCache = new Map(); // agent → 最後一次抓到的 S.actions（切分頁時先頂上，#84）
export async function loadActions() {
  const n = ++actionsSeq;
  const r = await api.get('/api/actions');
  if (!r.ok || n < actionsApplied) return; // 比已套用的舊就丟；最新那次失敗時，較早成功的照樣套上
  const next = toActions(r);
  if (r.agent) actionsCache.set(r.agent, next);
  if (r.agent && r.agent !== curAgent()) return; // 送出後又切到別的 agent 的分頁：那次切換已另外重抓，這份只進快取（#84）
  actionsApplied = n;
  S.actions = next;
  bus.emit('actions'); // tui：沒有作用中分頁時解析 canonical 動作用的 TuiProfile（#77）
}
// 預先載入（#92）：其他已啟用 agent 的清單與釘選先進快取，第一次切到那個 agent 的分頁時 setTabAgent 就同步換上，動作列不會只剩「更多」。
// 只寫快取、不動 S.actions 與序號；快取已有的不蓋（那份是 loadActions 抓的，比較新）。目前分頁的 agent 由 loadActions 負責。
// 只啟用一個 agent（或 /api/agents 還沒載入）時不發任何請求。app.js 在啟動與每次 settings 呼叫（快取都有了就什麼都不做）
const preloading = new Set(); // 送出中的 agent：啟動那次還沒回來又收到 settings 時不重送
export async function preloadActions() {
  const want = preloadTargets(S.agents, S.settings, curAgent(), (id) => actionsCache.has(id) || preloading.has(id));
  await Promise.all(want.map(async (id) => {
    preloading.add(id);
    try {
      const r = await api.get('/api/actions', { agent: id });
      if (!r.ok || r.agent !== id || actionsCache.has(id)) return;
      actionsCache.set(id, toActions(r));
      // 還在路上時已切到這個 agent 的分頁、而那次 loadActions 還沒套上（或失敗了）：先套這份，之後 loadActions 回來照常蓋掉
      if (id === curAgent() && !actionsReady()) { S.actions = actionsCache.get(id); bus.emit('actions'); }
    } finally { preloading.delete(id); }
  }));
}
// 動作列釘選的唯一寫入口：寫回這份 S.actions 所屬 agent 的那格（state.pinsByAgent[agent]，伺服器只換這一格），再重抓
export async function savePins(pins) {
  const ag = S.actions.agent || curAgent(); if (!ag) return; // 一個 agent 都沒啟用：沒有釘選可存（不寫出 pinsByAgent.null）
  await saveAppState({ pinsByAgent: { [ag]: pins } });
  await loadActions();
}
export async function togglePin(id) {
  await savePins(S.actions.pins.includes(id) ? S.actions.pins.filter((x) => x !== id) : [...S.actions.pins, id]);
}
// 內容變了才換 S.models、發 'models'（重建 <select> 會關掉展開中的選單）。還在等就共用同一個請求（claude 卡住時連點「重新取得」不多佔連線）；要 refresh 而進行中的那個不是 refresh 才另送
let modelsP = null;
export function loadModels(refresh = false) {
  if (!S.models.length) S.models = FALLBACK_MODELS;
  if (modelsP && (modelsP.refresh || !refresh)) return modelsP;
  const p = (async () => {
    try {
      const r = await api.get('/api/models' + (refresh ? '?refresh=1' : ''));
      if (r.ok && r.models?.length && JSON.stringify(r.models) !== JSON.stringify(S.models)) { S.models = r.models; bus.emit('models'); }
    } finally { if (modelsP === p) modelsP = null; }
  })();
  p.refresh = refresh;
  return (modelsP = p);
}

// 其他 agent 的模型清單（#130）：同一個 id 進行中共用一份；拿到非空清單後留著（新對話框切來切去不再問伺服器，
// 沒有 models_cache.json 時伺服器每次都要跑 codex debug models），refresh（Agent 頁「重新檢查」）才重問。
// 回來且內容變了才發 bus 'agent-models'(id)。沒有清單來源、沒啟用、失敗都是空清單（modelOptions 退回「CLI 預設」）
const agentModelsP = new Map();
export function loadAgentModels(id, { refresh = false } = {}) {
  if (!id || id === 'claude') return Promise.resolve();
  if (agentModelsP.has(id)) return agentModelsP.get(id);
  if (!refresh && S.agentModels[id]?.length) return Promise.resolve();
  const p = (async () => {
    try {
      const r = await api.get('/api/agents/models?id=' + encodeURIComponent(id));
      const ms = r.ok && Array.isArray(r.models) ? r.models : [];
      if (JSON.stringify(ms) !== JSON.stringify(S.agentModels[id] || [])) { S.agentModels[id] = ms; bus.emit('agent-models', id); }
    } catch { /* 拿不到：維持原本的清單 */ } finally { agentModelsP.delete(id); }
  })();
  agentModelsP.set(id, p);
  return p;
}

// 更新檢查：狀態由伺服器經 WS 推送；小點與 toast 只在「available 且沒出錯且目標 id 沒被略過」時出現
export const updateId = (u = S.update) => u?.latest?.id || null;
export const updateNotify = (u = S.update) => !!(u?.available && !u.error && updateId(u) && updateId(u) !== S.app.updateDismissed);
export function setUpdate(status) {
  if (!status) return;
  S.update = status; bus.emit('update');
}
export async function loadUpdate() {
  const r = await api.get('/api/update');
  if (r.ok) setUpdate(r.status);
}
export async function dismissUpdate() {
  const id = updateId();
  if (id) await saveAppState({ updateDismissed: id });
}
const TOASTED = 'cc2.updateToasted';
export const shouldToastUpdate = (id) => { try { return localStorage.getItem(TOASTED) !== id; } catch { return true; } };
export const markUpdateToasted = (id) => { try { localStorage.setItem(TOASTED, id); } catch { /* */ } };
// 設定鈕小點：打開過設定就算看過（每個 id 一次）；之後提醒改由設定內「關於」旁的小點負責，直到更新或略過這版
const SEEN = 'cc2.updateSeen';
export const updateUnseen = (u = S.update) => { if (!updateNotify(u)) return false; try { return localStorage.getItem(SEEN) !== updateId(u); } catch { return true; } };
export function markUpdateSeen() {
  const id = updateId(); if (!id || !updateNotify()) return;
  try { localStorage.setItem(SEEN, id); } catch { /* */ }
  bus.emit('update');
}

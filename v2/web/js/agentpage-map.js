// agentpage-map.js — 設定 → Agent 頁（#120，spec T-002 R15、R16、D26、D28、附錄 C）的純邏輯：分類列、一列一個 agent 的狀態與開關、
// 展開規則（cc2.agentCards）、指令與版本、背景工作段、info 提示 浮出提示的開合。不碰 DOM，node 測試直接 import（v2/test/agent-page.test.js）。
// 畫面在 ui/agentpage.js（列與細項）、ui/agentaccount.js（帳號區＝登入方式分段，純邏輯在 agentauth-map.js，#121）、ui/infotip.js（info 提示）。
import { enabledAgents, agentLabel, isLastEnabled, LAST_AGENT_HINT, bgAgents, bgAgentOf, bgGaps, newConvAgent } from './agents-map.js';
import { claudeStatusOf, cliStatusOf } from './agentauth-map.js';

// ── 分類列（R15：10 個變 8 個；「模型」「帳號」併進 Agent）──────────────────────────────
export const PAGES = ['一般', '外觀', '終端', 'Agent', '動作', '插件', '遠端存取', '關於'];
// 使用計數（T-034 R8）：設定頁籤 → settings.page.<id>（id 要在 core/usage.js 的 USAGE_IDS；v2/test/usage-track.test.js 守）
export const PAGE_IDS = Object.freeze({ 一般: 'general', 外觀: 'looks', 終端: 'terminal', Agent: 'agents', 動作: 'actions', 插件: 'plugins', 遠端存取: 'remote', 關於: 'about' });
// 舊頁名（命令面板、上次停在那頁、別處的跳轉）→ Agent 頁並展開 Claude 那一列；帳號捲到帳號區、模型捲到對話模型
export const LEGACY_PAGES = Object.freeze({ 模型: Object.freeze({ agent: 'claude', focus: 'model' }), 帳號: Object.freeze({ agent: 'claude', focus: 'account' }) });
/** 要開哪一頁 → { page, agent, focus }：舊頁名換成 Agent；不認得的退回「一般」 */
export function resolvePage(p) {
  if (typeof p === 'string' && Object.hasOwn(LEGACY_PAGES, p)) return { page: 'Agent', ...LEGACY_PAGES[p] };
  return { page: PAGES.includes(p) ? p : '一般', agent: null, focus: null };
}

// ── 收合狀態（localStorage cc2.agentCards，每台裝置各自，不寫伺服器）──────────────────────
// 形狀 { <agent id>: true|false, '<agent id>:adv': true|false }；只收這兩種鍵與布林值，其他一律丟掉（手改壞了也不影響畫面）
export const CARDS_KEY = 'cc2.agentCards';
const CARD_KEY_RE = /^[a-z0-9_-]{1,40}(:adv)?$/;
export function parseCards(raw) {
  let o; try { o = JSON.parse(raw); } catch { return {}; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
  const out = {};
  for (const [k, v] of Object.entries(o)) if (CARD_KEY_RE.test(k) && typeof v === 'boolean') out[k] = v;
  return out;
}

// ── 每一列的狀態（附錄 C 的狀態詞）────────────────────────────────────────────────
export const NOT_INSTALLED_HINT = '這台還沒有安裝：照展開後的指令裝好，再按「安裝好了，重新檢查」。';
// Claude 開關的說明（舊 Agent 頁的常駐說明行，#117）：只在開關可以按的時候放（最後一個／沒裝時換成那兩句）
export const CLAUDE_TOGGLE_HINT = '關掉後不掃描、不監看 Claude Code 的對話，帳號、用量額度、知識庫等 Claude 專屬功能隱藏；已開著的 Claude 分頁照常跑到你關掉。';
const BADGE_COLOR = /^#[0-9A-Fa-f]{6}$/;
const badgeOf = (b) => (b && typeof b.icon === 'string' && b.icon && typeof b.color === 'string' && BADGE_COLOR.test(b.color) ? { icon: b.icon, color: b.color } : null);

/** GET／POST /api/agents/detect 的回應 → 這台有沒有裝：true／false／null（還不知道，或不需要偵測的 agent） */
export function installedOf(d) {
  if (!d || !d.ok) return null;
  if (d.result) return d.result.reason !== 'missing';
  if (Array.isArray(d.found)) return d.found.length > 0;
  return null;
}

/** Claude 的 /api/account → 列上的一行（R16 的狀態詞；選定的登入方式與憑證庫紀錄取自設定，#121：agentauth-map.js 的 claudeStatusOf） */
export function claudeLoginOf(acc, settings = null) {
  const raw = settings?.agents?.claude?.creds || {}; // 設定檔的形狀是 { tail, savedAt }（有＝存了）→ 換成 { set, … }
  const creds = Object.fromEntries(['token', 'key'].map((k) => [k, raw[k] ? { set: true, ...raw[k] } : { set: false }]));
  return claudeStatusOf(acc, { method: settings?.agents?.claude?.authMethod || null, creds });
}

/** codex／gemini 的帳號回應 → 列上的一行（#122：agentauth-map.js 的 cliStatusOf；creds 的形狀同 claudeLoginOf） */
export function cliLoginOf(id, acc, settings = null) {
  const raw = settings?.agents?.[id]?.creds || {};
  return cliStatusOf(id, acc, { method: settings?.agents?.[id]?.authMethod || null, creds: { key: raw.key ? { set: true, ...raw.key } : { set: false } } });
}

/**
 * 首次啟動的第一個畫面（AC12.7，#122）：伺服器這次做過首次偵測（info.firstRun）、這台裝置還沒處理過這一次（seenAt≠firstRun.at）、
 * 預設 agent（claude 以外）啟用中而且有帳號區 → 回那個 agent 的 id（呼叫端查它的登入狀態，未登入才開 Agent 頁）；其他＝null（既有使用者零差異）
 */
export function onboardingAgent(info, settings, seenAt = null, { hasAccount = () => true } = {}) {
  const fr = info?.firstRun;
  if (!fr || typeof fr.at !== 'string' || fr.at === seenAt) return null;
  const id = newConvAgent(info, settings);
  // Claude 不在此列：只用 Claude 的全新安裝第一個畫面與改動前相同（AC12.7 只要求 codex／gemini 這種沒有舊行為的 agent）
  return id && id !== 'claude' && enabledAgents(info, settings).includes(id) && hasAccount(id) ? id : null;
}
/** 帳號回應 → 列上的一行（claude 與其他 agent 各自的規則）；首次畫面與列共用 */
export const loginOf = (id, acc, settings) => (id === 'claude' ? claudeLoginOf(acc, settings) : cliLoginOf(id, acc, settings));

/**
 * 一個 agent 一列（R15）：info＝GET /api/agents、settings＝S.settings、status＝{ <id>: { detect, account, checking } }
 * （detect＝/api/agents/detect 的回應；account＝claude 的 /api/account、codex／gemini 的 /api/agents/<id>/account（#122）；checking＝正在跑 POST detect）。
 * → [{ id, label, badge, enabled, installed, kind, status:{ text, cls, login }, needs, toggle:{ disabled, hint }, expandable }]
 * kind：off（已安裝、沒啟用：列上空白）｜missing｜old｜broken｜checking｜login（登入狀態：claude 一律；有 auth 的其他 agent 在偵測回來之後）｜unknown（沒有帳號區的 agent）
 * needs＝「需要處理」（≥ 2 個啟用時預設展開的依據）：啟用中而未登入、沒裝、版本太舊、無法執行。
 */
export function rowsOf(info, settings, status = {}) {
  const on = enabledAgents(info, settings);
  return (info?.list || []).filter((a) => a && typeof a.id === 'string').map((a) => {
    const id = a.id, st = (status && Object.hasOwn(status, id) && status[id]) || {}, d = st.detect || null, enabled = on.includes(id);
    const installed = installedOf(d), r = d?.result || null;
    let kind, s = { text: '', cls: 'dim', login: false }, needs = false;
    if (st.checking) { kind = 'checking'; s = { text: '檢查中…', cls: 'dim', login: false }; }
    else if (!enabled) { kind = installed === false ? 'missing' : 'off'; if (installed === false) s = { text: '未安裝', cls: 'dim', login: false }; }
    else if (installed === false) { kind = 'missing'; s = { text: '未安裝', cls: 'warn', login: false }; needs = true; }
    else if (r && !r.ok) { kind = r.reason === 'old' ? 'old' : 'broken'; s = { text: kind === 'old' ? '版本太舊' : '無法執行', cls: 'warn', login: false }; needs = true; }
    else if (id === 'claude') { const l = claudeLoginOf(st.account, settings); kind = 'login'; s = { text: l.text, cls: l.cls, login: l.login }; needs = l.needs; }
    else if (!d) { kind = 'checking'; s = { text: '檢查中…', cls: 'dim', login: false }; }
    else if (a.auth) { const l = cliLoginOf(id, st.account, settings); kind = 'login'; s = { text: l.text, cls: l.cls, login: l.login }; needs = l.needs; }
    else { kind = 'unknown'; s = { text: '不確定', cls: 'dim', login: false }; }
    const last = isLastEnabled(info, settings, id), absent = !enabled && installed === false;
    return {
      id, label: a.label || id, badge: badgeOf(a.badge), enabled, installed, kind, status: s, needs,
      toggle: { disabled: last || absent, hint: last ? LAST_AGENT_HINT : absent ? NOT_INSTALLED_HINT : id === 'claude' ? CLAUDE_TOGGLE_HINT : '' },
      expandable: enabled || installed === false, // 已安裝、沒啟用：不可展開（只 locate、不執行它的指令）；沒裝：可展開看安裝指令（D26 (b)）
    };
  });
}

/**
 * 展開規則（R15、D26 (c)）→ { <id>: { open, forced } }：
 * 只啟用一個＝那一列一律展開（forced：點列頭不收）；≥ 2＝手動狀態（saved）→ 需要處理的才展開；零啟用＝沒裝的全部展開。
 * focus＝這次要強制展開的那一列（舊頁名「帳號」「模型」→ claude）。不可展開的一律關。
 */
export function expandOf(rows, saved = {}, focus = null) {
  const n = rows.filter((r) => r.enabled).length, out = {};
  for (const r of rows) {
    if (!r.expandable) out[r.id] = { open: false, forced: false };
    else if (n === 1 && r.enabled) out[r.id] = { open: true, forced: true };
    else if (focus === r.id) out[r.id] = { open: true, forced: false };
    else { const s = saved?.[r.id]; out[r.id] = { open: typeof s === 'boolean' ? s : n === 0 ? r.installed === false : r.needs, forced: false }; }
  }
  return out;
}
// 「新對話預設」只在啟用 ≥ 2 時出現（D26 (d)）
export const showNewConvDefault = (info, settings) => enabledAgents(info, settings).length >= 2;

// ── 指令與版本（R16、D28：路徑預設不出現，需要處理時才出現對應 UI）────────────────────────
/**
 * label＝agent 全名、d＝detect 回應、cfg＝settings.agents[id]。→ {
 *   line：「進階」裡的「Codex CLI 0.170.0（/路徑）」；problem：missing｜old｜broken｜null；
 *   picker：多支候選時的選單 { options:[{ path, version, ok, current }], urgent }｜null（urgent＝選中的那支不合格、另有合格的：放在帳號區的位置，否則收在「進階」）；
 *   customBin：{ value, open }｜null（只有要偵測版本的 agent；open＝設定的路徑不在 PATH 候選裡＝「進階」預設展開一次，AC12.3）
 * }
 */
export function cmdViewOf(label, d, cfg = {}) {
  const r = d?.result || null, req = !!d?.required, cands = Array.isArray(r?.candidates) ? r.candidates : [];
  const line = r ? (r.bin ? `${label} ${r.version || '版本不明'}（${r.bin}）` : `${label}：找不到指令`)
    : Array.isArray(d?.found) && d.found.length ? `本機找到 ${d.found.join('、')}（按「重新檢查」查版本）` : `${label}：還沒檢查`;
  const picker = req && cands.length > 1 ? {
    options: cands.map((c) => ({ path: c.path, version: c.version || null, ok: !!c.ok, current: !!r && c.path === r.bin })),
    urgent: !!r && !r.ok && cands.some((c) => c.ok),
  } : null;
  const bin = typeof cfg?.bin === 'string' ? cfg.bin : '';
  const customBin = req ? { value: bin, open: !!bin && !!r && !cands.some((c) => c.path === bin && c.onPath) } : null; // 偵測還沒回（沒有候選）不判斷
  return { line, problem: r && !r.ok ? (r.reason || 'broken') : null, version: r?.version || null, message: r?.message || '', picker, customBin };
}
// 「進階」要不要展開：手動狀態（含「自動展開過一次」的紀錄，見 agentpage.js）→ 自訂路徑不在候選裡 → 收合
export const advOpen = (saved, id, view) => { const s = saved?.[`${id}:adv`]; return typeof s === 'boolean' ? s : !!view?.customBin?.open; };

/** 升級指令（版本太舊時顯示；只顯示、各一顆複製）。來源：各家官方 README（2026-11-20 核對：codex README 沒寫升級，用同一個安裝管道加 @latest／brew upgrade） */
export function upgradeCmds(id, platform) {
  const mac = platform === 'darwin';
  if (id === 'claude') return ['claude update'];
  if (id === 'codex') return ['npm install -g @openai/codex@latest', ...(mac ? ['brew upgrade --cask codex'] : [])];
  if (id === 'gemini') return ['npm install -g @google/gemini-cli@latest', ...(mac ? ['brew upgrade gemini-cli'] : [])];
  return [];
}

// ── 背景工作段（R15、R14、D22）──────────────────────────────────────────────────
export const BG_NONE_TEXT = '沒有已啟用的 agent 能跑背景工作，相關入口都已隱藏：到上面打開一個';
/**
 * → { options:[[id, label]], select（≥ 2 才給下拉）, cur, text（只有一個時「由 X 執行」；沒有時 BG_NONE_TEXT）, model：'list'（claude：模型清單）｜'free'（其他：CLI 預設＋進階自由輸入）｜null, gaps:[一行字] }
 * gaps：選的 agent 做不到的工作，依改由誰執行合成一行（「整理 commit、AI 配色：改由 Claude Code 執行」），沒人做得到的另一行。
 */
export function bgViewOf(info, settings) {
  const on = bgAgents(info, settings), cur = bgAgentOf(info, settings);
  const { moved, none } = on.length ? bgGaps(info, settings) : { moved: [], none: [] };
  const by = new Map();
  for (const [name, id] of moved) { if (!by.has(id)) by.set(id, []); by.get(id).push(name); }
  const gaps = [...[...by].map(([id, names]) => `${names.join('、')}：改由 ${agentLabel(info, id)} 執行`), ...(none.length ? [`${none.join('、')}：沒有已啟用的 agent 做得到，不提供`] : [])];
  return {
    options: on.map((id) => [id, agentLabel(info, id)]), select: on.length > 1, cur,
    text: on.length > 1 ? '' : on.length ? `由 ${agentLabel(info, on[0])} 執行` : BG_NONE_TEXT,
    model: cur === 'claude' ? 'list' : cur ? 'free' : null, gaps,
  };
}

// ── info 提示 浮出提示（R15、AC11.8）：同時最多一個展開；hover／focus 是「暫時」（離開就收），點一下是「釘住」（再點一下才收）──
// state＝{ id, pinned }｜null。ev.type：enter／leave（滑鼠，觸控不送）、focus／blur、tap（click：滑鼠、觸控、鍵盤 Enter）、outside（點別處）、esc
export function tipNext(state, ev) {
  const cur = state && state.id ? state : null, id = ev?.id ?? null;
  switch (ev?.type) {
    case 'enter': case 'focus': return cur && cur.id === id ? cur : { id, pinned: false };
    case 'leave': case 'blur': return cur && cur.id === id && !cur.pinned ? null : cur;
    case 'tap': return cur && cur.id === id && cur.pinned ? null : { id, pinned: true };
    case 'outside': case 'esc': return null;
    default: return cur;
  }
}

// ── 自動壓縮觸發點（CC-74，Claude 的進階設定）──────────────────────────────
// 值＝settings.agents.claude.autoCompactAt（token 數，0＝關閉、照 claude 自己的設定）；範圍與預設以 core/settings.js 的 AUTO_COMPACT 為準
export const COMPACT_OPTS = Object.freeze([0, 80000, 100000, 120000, 150000, 200000, 300000].map((v) => Object.freeze([String(v), v ? `約 ${v / 10000} 萬` : '關閉（照 claude 預設）'])));

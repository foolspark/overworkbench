// agentauth-map.js — Agent 頁帳號區的「登入方式」分段（spec T-002 R16、R17、D32、D33、AC12.9、AC14.3）的純邏輯：
// 分段（選中哪一段、小圓點）、選中那段要畫什麼、只在有問題時出現的警告、外部設定（環境變數）、測試連線能不能按、列上的狀態詞。
// 不碰 DOM，node 測試直接 import（v2/test/agent-account.test.js）。畫面在 ui/agentaccount.js；三家共用，資料驅動：
// methods＝/api/agents 的 list[i].auth.methods（adapter 宣告），st＝該 agent 的帳號狀態（claude：/api/account；codex／gemini：/api/agents/<id>/account，#122；同一個形狀）。

const KIND_TEXT = { token: '長效 token', key: 'API key' };
const sp = (t) => (/^[A-Za-z]/.test(t) ? ' ' : ''); // 中文後面接英文才空一格
export const UNSPECIFIED_TIP = '目前依環境決定，尚未指定';
export const SWITCH_NOTE = '新開的分頁才會用新方式；已開著的分頁照舊';
// 系統憑證庫不可用時（keystore.status() 的 reason）：token／API key 那段的輸入框停用並顯示這句（R18、AC14.3）
export const KEYSTORE_TEXT = {
  'no-secret-tool': '這台沒有系統憑證庫（secret-tool），工作台無法保存金鑰：改用帳號登入，或自己設環境變數並維持「不指定」',
  'no-dbus': '這台沒有可用的系統憑證庫（找不到 D-Bus session），工作台無法保存金鑰：改用帳號登入，或自己設環境變數並維持「不指定」',
  'no-security': '這台找不到 macOS 的鑰匙圈指令（/usr/bin/security），工作台無法保存金鑰：改用帳號登入，或自己設環境變數並維持「不指定」',
  'test-mode': '測試模式（CC_HOME／自檢）：系統憑證庫停用，工作台不保存金鑰',
  unsupported: '這個平台沒有支援的系統憑證庫，工作台無法保存金鑰：改用帳號登入，或自己設環境變數並維持「不指定」',
};
// Claude 的優先序（ANTHROPIC_AUTH_TOKEN > ANTHROPIC_API_KEY > CLAUDE_CODE_OAUTH_TOKEN > /login）：未指定時「推斷生效」的那一段
const CLAUDE_ORDER = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
const OVERRIDE_VARS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']; // 未指定時會蓋過訂閱帳號、改走按量計費的變數

/**
 * 未指定時推斷生效的那一段：環境裡依優先序第一個有的變數（imports 對得上＝那一種；ANTHROPIC_AUTH_TOKEN 沒有分段＝null）；都沒有＝account。
 * order：要照哪個優先序看（claude 有；其他 agent 依 env 的順序）
 */
export function inferMethod(env = [], { order = CLAUDE_ORDER } = {}) {
  const names = new Set(env.map((e) => e.name));
  const first = order.find((n) => names.has(n)) || (env[0] && env[0].name);
  if (!first) return 'account';
  const e = env.find((x) => x.name === first);
  return e && e.kind ? e.kind : null;
}

/**
 * 帳號區的畫面資料。
 * @param {{ id: string, label: string, methods: { id, label, short }[], method: string|null（S.settings.agents[id].authMethod）,
 *   creds: { token?: { set, tail?, savedAt? }, key?: {...} }（S.settings 的 creds 經 credsView 的形狀）, st: 帳號狀態（見檔頭）|null, remote?: boolean }} o
 * st：{ loggedIn, identity, plan, procs, env: [{ name, scope, kind, tail }], keystore: { available, reason }, platform, stale }
 */
export function authViewOf({ id, label, methods = [], method = null, creds = {}, st = null, remote = false }) {
  const env = st?.env || [];
  const specified = methods.some((m) => m.id === method);
  const inferred = specified ? null : inferMethod(env, id === 'claude' ? {} : { order: [] });
  const selected = specified ? method : inferred;
  const cred = (k) => (creds && creds[k]) || { set: false };
  const ready = (m) => (m === 'account' ? !!st?.loggedIn : m === 'token' || m === 'key' ? !!cred(m).set : false);
  // 帳號登入「看不出來」（gemini 只讀推斷，#122）不等於未登入：不畫圓點、不擋測試連線（用測試連線去驗）
  const unsure = (m) => m === 'account' && !st?.loggedIn && !!st?.unknown;
  const segs = methods.map((m) => ({
    id: m.id, label: m.label, pressed: m.id === selected,
    dot: specified && m.id === method && !unsure(m.id) ? (ready(m.id) ? 'ok' : 'warn') : null, // 未指定：不畫圓點（D32）
    title: specified && m.id === method ? (ready(m.id) ? '目前使用中' : '已選用，但尚未就緒') : null,
  }));
  const ksOff = st?.keystore && !st.keystore.available ? (KEYSTORE_TEXT[st.keystore.reason] || KEYSTORE_TEXT.unsupported) : null;
  const warns = [];
  if (specified && method === 'key' && id === 'claude') warns.push('API key 走按量計費，不用訂閱額度。');
  if (id === 'claude' && selected === 'account' && st?.procs >= 2) warns.push(`目前有 ${st.procs} 個 claude 同時執行；多個 claude 同時用帳號登入會互搶登入而被登出，改用長效 token 可避免。`);
  if (!specified && id === 'claude') { const x = OVERRIDE_VARS.find((n) => env.some((e) => e.name === n)); if (x) warns.push(`目前新對話會用環境變數裡的 ${x}（按量計費）。`); }
  if (specified && (method === 'token' || method === 'key') && !cred(method).set) warns.push(`新對話會擋下，直到存好${sp(KIND_TEXT[method])}${KIND_TEXT[method]}。`);
  // 外部設定（D33）：環境裡的憑證變數。搬進工作台＝對應得上、而且那一種還沒存；刪除環境變數＝只有 Windows 的使用者層
  // 未指定才能搬（搬＝選定對應的方式，D33）；刪除只限 Windows User 層；其他（Machine 層、macOS／Linux 的 shell 設定檔）常駐「去哪裡移除」
  const external = env.map((e) => {
    const canDelete = st?.platform === 'win32' && e.scope === 'User' && !remote;
    const hint = canDelete ? '' : e.scope === 'Machine' ? '系統層（Machine）的環境變數：請自行移除（需要系統管理員權限）' : e.scope === 'Process' ? `要停用請從 shell 設定檔移除 export ${e.name}` : '';
    return { ...e, canImport: !specified && !!e.kind && !cred(e.kind).set && !ksOff && !remote, canDelete, hint };
  });
  const daysOf = (at) => { const t = Date.parse(at || ''); return Number.isFinite(t) ? Math.floor((t + 365 * 86400000 - Date.now()) / 86400000) : null; };
  return {
    specified, inferred, selected, segs, ready: selected ? ready(selected) : false,
    content: selected, cred: selected === 'token' || selected === 'key' ? cred(selected) : null,
    daysLeft: selected === 'token' && cred('token').set ? daysOf(cred('token').savedAt) : null,
    keystoreOff: ksOff, external, warns,
    tip: specified ? null : UNSPECIFIED_TIP,
    externalLabel: !specified && env.length ? `外部設定（環境變數 ${env[0].name}）` : null,
    // 測試連線：選定的方式未就緒時停用（未指定＝照環境跑，可按）；遠端裝置停用（伺服器也擋）
    testDisabled: remote || (specified && !ready(method) && !unsure(method)),
  };
}

/** 列上的一行（Claude；R16 的狀態詞）：acc＝/api/account 的回應，method／creds 取自設定 */
export function claudeStatusOf(acc, { method = null, creds = {} } = {}) {
  if (!acc) return { text: '檢查中…', cls: 'dim', login: false, needs: false };
  if (!acc.ok) return { text: '不確定', cls: 'dim', login: false, needs: false };
  const L = acc.login || {};
  if (method === 'account') return L.loggedIn ? { text: '已登入（/login）', cls: 'ok', login: false, needs: false } : { text: '未登入', cls: 'warn', login: true, needs: true };
  if (method === 'token' || method === 'key') {
    const set = !!creds?.[method]?.set;
    return set ? { text: method === 'token' ? '已登入（OAuth token）' : '使用 API key', cls: 'ok', login: false, needs: false } : { text: `未就緒（還沒存 ${KIND_TEXT[method]}）`, cls: 'warn', login: false, needs: true };
  }
  const env = acc.auth?.env || [];
  const first = CLAUDE_ORDER.find((n) => env.some((e) => e.name === n));
  if (first) return { text: `外部設定（環境變數 ${first}）`, cls: 'ok', login: false, needs: false };
  const e = acc.effective || {}, m = String(e.authMethod || '');
  if (!e.loggedIn) return { text: '未登入', cls: 'warn', login: true, needs: true };
  if (m === 'oauth_token') return { text: '已登入（OAuth token）', cls: 'ok', login: false, needs: false };
  if (/api[_-]?key/i.test(m)) return { text: '使用 API key', cls: 'ok', login: false, needs: false };
  return { text: '已登入（/login）', cls: 'ok', login: false, needs: false };
}

// codex／gemini 帳號登入那段的簡稱（列上「已登入（ChatGPT）」「已登入（Google）」；附錄 C 的狀態詞）
export const ACCOUNT_SHORT = Object.freeze({ codex: 'ChatGPT', gemini: 'Google' });
export const GEMINI_UNKNOWN = '不確定（第一次開 gemini 時會問）';

/**
 * 列上的一行（codex／gemini；R16、附錄 C 的狀態詞，#122）：acc＝/api/agents/<id>/account 的回應，method／creds 取自設定。
 * - 選定 key：看憑證庫紀錄（不讀憑證庫）；未指定且環境裡有它的憑證變數＝外部設定
 * - 帳號：codex login status 的結果（逾時＝「查詢逾時」、認不出來＝「不確定」）；gemini 只讀推斷，看不出來＝「不確定（第一次開 gemini 時會問）」
 */
export function cliStatusOf(id, acc, { method = null, creds = {} } = {}) {
  if (!acc) return { text: '檢查中…', cls: 'dim', login: false, needs: false };
  if (!acc.ok) return { text: '不確定', cls: 'dim', login: false, needs: false };
  const L = acc.login || {}, env = acc.auth?.env || [];
  if (method === 'key') return creds?.key?.set ? { text: '使用 API key', cls: 'ok', login: false, needs: false } : { text: '未就緒（還沒存 API key）', cls: 'warn', login: false, needs: true };
  if (!method && env.length) return { text: `外部設定（環境變數 ${env[0].name}）`, cls: 'ok', login: false, needs: false };
  if (L.loggedIn) return { text: L.via === 'apikey' ? '已登入（codex 自己保存的 API key）' : `已登入（${ACCOUNT_SHORT[id] || '帳號'}）`, cls: 'ok', login: false, needs: false };
  if (L.timedOut) return { text: '查詢逾時', cls: 'warn', login: false, needs: false };
  if (id === 'gemini' && L.unknown) return { text: GEMINI_UNKNOWN, cls: 'dim', login: false, needs: false };
  if (L.unknown || L.error) return { text: '不確定', cls: 'dim', login: false, needs: false };
  return { text: '未登入', cls: 'warn', login: true, needs: true };
}

/** 貼上的值粗檢（前端先擋一次；伺服器照樣檢查）：token＝sk-ant-oat01- 開頭；key＝長度 8 以上、只含憑證庫的白名單字元 */
export function pasteError(kind, v) {
  const s = String(v || '').trim();
  if (!s) return '請先貼上';
  if (kind === 'token' && !/^sk-ant-oat01-[A-Za-z0-9_-]{20,}$/.test(s)) return '看起來不是長效 token（應以 sk-ant-oat01- 開頭的一整串）。';
  if (kind === 'key' && !/^[A-Za-z0-9._~+/=-]{8,4096}$/.test(s)) return 'API key 看起來不完整（至少 8 個字元，只能有英數字與 . _ ~ + / = -）。';
  return null;
}

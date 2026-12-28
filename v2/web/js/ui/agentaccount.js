// agentaccount.js — Agent 頁每一列展開後最上面的「帳號區」（spec T-002 R16、R17、R18、D32、D33；版面依 docs/specs/T-002/agent-settings-mock.html）。
// 「登入方式」分段（三家共用、資料驅動：分段來自 /api/agents 的 list[i].auth.methods）＋選中那段的內容（帳號登入／長效 token／API key）
// ＋只在有問題時才出現的警告＋外部設定（環境變數：搬進工作台、刪除環境變數）＋「測試連線」。判斷全在純邏輯 agentauth-map.js。
// 帳號狀態：三家都是 /api/agents/<id>/account（routes/account.js，T-036 S9 合一）——端點只在 endpointsOf 一處，
// 回應經 STATUS[id] 換成同一個 st 形狀。agentpage.js 只用：accountArea(id, ctx)、authAdvancedRow(id, ctx)、fetchAccount(id)、accountFresh(id)、
// lastAccount(id)、agentLogin(id)、hasAccount(id)（Claude 的舊名 fetchClaudeAccount／claudeAccountFresh／lastClaudeAccount／claudeLogin 照留）。
// 每個請求都帶 x-cc-agent: <那一列的 agent>（AG(id)）：以這一列為準，不看目前分頁（AC11.5）。金鑰原文只在貼上時經過前端，送出後就清掉輸入框。
import { h, toast, icon, withIcon } from '../util.js';
import { api } from '../api.js';
import { S } from '../store.js';
import { confirmBox, ask } from './layer.js';
import { slowGet } from './slowget.js';
import { infoTip } from './infotip.js';
import { irow, warnBox, save } from './setform.js';
import { authViewOf, pasteError, SWITCH_NOTE } from '../agentauth-map.js';

// 端點表（AC11.5）：三家都是 /api/agents/<id>/account/*（T-036 S9：Claude 也走這個前綴，舊 /api/account/* 只是伺服器端保留一輪的別名）；token、open 是 Claude 專屬、login 是 codex／gemini 專屬
const CLAUDE_EP = Object.freeze({ status: '/api/agents/claude/account', token: '/api/agents/claude/account/token', key: '/api/agents/claude/account/key', remove: '/api/agents/claude/account/cred-remove', test: '/api/agents/claude/account/test', login: '/api/agents/claude/account/open', logout: '/api/agents/claude/account/logout', import: '/api/agents/claude/account/import', envDelete: '/api/agents/claude/account/env-delete' });
const cliEp = (id) => { const b = `/api/agents/${encodeURIComponent(id)}/account`; return Object.freeze({ status: b, key: b + '/key', remove: b + '/cred-remove', test: b + '/test', login: b + '/login', logout: b + '/logout', import: b + '/import', envDelete: b + '/env-delete' }); };
export const endpointsOf = (id) => (id === 'claude' ? CLAUDE_EP : cliEp(id));
const AG = (id) => ({ agent: id }); // x-cc-agent：這一列的 agent
// 每家給人看的詞（指令名、測試連線用什麼請求）：沒列的 agent 用 id
const CMD = { claude: 'claude', codex: 'codex', gemini: 'gemini' };
const TEST_TIP = { claude: '（haiku）', codex: '（codex exec）', gemini: '（gemini -p）' };
const cmdOf = (id) => CMD[id] || id;

const cache = {}; // { <id>: { a, at } }：上次查到的帳號回應
const FRESH_MS = 15000; // 同一次開設定、重畫時不重跑狀態查詢（帳號狀態很少變；先畫上次結果）
const ui = {}; // { <id>: { replacing: { token, key }, reveal, error, testing, result, requested } }：跨重畫保留（輸入框內容不留）
const uiOf = (id) => (ui[id] ||= { replacing: {}, reveal: false, error: '', testing: false, result: null, requested: false });

/** 上次的結果還算新（15 秒內）：fetchAccount 不會再跑狀態查詢 */
export const accountFresh = (id) => !!cache[id] && Date.now() - cache[id].at < FRESH_MS;
/** 上次查到的帳號（沒有＝null）；列上狀態先用它畫 */
export const lastAccount = (id) => cache[id]?.a || null;
/** 這個 agent 有帳號區（有狀態查詢與分段）：Claude、codex、gemini */
export const hasAccount = (id) => Object.hasOwn(STATUS, id);
/** 查帳號（claude auth status／codex login status／gemini 只讀推斷；都不讀系統憑證庫）：15 秒內查過就回上次結果，fresh 一律重查。中止（換頁、關設定）回 null */
export async function fetchAccount(id, { fresh = false } = {}) {
  if (!fresh && accountFresh(id)) return cache[id].a;
  const a = await slowGet(endpointsOf(id).status, { fresh, agent: id });
  if (a.aborted) return null;
  if (a.ok) cache[id] = { a, at: Date.now() };
  return a;
}
/** 列上「未登入 · 按這裡登入」與帳號那段的「登入」：外部終端（Claude＝claude auth login；codex＝codex login；gemini＝互動式 gemini），指令前面清掉憑證變數 */
export async function agentLogin(id) {
  const r = await api.post(endpointsOf(id).login, id === 'claude' ? { kind: 'login' } : {}, AG(id));
  const cmd = id === 'claude' ? 'claude auth login' : r.command || cmdOf(id);
  toast(r.ok ? `已開啟 ${cmd}，完成後回來按「重新檢查」` : r.error && !r.command ? r.error : `開不了外部終端：請自行在終端機執行 ${cmd}`, { err: !r.ok, ms: r.ok ? 2600 : 6000 });
}
export const claudeAccountFresh = () => accountFresh('claude');
export const lastClaudeAccount = () => lastAccount('claude');
export const fetchClaudeAccount = (o) => fetchAccount('claude', o);
export const claudeLogin = () => agentLogin('claude');

// 帳號回應 → authViewOf 的 st（三家同一個形狀）
const cliStatus = (a) => (a && a.ok ? {
  loggedIn: !!a.login?.loggedIn, identity: '', plan: a.login?.via === 'apikey' ? 'codex 自己保存的 API key' : '', procs: null,
  env: a.auth?.env || [], keystore: a.auth?.keystore || null, platform: a.auth?.platform || S.platform, stale: false,
  error: a.login?.error || '', unknown: !!a.login?.unknown, timedOut: !!a.login?.timedOut,
  logout: !!a.auth?.logout, noLogout: a.auth?.noLogout || '', loginHint: a.auth?.loginHint || '',
} : null);
const STATUS = {
  claude: (a) => (a && a.ok ? {
    loggedIn: !!a.login?.loggedIn, identity: a.login?.email ? `${a.login.email}${a.login.org ? '（' + a.login.org + '）' : ''}` : '', plan: a.login?.method || '',
    procs: a.procs, env: a.auth?.env || [], keystore: a.auth?.keystore || null, platform: a.auth?.platform || S.platform, stale: !!a.stale,
    logout: true, loginHint: '會開一個外部終端跑 claude auth login，完成後回來按「重新檢查」。',
  } : null),
  codex: cliStatus,
  gemini: cliStatus,
};
const methodsOf = (id) => S.agents?.list?.find((x) => x.id === id)?.auth?.methods || [];
const credsOf = (id) => { const c = S.settings?.agents?.[id]?.creds || {}; return { token: c.token ? { set: true, ...c.token } : { set: false }, key: c.key ? { set: true, ...c.key } : { set: false } }; };
// 存了／清了金鑰之後：設定（creds、authMethod）由伺服器寫，重抓一次讓畫面立刻反映
async function reloadSettings() { const r = await api.get('/api/settings'); if (r.ok) S.settings = r.settings; }

/**
 * 帳號區。id＝那一列的 agent；ctx＝{ label, account（claude：/api/account 的回應或 null）, refreshing, changed()（要求重查帳號）, redraw()（重畫這一列）, remote }
 */
export function accountArea(id, ctx = {}) {
  const label = ctx.label || id, methods = methodsOf(id);
  if (!methods.length || !STATUS[id]) return placeholder(label);
  const box = h('div.ag-acct.ag-auth');
  const a = ctx.account;
  if (!a) { box.append(h('div.dim', id === 'claude' ? '檢查中…（會執行 claude auth status）' : id === 'codex' ? '檢查中…（會執行 codex login status）' : '檢查中…')); return box; }
  if (!a.ok) { box.append(h('div.dim', '讀取失敗：' + (a.error || ''))); return box; }
  const u = uiOf(id), redraw = () => ctx.redraw?.(), st = STATUS[id](a);
  const v = authViewOf({ id, label, methods, method: S.settings?.agents?.[id]?.authMethod || null, creds: credsOf(id), st, remote: !!ctx.remote });
  if (ctx.refreshing) box.append(h('div.dim', withIcon('loader-circle', '更新中…（先顯示上次結果）', 'spin')));

  // 分段：點任何一段（含推斷的那段）＝明確選定並立即存檔（一次 POST，D32）
  const seg = h('div.ag-seg', { role: 'group', 'aria-label': `${label} 登入方式` }, v.segs.map((s) => h('button', {
    type: 'button', 'aria-pressed': String(s.pressed), title: s.title, disabled: !!ctx.remote,
    on: { click: async () => {
      if (v.specified && s.pressed) return;
      const r = await save({ agents: { [id]: { authMethod: s.id } } });
      if (!r.ok) return;
      Object.assign(u, { error: '', result: null, reveal: false });
      toast(SWITCH_NOTE, { ms: 3200 }); redraw();
    } },
  }, s.dot ? h('span.ag-dot', { class: s.dot, 'aria-hidden': 'true' }) : null, s.label)));
  box.append(h('div.ag-seg-line', seg, infoTip(v.tip || `點一段＝選定那種方式。${SWITCH_NOTE}。要回到依環境變數決定，用「進階 → 登入方式：不指定」。`, '登入方式的說明')));
  if (v.externalLabel) box.append(h('div.dim', v.externalLabel));

  // 選中那段的內容
  if (v.content === 'account') box.append(accountPart(id, label, st, ctx));
  else if (v.content === 'token' || v.content === 'key') box.append(credPart(id, v, ctx));
  else if (!v.specified) box.append(h('div.dim', `環境變數 ${v.external.find((e) => !e.kind)?.name || ''} 沒有對應的分段：要繼續用它就維持「不指定」。`));

  // 外部設定（D33）：搬進工作台、刪除環境變數（Windows 使用者層）
  for (const e of v.external) {
    const where = e.scope === 'Process' ? '環境變數' : e.scope === 'Machine' ? '系統環境變數（Machine）' : '使用者環境變數（User）';
    const btns = [];
    if (e.canImport) btns.push(h('button', { on: { click: () => importEnv(id, e, ctx) } }, withIcon('import', '搬進工作台')));
    if (e.canDelete) btns.push(h('button.danger', { on: { click: () => deleteEnv(id, e.name, ctx) } }, '刪除環境變數'));
    if (e.hint) btns.push(h('span.dim', e.hint));
    box.append(irow('外部設定', [h('span', `${where} ${e.name}（…${e.tail}）`), ...btns],
      e.kind ? `終端機裡自己開的 ${cmdOf(id)} 也在用它。搬進工作台＝存進系統憑證庫並選定對應的方式，App 開的子行程之後只帶憑證庫那一份；環境變數要不要刪，搬完再問你。`
        : '這個變數沒有對應的分段，工作台不搬它。'));
  }

  for (const w of v.warns) box.append(warnBox(w));

  // 測試連線（分隔線下方）
  const tb = h('button', { disabled: v.testDisabled || u.testing, on: { click: async () => {
    Object.assign(u, { testing: true, result: null }); redraw();
    const r = await api.post(endpointsOf(id).test, {}, AG(id));
    Object.assign(u, { testing: false, result: r }); redraw();
  } } }, withIcon('flask-conical', u.testing ? '測試中…' : '測試連線'));
  const res = u.result ? (u.result.ok ? h('span.ok', `連線成功（${((u.result.ms || 0) / 1000).toFixed(1)} 秒）`) : h('span.danger.ag-err', u.result.error || '失敗')) : null;
  box.append(h('div.ag-sep'), h('div.ag-test', tb, infoTip(`用目前選定的方式送一個很小的真實請求${TEST_TIP[id] || ''}，會用到一點額度。`, '測試連線的說明'), res));
  return box;
}

// 帳號登入那段：已登入＝身份行＋「重新登入」「登出」（gemini 沒有登出：info 提示說明）；未登入＝「登入」；看不出來（gemini）／查詢失敗＝一行說明＋「登入」
const LOGOUT_ASK = {
  claude: '登出 /login 的帳號？所有用帳號登入的 claude 都會被登出（長效 token 與 API key 不受影響）。',
  codex: '登出 Codex CLI 的 ChatGPT 帳號？終端機裡自己開的 codex 也會一起登出（工作台存的 API key 不受影響）。',
};
function accountPart(id, label, st, ctx) {
  const part = h('div.ag-auth-part'), login = () => agentLogin(id);
  if (st.loggedIn) {
    if (st.identity || st.plan) part.append(h('div.ag-id', st.identity ? h('span', st.identity) : null, st.plan ? h('span.ag-chip', st.plan) : null));
    part.append(h('div.ag-saved',
      h('button', { disabled: !!ctx.remote, on: { click: login } }, '重新登入'),
      st.logout ? h('button.danger', { disabled: !!ctx.remote, on: { click: async () => {
        if (!(await confirmBox(LOGOUT_ASK[id] || `登出 ${label} 的帳號？`, { danger: true, ok: '登出' }))) return;
        const r = await api.post(endpointsOf(id).logout, {}, AG(id));
        toast(r.ok ? '已登出' : r.error || '登出失敗', { err: !r.ok }); ctx.changed?.();
      } } }, '登出') : null,
      !st.logout && st.noLogout ? infoTip(st.noLogout, '登出的說明') : null));
    return part;
  }
  if (st.timedOut || st.error) part.append(h('div', { class: st.timedOut ? 'warn' : 'dim' }, st.timedOut ? `${label} 的登入狀態查詢逾時：按「進階 → 重新檢查」再試一次。` : `看不出登入狀態：${st.error}`));
  else if (st.unknown) part.append(h('div.dim', `不確定（第一次開 ${cmdOf(id)} 時會問）`));
  part.append(h('div.ag-saved', h('button.primary', { disabled: !!ctx.remote, on: { click: login } }, '登入'), infoTip(st.loginHint || `會開一個外部終端登入 ${label}，完成後回來按「重新檢查」。`, '登入的說明'),
    !st.logout && st.noLogout ? infoTip(st.noLogout, '登出的說明') : null)); // gemini：看不出登入狀態時也說明怎麼換帳號（AC12.11）
  return part;
}

// 長效 token／API key 那段：已存＝末 4 碼＋（token）剩幾天＋「更換」「移除／清除」；沒存或正在更換＝輸入框（存好才覆蓋舊值，R16）
function credPart(id, v, ctx) {
  const kind = v.content, u = uiOf(id), redraw = () => ctx.redraw?.(), isTok = kind === 'token';
  const part = h('div.ag-auth-part');
  if (v.cred?.set && !u.replacing[kind]) {
    part.append(h('div.ag-saved',
      h('code', isTok ? `sk-ant-oat01-…${v.cred.tail}` : `••••••••${v.cred.tail}`),
      isTok && v.daysLeft != null ? h('span.dim', `剩 ${v.daysLeft} 天`) : null,
      h('button', { disabled: !!ctx.remote || !!v.keystoreOff, on: { click: () => { u.replacing[kind] = true; u.error = ''; redraw(); } } }, '更換'),
      h('button.danger', { disabled: !!ctx.remote, on: { click: async () => {
        const what = isTok ? '長效 token' : 'API key';
        if (!(await confirmBox(`從系統憑證庫移除這組 ${what}？之後新對話會擋下，直到存好新的或改選其他登入方式（${what}本身不會被撤銷）。`, { danger: true, ok: isTok ? '移除' : '清除' }))) return;
        const r = await api.post(endpointsOf(id).remove, { kind }, AG(id));
        if (!r.ok) return toast(r.error || '移除失敗', { err: true });
        toast('已移除'); await reloadSettings(); redraw(); ctx.changed?.();
      } } }, isTok ? '移除' : '清除')));
    return part;
  }
  if (isTok) part.append(irow('① 申請', h('button', { disabled: !!ctx.remote, on: { click: async () => {
    const r = await api.post(endpointsOf(id).login, { kind: 'setup-token' }, AG(id)); // 只有 Claude 有長效 token 那段
    u.requested = !!r.ok; redraw();
    if (!r.ok) toast('開不了外部終端：請自行在終端機執行 claude setup-token', { err: true, ms: 6000 });
  } } }, withIcon('play', u.requested ? '已開啟，請在瀏覽器完成授權' : '開啟 claude setup-token')), '會開一個獨立終端。不要在對話裡用 ! 執行，token 會被寫進對話紀錄。'));
  const off = !!ctx.remote || !!v.keystoreOff;
  const inp = h('input', { type: u.reveal ? 'text' : 'password', placeholder: isTok ? '貼上 sk-ant-oat01-…' : '貼上 API key', autocomplete: 'off', spellcheck: false, disabled: off, 'aria-label': `${ctx.label || id} ${isTok ? '長效 token' : 'API key'}` });
  const eye = h('button.icon', { type: 'button', disabled: off, 'aria-label': u.reveal ? '隱藏' : '顯示', 'aria-pressed': String(u.reveal) }, icon(u.reveal ? 'eye-off' : 'eye'));
  eye.addEventListener('click', () => { // 只換輸入框的型別，不重畫（重畫會清掉剛貼上的值）
    u.reveal = !u.reveal; inp.type = u.reveal ? 'text' : 'password';
    eye.replaceChildren(icon(u.reveal ? 'eye-off' : 'eye')); eye.setAttribute('aria-pressed', String(u.reveal)); eye.setAttribute('aria-label', u.reveal ? '隱藏' : '顯示'); inp.focus();
  });
  const saveBtn = h('button.primary', { disabled: off, on: { click: async (ev) => {
    const val = inp.value.trim(), bad = pasteError(kind, val);
    if (bad) { u.error = bad; redraw(); return; }
    const b = ev.currentTarget; b.disabled = true; b.textContent = isTok ? '驗證中…' : '儲存中…';
    const r = await api.post(isTok ? endpointsOf(id).token : endpointsOf(id).key, isTok ? { token: val } : { key: val }, AG(id));
    inp.value = ''; // 送出後不留在畫面上
    if (!r.ok) { u.error = r.error || '儲存失敗'; redraw(); return; }
    Object.assign(u, { error: '', reveal: false, result: null }); u.replacing[kind] = false;
    toast(isTok ? '已存進系統憑證庫：新開的分頁會用這組 token' : '已存進系統憑證庫'); await reloadSettings(); redraw(); ctx.changed?.();
  } } }, isTok ? '驗證並儲存' : '儲存');
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) saveBtn.click(); });
  const cancel = u.replacing[kind] ? h('button', { on: { click: () => { u.replacing[kind] = false; u.error = ''; redraw(); } } }, '取消') : null;
  part.append(irow(isTok ? '② 貼上並儲存' : 'API key', h('div.ag-field', inp, eye, saveBtn, cancel),
    isTok ? '會先用這組 token 實際打一次 haiku，成功才存進系統憑證庫（不寫環境變數、不寫工作台的檔）；新開的分頁立即生效。'
      : '存進系統憑證庫（不寫環境變數、不寫工作台的檔）。這裡只檢查格式，要確認能不能用請按「測試連線」。'));
  if (v.keystoreOff) part.append(h('div.dim', v.keystoreOff));
  if (u.error) part.append(h('p.ag-err.danger', { role: 'alert' }, u.error));
  return part;
}

// 搬進工作台（D33）：伺服器讀最新值、檢查（token 再實測一次）、存進憑證庫並選定；Windows 使用者層再問要不要刪
async function importEnv(id, e, ctx) {
  const r = await api.post(endpointsOf(id).import, { name: e.name }, AG(id));
  if (!r.ok) return toast(r.error || '搬進工作台失敗', { err: true, ms: 6000 });
  await reloadSettings(); ctx.redraw?.();
  if (r.canDelete) {
    const del = await ask({ title: '已搬進工作台', message: `要刪掉使用者環境變數 ${e.name} 嗎？刪了之後，終端機裡自己開的 ${cmdOf(id)} 就不會再用它。`, ok: '刪除', cancel: '保留', danger: true });
    if (del === true) await deleteEnv(id, e.name, ctx, { confirmed: true });
  } else toast(`已搬進工作台。${r.hint || ''}`, { ms: 8000 });
  ctx.changed?.();
}
async function deleteEnv(id, name, ctx, { confirmed = false } = {}) {
  if (!confirmed && !(await confirmBox(`刪除使用者環境變數 ${name}？終端機裡自己開的 ${cmdOf(id)} 就不會再用它（已開的終端不受影響）。`, { danger: true, ok: '刪除' }))) return;
  const r = await api.post(endpointsOf(id).envDelete, { name }, AG(id));
  toast(r.ok ? `已刪除 ${name}` : r.error || '刪除失敗', { err: !r.ok, ms: r.ok ? 2600 : 6000 });
  ctx.changed?.();
}

/** 「進階」裡的「登入方式：不指定」（R17）：只在已選定時出現；按下＝把 authMethod 鍵刪掉，回到依環境變數與 CLI 自己決定 */
export function authAdvancedRow(id, ctx = {}) {
  const m = S.settings?.agents?.[id]?.authMethod;
  if (!m || !methodsOf(id).length) return null;
  return irow('登入方式', h('button', { disabled: !!ctx.remote, on: { click: async () => {
    const r = await save({ agents: { [id]: { authMethod: null } } });
    if (r.ok) { toast(SWITCH_NOTE, { ms: 3200 }); ctx.redraw?.(); }
  } } }, '不指定（依環境變數與 CLI 自己決定）'), '回到未指定：App 不動子行程的環境，照環境變數與 CLI 自己的登入決定。憑證庫裡存的金鑰不會被刪。');
}

// 沒有帳號區的 agent（日後新增、還沒實作 STATUS 的）：只說它自己會怎麼要求登入
function placeholder(label) {
  // 狀態詞已在列上（「不確定」），這裡不再重複一次（AC11.3：狀態在頁上只出現一次）
  return h('div.ag-acct', irow('帳號', h('span.dim', '登入方式的設定之後的版本補上'), `工作台還不會查 ${label} 的登入狀態。第一次開 ${label} 的分頁時，它會自己要求登入。`));
}

// 用量額度（插件 quota，#57）的純邏輯：不碰檔案、網路、時鐘以外的東西，node 測試直接載入。
// 資料來源 GET https://api.anthropic.com/api/oauth/usage 沒有官方文件，欄位可能隨時改：
// 只讀下面用到的欄位，其餘一律忽略；看不懂的區塊整塊不畫，不報錯。

const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : null);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
const iso = (x) => { const s = str(x); const t = s ? Date.parse(s) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const pct = (x) => { const n = num(x); return n == null ? null : Math.max(0, Math.min(100, n)); };

const KIND_LABEL = { weekly_all: '本週', session: '5 小時' };
const scopeName = (scope) => { const s = obj(scope); return (s && (str(obj(s.model)?.display_name) || str(obj(s.surface)?.display_name))) || null; };

function limitRow(x) {
  const r = obj(x); if (!r) return null;
  const kind = str(r.kind) || '';
  const percent = pct(r.percent);
  if (percent == null) return null;
  const name = scopeName(r.scope);
  // 不認識的 kind 顯示原字串（帶 scope 名稱時附在後面）
  const label = kind === 'weekly_scoped' ? name || kind : KIND_LABEL[kind] || (kind && name ? `${kind}（${name}）` : kind || name || '額度');
  return { kind, group: str(r.group), label, model: name, percent, resetsAt: iso(r.resets_at), severity: str(r.severity), active: r.is_active === true, share: null, eta: null };
}

// weekly_scoped_shares 沒有樣本（假設）：陣列 [{ scope|display_name|model, allowance_percent_of_weekly }] 或物件 { 名稱: { allowance_percent_of_weekly } | 數字 }
function shares(x) {
  const out = new Map();
  const put = (name, v) => { const n = num(obj(v) ? v.allowance_percent_of_weekly : v); if (name && n != null) out.set(name.toLowerCase(), n); };
  if (Array.isArray(x)) for (const it of x) { const o = obj(it); if (o) put(scopeName(o.scope) || str(o.display_name) || str(o.model), o); }
  else if (obj(x)) for (const [k, v] of Object.entries(x)) put(str(obj(v)?.display_name) || k, v);
  return out;
}

// 舊形狀的備援（limits 缺席或 null 時）：{ utilization, resets_at }
const LEGACY = [['five_hour', 'session', '5 小時'], ['seven_day', 'weekly', '本週']];
function legacyRows(r) {
  return LEGACY.map(([key, group, label]) => {
    const w = obj(r[key]); const percent = w && pct(w.utilization);
    return percent == null ? null : { kind: key, group, label, model: null, percent, resetsAt: iso(w.resets_at), severity: null, active: false, share: null, eta: null };
  }).filter(Boolean);
}

const disabled = (o) => o.is_enabled === false || o.enabled === false;
const first = (o, keys) => { for (const k of keys) { const n = num(o[k]); if (n != null) return n; } return null; };

// 金額區塊（extra_usage 有樣本：{ is_enabled, monthly_limit, used_credits, utilization, currency }，金額是 minor units；
// spend 沒有樣本，假設同形）。null、停用、讀不到已用金額 → 整塊不畫
function money(x) {
  const o = obj(x); if (!o || disabled(o)) return null;
  const used = first(o, ['used_credits', 'used', 'spent']);
  if (used == null) return null;
  const limit = first(o, ['monthly_limit', 'limit']);
  return { used: used / 100, limit: limit == null ? null : limit / 100, currency: (str(o.currency) || 'USD').toUpperCase(), percent: pct(o.utilization) };
}

// seven_day_breakdown 沒有樣本（假設）：物件 { claude_code: 70, … } 或陣列 [{ label|surface|name, percent|share }]
const SURFACE = { claude_code: 'Claude Code', chats: 'Chats', chat: 'Chats', cowork: 'Cowork' };
function breakdown(x) {
  let items = [];
  if (Array.isArray(x)) items = x.map((it) => { const o = obj(it); return o && [str(o.label) || str(o.display_name) || str(o.surface) || str(o.name), first(o, ['percent', 'share', 'utilization'])]; });
  else if (obj(x) && !disabled(x)) items = Object.entries(x).map(([k, v]) => [k, num(v) ?? (obj(v) && first(v, ['percent', 'share', 'utilization']))]);
  const out = items.filter((it) => it && it[0] && num(it[1]) != null).map(([k, v]) => ({ label: SURFACE[k] || k, percent: pct(v) }));
  return out.length ? out : null;
}

const reason = (x) => str(x) || str(obj(x)?.message) || null;

export function parseUsage(raw, { plan = null, now = null } = {}) {
  const r = obj(raw) || {};
  const rows = Array.isArray(r.limits) ? r.limits.map(limitRow).filter(Boolean) : legacyRows(r);
  const sh = shares(r.weekly_scoped_shares);
  for (const row of rows) {
    if (row.kind === 'weekly_scoped' && row.model) row.share = sh.get(row.model.toLowerCase()) ?? null;
    row.eta = now == null ? null : exhaustAt(row, now);
  }
  return { plan: str(plan), rows, extra: money(r.extra_usage), spend: money(r.spend), breakdown: breakdown(r.seven_day_breakdown), notice: reason(r.locked_reason) || reason(r.disabled_reason) };
}

// 憑證：claude /login 存的那份 JSON（Keychain 的 password 或 .credentials.json 的內容）。
// 只帶出 accessToken、expiresAt、subscriptionType；refreshToken 絕不帶出（App 不自己刷新）。
// 解析失敗不回傳錯誤訊息：V8 的 JSON.parse 錯誤會引用輸入，等於把 token 印出來
export function parseCreds(text) {
  const s = String(text ?? '').trim();
  if (!s) return { ok: false, reason: 'none' };
  let j; try { j = JSON.parse(s); } catch { return { ok: false, reason: 'unreadable' }; }
  const o = obj(obj(j)?.claudeAiOauth);
  const token = o && str(o.accessToken);
  if (!token) return { ok: false, reason: 'not-subscription' };
  return { ok: true, token, expiresAt: num(o.expiresAt), plan: str(o.subscriptionType) };
}

// 過期（或一分鐘內過期）就不送：claude 沒在跑時 Keychain 裡的 access token 通常已過期，送了只會 401
export const EXPIRY_SKEW_MS = 60e3;
export const tokenExpired = (expiresAt, now) => expiresAt != null && expiresAt - EXPIRY_SKEW_MS <= now;

// 依目前速度預估用完時間：窗口起點＝重置時間－窗口長度，速度＝已用 % ÷ 已過時間。
// 窗口長度只認得 5 小時（session／five_hour）與一週（weekly／seven_day）；窗口剛開始（不到一成）不估，誤差太大
const WINDOW_MS = { session: 5 * 3600e3, five_hour: 5 * 3600e3, weekly: 7 * 86400e3, seven_day: 7 * 86400e3 };
export function exhaustAt(row, now) {
  const win = WINDOW_MS[row?.group] || WINDOW_MS[row?.kind];
  const reset = row?.resetsAt ? Date.parse(row.resetsAt) : NaN;
  const p = num(row?.percent);
  if (!win || !Number.isFinite(reset) || p == null || p <= 0 || p >= 100) return null;
  const elapsed = now - (reset - win);
  if (elapsed < win * 0.1 || reset <= now) return null;
  const at = now + ((100 - p) * elapsed) / p;
  return at < reset ? Math.round(at) : null;
}

// 「複製原始回應」用：遮掉已知的 token、任何 sk-ant- 開頭的字串、名稱像憑證的欄位
const SECRET_KEY = /token|secret|authorization|cookie|password|api_?key|credential/i;
export function scrubRaw(raw, secrets = []) {
  const known = secrets.filter((x) => typeof x === 'string' && x.length >= 8);
  const clean = (v, k) => {
    if (k && SECRET_KEY.test(k)) return '[已遮蔽]';
    if (typeof v === 'string') { let s = v; for (const t of known) s = s.split(t).join('[已遮蔽]'); return s.replace(/sk-ant-[A-Za-z0-9_-]+/g, '[已遮蔽]'); }
    if (Array.isArray(v)) return v.map((x) => clean(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, clean(vv, kk)]));
    return v;
  };
  return JSON.stringify(clean(raw ?? null), null, 2);
}

// codex 的額度（rollout 的 token_count.rate_limits，無官方文件，只讀認得的欄位）：
// { limit_id, limit_name, primary｜secondary: { used_percent, window_minutes, resets_at（epoch 秒）}, plan_type }。
// 窗口已過了重置時間的列不畫（那個百分比是上個窗口的）；全部都過了就給 notice。回 view 的 data 形狀（與 parseUsage 相同）
const codexWindowLabel = (min) => (min === 300 ? '5 小時' : min === 10080 ? '本週' : Number.isFinite(min) && min > 0 ? (min % 1440 === 0 ? `${min / 1440} 天` : min % 60 === 0 ? `${min / 60} 小時` : `${min} 分鐘`) : '額度');
export function parseCodexLimits(info, { now = Date.now() } = {}) {
  const rows = []; let expired = 0;
  for (const rl of Array.isArray(info?.limits) ? info.limits : []) {
    const r = obj(rl); if (!r) continue;
    const id = str(r.limit_id) || 'codex';
    const extra = id === 'codex' ? '' : str(r.limit_name) || id;
    for (const key of ['primary', 'secondary']) {
      const w = obj(r[key]); const percent = w && pct(w.used_percent); if (percent == null) continue;
      const sec = num(w.resets_at); const resetsAt = sec == null ? null : new Date(sec * 1000).toISOString();
      if (sec != null && sec * 1000 <= now) { expired++; continue; }
      const min = num(w.window_minutes);
      const label = codexWindowLabel(min);
      rows.push({ kind: key, group: min === 300 ? 'session' : min === 10080 ? 'weekly' : null, label: extra ? `${extra} ${label}` : label, model: null, percent, resetsAt, severity: null, active: false, share: null, eta: null });
    }
  }
  for (const row of rows) row.eta = exhaustAt(row, now);
  const notice = !rows.length && expired ? '額度已經重置，數字要等下一次對話才會更新' : null;
  return { plan: str(info?.plan), rows, extra: null, spend: null, breakdown: null, notice };
}

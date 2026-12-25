// T-025（CC-71）：claude 提示快取還剩多久的估計（純邏輯，不碰 DOM、不 import 任何模組；node 測試與伺服器端都直接 import 這支）。
// 起點＝清單記錄的 apiTs（最後一筆有用量的 assistant，見 core/agents/claude/jsonl.js），存活 1 小時；
// compact 不是 null＝壓縮後還沒送出下一句（舊快取前綴已不會命中，不顯示倒數）。CC-72、CC-73 接 cacheState。
export const CACHE_TTL_MS = 60 * 60 * 1000;
const CLAUDE = 'claude'; // 沒有 agent 的舊記錄視為 claude（與 agents-map.js 的 LEGACY_AGENT 同值，測試比對）

// conv：清單記錄（至少有 agent、apiTs、compact）；now：毫秒
// → { kind:'none'|'compacted'|'live'|'expired', apiAt, expiresAt, remainMs, minutes, postTokens }
export function cacheState(conv, now = Date.now(), { ttlMs = CACHE_TTL_MS } = {}) {
  const none = { kind: 'none', apiAt: null, expiresAt: null, remainMs: 0, minutes: 0, postTokens: null };
  if (!conv || (conv.agent || CLAUDE) !== CLAUDE) return none;
  const parsed = typeof conv.apiTs === 'string' ? Date.parse(conv.apiTs) : NaN;
  const apiAt = Number.isFinite(parsed) ? parsed : null;
  if (conv.compact) {
    const pt = conv.compact.postTokens;
    return { ...none, kind: 'compacted', apiAt, postTokens: typeof pt === 'number' ? pt : null };
  }
  if (apiAt == null) return none;
  const expiresAt = apiAt + ttlMs;
  if (now >= expiresAt) return { ...none, kind: 'expired', apiAt, expiresAt };
  const remainMs = Math.min(ttlMs, expiresAt - now); // 時鐘偏差（apiAt 比 now 晚）夾在存活時間內
  const minutes = Math.min(Math.ceil(remainMs / 60000), Math.ceil(ttlMs / 60000)); // 無條件進位：剩 30 秒顯示「剩 1 分」
  return { ...none, kind: 'live', apiAt, expiresAt, remainMs, minutes };
}

const pad = (n) => String(n).padStart(2, '0');
const localTime = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const ttlText = (s) => {
  const ttl = s.apiAt != null && s.expiresAt != null ? s.expiresAt - s.apiAt : CACHE_TTL_MS;
  return ttl % 3600000 === 0 ? `${ttl / 3600000} 小時` : `${Math.round(ttl / 60000)} 分鐘`;
};

// state（cacheState 的回傳）→ null（不適用）或 { text, tip, cls }；cls：live／expired／compacted（樣式用）
export function cacheLabel(state) {
  if (!state || !['live', 'expired', 'compacted'].includes(state.kind)) return null;
  const note = `依最後一次回應推估，存活 ${ttlText(state)}；訂閱額度用完時可能只剩 5 分鐘（推測）。`;
  if (state.kind === 'compacted') {
    const k = state.postTokens != null ? `${(state.postTokens / 1000).toFixed(1)}k` : '';
    return { text: k ? `已壓縮（${k}）` : '已壓縮', cls: 'compacted', tip: `壓縮後還沒送出下一句；送出後這個標示會消失。${k ? `壓縮後約 ${k} tokens。` : ''}\n${note}` };
  }
  const at = `最後一次回應：${localTime(state.apiAt)}。`;
  if (state.kind === 'expired') return { text: '快取已過期', cls: 'expired', tip: `提示快取估計已過期，下一句要重寫整段快取。${at}\n${note}` };
  return { text: `快取剩 ${state.minutes} 分`, cls: 'live', tip: `提示快取估計還剩 ${state.minutes} 分。${at}\n${note}` };
}

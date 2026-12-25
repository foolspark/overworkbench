// CC-72：打開快取已過期、上下文又大的 claude 對話時，提示先壓縮或開新對話（純邏輯，不碰 DOM，node 測試直接載入）。
// 畫面在 ui/cachehint.js。快取狀態沿用 cachettl-map.js 的 cacheState（T-025），上下文門檻沿用 sendto-map.js 的 BIG_CTX（CC-77）。
import { cacheState } from './cachettl-map.js';
import { BIG_CTX } from './sendto-map.js';

export const COMPACT_CMD = '/compact';

// 開分頁前的便宜檢查：過期的 claude 對話、這次執行還沒提示過，才值得去查用量。seen：這次 App 執行提示過（或使用者已送出輸入）的對話 id
export function shouldCheck({ conv, now = Date.now(), seen = null } = {}) {
  if (!conv || seen?.has(conv.id)) return false;
  return cacheState(conv, now).kind === 'expired';
}

// usage：/api/conversations/:id/usage 的回應。未知、壓縮後還沒更新（pending）一律視為不大，不提示。門檻含等於（≥ 10 萬）
// → { show, reason:'none'|'seen'|'not-expired'|'small'|'expired-big', tokens }
export function hintPlan({ conv, usage = null, now = Date.now(), seen = null, threshold = BIG_CTX } = {}) {
  if (!conv) return { show: false, reason: 'none', tokens: null };
  if (seen?.has(conv.id)) return { show: false, reason: 'seen', tokens: null };
  if (cacheState(conv, now).kind !== 'expired') return { show: false, reason: 'not-expired', tokens: null };
  const tokens = typeof usage?.tokens === 'number' && !usage.pending ? usage.tokens : null;
  if (tokens == null || tokens < threshold) return { show: false, reason: 'small', tokens };
  return { show: true, reason: 'expired-big', tokens };
}

export const hintText = (usage) =>
  `提示快取估計已過期，這個對話的上下文約 ${Math.round((usage?.tokens || 0) / 1000)}k tokens，下一句要重寫整段快取。建議先壓縮，或開新對話接著做。`;

// 選項：送出 /compact、開新對話、略過。extra（例如 CC-73 的「用詳細接續開新對話」）插在略過前面；icon 是 Lucide 名稱
export function hintActions(extra = []) {
  return [
    { id: 'compact', icon: 'shrink', label: `送出 ${COMPACT_CMD}` },
    { id: 'new', icon: 'plus', label: '開新對話' },
    ...extra,
    { id: 'skip', icon: 'x', label: '略過' },
  ];
}

// tab：{ alive, busy }。busy＝PTY 還在吐字（claude 回應中），送進去會插在回應中間
export function compactPlan(tab) {
  if (!tab || !tab.alive) return { send: false, msg: '這個對話已經結束，沒有送出 /compact' };
  if (tab.busy) return { send: false, msg: '等 claude 回完再壓縮' };
  return { send: true };
}

// 終端 onData 的一段輸入裡有 Enter（使用者送出了一句）
export const isSubmit = (d) => typeof d === 'string' && d.includes('\r');

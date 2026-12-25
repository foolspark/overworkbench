// 「交給 Claude」與「依接續繼續」要送進哪個對話（CC-77；純邏輯，不碰 DOM，node 測試直接載入）
// 上下文超過門檻、或是另一件工作 → 預設開新對話（確認框可改回目前對話）；小對話且同一件 → 目前對話。
export const BIG_CTX = 100000;

// usage：/api/conversations/:id/usage 的回應。未知、壓縮後還沒更新（pending、tokens:null）一律視為不大
export const isBigCtx = (usage, threshold = BIG_CTX) => typeof usage?.tokens === 'number' && !usage.pending && usage.tokens > threshold;

// hasTab：同目錄有沒有開著的對話；issueId 不給＝單純送文字，只看大小
// → { target: 'current'|'new', reason: 'none'（沒有可送的對話）|'big'|'other'（另一件工作）|'same' }
export function pickTarget({ hasTab, usage = null, issueId = '', convIssueIds = [], threshold = BIG_CTX } = {}) {
  if (!hasTab) return { target: 'new', reason: 'none' };
  if (isBigCtx(usage, threshold)) return { target: 'new', reason: 'big' };
  if (issueId && !(convIssueIds || []).some((x) => String(x).toUpperCase() === String(issueId).toUpperCase())) return { target: 'new', reason: 'other' };
  return { target: 'current', reason: 'same' };
}

// 接續的下一步寫「〔我〕開新對話處理 ABC-07（…或貼：處理 ABC-07：標題）」→ 要貼進新對話的文字；不是這種寫法回 null
export function newConvTask(raw) {
  const s = String(raw || '');
  if (!/開新對話/.test(s)) return null;
  const paste = s.match(/貼\s*[：:]\s*(.+?)\s*[）)]\s*$/);
  if (paste) return paste[1];
  const m = s.match(/處理\s*([A-Za-z]{2,5}-\d+)(\s*[：:]\s*[^（(｜]+)?/);
  return m ? `處理 ${m[1].toUpperCase()}${m[2] ? '：' + m[2].replace(/^\s*[：:]\s*/, '').trim() : ''}` : null;
}

// 依接續繼續：下一步是另一件工作優先（新對話要帶抽出的文字），其次看上下文大小
export function pickResume({ usage = null, step = null, threshold = BIG_CTX } = {}) {
  const text = newConvTask(step?.raw);
  if (text) return { target: 'new', reason: 'other', text };
  if (isBigCtx(usage, threshold)) return { target: 'new', reason: 'big' };
  return { target: 'current', reason: 'same' };
}

// 依接續繼續開新對話的預填文字：「目前」多行壓成一行（換行連同前後空白換成一個半形空白），空的就省略該段
export function resumePrefill(ho, task) {
  const done = String(ho?.done ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return `接手前一個對話的工作。${done ? `目前：${done}。` : ''}下一步：${task}。先用一句話確認進度再動手。`;
}

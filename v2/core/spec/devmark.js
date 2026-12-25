// v2/core/spec/devmark.js — 從 spec 開發指示的 prefill 開頭認出模式與編號（T-009）。
// 開頭是 web/js/ui/spec.js 的 devPrompt「請照 <檔> 開發 <id>：」或 autoDevPrompt「請照 <檔> 全自動開發 <id>：」。
// <檔> 可能含空白、反斜線（spec 不在專案底下時 rel() 回絕對路徑），也可能含「：」（標題帶全形冒號，例「T-003_T-001 v3：UI….md」），
// 所以不切第一個「：」，改找最前面的「 (全自動)?開發 <id>：」為準。
// 編號格式同 server/routes/spec.js 收 ticketId 的檢查。
// plugins/handoff/claude/scripts/spec-report-guard.cjs 有同一套判定（hook 不能 import ESM），改一處要兩處同步（spec-report-guard.test.js 有對照測試）。
const HEAD_RE = /^請照 (.+?) (全自動)?開發 ([A-Za-z0-9][\w-]{0,30})：/;

// prefill → { mode: 'auto' | 'dev', id } | null
export function parse(prefill) {
  const m = typeof prefill === 'string' && prefill.match(HEAD_RE);
  return m ? { mode: m[2] ? 'auto' : 'dev', id: m[3] } : null;
}

// 開發指示裡的 spec 檔路徑（相對專案或絕對）；認不出回 null。相關筆記用它找同資料夾的 <id>_報告.html（CC-51）
export function specFileOf(prefill) {
  const m = typeof prefill === 'string' && prefill.match(HEAD_RE);
  return m ? m[1] : null;
}

// ui/spec/toolchain-note.js — 工具鏈（toolchain）子系統的結果面板提示：產出後寫進目標專案 ISSUES.md 的待辦狀態。
// 只由 ui/spec.js 引用（T-040 R9）；外部文字都經 esc() 跳脫。
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 產出後伺服器會在目標專案 ISSUES.md 記一行 ticket（「接續與待辦」插件開著才會）
export function issueNote(r) {
  const i = r.result?.issue;
  if (!i) return '<p class="hint">待辦：還沒寫進 ISSUES.md（「接續與待辦」插件關著時不寫）。</p>';
  if (i.skipped) return `<p class="hint">待辦：${esc(i.skipped)}</p>`;
  if (i.error) return `<p class="hint">待辦：寫 ISSUES.md 失敗：${esc(i.error)}</p>`;
  return `<p class="hint">待辦：${i.created ? '已在' : '已更新'}專案的 <code>ISSUES.md</code>（${esc(i.id)}）。開發時 commit 帶 <code>[${esc(i.id)} AC…]</code>，待辦區就會顯示 AC 進度；撞到規格缺口會寫成那一行的待確認。</p>`;
}

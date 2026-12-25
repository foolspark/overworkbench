// Discover（設定 → 插件的「找插件」卡片）的純邏輯（不碰 DOM；node 測試直接載入）：確認框文字、scope 選項、專案下拉、分頁。

/** marketplace 宣告了安裝指令時的確認框內容：指令全文（不截斷）＋ CLI 給的雜湊；確認後帶同一個雜湊給 --accept-command（D17） */
export const confirmText = (r) => `「${r.id}」的 marketplace 宣告了安裝時要執行的指令：\n\n${r.command}\n\nsha256：${r.sha256}\n\n確認後才會帶這個雜湊執行（claude plugin install --accept-command）。指令或 marketplace 之後又變了，Claude Code 會拒絕並重新顯示。`;

export const SCOPES = [['user', '使用者（所有專案）'], ['project', '專案（寫進專案的 .claude/settings.json）'], ['local', '本機（這個專案、只有自己）']];

/** 已知專案（對話清單的 projectCwd，去重、依名稱排序）：project／local scope 的下拉選項 */
export function knownProjects(convs) {
  const seen = new Map();
  for (const c of convs || []) { const d = c && c.projectCwd; if (typeof d === 'string' && d && !seen.has(d.toLowerCase())) seen.set(d.toLowerCase(), { dir: d, name: c.project || d.split(/[\\/]/).filter(Boolean).pop() || d }); }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 分頁列：總筆數與目前第幾頁（{ total, page, pageSize } 來自 /api/plugins/available） */
export const pagerText = ({ total, page, pageSize }) => `共 ${total} 筆　第 ${page}／${Math.max(1, Math.ceil(total / pageSize))} 頁`;

const KIND_NAME = { skills: 'Skills', agents: 'Agents', hooks: 'Hooks', mcp: 'MCP servers', lsp: 'LSP servers' };
/** 元件明細（GET /api/plugins/details 的 details）怎麼畫：解析得了＝每類一行＋固定多的 token；解析不了＝整段原文（AC11.2，不拋錯） */
export function detailsView(d) {
  if (!d || !d.parsed) return { raw: String(d?.raw ?? '') };
  const lines = Object.entries(KIND_NAME).map(([k, n]) => { const c = d.components[k] || { count: 0, items: [] }; return `${n} ${c.count}${c.items.length ? '：' + c.items.join('、') : ''}`; });
  if (d.tokens.alwaysOn !== null) lines.push(`每個對話固定多 ${d.tokens.alwaysOnText} tokens（Always-on）`);
  return { lines, rows: d.tokens.perComponent.map((c) => [c.name, c.alwaysOn?.text || '', c.onInvoke?.text || '']) };
}

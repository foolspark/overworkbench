// gemini 的 ActionCatalog（spec T-002 R4、附錄 A3；#87）：gemini 分頁的「對話」動作＋還沒存過釘選時的預設釘選。純資料、deep freeze。
// 形狀同 agents/claude/catalog.js；指令文字查 gemini 的 TuiProfile（cmd／key），desc／submit／builtin 由 actions.js 補。
// id 用 g-*（不與 claude 的 b-*、codex 的 x-* 撞；pins 只認 id）；同語意的項目名稱與圖示同 claude 那顆。
// 不收 /resume、/chat resume（在同一個 TUI 裡換 session，分頁不會跟過去、側欄會綁錯）、/restore（會改檔案，不適合一鍵）、/quit。
const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const CATALOG = deepFreeze({
  actions: [
    { id: 'g-mode', icon: 'refresh-cw', name: '切換模式', key: 'cycleMode', group: '對話', desc: 'Shift+Tab：切換核准模式 default → auto_edit → plan' },
    { id: 'g-compress', icon: 'shrink', name: '壓縮對話', cmd: 'compact', group: '對話', desc: '/compress：摘要先前內容以釋放 context' },
    { id: 'g-clear', icon: 'eraser', name: '清空對話', cmd: 'clear', group: '對話', desc: '開新 session；舊 session 仍可從側欄接續（gemini 的存檔唯讀，不歸檔）' },
    { id: 'g-stats', icon: 'chart-column', name: '內容用量', cmd: 'context', group: '對話', desc: '/stats：這個 session 的 token 用量' },
    { id: 'g-model', icon: 'cpu', name: '切換模型', cmd: 'model', group: '對話', desc: '/model：選擇模型' },
    { id: 'g-memory', icon: 'brain', name: '顯示記憶（GEMINI.md）', cmd: 'memory', group: '對話', desc: '/memory show：目前載入的 GEMINI.md 內容' },
    { id: 'g-tools', icon: 'wrench', name: '列出工具', cmd: 'tools', group: '對話', desc: '/tools：gemini 可用的工具' },
    { id: 'g-mcp', icon: 'blocks', name: 'MCP 伺服器', cmd: 'mcp', group: '對話', desc: '/mcp：已設定的 MCP 伺服器與工具' },
  ],
  // 只放 gemini 自己的動作（App 動作有的屬於插件，可能只適用 claude，#86）
  defaultPins: ['g-mode', 'g-compress', 'g-clear', 'g-stats', 'b-terminal', 'b-relay'],
});

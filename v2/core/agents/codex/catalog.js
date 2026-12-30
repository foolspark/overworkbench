// codex 的 ActionCatalog（spec T-002 R4、附錄 A3；#84）：codex 分頁的「對話」動作＋還沒存過釘選時的預設釘選。純資料、deep freeze。
// 形狀同 agents/claude/catalog.js；指令文字查 codex 的 TuiProfile（cmd／key），desc／submit／builtin 由 actions.js 補。
// id 用 x-*（取 codex 的指令名），不與 claude 的 b-* 撞（pins 只認 id）；同語意的項目名稱與圖示同 claude 那顆。不收 /new（會卡在 worktree 選擇器，D16）、/rollout（0.170 不認得，Q9e）、
// /resume、/fork（在同一個 TUI 裡換 thread，分頁不會跟過去）。
const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const CATALOG = deepFreeze({
  actions: [
    { id: 'x-mode', icon: 'refresh-cw', name: '切換模式', key: 'cycleMode', group: '對話', desc: 'Shift+Tab：切換協作模式 Plan ↔ Default（codex 閒置時才有效）' },
    { id: 'x-compact', icon: 'shrink', name: '壓縮對話', cmd: 'compact', group: '對話', desc: '摘要先前內容以釋放 context' },
    { id: 'x-clear', icon: 'eraser', name: '清空對話', cmd: 'clear', group: '對話', desc: '開新 thread；舊 thread 仍可在 codex resume 找到（codex 的存檔唯讀，不歸檔）' },
    { id: 'x-status', icon: 'chart-column', name: '內容用量', cmd: 'context', group: '對話', desc: '/status：目前的模型、token 用量與設定' },
    { id: 'x-model', icon: 'cpu', name: '切換模型', cmd: 'model', group: '對話', desc: '切換模型與思考強度' },
    { id: 'x-rename', icon: 'pencil', name: '重新命名 thread', cmd: 'rename', group: '對話', desc: 'codex 自己的 thread 名稱（分頁與側欄會跟著更新；App 內改名（含 AI 命名）優先）' },
    { id: 'x-review', icon: 'scan-search', name: '審查變更（codex）', cmd: 'review', group: '對話', desc: '/review：codex 內建的程式碼審查（未提交變更、對基準分支或指定 commit）' },
    { id: 'x-diff', icon: 'git-branch', name: '顯示 git diff', cmd: 'diff', group: '對話', desc: '/diff：列出工作目錄的 git 變更（含未追蹤檔）' },
  ],
  // 只放 codex 自己的動作：App 動作有的屬於插件，可能只適用 claude（#86）
  defaultPins: ['x-mode', 'x-compact', 'x-clear', 'x-status', 'x-review', 'b-terminal', 'b-relay'],
});

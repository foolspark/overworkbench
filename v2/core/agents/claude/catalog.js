// claude 的 ActionCatalog（T-002 #79，spec R4）：這個 agent 提供的「對話」動作＋還沒存過釘選時的預設釘選。純資料、deep freeze。
// 動作形狀同 core/actions.js 的內建動作：key＝TuiProfile 的按鍵名、cmd＝指令名（執行與顯示時查分頁的 tui，見 docs/AI/agents-tui.md）；
// desc／submit／builtin 由 actions.js 統一補。id 與順序沿用改動前的 BUILTIN_ACTIONS（使用者存過的 pins 只認 id）。
const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const CATALOG = deepFreeze({
  // icon：前端 SVG 圖示名稱（Lucide，見 tools/icons.mjs 的 NAMES）
  actions: [
    { id: 'b-mode', icon: 'refresh-cw', name: '切換模式', key: 'cycleMode', group: '對話', desc: 'Shift+Tab：切換權限模式（預設 → 自動接受 → plan），可連按' },
    { id: 'b-compact', icon: 'shrink', name: '壓縮對話', cmd: 'compact', group: '對話', desc: '摘要先前內容以釋放 context' },
    { id: 'b-clear', icon: 'eraser', name: '清空對話', cmd: 'clear', group: '對話', desc: '開新局；舊對話會自動歸檔（可在設定關閉）' },
    { id: 'b-context', icon: 'chart-column', name: '內容用量', cmd: 'context', group: '對話', desc: '查看 context 組成' },
    { id: 'b-model', icon: 'cpu', name: '切換模型', cmd: 'model', group: '對話' },
    { id: 'b-rename', icon: 'pencil', name: '重新命名對話', cmd: 'rename', group: '對話', desc: '重新命名目前對話（不帶名稱時自動產生）' },
    { id: 'b-effort', icon: 'sliders-horizontal', name: '思考強度', cmd: 'effort', group: '對話', desc: '調整模型的推理強度（effort）' },
    { id: 'b-advisor', icon: 'user-star', name: '顧問模型', cmd: 'advisor', group: '對話', desc: '設定或開關 advisor 顧問模型' },
  ],
  // 可以含不在目錄裡的 id（App 動作）；不在清單上的（插件關著）由 allActions 濾掉
  defaultPins: ['b-mode', 'b-compact', 'b-clear', 'b-wrap', 'b-kb-extract', 'b-resume-handoff', 'b-terminal', 'b-relay'],
});

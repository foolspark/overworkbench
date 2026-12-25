// OpenAI Codex CLI 的 TuiProfile（spec T-002 R3、附錄 A3、Q4、Q9；#84）：工作台送進 PTY 的 codex TUI 詞彙，純資料。
// 形狀與欄位意義見 docs/AI/agents-tui.md；決策在 web/js/tui-map.js 的純函式，前端從 termInfo 拿這份（不 import adapter）。
const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const TUI = deepFreeze({
  // 沒有 stash／sendNow（D11）：codex 的 Ctrl+S 沒有暫存語意、Ctrl+R 是 reverse-i-search（0.170 實測），
  // Ctrl+Enter 由前端送一般 Enter（tui-map.js 的 sendNowPlan）
  keys: {
    newline: '\x1b\r',   // Alt+Enter（ESC+CR）：換行不送出（Ctrl+J、Shift+Enter 也行）
    cycleMode: '\x1b[Z', // Shift+Tab：切換協作模式 Plan ↔ Default（只在閒置時有效）
    interrupt: '\x1b',   // Esc：中斷（目前只是資料）
  },
  paste: {
    wrapInject: true, // codex 有 paste-burst 偵測：快速逐字寫入會被當成貼上，所以單行注入也包 bracketed paste（Q9d：包起來的 /clear＋Enter 照樣執行）
    imagePath: true,  // 貼上的圖檔路徑會轉成 [Image #N]（Q3）
  },
  // 本文 → Enter 的間隔（毫秒），蓋掉 tui-map.js 的共用值（不寫＝沿用，claude 不寫）。
  // codex 在一段貼上／連續輸入之後的短時間內會把 Enter 當成換行（paste-burst 的 Enter 抑制，量級約百毫秒、確切值隨版本變），
  // 共用值 120ms 太貼邊，取 250ms 保守值；真 codex 的實際門檻沒在這台實測過（實機項目，見 docs/AI/agents.md「已知限制與實機項目」）
  timing: { submitGapMs: 250 },
  // 送出這些＝開新 thread（pty.js 追行後走 _watchNewSession：下一句送出才起算 CLEAR_REBIND_MS，AC3.4）。
  // /clear 可帶名稱；/new 會跳 worktree 選擇器（D16），工作台不注入它，但使用者自己打的也要認
  newSessionCommands: [{ cmd: '/clear', args: true }, { cmd: '/new', args: false }],
  // canonical → slash 指令文字（Q4）。effort／advisor／color 不支援（不寫）；review／diff 是 codex 目錄自己的項目
  commands: {
    compact: '/compact',
    clear: '/clear',   // D16：不是 /new
    context: '/status', // 含 token 用量
    model: '/model',   // 含 effort 選擇
    rename: '/rename',
    review: '/review',
    diff: '/diff',
  },
});

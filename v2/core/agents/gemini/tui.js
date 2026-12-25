// Gemini CLI 的 TuiProfile（spec T-002 R3、附錄 A3、Q0「Gemini 按鍵」、Q4；#87）：工作台送進 PTY 的 gemini TUI 詞彙，純資料。
// 形狀與欄位意義見 docs/AI/agents-tui.md；決策在 web/js/tui-map.js 的純函式，前端從 termInfo 拿這份（不 import adapter）。
const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const TUI = deepFreeze({
  // 沒有 stash／sendNow（D11、AC3.2）：gemini 的 Ctrl+S 沒有暫存語意（0.68 實測無反應，原始碼標 mouse mode）、
  // Ctrl+X 開外部編輯器（0.68 實測），所以 inject 不送 \x13、Ctrl+Enter 由前端送一般 Enter（tui-map.js 的 sendNowPlan）
  keys: {
    // Alt+Enter（ESC+CR）：0.68 預設鍵表 input.newline 有 alt+enter（讀 bundle），但 PTY 直送 \x1b\r 沒在真 gemini 驗過（spec 唯一未驗項目，
    // 實機項目見 docs/AI/agents.md「已知限制與實機項目」）；不行就改成 Ctrl+J（'\n'，同一張鍵表也有）
    newline: '\x1b\r',
    cycleMode: '\x1b[Z', // Shift+Tab：切換核准模式 default → auto_edit → plan（0.68 實測）
    interrupt: '\x1b',   // Esc：中斷（目前只是資料）
  },
  paste: {
    // 單行注入也包 bracketed paste（gemini 支援 bracketed paste，A3）：逐字快速寫入可能被 gemini 當成沒有標記的貼上，
    // 之後馬上來的 Enter 會被當成換行而不是送出。包起來的 /clear＋Enter 會不會被當指令執行沒在真 gemini 驗過（codex 的 Q9d 驗過），實機項目
    wrapInject: true,
    imagePath: true, // 貼上 png 的完整路徑會當圖片附上（Q3，0.68 實測）
  },
  // 本文（貼上）→ Enter 的間隔：與 codex 同理取 250ms，讓 gemini 收完整段貼上再送出（共用的 120ms 太貼邊；實際門檻沒在這台量過）
  timing: { submitGapMs: 250 },
  // 送出這行＝gemini 開新 session（0.68 實測：新檔、隨機 id，不是啟動時 --session-id 給的）→ pty.js 走快照法重綁（Q4、R9）
  newSessionCommands: [{ cmd: '/clear', args: false }],
  // canonical → slash 指令文字（Q4）。rename／effort／advisor／review／color 不支援（不寫）；memory／tools／mcp 是 gemini 目錄自己的項目
  commands: {
    compact: '/compress', // 同語意不同名：canonical 還是 compact，資訊欄的「壓縮」與動作列都送 /compress（AC3.3）
    clear: '/clear',
    context: '/stats',    // 近似：session 的 token 用量
    model: '/model',
    memory: '/memory show',
    tools: '/tools',
    mcp: '/mcp',
  },
});

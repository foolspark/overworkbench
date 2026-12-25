// Claude Code 的 TuiProfile（spec T-002 R3、附錄 A3）：工作台送進 PTY 的 TUI 詞彙，純資料。
// 隨 termInfo 下發到前端（前端沒有 bundler、不 import adapter），決策在 web/js/tui-map.js 的純函式。
// 欄位意義與其他 agent 怎麼填見 docs/AI/agents-tui.md。值＝claude 現況，改了就是改送進 PTY 的位元組（tui-bytes.snap.json 會擋）。
const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const TUI = deepFreeze({
  keys: {
    stash: '\x13',             // Ctrl+S chat:stash：inject 前把輸入框的草稿暫存（送出後 claude 自己還原）；沒有＝不送
    sendNow: ['\x18', '\x13'], // Ctrl+Enter：chat:sendNow 的和弦 Ctrl+X Ctrl+S，分塊送；沒有＝Ctrl+Enter 送一般 Enter
    newline: '\x1b\r',         // Shift+Enter／手機鍵列「換行」：ESC+CR，換行不送出
    cycleMode: '\x1b[Z',       // Shift+Tab：切換權限模式（動作 b-mode）
    interrupt: '\x1b',         // Esc：中斷（目前只是資料，工作台還沒有送它的地方）
    killLineStart: '\x15',     // ⌘⌫（macOS，#140）：Ctrl+U 刪到行首；xterm 對 ⌘⌫ 只送一般 Backspace
  },
  // 輸入框的畫法（#140）：'rules'＝上下各一條整列的 ─ 框線、第一列有提示符號（U+276F）。有這欄才做點擊定位與 ⌘↑↓／Ctrl+Home／End 跳頭尾
  // （web/js/cursorjump-map.js 靠它找框界）；沒有＝不支援
  input: { box: 'rules' },
  paste: {
    wrapInject: false, // inject 單行文字也包 bracketed paste？claude 不包（多行一律包）
    imagePath: true,   // 貼上的圖片檔路徑（bracketed paste）會被當成圖片附上
  },
  // 使用者在輸入列送出這些指令＝開新 session（core/pty.js 追行後快照檔名、監看新檔重綁）。
  // args：帶參數（`/clear 名稱`）也算；claude 只認整行剛好是 /clear
  newSessionCommands: [{ cmd: '/clear', args: false }],
  // canonical → slash 指令文字。內建動作用 cmd 查這張表；查不到＝這個 agent 不支援、動作不顯示
  commands: {
    compact: '/compact',
    clear: '/clear',
    context: '/context',
    model: '/model',
    rename: '/rename',
    effort: '/effort',
    advisor: '/advisor',
    color: '/color', // 資訊欄色塊查這裡（tuiCommand(tui, 'color')）：有才把 /color 送進終端，沒有的 agent 只寫 convmeta（#85）
  },
});

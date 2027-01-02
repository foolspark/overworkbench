# 乾淨的 Terminal 分頁

一個分頁跑使用者自己的 shell，不跑任何 agent。跟 agent 分頁共用同一套 PTY 託管、WS、xterm、共用終端尺寸規則（#49），差別只在「不綁 agent、不綁存檔」。

## 後端

- `v2/core/shell.js` 的 `shellLaunch({ platform, env })`（純函式）決定 spawn 什麼：
  - macOS／Linux：`$SHELL`（必須是絕對路徑，否則 macOS `/bin/zsh`、其他 `/bin/bash`）帶 `-l`（login shell，PATH 與系統終端機一致）。
  - Windows：`powershell.exe -NoLogo`（內建，不假設 pwsh／Git Bash）。**尚未在 Windows 實測。**
  - 環境：`interactiveEnv()` 去掉上層 claude session 的身分變數（否則在這個 shell 裡跑 `claude` 會不寫 jsonl），加 `TERM=xterm-256color`、`COLORTERM=truecolor`。
- `TermManager.startShell({ cwd, cols, rows }, launch?)`（`v2/core/pty.js`）：cwd 不存在退回家目錄（同 agent 分頁，避免 node-pty 在 worker 崩潰）；終端記錄 `kind:'shell'`、`sessionId:null`、`agent:null`、`tui:null`、`title:'Terminal'`。`write()` 對 shell **不追行**（沒有 `/clear` 重綁）。
- `termInfo` 只有 shell 才多帶 `kind` 與 `pid`（PTY 的 pid 是正整數才帶，給資訊欄的 PID 分類）；agent 終端的 termInfo 逐字不變，PTY 有 pid 也不帶（`shell.test.js`、`spec-dev-env.test.js` 有守）。
- WS：`{ t:'start', kind:'shell', cwd, cols, rows }` 走 `server/wshub.js` 獨立的分支：不經 `resolveStart`（不挑 agent、不讀登入方式、不帶 `CC_WB_ASK`），每次都開新的（不像對話會接回同一個終端），不寫 `lastCwd`。cwd：字串路徑、`'last'`＝`state.lastCwd`、`'home'`／空＝家目錄。
- 遠端裝置可以開（使用者定案：與 claude 分頁同等對待），沒有額外閘門。
- 關閉 App 前確認（#68）會把正在輸出的 shell 算成「進行中」。

## 前端

- `tabs.js`：`isShell(t)`、`openTerminal(cwd?)`（省略＝目前分頁的 cwd → `'last'`；沒有 PTY 時 toast，不退回外部終端）、`shellBadge()`（Lucide `terminal`，`--agent-color: var(--dim)`；`square-terminal` 是 codex 的徽章，不共用）。分頁標題 `Terminal · <資料夾名>`。
- 不存進 `openTabs`（只存 sessionId）：Ctrl+R、斷線重連會 attach 回去（PTY 常駐在 PTY 主機行程，見 `workflow.md`），**重開 App 不會恢復分頁**（`cc web --restart` 重啟伺服器後主機仍在，終端由新伺服器領養、分頁重新 attach；前提是舊伺服器的終端本來就跑在 PTY 主機：舊伺服器以 `CC_PTY_HOST=0` 啟動、或主機起不來退回行程內 PTY 時，終端只活在舊伺服器裡，重啟後接不回）。
- 可以拖出成新視窗、拖回合併（#135：搬家用終端 id attach，不靠 sessionId）。關掉放著它的額外視窗＝結束這個 shell（還在執行先問，見 `windows.md`）。
- `app.js` 的 `syncLiveUi`：Terminal 分頁藏用量徽章、模型選單；動作列與特殊鍵列照留。動作列（含「更多」、命令面板的動作）在 Terminal 分頁只列 App 型動作（`tui-map.js` 的 `shellActions`），`runAction` 對 Terminal 分頁的文字／按鍵動作一律拒絕——文字會被直接打進 shell。`tui:null` 讓 `tabTui()` 回 null，Shift+Enter 換行鍵、`inject` 的暫存鍵（Ctrl+S 在 shell 是 XOFF）都不會送。
- 資訊欄：標題用 shell 徽章；不顯示 SESSION，改顯示「PID」分類（`inspector.js` 的 `pidSection`，判斷在 `shellpid-map.js`：`idSectionOf` 選段、`shellPidView` 決定畫不畫）：PTY 的 pid，點一下複製並 toast，沒在跑（`alive:false`）或沒有 pid 就整段不畫；**不受設定「資訊欄顯示 SESSION」控制**。手機版面靠 `.insp .kv.link` 的 44px。不列相關筆記與相關知識；目錄、分支、git 按鈕照常（看 `t.cwd`）。

## 入口

- 新對話框底部「開 Terminal」（用框裡選定的目錄；零 agent 啟用時新對話框本身不開，改用其他入口）。
- 側欄專案群組右鍵（觸控長按）「在這裡開 Terminal」。
- 命令面板（Ctrl+K）只在「動作」區列「開 Terminal」（與動作列同一個動作 `b-terminal`），不再有 `>` 指令版本。
- 動作列：內建 App 型動作 `b-terminal`（`core/actions.js`，`app:'terminal'`、`agents:[]`），在三個 agent 的 `defaultPins`（後面只有 `b-relay`）；已存過釘選的使用者由 `migrate.js` 的 `addNewPins` 補進一次（拿掉後不再補回）。

## 測試

`v2/test/shell.test.js`：`shellLaunch` 各平台、環境變數、`startShell` 的欄位與不追行、agent 終端 termInfo 不變（含 PTY 有 pid）、WS `kind:'shell'` 與 termInfo 的 `pid`（假 PTY）。`v2/test/shellpid.test.js`：PID 分類的選段、顯示條件與 inspector 接線。Electron 自檢可用 `CC_BOOT_SHOT_SCRIPT` 的 `js` 步驟 `import('/js/tabs.js')` 後呼叫 `openTerminal('home')`。

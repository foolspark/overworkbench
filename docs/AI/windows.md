# 多視窗與分頁拖出 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改此模組。上限 150 行。

## 範圍

- 涵蓋：`electron/main.js` 的視窗管理（`startServer`／`createWindow`／`WinCtx`／`wins`／`mainCtx`／`focusCtx`／`ctxOf`、`wireTitlebar`、`wireTabOut`、自檢 `bootTabOut`）、`electron/preload.cjs` 的 `ccWin`、`v2/web/js/winmode.js`（這一頁是主視窗還是額外視窗、只屬於這個視窗的 sessionStorage）、`v2/web/js/winmode-map.js`（純邏輯）、`v2/web/js/tabs.js` 的拖出段落與 `ws:hello` 篩選、`v2/web/js/store.js` 的 `layoutState`／`saveLayout`、`v2/test/winmode.test.js`、`v2/test/fake-claude-tui.cjs`；結束確認（#68）：`electron/main.js` 的 `busyToConfirm`／`askQuit`／`before-quit`／視窗 `close`／自檢 `bootQuit`、`v2/core/quitguard.js`、`v2/core/pty.js` 的 `busy()`／`killAllAndWait()`（#69）、`v2/test/quitguard.test.js`
- 相關 issue：#67（拖出）；#68（關閉 App 前確認：`before-quit`／視窗 `close`，見下方「結束確認」）
- 相關文件：`termshare.md`（同一個終端多個前端）、`remote.md`（遠端畫面）

## 設計決策

- **App 只是前端，視窗狀態不與資料耦合**：額外視窗開了哪些分頁、版面只存在那個視窗的前端（sessionStorage），不寫回任何工作台伺服器（本機或遠端）。主視窗照舊用伺服器的 `openTabs`／`layout`。App 重開只還原主視窗；關掉額外視窗＝分頁消失，PTY 照常留在伺服器。
- **伺服器整個 App 只啟動一次**（`app.whenReady` → `startServer()`）。以前每個視窗各起一台，PTY 互相接不到。macOS `activate` 沒視窗時開新主視窗、接回同一台。
- **每個視窗一個 `WinCtx { win, extra, peerViews, shown, loaded }`**：切換電腦只動自己的 `peerViews`／`shown`，其他視窗不受影響。`remoteOwn`（wc → origin）、`bars`（wc → 頂列）以 webContents 為 key，全域一份即可。遠端 session（`persist:cc-remote`）共用，配對只做一次。
- 標題列 IPC（`cc:titlebar*`）只註冊一次，用 `ctxOf(e.sender)` 反查所屬視窗。選單「重新載入／強制重新載入／回到這台電腦」作用在 `focusCtx()`：`getFocusedWindow()`，App 在背景時退回最近有焦點的（`lastCtx`），再退回主視窗。
- **分頁的身分是終端 id**（#135）：拖出與合併只傳終端 id（`winmode-map.js` 的 `TERM_RE`＝`TermManager` 的 randomUUID），目標只送 WS `attach`（`tabs.js` 的 `adoptTab`），**絕不 `start`**：終端不在了伺服器回 `gone`、什麼都不 spawn——搬家不可能開出新的 agent。所以已結束的分頁、沒有對話 id 的分頁（Terminal、還沒綁定的 codex）都能搬；分頁在 `ws:replay` 依 `m.term` 建立，已結束的補寫前端的結束訊息（不在伺服器緩衝裡）。對話 id 只剩給**舊版遠端頁面**的退路（遠端那台還沒升級：頁面只送對話 id、只認 `?open=`）：preload 照轉 `sessionId`；`cc:tab-out` 只在遠端畫面（`remoteOwn`）上收對話 id，組 `legacyQuery`（`?win=extra&open=`）給那台舊頁面；`cc:tab-drag` 另記對話 id，`cc:tab-in` 回覆時一併帶 `sessionId` 給舊版目標頁面；新版頁面拖曳時也附上對話 id（有的話）。
- **拖出一律交給主行程**：前端只送 `cc:tab-out { id, x, y }`（id＝終端 id）；主行程只憑 `e.sender` 判斷來源（`ctxOf` 找視窗、`remoteOwn` 找是哪台電腦的遠端畫面），不信任送來的 origin。本機 → `createWindow({ extra: true, query: '?win=extra&term=<終端 id>' })`；遠端 → 新視窗本機畫面載 `?win=extra`（空的額外視窗），再 `showPeer` 到同一台電腦、遠端網址帶同樣參數。終端 id 驗 `TERM_RE`、限速 800ms。遠端頁面能叫主行程開出 App 視窗的只有這條與下面的「在新視窗開啟」。
- **切換電腦選單的「在新視窗開啟」**：選單裡每台在線的其他電腦那列尾端一顆 `house-arrow-right`（`peerlist.js` 的 `peerMenuItems(…, openWin)` 給 `side`、`layer.js` 的 `menu()` 畫成 `.mrow` 裡的 `.mside`；打勾那列＝目前這個視窗操作的那台，不加；離線的不加）。條件 `winmode.js` 的 `canPeerWindow()`（與 `canTabOut` 相同：有 `ccWin`、非觸控、非手機版面；cc web／手機不顯示）。前端送 `cc:peer-window { url }`（清單裡那台的網址），主行程先認 `ctxOf(e.sender)`，再經純邏輯 `remote-nav.js` 的 `routePeerWindow` 只認本機伺服器電腦清單裡的（`isPeer`）→ `openPeerWindow`：`createWindow({ extra: true, query: '?win=extra' })` 後 `showPeer` 到那台、載入清單網址本身（**主視窗模式**，與在原視窗切過去的畫面相同，會還原並寫回那台的 `openTabs`；兩個視窗同時看同一台時各自寫、最後寫的蓋掉，與兩個瀏覽器分頁同開一樣，刻意接受）；是這台自己（`isSelf`，遠端畫面裡標「本機」那列）→ 只開本機的空額外視窗；其他一律 `{ ok: false }`。與拖出各自限速 800ms。按鈕畫在哪台電腦送來的頁面上，就要那台的前端也是新版才看得到。
- **切換電腦＝一個視窗對一台電腦（像瀏覽器切 profile）**：使用者在選單點某台電腦（或遠端頁面導覽到另一台／點「本機」），`main.js` 的 `goElsewhere`→`switchTo` 用純邏輯 `remote-nav.js` 的 `planSwitch` 決定：別的視窗的 `shown` 已是目標（本機＝`null`）→ `raiseCtx` 叫它到最前面（最小化先 restore、焦點交給顯示中那層）；沒有 → `openPeerWindow`（與「在新視窗開啟」共用 800ms 限速 `takePeerWinSlot`） 開新視窗，原視窗留在原本那台。脫困路徑不走這條、仍就地切：`dropPeer` 斷線退回本機、選單「檢視 → 回到這台電腦」、`cc:peer-home`。「在新視窗開啟」是明確要第二個視窗，不經 `planSwitch`。
- **原視窗只關分頁、不 kill**：`detachTab` 送 WS `detach`（伺服器把這一頁從共用終端成員拿掉）再 `removeTab`。`closeTab` 才送 `kill`。
- **關掉額外視窗（還有別的視窗時）**：有對話紀錄的分頁照舊只消失、不 kill（側欄再開會接回）；**沒有對話紀錄的**（Terminal、還沒綁定的 codex，`sessionId` 為 null）關了就沒有入口找得回來，跟著視窗結束（`main.js` 的 `closeExtra`）：還在執行的先問（`quitguard.js` 的 `bareTerms`／`closeWindowDialog`，取消＝視窗不關；每次都問、沒有「不再提醒」），已結束的直接收掉。判斷同步，用這個視窗最近一次 `cc:win-terms` 的回報對伺服器的 `terms()`，結束走 `server.killTerm`（＝WS `kill` 同一條路）。只看本機畫面；遠端畫面的分頁在那台電腦上，不碰。最後一個視窗照舊走「結束確認」。自檢沒換掉 `quitAsk` 時一律當確認。
- **`ws:hello` 會帶伺服器上所有活終端**（既有行為：每個前端都接全部）。額外視窗只接自己清單裡的（`cc2.winTabs`）；主視窗照舊全部接上，只跳過自己拖出去的（`cc2.tabsOut`，再開同一個對話時 `ws:started` 拿掉）與其他額外視窗正開著的、且不是主視窗自己也開著的（自己的終端 id 記在 sessionStorage `cc2.mainTabs`，只寫這個視窗、不送 API；`foreignNow()`：額外視窗經 `cc:win-terms` 回報、主視窗開頁前與每次斷線時經 `cc:foreign-terms` 抓，以 `remoteOwn.get(wc) ?? 'local'` 分台，不用網址判斷——自檢的「另一台」跟本機同 origin）。只有一個視窗時兩個集合都是空的，行為不變。
- 額外視窗接 `term` 那個終端用 `adoptTab(id)`（只 attach；`gone`／8 秒逾時回 null 並 toast），接著送一次 `claim`：拖曳就是使用者操作，不必等原視窗離開後的 4 秒寬限期。`term` 讀到就從網址拿掉（`takeTerm`），Ctrl+R 不會把關掉的分頁接回來。
- 遠端畫面（`ccWin.remote`）拖出時不 persist `openTabs`：那是那台電腦自己的分頁清單。之後在同一個遠端畫面開關分頁仍照既有行為寫回（主視窗的遠端畫面本來就與那台電腦共寫 `openTabs`）。

## 拖回合併（拖出的反向）

- 分頁拖到**同一台工作台**另一個視窗的分頁列放開＝移過去（不 kill、接回同一個終端），插入點標記與分頁列內換順序相同（`drop-before`／`drop-after`，判準 `winmode-map.js` 的 `insertSlot`：過分頁中線算後面）。條件同拖出（`canTabOut()`）；已結束與 Terminal 分頁也能合併（#135）。
- **仲裁在主行程**（純邏輯 `createTabMerge`，main.js 的 `tabMerge`）：來源 `dragstart` 送 `cc:tab-drag {id}`（終端 id），主行程記下來源 webContents 與 `termKey`，推 `cc:tab-drag true` 給同一台工作台的其他頁（`pagesOf`，各視窗本機畫面＋遠端畫面）；目標分頁列只在收到它時才接受 dragover（不靠跨視窗的 `dataTransfer.types`）。目標放開 → `cc:tab-in`（`take`：同一次拖曳只接一次、不給來源自己、key 要相同、已拖出的不接；dragend 後 3 秒寬限，因為 drop 與 dragend 到主行程的先後不定）→ `adoptTab(id)`（attach）＋`claim`＋`moveTab` → `cc:tab-in-done` → 主行程才送來源 `cc:tab-moved` → `detachTab`。
- 來源的 dragend 若仍判成拖出（跨視窗 `dropEffect` 不可靠時）：`cc:tab-out` 遇到已被接走回 `{ok:false, merged:true}`，前端不 toast、不開新視窗。反過來拖出先到時 `take` 拒絕。
- 來源是額外視窗且沒有分頁了 → `cc:win-empty` → 主行程只關 `ctx.extra` 的視窗。目標渲染在別的視窗的分頁拖在分頁列上時暫停（`xOver`），否則每秒的 `tabs` 重畫會洗掉標記。`#terms` 的文字拖入排除 `TAB_MIME`。
- 自檢 `CC_BOOT_TABOUT` 第 12 步（#135）：Terminal 分頁拖出再拖回、關掉放著 Terminal 分頁的額外視窗（假 `quitAsk`：取消一次、確認一次 → `attach.closeExtra`）、已結束的分頁拖出、要接的終端已不存在（直接叫 `ccWin.tabOut` 給一個不存在的終端 id）→ `tabout.json` 的 `attach`：同一個終端（shell pid 不變）、伺服器的終端集合不變（`noSpawn`）、格式不對的 id 被拒。
- 自檢 `CC_BOOT_TABOUT` 第 10 步：拖出 M 再拖回主視窗最前面，來源 dragend 用最壞情況（dropEffect none、座標在視窗外）→ `tabout.json` 的 `merge`。真的滑鼠跨視窗拖（OS 層的 dragover／drop 有沒有送到另一個視窗）是實機項目。

## 拖出判定（`tabDropOut`，純邏輯）

- 只在 `canTabOut()`：有 `window.ccWin`（Electron preload；`cc web` 沒有）、非 `body.touch`、非 `isMobile()`。不成立時 document 的監聽一律不動作，分頁列內換順序照舊。
- 視窗內：document 的 `dragover`（分頁自己的 `dragover` 已 `preventDefault` 的不碰）接受分頁拖曳，`drop` 位置不在 `#tabs` 的範圍內就算。
- 視窗外：沒有 drop，看 `dragend`（**capture**，要早於分頁自己的 `dragend` 清掉 `dragTabId`）：`dropEffect === 'none'` 且 client 或 screen 座標在視窗外。視窗內按 Esc 取消位置在內，不算；**在視窗外按 Esc 取消會被當成拖出**（量不到，待實機確認）。
- 新視窗放在放開位置附近，夾在那個螢幕的 workArea 內（`placeAt`）。

## 不變量

- 只有一個視窗時送出的 API／WS 序列與改動前相同（自檢 `CC_BOOT_SHOT_SCRIPT` 包住 `fetch`／`WebSocket.prototype.send` 比對過）。`persistTabs` 主視窗路徑仍是同一個 800ms debounce 的 `saveAppState({ openTabs })`。
- 額外視窗只有四個接觸點：`persistTabs`、`ws:hello` 的排序與篩選、`layoutState`／`saveLayout`、`renderEmpty` 的「恢復上次開著的」（額外視窗不顯示）。其他全域狀態（釘選、收合、最愛…）照樣共用伺服器。
- `mainCtx` 是第一個非 extra 的視窗；主視窗關掉而額外視窗還開著時 `mainCtx = null`、App 不結束（`window-all-closed` 只在非 macOS 全部關掉時 quit）。#68 的結束確認要用 `wins` 走所有視窗。
- `termReports` 在 webContents `destroyed` 時刪；只收 extra 視窗的回報才會進 `foreignTerms`。

## 結束確認（#68）

- 決策是純邏輯 `v2/core/quitguard.js`：`shouldConfirmQuit({ busy, settings, relaunchLock, bootTest })`（只有進行中才問；`confirmQuitBusy === false`、relaunch 鎖的 pid 活著、`CC_BOOT_TEST` 都不問）、`relaunchRunning(file, { read, alive })`、`quitDialog(busy, { kind })`（按鈕 0＝確認、1＝取消也是預設；`checkboxLabel: '不再提醒'`）。
- 「進行中」＝伺服器 `TermManager.busy({ within: 3000 })`：活著且最近 3 秒 PTY 有輸出（`p.onData` 記 `t.lastOutAt`；`[cc]` 提示走 `_out` 不算）。`start()` 回 `busyTerms()`（同步）與 `titled(list)`（補對話標題，終端 title 在重綁後是空的）。只算本機，遠端畫面不算。
- **判斷必須同步**（視窗 `close` 的 `preventDefault` 不能等）：`busyToConfirm()` 讀記憶體的 busy、`settings.data`（伺服器啟動時已載入）、同步讀鎖檔。沒有要問的就完全不碰事件，行為與以前相同。
- `before-quit` 一律先 `preventDefault()`；`asking` 時直接 return（對話框開著再按 ⌘Q 不疊第二個）；不用問或確認後走 `finishQuit()`（＝原本的 shutdown 收尾）。取消＝`quitting` 維持 false。
- 視窗 `close` 只在 `wins.size === 1`（所有視窗中的最後一個，不是主視窗）時問。macOS 用 `close-last` 文案（App 留在 Dock、claude 繼續跑、重開視窗接回，不說「中斷」），確認只放行這一次 close（`ctx.closeOk`），之後 ⌘Q 會再問；其他平台關最後一個視窗＝結束，確認後設 `quitOk` 並直接 `app.quit()`。close-last 對話框開著時按 ⌘Q 會被吞掉（不重放）。
- **收尾要等 PTY 真的結束**（#69）：`finishQuit()` 呼叫 `server.shutdown({ waitPty: true })` → `TermManager.killAllAndWait()`（SIGHUP 後等每個終端的 `onExit`，2 秒沒結束補 SIGKILL 再等 1 秒（Windows 不支援 signal、跳過），一定 resolve；到期仍沒結束的（`pending`）只記 log 照樣結束，那時仍可能 SIGABRT，是有上限的取捨），與收 tailscale serve 同時進行，外層仍是 12 秒上限。原因：直接 `app.quit()` 的話 node-pty 的 native exit 回呼會在 Electron 收掉 Node 環境後才進來，丟 `Napi::Error` → SIGABRT（macOS 跳「意外結束」）。PTY 在 PTY 主機時（預設），`killAllAndWait` 改為對主機送 `kill-all-and-wait`、等回 `kill-all-ack`／`killed`，同樣一定 resolve；主機結束時 PTY 已不在 Electron 行程內。`cc web`（`bin/cc.js`）不帶 `waitPty`，行為不變；只有 `cc web --restart` 觸發的 `shutdown({ release: true })` 會放手主機、不殺 PTY。`shutdown` 只看第一次呼叫的參數，Electron 只能從 `finishQuit` 呼叫。
- Windows 登出／關機：`query-session-end` 有要問的就擋下並問；`session-end`（系統已決定）設 `quitOk`，不讓 App 卡住。macOS 關機／登出走 `before-quit`，取消時系統顯示 App 阻止登出。
- 勾「不再提醒」＝`settings.update(confirmQuitBusy: false)`；設定 → 一般「關閉 App 前確認進行中的對話」可再打開。對話框本身出錯就放行。
- relaunch 鎖讀 `DATA_DIR/relaunch.lock`（`tools/relaunch.mjs` 寫在 `~/.claude/cc-client`，沒設 `CC_HOME` 時是同一個；設了 `CC_HOME` 只看假資料夾）。

## 驗證

- `node --test v2/test/winmode.test.js`：純邏輯＋接線守門（拖出不 kill、canTabOut 條件、start 只有一處、tab-out 取 `remoteOwn`）。
- 「在新視窗開啟」：`node --test v2/test/remote.test.js`（`peerMenuItems` 的 `side`、`routePeerWindow`、IPC 接線守門）；自檢 `CC_BOOT_PEER=1` 的 `peer.json` → `newWin`：本機畫面用真的 `menu()` 點列尾按鈕（本機網址暫時當成清單裡的電腦）、新視窗是額外視窗且切到那台、焦點在遠端畫面；從新視窗的遠端畫面點「本機」只開本機額外視窗；清單外的網址不開。
- 自檢：`CC_CLAUDE_BIN=v2/test/fake-claude-tui.cjs CC_BOOT_TEST=1 CC_BOOT_TABOUT=1 CC_BOOT_SHOT=<資料夾>`（另設拋棄式 `CC_HOME`、假 tailscale）→ `tabout.json`：合成 DragEvent 走真的 drop 路徑，量視窗數、兩邊分頁、PTY id 與假 claude pid、伺服器 `openTabs`／`layout`、選單重新載入只作用在有焦點的視窗、同一對話兩邊 claim 換 owner、遠端畫面（本機當另一台）拖出、切換互不影響、關額外視窗後接回。
- 結束確認：`node --test v2/test/quitguard.test.js`；自檢 `CC_CLAUDE_BIN=v2/test/fake-claude-tui.cjs FAKE_CLAUDE_SPIN=1 CC_BOOT_TEST=1 CC_BOOT_SHOT=<資料夾> CC_BOOT_QUIT=1|skip`（假 `quitAsk` 走真的 before-quit／close）→ `quit.json`；`1` 最後真的「仍要關閉＋不再提醒」結束，之後看 `CC_HOME/cc-client/v2-settings.json` 的 `confirmQuitBusy`；`skip` 證明自檢不跳（有 `quit-asked.json`＝跳了）。原生對話框的顯示與點擊、真的 claude 閒置時會不會被當成進行中、關機／登出、Windows 是實機項目。
- 量不到（實機）：真的滑鼠拖到視窗外放開、Esc 取消、真的另一台電腦（tailnet）、Windows、視窗位置手感。

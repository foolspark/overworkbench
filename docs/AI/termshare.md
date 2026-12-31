# 多個前端共用一個終端的尺寸規則 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改此模組。上限 150 行。

## 範圍

- 涵蓋：`v2/core/termshare.js`（owner 判定，純邏輯）、`v2/server/wshub.js` 的共用終端段落（`shares`／`attachTerm`／`detachTerm`／`takeOver`／`pushSize`）、`v2/core/pty.js` 的 `t.cols`／`t.rows`／`t.screen`、`v2/core/termmirror.js`（重播用的終端鏡像）、`v2/web/js/termshare-map.js`（前端該用哪個欄列數，純邏輯）、`v2/web/js/tabs/share.js`（共用終端段落：`setShare`／`followTab`／`fitTab` 的分支／提示條；T-040 從 `tabs.js` 拆出）、`v2/web/js/api.js` 的 `VIEW`、`v2/web/style.css` 的 `.pane.follow`／`#sharebar`、`v2/test/termshare.test.js`
- 相關 issue：#49；spec `docs/specs/T-001_遠端存取插件.md` 變更紀錄的 v1.5（補記）
- 相關人類文件：無

## 設計決策（為什麼是現在這樣）

- 同一個對話只有一個 PTY（`start` 會接回同一個終端），PTY 只有一個尺寸。每個前端各自 fit、各自送 `size` 的話，PTY 變成「最後送的人」的尺寸，其他前端的 xterm 欄數與 PTY 不同，同一份輸出折行全錯（#49 的現象）。
- **尺寸以最近操作的前端為準**（owner，類似 tmux 的 `window-size latest`）。否決「取最小」：電腦會被口袋裡的手機永遠壓成窄版。
- **伺服器是唯一的仲裁者**：前端不自己猜誰是 owner，只照伺服器給的 `{ cols, rows, owner, shared }` 做。不是 owner 送來的 `size` 伺服器直接丟掉，所以前端判斷錯了也改不到 PTY。
- **接手在伺服器處理 `in` 時判定**（`isUserInput`），不在前端的 `feed()`：`inject()` 不經 `feed()`、兩條路都不必改（易回歸區），而且 xterm 的自動回覆也走 `in`，要濾就得在同一個地方濾。點終端與提示條按鈕沒有輸入，另送明確的 `claim`。
- **owner 離開後有 4 秒寬限期**（`OWNER_GRACE_MS`）：owner 那一頁按 Ctrl+R 或斷線重連時，不可以讓另一個裝置趁空檔被升成 owner、把 PTY 改成自己的尺寸再被搶回去。「同一頁」靠 `view`（`sessionStorage` 的 `cc2.view`，連上後第一則 `hi` 帶給伺服器）認。
- 不是 owner 的前端用 `term.resize(cols, rows)` 套 PTY 尺寸、不縮放字級：字級不變，放不下就捲動。提示條佔的高度由面板的 `top` 讓出來——這時不 fit，讓位不會改到 PTY 尺寸；變回 owner 時先收提示條再 fit。

## 資料流 / 呼叫順序

```
接上：start（新終端）／start（接回）／attach → attachTerm(c, t) → join() → 回 started／replay，都帶 size:{ cols, rows, owner, shared }；其他前端收 tsize
輸入：in → isUserInput(d) 才 takeOver(c, id) → claim() → 有換人就對所有接著的前端推 tsize → 位元組照常寫進 PTY
       新 owner 的前端收到 owner:true → setShare() → 收提示條 → fitTab() → 送 size（sentCols 已作廢，一定會送）
點終端／按「改用這個裝置的寬度」：前端送 claim{id} → takeOver（同上）
size：mayResize()（是 owner）才 terms.resize()；尺寸真的變了才推 tsize。其他人送的丟掉
離開：ws close／detach → detachTerm → leave()；走的是 owner 就起寬限計時器 → settle()：只剩一個前端才讓它接手
前端：ws:started／ws:replay（先 setShare 再寫重播內容）／ws:tsize → tab.share → termPlan(share)
       fit    → 原本的 fitTab（fit、尺寸有變才送 size）
       follow → followTab：.pane.follow、term.resize(PTY 尺寸)、sentCols 作廢、游標列捲進可視範圍
```

## 不變量與隱藏耦合

- **只有一個前端時，送出的 `size` 序列與沒有這套規則時相同**：`fitTab()` 在 `fit` 模式下一行都沒改，`tsize` 只在 follow ↔ fit 轉換時才觸發 fit。改這一塊後用自檢腳本比對序列（見「驗證」）。
- `tab.share` 是 `null`（還沒收到狀態）時當 owner 處理：照舊 fit、送 `size`，由伺服器決定收不收。不要改成「不知道就不送」，單一前端的第一筆 `size` 會晚一拍。
- **owner 只因使用者操作換人**。例外（#67，`docs/AI/windows.md`）：分頁拖出成新視窗時，新視窗打開那個對話後送一次 `claim`——拖曳本身就是使用者操作，不必等原視窗 `detach` 後的寬限期。`isUserInput` 排除的東西：焦點回報 `ESC[I`／`ESC[O`（`activate()` 呼叫 `term.focus()` 就會送，一接上就發生）、CPR／DSR／DA／DECRPM／視窗尺寸回報、OSC／DCS 回覆（重播舊輸出時 xterm 會回答裡面的查詢）、滑鼠回報（滑過就送）。拿不準的當「不算」。帶修飾鍵的 F3（`ESC[1;2R`）長得跟 CPR 一樣，會漏判（可接受）。
- 接手掛在面板的 `click`，不掛 `focus`／`pointerdown`／`touchstart`：程式會自己 focus；觸控一滑就接手的話「可左右捲動」永遠做不到。
- 四個會 fit 的地方（`activate`、`applyTermSettings`、`ws:replay`、`#terms` 的 ResizeObserver）都經過 `fitTab()`，分支只寫在那裡。手機的螢幕鍵盤避讓也是經 ResizeObserver，所以不是 owner 時鍵盤彈出不會送 `size`。
- **重播內容是伺服器鏡像的序列化狀態**（#152，`v2/core/termmirror.js`）：每個終端一份 `@xterm/headless`（回看 5000 行），`_out` 寫進去、`resize` 排在之前的輸出之後才套；`snapshot()`＝已解析狀態（回看＋畫面＋alternate screen＋模式）＋還沒解析的原始輸出，同步回傳，接上當下不漏已廣播的輸出。serialize 外掛不還原滑鼠 SGR 編碼（`?1006`／`?1016`）與游標隱藏（`?25`），鏡像用 parser hook 自己追、補在尾端——少了 SGR 編碼，`tui: fullscreen` 的 claude 收不懂滾輪。不要退回「原始輸出尾段」：會被重畫擠掉舊內容、切在序列中間、丟掉開頭設的模式。
- `ws:replay` 要先 `setShare()` 再 `term.write(m.d)`：重播內容要照 PTY 的欄數排。不在前景的分頁收到 `tsize` 也要馬上 `term.resize()`，之後的輸出才不會照舊欄數排。
- `.pane.follow > .xterm { width: max-content }`：xterm 的 `.xterm-screen` 有明確的像素寬高，`.xterm` 縮到內容寬之後，面板（`overflow: auto`）才量得到要捲多寬，xterm 自己的垂直捲軸也才貼著內容。
- 觸控：`body.touch .pane` 是 `touch-action: pinch-zoom`（上下滑由 `softkeys.js` 換成 `term.scrollLines`）；follow 時加 `pan-x`，左右滑交給瀏覽器捲面板。`softkeys.js` 的 touchmove 遇到左右為主的滑動本來就放手，兩者共存，不必改它。
- 提示條 `#sharebar` 只有一條、跟著目前分頁；高度是 CSS 變數 `--share-h`（桌面 32px、手機版面 56px，乘 `--fs`），`#terms.sharing .pane.follow` 的 `top` 用同一個變數讓位，不用 JS 量。
- 伺服器的 `shares` 以終端 id 為 key，終端關掉時經 `TermManager` 的 `onKill` 清掉（不論從 WS `kill` 還是刪除對話的路由）。
- **同一頁斷線重連**：斷線期間 `fitTab()` 送的 `size` 會排進佇列，重連後比 `attach` 早到伺服器、還不是成員所以被丟掉。`ws:hello` 把既有分頁標成 `resync`，`ws:replay` 發現自己是 owner 而 PTY 尺寸與 `sentCols`／`sentRows` 不同就作廢記錄、重送一次。只在重連時比對：平常拿 `tsize` 來比會跟自己連續送出的 `size` 打架。
- 同一頁的新連線比舊連線的 close 先到（Ctrl+R）：接上當下不給 owner，舊連線關掉時 `leave()` 直接交給同 `view` 的那一條（不等寬限期）。
- WS client 的 `c.id` 是每條連線一個流水號；`c.view` 只用來認重連，沒帶（舊前端、測試）就是空字串、不互相認。

## 外部介接契約（WS 訊息）

- 前端 → 伺服器：`{ t:'hi', view }`（連上後第一則）、`{ t:'claim', id }`；`size` 的格式不變，但只有 owner 的生效。
- 伺服器 → 前端：`{ t:'tsize', id, cols, rows, owner, shared }`；`started`／`replay` 多一個 `size:{ cols, rows, owner, shared }`。
- `start({ ownerGrace })`：測試用，縮短寬限期。

## 驗證

- `node --test v2/test/termshare.test.js`：純邏輯＋兩個 WS client 接同一個終端（假 PTY）。
- `node --test v2/test/termmirror.test.js`：重播內容寫進新的 headless 終端後，最早的行、alternate screen、滑鼠模式、改尺寸後的折行都要對。
- 雙前端實測：Electron 自檢視窗當一個前端，`CC_BOOT_SHOT_SCRIPT` 的 `js` 步驟在頁面內再開一條 `new WebSocket`（token 在 `meta[name="cc-token"]`）扮演另一個尺寸的前端；假 claude（`CC_CLAUDE_BIN`）要會在 resize 時照新欄數重畫，否則看不出折行對不對。
- 單一前端的 `size` 序列：`js` 步驟包住 `WebSocket.prototype.send` 記下 `start`／`size`，跑同一段操作（開對話、開關資訊欄與側欄），改動前後比對。

## 已知的坑 / 限制

- 真機沒驗過：手機與電腦實際互相接手、手機上左右滑的手感、iOS 的 `touch-action: pan-x` 與螢幕鍵盤同時出現時的行為。
- 跟著別人的尺寸、而自己的面板比 PTY 矮時，上下只會自動把游標列留在可視範圍；觸控的上下滑仍然是回看緩衝，沒有手勢可以看被切掉的最上面幾列（按提示條的按鈕接手即可）。
- owner 離開後還有兩個以上的前端時沒有 owner：大家都照原尺寸顯示、都看得到提示條，等下一個操作的人。
- 複製分頁（瀏覽器的 Duplicate tab）會連 `sessionStorage` 一起複製，兩頁的 `view` 相同：owner 那一頁關掉時，複製出來的那一頁會直接接手（接上當下不會搶）。
- 寬限期內唯一剩下的前端是「不是 owner、也沒有別人」：照原尺寸顯示、沒有提示條，最多 4 秒；這段時間輸入或點終端一樣可以馬上接手。
- 在不是 owner 的前端上圈選文字也算「點終端」，會接手。
- 伺服器不知道前端的分頁是不是在前景：新 owner 的那個分頁不在前景時（例如動作注入到背景分頁），PTY 尺寸要等它切到前景才會改。

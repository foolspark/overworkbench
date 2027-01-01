# 手機版面與觸控輸入 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改此模組。上限 150 行。

## 範圍

- 涵蓋：`v2/web/js/mobile.js`（版面開合）、`v2/web/js/ui/layer.js` 的底部面板（`openLayer({ sheet: true })`）與 `palette.js` 的「更多」底部面板、`dragsort.js` 的觸控拖曳、`v2/web/js/termscroll.js`＋`termscroll-map.js`（終端「捲到最下面」浮動按鈕，桌面也用）、`v2/web/js/longpress.js`＋`longpress-map.js`（觸控長按開右鍵選單）、`v2/web/js/softkeys.js`＋`softkeys-map.js`（特殊鍵列與它的設定清單、螢幕鍵盤避讓、觸控捲動）、`v2/web/js/termtext.js`＋`termtext-map.js`（「選取文字」檢視，#59）、`ui/actionbar.js` 的手機版面不拖曳、`v2/web/style.css` 尾端的手機區塊與 `body.touch`／`html.kb-open` 規則、`electron/main.js` 的自檢段落
- 相關 Spec：`docs/specs/T-001_遠端存取插件.md` 的 R10、R11、D10
- 相關人類文件：無

## 設計決策（為什麼是現在這樣）

- 手機與桌面共用同一套頁面（D10）：零 bundler、純 vanilla 的前提下只維護一套。否決：另做一套手機頁。
- **兩個獨立的條件，不要混用**：
  - 版面看寬度，外加手機橫向：`(max-width: 768px), (pointer: coarse) and (max-height: 500px)`（`mobile.js` 的 `MOBILE_MQ`／`isMobile()`，與 `style.css` 的 `@media` 是同一個條件）。不看 user agent、不分遠端與本機。
    第二段是 #47 的裁定：手機橫向的 CSS 寬度多半超過 768px（844×390、932×430），只看寬度會落到桌面三欄、終端只剩約 244px 寬。「觸控且高度 ≤ 500px」只認手機橫向；平板（高度 > 500px）與桌面用滑鼠的矮視窗維持桌面版面。
  - 觸控輸入看指標：`(pointer: coarse)` → `body.touch`。平板橫向（寬、觸控）要有鍵列；桌面窄視窗用滑鼠時不該有。
- 手機的開合狀態只掛在 body class（`m-side`＝側欄抽屜、`m-insp`＝資訊欄圖層），不寫進 `S.app.layout`：layout 存在伺服器、桌面與手機共用，手機上開關不可以改到桌面記住的狀態與寬度。
- 抽屜與資訊欄是蓋在上面的圖層，不改 `#terms` 的大小，所以開合不必重新 fit 終端。
- 手機版面一律點一下就開對話，蓋過設定裡的「雙擊開啟」（觸控連點不可靠）。
- xterm 6 沒有內建觸控捲動：自己把單指上下位移換成 `term.scrollLines`，沒有慣性。

## 資料流 / 呼叫順序

```
特殊鍵列：touch → createRepeater（放開才送；方向鍵長按連發）→ softKeySeq(id, { appCursor }) → tabs.js 的 feed(tab, 序列) → WS in → PTY
鍵列設定（#55）：齒輪鈕 click → openSoftKeySheet()（openLayer sheet）→ 把手／長按整列 holdToSort(axis y) → 落定 saveSoftKeys({ softkeyOrder })
          眼睛 → saveSoftKeys({ softkeyHidden: toggleSoftKeyHidden(...) })；存成功 → bus 'app' → 鍵列（visibleSoftKeys 變了才重畫）與清單重畫
          畫鍵列一律照 visibleSoftKeys(S.app.softkeyOrder, S.app.softkeyHidden)
還原預設：清單底部或設定 → 終端「手機特殊鍵列」→ softkeys.js export 的 resetSoftKeys()（兩欄一起存 null）
螢幕鍵盤：visualViewport resize／scroll → keyboardInset() → html.kb-open＋--vvh／--vvtop → body 釘在可視範圍
          → #terms 變矮 → tabs.js 既有的 ResizeObserver 重新 fit → WS size（60ms 防抖、尺寸沒變不送）
          （同一個終端還開在別的裝置、而且這個裝置不是 owner 時不 fit、不送 size，見 termshare.md）
觸控捲動：touchmove（單指、上下為主、超過門檻）→ panLines() → term.scrollLines
點連結：touchend（單指、沒滑動、500ms 內）→ linkAtPoint() → 有網址就 preventDefault()＋openWebLink()；沒有就照常聚焦終端
捲到最下面（#54）：各分頁 term 的 onScroll／onWriteParsed／onResize／buffer.onBufferChange（tabs.js 建分頁時 bus 'tab-created'）＋ bus 'active'
          → 只在是目前分頁時 rAF 一次 → showScrollBottom(buffer.active) → #scroll-bottom.hidden；按下 → term.scrollToBottom()
長按選單：元素 pointerdown（touch）→ createLongPress 計時 500ms；之後的 move／up／cancel／dragstart／scroll／touchend／click 掛 window capture
          → 到點呼叫與右鍵相同的 open(x, y)；放開時擋 touchend 的預設行為（不補發 mousedown／click）
底部面板（#58）：openLayer({ sheet: true }) → .layer.sheet（手機區塊的 CSS：貼底、::before 佔 12% 露出背景）→ 點背景（layer 的 mousedown）或標題列 x 關閉
          html.kb-open 時 .layer.sheet 改 fixed、對齊 --vvtop／--vvh（鍵盤上方）
「更多」：actionbar.js → openPalette('action', '', { lock: true }) → 手機版面時 sheet：標題「全部動作」＋x、不渲染搜尋列、不 focus
          釘選列拖曳 → holdToSort(axis y) → savePins(next)（寫 pinsByAgent[分頁 agent]，T-002 #79）→ loadActions → bus 'actions' → 動作列重畫
版面：#side-toggle → toggleDrawer()；開了對話（bus 'conv-open'）或 #layers 長出新圖層 → closeDrawer()
```

## 不變量與隱藏耦合

- **特殊鍵列送的每個鍵都走 `tabs.js` 的 `feed()`**（所有進 PTY 的輸入的同一個咽喉），不直接寫 PTY、不帶「來自剪貼簿」旗標、不加 bracketed-paste 標記：escape 序列與控制字元進了貼上去重，連按方向鍵的第二下會被吃掉（見 `CLAUDE.md`「貼上與輸入」）。`softkeys.test.js` 讀原始碼守這一條。唯一例外是貼上鍵（見下一條）。
- **貼上鍵（#50，標籤「貼上」、`id: 'paste'`；不寫 Ctrl+V——不送快捷鍵，各平台都是讀這台裝置的剪貼簿）不送 `\x16`**（claude 的 Ctrl+V 讀的是電腦那端的剪貼簿），`fire()` 在算序列之前分出去呼叫 `tabs.js` export 的 `pasteInto(tab)`——跟 Ctrl+V／⌘V／右鍵「貼上」同一條：帶 `fromPaste` 進 800ms 去重、含換行包 bracketed、圖片走 `pasteImages`。剪貼簿 API 必須在使用者手勢裡同步呼叫才會跳 iOS 的「貼上」泡泡：`fire` 在 pointerup 處理函式裡同步跑（`rep.up()`），`pasteInto` 的第一個 await 就是 `navigator.clipboard.read()`。只讀一次（`paste-map.js` 的 `readClipboard`：有 `read()` 就從 `ClipboardItem` 取 `text/plain`，沒有 `read()` 才 `readText()`；`NotAllowedError` 不重試）。`navigator.clipboard` 只在安全來源可用：Tailscale serve（https）可以、`http://<區網 IP>` 不行，讀不到一律 toast 原因（`pasteErrorText`）。剪貼簿的文字是空的就貼圖片、同一項有多種圖片格式先挑 claude 認得的；讀到空的 toast `EMPTY_PASTE_TEXT`（#62）。
- **系統的「貼上」（#62）**：長按選單、鍵盤上的貼上只發 `paste` 事件。`tabs.js` 的 capture 一律不交給 xterm；觸控裝置（`body.touch`）上由它經 `readPasteData(e.clipboardData)` 貼文字或圖片，1 秒內有 `pasteInto`（實體鍵盤 ⌘V）就當同一次。HEIC 等 claude 不收的格式由 `toClaudeImage` 轉 JPEG（長邊 ≤ 2048）再上傳。
- 鍵列的「換行」送 `ESC`＋`\r`，與桌面 Shift+Enter 相同（claude 換行不送出）；螢幕鍵盤的 Enter 一律是 `\r`＝送出，沒有別的換行方法。
- **鍵列預設順序（#56 使用者留言、#55 追加）**：鍵盤、動作、Esc、Tab、貼上、上傳、選取（#59）、上下左右、Home、End、換行、齒輪、Enter。只改預設：已存 `softkeyOrder` 的人順序不變，新加的鍵（動作、Tab、齒輪、選取、上傳）依 `SOFT_KEYS` 順序接在他們順序的最後（Enter 之前）。
- **「模式」（Shift+Tab）已移到動作（#66）**：`SOFT_KEYS` 沒有 `shift-tab` 了，存過的 `softkeyOrder`／`softkeyHidden` 裡的 `shift-tab` 由 `mergeSoftKeyOrder`／`normalizeSoftKeyHidden` 當不認得的 id 丟掉。改成內建的**按鍵型動作** `b-mode`（`core/actions.js`：帶 `key: '\x1b[Z'`、不帶 `text`；只有內建能帶 `key`，`normalizeAction` 不保留）：`runAction` 遇到 `key` 直接 `feed(tab, key)`——不經 `inject`（會先送 `\x13` 暫存草稿、還會補 Enter）、觸控裝置不 focus。claude adapter 的 `catalog.defaultPins` 含 `b-mode`（只影響還沒存過釘選的人；T-002 #79 起釘選是 `pinsByAgent`，舊 `pins` 原樣搬成 `pinsByAgent.claude`，不補 `b-mode`）；桌面與手機規則相同。
- **Enter 常駐在鍵列右緣**：`SOFT_KEYS` 的 `last: true`，`mergeSoftKeyOrder` 不管存檔把它排到哪都排在最後；CSS `position: sticky; right: 0` 釘住不跟著捲走（box-shadow 第一層把右側內距塗成底色）。清單裡沒有把手、不在 `holdToSort` 的 `items`（別的鍵拖過去也不跟它換位），但可以隱藏——隱藏後鍵列就沒有固定最右的那一顆。
- 鍵列沒有 Ctrl+C（#50 移除，很少用；中斷 claude 用 Esc），存檔裡的 `ctrl-c` 會被 `mergeSoftKeyOrder` 丟掉。Tab 也在 #50 移除過，#55 追加時加回（送 `\t`、不連發）。
- 鍵列的非連發鍵是「放開才送」：鍵列可以橫向滑動，按下就送會在滑動時誤送 Esc／Enter。
- 程式開了 application cursor keys（DECCKM）時方向鍵與 Home／End 送 `ESC O x`，否則 `ESC [ x`（Home＝`H`、End＝`F`），與實體鍵盤經 xterm 6 送出的一致。claude 的輸入框沒開 DECCKM，`ESC[H`／`ESC[F` 在多行草稿裡跳到「目前這一行」的行首／行尾（#52 實測）。
- **「捲到最下面」按鈕（#54）不送任何東西進 PTY**：不經 `feed()`、不呼叫 `focus()`；`pointerdown`／`mousedown` 擋預設行為，終端有焦點時不失焦、沒焦點時不被叫出鍵盤（`termscroll.test.js` 讀原始碼守）。只有一顆、掛在 `#terms` 底下而不是 `.pane` 裡：`.pane.follow` 是 `overflow: auto` 會把它捲走，pane 上的 click 會送 claim（#49）、還有 mouseup 複製與右鍵選單。鍵列在 `#terms` 外面，按鈕蓋不到；觸控裝置上 44×44（`body.touch`），桌面 34×34。
- **Shift＋左方向鍵（`id: 'shift-left'`）**：codex 回答問題、編輯排隊訊息用的 `⇧←`。固定送 `\x1b[1;2D`，不隨 application cursor keys 改變（同 xterm 6）；不連發。存過順序的裝置上，它接在最後、Enter 之前。
- **觸控點連結（`chat-links.js` 的 `linkAtPoint`）**：對 `.xterm-screen` 派發不冒泡的 `mousemove`，讓 xterm 自己找連結，再讀 `tab.hoveredLink`（一般網址與 OSC 8 共用）。不可改成冒泡，否則開了滑鼠回報的 TUI 會收到座標；不可補發 `mouseleave`，xterm 記著上一格，同一格再點會找不到。`window.open` 要留在 `touchend` 裡同步執行，iOS 才不當成彈出視窗。只開 http(s)，檔案路徑不是連結。桌面與觸控都走 `tabs.js` 的 `openWebLink`，帶著網址開：xterm 預設先開 `about:blank` 再填網址，會被 Electron 的 `setWindowOpenHandler` 擋掉。
- **「選取文字」檢視（#59，`termtext.js`）**：xterm 的文字在觸控上圈選不了（沒有選取手勢、單指滑動是捲動、終端不可加長按），鍵列的「選取」鍵把目前分頁的緩衝區攤成原生可選取的 `<pre>`（`user-select: text`），交給 iOS／Android 的長按選取與系統「拷貝」；標題列有「重新整理」（重取快照，留在使用者在檢視裡讀到的位置；原本在最底就跟到新的最底）與「複製全部」（先在手勢內走 `navigator.clipboard.writeText`，失敗才退回 `copyText`——iOS 上 `copyText` 的 readonly textarea＋`select()` 可能選不到東西）。圖層用一般的 `openLayer`（手機版面全螢幕，**標題列與按鈕在底部**——#64，拇指搆得到；`style.css` 手機區塊的 `.box.termtext` 用 `order` 對調，頂端安全區改由內容區撐、底部列留 Home 指示條；平板與桌面是寬對話框，標題列照舊在上），不送任何東西進 PTY（自檢量過 `in` 0 筆）。**開啟時讓終端失焦、pointerup 也不補焦點**：螢幕鍵盤留著的話，打的字會穿過唯讀檢視送進底下的 claude（code review 抓到）。只取開啟當下的快照，開啟時捲到終端目前 viewport 頂端那一行（沒往上捲過就到最底）。文字整理在 `termtext-map.js` 的 `bufferText`：續列（`isWrapped`）接回同一行、每行去尾端空白、去尾端空白行；**全形字在列尾放不下會留一個空格子**，`translateToString(false)` 畫成空白，要看最後一格 `getChars() === ''` **而且下一列第一格是寬字元**（`getWidth() === 2`）才去掉（自檢實測過，不處理的話每個換列處多一個空白；擦掉的格子 `getChars()` 也是 `''`，只看第一個條件會把真的間隔吃掉）。跟齒輪鈕一樣在 **`click`** 才開（`clicked` 記下 `fire()` 看到的完整點按）。
- **「上傳」鍵（`id: 'upload'`）**：開系統的檔案選擇器——`tabs.js` 的 `openUploadPicker(tab)`，一個常駐隱藏的 `<input type="file" multiple>`，**不設 `accept`**（iOS 才會給「照片圖庫／拍照或錄影／選擇檔案」三個選項）。跟齒輪鈕、「選取」鍵一樣在 **`click`** 才開（`fire()` 只記 `clicked`；選擇器只肯在使用者手勢裡開）。選好後逐一上傳：圖片（`image/*`）走貼上的圖片管線（`toClaudeImage` 轉 JPEG＋`/api/paste-image`），其他走 `POST /api/upload-file`（原始位元組、檔名放 `x-cc-name`；`core/upload.js` 的 `saveUpload` 串流寫到 `cc-client/uploads/<時間>-<亂數>/<清理過的原檔名>`，`uploadName` 去路徑、空白與 shell 字元換底線）。上限 100MB，前端（`paste-map.js` 的 `UPLOAD_MAX_BYTES`）先擋、伺服器再擋（content-length 與實際位元組數，超過回 413、斷線並刪掉寫了一半的檔；0 位元組照存）。兩個 listener 的 `requestTimeout` 拉到 30 分鐘（Node 預設 300 秒，手機慢速傳 100MB 會被切斷；tailscale serve 那段有沒有自己的時限沒驗過）。上傳中再按「上傳」只提示、不開選擇器。路徑以 bracketed paste（`pastePaths`，與貼圖、拖入共用）一次貼進**選取時的那個分頁**；不 focus（觸控上非手勢的 focus 叫不出鍵盤）。claude 對影片只拿得到路徑。上傳的檔案目前不自動清（`paste-images` 也一樣）。自檢量過：點鍵開一次選擇器、兩個檔案的路徑一起進 PTY；系統選擇器本身真機沒驗過。
- **鍵列的順序與顯示（#55 定案，取代先前「長按 kbd 進鍵列上的排序模式」）**：鍵列上左右拖曳排序會跟左右滑動捲動打架，所以鍵列只有點按、連發、滑動；排序與顯示在齒輪鈕（`id: 'settings'`，`SOFT_KEYS` 的 `keep: true`）開的直式清單裡做。
  - 齒輪鈕在鍵列的 **`click`** 才開清單（`fire()` 看到 `settings` 直接 return）：清單貼底、蓋住鍵列，pointerup 就開的話觸控補發的 mousedown／click 會落在面板底部的「還原」上（自檢先存自訂順序再點齒輪，順序沒被清掉）。只認 `fire()` 記下的完整點按（`clicked`，「選取」鍵共用）：滑鼠按住滑出再放開時 click 仍派給 pointer capture 的按鈕，要跟其他鍵一樣不算；滑動鍵列時瀏覽器發 `pointercancel`、不發 click。
  - 清單＝`openLayer({ sheet: true })`（手機版面貼底；平板、桌面是置中的對話框，所以 `.skl-*` 樣式放在手機區塊之外）。每列：把手（`touch-action: none`，按下立即拿起）、鍵面、讀屏名稱、眼睛（`aria-pressed`＝顯示中，44×44）。長按整列也能拿起（`dragsort.js` 拿起後擋 `touchmove`）；沒長按就滑＝捲清單。
  - **不動焦點**：整個圖層擋 `mousedown` 的預設行為，清單裡不呼叫 `focus()`——終端有焦點、螢幕鍵盤開著時，開清單、切換、拖曳、按完成都不收起鍵盤（自檢假鍵盤 500px 量過 `activeElement` 與 `kb-open` 不變、面板底 = 500）。清單裡 disabled 的按鈕（齒輪鈕的眼睛、已是預設時的「還原」）一律 `pointer-events: none`：Chrome 不把 mousedown 派給 disabled 按鈕，圖層擋不到，點了焦點會跑到 body（自檢實測）。眼睛存檔中再點不算（`busy`），免得兩下都從存檔前的狀態算。
  - 齒輪鈕不能隱藏（眼睛停用；`normalizeSoftKeyHidden` 也會把存檔裡的它丟掉），否則沒有入口改回來。其他鍵（含 kbd、動作、Enter）都可以隱藏；隱藏的仍在清單裡（變淡、虛線鍵面），照常可拖。
  - 存檔一律走 `saveSoftKeys(patch)`（失敗跳 toast、清單照存檔重畫）：拖曳落定存整份順序（含隱藏的鍵）、眼睛存 `softkeyHidden`。兩欄都在伺服器 `normalizeState`（只留非空字串；不認得的 id 由前端 `normalizeSoftKeyHidden` 丟）與 `routes/misc.js` 的 `STATE_KEYS` 白名單（漏了的話存檔照樣回 ok、欄位被默默丟掉）。
  - 「還原預設順序與顯示」在清單底部與設定 → 終端「手機特殊鍵列」（`resetSoftKeys`），在 `isDefaultSoftKeys(order, hidden)`（合併後順序是預設、而且沒有隱藏的鍵）時停用；設定頁停用時顯示「目前是預設」。桌面也看得到設定頁那一列，文案寫明是「手機特殊鍵列」。
  - 拖曳中（`.box-b.sorting`）第二指不另起拖曳、bus `app` 不重畫清單，等 `onDrop` 存完再畫。
- **動作列在手機版面不能拖曳排序（#55 定案）**：`actionbar.js` 的 `sortBar` 在按下當下判斷 `isMobile()`，成立就不呼叫 `holdToSort`——只能左右滑動捲動、點按執行；順序到「更多」裡拖。桌面版面（含平板等寬的觸控裝置）照舊長按拖曳（自檢 1024×768 觸控量到換位）。
- 版面條件寫在三處（`MOBILE_MQ`、`style.css` 手機區塊的 `@media`、`.m-only` 的反向規則），要一起改；`mobile-layout.test.js` 有守。減少動態效果只有檔頭那一條全域規則（tokens 歸零，`docs/AI/motion.md`），手機區塊不另寫 reduced-motion；抽屜、底部面板的時長一律引用 motion tokens。
- `.m-only`：只在手機版面出現的元素，不是手機版面時由 `@media not all and (max-width: 768px) { @media not all and (pointer: coarse) and (max-height: 500px) { … } }` 強制隱藏。條件是「A 或 B」，反面是「兩段都不成立」，所以用兩層 `@media`（AND）；寫成逗號分隔的兩個 `not all and …` 會變成「或」，手機直向就把 `.m-only` 藏掉了。新增手機專用的按鈕用這個 class，不要用 JS 切。
- 面板各自有 `zoom`（`--ui`／`--fs`）：要撐滿版面的尺寸交給 flex 與 inset，不在有 zoom 的元素上寫 `100vw`／`100vh`；`html.kb-open body` 的高度是 `calc(var(--vvh) / var(--ui))`。
- 手機區塊不引用桌面拖拉記住的寬高（`--side-w`／`--insp-w`／`--tabs-h`／`--tab-w`）。桌面規則不改，手機規則只加在尾端的區塊裡（AC10.3：桌面截圖逐像素不變）。
- 可點目標 ≥ 44px、輸入框字級 ≥ 16px（iOS 聚焦時才不會自動放大，含 xterm 的隱藏輸入框）。已知例外：不在 label 裡的單獨 checkbox 是 24px；分頁列（分頁、關閉鈕、新分頁鈕）、特殊鍵列、動作列的按鈕高 30px（#53：終端多留幾行，寬度仍 ≥ 44px；動作列的按鈕上下 padding 縮成 2px 才壓得到 30px）。頂列的搜尋框（`#palette-btn`）與用量鈕（`#usage`）也高 30px（#65：看起來太笨重；其他圖示鈕仍 44px，頂列總高不變）。
- Esc：只有手機版面且抽屜或資訊欄開著時才攔（沒有圖層時的 Esc 要留給 claude），圖層與選單由 `layer.js` 先處理。
- 使用者 pinch-zoom 時（`scale≠1`）`keyboardInset` 回 `null`＝維持現狀，不縮也不還原，免得一縮放終端尺寸就跳。
- **動作列的開合（#56）**：觸控裝置（`body.touch`，不看寬度）上動作列平時收著，按鍵列的「動作」鍵（`id: 'actions'`，不送序列，`fire()` 在算序列前分出去）切換 `html.acts-open`；按鈕 `aria-pressed` 跟著（`render()` 重畫時從 html class 重讀）。沒有鍵列的環境（桌面、窄視窗用滑鼠）動作列照舊常駐。
  - **不可用 `#actionbar.hidden` 表示收合**：那是 `app.js` 的「沒有作用中的對話」。CSS 只寫「藏」的規則（`html:not(.acts-open) body.touch #actionbar, html.kb-open body.touch #actionbar`），`#actionbar[hidden]` 與桌面規則都不碰；放在手機斷點區塊之前（跟鍵列一樣）。
  - **螢幕鍵盤開著（`html.kb-open`）時一律不顯示**（使用者定案：打字時不要動作列）：`applyKeyboardInset` 一轉成 open 就清掉 `acts-open`（只靠 CSS 的話鍵盤收起後會又冒出來），「動作」鍵也藏。
  - 自動收起：執行了動作（`palette.js` 的 `runAction` 發 bus `action-run`：動作列的按鈕與「更多」面板裡點的都算；只打開「更多」不收；按鍵型動作發 `{ keep: true }` 不收——模式常要連按兩三下，#66）、bus `active`（切分頁，也含 `/clear` 重綁與重連）、`#terms` 的 `pointerdown`（含在終端上滑動回看，會讓終端變高一次）。展開狀態不存伺服器。
  - **展開時動作列在鍵列上方**：DOM 順序不動（`index.html` 仍是鍵列在前），觸控裝置上用 `order`（`#actionbar` 1、`#softkeys` 2）。在下方的話鍵列整排往上移，tap 之後補發的 `click` 會落在剛冒出來的動作按鈕上而直接執行（自檢實際遇到：點「動作」就跑了 `/compact`）。終端變矮交給 `tabs.js` 的 ResizeObserver（390×844 量到 47 列 → 44 列）。
- **底部面板（`openLayer({ sheet: true })`，#58）**：可重用的圖層修飾，給「更多」與 #55 的鍵列順序清單用。用法：
  ```js
  const L = openLayer({ title: '調整鍵列順序', icon: 'settings', sheet: true }); // 有標題列與關閉鈕
  L.body.append(...列);         // 每列 ≥ 44px；內容太多時 .box-b 內部捲動
  L.setFoot(還原鈕);            // 按鈕列照常可用
  ```
  - 只有手機版面（手機斷點區塊裡的 `.layer.sheet` 規則）才是底部面板；桌面與平板（寬、觸控）照常是置中的對話框，呼叫端不必分平台。
  - 高度依內容，最高到圖層的 88%：上限用 `.layer.sheet::before { flex: 0 0 12% }` 撐出背景，`.box` 是 `flex: 0 1 auto` 被壓縮、內部捲動。**不要改成 `max-height: 88vh`／百分比**：`.box` 有 `zoom`。390×844 實測：3 筆動作 286px、13 筆以上 743px（＝88%）。
  - 點背景關閉走 `openLayer` 原有的 layer `mousedown`；面板上方露出的背景至少 12%，點下去不會點穿到頂列（自檢：點 `#top` 的位置只關面板、沒開 Ctrl+K）。
  - 開面板不移動焦點（`openLayer` 本來就不 focus）：終端有焦點、螢幕鍵盤開著時照樣開著。
  - 鍵盤開著（`html.kb-open`）時 `#layers` 是 `position: fixed`、不跟著 body 縮，所以 sheet 自己改 `position: fixed`、`top: --vvtop`、`height: --vvh`（都除 `--ui`）；自檢假 `visualViewport` 高 500 量到面板底 = 500。
  - 安全區：標題列不留頂端安全區（`padding-top: 0`），底部安全區由 `.box` 統一留，`.box-f` 與 palette 的 `.res` 改回一般內距。
- **「更多」底部面板（#58）**：`palette.js` 在 `lock && scope === 'action' && isMobile()` 時（開的當下判斷一次）用 sheet：保留 `openLayer` 的標題列（「全部動作」＋關閉鈕），不渲染搜尋列；`input` 照樣建立（`collect` 讀它的值，恆為空）。所有 focus 都走 `focusSearch()`，它在 sheet 不做事——拖曳落定、按釘選、開啟後都不可以 `input.focus()`（觸控上會叫出螢幕鍵盤）。Ctrl+K 指令面板與桌面的「更多」不變（自檢 JSON 與截圖比對：只有路徑文字不同）。手機的 `.palette > div` 撐滿規則排除 `.box-h`，否則標題列會被排成直的。
  - 「更多」入口只在動作列上；動作列在螢幕鍵盤開著時不顯示（#56），所以「打字中開『更多』」在觸控裝置上不會發生，鍵盤避讓是給 #55 的鍵列設定清單（齒輪鈕在鍵列上，鍵盤開著也看得到）。
- **觸控拖曳排序（`dragsort.js`，#58）**：拿起之後掛 window capture 的 `touchmove`（`passive: false`）擋預設行為，否則瀏覽器接手捲動並發 `pointercancel`、拖不動（#58 之前「更多」裡的拖曳在觸控上長按整列與按把手都不會換位，自檢實測）。拿起之前不擋：手指還沒長按到就移動＝捲動清單。按下就要拿起（`now`）的把手另外要 `touch-action: none`：palette 的 `.grip` 在手機版面是整列高、寬 44px 的熱區（只在手機區塊；平板等寬的觸控裝置走桌面版面，把手照舊，長按整列可拖）。`touchmove` 的處理在 `holdToSort` 裡，所以桌面版面的動作列在觸控上長按按鈕後橫拖也會換位（手機版面由 `actionbar.js` 關掉，見上）。沒長按就滑照常捲動，不會拿起（釘選列往上滑＝捲清單、動作列橫滑＝捲動列，自檢量過 pins 不變、`in` 0 筆）；側欄的專案拖曳在觸控上不啟動，不受影響。
- `html.kb-tight`：鍵盤上方不到 400px（手機橫向打字）時藏分頁列與動作列。手機橫向沒開鍵盤時不藏：844×390 量到終端 105×14（頂列 48＋分頁列 36＋鍵列 39＋動作列 43，終端剩 224px；#53 前是 105×11）；鍵盤佔 190px 時觸發 `kb-tight`、剩 7 列（#53 前 5 列）。這組數字是 #56 之前量的：之後動作列平時收著，沒開鍵盤時終端多出動作列那 43px。
- alternate screen／滑鼠回報模式下觸控滑動不轉成滾輪或方向鍵，只擋住頁面捲動。
- **長按選單（#48）**：`onContextMenu(el, open)` 同時掛 `contextmenu`（滑鼠右鍵，行為不變）與觸控長按。用在分頁、專案標題、資訊欄的相關筆記；對話列（有常駐「更多」鈕）、動作列按鈕（「更多」面板可取消釘選）不用；終端的選單只掛 `contextmenu`，不可加長按（會干擾捲動與文字選取）。
  - 長按後一定要擋 `touchend` 的預設行為：瀏覽器補發的 `mousedown` 會被 `layer.js` 當成點在選單外而關掉選單，`click` 會切換分頁／收合專案。**光靠它不夠**（真機回報選單一出現就常被關掉）：`touchend` 的 `cancelable` 可能是 false（分頁列可橫捲、瀏覽器已判定捲動或接手），所以 window capture 也擋落在按壓位置 24px 內的 `mousedown`／`mouseup`／`click`（window capture 比 `layer.js` 的 document capture 早）。
  - 觸控開的選單貼在元素下緣（`longpress-map.js` 的 `menuAnchor`），不開在手指底下：否則手指落在選單的圓角（判定為選單外）或第一項上。
  - 選單開了之後一直沒收到 `touchend`／`touchcancel`（被瀏覽器接手）時，下一次 `pointerdown` 一律 `reset()`，不然點選單第一項的 click 會被當成餘波吞掉。
  - 按壓期間元素會被 `renderTabs()`／`renderSidebar()` 換掉，所以後續事件掛 window capture、不掛在元素上（`touchend` 兩邊都掛：元素被換掉後它只發給舊元素）。
  - `scroll` 只在捲動的是元素的祖先時才取消：終端輸出也會發 scroll，不可因此讓長按永遠不成立。
  - 選單開了之後手指還按著時不作廢（`pointercancel`／`scroll`／第二指都不理），等 `touchend` 才開始算 700ms 的餘波；第二指（`!isPrimary`）不起新的按壓。元素會被加上 class `longpress`（`body.touch .longpress` 關掉 iOS 的文字選取與系統選單）。
  - 與 `contextmenu` 去重在 `createLongPress().contextmenu()`：Android 長按本來就發 `contextmenu`，早到＝放行它並作廢計時器，晚到＝吞掉。
  - 釘選專案標題的長按拖曳排序（`dragsort.js`，350ms）在觸控上不啟動（`pointerType === 'touch'` 時不呼叫 `dragProject`）：手指一動瀏覽器就接手捲動、發 `pointercancel`，本來就拖不動，而且會比 500ms 的選單先浮起。滑鼠照舊。分頁在觸控裝置（`body.touch`）上不設 `draggable`：iOS 長按可拖曳的元素會進入系統拖曳，跟長按選單同時發生；觸控上因此不能拖曳排序分頁。滑鼠照舊；`dragstart` 只取消還沒成立的長按，已經開的選單不關。

## 外部介接契約（Electron 自檢的環境變數，都要 `CC_BOOT_TEST=1`，沒設時行為不變）

- `CC_BOOT_SIZE=<寬>x<高>`：視窗內容尺寸（例 `390x844`）。
- `CC_BOOT_TOUCH=1`：用 DevTools 協定模擬觸控裝置（`pointer: coarse`、觸控事件）；先載一張空白頁掛 debugger，再載工作台。
- `CC_BOOT_SHOT=<資料夾>`：截圖輸出；`CC_BOOT_SHOT_SCRIPT=<json 檔>`：`[{ name, keep, steps:[{ click }|{ js }|{ tap, hold }|{ swipe, dx, dy, hold, after }|{ mouse }|{ wheel, dy }|{ wait }] }]`（`swipe` 帶 `hold`＝先按住那麼久再滑、帶 `after`＝滑到終點後再按住那麼久才放，驗拖到邊緣的自動捲動），每張先關掉所有圖層（`keep:true` 不關），`js` 步驟的回傳值寫進 `<name>.json`（量版面用）；`tap`／`swipe` 送真的觸控，要 `CC_BOOT_TOUCH=1`；`{ mouse }`＝真的滑鼠按下放開（`click` 是 `el.click()`，沒有 mousedown、驗不了焦點）、`{ wheel, dy }`＝真的滾輪（`dy` 負＝往上；要帶 `wheelTicksY`，否則 xterm 6 當成沒捲）。
- `CC_BOOT_RESULT=<檔案>`：自檢結果改寫到這裡（預設 repo 根目錄的 `electron-boot-ok.txt`；同一個工作樹同時跑兩個自檢時用）。
- `applyKeyboardInset(vv)` 的參數只給自檢餵假的 `visualViewport` 值（桌面沒有螢幕鍵盤）。

## 已知的坑 / 限制

- 接上既有終端時的重播（`termmirror.js` 的 serialize 外掛）會丟掉 OSC 8：只顯示文字的連結要等 TUI 重畫才點得開，直接寫出來的網址不受影響。TUI 自己斷行（不是終端自動折行）的長網址也只認得到斷行處，OSC 8 除外。點連結還沒在 iOS／Android 真機驗過。
- 真機沒驗過的：底部面板（「更多」）的觸控拖曳（長按整列與把手）、點背景關閉時補發的 click、鍵盤開著時面板的位置；鍵列設定清單（把手與長按整列的拖曳、眼睛切換會不會誤觸拖曳、開清單時螢幕鍵盤狀態）、iOS／Android 的螢幕鍵盤避讓、IME 組字中點鍵列（Enter／Esc 可能比還沒確認的字先送進去）、安全區（`env(safe-area-inset-*)`）、長按選單在 iOS／Android 上會不會同時跳出系統的文字選取、連結預覽或原生拖曳。
- 手機版面的「更多」底部面板沒有搜尋列，鍵盤操作（↑↓、Enter、Ctrl+Enter 釘選）掛在搜尋框上，所以接實體鍵盤時不能用鍵盤選項目（Ctrl+K 指令面板照常可以）。
- 手機上終端的右鍵選單（複製、貼上、全選、清除畫面捲動）沒有入口（貼上改由鍵列的貼上鍵或系統的「貼上」（#62），複製改由「選取」鍵的檢視，#59）；iPhone 實際交出的剪貼簿格式（HEIC 或 PNG、有沒有附空文字）真機沒驗過；「選取文字」檢視的原生選取把手與系統「拷貝」真機沒驗過；動作列按鈕的「編輯」要到設定頁。
- 版面條件的 `max-height: 500px` 看的是 layout viewport：鍵盤是「縮版面」的瀏覽器上，平板橫向（高 768px）開鍵盤後高度可能掉到 500px 以下，打字中途版面翻成手機版面（真機沒驗過）。
- 鍵盤是「縮版面」而不是「縮可視範圍」的瀏覽器量不到鍵盤：避讓不介入，「鍵盤」鈕在那裡只能叫出、不能收起。
- `body.touch .pane { touch-action: pinch-zoom }`：頁面放大後，在終端上單指無法平移（雙指可以）。
- claude 的對話畫面預設不是 alternate screen 沒量到（拋棄式環境只進得去信任提示畫面）。使用者在 `~/.claude/settings.json` 設 `"tui": "fullscreen"` 時是 alternate screen＋滑鼠回報：回看由 claude 自己畫，桌面滾輪送給 claude，觸控滑動不會回看。
- Vibe／Spec 按鈕上的「進行中／完成」標記在手機收進「更多」選單後看不到。

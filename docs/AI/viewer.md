# 檔案檢視頁 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改此模組。上限 150 行。

## 範圍

- 涵蓋：`v2/core/viewer.js`（簽章、路徑解析、能看的範圍、回應標頭、md 外殼）、`v2/server/routes/view.js`（`GET /view/…`）、`features/notes/server/notes.js` 的 `listNotes`／`view`／`viewer` 欄位、`v2/server/index.js` 的 `viewKeys`／`viewApp`／閘門 `allowView`、`v2/core/remote.js` `createGate` 的 `view` 分支、`v2/core/notes.js` 的 `LIST_EXT`、`v2/web/js/ui/inspector.js` 的 `renderNotes`、`electron/remote-nav.js` 的 `/view/` 去向、`v2/test/viewer.test.js`、`v2/test/remote.test.js` 的 #71 測試
- 相關 issue：#71（需求、取捨、為什麼不嵌進 App）、#72（standalone 網頁 App 的外殼頁）

## 設計決策（為什麼是現在這樣）

- 用瀏覽器原生開：html、md、圖片（png／jpg／gif／webp／svg）、pdf。不加任何前端套件（使用者明確要求）；md 用既有的 `v2/web/md.js` 在**伺服器端**渲染（`node:vm` 載入同一支），頁面零腳本。
- 不嵌 iframe 進 App：版面、iOS 縮放、同源風險，見 #71。
- 網址 `/view/<對話 id>/<簽章>/<目錄 base64url>/<相對路徑…>`，簽章＝HMAC(行程內金鑰, 對話 id)。**有效到伺服器重啟**，不是短效 ticket：網址要在清單載入時就發好，點擊當下同步 `window.open`（iOS Safari 擋 `await` 之後的 `window.open`）。撤銷任何一台裝置（`remoteDevices.drop`）就 `viewKeys.rotate()`，舊網址全部失效。
- 簽章只證明「網址是工作台發的」；能看什麼每次依**當下**的相關筆記清單判斷（`resolveTarget`）：清單上的檔案本身，或清單上某個**還在的** html 所在目錄（含子目錄）底下、`RESOURCE_EXT`（css／js／圖片／字型）的資源。json／md／pdf／html 不當資源放行，要本身在清單上：放在家目錄或 repo 根的 html 才不會把整棵樹的文件帶出來。md／圖片的目錄不放行資源。清單移除後就看不到（handler 的清單有 3 秒快取：一頁的幾十個子資源共用一次重建）。路徑比對只有 Windows 不分大小寫（`keyOf`），其他平台照字面。
- 隔離：html／svg 帶 `CSP: sandbox allow-scripts …`（**不給** `allow-same-origin`）→ opaque origin，讀不到 `/` 的 token、打不了 `/api`（CORS 擋）。md 的 CSP 連 script 都不給。點陣圖與 pdf 不加 sandbox（不跑頁面 script；有的瀏覽器在 sandbox 裡不顯示 pdf）。全部 `nosniff`、`no-store`、`no-referrer`，Content-Type 只看副檔名。
- 遠端閘門（使用者確認過）：sandbox 頁的子資源請求是 cross-site，**不帶 `SameSite=Strict` 的裝置 cookie**。所以 `createGate` 在沒有裝置 cookie、GET／HEAD、`allowView(原始路徑)`（簽章驗得過）時回 `view`；Host 與 `Tailscale-User-Login` 照樣要過。`view` 只交給 `viewApp`（只掛檢視 handler 的另一個 express app），碰不到其他路由、靜態檔、token。這也讓「切換電腦」畫面裡開的檢視頁（交給系統瀏覽器，沒有 cookie）看得到。
- 誰開檢視頁：`GET /api/conversations/:id/notes` 回 `viewer`＝`isRemote(req) || process.platform !== 'win32'`（`openNote` 只支援 Windows）。`viewer` 為真時前端點項目就 `window.open(it.view)`，否則照舊請伺服器在電腦上開（`notes/open`）。右鍵選單的「從檔案總管開啟」在 viewer 模式換成「用瀏覽器開啟」。
- **外殼頁（#72）**：iPhone「加入主畫面」的網頁 App（standalone，iOS 26 起是預設）沒有網址列與上一頁，`window.open` 開的同源網址留在同一個容器裡，開了就回不去。前端判斷 `navigator.standalone`／`(display-mode: standalone)` 時改成 `location.assign(<view>?shell=1)`（原地開），handler 照常驗完簽章與範圍後回 `shellPage()`：頂列「返回工作台」是一般連結 `<a href="/">`（重載 App，PTY 常駐、照常 attach），圖片用 `<img>`、其他用 `<iframe>` 載原網址。外殼**零腳本**、CSP `SHELL_CSP`（`default-src 'none'`、只准 self 的 frame／img、`frame-ancestors 'none'`），**不加 sandbox**：sandbox 旗標會傳給 iframe，蓋掉生成頁自己那份 CSP 的 `allow-popups` 等；生成頁仍在自己的 sandbox 裡。一般瀏覽器分頁不走外殼（「返回工作台」在新分頁裡會開出第二份 App）。
- **拿去別的瀏覽器開**：相關筆記的長按／右鍵選單有「分享…」（`navigator.share`，有這個 API 才顯示；iOS 分享面板可選 Chrome 或「拷貝」）與「複製連結」（`copyText`），給的是 `new URL(it.view, location.href)` 的完整簽章網址、不帶 `?shell=1`。檔案不存在時兩項都不顯示。別的瀏覽器沒有裝置 cookie 也打得開（上面閘門的 `view` 分支），網址一樣有效到伺服器重啟或撤銷裝置。
- Electron 本機畫面開 `http://127.0.0.1|localhost/view/…` 一律交給系統瀏覽器（`routeOpen` 回 `external`；別的網站的 `/view/` 不受影響）：Electron 預設的子視窗會帶本機畫面的 preload（`ccNative`），不能讓生成的頁面拿到。

## 資料流

```
清單：GET /api/conversations/:id/notes → listNotes(c) → 每項 view: viewKeys.url(c.id, path)，外加 viewer
點擊：viewer ? window.open(it.view)（同步） : POST notes/open
本機：GET /view/… → isLocal → routes/view.js
遠端：gate.check → 有 cookie：allow → 同一個 app → routes/view.js｜沒 cookie＋簽章對：view → viewApp → 同一個 handler
handler：notes 插件開著？→ viewKeys.verify(originalUrl) → findConv → resolveTarget(當下清單，3 秒快取) → within(realpath) → 是檔案
         → md：mdPage（上限 2MB）｜其他：串流原檔＋headersFor(ext)
         /view 底下一律自己結束回應（404／405），不 next：不讓 express.static 處理 ../ 之類的路徑
```

## 不變量

- 回應任何 html 類型都要有 sandbox CSP 而且沒有 `allow-same-origin`（`viewer.test.js` 逐一檢查 `TYPES`）。
- 路徑每一段解碼後不能是空的、不能 `.` 開頭（擋 `..`、`.git`、`.env`）、不能含 `\ / : \0`；目錄必須是正規化的絕對路徑；`within()`：檔案與目錄都 realpath 後，相對路徑仍在目錄底下、而且**解開後**每一段都不以 `.` 開頭（Windows 8.3 短檔名 `CLAUDE~1` 會解成 `.claude`）。不用 `safePath()`：它不分大小寫比對、也不看解開後的段。
- 不送 `Content-Length`：stat 與串流之間檔案可能正被改寫。
- 閘門的 `view` 分支只在**沒有**有效裝置 cookie 時用到，而且只送進 `viewApp`。
- 清單規則（`core/notes.js`，CC-51）：`docs/specs/<編號>_evidence/` 底下的檔一律不列（spec 開發的截圖與文字證據，報告 html 已引用）；claude 的 spec 開發對話（使用者那句被 `core/spec/devmark.js` 認出是開發指示）自動加一筆同資料夾的 `<編號>_報告.html`（`maybe`：檔案存在才顯示，不靠 Claude 有沒有碰過）。codex／gemini 的對話不加。
- 來源（claude 的對話）：主 jsonl 的 Read／Write／Edit（可靠）＋Bash 讀寫檔指令的參數（`maybe`）＋**Claude 回覆文字裡寫出的絕對路徑**（`pathsInText`：`/`、`~/`、`C:\`、`file://`，反引號內可含空白；網址、相對路徑不算；`maybe`＋`mention`）＋**`<session>/subagents/*.jsonl` 的 Write／Edit**（`collectSubagent`，背景 agent 做出來的檔；它 Read 的、文字提到的不收）。只靠文字提到的項目帶 `mention: true`，`resolveTarget` 不放行它所在目錄的資源（被任何工具碰過就不是 mention）。
- 改 `LIST_EXT`（會列出的副檔名）不影響 `NOTE_EXT`（md／html 同名併檔、改名一起改的那一對）；圖片、pdf 改名只改自己。

## 已知限制

- sandbox 頁裡 `localStorage`／`sessionStorage`／cookie 會拋錯（opaque origin）：用到它們又沒 try/catch 的生成頁會壞。取捨：換成同源就等於把 token 交給生成頁。
- sandbox 頁的 CORS 模式請求（`fetch` 同目錄的 json、`<script type="module">`、本機字型）會帶 `Origin: null`，沒有 CORS 標頭所以讀不到；遠端還會被 `checkRequest` 的 Origin 檢查擋。一般的 `<img>`／`<link>`／傳統 `<script src>` 沒問題。外部 CDN 不受影響。
- 只有 Read／Write／Edit 碰過的圖片會進清單：agent 用 Bash 產生的截圖（例：`CC_BOOT_SHOT`）要等它 Read 過才會出現。
- 實測過 Chromium（Electron）；iOS Safari 尚未真機驗證。外殼頁裡的 pdf 在 iOS 的 iframe 可能只顯示第一頁（未驗證）。

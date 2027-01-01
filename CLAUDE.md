# overworkbench — 開發指引（給 AI 協作）

功能與操作看 `README.md`。App 的六個名詞：工作區（專案）、對話、任務、需求流程、文件、動作（右欄叫「脈絡」）；「現有功能 → 名詞」對照在 `README.md` 開頭，只改顯示文字與文件、程式識別字不變。每個功能的邊界、入口、資料、測試與最不能破的不變量都寫在**模組宣告**（產生的總表在 `docs/AI/features.md`）。陳述行為前先查（讀檔、`node --check`、跑測試）；文件與程式碼矛盾時以程式碼為準並修正文件。

## 安全底線

只有這一節是硬限制：任何分級、優化、重構都不能調低（D4）。每條列尾是守住它的測試，改到相關程式先跑那支。其他段落記的是現況與做法，有更好的方案照樣推薦，講清楚要改哪一條、代價是什麼。

1. **token**：啟動時隨機 token 注入首頁 meta；`/api` 要帶 `x-cc-token`、`/ws` 要帶 `?token=`；Host 必須是本機、帶 Origin 時須同源（守門：`v2/test/api.test.js`）
2. **CSP**：首頁帶 CSP，只准連本機（遠端頁面只多准它自己的 wss）；檔案檢視頁的 html／svg 一律 `sandbox allow-scripts`、不給 `allow-same-origin`（守門：`v2/test/api.test.js`、`v2/test/viewer.test.js`）
3. **遠端閘門**：請求是不是遠端只看它從哪個 listener 進來；閘門在所有路由、靜態檔、token 注入之前，讀不到資料一律拒絕；遠端裝置不能叫主機開東西、打插件 API 一律 403（守門：`v2/test/remote.test.js`）
4. **憑證不外流**：agent 金鑰只存系統憑證庫、只在啟動 agent 時經 `authEnv` 注入，值不上命令列；額度查詢的 token 只在記憶體（不寫檔、不進 log、不回前端）；`CC_HOME`／`CC_BOOT_TEST` 下憑證庫 fail-closed（守門：`v2/test/quota-core.test.js`、`v2/test/keystore.test.js`、`v2/test/agent-auth.test.js`）
5. **刪除進回收區**：使用者資料只進系統回收區或歸檔（`conversations.sendToRecycleBin`；其他平台直接拒絕、絕不退回 `rm`）；搬移或刪除對話存檔前先關掉該對話的分頁（守門：`v2/test/core.test.js`）
6. **測試只碰假的外部世界**：拋棄式 `CC_HOME`＋假指令（清單在 `docs/AI/selftest.md`），會起 server 的測試設 `CC_NO_FIRST_RUN`、`CC_NO_UPDATE_CHECK`；不對真的 tailnet 跑 `tailscale serve`、不讀寫真的憑證庫、不打真的 usage endpoint、不開真的終端、不跑真的登入（守門：`v2/test/fake-world.test.js`）
7. **公開閘門**：追蹤檔不得有隱私資訊（真實家目錄使用者名稱、白名單外 email、token、私鑰），也不得有白名單外的網址與品牌；白名單在 `tools/public-gate/allowlist.json`，每筆註明用途；行內豁免只能用指定目標的 brand-ok／public-ok 加原因，隱私規則不能豁免；違規 fixture 一律在執行期組字串、寫進暫存資料夾（守門：`v2/test/public-gate.test.js`）

## 模組宣告

- **改一個功能前先讀它的宣告**：在 `docs/AI/features.md` 找 id；「不變量」欄就是那個模組最不能破的事，細節再讀「文件」欄指的 `docs/AI/` 文件（索引 `docs/AI/INDEX.md`）。
- 位置：插件 `features/<id>/module.json`、Claude 端留在 `v2/plugins`、核心 `v2/modules/` 底下一份一個 `<id>.module.json`。新功能先寫宣告（含 tests），再寫程式；改了宣告或動到 `v2/server/index.js` 的行號就跑 `node tools/features.mjs --sync-lines`。格式見 `docs/AI/workflow.md`。
- 索引——插件：devflow、feedback、grill、handoff、knowledge、notes、quota、remote、spec、tabcolor、themes、vibe；核心：terminal、pty、agents、windows、mobile、packs、conversations、misc、account、git、viewer、plugins、discover、update、bgjobs、termshare、motion、brief、sidebar、ctxwin、packaging。

## 架構不變量

細節（啟動順序、WebSocket 協定、session 綁定、換前端技術或 PTY 套件的代價、程式碼配置）在 `docs/AI/workflow.md`「架構細節」。

- **入口**：`bin/cc.js`（`cc` → Electron；`cc web` → 瀏覽器，埠 4848）；伺服器整個 App 只啟動一次，所有視窗共用。
- **資料位置**：工作台資料放 `~/.claude/cc-client/`；`~/.claude/cache/` 視為可再生、可能被清，只放清單索引。設定與狀態一律走 `v2/core/store.js`。
- **對話的真實工作目錄以 jsonl 內的 `cwd` 為準**，不是資料夾名。
- **注入作用在真實對話**：動 `/clear`、`/compact` 這類注入邏輯，先用拋棄式對話或 `CC_HOME` 假資料試。
- **對話清單**：信任時間是**沒有存檔監看時 1500ms、有監看時 10000ms**；App 自己搬動或改寫對話後一律呼叫 `ctx.convChanged()`。
- **長任務**走 `v2/core/jobs.js`；背景 AI 呼叫一律經 `v2/core/bgjobs.js` 的 `runBackground`。
- **前端**：純 vanilla ES module、無框架、無 build；可測的純邏輯放 `v2/web/js/*-map.js`。
- **介面**：圖示一律 Lucide SVG（加進 `tools/icons.mjs`）；配色模板只定義在 `v2/core/themes.js`；transition／animation 一律引用 motion tokens。
- **安裝檔**：`tools/install.ps1` 必須存成 UTF-8 含 BOM。

## 生效方式

- `v2/web/*`：存檔後 Ctrl+R（延後載入的面板也是；首屏模組要用它們一律經 `v2/web/js/lazy.js`）。
- `v2/server/*`、`v2/core/*`、`electron/main.js`：載入記憶體，要完全關閉再重開（cc web：重啟伺服器，對話保留；Electron：強制結束後主機是否存活，待人工實測（見 ISSUES.md））。回報改動時要講清楚是哪一種。

## 驗證

- 每次改 JS 至少 `node --check <檔案>`。
- `npm test`：經 `tools/test.mjs` 自動收集全部測試，平行數上限 4、依可用記憶體往下調；發布流程打包前也跑，紅燈就不發布。完整 npm test 是分階段執行（unit → main → 低平行的負載敏感階段）。開發中用 `npm test -- --changed`（只跑和改動有關的）、`npm test -- <模組 id>` 或 `npm test -- --tier=unit`（`--tier` 取 unit／integration／e2e，只跑那一層）；只經 server 間接碰到的整合測試挑不到，所以 push 前跑一次完整的 `npm test`。
- 修特定測試時只跑那幾支：`node --test v2/test/x.test.js`（或 `npm test -- v2/test/x.test.js`）；模組測試動輒幾十支、一次要好幾分鐘，等這一輪改完再跑一次 `npm test -- <模組 id>`，commit 前才跑。
- Electron 自檢（`CC_BOOT_TEST=1`）、probe、量啟動時間：見 `docs/AI/workflow.md`，`CC_BOOT_*` 全表在 `docs/AI/selftest.md`。

## 拿證據的方法

開發切片做完附的證據（T-006）：存在 docs/specs/<編號>_evidence/（只留本機，已列入 .gitignore，不 commit），單檔一律 ≤ 2 MB（`v2/test/rules.test.js` 會檢查這段的關鍵字）。完整作法見 `docs/AI/workflow.md`「拿證據」。

- 畫面類：寫拍照清單 JSON 跑 `node tools/shot.mjs <清單>`，拿到壓縮 jpg 和量測報告；截完一定用 Read 看圖確認是對的畫面。工具做不到的（觸控、減少動態、遠端、分頁拖出）用 `CC_BOOT_TEST=1 CC_BOOT_SHOT=<空資料夾> CC_BOOT_SHOT_JPEG=80 CC_BOOT_SHOT_WIDTH=1600` 跑 Electron 自檢。
- API／核心類：把 `node --test <測試檔>` 的輸出存成文字檔（先寫的測試紅燈一份、實作後綠燈一份）。證據裡的家目錄路徑先換成 `<HOME>`（secret-guard 會在 commit 時擋使用者名稱；它是使用者層級的 hook，hooks:install 後由 .githooks 轉發）。

## 版號與發布

多人協作的完整流程見 `CONTRIBUTING.md`。

- **main 只收 PR**（GitHub Ruleset 強制；repo 管理員在 bypass 名單、緊急時可直推）：從最新 main 開 `feat/…`、`fix/…` 分支，一個 PR 一個主題，squash 合併，PR 標題就是 main 上的 commit 訊息。分支裡的 commit 仍以一個主題（一個切片、一個修正、一輪回饋）一筆為準，報告、證據的補修併進它所屬的那一筆。
- **功能 PR 不升版**：不改 `package.json` 的 `version`（spec 完成也一樣），`ci.yml` 的 version-guard 會擋。內建插件的 `plugin.json` 版號照模組宣告的規則升，不受這條限制。
- **發版走 release PR**：維護者執行 `npm run release -- <patch|minor>`（`tools/release.mjs`）開 `release/x.y.z` 分支，只改 `package.json` 的 `version` 與 `package-lock.json` 最上層 `version`、`packages[""].version`；只有修正升 patch，含新功能升 minor。push 與開 PR 由人執行。
- **版號一變合進 main 就自動發 Release**（`.github/workflows/release.yml`，一次約 14 分鐘；repo 私有時吃計費額度）。發出去的版本不刪 tag、不改附檔，有問題就修好再發下一個 patch。

## Agent skills

- Issue tracker、triage labels、domain docs 的設定見 `docs/AI/workflow.md`「Agent skills」。

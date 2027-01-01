# Overworkbench

跨專案瀏覽、接續與管理 Claude Code 對話的桌面工具，以 Windows 為主，另有 macOS（Apple Silicon）打包版。
側欄列出 `~/.claude/projects` 底下所有對話，依專案分組；點一下就在內嵌終端 resume。工作台本身託管 `claude` 行程，所以按鈕能把 `/compact`、`/clear` 或任何提示詞直接送進正在跑的對話。

整個 App 圍繞六個名詞：

| 名詞 | 是什麼 |
|---|---|
| 工作區（專案） | 對話的真實工作目錄，用來分組；可以釘選常用目錄 |
| 對話 | 最近 → 已歸檔。歸檔可隨時還原；刪除會送進 Windows 資源回收筒或 macOS 垃圾桶，從回收區還原（放回原處）後 App 會自動重新列出 |
| 任務 | 接下來要做的事：待辦、盤點、接續卡片與 spec 進度 |
| 需求流程 | 從一句需求走到可開發的規格：vibe、grill、spec |
| 文件 | 技術筆記、筆記、專案記憶與 Skills 的 md 檔，可在對話中查回 |
| 動作 | 任何要送進對話的文字：內建指令、磁碟上的 Skills、自己新增的按鈕 |

現有功能 → 名詞對照（插件 id、設定鍵與程式識別字不變，畫面上的入口名稱也還沒改）：

| 現有功能 | 歸入的名詞 |
|---|---|
| 知識庫（`knowledge`） | 文件 |
| 待辦、盤點、接續（`handoff`）、spec 進度 | 任務 |
| vibe、grill、spec | 需求流程 |
| 插件、額度（`quota`） | 設定／狀態 |

---

## 安裝

需求：至少裝好一個 AI agent 命令列（Claude Code、Codex CLI 或 Gemini CLI）並登入；從原始碼執行另需 Node.js ≥ 22。

**Windows（建議）**：到 [Releases](https://github.com/foolspark/overworkbench/releases) 下載最新的 `overworkbench-<版本>-win-x64-setup.exe`，雙擊安裝。不需要系統管理員權限，會裝到 `%LOCALAPPDATA%\Programs\overworkbench`，建立開始選單與桌面捷徑，可以從「設定 → 應用程式」解除安裝（工作台資料在 `~/.claude/cc-client/`，解除安裝不會刪）。之後有新版時，App 的「設定 → 關於」會提示，按「下載安裝檔」再執行一次即可更新。

**macOS**：下載 `overworkbench-<版本>-mac-arm64.zip`，解壓後把 `overworkbench.app` 拖進「應用程式」。

**免安裝（Windows）**：不想安裝的話，下載 `overworkbench-<版本>-win-x64.zip`，解壓後直接執行 `overworkbench.exe`。

打包版沒有程式碼簽章：Windows 第一次執行若跳出 SmartScreen，按「其他資訊 → 仍要執行」；macOS 請在 Finder 對 App 按右鍵 →「打開」。想確認下載的檔案沒被竄改，可以對照同一個 Release 附的 `SHA256SUMS.txt`，或用 `gh attestation verify <檔案> --repo foolspark/overworkbench` 驗證它是這個 repo 的 GitHub Actions 建出來的。

**從原始碼執行（開發者，Windows）**：一般使用者請用上面的安裝檔。要改程式或參與開發時，取得整個資料夾（git clone 或下載 zip 解壓）後，雙擊根目錄的 **`安裝.cmd`**。它會逐項檢查 Node.js、AI agent、登入狀態、Git（選用）、相依套件與桌面捷徑，缺什麼才問要不要裝，可以重複執行。只想看缺什麼：`安裝.cmd -Check`。

**手動**：

```sh
npm install
```

> 終端託管用 `@lydell/node-pty`（N-API、免編譯）。請勿改裝原版 `node-pty` 或 `*-prebuilt-multiarch`：沒有 Python／MSVC 編譯工具的電腦會安裝失敗。少了它時，App 會退化成「開外部 Windows Terminal」模式。

## 啟動

```sh
npm start           # Electron 桌面視窗（= node bin/cc.js）
npm run web         # 瀏覽器版（http://127.0.0.1:4848），見下方說明
```

> 瀏覽器版是開發與除錯用的入口，也是 Linux（目前沒有打包版）唯一的執行方式；不提供正式支援，分頁拖出成新視窗等桌面功能只有 Electron 版才有。打包版不含瀏覽器版。

安裝檔建立的 **`overworkbench.lnk`** 捷徑（檔名刻意用 ASCII：Windows 建捷徑的元件存不了字碼頁外的中文檔名）可以直接雙擊開啟。捷徑寫死資料夾的絕對路徑，搬移資料夾後重跑一次 `安裝.cmd` 即可重建。

## 使用

- **側欄**：最愛、各專案、已歸檔三段。對話可「釘選在專案最上面」（長按拖曳調整順序），或「加入最愛」拉到最上方獨立一段。右鍵對話可檢視全文、重新命名、AI 命名、萃取技術知識、歸檔／還原、刪除、開啟工作目錄、複製 Session ID。
- **工作區首頁**：沒有分頁時的空白頁，除了開新對話等入口，還列出「接著上次的進度」、目前工作區的待辦與盤點摘要、進行中的 spec；點項目直接進任務視圖。
- **任務視圖**：右欄「任務」頁精簡顯示目前工作區的待辦、盤點與 spec 進度；沒有對話的工作區也看得到，完整清單與盤點面板用展開層開啟。
- **狀態元件**：右欄「狀態」頁最上面的合併卡把內容用量、快取剩餘時間與額度放在一起；頂列的用量晶片滑過會顯示同一份摘要。
- **分頁**：每個分頁是一個常駐在背景 PTY 主機行程的 `claude`。按 Ctrl+R 重新整理頁面不會中斷對話，重新連上後會接回輸出；`cc web --restart` 只重啟伺服器、對話保留（Electron 下伺服器在 App 裡，不支援）。
- **動作列**：終端下方的釘選按鈕，點了就送進目前的對話。
- **Ctrl+K 萬用面板**：同一個輸入框找對話、動作、知識與指令；輸入 `/` 只列動作，輸入 `?` 搜尋所有對話的內文（至少 2 個字，含已歸檔）。
- **脈絡（狀態／任務／文件）**：右欄分成三頁。「狀態」放目前對話的 git 分支、內容用量、額度與歸檔／刪除；「任務」放啟用插件後的接續卡片與待辦；「文件」放相關知識與相關筆記。
- **終端複製貼上**：滑鼠圈選即複製；`Ctrl+C` 在有選取時複製、沒選取時中斷；`Ctrl+V` 或右鍵貼上。

### 快捷鍵

刻意避開 claude 終端介面會用到的組合（Ctrl+B、Ctrl+T、Ctrl+W、Esc）。

macOS 上修飾鍵是 Cmd（介面文字會自動顯示 Cmd；Ctrl 也照樣能用），下表以 Windows 的 Ctrl 為準。

| 按鍵 | 功能 |
|---|---|
| Ctrl+K | 萬用面板 |
| Ctrl+Shift+N | 開新對話 |
| Ctrl+Shift+W | 關閉分頁 |
| Ctrl+Tab／Ctrl+Shift+Tab | 切換分頁 |
| Ctrl+Shift+B | 顯示／隱藏側欄 |
| Ctrl+Shift+I | 顯示／隱藏脈絡 |
| Ctrl+Shift+L | 知識庫 |

### 插件

核心只有側欄、終端、對話生命週期、動作列與設定，其他功能都是插件，在 **設定 → 插件** 開關。有 Claude 端元件的插件，也能在同一頁一鍵安裝到 Claude Code（`claude plugin install …@overworkbench`）。

| 插件 | 功能 | Claude 端 |
|---|---|---|
| 📌 接續與待辦 | 每輪回覆結尾的「📌 接續」小報告，以及各工作目錄的跨對話待辦 `ISSUES.md` | `cc-handoff`：注入回覆規則、開對話時提示未完成待辦、結尾檢查並存下接續 |
| 📚 知識庫 | 瀏覽技術筆記、筆記、專案記憶與 Skills；把對話萃取成技術筆記，並維護索引供日後對話查回 | `cc-knowledge`：提問命中索引時提示相關筆記，附 `tech-kb` skill |
| 🛠 開發流程 | 收尾審查、總結成文件、拆 commit；整理未 push 的零碎 commit | `cc-devflow`：6 個開發流程 skill |
| 🎨 配色模板 | 內建配色、自訂模板、匯入匯出與 AI 配色 | — |
| 📝 相關筆記 | 脈絡列出這個對話讀過或產出的 .md／.html | — |
| 🏷 分頁顏色 | 在對話裡用 `/color` 設的顏色，同步標示在分頁與側欄；脈絡裡點色塊就能換色 | — |
| ✨ 需求簡報 | 頂列「需求 ▾」選單的「快速簡報」（選單共四個深度：快速簡報、問答釐清、完整規格、規格＋全自動開發）：把白話需求整理成可以直接交給 Claude 的需求簡報 | — |
| ❓ 需求問答 | 「需求 ▾」選單的「問答釐清」：把一個主題拷問到有共識：每輪題目在面板逐題點選、自己寫或略過，AI 接著出下一輪，最後整理成定案；全程不碰對話，定案後可一鍵開新對話照做 | `cc-grill`：對話裡的題目也開成面板作答 |
| 🐞 意見回報 | 回報錯誤或提供意見：AI 整理成固定格式、附上環境資訊（路徑裡的使用者名稱會遮掉），再開好預填內容的 GitHub Issue 頁，由你自己按送出。全新安裝也預設啟用 | — |
| 🌐 遠端存取 | 在外面用手機或另一台電腦的瀏覽器操作這台電腦上的工作台（透過 Tailscale）。預設關閉，要自己打開；設定在 **設定 → 遠端存取** | — |
| 📊 用量額度 | 脈絡的狀態頁顯示 Claude 訂閱方案的額度（本週、模型專屬額度等的已用百分比與重置時間，與 claude 的 `/usage` 同一份資料）。預設關閉，要自己打開；打開代表同意工作台讀取本機 Claude Code 的登入 token、只送到 api.anthropic.com 查詢 | — |
| 🧭 需求規格 | 「需求 ▾」選單的「完整規格」或「規格＋全自動開發」（後者開面板時預選 mode=auto，照常先跑完規格，不會自動開對話）：貼上原始需求、選目標專案，AI 自動跑完分類 → 詳細掃描 → 一次問完 → 草案與審查 → 寫出規格，在專案的 `docs/specs/` 產出 spec（含驗收條件與追溯表）；同時在專案的 `ISSUES.md` 記一行 ticket，待辦區顯示驗收條件的 commit 進度（AC n/m）。產出後可一鍵開新對話照 spec 開發；結果頁的「全自動開發 →」是用全自動模式開新對話照 spec 開發，和選單預選的 mode=auto 是兩件事。全自動開發模式做完或停下前會交出報告。可關掉視窗讓它在背景跑 | — |

### 遠端存取（手機／另一台電腦）

人在外面時，用手機或另一台電腦的瀏覽器操作家裡這台電腦上的工作台。連線靠 [Tailscale](https://tailscale.com/download)（免費），只有登入你自己帳號的裝置連得到；工作台另外要求每個裝置先配對一次。

1. **準備**：電腦和手機都安裝 Tailscale，登入同一個帳號。
2. **打開**：工作台的 **設定 → 遠端存取**，打開開關。畫面會列出四個步驟並指出卡在哪一步（第一次用要到 Tailscale 的網頁啟用 Serve，畫面上有按鈕帶你過去），全部打勾就是運作中。
3. **配對**：四步都打勾後，畫面的第 5 步會直接出現 QR code，用手機的相機掃它（只把網址貼到手機還進不來，每個裝置第一次都要先配對）。配對過之後，手機直接開畫面上那個網址就能用，版面會自動變成單欄，終端下方多一列 Esc、方向鍵等按鍵。

注意事項：

- 電腦要開著、不能睡眠；工作台關掉，遠端也跟著關。
- 不要邀請別人加入你的 Tailscale 帳號：同一個帳號裡的裝置都連得到這台電腦，配對過的裝置等於能操作這台電腦。
- 手機掉了：到 Tailscale 的網站移除那支手機，再到 **設定 → 遠端存取** 的「已配對的裝置」撤銷它，兩邊都要做。
- 有好幾台電腦時，每台各自打開、各自配對；頂列（手機在側欄最上方）可以切換要操作哪一台。在 App 裡是同一個視窗內換畫面（切走再切回來不會重新載入）；要回到這台，從同一個選單點它，或用選單列的「檢視 → 回到這台電腦」。

---

## 資料存放

工作台只讀 Claude Code 的對話檔，自己的資料都放在 `~/.claude/cc-client/`：

```
~/.claude/projects/<資料夾>/<sessionId>.jsonl   Claude Code 的對話檔
~/.claude/cc-client/v2-settings.json            偏好設定
~/.claude/cc-client/v2-state.json               釘選、動作、常用目錄、開著的分頁
~/.claude/cc-client/archive/conversations/      已歸檔的對話
~/.claude/cc-client/edit-backups/               存檔前的自動備份
~/.claude/cc-client/feedback/                   送出過的意見回報副本
~/.claude/cc-client/spec/                       需求規格的執行紀錄（移除的在 trash/）
~/.claude/cc-client/usage.json                  使用計數：只記功能入口 id 的次數與最後使用日，只存本機、不外送
~/.claude/cache/cc-client-v2-index.json         清單索引快取（可再生）
```

使用計數（`cc-client/usage.json`）只存本機、不外送，只記功能入口 id 的次數與最後使用日，不記輸入文字、路徑或對話內容。查看與匯出用 `node tools/usage-report.mjs`（加 `--json` 印 JSON）；清除用 `node tools/usage-report.mjs --clear`。要手動刪檔，請把 `usage.json` 和 `usage.json.bak` 兩個檔一起刪，只刪 `usage.json` 的話，下次會從 `.bak` 讀回舊計數。

設定環境變數 `CC_HOME` 可以把 `~/.claude` 換成別的資料夾，適合用假資料試用：

```sh
node v2/test/fixtures.js <空資料夾>     # 造一份示範資料
set CC_HOME=<該資料夾> && npm start
```

## 注意事項

- **送進終端的指令會作用在真實的對話上。** 第一次試 `/clear`、`/compact` 前，建議先開一個臨時的新對話。
- 對話標題取自 jsonl 檔尾；超大檔極少數情況可能抓到較舊的標題。
- 自動命名、萃取知識、AI 配色等功能會在背景呼叫 `claude -p`，會用掉少量 token。
- 對話原本的工作目錄若已被改名或刪除，resume 時會改用家目錄啟動，並在終端頂部提示。

## 贊助

本工具永久免費，贊助完全自願、不影響任何功能。覺得好用的話，可以到「設定 → 關於」按贊助按鈕，或直接前往 [Portaly 贊助頁](https://portaly.cc/foolspark/support)（信用卡／LINE Pay）；海外贊助請用 [Ko-fi](https://ko-fi.com/foolspark)。款項由平台處理，App 不經手。

## 開發

```
bin/cc.js         進入點（cc → Electron；cc web → 瀏覽器）
electron/main.js  Electron 殼：在主行程啟動 v2/server，再開視窗
v2/core/          資料與邏輯（對話、PTY、jobs、知識、待辦、插件…）
v2/server/        Express＋WebSocket＋API
v2/web/           前端（vanilla JS、無 bundler，xterm 以 UMD 載入）
features/         插件的宣告、manifest、CHANGELOG
v2/plugins/       插件的 Claude 端（Claude 端留在 v2/plugins）；本身也是 Claude Code 的本機 marketplace（overworkbench）
v2/test/          node --test 測試、示範資料、Electron 自檢
tools/install.ps1 安裝檔本體（由 安裝.cmd 呼叫）
```

- 前端 `v2/web/*` 改完按 Ctrl+R 即生效；`v2/server`、`v2/core` 要完全關閉再重開。`npm run electron:dev` 會在前端存檔時自動重載。
- 測試：`npm test`（使用拋棄式 `CC_HOME`，不碰真實資料）；開發中可只跑和改動有關的：`npm test -- --changed`，或指定模組：`npm test -- spec agents`；只跑某一層：`npm test -- --tier=unit`（unit／integration／e2e）。完整 `npm test` 會分階段執行（unit → main → 低平行階段）。
- 給 AI 協作的開發指引見 `CLAUDE.md`。
- 想參與開發：流程（開分支、發 PR、版號與發布）見 `CONTRIBUTING.md`，圖解見 `docs/dev-flow.html`。

## 授權

[MIT License](LICENSE)。第三方套件與圖示的授權見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

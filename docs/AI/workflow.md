# 開發流程細節（從根目錄 CLAUDE.md 搬出）

- 涵蓋：模組宣告的格式與重產、架構細節（啟動順序、WebSocket、session 綁定、對話清單、前端與 PTY 換技術的代價、程式碼配置）、生效方式細節、Electron 自檢與量啟動時間、拿證據的完整作法、Agent skills 設定。根目錄 `CLAUDE.md` 只留每次都要知道的規則和指向這裡的指標（每個新對話都會載入整份 CLAUDE.md，搬出來省啟動 token）。

## 模組宣告

- 位置：內建插件各一份 `features/<id>/module.json`（不放進 plugin.json：改 plugin.json 要升插件版號、補 CHANGELOG、重產鎖檔）（Claude 端留在 `v2/plugins`）；核心功能在 `v2/modules/` 底下，一份一個 `<id>.module.json`。
- 格式：英文鍵 `id`、`purpose`、`entry`、`data`、`external`、`files`、`tests`、`docs`、`invariants`、`mergeCandidates`，沒有內容寫「無」；路由歸屬寫在 `entry[].mount`（每組 `mount*` 只歸一份宣告）；碰到 app 外設定的地方寫在 `external` 並附 file:line。
- 改了宣告、或動到 `v2/server/index.js` 的行號：跑 `node tools/features.mjs --sync-lines` 重產總表。`v2/test/features-map.test.js` 守清單（插件、路由、核心功能都有宣告）、欄位、證據路徑、同步，以及每份宣告至少一支 npm test 會跑的測試。

## 架構細節

- **入口**：`electron/main.js` 是薄殼：伺服器整個 App 只啟動一次（`v2/server/index.js` 的 `start({port:0})`），resolve 之後才開視窗，所有視窗共用。
- **資料位置**：設定與狀態（`v2-settings.json`、`v2-state.json`）一律走 `v2/core/store.js` 的原子寫入＋序列化＋`.bak` 退路。對話資料夾名＝cwd 把非英數字元換成 `-`，中文與符號不可逆，所以真實工作目錄看 jsonl 內的 `cwd`。
- **啟動順序**：全新安裝時首次偵測 agent 的結果一定在任何監看、掃描之前寫進設定（D30）；node-pty 和遷移並行載入；listen 後背景暖一次對話索引。`start()` 回傳 `bootTimings`（各段毫秒數）。
- **單一多工 WebSocket** `/ws?token=`：`hi/start/attach/in/size/claim/kill` ↔ `started/replay/out/tsize/exit/rebind/term/job/changed`。同一對話已有活終端時，`start` 會接回同一個。
- **新 session 綁定**：claude 預先指定 id（`--session-id`）；codex 沒有，第一句送出後找新冒出的 rollout。`/clear` 重綁在 server，用快照差集判定（舊檔也會被寫入收尾記錄，mtime 不可靠）；claude 自行換 session（`continued-in`）時沿鏈跟到最後一筆。
- **對話清單**：只看已啟用 agent 的存檔，排序看最後一次送出訊息的時間（`activeAt`），不看 mtime。`v2/core/convindex.js` 的快照共用，被 `touch()` 才重掃，信任時間由 `storeWatch.sync()` 依監看數量切換。
- **長任務**（`v2/core/jobs.js`）：立即回 jobId，進度用 WS `job` 推送，可取消，同 key 互斥。
- **前端**：xterm 以 UMD 從 `node_modules` 靜態服務；`*-map.js` 不碰 DOM，node 測試直接載入。要引入 TypeScript、bundler 或框架時，代價包括：建置步驟要接進 `npm test`、`tools/pack.mjs`、`.github/workflows/release.yml` 與靜態服務，「存檔後 Ctrl+R 生效」會改變。
- **PTY** 用 `@lydell/node-pty`（N-API 預編譯，列在 `optionalDependencies`；沒有它時退化成外部終端）。換成要原生編譯的套件，代價是使用者與 CI 要有編譯工具鏈、`tools/install.ps1` 與 README 的門檻要改、非 N-API 模組要對 Electron ABI 重編。
- **介面**：圖示用 `util.js` 的 `icon()`／`withIcon()`（`v2/test/no-emoji.test.js` 擋 emoji 與單色符號），新圖示加進 `tools/icons.mjs` 的 `NAMES` 再產生 `v2/web/icons.svg`。
- **安裝檔**：`安裝.cmd` → `tools/install.ps1`（PowerShell 5.1 要 BOM）。
- **程式碼配置**：`v2/core/` 核心邏輯（`agents/<id>/` 每家一個 adapter；`spec/` 分 `core/spec/flow/` 需求流程、`core/spec/toolchain/` 工具鏈、`core/spec/report/` 報告三個子系統，共用層與 `*-cli.js` 在 `core/spec/` 根目錄）｜`v2/server/` 安全層與組裝入口 `v2/server/index.js`、WS 協定 `v2/server/wshub.js`、監看中樞 `v2/server/watchhub.js`、`routes/`｜`v2/plugins/` 本機 marketplace｜`v2/modules/` 核心模組宣告｜`v2/web/` 前端｜`v2/test/` 測試、示範資料、假指令｜`docs/AI/` 模組文件｜docs/specs/ 規格｜`tools/` 安裝、打包、圖示、功能清單產生器。

## 生效方式細節

- 靜態檔（含 vendor）用 etag＋`Cache-Control: no-cache`，每次都驗證，改過的檔大小或時間一變就拿到新內容；首頁每次重組（注入 token 與圖示）並帶 no-store。
- **延後載入**：設定、需求規格、需求簡報、需求問答紀錄、意見回報、知識庫這 6 個面板用到才動態 import（名單在 `v2/web/js/lazy-map.js`），一樣是 Ctrl+R 生效。首屏模組要用它們一律經 `v2/web/js/lazy.js` 的同名包裝，不可靜態 import（`v2/test/lazy-map.test.js` 守首屏相依圖）；spec 與 grill 的執行紀錄在對話清單畫出後才背景載入。
- PTY 常駐在 PTY 主機：預設（`CC_PTY_HOST` 沒設或 `'1'`，`'0'` 關掉，見 `selftest.md`）由 `v2/ptyhost/host.js` 這個 detached 的純 node 行程持有所有 PTY，伺服器經客戶端（`client.js`）用本機通道連它，連線檔與通道秘密放 `DATA_DIR`，主機日誌 `DATA_DIR/logs/ptyhost/app.log`。Ctrl+R 不會殺掉 claude，重連後 attach 並重播輸出；**`cc web` 重啟伺服器（`cc web --restart`，`v2/ptyhost/restart.js`）對話保留**，新伺服器啟動時領養（`adopt.js`）主機上的終端，領養後暫時失效的東西見 `ISSUES.md`（綁定監看、codex／gemini 第一句綁定、`/clear` 追按鍵）。關閉分頁時伺服器對主機送 `remove`（PTY 已自行結束也送），主機收掉 PTY、刪紀錄並釋放鏡像，重啟後不會再被領養。**Electron 下伺服器在主行程裡**，收尾仍走 `killAllAndWait`（見 `windows.md`）；強制結束 Electron 後主機是否存活，待人工實測。主機崩潰：終端標成已結束並寫 `[cc]` 提示，下次新開對話才重起一次，再失敗退回行程內 node-pty（`ptyReason='host-crashed'`）；沒人接回超過 10 分鐘主機自己結束。主機起不來（逾時、協定不合、no-pty）也退回行程內。`/api/health`、`/api/version`、hello 帶 `ptyMode`／`ptyReason`。不做：前端 token 被拒自動重載（重啟伺服器後請自己重載頁面）、設定頁的主機開關。守門測試 `v2/test/ptyhost-*.test.js`；測試預設 `CC_PTY_HOST=0`，結束後 `tools/ptyhost-leftovers.mjs` 查殘留。

## Electron 自檢與量啟動時間

- 設 `CC_BOOT_TEST=1` 跑 `electron electron/main.js`，看 `electron-boot-ok.txt`；截圖與腳本跑完後另寫 `errors-after.txt`。`CC_BOOT_PROBE=<js 檔>` 改跑指定的 probe（結果檔多一行 `boot=`：whenReadyAt 與 bootTimings；側欄第一筆對話出現的時刻在 `window.__ccConvlistAt`）。要驗畫面又不碰真資料：先 `node v2/test/fixtures.js <空資料夾>`，再帶 `CC_HOME=<該資料夾>`。其他 `CC_BOOT_*` 見 `selftest.md`。
- `npm test` 經 `tools/test.mjs` 自動收集 `v2/test/*.test.js`（刻意不跑的寫進它的 `EXCLUDED` 並附原因）。平行數上限 4：8 最快（16 沒有更快且會出現時序相關的失敗），但開發機同時跑 Unity、模擬器、多個 claude 對話時，8 個平行會把記憶體推到上限、整台電腦卡住，所以降到 6；之後 6 仍讓整台電腦負載過高，再降到 4；實際平行數再依可用記憶體往下調（扣 1 GB 保留、每個平行估 800 MB），`--concurrency=N` 或 `CC_TEST_CONCURRENCY` 可指定。
- 跑一部分：`npm test -- <模組 id…>` 跑那些模組宣告的 tests；`npm test -- --changed`（或 `--changed=origin/main`）挑和改動有關的測試，挑法是模組宣告的 files、測試直接 import 的檔（經 `v2/test` 輔助檔也算）、測試內文提到改動檔的檔名。不追進 server 的相依，所以只經 server 間接碰到的整合測試不會被挑到；`--list` 只印清單（每行路徑 tab 層名）。`--tier=<unit|integration|e2e>` 只跑該層（層對照在 `tools/test-layers.mjs`），可和模組 id、`--changed` 疊加取交集。完整 npm test 是分階段執行：unit → main → 負載敏感的低平行階段，每階段後做殘留檢查，最後印合併摘要。部分跑只用在開發中，push 前跑一次完整的 `npm test`。
- 量啟動時間要用獨立的 `--user-data-dir`：和開著的工作台共用 userData 時，第一次碰 localStorage 會被另一個行程的鎖卡住約 6 秒。
- **基準量測**（T-034）：`npm run bench`（＝`node tools/bench.mjs`，可測邏輯在 `tools/bench-lib.mjs`，守門 `v2/test/bench.test.js`）。每次量測先在拋棄式 `CC_HOME`（fixtures）＋獨立 `--user-data-dir` 起 Electron 自檢，`CC_BOOT_PROBE` 指到 `tools/bench-probe.js`（不點按鈕），量 whenReady、server listen、側欄第一筆對話三個時點（起點都是工具 spawn 的時刻）和整棵行程樹的記憶體（Windows 每 500 ms 取樣，其他平台 n/a）；Electron 起不來或 60 秒內沒寫出結果檔就退回只量 `start()`（`mode: server-only`、`boot.fallbackReason` 寫原因）。接著從外層子行程跑 `node tools/test.mjs` 量牆鐘時間與峰值記憶體。參數：`--runs=N`（重複 N 次取中位數，null 不參與，失敗記進 `runs.failed`）、`--out=<檔.json>`（同資料夾另寫同名 .txt 摘要）、`--concurrency=N`、`--baseline=<基準.json>`（沿用基準的平行數，不同時標 `comparable: false`）、`--timeout=<秒>`（npm test 逾時，預設 900，逾時收整棵樹）。stdout 一律印文字摘要；輸出 JSON 固定 `schema: bench/1`，家目錄換成 `<HOME>`、電腦名稱換成 `<HOST>`。基準數字只留本機證據（docs/specs/ 底下），不進追蹤檔、不外送。
  - 第 0 期基準：`npm run bench -- --runs=3 --out=docs/specs/T-034_evidence/baseline.json`
  - 下一期和基準比：`npm run bench -- --runs=3 --baseline=docs/specs/T-034_evidence/baseline.json --out=docs/specs/<編號>_evidence/bench.json`；要固定平行數就加 `--concurrency`：`npm run bench -- --runs=3 --concurrency=4 --baseline=docs/specs/T-034_evidence/baseline.json --out=docs/specs/<編號>_evidence/bench.json`（和基準平行數不同時輸出會標不可比）。

## 拿證據

- 畫面類（固定工具）：拍照清單 JSON 寫準備哪份假資料、點擊步驟、裁切到哪個元素、要量的 DOM 預期；`node tools/shot.mjs <清單>` 產出證據資料夾裡的壓縮 jpg 和純文字量測報告（`<清單檔名>-report.txt`，也印在 stdout；有不符合時結束碼 1）。清單格式見 `selftest.md`「拍照工具」。資料一律是工具自建的拋棄式 `CC_HOME`，離屏視窗＋paint 取幀，代理工作階段也拍得到新幀。
- 畫面類（工具做不到時）：觸控、減少動態效果、遠端、分頁拖出這類要主行程配合的，用 Electron 自檢拍（資料用 `CC_HOME=<fixtures 資料夾>`，要點擊或量版面再加 `CC_BOOT_SHOT_SCRIPT`），挑要的那幾張搬進證據資料夾。看不清楚就提高品質或寬度重拍。
- 證據資料夾在 docs/specs/ 底下，整個 docs/specs/ 只留本機不進 repo；ticket 完成、回顧文件寫好之後可以直接刪。

## 發布

- 版號推上 main 後 `.github/workflows/release.yml`：tag `v<版號>` 已存在就結束；否則 Windows／macOS 各自打包、Windows 跑自檢，兩邊都成功才建 tag 與 Release。一次約用 14 分鐘的計費額度（macOS 以 10 倍、Windows 以 2 倍計）。

## Agent skills

設定檔在 docs/agents/，只留本機不進 repo。

- Issue tracker：本 repo 的 GitHub Issues（`gh` CLI）。
- Triage labels：預設五個角色名稱（needs-triage、needs-info、ready-for-agent、ready-for-human、wontfix），另加 `spec` 標示規格 issue。
- Domain docs：single-context（根目錄 CONTEXT.md＋docs/adr/，目前都還沒建立）。

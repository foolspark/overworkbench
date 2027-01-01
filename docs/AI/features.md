# 功能清單（由模組宣告產生）

- 涵蓋：12 包內建插件（`features/<id>/module.json`）、21 份核心模組（`v2/modules/*.module.json`）、17 組 API 路由（`v2/server/index.js` 的 `mount*`）的歸屬
- 這份由 `node tools/features.mjs` 從宣告產生，不要手改；改宣告後重產，`v2/test/features-map.test.js` 會比對是否同步
- 宣告格式：英文鍵 `id`、`purpose`、`entry`、`data`、`external`、`files`、`tests`、`docs`、`invariants`、`mergeCandidates`；沒有內容寫「無」。路由歸屬寫在 `entry[].mount`（`{"mount":"mountSpec","at":"v2/server/index.js:411"}`）

## 路由歸屬

| 路由 | 宣告 | 掛載位置 |
|---|---|---|
| `mountConversations` | 核心模組 `conversations` | `v2/server/index.js:408` |
| `mountKnowledge` | 插件 `knowledge` | `v2/server/index.js:409` |
| `mountMisc` | 核心模組 `misc` | `v2/server/index.js:410` |
| `mountAccount` | 核心模組 `account` | `v2/server/index.js:411` |
| `mountIssues` | 插件 `handoff` | `v2/server/index.js:412` |
| `mountHandoffFull` | 插件 `handoff` | `v2/server/index.js:413` |
| `mountGit` | 核心模組 `git` | `v2/server/index.js:414` |
| `mountNotes` | 插件 `notes` | `v2/server/index.js:415` |
| `mountView` | 核心模組 `viewer` | `v2/server/index.js:416` |
| `mountPlugins` | 核心模組 `plugins` | `v2/server/index.js:417` |
| `mountFeedback` | 插件 `feedback` | `v2/server/index.js:418` |
| `mountSpec` | 插件 `spec` | `v2/server/index.js:419` |
| `mountGrill` | 插件 `grill` | `v2/server/index.js:420` |
| `mountRemote` | 插件 `remote` | `v2/server/index.js:421` |
| `mountUpdate` | 核心模組 `update` | `v2/server/index.js:422` |
| `mountQuota` | 插件 `quota` | `v2/server/index.js:423` |
| `mountAgents` | 核心模組 `agents` | `v2/server/index.js:424` |

## 內建插件

### devflow

- 宣告：`features/devflow/module.json`
- **目的**：開發流程：只擁有 reorganize（把太碎的未 push commit 依主題重整）與動作列 b-wrap、b-review、b-test（開發收尾一條龍）
- **入口**：資訊欄的整理按鈕與重整 commit（API 掛在 mountGit，只有 ^/api/git/reorganize 由插件閘門管；git 狀態屬於核心、不受閘門）（`v2/web/js/ui/inspector.js`）；動作列 b-wrap、b-review、b-test（`features/devflow/plugin.json`）
- **資料**：無
- **app 外讀寫**：〔寫〕在使用者的 repo 跑 git（整理 commit 只動未 push 的）（`v2/core/git.js`）；〔寫〕Claude 端 skill 經插件安裝進 Claude 的 scope（`v2/plugins/devflow/claude/.claude-plugin/plugin.json`）
- **檔案**：`v2/core/git.js`；`v2/web/js/ui/inspector.js`；`features/devflow/plugin.json`
- **測試**：`v2/test/git.test.js`
- **文件**：`docs/AI/plugins.md`
- **不變量**：背景呼叫（整理 commit）一律經 core/bgjobs.js 的 runBackground
- **合併候選**：無

### feedback

- 宣告：`features/feedback/module.json`
- **目的**：意見回報：用白話寫，AI 整理成固定格式並附上遮掉使用者名稱的環境資訊，開好預填內容的 GitHub Issue 頁，由使用者自己按送出
- **入口**：`mountFeedback`（`v2/server/index.js:418`）；設定 → 關於的意見回報列（about-feedback）（`v2/web/js/ui/settings.js:591`）
- **資料**：cc-client 的回報副本；cc-client/logs/app.log（CC-65 日誌檔，輪替 3 份）
- **app 外讀寫**：〔開〕用系統瀏覽器開 GitHub Issue 預填頁（不自動送出）（`v2/core/browser.js`）
- **檔案**：`features/feedback/server/feedback.js`；`v2/core/feedback.js`；`v2/core/applog.js`；`v2/web/js/ui/feedback.js`；`features/feedback/plugin.json`
- **測試**：`v2/test/api.test.js`；`v2/test/applog.test.js`
- **文件**：`docs/AI/plugins.md`
- **不變量**：空內容在呼叫 agent／開瀏覽器前就擋下；環境資訊不含家目錄與使用者名稱；全新安裝也預設打開（manifest 的 defaultOn）；日誌寫入前遮掉家目錄、使用者名稱、這次的 token 與常見金鑰；只有使用者勾選才附進回報
- **合併候選**：無

### grill

- 宣告：`features/grill/module.json`
- **目的**：需求問答：照 grilling 設計樹逐輪出題，在面板逐題點選作答直到有共識；另含對話版「一次問完」（Claude 寫題目檔、工作台開面板）
- **入口**：`mountGrill`（`v2/server/index.js:420`）；頂列 req-btn（「需求」選單：問答釐清）（`v2/web/index.html:30`）；對話版一次問完：asks/<終端 id>.json 監看，開分頁時注入 CC_WB_ASK（`v2/server/watchhub.js`）
- **資料**：cc-client 的 grill 執行紀錄（features/grill/lib/grill-run.js）；cc-client/asks/<終端 id>.json（一次問完的題目檔）
- **app 外讀寫**：〔寫〕Claude 端元件（skill）經插件安裝進 Claude 的 scope（`v2/plugins/grill/claude/.claude-plugin/plugin.json`）
- **檔案**：`v2/server/watchhub.js`；`features/grill/server/grill.js`；`v2/core/grill.js`；`features/grill/lib/grill-run.js`；`v2/web/js/ui/grill.js`；`v2/web/js/ui/grillrun.js`；`features/grill/plugin.json`
- **測試**：`v2/test/grill.test.js`；`v2/test/grill-run.test.js`；`v2/test/grill-brief.test.js`；`v2/test/grill-prefs-api.test.js`
- **文件**：`docs/AI/plugins.md`；`docs/AI/brief.md`
- **不變量**：面板版全程不碰對話；對話版只在插件開著時才把題目檔位置（CC_WB_ASK）告訴 claude，看開關不看 declOn；背景呼叫一律經 core/bgjobs.js 的 runBackground
- **合併候選**：`vibe`：同屬需求三段；已由 T-042 收成「需求」入口；`spec`：同屬需求三段，共用 brief 與升級按鈕；已由 T-042 收成「需求」入口

### handoff

- 宣告：`features/handoff/module.json`
- **目的**：接續與待辦：對話結尾的「接續」小報告＋各工作目錄的跨對話待辦（ISSUES.md），離開再回來 30 秒看懂停在哪；詳細接續文件（T-026／CC-73、CC-82）：手動「用詳細接續開新對話」時，壓縮過的對話用壓縮摘要，否則本機擷取事實＋最後幾則回覆直接寫檔（CC-83，都不叫模型）
- **入口**：`mountHandoffFull`（`v2/server/index.js:413`）；`mountIssues`（`v2/server/index.js:412`）；側欄 issues-btn（`v2/web/index.html:51`）；handoff 監看（claude 的家裡的 handoff/）（`v2/server/watchhub.js`）；盤點面板（待辦標題列與側欄專案標題列圖示 triage-btn、側欄專案右鍵 triage-menu，經 lazy.js 載入；建議順序以表格呈現，每列帶編號、驗收方案（步驟＋通過條件）與「交給 Claude」按鈕，被擋住或等外部時不能按）（`v2/web/js/ui/triage.js`）；側欄右鍵與 CC-72 小卡「用詳細接續開新對話」（`v2/web/js/ui/handoff-full.js`）
- **資料**：各工作目錄的 ISSUES.md 與 ISSUES-archive.md（已結案的歸檔）；claude 的家裡的 handoff/（含 T-026 的 <id>-brief.md；CC-82 之前的 <id>-full.md 不再讀寫）
- **app 外讀寫**：〔讀寫〕讀寫使用者工作目錄的 ISSUES.md（只限已知專案目錄）（`features/handoff/server/issues.js:27`）；〔寫〕Claude 端 hook（Stop hook 檢查接續報告）經插件安裝進 Claude 的 scope（`v2/plugins/handoff/claude/.claude-plugin/plugin.json`）；〔寫〕SessionStart hook 把已結案的待辦從 ISSUES.md 搬到同目錄 ISSUES-archive.md（已結案達 20 條、非 resume）（`v2/plugins/handoff/claude/scripts/issues-hint.cjs:72`）
- **檔案**：`v2/server/watchhub.js`；`features/handoff/server/issues.js`；`v2/server/routes/known-dirs.js`；`v2/core/issues.js`；`v2/web/js/ui/issues.js`；`v2/web/js/handoff-map.js`；`v2/web/js/sendto-map.js`；`features/handoff/plugin.json`；`v2/web/js/fullho-map.js`；`features/handoff/lib/fullho.js`；`features/handoff/server/handoff-full.js`；`v2/web/js/ui/handoff-full.js`；`features/handoff/lib/triage.js`；`v2/web/js/triage-map.js`；`v2/web/js/ui/triage.js`；`v2/web/js/issue-line.js`；`tools/gen-hook-parser.mjs`；`v2/web/css/issues.css`；`v2/web/css/triage.css`
- **測試**：`v2/test/issue-line.test.js`；`v2/test/issue-line-single-source.test.js`；`v2/test/issue-line-docs.test.js`；`v2/test/triage-id-source.test.js`；`v2/test/api.test.js`；`v2/test/core.test.js`；`v2/test/plugins.test.js`；`v2/test/handoff-map.test.js`；`v2/test/sendto-map.test.js`；`v2/test/fullho-map.test.js`；`v2/test/fullho.test.js`；`v2/test/triage-route.test.js`；`v2/test/triage-ui.test.js`；`v2/test/triage-map.test.js`
- **文件**：`docs/AI/plugins.md`；`docs/AI/handoff-full.md`
- **不變量**：共用：v2/server/routes/known-dirs.js（knownDirsOf 已知專案白名單）同時被 routes/git.js 用，故留在核心路由目錄、features/handoff 與核心都從那裡 import；待辦行格式與 ISSUE_RE／ASK_HEAD_RE 以 v2/web/js/issue-line.js 為單一來源（core、盤點、前端直接引用；兩支 hook 的內嵌區塊由 tools/gen-hook-parser.mjs 產生），守門測試 v2/test/issue-line.test.js、v2/test/issue-line-single-source.test.js 比對三端一致；插件開關一變就 touch 對話快照，觸發重掃（v2/server/index.js 的 handoffOn）；未知目錄的寫入一律拒絕；編號與查詢一律把 ISSUES-archive.md 一起算（歸檔在前、同 id 以 ISSUES.md 為準），不然新編號會撞到已歸檔的條目；詳細接續零注入：只在使用者按「用詳細接續開新對話」時讀存檔寫 brief，絕不往任何終端寫字、沒有背景排程；擷取不帶工具輸出、檔案內容、憑證，也不叫模型（docs/specs/T-026_詳細接續文件.md 的 CC-82、CC-83 變更）
- **合併候選**：無

### knowledge

- 宣告：`features/knowledge/module.json`
- **目的**：知識庫：跨專案的技術筆記、筆記、專案記憶與 Skills 一處瀏覽；把對話裡踩過的坑萃取成技術筆記，並維護 tech-kb/INDEX.md 回流給之後的對話
- **入口**：`mountKnowledge`（`v2/server/index.js:409`）；側欄 kb-btn（`v2/web/index.html:50`）；tech-kb 監看與 INDEX 重建（`v2/server/watchhub.js`）
- **資料**：claude 的家裡的 tech-kb/（技術筆記與 INDEX.md）
- **app 外讀寫**：〔讀寫〕讀寫 ~/.claude/tech-kb 與讀 ~/.claude 的 skills、專案記憶（claude 沒啟用就不碰）（`v2/core/knowledge.js`）
- **檔案**：`v2/server/watchhub.js`；`features/knowledge/server/knowledge.js`；`v2/core/knowledge.js`；`v2/core/harvest.js`；`v2/web/js/ui/knowledge.js`；`features/knowledge/plugin.json`
- **測試**：`v2/test/core.test.js`；`v2/test/api.test.js`
- **文件**：`docs/AI/plugins.md`
- **不變量**：tech-kb/INDEX.md 只在插件啟用且 claude 啟用時維護；save 會先備份並限制在知識庫範圍內
- **合併候選**：`notes`：相關筆記與知識庫都在列 md 文件，入口可整合；交給後續 R4 的 spec 逐項核准（D6）

### notes

- 宣告：`features/notes/module.json`
- **目的**：相關筆記：資訊欄列出這個對話的 agent 讀過、產出或改過的 .md／.html／圖片／pdf，點一下就開；可改名、在檔案總管顯示、做成視覺化 html
- **入口**：`mountNotes`（`v2/server/index.js:415`）；資訊欄的相關筆記卡片（`v2/web/js/ui/inspector.js`）
- **資料**：無（只讀對話存檔推出檔案清單；視覺化 html 寫在原檔旁）
- **app 外讀寫**：〔讀〕讀對話提到的工作目錄檔案（LIST_EXT 限定副檔名）（`v2/core/notes.js`）
- **檔案**：`features/notes/server/notes.js`；`v2/server/routes/note-list.js`；`v2/core/notes.js`；`v2/core/agents/notescan.js`；`features/notes/lib/visualize.js`；`features/notes/plugin.json`
- **測試**：`v2/test/notes.test.js`；`v2/test/notes-agents.test.js`
- **文件**：`docs/AI/viewer.md`
- **不變量**：共用：v2/server/routes/note-list.js（listNotes）同時被檢視頁 routes/view.js 用，故留在核心路由目錄、features/notes 與核心都從那裡 import；證據資料夾（docs/specs/*_evidence/）不列進相關筆記；遠端裝置開檔走 /view/ 簽章網址，不叫主機開東西
- **合併候選**：`knowledge`：都在列 md 文件，入口可整合；交給後續 R4 的 spec 逐項核准（D6）

### quota

- 宣告：`features/quota/module.json`
- **目的**：用量額度：在資訊欄顯示 Claude 訂閱方案（與 Codex）的額度已用百分比與重置時間；預設關閉，打開才讀本機 Claude Code 的登入 token
- **入口**：`mountQuota`（`v2/server/index.js:423`）；資訊欄的額度卡片（wireQuota）（`v2/web/js/ui/quota.js`）
- **資料**：無（token 與結果只在記憶體）
- **app 外讀寫**：〔讀〕讀本機 Claude Code 的登入憑證（macOS 鑰匙圈、Windows／Linux 的 .credentials.json），只送到 api.anthropic.com（`v2/core/quota.js`）
- **檔案**：`features/quota/server/quota.js`；`v2/core/quota.js`；`v2/core/quota-map.js`；`v2/web/js/quota-view.js`；`v2/web/js/ui/quota.js`；`features/quota/plugin.json`
- **測試**：`v2/test/quota.test.js`；`v2/test/quota-core.test.js`；`v2/test/quota-api.test.js`；`v2/test/quota-view.test.js`；`v2/test/quota-codex.test.js`
- **文件**：`docs/AI/quota.md`
- **不變量**：沒開時絕不讀憑證、不打 endpoint；token 只在記憶體（不寫檔、不進 log、不回前端、不放命令列）；不自動重試
- **合併候選**：無

### remote

- 宣告：`features/remote/module.json`
- **目的**：遠端存取：經 Tailscale 讓配對過的手機或另一台電腦用瀏覽器操作這台電腦上的工作台；兩個 listener、閘門、配對、裝置管理、自動管理 tailscale serve、切換電腦
- **入口**：`mountRemote`（`v2/server/index.js:421`）；遠端入口 listener 與閘門（remoteHandler）（`v2/server/index.js`）；設定 → 遠端存取、頂列 pc-btn（切換電腦）（`v2/web/index.html:29`）
- **資料**：cc-client 的 devices.json（配對過的裝置）
- **app 外讀寫**：〔寫〕執行 tailscale serve 設定對外埠（只收自己設的）（`v2/core/remote.js`）
- **檔案**：`features/remote/server/remote.js`；`v2/core/remote.js`；`v2/web/js/ui/remote.js`；`v2/web/js/remotewizard.js`；`v2/web/js/ui/peers.js`；`v2/web/js/peerlist.js`；`features/remote/plugin.json`；`v2/web/css/remote.css`
- **測試**：`v2/test/remote.test.js`；`v2/test/remote-wizard.test.js`
- **文件**：`docs/AI/remote.md`
- **不變量**：請求是不是遠端只看它從哪個 listener 進來；閘門在所有路由、靜態檔、token 注入之前，讀不到資料一律拒絕；tailscale serve 一律帶逾時並整組終止；啟動不等 tailscale（背景執行，v2/test/remote.test.js:1450）；遠端裝置打插件 API 一律 403
- **合併候選**：無

### spec

- 宣告：`features/spec/module.json`
- **目的**：需求規格：把原始需求自動跑完分類 → 詳細掃描 → 一次問完（追問到沒有問題）→ 草案與審查（企劃大綱）→ 寫出規格（細分 AC 與切片、自我審查最多 3 輪），在目標專案輸出 spec，並一鍵開新對話照 spec 開發
- **入口**：`mountSpec`（`v2/server/index.js:419`）；頂列 req-btn（「需求」選單：完整規格、規格＋全自動開發）（`v2/web/index.html:30`）；Ctrl+K 指令 spec 與更多選單（`features/spec/plugin.json`）
- **資料**：目標專案的 docs/specs/<編號>_*.md 與 _evidence/；cc-client 的 spec 執行紀錄（v2/core/spec/store.js）；目標專案 ISSUES.md 的 ticket 行
- **app 外讀寫**：〔寫〕在目標專案寫 docs/specs 與 ISSUES.md（使用者指定的工作目錄）（`v2/core/spec/flow/render.js`）；〔讀〕對目標專案跑 git log／git status（traceSource）（`v2/core/spec/git.js`）；〔寫〕在 ~/.claude/agents 裝全自動開發的切片子代理 cc-slice.md（只覆寫工作台裝的版本）（`v2/core/spec/toolchain/agent.js:24`）
- **檔案**：`features/spec/server/spec.js`；`v2/core/spec/flow/pipeline.js`；`v2/core/spec/flow/claude.js`；`v2/core/spec/flow/render.js`；`v2/core/spec/store.js`；`v2/core/spec/devmark.js`；`v2/core/spec/recent.js`；`v2/core/spec/cost.js`；`v2/core/spec/git.js`；`v2/core/spec/flow/prompts.js`；`v2/core/spec/flow/schemas.js`；`v2/core/spec/flow/prefix.js`；`v2/core/spec/flow/gapsync.js`；`v2/core/spec/flow/recall.js`；`v2/core/spec/flow/cross.js`；`v2/core/spec/flow/patch.js`；`v2/web/js/ui/spec.js`；`v2/web/js/spec-metrics-map.js`；`v2/web/js/spec-cost-map.js`；`v2/core/spec/flow/rebase.js`；`v2/web/js/spec-rebase-map.js`；`v2/core/spec/report/usage.js`；`v2/core/spec/usage-cli.js`；`v2/core/spec/report/measure.js`；`v2/core/spec/metrics-cli.js`；`v2/core/spec/report/report.js`；`v2/core/spec/report-cli.js`；`v2/core/spec/report/report-theme.js`；`v2/core/spec/report-theme-cli.js`；`v2/core/spec/report/report-theme/theme.css`；`v2/core/spec/report/report-theme/theme.js`；`v2/core/spec/toolchain/card.js`；`v2/core/spec/card-cli.js`；`v2/core/spec/guards-cli.js`；`v2/core/spec/toolchain/scope.js`；`v2/core/spec/preflight-cli.js`；`v2/core/spec/evidence-cli.js`；`v2/core/spec/related-cli.js`；`v2/core/spec/ask-cli.js`；`v2/core/spec/commit-cli.js`；`v2/core/spec/finish-cli.js`；`v2/core/spec/pr-cli.js`；`v2/core/spec/verify-cli.js`；`v2/core/spec/baseline-cli.js`；`v2/core/spec/shot-unity-cli.js`；`v2/core/spec/toolchain/agent.js`；`v2/core/spec/cli-path.js`；`v2/core/spec/slice-guard.js`；`features/spec/plugin.json`；`v2/web/css/spec.css`；`v2/web/js/ui/spec/flow-format.js`；`v2/web/js/ui/spec/report-html.js`；`v2/web/js/ui/spec/toolchain-note.js`
- **測試**：`v2/test/spec-api.test.js`；`v2/test/spec-pipeline.test.js`；`v2/test/spec-pipeline-adjust.test.js`；`v2/test/spec-pipeline-adjust2.test.js`；`v2/test/spec-flow.test.js`；`v2/test/spec-render.test.js`；`v2/test/spec-brief.test.js`；`v2/test/spec-gapsync.test.js`；`v2/test/spec-recall.test.js`；`v2/test/spec-recommend.test.js`；`v2/test/spec-metrics.test.js`；`v2/test/spec-cross.test.js`；`v2/test/spec-review-tier.test.js`；`v2/test/spec-patch.test.js`；`v2/test/spec-calls.test.js`；`v2/test/spec-review-gate.test.js`；`v2/test/spec-rebase-base.test.js`；`v2/test/spec-rebase-detect.test.js`；`v2/test/spec-rebase-list.test.js`；`v2/test/spec-rebase-only.test.js`；`v2/test/spec-rebase-judge.test.js`；`v2/test/spec-rebase-revise.test.js`；`v2/test/spec-rebase-rerun.test.js`；`v2/test/spec-rebase-release.test.js`；`v2/test/spec-usage.test.js`；`v2/test/spec-measure.test.js`；`v2/test/spec-report.test.js`；`v2/test/spec-report-theme.test.js`；`v2/test/spec-card.test.js`；`v2/test/spec-scope.test.js`；`v2/test/spec-preflight.test.js`；`v2/test/spec-evidence.test.js`；`v2/test/spec-related.test.js`；`v2/test/spec-ask.test.js`；`v2/test/spec-commit.test.js`；`v2/test/spec-finish.test.js`；`v2/test/spec-verify.test.js`；`v2/test/spec-baseline.test.js`；`v2/test/spec-shot-unity.test.js`；`v2/test/spec-subsystem-boundary.test.js`；`v2/test/t039-docs-sync.test.js`；`v2/test/spec-devcost-routes.test.js`；`v2/test/spec-cost-map.test.js`；`v2/test/spec-cost-panel.test.js`；`v2/test/spec-ui-split.test.js`；`v2/test/t042-spec-mode.test.js`；`v2/test/spec-pr.test.js`；`v2/test/spec-falsify.test.js`
- **文件**：`docs/AI/plugins.md`；`docs/AI/brief.md`
- **不變量**：第 4、5 步自己不出題：自我審查找到的漏問與 spec 裡信心「低」的假設一律退回第 3 步補問（必答，每筆紀錄最多 3 次，同一題不重問），答完接回原步驟照答案修訂；auto 模式或補問用完時才照建議寫進 spec 標低信心；漏問一律記成流程缺陷（escapes.jsonl），不能卡在「低信心假設擋定案」；第 3、4 步讀不到檔（tools:'none'），事實只來自第 2 步：缺的事實列 factGaps，退回第 2 步只補掃那幾題（「［步驟 2／補掃］」）、答案併回 scan.out 後接回原步驟；同一題不重掃、每筆紀錄最多 MAX_GAP_SCANS 次，用完改標「待查證」；第 2 步是整個 spec 的事實依據：否定的事實（沒有／沒被用到）要搜遍所有寫法與檔案類型，問人之前「［步驟 2／事實查核］」重新讀檔驗證並改寫 scan.out；第 5 步讀不到檔的推測標「待查證」（開工時查證），不標「低」、不觸發補問；spec 提示詞開頭的「［步驟 N／」是假 claude 辨識步驟用的，不可改格式（同一步有多支提示詞時，例如「［步驟 4／大綱］」「［步驟 5／細分］」「［步驟 5／自我審查］」，假 claude 用「步驟號／名稱」分）；背景呼叫一律經 core/bgjobs.js 的 runBackground；開發報告 <編號>_報告.html 只由 core/spec/report/report.js 從 <編號>_evidence/slices/*.json 組出，子代理不手寫 html；卡片保留 data-ac／data-verdict／data-q（handoff 插件 spec-report-guard.cjs 讀），重組時原樣保留 cc-usage 用量區塊；版面（樣式與互動 JS）只來自 core/spec/report/report-theme/ 的範本（從使用者定案的報告抽出），範本用到的 class 與 id 產生器輸出都要有（report-theme-cli.js --check 走樣檢查為空）；全自動開發的派工卡只由 core/spec/toolchain/card.js 從 spec md 切出（spec 是唯一來源，不另存一份規格）、寫在 repo 的 .git/cc-cards/（不進 docs/specs、不 commit，免得被 Stop hook 當成 spec 相關檔的未 commit 修改）；主對話只跑指令拿路徑、不讀卡；切片工具執行器只在 v2/core/spec，專案只放資料（不在專案裡放工具腳本）：preflight-cli 開工前檢查（在遠端預設分支上就切到 feat/<編號>、基準 commit 不在 HEAD 歷史上就換成分岔點，其餘只讀 git）、evidence-cli 紅／綠燈證據、related-cli 找相關守護測試、ask-cli 加待確認題與改票狀態、commit-cli 切片 commit（docs/specs 被 .gitignore 忽略時每片只有程式那一筆）、finish-cli 收尾機械檢查、pr-cli 收尾產 PR 標題與描述草稿 docs/specs/<編號>_PR.md（push 與開 PR 由人執行）、verify-cli 切收尾驗收卡（約束清單＋帶標記 commit 的 diff，給只寫 verify.json 的驗收子代理）、baseline-cli 開工前存完整測試基準線、收尾比對出新增失敗（有新增失敗時 finish-cli 不通過、結案守門擋下）、shot-unity-cli 依拍照清單一個指令拍完 Unity 截圖（拍照清單 JSON 與操作 UI 的 .cs 算資料）；路徑由派工卡帶入（/api/spec/meta 的 *Cli）；v2/core/spec 分三子系統（T-039）：flow/ 需求流程（pipeline、prompts、schemas、render、claude、rebase、recall、cross、patch、prefix、gapsync）、toolchain/ 開發工具鏈（card、scope、agent）、report/ 報告（report、report-theme 與其範本、usage、measure）；跨子資料夾只允許 toolchain 引 report，其餘不得互引；根目錄是共用層（devmark、store、recent、cost、git，core 與其他插件也引用，不得引用子資料夾）、基礎檔（cli-path、slice-guard）與全部 *-cli.js 入口（對外路徑固定 v2/core/spec/<n>-cli.js，不搬進子資料夾）；歸屬表與依賴規則由 v2/test/spec-subsystem-boundary.test.js 守；spec 開發分頁帶 CC_WB_SPEC_DEV，同專案同編號只能有一個活的開發分頁（v2/server/wshub.js 的 sameSpec）；第 4 步大綱與定稿 spec 開頭的「人讀重點」只由 render.js 的 digestLines 從既有欄位組出（不多一次 AI 呼叫）、只給人看：送審草稿不帶，第 4 步自我審查與調整出題送進 AI 前用 stripDigest 拿掉，段名不得和 card.js parseSpec 讀的段落重複、切片寫成子行不用「- **S1**」開頭；AC 的失敗情況（falsify）是必填欄位，lintSpec 只在 AC 有這個欄位時檢查（舊 spec 的 lint 輸出不變）
- **合併候選**：`vibe`：同屬需求三段（簡報 → 問答 → 規格）；已由 T-042 收成「需求」入口；`grill`：同屬需求三段，共用 brief；已由 T-042 收成「需求」入口

### tabcolor

- 宣告：`features/tabcolor/module.json`
- **目的**：分頁顏色：對話裡用 /color 設的顏色同步標在上方分頁與側欄對話列，資訊欄也能直接點色塊換色
- **入口**：分頁右鍵 tab-color 與資訊欄色塊（color-swatches）（`v2/web/js/ui/inspector.js`）
- **資料**：cc-client 的 convmeta（顏色）；claude 的 jsonl 裡的 /color 紀錄（單向回寫）
- **app 外讀寫**：無
- **檔案**：`v2/core/convmeta.js`；`v2/web/js/tabs.js`；`v2/web/js/ui/inspector.js`；`features/tabcolor/plugin.json`
- **測試**：`v2/test/convmeta.test.js`
- **文件**：`docs/AI/agents-session.md`；`docs/AI/sidebar.md`
- **不變量**：色條以 convmeta 優先，其次才是 jsonl 的 /color
- **合併候選**：無

### themes

- 宣告：`features/themes/module.json`
- **目的**：配色模板：20 套內建配色、自訂模板（邊改邊預覽）、匯入匯出與 AI 配色；沒啟用時只有核心的深色／淺色兩套
- **入口**：設定 → 外觀的模板區（`v2/web/js/ui/settings.js`）；POST /api/themes/ai（掛在 mountMisc 底下，由插件閘門管）（`v2/server/routes/misc.js:132`）
- **資料**：cc-client/v2-settings.json 的自訂模板
- **app 外讀寫**：無
- **檔案**：`v2/core/themes.js`；`v2/core/aitheme.js`；`v2/web/js/theme.js`；`features/themes/plugin.json`
- **測試**：`v2/test/core.test.js`；`v2/test/api.test.js`
- **文件**：無
- **不變量**：內建模板只定義在 core/themes.js（20 個 CSS 變數），隨 GET /api/settings 給前端；終端讀 --term-bg／--fg，套色後要 applyTermSettings()
- **合併候選**：無

### vibe

- 宣告：`features/vibe/module.json`
- **目的**：需求簡報：用便宜快速的模型把白話需求整理成可以直接丟給 Claude 開工的簡報（目標、要做／不做、驗收條件、待確認）
- **入口**：頂列 req-btn（「需求」選單：快速簡報）（`v2/web/index.html:30`）；POST /api/vibe（掛在 mountMisc 底下，由插件閘門 ^/api/vibe$ 管）（`v2/server/routes/misc.js:121`）
- **資料**：cc-client 的 brief 紀錄（v2/core/brief.js）
- **app 外讀寫**：無
- **檔案**：`v2/core/vibe.js`；`v2/core/brief.js`；`v2/web/js/ui/vibe.js`；`features/vibe/plugin.json`
- **測試**：`v2/test/vibe-brief.test.js`；`v2/test/upgrade.test.js`；`v2/test/brief.test.js`；`v2/test/req-map.test.js`；`v2/test/t042-topbar.test.js`；`v2/test/t042-menu-toast.test.js`；`v2/test/t042-docs-sync.test.js`
- **文件**：`docs/AI/brief.md`；`docs/AI/agents-runner.md`
- **不變量**：背景呼叫一律經 core/bgjobs.js 的 runBackground；空需求在呼叫 agent 前就擋下
- **合併候選**：`grill`：同屬需求三段；已由 T-042 收成「需求」入口；`spec`：同屬需求三段，簡報可升級成 spec；已由 T-042 收成「需求」入口

## 核心模組

### account

- 宣告：`v2/modules/account.module.json`
- **目的**：三家 agent 的帳號區（單一 mount）：/api/agents/:id/account… 查登入狀態、存 token 或 API key、測試連線、登入、登出、搬進工作台與外部終端，登入方式 authMethod；舊 /api/account… 保留一輪，當作 claude 的同 handler 別名
- **入口**：`mountAccount`（`v2/server/index.js:411`）
- **資料**：系統憑證庫（金鑰）；cc-client/v2-settings.json 的 agents.<id>.creds（只存末 4 碼＋日期）
- **app 外讀寫**：〔讀寫〕讀寫作業系統憑證庫（macOS security、Windows PasswordVault、Linux secret-tool），CC_HOME／CC_BOOT_TEST 下 fail-closed（`v2/core/keystore.js`）；〔讀寫〕執行 codex login status／login／logout；開外部終端（Windows wt、macOS Terminal.app）（`v2/core/agents/acctkit.js`）
- **檔案**：`v2/server/routes/account.js`；`v2/core/account.js`；`v2/core/keystore.js`；`v2/core/agents/auth.js`；`v2/core/agents/acctkit.js`；`v2/core/agents/claude/account.js`；`v2/core/agents/codex/account.js`；`v2/core/agents/gemini/account.js`；`v2/core/reveal.js`；`v2/web/js/ui/agentaccount.js`
- **測試**：`v2/test/agent-account.test.js`；`v2/test/agent-account-cli.test.js`；`v2/test/agent-auth-cli.test.js`；`v2/test/keystore.test.js`；`v2/test/agent-auth.test.js`
- **文件**：`docs/AI/agents-account.md`；`docs/AI/agents-auth.md`
- **不變量**：金鑰值不上命令列、錯誤不帶 stderr；金鑰只存系統憑證庫，只在啟動 agent 時經 authEnv 注入；閘門順序固定：遠端非 GET 403 → 不認得或沒有 account／auth → header 不符 → 沒啟用（claude 的後兩關交給 featureGate('account')）；macOS 外部終端在測試環境 fail-closed；Windows 的 wt.exe 驗證一律注入 spawn
- **合併候選**：無

### agents

- 宣告：`v2/modules/agents.module.json`
- **目的**：多代理：claude／codex／gemini 的 adapter registry、啟用規則與預設 agent、指令偵測、首次啟動偵測、閘控與徽章
- **入口**：`mountAgents`（`v2/server/index.js:424`）；agent registry（`v2/core/agents/index.js`）；設定 → Agent 頁（`v2/web/js/ui/agentpage.js`）
- **資料**：cc-client/v2-settings.json 的 agents 欄位；cc-client/bin/（claude 轉接檔，只有執行檔路徑；CC-126）
- **app 外讀寫**：〔讀〕執行各 agent 的指令查版本（只查已啟用的；全新安裝時偵測本機有哪些 agent）（`v2/core/agents/detect.js`）；〔讀〕讀各 agent 自己的家（claude 的 ~/.claude、codex、gemini 的存檔，非 claude 一律唯讀）（`v2/core/agents/fsread.js`）
- **檔案**：`v2/server/routes/agents.js`；`v2/core/agents/index.js`；`v2/core/agents/gate.js`；`v2/core/agents/launchable.js`；`v2/core/agents/firstrun.js`；`v2/core/agents/detect.js`；`v2/core/agents/claude/childauth.js`；`v2/core/agents/claude/childauth-run.mjs`；`v2/web/js/agents-map.js`；`v2/web/js/agentbadge.js`
- **測試**：`v2/test/agents.test.js`；`v2/test/agent-gate.test.js`；`v2/test/agent-settings.test.js`；`v2/test/agent-default.test.js`；`v2/test/first-run.test.js`；`v2/test/claude-childauth.test.js`
- **文件**：`docs/AI/agents.md`；`docs/AI/agents-enable.md`；`docs/AI/agents-session.md`；`docs/AI/agents-tui.md`；`docs/AI/agents-page.md`
- **不變量**：工作台只經 core/agents/ 的 registry（agents.get(id)）認識 agent；paths.js 的常數只有 agents/claude/ 可以 import；非 claude 的存檔一律唯讀；沒啟用的 agent（含 claude）的指令與存檔一律不碰；缺 agent 欄位當 LEGACY_AGENT，它與 defaultAgentOf 不可互換；金鑰只存系統憑證庫，只在啟動 agent 時經 authEnv 注入；全新安裝時首次偵測一定要在任何監看、掃描、偵測之前寫進設定（D30）
- **合併候選**：無

### bgjobs

- 宣告：`v2/modules/bgjobs.module.json`
- **目的**：背景工作：App 自己發起的一次性 AI 呼叫（AI 命名、補關鍵字、意見回報、vibe、視覺化、AI 配色、整理 commit、萃取知識、需求 → Spec、一次問完、工作台盤點），選 runner、兩級模型與退路
- **入口**：runBackground（唯一入口）（`v2/core/bgjobs.js:134`）
- **資料**：cc-client 的 bg-sessions.json（背景 session 黑名單）
- **app 外讀寫**：〔執行〕spawn claude／codex／gemini 跑一次性工作（`v2/core/agents/runchild.js`）
- **檔案**：`v2/core/bgjobs.js`；`v2/core/agents/runchild.js`；`v2/core/agents/claude/runner.js`；`v2/core/agents/codex/runner.js`；`v2/core/agents/gemini/runner.js`；`v2/core/bgsessions.js`
- **測試**：`v2/test/bg-runner.test.js`；`v2/test/bg-jobs.test.js`；`v2/test/bg-pick.test.js`
- **文件**：`docs/AI/agents-runner.md`
- **不變量**：一律經 core/bgjobs.js 的 runBackground（唯一入口，呼叫端不自己 spawn、不注入現有對話）；claude 的 argv 守在凍結的 bg-runner.snap.json
- **合併候選**：無

### brief

- 宣告：`v2/modules/brief.module.json`
- **目的**：需求三段的 brief 與決策排序：vibe → grill 面板版 → spec 共用的 brief 結構、出題作答與決策、更正目標、三段之間的預填與升級按鈕
- **入口**：共用 brief 結構與 BRIEF_ROUND（`v2/core/brief.js`）；升級按鈕的判斷（`v2/web/js/upgrade-map.js`）
- **資料**：vibe／grill／spec 各自的紀錄裡的 brief 欄位
- **app 外讀寫**：無
- **檔案**：`v2/core/brief.js`；`v2/core/spec/flow/pipeline.js`；`features/grill/lib/grill-run.js`；`v2/core/vibe.js`；`v2/web/js/upgrade-map.js`；`v2/web/js/ui/qcard.js`
- **測試**：`v2/test/brief.test.js`；`v2/test/upgrade.test.js`；`v2/test/spec-brief.test.js`
- **文件**：`docs/AI/brief.md`
- **不變量**：無（舊 CLAUDE.md 未列）
- **合併候選**：`vibe`：brief 是需求三段合併的共同底層；入口合併交給後續 R4 的 spec（D6）

### conversations

- 宣告：`v2/modules/conversations.module.json`
- **目的**：對話清單與對話生命週期：掃描已啟用 agent 的存檔、快照索引、排序、接續、歸檔／還原、刪除進系統回收區、改名與 AI 命名
- **入口**：`mountConversations`（`v2/server/index.js:408`）；側欄對話清單 #convlist（`v2/web/index.html:47`）
- **資料**：各 agent 自己的對話存檔（claude 的 projects/*.jsonl 等，唯讀為主）；cc-client/archive/conversations/（歸檔）；cc-client/v2-state.json；~/.claude/cache/ 的清單索引（可再生）
- **app 外讀寫**：〔讀寫〕讀 agent 的對話存檔；歸檔＝搬到 cc-client，刪除＝送進系統回收區（`v2/core/conversations.js:265`）
- **檔案**：`v2/server/watchhub.js`；`v2/server/routes/conversations.js`；`v2/core/conversations.js`；`v2/core/convindex.js`；`v2/core/convmeta.js`；`v2/core/autotitle.js`；`v2/core/cleararchive.js`；`v2/core/paths.js`；`v2/web/js/ui/sidebar.js`
- **測試**：`v2/test/core.test.js`；`v2/test/api.test.js`；`v2/test/sessionstore.test.js`；`v2/test/agents-store.test.js`；`v2/test/compact-usage.test.js`；`v2/test/watchhub.test.js`
- **文件**：`docs/AI/agents-session.md`；`docs/AI/sidebar.md`
- **不變量**：對話快照的信任時間：沒有監看 1500ms、有監看 10000ms，由 storeWatch.sync() 切換（v2/server/watchhub.js:50、v2/server/watchhub.js:93；預設值 v2/core/convindex.js:4）；對話真實工作目錄以 jsonl 內的 cwd 為準，不是資料夾名（資料夾名＝cwd 把非英數字元換成 -，不可逆）；工作台資料放 ~/.claude/cc-client/；~/.claude/cache/ 視為可再生、只放清單索引；使用者資料只進回收區或歸檔：刪除走 sendToRecycleBin，其他平台直接拒絕、絕不退回 rm；搬移或刪除 jsonl 前先關掉該對話的分頁；清單只看已啟用 agent 的存檔；排序看 activeAt（最後一次送出訊息），不看 mtime；App 自己搬動或改寫對話後一律呼叫 ctx.convChanged()，不直接 broadcast changed
- **合併候選**：無

### ctxwin

- 宣告：`v2/modules/ctxwin.module.json`
- **目的**：🧠 用量的分母：開 claude 時用 --settings 掛 statusline relay 記下 context 上限，同時轉交使用者原本的 statusLine；分母三層退路
- **入口**：relayArgs（claude 的 launch() 帶 --settings）（`v2/core/ctxwin.js:29`）
- **資料**：cc-client/ctx/<session_id>.json
- **app 外讀寫**：〔讀〕讀專案與使用者 settings.json 的 statusLine，用 --settings 注入（不改使用者的檔）（`v2/core/ctxwin.js:20-34`）
- **檔案**：`v2/core/ctxwin.js`；`v2/core/statusline-relay.cjs`；`v2/core/agents/claude/launch.js`
- **測試**：`v2/test/core.test.js`；`v2/test/claude-launch.test.js`
- **文件**：`docs/AI/ctxwin.md`
- **不變量**：relay 只掛在 claude 的 launch()，不改使用者設定
- **合併候選**：無

### discover

- 宣告：`v2/modules/discover.module.json`
- **目的**：找插件：列出 marketplace 上可裝的 Claude Code 插件、依 scope 安裝、marketplace 增刪，並判定插件的 Claude 端是不是手動安裝
- **入口**：/api/plugins 的 discover 與 external 路由（掛在 mountPlugins 底下）（`v2/server/routes/plugins.js`）；設定 → 插件頁的「找插件」頁籤（`v2/web/js/discover-map.js`）
- **資料**：可再生的 discover 快取檔（AVAILABLE_FILE）
- **app 外讀寫**：〔讀〕讀 ~/.claude/settings.json 的 hooks 與 ~/.claude/skills，判定是不是手動安裝（`v2/core/plugins.js:163-191`）；〔寫〕依 scope 安裝與 marketplace 增刪（同 plugins 模組的 claude plugin 指令）（`v2/core/plugins.js:380-391`）
- **檔案**：`v2/core/plugins.js`；`v2/core/plugin-details.js`；`v2/web/js/discover-map.js`
- **測試**：`v2/test/discover.test.js`
- **文件**：`docs/AI/plugins.md`
- **不變量**：工作台自己的兩個 marketplace（overworkbench、overworkbench-user）不能從這裡移除；只限本機（路由擋遠端）；在 CC_HOME 時 claude 也用那份設定，不碰真的 ~/.claude
- **合併候選**：無

### git

- 宣告：`v2/modules/git.module.json`
- **目的**：git 操作 API：資訊欄的分支與狀態、整理 commit、分支頁（狀態與分支屬於核心；只有 /api/git/reorganize 歸 devflow 插件）
- **入口**：`mountGit`（`v2/server/index.js:414`）
- **資料**：無
- **app 外讀寫**：〔讀寫〕在使用者的 repo 跑 git（狀態、分支、整理未 push 的 commit）（`v2/core/git.js`）
- **檔案**：`v2/server/routes/git.js`；`v2/core/git.js`
- **測試**：`v2/test/git.test.js`
- **文件**：`docs/AI/sidebar.md`
- **不變量**：狀態與分支屬於核心：GET /api/git/status 不受閘門、devflow 關掉也回資料；只有 /api/git/reorganize 由 devflow 插件的閘門管（關掉回未啟用）；整理 commit 只動未 push 的
- **合併候選**：無

### misc

- 宣告：`v2/modules/misc.module.json`
- **目的**：雜項 API：設定與狀態讀寫、專案清單與最愛、選資料夾、動作目錄、長任務、模型清單、外部終端、關於與贊助、貼圖與上傳、關閉伺服器
- **入口**：`mountMisc`（`v2/server/index.js:410`）；GET／POST /api/settings（`v2/server/routes/misc.js:33`）
- **資料**：cc-client/v2-settings.json；cc-client/v2-state.json；cc-client/paste-images/；cc-client/uploads/；cc-client/usage.json（使用計數：功能入口 id 的次數與最後使用日，只存本機、不外送）；基準量測結果（npm run bench 的 --out 指定的 JSON＋同名 .txt，放 docs/specs/<編號>_evidence/，只存本機、不外送）
- **app 外讀寫**：〔開〕開外部終端或系統瀏覽器（/api/external、/api/donate/open）（`v2/server/routes/misc.js:154`）
- **檔案**：`v2/server/routes/misc.js`；`v2/core/settings.js`；`v2/core/store.js`；`v2/core/actions.js`；`v2/core/app-actions.js`；`v2/core/upload.js`；`v2/core/usage.js`；`v2/web/js/track.js`；`v2/core/donate.js`；`tools/bench.mjs`；`tools/bench-lib.mjs`；`tools/bench-retro.mjs`；`tools/bench-probe.js`；`tools/usage-report.mjs`；`v2/web/css/layers.css`；`v2/web/css/settings.css`
- **測試**：`v2/test/api.test.js`；`v2/test/upload.test.js`；`v2/test/donate.test.js`；`v2/test/agent-settings.test.js`；`v2/test/bench.test.js`；`v2/test/bench-before.test.js`；`v2/test/bench-final.test.js`；`v2/test/bench-t042.test.js`；`v2/test/ptyhost-retro.test.js`；`v2/test/usage.test.js`；`v2/test/usage-api.test.js`；`v2/test/usage-track.test.js`；`v2/test/usage-report.test.js`；`v2/test/readme-plugins.test.js`
- **文件**：`docs/AI/agents-enable.md`；`docs/AI/workflow.md`
- **不變量**：設定與狀態都走 core/store.js 的原子寫入＋序列化＋.bak 退路；上傳上限 100MB 前後端各擋一次；POST /api/settings 守住最後一個 agent、預設與背景 agent 移轉的不變式；基準量測（tools/bench.mjs）只用拋棄式 CC_HOME 與獨立 user-data-dir、不改 electron/main.js；結果只存本機、不外送，輸出前遮蔽家目錄與電腦名稱；使用計數（/api/usage、core/usage.js）只記功能入口 id 與次數、最後使用日，只存本機、不外送；遠端裝置一律 403；結束前 flush 有 2 秒上限、失敗不擋 shutdown
- **合併候選**：無

### mobile

- 宣告：`v2/modules/mobile.module.json`
- **目的**：手機版面與觸控輸入：窄視窗單欄版面（抽屜、全螢幕圖層、底部面板）、特殊鍵列、螢幕鍵盤避讓、觸控捲動、長按選單、選取文字檢視、上傳鍵
- **入口**：MOBILE_MQ 與 wireMobile（`v2/web/js/mobile.js:10`）；手機特殊鍵列 wireSoftKeys（`v2/web/js/softkeys.js`）
- **資料**：無
- **app 外讀寫**：無
- **檔案**：`v2/web/js/mobile.js`；`v2/web/js/softkeys.js`；`v2/web/js/softkeys-map.js`；`v2/web/js/longpress.js`；`v2/web/js/termtext.js`；`v2/web/css/mobile.css`；`v2/core/upload.js`
- **測試**：`v2/test/mobile-layout.test.js`；`v2/test/softkeys.test.js`；`v2/test/longpress.test.js`；`v2/test/termtext.test.js`
- **文件**：`docs/AI/mobile.md`
- **不變量**：版面看寬度、觸控看指標，兩個條件不混用；MOBILE_MQ、css/mobile.css（最後載入的樣式檔）的 @media、.m-only 的反向規則三處一起改；手機規則只加在 css/mobile.css；特殊鍵列一律走 feed()，不帶剪貼簿旗標（escape 序列進了貼上去重會吃掉連按的第二下）；例外是貼上鍵走 pasteInto（#50）；非連發鍵放開才送；鍵列的上傳鍵開不設 accept 的多選檔案框：圖片走圖片管線，其他走 /api/upload-file（存 cc-client/uploads/、上限 100MB 前後端各擋一次），路徑以 bracketed paste 貼進去
- **合併候選**：無

### motion

- 宣告：`v2/modules/motion.module.json`
- **目的**：動態規範與圖示點擊動態：全站 transition／animation 的 motion tokens、減少動態、JS 動畫時長、面板與清單進出場、按鈕圖示點擊動畫
- **入口**：style.css 的 :root motion tokens（`v2/web/style.css`）；wireIconAnim（document capture click 委派）（`v2/web/js/icon-anim.js`）
- **資料**：無
- **app 外讀寫**：無
- **檔案**：`v2/web/js/motion-map.js`；`v2/web/js/panelfx.js`；`v2/web/js/listfx.js`；`v2/web/js/listfx-map.js`；`v2/web/js/icon-anim-map.js`；`v2/web/js/icon-anim.js`；`v2/web/style.css`
- **測試**：`v2/test/motion.test.js`；`v2/test/motion-map.test.js`；`v2/test/icon-anim.test.js`；`v2/test/panelfx.test.js`
- **文件**：`docs/AI/motion.md`；`docs/AI/icon-anim.md`
- **不變量**：transition／animation 一律引用 motion tokens，JS 的 .animate() 時長取自 motion-map.js；不動畫版面屬性（#terms 尺寸一變就 refit＋送 PTY size）；例外標 motion-ok：原因（motion.test.js 會掃）
- **合併候選**：無

### packaging

- 宣告：`v2/modules/packaging.module.json`
- **目的**：打包與重新打包：Windows／macOS 打包（不簽章）、Windows NSIS 安裝檔、App 圖示、打包版自檢、重新打包並重開（備份與回復）、從原始碼安裝的檢查腳本
- **入口**：npm run pack（`tools/pack.mjs`）；安裝.cmd → install.ps1（`tools/install.ps1`）；npm run release（開 release PR）（`tools/release.mjs`）；npm run icon（重產 App 圖示）（`tools/app-icon.cjs`）
- **資料**：dist/（打包產物）
- **app 外讀寫**：無
- **檔案**：`tools/pack.mjs`；`tools/relaunch.mjs`；`tools/relaunch-lib.mjs`；`tools/install.ps1`；`package.json`；`.github/workflows/release.yml`；`tools/release.mjs`；`.github/workflows/ci.yml`；`.github/release.yml`；`tools/app-icon.cjs`；`tools/installer.nsh`；`tools/app-icon-source.png`；`electron/icon/app.ico`；`electron/icon/app.icns`；`electron/icon/app.png`；`v2/web/favicon.ico`
- **測試**：`v2/test/relaunch.test.js`；`v2/test/install.test.js`；`v2/test/update-packaged.test.js`；`v2/test/release-tool.test.js`；`v2/test/packaging-config.test.js`
- **文件**：`docs/AI/packaging.md`
- **不變量**：asar: false 與 npmRebuild: false 不可改；productName 保持 ASCII；install.ps1 必須存成 UTF-8 含 BOM；版號只由 release PR 改：功能 PR 動 version 由 ci.yml 的 version-guard 擋
- **合併候選**：無

### packs

- 宣告：`v2/modules/packs.module.json`
- **目的**：使用者插件包：宣告式的使用者插件包（plugin.json、actions.json、themes.json、claude/），預覽 → 確認安裝、Git 來源、開關同步 Claude 端、移除走回收區
- **入口**：/api/plugins/packs/*（掛在 mountPlugins 底下）（`v2/server/routes/plugins.js`）；設定 → 插件頁的使用者插件包（`v2/web/js/ui/settings.js`）
- **資料**：cc-client 的使用者插件包資料夾（PACKS_DIR）；共用 marketplace overworkbench-user
- **app 外讀寫**：〔寫〕包內有 claude/ 時經 claude plugin 指令裝進 Claude 的 scope；Git 來源 clone 到暫存（`v2/core/packs.js`）
- **檔案**：`v2/core/packs.js`；`v2/web/js/packs-map.js`；`v2/server/routes/plugins.js`；`examples/plugin-pack-sample/plugin.json`
- **測試**：`v2/test/packs.test.js`
- **文件**：`docs/AI/plugin-packs.md`
- **不變量**：禁止項（PACK_FORBIDDEN）在驗證時拒絕，與文件同步；移除走回收區；更新前標出 hook 變動
- **合併候選**：無

### plugins

- 宣告：`v2/modules/plugins.module.json`
- **目的**：插件機制：本機 marketplace overworkbench、registry 與 contributes、閘控 apiGate／plug.on、pluginBase、manifest 鎖檔、Claude 端安裝與開關、hook 版號與 CHANGELOG
- **入口**：`mountPlugins`（`v2/server/index.js:417`）；apiGate（插件沒啟用時 API 回未啟用）（`v2/server/index.js`）；設定 → 插件頁（`v2/web/js/ui/settings.js`）
- **資料**：cc-client/v2-settings.json 的 plugins 與 pluginBase；v2/plugins/manifest-lock.json
- **app 外讀寫**：〔寫〕代跑 claude plugin marketplace add 與 plugin install（寫進 Claude 的 user／project／local scope）（`v2/core/plugins.js:380-391`）
- **檔案**：`v2/core/plugins.js`；`v2/server/routes/plugins.js`；`v2/web/js/registry-map.js`；`v2/test/plugin-lock.js`
- **測試**：`v2/test/plugins.test.js`；`v2/test/registry.test.js`；`v2/test/plugin-changelog.test.js`；`v2/test/plugin-agents.test.js`；`v2/test/action-owner.test.js`
- **文件**：`docs/AI/plugins.md`
- **不變量**：改完 hook 要升 claude/.claude-plugin/plugin.json 版號並補 CHANGELOG.md；待辦行格式與 ISSUE_RE／ASK_HEAD_RE 以 v2/web/js/issue-line.js 為單一來源，hook 內嵌區塊由 tools/gen-hook-parser.mjs 產生，守門測試 v2/test/issue-line-single-source.test.js；spec 提示詞開頭的「［步驟 N／」是假 claude 辨識步驟用的；改了 plugin.json 要升 App 端版號、補 CHANGELOG、重產 manifest-lock.json（模組宣告放在獨立的 module.json，不進 plugin.json）；遠端裝置打插件 API 一律 403
- **合併候選**：無

### pty

- 宣告：`v2/modules/pty.module.json`
- **目的**：PTY 與終端管理：TermManager 在伺服器開 agent／shell 行程（預設交給 detached 的 PTY 主機行程 v2/ptyhost/host.js，伺服器重啟後領養接回；CC_PTY_HOST=0 或主機起不來時退回行程內 node-pty），單一多工 WebSocket 的 start／attach／in／size／kill，/clear 與 continued-in 重綁、輸入咽喉（貼上去重、草稿保留）
- **入口**：WS /ws?token= 的 hello／start／attach／in／size／claim／kill（`v2/server/wshub.js`）；TermManager（`v2/core/pty.js:29`）；loadPtySpawn（@lydell/node-pty，載不到就退化成外部終端）（`v2/core/pty.js:24`）
- **資料**：無（PTY 輸出緩衝只在記憶體）
- **app 外讀寫**：無
- **檔案**：`v2/core/pty.js`；`v2/server/wshub.js`；`v2/ptyhost/protocol.js`；`v2/ptyhost/host.js`；`v2/ptyhost/client.js`；`v2/ptyhost/adopt.js`；`v2/ptyhost/restart.js`；`tools/ptyhost-leftovers.mjs`；`v2/core/jobs.js`；`v2/web/js/tabs.js`；`v2/web/js/api.js`；`v2/web/js/paste-map.js`；`v2/web/js/textinput-map.js`
- **測試**：`v2/test/ptyhost-protocol.test.js`；`v2/test/ptyhost-host.test.js`；`v2/test/ptyhost-client.test.js`；`v2/test/ptyhost-lifecycle.test.js`；`v2/test/ptyhost-wiring.test.js`；`v2/test/ptyhost-degrade.test.js`；`v2/test/ptyhost-adopt.test.js`；`v2/test/ptyhost-replay.test.js`；`v2/test/ptyhost-shutdown.test.js`；`v2/test/ptyhost-restart.test.js`；`v2/test/ptyhost-leftovers.test.js`；`v2/test/ptyhost-crash.test.js`；`v2/test/ptyhost-secrets.test.js`；`v2/test/ptyhost-realpty.test.js`；`v2/test/ptyhost-docs.test.js`；`v2/test/tui-profile.test.js`；`v2/test/paste.test.js`；`v2/test/textinput.test.js`；`v2/test/shellpath-server.test.js`；`v2/test/ws-sequence.test.js`；`v2/test/ws-edge.test.js`；`v2/test/server-split.test.js`
- **文件**：`docs/AI/agents-tui.md`；`docs/AI/agents-session.md`
- **不變量**：PTY 常駐在 PTY 主機行程（detached 純 node，連線檔與通道秘密在 DATA_DIR）：cc web 重啟伺服器對話保留（cc web --restart 領養同一台主機）；Electron 收尾仍走 killAllAndWait 等 PTY 結束；主機崩潰標結束並在下次新開對話惰性重起一次，再失敗退回行程內 node-pty；沒人接回 10 分鐘後主機自己結束；注入作用在真實對話：動 /clear、/compact 這類注入邏輯，先用拋棄式對話或 CC_HOME 假資料試；/clear 重綁在 server：Enter 時整行是 newSessionCommands 之一就快照，新 session 用快照差集判定，不看 mtime；spawn 前先 existsSync(cwd)：不存在的 cwd 會讓 node-pty 在 worker 非同步拋錯而讓整個 App 崩潰；所有進 PTY 的輸入走同一個咽喉；貼上去重只比對來自剪貼簿或帶 bracketed-paste 標記的輸入；inject() 送出前保留草稿（先送 \x13 再隔 60ms 送文字）；node-pty 載入失敗時 server 照樣啟動，hasPty 與 hello 回報沒有 PTY；有傳 ptySpawn 時優先用它；方向鍵是 escape 序列、IME 組字也是多字元，不可拿「多字元」當貼上判斷；capture 階段的 paste 事件攔截是第二層保險（觸控裝置由它接手系統的貼上，#62）；非 claude 認得的圖片（HEIC 等）由 tabs.js 的 toClaudeImage 在瀏覽器端轉 JPEG、長邊縮到 2048 再上傳；Ctrl+C 有選取時複製、沒選取時送 SIGINT；左鍵圈選放開即複製；xterm 會丟掉同一下鍵 keydown 沒送出字、之後才來的 insertText（#51）：createDropGuard 補送，keydown 掛 pane 的 capture、input 掛 textarea 的 bubble；組字中一律不補；網址帶 ?inputlog=1 看真機事件順序；快捷鍵避開 claude TUI 用到的組合（Ctrl+B、Ctrl+T、Ctrl+W、Esc）；Esc 只在有圖層或選單時才攔
- **合併候選**：無

### sidebar

- 宣告：`v2/modules/sidebar.module.json`
- **目的**：側欄與資訊欄：第二行狀態訊號（CC-92）、最愛與專案內釘選、專案排序、「有新回應」藍點、色條、claude 對話的快取過期倒數與「已壓縮」標示（T-025）、打開快取已過期又大的對話時建議先壓縮或開新對話的小卡（CC-72）、資訊欄的重抓時機、點專案路徑與分支的去向
- **入口**：renderSidebar／wireSidebar（`v2/web/js/ui/sidebar.js`）；renderInspector／wireInspector（#inspector）（`v2/web/index.html:62`）
- **資料**：cc-client/v2-state.json 的 pinned 與 pinnedConvs
- **app 外讀寫**：〔開〕/api/reveal-dir 在檔案總管開專案資料夾（只限本機）（`v2/core/reveal.js`）
- **檔案**：`v2/web/js/ui/sidebar.js`；`v2/web/js/ui/inspector.js`；`v2/web/js/listfx-map.js`；`v2/web/js/recent-map.js`；`v2/web/js/cachettl-map.js`；`v2/web/js/cachehint-map.js`；`v2/web/js/sidebar-map.js`；`v2/web/js/ui/cachehint.js`；`v2/web/js/home-map.js`；`v2/web/js/status-map.js`；`v2/web/js/ui/home.js`；`v2/web/js/ui/worktasks.js`；`v2/web/js/ui/tasktab.js`；`v2/web/js/ui/statuscard.js`；`v2/core/agents/claude/jsonl.js`；`v2/web/css/sidebar.css`；`v2/web/css/inspector.css`
- **測試**：`v2/test/listfx.test.js`；`v2/test/cachettl.test.js`；`v2/test/cachehint-map.test.js`；`v2/test/sidebar-map.test.js`；`v2/test/home-map.test.js`；`v2/test/status-map.test.js`；`v2/test/t041-docs-sync.test.js`；`v2/test/worktasks.test.js`；`v2/test/task-entry.test.js`；`v2/test/home-ui.test.js`；`v2/test/task-view.test.js`；`v2/test/status-card.test.js`
- **文件**：`docs/AI/sidebar.md`
- **不變量**：遠端裝置不能叫主機開東西（local:false、403）；側欄第二行只放狀態訊號（時間、快取、狀態 chip：等 Claude／等外部／待回覆／可收尾、本輪未更新；不標「等你」；狀態 chip 只在這個對話動過的 issue 還有未結案時才出），不放下一步文字與最後一句話；空白頁「接著上次的進度」仍顯示下一步（CC-92）；前端只在內容變了才發 convs；快取標示是估計：只對 claude、起點是最後一筆有用量的 assistant（略過壓縮後零用量的重寫），存活 1 小時；滑過說明必須註明推估與「可能只剩 5 分鐘（推測）」；不為它整檔讀 jsonl（T-025）；快取過期小卡只在 claude、expired、上下文 ≥ 10 萬（未知或 pending 不算）時出現，同一對話一次執行只提示一次；/compact 只在分頁閒置（不在吐字）時送，不替使用者自動送（CC-72）
- **合併候選**：無

### terminal

- 宣告：`v2/modules/terminal.module.json`
- **目的**：乾淨的 Terminal 分頁（kind:'shell'）：不跑 agent 的 shell 分頁，入口在新對話框、專案右鍵與命令面板
- **入口**：WS start { kind:'shell' }（`v2/server/wshub.js`）；TermManager.startShell（`v2/core/pty.js`）；前端 openTerminal／isShell（`v2/web/js/tabs/state.js:7`）
- **資料**：無
- **app 外讀寫**：無
- **檔案**：`v2/server/wshub.js`；`v2/core/shell.js`；`v2/core/pty.js`；`v2/web/js/tabs.js`；`v2/web/js/tabs/state.js`；`v2/web/js/tabs/feed.js`；`v2/web/js/tabs/cursor.js`；`v2/web/js/tabs/zoom.js`；`v2/web/js/tabs/title.js`；`v2/web/css/terminal.css`
- **測試**：`v2/test/shell.test.js`
- **文件**：`docs/AI/terminal.md`
- **不變量**：前端一律用 tabs.js 的 isShell(t) 判斷（t.agent 為 null 在舊記錄是 LEGACY_AGENT）；Terminal 分頁只列 App 型動作，文字動作不可打進 shell；不恢復、不拖出
- **合併候選**：無

### termshare

- 宣告：`v2/modules/termshare.module.json`
- **目的**：多個前端共用一個終端的尺寸：同一個對話同時開在電腦與手機（或兩個視窗）時以 owner 的版面為準，寬限期、hi／claim／tsize、非 owner 的顯示
- **入口**：WS hi／claim／size 與 tsize 推送（`v2/server/wshub.js`）
- **資料**：無
- **app 外讀寫**：無
- **檔案**：`v2/server/wshub.js`；`v2/core/termshare.js`；`v2/core/termmirror.js`；`v2/web/js/termshare-map.js`；`v2/web/js/tabs.js`；`v2/web/js/tabs/share.js`
- **測試**：`v2/test/termshare.test.js`；`v2/test/termmirror.test.js`
- **文件**：`docs/AI/termshare.md`
- **不變量**：只有一個前端時送出的 size 序列必須與沒有這套規則時相同；只有 owner 的版面決定 PTY 尺寸，其他前端送來的 size 丟掉
- **合併候選**：無

### update

- 宣告：`v2/modules/update.module.json`
- **目的**：更新檢查：source／packaged 兩種安裝的新版偵測、自動排程、前端小點與 toast、打包版手動下載安裝檔
- **入口**：`mountUpdate`（`v2/server/index.js:422`）
- **資料**：cc-client 的更新狀態檔
- **app 外讀寫**：〔讀〕原始碼版 git fetch；打包版直接 fetch GitHub API 的最新 Release（不需 gh、不帶 token；CC_NO_UPDATE_CHECK 時不排程）（`v2/core/update.js`）
- **檔案**：`v2/server/routes/update.js`；`v2/core/update.js`
- **測試**：`v2/test/update.test.js`；`v2/test/update-schedule.test.js`；`v2/test/update-packaged.test.js`；`v2/test/packaging-config.test.js`；`v2/test/remote.test.js`
- **文件**：`docs/AI/packaging.md`
- **不變量**：測試一律設 CC_NO_UPDATE_CHECK，不去 fetch 真 repo；CC_HOME／CC_BOOT_TEST 下沒指定 CC_RELEASE_API 就 fail-closed，不連真的 GitHub；open-download 只開本 repo releases/download 網址；open-release／open-download 遠端裝置一律 403
- **合併候選**：無

### viewer

- 宣告：`v2/modules/viewer.module.json`
- **目的**：檔案檢視頁 /view/：手機或遠端裝置用瀏覽器看對話產出的 html／md／圖片／pdf，簽章網址、能看的範圍、CSP sandbox 隔離
- **入口**：`mountView`（`v2/server/index.js:416`）；遠端入口只憑簽章放行的 viewApp（`v2/server/index.js`）
- **資料**：無（簽章金鑰只在記憶體，撤銷裝置時換掉）
- **app 外讀寫**：無
- **檔案**：`v2/server/routes/view.js`；`v2/core/viewer.js:24`；`electron/remote-nav.js`
- **測試**：`v2/test/viewer.test.js`
- **文件**：`docs/AI/viewer.md`
- **不變量**：html／svg 一律 CSP: sandbox allow-scripts，不給 allow-same-origin；/view 底下一律自己結束回應，掛在 express.static 之前
- **合併候選**：無

### windows

- 宣告：`v2/modules/windows.module.json`
- **目的**：多視窗與分頁拖出：Electron 伺服器只啟動一次、每個視窗一個 WinCtx，分頁拖出開新視窗、合併回來，關閉 App 前確認進行中的對話
- **入口**：Electron 主行程（startServer 後 createWindow）（`electron/main.js`）；preload 的 ccWin（`electron/preload.cjs`）
- **資料**：額外視窗的分頁與版面只存 sessionStorage
- **app 外讀寫**：無
- **檔案**：`electron/main.js`；`electron/preload.cjs`；`v2/web/js/winmode.js`；`v2/web/js/winmode-map.js`；`v2/core/quitguard.js`
- **測試**：`v2/test/winmode.test.js`；`v2/test/quitguard.test.js`
- **文件**：`docs/AI/windows.md`
- **不變量**：原視窗只 detach、絕不 kill；關閉確認的判斷必須同步（close 的 preventDefault 不能等）；收尾要等 PTY onExit（killAllAndWait；PTY 在主機行程時是等主機回 kill-all-ack／killed）才 app.quit()，否則 SIGABRT（#69）；拖出與合併只傳終端 id、目標只送 attach，絕不 start（#135）；整個 App 的伺服器只啟動一次，Electron 等 startServer() resolve 之後才 createWindow
- **合併候選**：無

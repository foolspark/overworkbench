# 側欄與脈絡

- 涵蓋：側欄（最愛、專案內釘選、專案排序、藍點、色條、快取標示）、脈絡的重抓時機、專案路徑與分支的點擊去向

## 側欄

- 對話的「最愛」沿用舊欄位 `state.pinned`（API `/pin`），獨立成最上方一段（只是捷徑，對話照樣留在所屬專案／已歸檔底下）。
- 「專案內釘選」是 `state.pinnedConvs`（全域順序，各專案取自己的子序列，拖曳只換同專案那幾格），不收進「更多」。
- 專案順序可選（設定 `projectSort`：最後對話／最後更新／名稱，專案內一律依最後對話）。
- 開著分頁的對話前面的狀態點（`convDot`）與分頁同一個 `tabState`（livestatus.md「前端」）：綠點／轉圈／waiting 的 pause 圖示，不顯示 unread。
- 「有新回應」藍點看 `replyTs`（jsonl 最後一則 Claude 文字回覆）；「看過」記在 localStorage `cc2.seenReply`，第一次見到的對話直接當看過。
- 分頁／側欄色條看 `color`（插件 `tabcolor`；工作台 `cc-client/convmeta.json` 的顏色優先、所有 agent 適用；沒有紀錄時 claude 以最後一次 `/color` 指令輸出為準，`agent-color` 只當退路——claude 補寫 metadata 時會帶回舊色）。
- 專案標題旁的待辦徽章（`issues.js` 的 `myBadge`）只有一個數字：〔我〕負責、未完成，且有沒回答的待確認或優先為高／中；0 就不顯示。各負責人的完整計數只在待辦面板與脈絡（`badges`）。
- `replyTs`、`color`、`apiTs`、`compact` 都在清單快取 v8（convmeta 疊在副本上、不進快取）。

## 第二行只放狀態訊號（CC-92）

- 側欄每列第二行由 `sidebar-map.js` 的 `sideMetaParts` 決定：`[專案・]時間`、`span.ichip.wait.o-<owner>` 狀態 chip（`waitChip`，來源 `handoff.step`）：「等 Claude」「等外部：名字」用負責人色；〔我〕不標「等你」（實測最近 40 筆接續有 39 筆是〔我〕，沒有區分度），改分「待回覆」（`step.ask`，「我」的負責人色 `--c-me`）與「可收尾」（下一步含「開新對話」，淡色），其餘不標。**狀態 chip 只在這個對話動過的 issue（`handoff.issueIds`）在該目錄 ISSUES.md 還有未結案（待辦／進行中／等待）時才出**（`hasOpenIssue`，資料是前端的 `S.issues`）：接續最後一句常是問句，但事情已在別處處理完，只看接續會把已完結的對話一直標成待回覆（真實資料未歸檔 27 筆：待回覆 10 → 3）、`span.missed`「本輪未更新」（`handoff.missedAt`，警示色）、`span.cache` 快取標示。側欄窄時只截快取標示（排最後、可縮），chip 與警示不縮。
- **不顯示下一步文字，也不顯示最後一句話**（側欄寬度放不下，字多不如直接打開）；完整下一步在整列 title 的 `handoffTip` 與脈絡接續卡片。
- 空白頁「接著上次的進度」：`emptyRecent` 在 `sidebar-map.js`、首頁清單在 `ui/home.js`（`renderHome`），照舊是 `專案・時間・span.next`，只有下一步被截。

## 快取標示（T-025）

- 側欄未歸檔的 claude 對話，第二行有 `span.cache`：「快取剩 N 分」（`live`）、「快取已過期」（`expired`，淡色）、「已壓縮（8.5k）」／「已壓縮」（`compacted`，強調色）；滑過看說明。歸檔區、其他 agent 不顯示。
- 欄位：清單解析 `parseSession`（`v2/core/agents/claude/jsonl.js`）多回 `apiTs`＝最後一筆有用量（input＋cache_read＋cache_creation > 0）、非側鏈、非 `<synthetic>` 的 assistant 時間（壓縮後保留段重寫的零用量 assistant 不算，與 `lastUsage` 同規則）；`compact`＝最後一個 `compact_boundary` 在那之後時的 `{ at, postTokens }`，送出下一句、有新的有用量 assistant 就變回 `null`。
- 讀法：只用檔尾 128KB；找不到時照 `promptTs` 的退路（上次解析後長出的都在檔尾內就沿用 `prev`，否則整檔往回找一次，和 promptTs、`/color` 共用同一次讀取）。每筆只在檔案變動時算一次（清單快取以 `mtime:size` 為簽章）。
- 判定：`v2/web/js/cachettl-map.js` 的 `cacheState(conv, now, { ttlMs })`（純函式、不 import 任何模組；順序：非 claude → `none`、有 `compact` → `compacted`、沒有 `apiTs` → `none`、滿 1 小時 → `expired`、否則 `live`；分鐘無條件進位，時鐘偏差夾在存活時間內）與 `cacheLabel(state)`（文字、說明、樣式類別）。
- 估計性質：存活 1 小時是推估；說明一律寫「依最後一次回應推估」「訂閱額度用完時可能只剩 5 分鐘（推測）」。`ttlMs` 參數留給之後真的有訊號時用。
- 更新頻率：沒有另外的計時器，跟著側欄重畫重算（前端每 30 秒輪詢、至少每 25 秒發一次 `convs`）。
- CC-72（開過期對話的提示）、CC-73（詳細接續）直接 import `cacheState`，伺服器端也 import 同一支，不另抄規則。
- 示範資料：`node v2/test/fixtures.js <資料夾> [--codex]` 會放三種狀態的 claude 對話、一筆歸檔的 claude、一筆 codex rollout（`<資料夾>/codex-home`；加 `--codex` 才在設定裡啟用 codex，自檢時要設 `CODEX_HOME`＝該資料夾、`CC_CODEX_BIN`＝`v2/test/fake-codex.cjs`）。截圖腳本見 `docs/specs/T-025_evidence/tools/ac31-script.json`。

## 快取過期提示小卡（CC-72）

- 觸發：`tabs.js` 的 `openConversation`（側欄、對話選單、命令面板都經過它）開好或切到分頁後發 `bus` 的 `conv-opened { conv, tab }`；`v2/web/js/ui/cachehint.js` 接到後先 `shouldCheck`（`cacheState` 是 `expired`、這次執行沒看過），才打 `/api/conversations/:id/usage`，`hintPlan` 判定上下文 ≥ `BIG_CTX`（10 萬，`sendto-map.js`；未知與 `pending` 不算）才在 `.pane` 右上角放 `.cache-hint`。App 重開時自動接回的分頁（`ws:hello`）不經過這裡、不提示。
- 只提示一次：查過就記進記憶體的 `seen`（這次 App 執行）；小卡在使用者於終端按 Enter（`isSubmit`）、按任一選項後收起。
- 選項（`hintActions`）：「送出 /compact」＝`compactPlan` 看分頁閒置（`busy` 是 PTY 停止吐字 900ms）才經 `inject` 送 `/compact`＋Enter，否則 toast「等 claude 回完再壓縮」、小卡留著；「開新對話」＝同工作目錄開空白的 claude 新對話；「略過」。
- 擴充點：`registerHintAction({ id, icon, label, run({ conv, tab }), when?({ conv, tab }) })` 會插在「略過」前面（CC-73 的「用詳細接續開新對話」掛這裡，`when` 回 false 時不列，例：handoff 插件關閉）；`run` 回傳 `false` 時小卡不收。
- 詳細接續（T-026，handoff 插件）：未歸檔 claude 對話的右鍵多「用詳細接續開新對話」（CC-82 拿掉了列上的自動開關）；程式在 `v2/web/js/ui/handoff-full.js`，sidebar 只呼叫 `fullNewMenuItem(c)`，細節見 `handoff-full.md`。
- 純邏輯在 `v2/web/js/cachehint-map.js`，測試 `v2/test/cachehint-map.test.js`。

## 前端重抓時機

- 前端只在內容變了才發 `convs`（`store.loadConvs` 比對整份回應，至少每 25 秒發一次讓「幾分鐘前」更新）。
- 脈絡的用量／筆記只在目前對話的檔案長大時重抓。
- git 狀態與所在分支（`GET /api/branch` 與 `GET /api/git/status` 都不屬於 devflow 插件、插件關著照常回資料；脈絡只在 `devflow.git-buttons` 開著時才抓 status 來畫整理按鈕，只有 `/api/git/reorganize` 由 devflow 閘門管）只在換對話、15 秒輪詢、手動重新整理時查。

## 點擊去向

- 點專案路徑＝`POST /api/reveal-dir` 用這台的檔案管理員開（`reveal.openDir`，macOS `open`），手機版面（`isMobile()`）或遠端裝置改成複製路徑。
- 點分支＝開 `/api/branch` 回的 `web`（`git.branchPage`：上游 remote 的 GitHub／GitLab／Bitbucket 分支頁，沒推過或 detached 開 repo 首頁，帳密一律去掉），本機經 `POST /api/branch/open` 由伺服器開系統瀏覽器、遠端裝置自己 `window.open`。
- 點 session ID（#139，`inspector.js` 的 `sessionLine`）＝複製分頁的 `sessionId`：先在手勢內走 clipboard API、失敗退回 `copyText`（iOS Safari）。看分頁的不是 `c.id`，`ws:rebind` 後跟著換；還沒綁定的新分頁（codex `sessionId:null`）不顯示。
- **脈絡「SESSION」分類**（#147，`inspector.js` 的 `sessionSection`）：依序＝模型（含狀態、來源）→ session 名稱 → session ID，三項都沒有就整段不畫；設定 `sessionInfo`（預設開、設定 →「脈絡顯示 SESSION」）關掉整段不顯示。**Terminal 分頁不畫 SESSION，改畫「PID」分類**（不受 `sessionInfo` 控制，見 terminal.md）；選哪一段由 `shellpid-map.js` 的 `idSectionOf` 決定。名稱＝複製 `t.live.name`（`liveNameLine`，判斷在 `livename-map.js`；claude 的 `sessions/<pid>.json` 名稱，`/rename` 後是自訂名），只在 `t.alive && t.live?.name` 時顯示；名稱與 ID 都是點一下複製、不放複製圖示（圖示會讓人以為是 Git SHA）。`app.js` 的 `syncLiveUi` 追蹤名稱，變了才重畫脈絡。手機版面 `.insp .kv.link` 一律 44px。
- 路徑與分支兩者遠端裝置都不能叫主機開東西（`local:false`、403）。

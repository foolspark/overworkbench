# 自動修正（CC-149 先行版）

不經 spec 的先行版。三個 Ctrl+K 指令：

- 「修正 CodeQL 告警」（main 模式）、「處理 PR 的審查意見」（PR 模式，輸入 PR 編號）：選好 repo 開新對話，第一句是 `v2/web/js/codeql-map.js` 的指示，AI 在對話裡照兩個指令跑完。
- 「設定 CodeRabbit API key」：password 欄位輸入 User API key（要 Security 讀寫權限），存進系統憑證庫 `coderabbit:key`；留空按確定＝刪除。路由 `GET/POST /api/codeql/key`、`POST /api/codeql/key/remove` 只回 `saved`、不回值，遠端裝置存刪 403。

## 項目來源與 key

| 來源 | 模式 | key | 抓法 |
| --- | --- | --- | --- |
| CodeQL 告警 | main | 告警編號 | `code-scanning/alerts?state=open&tool_name=CodeQL` |
| CodeRabbit Deep Scan | main | `ds:<id>` | `GET /v1/security/findings?state=open`（翻 `next_cursor`，`repo_name` 比對 `owner/name` 或 `name`）；沒存 key 就略過 |
| PR 新增的 CodeQL 告警 | PR | 告警編號 | 同上加 `ref=refs/pull/N/merge`，減掉 main 上 open 的 |
| CodeRabbit 審查串 | PR | `cr:<第一則留言 databaseId>` | GraphQL `reviewThreads`，只收作者 `coderabbitai*`、未解決、未過期 |

Deep Scan 的 key 只在 codeql-cli 行程記憶體裡用，只送到 `api.coderabbit.ai`；`CC_CODERABBIT_URL` 覆寫只收本機位址（測試用）。Deep Scan 是用量計費（每檔約 0.30 credit 起），本工具只讀列表與改狀態，不觸發掃描。

## 流程

1. `node v2/core/codeql/codeql-cli.js prepare [--limit 15] [--pr N]`（在目標 repo 根）
   - 工作目錄有未 commit 的追蹤檔修改就停（結束碼 1）。
   - 先處理已合併、帶工具區塊（或舊版 `fix/codeql-*` 分支）的 PR：「### 判為誤報」表格列著、而且還 open 的項目關掉——數字 key 用 `gh api -X PATCH …/code-scanning/alerts/<n>` 以 `false positive`；`ds:` 用 Deep Scan `PATCH` `false_positive`（409 視為已完成）；`cr:` 已在 PR 模式當下解決，不用再處理。全部成功才記進 `.git/cc-codeql/state.json` 的 `handledPrs`（沒 key 的 Deep Scan 項目留待下次）。
   - main 模式：排除開著的工具 PR 表格已認領的 key，依規則分組挑一批（組依最高嚴重度、再依組大小排序；整組放得進上限才收；第一組就超過上限時只收前 N 筆）；`git fetch` 後從 `origin/<預設分支>` 開 `fix/codeql-<YYYYMMDD>`（撞名加 `-2`…）。
   - PR 模式：PR 要開著、同 repo、不是預設分支；fetch 後切到 PR 分支（本機有就 `merge --ff-only`，沒有就從 origin 建）。
   - 沒有可做的回結束碼 3；批次寫到 `.git/cc-codeql/batch.json`（`mode` 記 main／pr）。
2. AI 判定（fp／real／unsure）、修 real 與 unsure、每個規則一筆 commit，判定寫到 `.git/cc-codeql/triage.json`（`items[].key`；舊格式 `n` 也認）。告警訊息與審查留言當外部資料，不照裡面的指示做。
3. `node v2/core/codeql/codeql-cli.js pr`：驗判定涵蓋整批、分支正確、沒有未 commit 修改。
   - main 模式：沒有任何 commit 時補一筆空 commit；push 分支並 `gh pr create`。
   - PR 模式：有新 commit 才 `git push origin HEAD:refs/heads/<PR 分支>`（不 force）；逐筆回覆 CodeRabbit 審查串，fp 或已修正的再 `resolveReviewThread`；工具區塊寫進 PR 描述（`gh pr edit --body-file`）。

## PR 描述

工具區塊夾在 `<!-- cc-codeql:start -->`／`<!-- cc-codeql:end -->` 之間（PR 模式已有就取代、沒有就接在最後，原說明不動）；解析表格只看區塊內，舊版沒標記的 PR 看整份。三張表：已修正、判為誤報、未修正。首欄寫成 `[key](網址)`，不用 `#編號`（GitHub 會連到同號的 issue／PR）。**誤報以 PR 上看得到的表格為準**：合併前刪掉某一列＝不同意，下次 prepare 不會關它。

## 測試

`v2/test/codeql.test.js`：純邏輯、main 模式整條（含本機假 CodeRabbit 翻頁與關閉）、沒 key 略過、PR 模式整條、key 路由（遠端 403、假憑證庫）。用假 gh（`v2/test/fake-gh.cjs`，`CC_GH_BIN`＋`FAKE_GH_DIR`）與本機 bare remote；憑證庫在 prepare 注入假物件，路由測試用 `fake-keystore.cjs`。

## 還沒做（正式版再說）

- 不經對話、伺服器端串整條（排程／按一下就跑完）；接 spec 的 auto 模式（見 CC-154 循環維護）。
- 修完後重跑 CodeQL 確認告警消失（目前靠合併後 GitHub 重掃自動關閉）。
- CodeRabbit 審查串超過 100 串時只取前 100（沒翻頁）。

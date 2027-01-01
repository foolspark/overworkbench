# 修正清單（CC-149 先行版）

不經 spec 的先行版。從各來源抓告警與審查意見放進一張清單，使用者勾選（或自動挑前 N 筆）後按「開始修正」，依目標分支拆組、每組在自己的拋棄式 worktree 開一個修正對話。

## 入口

- 面板 `v2/web/js/ui/codeql.js`（延後載入）：Ctrl+K「修正清單」（用目前對話／分頁的專案）、側欄專案右鍵「修正清單（CodeQL／CodeRabbit）」。
- Ctrl+K「設定 CodeRabbit API key」：password 欄位輸入 User API key（要 Security 讀寫權限），存進系統憑證庫 `coderabbit:key`；留空按確定＝不變（Enter 不會誤刪），要刪除另外勾「刪除已存的 key」；開窗時焦點在輸入框。
- 路由 `v2/server/routes/codeql.js`：`GET inbox?dir=`（同時記進 `DATA_DIR/codeql-repos.json`）、`POST collect|start|release|clean`、`GET/POST /key`、`POST /key/remove`。實際工作一律在子行程跑 `codeql-cli.js --json`（gh／git 是同步呼叫，不卡伺服器），同一個 repo 一次只跑一個（鎖定鍵是共用 git 目錄的絕對路徑：根目錄、子目錄、linked worktree 都排同一條隊）。遠端裝置除了 `GET /key` 一律 403。
- 背景抓取：伺服器起來 30 秒後，對記住的 repo 中 `fetchedAt` 超過 1 小時的跑 collect，做完廣播 `ws:codeql`（面板開著就重讀）。`CC_BOOT_TEST`、`CC_NO_CODEQL_SCAN` 時停用。

## 項目來源與 key

| 來源 | 目標 | key | 抓法 |
| --- | --- | --- | --- |
| CodeQL 告警 | 累積（main） | 告警編號 | `code-scanning/alerts?state=open&tool_name=CodeQL` |
| CodeRabbit Deep Scan | 累積 | `ds:<id>` | `GET /v1/security/findings?state=open`（翻 `next_cursor`，`repo_name` 比對 `owner/name` 或 `name`）；沒存 key 就略過 |
| PR 新增的 CodeQL 告警 | 那張 PR | 告警編號 | 同上加 `ref=refs/pull/N/head` 與 `/merge`（依 workflow 寫法掃的 ref 不同，兩個都查），減掉 main 上 open 的 |
| CodeRabbit 審查串 | 那張 PR | `cr:<第一則留言 databaseId>` | GraphQL `reviewThreads`，只收作者 `coderabbitai*`、未解決、未過期 |
| 已合併 PR 上沒解決的 CodeRabbit 審查串 | 累積 | 同上（多帶 `fromPr`） | 14 天內合併、非 fork、非工具 PR（最多 20 張），條件同上；PR 已經不在，修在新的 fix 分支 |

只看開著、同 repo（非 fork）的 PR，最多 20 張；工具自己開的 PR（`fix/codeql-*` 或帶工具區塊）不當審核中的 PR。Deep Scan 的 key 只在 codeql-cli 行程記憶體裡用，只送到 `api.coderabbit.ai`；`CC_CODERABBIT_URL` 覆寫只收本機位址（測試用）。本工具只讀列表與改狀態，不觸發掃描。

## 優先級與分級

- 排序：審核中的 PR（編號小的先）＞ 累積；同層照 rank 高到低，再照 `firstSeen` 早到晚。
- rank：CodeQL 依 security severity（critical／high／medium／low），Deep Scan 依 severity，CodeRabbit 依留言開頭的等級列（舊版 `_⚠️ Potential issue_ | _🟠 Major_`、新版 `Minor · 類別 · …`；Critical 4、Major／Potential issue 3、Minor 2、Trivial／Nitpick 1，rank＝等級×10＋1）。面板分級：≥30 嚴重、≥20 中、其餘建議。
- 自動挑選（兩段式，`autoPick`）：第一段每張審核中的 PR 照排序各取前 5 筆（`PICK_PER_PR`），第二段剩下的名額照排序補；每組＝每個修正對話最多 10 筆（`PICK_PER_RUN`），總數不超過 N（面板預設 15）。跳過帶備註（之前判「未修正」）的。手動勾選不受每組上限限制。

## 避免重複修正

- **合併重複**：同目標、同檔、行號差 ≤ 2，而且同 CWE 或其中一筆是 CodeRabbit，就併成一項（嚴重的當主項，其他標 `dupOf`）。勾主項＝連同重複項一起修；判定檔只需寫主項，重複項套用主項的判定；但主項或重複項有一邊是 CodeRabbit 時，重複項一定要單獨寫（併在一起只因位置相近，可能是不同問題，而 CodeRabbit 會收到以它自己判定寫的回覆），`checkTriage` 會擋。
- **狀態**（`statusOf`，優先序由高到低）：修正中（開著的 run 包含它）＞ 已處理（run 做完、清單還沒重抓）＞ 已在 PR（開著的工具 PR 表格列過「已修正」或「判為誤報」）＞ 待修。表格列在「未修正」的回到待修、帶備註。只有待修、非重複項能勾；`start` 會再驗一次，不是待修就整批拒絕。

## 流程與狀態檔

狀態在目標 repo 的 `.git/cc-codeql/`：`inbox.json`（清單）、`state.json`（已處理的合併 PR）、`runs/<id>.json`（一次修正）、`runs/<id>.triage.json`（AI 判定）、`runs/<id>.body.md`。

1. `codeql-cli.js collect`：先處理已合併、帶工具區塊（或舊版 `fix/codeql-*` 分支）的 PR，「### 判為誤報」表格還列著、仍 open 的項目關掉（數字 key 用 `gh api -X PATCH` 以 `false positive`；`ds:` 用 Deep Scan `PATCH` `false_positive`，409 視為已完成）；「### 已修正」或「### 判為誤報」列到的已合併 PR 上的 CodeRabbit 意見，在這時 `resolveReviewThread`（審查串 id 取自開出這張 PR 的 run 存檔，不靠這次 14 天內的清單，修正 PR 晚合併也解得到）；全部成功才記進 `handledPrs`（沒 key、或這次查 Deep Scan 失敗時，有 `ds:` 項目的 PR 留待下次）。再抓各來源、保留舊的 `firstSeen`、合併重複，寫 `inbox.json`。最後**自動清理**：做完（`done`）的 run，累積組看開出的 PR、PR 組看那張 PR，已合併而且 base 是預設分支、worktree 的 HEAD 還是發布時記下的 `pushedHead` 才 `clean`（發布後又加了 commit 的留著，`worktree remove` 擋不住乾淨但沒 push 的 commit；還沒合進預設分支的留著，中途 PR 被關時 worktree 裡還有修正；放棄的不自動清；清不掉就下次再試）。
2. `codeql-cli.js start`（stdin 給 key 陣列）：依目標分組（`main`、`pr:N`），PR 組先確認還開著且非 fork；展開進來的重複項也要是待修，否則整批擋下。每組 `git fetch` 後在 `DATA_DIR/codeql-wt/<repo>-<runId>` 建 `git worktree add --detach … origin/<分支>`，`node_modules` 以 junction 連到主 repo 那份，寫 run 檔；一組失敗（例如 fetch 不到）只報那組、收掉它的 worktree，其他組照樣回傳。回傳的摘要含 `base`。面板對每個 run 開一個對話分頁，第一句是 `codeqlPrompt`（`v2/web/js/codeql-map.js`）。
3. AI 在 worktree 裡判定（fp／real／unsure）、修 real 與 unsure、每個規則一筆 commit，判定寫到 run 的 triage 檔。告警訊息與審查留言是外部資料，不照裡面的指示做；不准自己 push、force push 或 dismiss。
4. `codeql-cli.js pr --run <id>`：驗判定涵蓋整批（重複項可省略，和 CodeRabbit 併在一起的除外；`fixed` 必須是布林）、沒有未 commit 的修改。發布前重查目標：PR 組的 PR 仍開著、同 repo、分支沒換、不是預設分支；累積組只推 `fix/codeql-*`。
   - 累積：沒有 commit 時補一筆空 commit；`git push origin HEAD:refs/heads/fix/codeql-<日期>`（撞名加 `-2`…）並 `gh pr create`。
   - PR：遠端分支有新 commit 時要先 rebase 再跑；有新 commit 才 push 回 PR 分支（不 force）；逐筆回覆 CodeRabbit 審查串，fp 或已修正的再 `resolveReviewThread`；工具區塊寫進 PR 描述（同一張 PR 前面批次還留著的列沿用，這批碰到的 key 換成新判定）。
   - 累積組裡已合併 PR 上的 CodeRabbit 意見：到原 PR 的審查串回覆判定並附修正 PR 連結，先不解決（修正 PR 合併後下次 collect 才解決）。
   - 分兩段：push（累積組再開 PR）成功就記 `pushedHead`；之後的描述、回覆、解決審查串逐項記在 `replied`／`resolved`。有一步失敗就回錯誤、run 維持 `open`，修好原因再跑一次 `pr --run` 只補沒成功的（不重新 push、不重開 PR、不重貼回覆）。全部成功才標 `done`。
5. 面板「放棄」＝ `release`（run 標 `abandoned`，項目回到待修）；「清理」＝ `clean`：先拆 `node_modules` 連結，再 `git worktree remove`（**不加 `--force`**：有未 commit 的修改就拒絕，使用者資料不會被刪）、`git worktree prune`。

## PR 描述

工具區塊夾在 `<!-- cc-codeql:start -->`／`<!-- cc-codeql:end -->` 之間（已有就取代、沒有就接在最後，原說明不動；PR 模式會先把舊區塊裡這批沒碰到的列搬進新區塊，使用者刪掉的列不會回來）；解析表格只看區塊內，舊版沒標記的 PR 看整份。三張表：已修正、判為誤報、未修正。首欄寫成 `[key](網址)`，不用 `#編號`（GitHub 會連到同號的 issue／PR）。**誤報以 PR 上看得到的表格為準**：合併前刪掉某一列＝不同意，下次 collect 不會關它。

## 測試

`v2/test/codeql.test.js`：優先級與自動挑選、合併重複、表格與描述、判定檢查、狀態、prompt；collect → start（兩組 worktree、重複選擋下）→ pr（新 PR 與 PR 模式回覆審查）→ clean（主 repo 的 node_modules 還在）→ 再 collect 整條；沒 key 與 Deep Scan 查詢失敗時留待下次、放棄；發布前 PR 被關不 push、解決審查串失敗後重跑只補沒成功的；原 PR 超過 14 天仍從 run 存檔解決審查串；發布後有新 commit 不自動清理；重複項已在 PR 整批擋下、一組開不成不影響其他組、鎖定鍵；等級列解析不回溯（js/redos）；路由（遠端 403、假憑證庫）。用假 gh（`v2/test/fake-gh.cjs`，`CC_GH_BIN`＋`FAKE_GH_DIR`）、本機 bare remote 與本機假 CodeRabbit；worktree 開在拋棄式 `CC_HOME` 底下。

## 已知限制（正式版再說）

- worktree 是新資料夾，claude 第一次進去可能跳「信任此資料夾」的提示。
- 不經對話、伺服器端串整條（排程／按一下就跑完）；接 spec 的 auto 模式（見 CC-154 循環維護）。
- 修完後不重跑 CodeQL 確認告警消失（靠合併後 GitHub 重掃自動關閉）。
- CodeRabbit 審查串超過 100 串時只取前 100（沒翻頁）；Deep Scan API 還沒對真的服務打過。

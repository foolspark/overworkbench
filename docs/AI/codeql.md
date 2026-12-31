# CodeQL 自動修正（CC-149 先行版）

不經 spec 的先行版。入口是 Ctrl+K「修正 CodeQL 告警」：選好 repo 開新對話，第一句是 `v2/web/js/codeql-map.js` 的指示，AI 在對話裡照兩個指令跑完。

## 流程

1. `node v2/core/codeql/codeql-cli.js prepare [--limit 15]`（在目標 repo 根）
   - 工作目錄有未 commit 的追蹤檔修改就停（結束碼 1）。
   - 先處理已合併的 `fix/codeql-*` PR：描述裡「### 判為誤報」表格列著、而且還 open 的告警，用 `gh api -X PATCH …/code-scanning/alerts/<n>` 以 `false positive` 關閉；處理過的 PR 記在 `.git/cc-codeql/state.json`，不重做。
   - 抓 open 告警（`tool_name=CodeQL`），排除開著的 `fix/codeql-*` PR 表格裡已認領的編號；依規則分組挑一批（組依最高嚴重度、再依組大小排序；整組放得進上限才收；第一組就超過上限時只收前 N 筆）。沒有可做的回結束碼 3。
   - `git fetch` 後從 `origin/<預設分支>` 開 `fix/codeql-<YYYYMMDD>`（撞名加 `-2`…），批次寫到 `.git/cc-codeql/batch.json`。
2. AI 判定（fp／real／unsure）、修 real 與 unsure、每個規則一筆 commit，判定寫到 `.git/cc-codeql/triage.json`。
3. `node v2/core/codeql/codeql-cli.js pr`：驗判定涵蓋整批、分支正確、沒有未 commit 修改；沒有任何 commit（整批都是誤報）時補一筆空 commit；push 分支並 `gh pr create`。

## PR 描述

三張表：已修正、判為誤報、未修正。告警欄寫成 `[編號](告警網址)`，不用 `#編號`（GitHub 會連到同號的 issue／PR）。**誤報以 PR 上看得到的表格為準**：合併前刪掉某一列＝不同意，下次 prepare 不會關它。

## 測試

`v2/test/codeql.test.js`：純邏輯＋`prepare → pr` 整條，用假 gh（`v2/test/fake-gh.cjs`，`CC_GH_BIN`＋`FAKE_GH_DIR`）與本機 bare remote。

## 還沒做（正式版再說）

- 不經對話、伺服器端串整條（排程／按一下就跑完）；接 spec 的 auto 模式。
- 修完後重跑 CodeQL 確認告警消失（目前靠合併後 GitHub 重掃自動關閉）。

---
name: dev-wrap-up
disable-model-invocation: true
description: "開發收尾串接：audit-refactor → dev-summary → commit-split，末尾附 skill-harvest 候選偵測。TRIGGER: 用戶說「收尾」「開發完成」「做完了」「告一段落」「commit 吧」。SKIP: 只想拆分 / 提交而不做審查與總結時，走 commit-split。"
---

# dev-wrap-up

依序執行程式碼審查 → 產出開發文件 → 拆分提交。

## 使用方式

使用者提供：功能模組名稱（可選，從 git diff 推斷）+ 文件輸出路徑（可選）。

## 流程

核心三階段（審查 → 總結 → 提交）**依序執行**，不可並行，後接 Phase 4 確認回報 + Phase 5 skill 候選偵測（附加、不阻斷）。每階段失敗需先修復再繼續。

### Phase 1：審查

- **Unity 專案**：呼叫 audit-refactor skill。
- **非 Unity 專案**（audit-refactor 是 Unity/C# 專用，不要硬套）：做以下三件
  1. 全 repo grep 本輪改名／刪除的舊符號（從 git diff 取名單），含測試未覆蓋的檔（CLI、腳本、設定）。
  2. 語法／型別檢查擇一跑：`node --check <改動檔>`、`tsc --noEmit`、`python -m py_compile`…
  3. 跑既有測試；對未被測試覆蓋的進入點（CLI 指令、啟動腳本）逐一冒煙執行。

阻斷性問題立即修復後重跑；非阻斷性建議記入最終報告。

### Phase 2：dev-summary

呼叫 dev-summary skill：先依主題分類，各主題產／更新 `[模組]_開發報告.md`（縱向合併）；若有可沉澱技術點，另融合 `~/.claude/tech-kb/[技術主題]_技術筆記.md`。

### Phase 3：commit-split

呼叫 commit-split skill。commit message 繁中。

### Phase 4：確認結果

依序顯示摘要：審查結果 / 文件路徑 / `git log --oneline` 新 commit 清單 / `git status --short`，再明列：
- **刻意未提交的檔案**：逐檔列名＋理由（敏感檔、與本輪無關的既有變更、使用者沒提到的改動…），請使用者確認要補提交還是留著。
- **push 狀態**：「未 push，要不要推由你決定」。

### Phase 5：skill 候選偵測（附加）

呼叫 skill-harvest：回顧本次開發有無值得抽取成新 skill 的重複模式，列候選並對高信心者起草供審。無候選則一句帶過，不打斷收尾。

## Anti-patterns

- ❌ 三階段並行或跳步 → 審查沒過就 commit、或漏掉本輪改動；核心三階段嚴格依序
- ❌ 收尾完自動 push → 未經確認推遠端；提交後只提醒，由使用者決定是否推送
- ❌ audit 的非阻斷建議也卡住流程 → 只有阻斷性問題才停修，其餘記入報告續跑
- ❌ Phase 5 沒候選硬湊 skill → skill-harvest 無候選就一句帶過，不打斷收尾

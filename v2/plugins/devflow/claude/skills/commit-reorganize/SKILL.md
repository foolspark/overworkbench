---
name: commit-reorganize
description: "把已提交但未 push 的碎片化 commit，依主題重組成精簡系統性 commit。TRIGGER: 用戶說「commit太碎片化」「整理 commit」「重新整理未 push 的 commit」「commit 記錄太亂」「squash 一下」「commit 太多筆」。SKIP: 已 push 或有他人可能基於此分支開發時（改用 revert 或明確取得 force-push 同意，不可默默重寫歷史）；純粹要把尚未 commit 的變更拆分成多筆走 commit-split。"
---

# commit-reorganize

把一段開發過程中累積的碎片化 commit（每次小修都單獨一筆），重寫成依主題分組、檔案範圍互不重疊的精簡 commit 序列。

## 使用方式

使用者觸發時可直接執行；分組數量與 commit 訊息屬於判斷內容，不必逐項確認，完成後給重寫前後的 log 對照即可。若目標分支已有 remote-tracking branch，先確認未 push 再動手（見 Step 1）。

## 流程

### Step 1：確認可安全重寫

- `git log --oneline <base>..<branch>` 列出待整理範圍
- 確認整段範圍未 push：無對應 remote branch，或 `git log <branch> ^origin/<branch>` 涵蓋全部這些 commit
- 若已 push 且可能有他人基於此分支開發，STOP，改用 `git revert` 或明確告知需要 force-push 的風險並取得同意，不要默默重寫
- **部分已 push**：base 改用 `origin/<branch>`（或 `git merge-base <branch> @{upstream}`），只重組未 push 段；回覆標明範圍界線（`origin/<branch>` 之後）

### Step 2：找分岔點，規劃主題分組

- `git merge-base <base> <branch>` 找出分岔點（部分已 push 時，分岔點就是 Step 1 的 `origin/<branch>`，Step 3 的 reset 目標同此）
- 逐一 `git show --stat --format="" <commit>` 看每筆改了哪些檔案
- 依「檔案集合的自然分群＋邏輯依賴順序」規劃新分組（例如：核心功能→行為調整→穩定性修復→效能→建置設定），不是依時間切；同一檔案被多筆舊 commit 改到時，該檔案的**最終狀態整包歸給其中一組**，不切分同檔案的部分 diff（Unity YAML／二進位資產切 hunk 不可靠）

### Step 3：重寫

0. `git branch backup/<branch>-before-reorganize` — 先留備份 ref，供 Step 4 比對與出錯還原
1. `git reset --soft <merge-base>` — 所有變更攤平進 index（此時是整包 staged 狀態）
2. **`git reset`（不帶路徑）先全部 unstage** — 最容易漏掉的一步，見下方 anti-pattern
3. 對每組依序：`git add <該組檔案清單>` → `git diff --cached --stat` 核對只有預期檔案在內 → `git commit`（帶 `Co-Authored-By` trailer）→ 下一組開始前用 `git status --short | grep -v "^??"` 確認其餘檔案仍是未暫存

### Step 4：驗證

- `git diff backup/<branch>-before-reorganize <branch> --stat` 應為空，或只剩本來就該排除的殘留（例如 TMP 動態字型 atlas 自動再生，見 commit-split 的排除清單）
- `git log --oneline <base>..<branch>` 檢查新分組訊息與順序是否如預期
- 有編譯環境時在最終 tip 跑一次編譯，確認重寫沒有破壞任何依賴鏈
- 回覆附還原與清理指令：`git reset --hard backup/<branch>-before-reorganize`（還原）、確認無誤後 `git branch -D backup/<branch>-before-reorganize`（刪備份）

## Anti-patterns

- ❌ `git reset --soft` 後直接 `git add <部分檔案>` 就 `git commit` → index 裡其餘檔案仍是 staged 狀態，第一筆 commit 會意外吞下全部改動，之後每組都是空的；務必先做 Step 3.2 的全域 unstage
- ❌ 對已 push 或多人協作分支做這套流程 → 改寫他人可能已 pull 的歷史，造成對方 diverge；先跑 Step 1
- ❌ 嘗試切分同一檔案在不同主題間的部分 diff → 直接整包歸給檔案最終定型的那組，不要手動切 hunk

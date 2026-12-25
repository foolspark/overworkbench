---
name: commit-split
description: "按分類與三層順序（舊修補→本輪核心→額外→docs）拆分並排序 git commit。TRIGGER: 完成開發要 commit 時、需要重排 commit 順序時。SKIP: 重組已 commit 未 push 的碎片走 commit-reorganize；要先審查與總結再提交走 dev-wrap-up。"
---

# commit-split

將所有待提交變更按邏輯分類，拆成多個獨立 commit。

## 使用方式

使用者可直接說「commit 吧」「幫我拆 commit」觸發，或由 `dev-wrap-up` 串接呼叫。可選輸入：commit scope 名稱（未提供則從 git diff 與對話上下文推斷）。若處於 rebase / cherry-pick 中途，先 abort 或完成現有狀態再開始。

## 流程

### Step 1：收集資訊（並行）

- `git status` 未追蹤/已修改檔案
- `git diff` 變更內容
- `git log --oneline -5` commit message 風格參考

### Step 2：分類

| 優先序 | 分類 | Prefix | 包含 |
|---|---|---|---|
| 1 | 第三方套件 | `chore(plugin):` | `Assets/Plugins/`、`Assets/SoftMask/`、`Packages/` |
| 2 | 腳本程式碼 | `feat/fix/refactor(scope):` | `Assets/**/Scripts/**/*.cs` + `.meta`（場景整合相關除外） |
| 3 | 資源檔案 | `feat(scope):` | 圖片/材質/Prefab/文件（`.png`/`.mat`/`.prefab`/`.md`） |
| 4 | 場景整合 | `feat/fix(scene):` | `.unity` + 場景整合相關的腳本修改 |
| 5 | 雜項 | `chore:` | `ProjectSettings/`、`.claude/`、純格式修正（限本輪有意的改動，見 Step 4） |

### Step 3：排列順序

Commit 由舊到新分四層：

1. **先前開發的修補、除錯** — 與本輪主題無關的舊 bug 修復 / 優化，放最早（先收舊帳、再做新事）
2. **本輪核心** — 這次 session 主要目標（feat 與為支持 feat 的 fix / prefab 綁定 / asset 更新）。內部依邏輯依賴排序：被依賴者在前
3. **額外修改、優化** — 過程中順手做的獨立修復、清理，與核心無依賴
4. **docs / 收尾 chore** — gitignore、.meta 補齊、開發總結；最末一筆即 session 完成點

history 順序若不符，用 cherry-pick onto base（或 rebase -i + `GIT_SEQUENCE_EDITOR`）重排。重排後在關鍵依賴點 + 最終 tip 各跑一次編譯驗證確認沒斷鏈。

### Step 4：排除不應提交

跳過下列檔案、不 `git add`、在 Step 6 報告：

- `.uloop/outputs/`（工具暫存）
- `.env` / `credentials.json` / `*.key`（敏感）
- 大型暫存檔
- **使用者沒提到、且與本輪主題無關的既有變更**（例如不明來源的 `ProjectSettings/` 改動）— 不因「分類表有對應類別」就提交；留在工作區原樣不動，Step 6 回報待確認
- **TMP 動態字型 atlas 自動再生**（`*SDF.asset`）— PlayMode / Editor 中 TMP encounters 新字元時 runtime 寫入 glyph table / atlas texture，是副作用非設計變更
  - 識別：`git diff <path>` 主要為 `m_GlyphTable` / `m_CharacterTable` / `m_AtlasTextures[0]` / `m_GlyphIndexes` 內容變化
  - 例外：同次有真實字型工作（`m_AtlasPopulationMode` 切換 / `m_AtlasSize` 改 / 新字型加入 / `.ttf` 替換 / TMP_FontAsset Inspector 重新設定）→ 視為設計變更正常提交，在 commit message 註明緣由
  - 操作：`git restore <path>` 還原；若用戶確認要提交須明說

操作建議：上述跳過項目若已誤 `git add`，用 `git restore --staged <path>` 退 staged，再 `git restore <path>` 還原工作目錄。

### Step 5：依序提交

對每個非空分類：`git add` → 寫 commit message → `git commit` + `Co-Authored-By` trailer。

### Step 6：確認結果

`git log --oneline` 顯示新 commit、`git status` 確認工作目錄、報告被排除的檔案（如有）。

## Anti-patterns

- ❌ 不拆直接一個大 commit → revert / bisect 無法定位單一變更
- ❌ 被依賴者（enum、API）晚於使用者 commit → 中間 commit 無法編譯，破壞 Step 3 承諾
- ❌ 誤把 pre-existing 未提交的變更納入本次 commit → 錯誤歸責、使用者在途工作被帶進歷史
- ❌ `.meta` 與主檔拆到不同 commit → Unity 中間 commit 載入時 GUID 漂移
- ❌ 場景整合（`.unity`）與一般腳本修改混在同一 commit → 分類規則被繞過
- ❌ **「同一功能修改」被檔案類型拆開** → 主腳本與其配套 Editor 腳本、因欄位移除導致的 prefab/scene YAML 清理是同一邏輯變更，必須合在同一 commit。判準與完整說明見下方「判斷規則」
- ❌ **TMP 動態字型 atlas 被 commit** → `*SDF.asset` 在 Dynamic Atlas Population Mode 下，PlayMode 跑出來的 glyph / atlas texture 是 runtime 副作用，每次跑可能 diff 不同、無語義變更；應 `git restore` 跳過。例外見 Step 4 規則：真實字型設計工作正常提交

## Commit Message 規則

- 繁體中文，格式 `type(scope): 簡述`，第一行 ≤72 字
- type：`feat` / `fix` / `refactor` / `chore` / `docs`
- scope：功能模組名（如 `ui` / `scene` / `plugin` / `level`）

## 判斷規則

- **同一功能修改的多個檔案 → 一個 commit**：主腳本變更 + 配套的 CustomEditor / PropertyDrawer / Inspector 改動 + 因 field 移除導致的 prefab/scene YAML 清理，都是同一個邏輯變更。判準：revert 一個必須連帶 revert 另一個才能保住編譯。**檔案類型不同不是拆 commit 的理由**
- 腳本修改是為配合場景整合（如在 InventoryManager 中新增呼叫）→ 「場景整合」而非「腳本程式碼」
- 單一檔案涉多分類 → 以主要用途決定
- `.meta` 跟隨主檔
- 純空行/空白修正 → 「雜項」

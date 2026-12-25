---
name: skill-harvest
description: "開發收尾偵測可抽取成 skill 的重複模式，列候選並對高信心者起草 SKILL.md 供審。TRIGGER: 用戶說「有沒有可做成 skill 的」「抽 skill」「skill 候選」「這次流程能不能沉澱」「harvest」；或 dev-wrap-up 收尾串接。SKIP: 規範 / 審查 / 定案既有 skill 走 skill-authoring；工作技術總結走 dev-summary。"
disable-model-invocation: true
---

# skill-harvest

開發收尾時回顧本次歷程，偵測值得沉澱成新 skill 的重複模式——寧缺勿濫，重複或明確可複用才抽。

## 使用方式

由 dev-wrap-up 收尾末尾串接，或使用者單獨觸發。無參數；分析對象＝本次 session 歷程 + `git log`。

## 核心原則

- **重複才抽，單次不抽**：一次性操作不成 skill；值得沉澱的是「會再遇到」的流程 / 腳本 / 坑。誤抽只會製造沒人觸發的殭屍 skill。
- **先對照既有 skill**：抽之前查 skill 清單，已被覆蓋就不重造（頂多建議補強既有 skill）。
- **起草不定案**：偵測與起草都不改動正式 skill 群；一律等使用者確認才走 skill-authoring 正式化。

## 流程

### Step 1：蒐集本次歷程

回顧當前 session：

- **重複的多步流程**（同一串操作做了 ≥2 次）
- **重寫的腳本**（每次都要手刻的同一段 code）
- **反覆的指示 / 糾正**（使用者一再強調的同一件事 → 未來 anti-pattern）
- **重複踩的坑**（同一類錯誤撞 ≥2 次 → 陷阱節點）
- 補 `git log` 本次相關 commit，找跨 commit 的重複流程

### Step 2：對照既有 skill

每個候選比對現有 skill 清單，標「已覆蓋 / 部分覆蓋 / 全新」。已覆蓋者剔除；部分覆蓋者改為「建議補強 X skill」而非新建，一律在報告內以 diff 提案呈現，不另產同名 SKILL.md（免得被誤當新 skill 或直接覆蓋）。

### Step 3：判類型 + 信心（候選判定表）

| 信號 | 抽成 | 對應 skill 類型 |
|---|---|---|
| 多步流程重複 ≥2 次 | workflow 步驟 | 流程型 |
| 每次重寫同一腳本 | `scripts/` | 腳本型 |
| 反覆同一指示 / 糾正 | 原則 + anti-patterns | 知識型 |
| 重複踩同一類坑 | 陷阱節點 + 修法 | 除錯型（比照 git-blob-repair）|
| 反覆查同一 schema / API | `references/` | 參考型 |
| 可機械判定的反覆糾正（改了 A 忘了產 B、編號撞號） | 另附「改成 hook／檢查腳本強制」建議 | hook 比 skill 可靠 |

信心：**高**＝重複 ≥2 次 + 明確可複用 + 無既有覆蓋；**低**＝單次但看似可複用 / 邊界模糊。

### Step 4：起草（高信心）或列候選（低信心）

- **高信心** → 照 skill-authoring 骨架起 SKILL.md 草稿（description + 流程 + anti-patterns），命名用通用 domain（不洩專案私有名），標「草稿待審」。
- **低信心** → 只列候選 + 理由 + 信號，問使用者要不要起草。

### Step 5：交付待確認

呈現：候選清單（含剔除項一句理由）+ 高信心草稿。**不自動定案 / 不加進 skill 群**——使用者確認後才走 skill-authoring 跑 checklist 與觸發驗證正式化。無候選則一句「本次無值得抽取的模式」帶過，不打斷收尾。

## Anti-patterns

- ❌ 單次操作就提議建 skill → 製造殭屍 skill；重複或明確可複用才抽
- ❌ 候選已有 skill 覆蓋卻沒查 → Step 2 先對照清單
- ❌ 草稿塞專案私有命名 → 用通用佔位（見 skill-authoring 命名規範）
- ❌ 起草就自動定案 / 註冊 → 一律待使用者確認
- ❌ 把 dev-summary 式「這次做了什麼」當候選 → 那是工作總結，不是可複用 skill

## 參考

- 起草骨架、命名規範、定案 checklist：skill-authoring

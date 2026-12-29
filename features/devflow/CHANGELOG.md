# 變更紀錄：開發流程（devflow）

## App 端

### 1.1.0 — 2026-12-29
- 開關規則改用三級 tier：plugin.json 以 `tier: "recommended"`（建議級）取代 `explicit`／`defaultOn`；現有設定下的開關結果沒有變化。

### 1.0.4 — 2026-12-29
- `contributes.api` 縮成只管 `^/api/git/reorganize`：`/api/git/status` 脫離開關（與 `/api/branch` 一致，插件關閉時也回資料），路徑與回應形狀不變；整理未 push 仍只在插件開啟時可用（T-036 D8）。

### 1.0.3 — 2026-11-27
- manifest 補上 `agents: []`（通用、不綁 agent）：每包都要明寫適用的 agent，插件卡會顯示「適用」一行。行為不變。

### 1.0.2 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。

### 1.0.1 — 2026-11-20
- 動作「審查目前變更」（`/code-review`，Claude Code 的 skill）只列在 Claude 分頁（T-002 #92）；「收尾」「跑測試並修正」照舊所有 agent 可用。

### 1.0.0 — 2026-10-30
- 初始版本。

## Claude 端（cc-devflow）

### 1.0.0 — 2026-10-30
- 初始版本：dev-wrap-up、dev-summary、commit-split、commit-reorganize、audit-refactor、skill-harvest。

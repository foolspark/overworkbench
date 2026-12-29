# 變更紀錄：知識庫（knowledge）

## App 端

### 1.1.0 — 2026-12-29
- 開關規則改用三級 tier：plugin.json 以 `tier: "recommended"`（建議級）取代 `explicit`／`defaultOn`；現有設定下的開關結果沒有變化。

### 1.0.2 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。

### 1.0.1 — 2026-11-19
- 標成 Claude 專屬（`agents: ["claude"]`，T-002 #86）：Codex 分頁裡視為關閉（入口不出現、API 回 unsupported），切回 Claude 分頁即恢復。

### 1.0.0 — 2026-10-30
- 初始版本。

## Claude 端（cc-knowledge）

### 1.0.0 — 2026-10-30
- 初始版本：提問命中 tech-kb 索引時提示相關筆記，附 tech-kb skill。

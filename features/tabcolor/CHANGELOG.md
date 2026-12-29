# 變更紀錄：分頁顏色（tabcolor）

## App 端

### 1.1.0 — 2026-12-29
- 開關規則改用三級 tier：plugin.json 以 `tier: "recommended"`（建議級）取代 `explicit`／`defaultOn`；現有設定下的開關結果沒有變化。

### 1.0.2 — 2026-11-27
- manifest 補上 `agents: []`（通用、不綁 agent）：每包都要明寫適用的 agent，插件卡會顯示「適用」一行。行為不變。

### 1.0.1 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。

### 1.0.0 — 2026-11-12
- 初始版本：分頁與側欄色條跟著 /color。

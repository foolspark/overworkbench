# 變更紀錄：一次問完（grill）

## App 端

### 1.3.0 — 2026-12-31
- features 文案改成描述頂列「需求」選單的「問答釐清」入口（T-042：頂列三顆需求鈕收成一顆）；入口 key 與開關規則沒有變。

### 1.2.0 — 2026-12-29
- 開關規則改用三級 tier：plugin.json 以 `tier: "recommended"`（建議級）取代 `explicit`／`defaultOn`；現有設定下的開關結果沒有變化。

### 1.1.2 — 2026-11-27
- manifest 補上 `agents: []`（通用、不綁 agent）：每包都要明寫適用的 agent，插件卡會顯示「適用」一行。行為不變。

### 1.1.1 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。

### 1.1.0 — 2026-11-16
- 面板版：頂列問號開題，伺服器逐輪跑 claude -p，紀錄可讀可移除。

### 1.0.0 — 2026-11-16
- 對話版面板：claude 寫出一輪題目，工作台在該分頁開面板逐題作答。

## Claude 端（cc-grill）

### 1.0.0 — 2026-11-16
- 初始版本：grill-board skill（不在工作台時改用 AskUserQuestion）。

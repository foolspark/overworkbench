# 變更紀錄：意見回報（feedback）

## App 端

### 1.0.2 — 2026-11-27
- manifest 補上 `agents: []`（通用、不綁 agent）：每包都要明寫適用的 agent，插件卡會顯示「適用」一行。行為不變。

### 1.0.1 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。

### 1.0.0 — 2026-11-05
- 初始版本：白話回報經 AI 整理成固定格式，預覽後開到預填的 GitHub Issues 頁。

# 變更紀錄：遠端存取（remote）

## App 端

### 0.2.0 — 2026-12-29
- 開關規則改用三級 tier：plugin.json 以 `tier: "optional"`（選用級）取代 `explicit`，預設關、只認明確打開；對使用者沒有變化。

### 0.1.3 — 2026-11-27
- manifest 補上 `agents: []`（通用、不綁 agent）：每包都要明寫適用的 agent，插件卡會顯示「適用」一行。行為不變。

### 0.1.2 — 2026-11-26
- **行為改變**（T-011 D6）：已配對的遠端裝置不能再代跑 Claude Code 插件的安裝、移除、更新與開關（`POST /api/plugins/claude`、`POST /api/plugins/external` 改回 403），使用者插件包的安裝／更新／移除與 Discover 安裝也只能在這台電腦上操作；理由是這些操作會在這台電腦執行第三方指令。搜尋與瀏覽清單照常可以。

### 0.1.1 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。

### 0.1.0 — 2026-11-17
- 初始版本：經 Tailscale 從手機或另一台電腦操作工作台。

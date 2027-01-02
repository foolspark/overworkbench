# 變更紀錄：相關筆記（notes）

## App 端

### 1.3.0 — 2026-12-29
- 開關規則改用三級 tier：plugin.json 以 `tier: "recommended"`（建議級）取代 `explicit`／`defaultOn`；現有設定下的開關結果沒有變化。

### 1.2.2 — 2026-11-27
- Claude 的對話也列出 Bash 指令讀寫過的檔（cat、sed、grep、python、node…，檔案存在才顯示）。Codex、Gemini 一起受惠：指令開頭的 `cd <目錄>` 會改相對路徑的基準，`f=路徑` 之後的 `$f`／`${f}` 也認得。

### 1.2.1 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。另外在 `contributes.routes` 登記 `/view/`（仍由 view.js 自己擋，閘控語意不變）。

### 1.2.0 — 2026-11-26
- spec 開發對話自動列出那份 spec 的 `<編號>_報告.html`（檔案存在才顯示），不用等 Claude 讀過或改過（目前只認 Claude 的對話）。
- `docs/specs/<編號>_evidence/` 底下的截圖與文字證據不再列出。

### 1.1.0 — 2026-11-23
- Codex 與 Gemini 的對話也列出相關筆記（`agents` 改成三家）。Codex：`apply_patch` 新增／修改的檔一定列，指令裡讀的檔（cat、sed…）盡量抓、只收存在的；Gemini：`read_file`／`write_file`／`replace` 工具呼叫。
- 對話的 agent 沒啟用時一律不讀它的存檔（回 unsupported）。

### 1.0.1 — 2026-11-19
- 標成 Claude 專屬（`agents: ["claude"]`，T-002 #86）：Codex 分頁裡視為關閉（入口不出現、API 回 unsupported），切回 Claude 分頁即恢復。

### 1.0.0 — 2026-10-30
- 初始版本。

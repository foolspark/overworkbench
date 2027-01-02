# 變更紀錄：用量額度（quota）

## App 端

### 0.3.0 — 2026-12-29
- 開關規則改用三級 tier：plugin.json 以 `tier: "optional"`（選用級）取代 `explicit`，預設關、只認明確打開；對使用者沒有變化。

### 0.2.1 — 2026-11-26
- manifest 加上 `contributes`（T-011）：宣告這包貢獻的入口，前後端改問插件 registry 決定顯示與閘控；原本的 `api` 搬進 `contributes.api`。行為不變。

### 0.2.0 — 2026-11-23
- Codex 分頁也有用量額度卡：讀本機 codex 對話紀錄（rollout）裡最後一次回報的 `rate_limits`（5 小時、每週），不讀憑證、不連網。`agents` 改成 `["claude", "codex"]`。數字是 codex 最後一次回應當時的，卡片寫「更新於 N 分鐘前」；已過重置時間的窗口不顯示。

### 0.1.1 — 2026-11-19
- 標成 Claude 專屬（`agents: ["claude"]`，T-002 #86）：Codex 分頁裡視為關閉（入口不出現、API 回 unsupported），切回 Claude 分頁即恢復。

### 0.1.0 — 2026-11-17
- 初始版本：資訊欄顯示訂閱方案各額度的已用百分比與重置時間。

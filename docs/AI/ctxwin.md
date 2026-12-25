# 🧠 用量的分母（context 視窗大小）

- 涵蓋：`v2/core/ctxwin.js`、`v2/core/statusline-relay.cjs`、`v2/core/agents/claude/launch.js` 的 `--settings`、各 agent `store.usage()` 的分母

## 為什麼要 relay

jsonl 的 `model` 沒有 `[1m]` 標記，只有 statusline 輸入有 `context_window.context_window_size`（啟動當下就有）。

## 怎麼做

- App spawn claude 時由 claude adapter 的 `launch()`（`core/agents/claude/launch.js`）帶 `--settings {"statusLine":…}` 掛上 `core/statusline-relay.cjs`（實測會蓋過使用者的 statusLine、其他設定照常合併）。
- relay 記 `cc-client/ctx/<session_id>.json`，再把同一份輸入交給使用者原本生效的 statusLine（local > project > user，原指令 base64 帶在參數裡，用 `$SHELL`＝Git Bash 跑，`~` 照常展開）並原樣輸出；沒有就不輸出。
- 只影響 App 開的 claude 分頁（relay 只在 claude 的 `launch()` 裡，claude 沒啟用就不會掛），不改使用者設定；記錄 30 天沒更新啟動時清掉。

## 分母的優先順序

- usage API：claude 回報 → 用量超過設定值當 1M（`windowSource:'guess'`）→ 設定值。
- 設定值是 Agent 頁 Claude 列「進階」的「Context 視窗大小」（鍵 `contextWindow` 不變）。
- 同一區的「偵測 context 上限」可關掉 relay（`agents.claude.ctxRelay:false`，只存關掉、鍵不存在＝掛）：`launch()` 不帶 `--settings`，使用者的 statusLine 照 claude 原本設定跑，分母只剩後兩層。省的是每次狀態列更新多跑的一支 node。
- 其他 agent 由 `store.usage()` 決定：codex 回 rollout 的 `model_context_window`（`windowSource:'rollout'`），gemini 回 `null`、不顯示（`caps.contextWindow` 只是宣告）。

# 傳給…（對話之間傳訊息）

使用者按動作列的「傳給…」，選一個開著的對話、確認內容、按「傳送」。不需要知道 session ID、UUID 或各家 CLI 的傳訊指令。

## 為什麼不用各家 CLI 的傳訊功能

Claude Code 的 `SendMessage` 以 session 名稱定址，Codex 用 `codex queue --thread`，Gemini CLI 沒有找到官方的入口。工作台本來就握有每個分頁的 PTY，也有每家的 TuiProfile，所以只需要知道「怎麼送進目標」，不必處理來源 × 目標的所有組合。

## 流程

1. `runAction` 遇到 `app:'relay'`，帶目前分頁與 xterm 的選取文字呼叫 `openRelay`（`v2/web/js/ui/relay.js`，延後載入）。
2. 目標來自 `GET /api/conversations` 的 `terms`，包含開在其他視窗的對話，不含自己、已結束的與 Terminal。
3. 內容預設是選取的文字，沒有就用這個對話的最後一則回覆。預設目標是最近傳訊息來的那個對話（從訊息開頭的 `【來自「名稱」的訊息】` 認，不另外存狀態）；只有一個目標時直接選它。
4. 按下「傳送」時重新讀一次目標狀態，由 `relayMode` 決定怎麼送。

| 目標狀態 | 作法 |
|---|---|
| `waiting` | 不寫入，提示先去處理 |
| `idle`、`busy`，有暫存鍵（claude） | 一律先送暫存鍵再直接送；忙碌時由 CLI 自己排隊 |
| 其他（狀態不明、沒有暫存鍵） | 切到目標並填入，由使用者按 Enter |

目標輸入框有沒有草稿一律當作不知道：分頁的 `draft` 只由這個視窗自己的輸入推測，看不到別的視窗打的字，也看不到上次傳到一半（本文送到、Enter 被拒）留下的本文，所以不拿它決定略過暫存鍵或直接送。

填入也經 WS 的 `relay` 寫入（不附 Enter），切過去的期間目標變成 `waiting` 一樣被擋，不會回報「已填入」。

codex 與 gemini 沒有暫存鍵，所以一律走「填入」（codex 的即時狀態另外要打開 `codexLive` 才有，gemini 沒有 `adapter.live`）。

## WS

`{ t:'relay', ref, id, d }` → `{ t:'relayed', ref, id, refused }`，`refused` 是 `null`、`'waiting'` 或 `'gone'`。不要求先 attach，也不改變終端尺寸的 owner。前端每一步（暫存鍵、本文、Enter）都等到回覆才送下一步，被拒絕就停。連線沒開著時不送（`wsOpen`），直接當成 `offline`，免得逾時後還留在離線佇列裡、重連時才送出。

伺服器處理每一步之前先當場重讀目標的即時狀態（`freshLive` → live 監看的 `refresh`，最多等 1 秒），不只信 watch／輪詢的快取，再交給 `TermManager.relay` 判斷。剩下的競態窗口（長度沒有量測）：

- CLI 已經出現授權提示、但還沒把 `waiting` 寫進狀態檔的那段時間（live.js 註明轉換延遲 < 1 秒）。
- 重讀時檔案寫到一半或讀檔失敗（Windows 的 EBUSY／EPERM），沿用上一次的值。
- 重讀之後到 PTY 收到這一步之間。
- codex 沒有 `refresh`，照用 daemon 推播更新的快取。

## 實測依據（2026-12-30，claude 2.1.358、codex 0.180.0、gemini 0.74.1）

| 情境 | claude | codex | gemini |
|---|---|---|---|
| 等授權時送出（貼上＋Enter） | 指令被執行 | 指令被執行 | 指令被執行 |
| 等授權時只貼上 | 停在輸入框 | 被忽略 | 被忽略 |
| 忙碌時送出 | 排隊 | Enter 插進目前這一輪、Tab 排隊 | 排隊 |
| 輸入框有草稿 | 先暫存 | 和訊息黏在一起送出 | 和訊息黏在一起送出 |
| 約 90 行的長訊息 | 正常 | 正常 | 正常 |

claude 剛開始處理前一則（實測 0.3 秒內）就收到下一則時，兩則會併成同一輪；一般內容兩件都會做，後一則寫「只回覆…」時前一件可能被略過。

用 `TermManager.relay` 接真的 claude 驗證過：閒置與忙碌時送達並得到回答；出現授權提示時 `relayMode` 與 `TermManager.relay` 都拒絕，指令沒有被執行。codex 與 gemini 只驗證過上表的終端行為，沒有從「傳給…」視窗實際傳過。

## 測試

`v2/test/relay.test.js`：送出方式的判定、內容清理、預設內容與目標、被拒絕就停、`TermManager.relay` 與 WS。

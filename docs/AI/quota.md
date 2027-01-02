# 用量額度 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改此模組。上限 150 行。

## 範圍

- 涵蓋：`v2/core/quota-map.js`（純邏輯：回應解析、憑證解析、過期判定、預估用完、遮 token）、`v2/core/quota.js`（憑證位置與讀取、打 endpoint、快取與狀態機）、`features/quota/server/quota.js`、`v2/server/index.js` 的 `createQuota`／`quota.poke()` 兩行、`routes/plugins.js`＋`routes/misc.js` 關閉時的 `quota.reset()`、`v2/web/js/quota-view.js`（顯示文字，純邏輯）、`v2/web/js/ui/quota.js`（卡片）、`v2/plugins/quota/plugin.json`
- 測試：`v2/test/quota.test.js`（解析）、`quota-core.test.js`（狀態機）、`quota-api.test.js`（真伺服器＋假憑證指令＋假 endpoint）、`quota-view.test.js`（顯示文字）；假指令 `v2/test/fake-quota-cred.cjs`、`fake-quota-api.cjs`
- 需求：GitHub issue #57（本文是定案版）
- codex 版：`parseCodexLimits`（quota-map.js）、`createQuota().getCodex()`、`codex/rollout.js` 的 `lastRateLimits`、`codex/store.js` 的 `rateLimits()`；測試 `quota-codex.test.js`

## 設計決策（為什麼是現在這樣）

- 資料來源是 `GET https://api.anthropic.com/api/oauth/usage`（標頭 `Authorization: Bearer <token>`、`anthropic-beta: oauth-2025-04-20`），claude 的 `/usage` 與桌面版 Claude.app 都打它。**沒有官方文件**，所以只解析下面列的欄位，其餘忽略；看不懂的區塊整塊不畫、不報錯。否決 statusline 的 `rate_limits`：沒有模型專屬額度。
- explicit 開關（只認 `settings.plugins.quota === true`）就是同意：不另彈對話框、不另存同意狀態。三處同一條規則：`core/quota.js` 的 `enabled`、`plugins.activeOn`（manifest `explicit:true`）、前端 `registry-map.js` 的 `switchOf`（explicit 從 `GET /api/plugins/registry` 拿，資料到之前當關；`registry.test.js` 逐格比前後端）。`createQuota().get()` 自己也先檢查 `enabled`，不只靠 `apiGate`。
- 不碰 `refreshToken`、不自己刷新（會弄壞 claude 的登入）。token 過期就等 claude 刷新：`server/watchhub.js` 的 projects 監看在 jsonl 寫入時呼叫 `quota.poke()`，過期狀態才會因此重讀，且兩次讀憑證至少隔 60 秒（`REREAD_GAP_MS`）。
- 不拿 `CLAUDE_CODE_OAUTH_TOKEN`／API key 去查：官方文件說 `setup-token` 的長效 token「can only make model requests」；API key 沒有方案額度。只讀 `/login` 存的那份（claude.ai 訂閱）。`process.env` 有 `ENV_AUTH_VARS`（`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_API_KEY`、`CLAUDE_CODE_OAUTH_TOKEN`）時，App 開的 claude 用的是那份，Keychain 可能是另一個帳號 → `env-credentials` 空狀態，不讀不送。
- 開關只能在這台電腦上動（`/api/plugins/toggle`、`/api/settings` 對遠端裝置回 403，與 `remote` 相同）：開關＝同意讀這台電腦的 token，Keychain 視窗也跳在這台電腦上。
- 時間：伺服器只給 ISO，前端用瀏覽器本機時區格式化（手機遠端連進來看到的是手機所在地的時間）。

## Codex 版（分頁 agent 是 codex 時）

- 路由看 `x-cc-agent`：`codex` → `quota.getCodex()`，其他（含沒帶）→ 原本的 claude 路徑；manifest `agents:["claude","codex"]`，gemini 回 unsupported。
- 資料來源是 rollout 的 `event_msg{token_count}.payload.rate_limits`（`primary`＝5 小時、`secondary`＝每週：`used_percent`、`window_minutes`、`resets_at` epoch 秒；另有 `plan_type`、`limit_id`／`limit_name`）。**無官方文件**，只讀這幾個欄位。額度是帳號層級，所以 `store.rateLimits()` 不看目前對話：依檔案修改時間由新到舊最多找 8 個 rollout，第一個有 `rate_limits`（非 null）的就是答案，每個 `limit_id` 取最後一筆。
- 不讀憑證、不連網、不快取、不閂住；token 不變量不適用。`fetchedAt`＝codex 回報當時的時間（卡片顯示「更新於 N 分鐘前」），沒有新對話數字就不會動。`resets_at` 已過的窗口不畫（百分比是上個窗口的），全過了給 `notice`。沒有任何紀錄 → `state:'no-data'`。
- 開關仍是 explicit 的 `plugins.quota`；codex 沒啟用回「需要啟用」（`needsEnabled`）。沒有樣本的情況：`limit_id` 非 `codex`（如 Spark 模型）的列以 `limit_name` 當前綴；`credits` 沒解析。

## 資料流 / 狀態機

```
卡片（ui/quota.js）只在看得到時查：資訊欄開著（桌面沒有 body.no-insp／手機 body.m-insp）＋頁面在前景；
  觸發＝wireQuota 啟動、資訊欄打開（MutationObserver 看 body class）、visibilitychange、plugins-changed、每 15 秒
  GET /api/quota → quota.get()            手動重新整理 → POST /api/quota/refresh → quota.get({ force:true })
quota.get：沒開 → clear() 並回 { ok:false, off:true }｜有進行中的 → 共用｜非 force 且（閂住 或 未到 nextAt）→ 回快取
refresh：endpoint() 不合法 → bad-endpoint（閂住）｜有 ENV_AUTH_VARS → env-credentials（閂住）
  記憶體沒有 token 或已過期 → readCreds()；失敗 → no-credentials｜not-subscription｜denied｜cred-timeout｜cred-error（閂住：只有 force 才再讀）
  token 過期（expiresAt－60 秒）→ expired（不送；等 poke）
  fetch：401 → 剛讀的就 expired；否則重讀一次憑證，換到新的且沒過期才重送，不然 expired
         403 → not-subscription（閂住）｜逾時 → timeout（10 秒後再查）｜其他非 200 或不是物件 → error（20 秒）｜200 → ok（60 秒），last＝{ data, raw, at }
poke：只在 expired 且上次讀憑證不慢（≤1.5 秒；慢＝大概在等人按 Keychain 視窗）時才解除等待
reset()（關掉插件）換代：進行中的查詢回來發現換代就丟掉結果，不把 token 寫回
回應 view：{ ok:true, state, message, data（最後一次成功的解析結果，失敗時保留）, fetchedAt, checkedAt, manualOnly }
```

## 憑證位置（`credSource`）

- 官方文件 https://code.claude.com/docs/en/authentication.md「Credential management」：macOS＝Keychain（寫不進 Keychain 時退回 `~/.claude/.credentials.json`）；Linux＝`~/.claude/.credentials.json`；Windows＝`%USERPROFILE%\.claude\.credentials.json`；設了 `CLAUDE_CONFIG_DIR` 時檔案在該目錄、Keychain 項目也跟著它。
- macOS 的 service 名稱照 claude 2.1.325 binary 裡的規則：`Claude Code-credentials`，有 `CLAUDE_CONFIG_DIR` 時加 `-<sha256(目錄.normalize('NFC')) 前 8 碼>`；account＝`$USER`（不合 `/^[a-zA-Z0-9._-]+$/` 時 `claude-code-user`）。讀法 `/usr/bin/security find-generic-password -a <account> -w -s <service>`（`execFile`、絕對路徑；結束碼 44＝找不到 → 讀退路檔）。
- 優先序：`CC_QUOTA_CRED_BIN`（假指令；`.js/.cjs/.mjs` 用目前的 node 跑，Electron 裡帶 `ELECTRON_RUN_AS_NODE=1`）＞`CC_HOME`（只讀 `<CC_HOME>/.credentials.json`：**自檢與測試絕不碰 Keychain**）＞平台預設。設定目錄＝`CLAUDE_CONFIG_DIR` 或 `~/.claude`（App 開的 claude 繼承 `process.env`，同一份）。
- 憑證 JSON 只取 `claudeAiOauth.accessToken`、`expiresAt`（毫秒）、`subscriptionType`；沒有 `claudeAiOauth.accessToken` ＝ not-subscription。

## 解析的欄位（`parseUsage`）

- `limits[]`（有樣本，claude binary 的 zod schema 也有）：`kind`（`session`／`weekly_all`／`weekly_scoped`／其他）、`group`（`session`／`weekly`）、`percent` 0–100、`resets_at` ISO|null、`scope.model.display_name`／`scope.surface.display_name`、`severity`（`normal`／`warning`／`critical`，進度條照它上色）、`is_active`。標籤：`weekly_all`→本週、`session`→5 小時、`weekly_scoped`→scope 名稱，其他顯示 `kind` 原字串。`limits` 是空陣列＝沒有額度（不退回舊欄位）。
- 備援（`limits` 缺席或 null）：`five_hour`、`seven_day` 的 `{ utilization, resets_at }`，null 的不畫。
- `extra_usage`（有樣本）：`{ is_enabled, monthly_limit, used_credits, utilization, currency }`，金額是 minor units（÷100）；null、`is_enabled:false`、`enabled:false` 不畫。
- **沒有樣本、照假設寬鬆解析**（拿到真實回應後要回來核對）：`spend`（假設同 extra_usage）、`seven_day_breakdown`（物件 `{ claude_code: 70, … }` 或陣列 `[{ label|surface, percent }]`）、`weekly_scoped_shares`（陣列 `[{ scope.model.display_name, allowance_percent_of_weekly }]` 或以名稱為鍵的物件；依模型名稱對到 `weekly_scoped` 列，顯示「Up to N% of your weekly limit」）。
- `locked_reason`／`disabled_reason`：字串或 `{ message }`，有值就顯示在卡片頂端。
- 預估用完（`exhaustAt`）：窗口長度只認 5 小時與一週；起點＝重置－窗口；已過不到一成、0%、≥100%、重置前用不完 → 不顯示。

## 不變量（改這些要有對應測試）

- token 只在 `createQuota` 的閉包裡：不寫檔、不進 log、不回前端（view 不含 token）、不放命令列（stdout 讀）。`parseCreds` 解析失敗不回錯誤訊息（V8 的 `JSON.parse` 錯誤會引用輸入）。`fetchUsage` 失敗只回分類，不帶 `e.message`。
- `quota-api.test.js` 斷言 token 不在任何 API 回應、`CC_HOME` 底下任何檔案、console／stderr；「複製原始回應」用假 endpoint 回聲 Authorization 驗遮蔽（`scrubRaw`：已知 token、`sk-ant-` 字串、名稱像憑證的欄位）。
- 只打 `api.anthropic.com`：`CC_QUOTA_URL` 只接受 `127.0.0.1`／`localhost`／`[::1]`，其他一律 bad-endpoint 且不讀憑證；`fetch` 帶 `redirect:'error'`（不跟轉址）。
- 讀憑證失敗後不自動重試（macOS 可能跳「允許存取」）：閂住，只有 `POST /api/quota/refresh` 會再讀。背景不輪詢：前端只在卡片看得到時查。
- 關掉插件（`/api/plugins/toggle`、`/api/settings`）立即 `quota.reset()`：token 與資料一起丟掉。

## 外部介接契約

- `GET /api/quota` → 上面的 view｜`{ ok:false, off:true, error }`（apiGate）。`POST /api/quota/refresh` 同形。`GET /api/quota/raw` → `{ ok, text }`（遮過 token 的 JSON 字串）。
- `state`：`idle`｜`ok`｜`expired`｜`timeout`｜`error`｜`no-credentials`｜`not-subscription`｜`denied`｜`cred-timeout`｜`cred-error`｜`env-credentials`｜`bad-endpoint`；`manualOnly:true`＝閂住。文案在 `MESSAGES`（過期不叫使用者重新登入，提示「開一個對話後會自動更新」）。

## 測試與自檢

- `node --test v2/test/quota*.test.js`。假憑證指令（`FAKE_QUOTA_DIR`）：`cred.json`（不在＝結束碼 44）、`cred-mode`（`denied`＝51｜`hang`）、`cred-calls.log`。假 endpoint：`api-response.json`、`api-status`、`api-mode`（`hang`｜`echo`｜`redirect`）、`api-calls.log`；`node v2/test/fake-quota-api.cjs <port> <dir>` 可常駐給自檢用。
- Electron 自檢：拋棄式 `CC_HOME`（設定寫 `plugins.quota:true`）＋`CC_QUOTA_CRED_BIN`＋`FAKE_QUOTA_DIR`＋`CC_QUOTA_URL`，不要點開對話（會起真的 claude）；沒有作用中的分頁時卡片也會畫。

## 已知的坑 / 限制

- 只有 Max 帳號實測過；Pro／Team／Enterprise 的形狀未驗證，要收樣本就打 `GET /api/quota/raw`（卡片上的複製按鈕已拿掉）。
- macOS 打包版從 Finder 啟動時讀 Keychain 會不會跳視窗、選「允許」（非「永遠允許」）時每次讀都會跳：未實測。過期後靠對話活動重讀，最多每 60 秒一次；上次讀取慢（像在等人按）就不自動重讀。
- 只看本機 `/login` 的登入；用環境變數憑證（`ANTHROPIC_API_KEY`、`CLAUDE_CODE_OAUTH_TOKEN`）跑 claude 的人，Keychain 可能是空的或另一個帳號。

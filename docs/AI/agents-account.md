# 多代理：帳號區的後端（三家）、搬進工作台、外部終端 — AI Context

> 讀者：AI agent。目的：改 Agent 頁各列的登入狀態、登入／登出、存金鑰、測試連線、搬進工作台、外部終端之前，不重讀全部原始碼。上限 150 行。
> Claude 的後端 #121（S21）、codex／gemini #122（S18）。金鑰怎麼存（憑證庫）與選定的登入方式怎麼注入啟動點在 [agents-auth.md](agents-auth.md)；帳號區的畫面（分段、`authViewOf`）在 [agents-page.md](agents-page.md)「帳號區」。
> 為什麼與 agents-auth.md 分兩份：那份是三家共用的底層（憑證庫、`authEnv`，改了影響每個啟動點），這份是每家帳號區的 CLI 操作與路由；合起來超過 150 行。外部終端只寫在這裡。

## 範圍

- 涵蓋：`v2/server/routes/account.js`（三家合一的單一 mount，T-036 S9；原本 Claude #121 在這、codex／gemini #122 在 `agentaccount.js`，已併入並刪除）、`v2/core/account.js`（`authStatus`、`openExternal`、`logout`、`envScopes`、`testRequest`）、`v2/core/agents/claude/account.js`（claude adapter 的 `account` 轉接，只用來通過閘門檢查）、`v2/core/agents/codex/account.js`、`v2/core/agents/gemini/account.js`、`v2/core/agents/acctkit.js`、adapter 的 `account` 成員、
  `v2/core/reveal.js` 的 `openTerminal`／`winTerminalArgs`／`macTerminalArgs`、`v2/server/routes/agents.js` 的 `firstRun`、
  `v2/web/js/ui/agentaccount.js` 的端點表與 `STATUS`、`v2/web/js/agentauth-map.js` 的 `cliStatusOf`、`v2/web/js/agentpage-map.js` 的 `cliLoginOf`／`onboardingAgent`／`loginOf`、`v2/web/js/app.js` 的 `firstRunCheck`
- 測試：`v2/test/agent-account.test.js`（Claude 帳號路由、遷移、畫面純邏輯）、`v2/test/agent-account-cli.test.js`（codex／gemini 路由＋畫面純邏輯）、`v2/test/first-run.test.js` 的 AC12.7、`v2/test/agents.test.js` 的 `openTerminal（macOS）`、`remote.test.js`（遠端 403）
- 假指令：`fake-codex.cjs` 的 `login status`／`login`／`logout`（狀態檔 `CODEX_HOME/fake-login`、`FAKE_CODEX_LOGIN`、`FAKE_CODEX_AUTH_LOG`、exec 的 `FAKE_CODEX_EXEC_MODE=echo`）、`fake-gemini.cjs` 的 `FAKE_GEMINI_AUTH_LOG`、`FAKE_GEMINI_FAIL=echo`
- 需求：spec R16、R17、D29、D31、D33、AC12.4～AC12.11、AC13.2、AC13.3、AC13.7、AC14.5～AC14.8；待實測 Q13、Q14、Q16d～e

## Claude 帳號區的後端（`routes/account.js`）

- 單一 mount、單一閘門（T-036 R7～R9、D4、D7）：路由一律 `/api/agents/:id/account…`，舊 `/api/account…` 保留一輪當 `id=claude` 的同 handler 別名（不帶 header 放行、header 是別家＝`unsupported`；下一輪移除）。閘門順序固定：**遠端裝置的非 GET 一律 403**（包括 claude 停用時，這是從 `unsupported` 刻意改成 403）→ 不認得／沒有 `account`／沒有 `auth`＝`unsupported` → claude：header 不符與沒啟用這兩關直接呼叫 `featureGate('account')`（狀態碼與文案照它）；codex／gemini：header 不是 `:id`、沒啟用＝`unsupported`。子路徑矩陣：兩家都有 GET、`key`、`cred-remove`、`test`、`logout`、`import`、`env-delete`（依 id 分支到各自 handler）；claude 專屬 `token`、`open`（codex／gemini 打＝`unsupported:true`）；codex／gemini 專屬 `login`（claude 打＝`unsupported:true`）。`mount(app, { isRemote, accountDeps, agentAccountDeps })`：claude 分支的 `accountDeps` 可注入 `account`（`readEnvScopes`／`setUserEnv`／`testRequest`／`authStatus`／`countClaudeProcs`／`openExternal`…）、`keystore`、`platform`、`prefs`、`openOpts`（測試用）。
- `GET /api/agents/claude/account`（別名 `/api/account`）：舊欄位照舊（`effective`、`login`、`procs`、`token`、`stale`〔只有 Windows〕、`apiKey`、`authToken`），加 `auth:{ method, creds（credsView）, tokenDaysLeft, keystore:{ available, reason }, env:[{ name, scope:'User'|'Machine'|'Process', kind, tail }], platform }`。環境：`account.envScopes()`——Windows 讀登錄檔，其他平台讀 `process.env`（記成 `Process`）。**不讀系統憑證庫**；選定 token／key 時「新對話使用」看紀錄（`effective.source:'keystore'`），不拿金鑰跑 `auth status`。
- `POST …/account/token`（claude 專屬；別名 `/api/account/token`）：`TOKEN_RE` → 用剛貼上的值實測 haiku（`envFor('login', …, { CLAUDE_CODE_OAUTH_TOKEN })`）→ `saveCred` → `authMethod:'token'`。`/key`：只過白名單 → `saveCred` → `authMethod:'key'`。存好就選定（D32 的延伸，#121 的裁定）。`/cred-remove {kind}`：`removeCred`，選定的方式不變（之後擋下，畫面有警告）。回應只有 `{ set, tail, savedAt }`。**不寫使用者環境變數、不寫 `prefs.json`**。
- `POST …/account/test`（claude 分支）：env＝claude adapter `launch({ target:'external' }).env`（＝新分頁那份）套 `authEnv` 計畫，跑 `testRequest(env, { plan })`（先遮再截 300 字）；未就緒＝`{ ok:false, notReady:true }`、不跑。
- 狀態、登入、申請、登出：一律拿掉 `AUTH_VARS`、不帶金鑰（`envFor('login')`）。`/open {kind}`：`account.openExternal`（見「外部終端」；選定了方式才帶 `unset`）；`/logout`：`claude auth logout`（`runTracked`；行為待 Q16d）。

## codex／gemini：adapter 的 `account`（選填；有它＋`auth`＝有帳號區）

| 成員 | codex | gemini |
|---|---|---|
| `status({ bin, env, signal })` | `codex login status`（`runTree`，逾時＝`queryTimeout()` 整組終止；`createFlights` 以 `[bin, CODEX_HOME]` 為 key 共用進行中那份，不快取結果） | 只讀推斷（不 spawn） |
| `login: { args, hint }` | `['login']` | `[]`（互動式 gemini，選 Sign in with Google 後 `/quit`） |
| `logout` | `codex logout`（`runTree`） | 沒有；`noLogout`＝ⓘ 的說明（Q14e） |
| `test({ bin, env, mask })` | `codex exec --ephemeral --skip-git-repo-check -`，stdin `Reply with exactly: OK` | `gemini -p <固定 ASCII> --output-format json`，stdin 同；`session_id` 記進 `bgSessions`（清單不列） |

- 回傳的 `status` 形狀：`{ loggedIn, via: 'chatgpt'|'apikey'|'google'|null, unknown?, error?, timedOut? }`。codex 解析集中在 `parseLoginStatus`（stdout＋stderr 都看；`Not logged in` 先判；認不出來＝`unknown`＋固定句（不帶原文：GET 遠端也看得到））。`apikey`＝codex 自己在 `auth.json` 存的 key（以前跑過 `--with-api-key`，Q13g）。
- gemini 推斷：`<gemini 家>`＝`$GEMINI_CLI_HOME/.gemini` 或 `~/.gemini`（`store.js` 的 `geminiDir`）。`settings.json`（≤ 256KB、JSONC：`parseJsonc` 去掉字串外的註解與結尾逗號）的 `security.auth.selectedType`（舊版 `selectedAuthType`）∈ `GOOGLE_TYPES`，**而且** `CRED_FILES` 之一 `stat` 得到＝已登入。**不讀憑證檔內容**、零寫入。鍵名、值、檔名都是 Q14a 的候選（常數表 `SELECTED_TYPE_PATHS`／`GOOGLE_TYPES`／`CRED_FILES`），實測後只改這三個常數。
- account 模組**不 import `agents/auth.js`**（會經 registry 繞回 adapter 的 index.js，常數還在 TDZ）：遮值由呼叫端傳 `mask`。
- `acctkit.js`：`cliEnv(vars)`＝複製 `process.env` 拿掉 `auth.vars`（win32 不分大小寫）；`cliCommand(bin, args)`＝`.js/.cjs/.mjs` 用目前的 node、Windows `.cmd` 經 `cmd.exe /d /s /c "…"`（verbatim；含 `CMD_META` 或換行＝null 不跑）；`terminalArgv`；`errLine`（先遮再截）。

## codex／gemini 的路由（同在 `routes/account.js`，`/api/agents/:id/account…`）

- 閘門：與上面 claude 同一個（見「Claude 帳號區的後端」第一條）；codex／gemini 這邊的順序是 遠端非 GET＝403 → 不認得／沒有 `account`／沒有 `auth`＝`unsupported` → `x-cc-agent` 有帶而不是 `:id`＝`unsupported` → 沒啟用＝`unsupported`（「X 還沒啟用」，沒啟用的 agent 的指令一律不碰）。資料來源是 `agentAccountDeps` 加 `adapter.account`。
- `GET`：`{ ok, login, auth:{ method, creds（credsView）, keystore:{available, reason}, env:[{name, scope, kind, tail}], platform, logout, noLogout, loginHint } }`。`auth.env` 只列 `auth.imports` 對得上的憑證變數（`GOOGLE_GENAI_USE_VERTEXAI` 這類開關不列，`env-delete` 也只收這些），經 `account.envScopes({ names: auth.vars })`。bin 用 `launchable`（偵測快取；先 `ensureShellPath()`），偵測不過＝`login.error`、不 spawn。**不讀系統憑證庫**。
- `POST key {key}`：`saveCred(codex|gemini:key)` → `authMethod:'key'`；回 `{ set, tail, savedAt }`。**不 spawn `codex login --with-api-key`**（D29）。`cred-remove {kind:'key'}`、`import {name}`、`env-delete {name}`（只收 `credVars(ad)`＝`auth.vars` 裡與 `imports` 對得上的；`setUserEnv(name, '', { allowed: credVars(ad) })`）與 Claude 同一套規則（見「搬進工作台」）。
- `POST test`：`authEnv` → 未就緒＝`{ ok:false, notReady:true }`、不 spawn；env＝`adapter.launch({ mode:'new', target:'external', bin }).env` 套計畫（＝新分頁那份）；回 `{ ok, ms, reply|error }`，錯誤先遮再截 300 字。
- `POST login`：外部終端（`reveal.openTerminal(os.homedir(), …, { unset: auth.vars })`）；指令＝偵測到的 bin＋`account.login.args`（不收前端字串）。回 `{ ok, command }`（`command`＝`codex login`／`gemini`，開不了時前端叫使用者自己跑）。`POST logout`：有 `account.logout` 才跑；gemini 回 `{ ok:false, unsupported:true, error: noLogout }`。
- **codex／gemini 的狀態、登入、登出一律拿掉 `auth.vars`**（R17 的「一律」）。Claude 的登入終端在未指定時不清是 #121 為了 Windows 位元組相容的裁定；codex／gemini 沒有舊行為要守，所以不比照。

## 搬進工作台與刪除環境變數（D33，AC14.7、AC14.8；三家同一套）

- 啟動時不刪、不搬任何環境變數。`GET` 回 `auth.env`，畫面在未指定時顯示「外部設定（環境變數 X）」。搬進工作台只在**未指定**時給（搬＝選定對應的方式）；刪除環境變數只給 Windows User 層；Machine 層與 macOS／Linux 常駐一句「去哪裡移除」（`external[].hint`）。
- `POST …/import {name}`（只收 `auth.imports` 的變數）：讀最新值（`envScopes`，User → Machine → Process）→（Claude 的 token）再過 `TOKEN_RE`＋實測 → `saveCred`（token 的 `savedAt` 沿用 `prefs.json` 的 `accountTokenSetAt`）→ 選定 → 回 `{ kind, cred, canDelete（Windows 且 User 層有）, machine, hint }`。前端在 `canDelete` 時問〔刪除〕〔保留〕；否則顯示 `hint`。
- `POST …/env-delete {name}`：只限 Windows、User 層有值才 `setUserEnv(name,'')`＋`delete process.env[name]`；刪 `CLAUDE_CODE_OAUTH_TOKEN` 時把 `prefs.json` 的日期清掉。其他平台與 Machine 層回說明、不代改。

## 外部終端（`reveal.openTerminal`、`account.openExternal`，D31）

- 兩條路：`reveal.openTerminal(cwd, launch, { unset })`（`/api/external` 的 PTY 退路、codex／gemini 的登入）；`account.openExternal(kind, { unset })`（Claude 的 `claude auth login --claudeai` 與 `setup-token`）。選定 token／key 時 `/api/external` 擋下（agents-auth.md「登入方式」的接線點）。
- **Windows**：未指定（`unset` 空）＝argv 與改動前逐字相同（`wt.exe -d <dir> …`；`openExternal` 退回 `cmd /c start "" cmd /k …`）。有 `unset`＝`winTerminalArgs` 組 `wt.exe -d <dir> cmd /k set "X=" & … <bin> <args>`（verbatim，每段自己加引號），spawn 的 env 也拿掉；`openExternal` 的退路多一層 `cmd /c`，**`&` 要寫成 `^&`**。`winTerminalArgs` 拒絕組不安全的指令（回 null＝不開）：雙引號、換行、`;`（wt 的子命令分隔，引號內也算）、`%`（cmd 引號內也展開）、要加引號又以 `\` 結尾。回 boolean。
- **macOS**（#121 給 `openExternal`、#122 給 `openTerminal`）：`osascript -e 'tell application "Terminal" to do script "cd … && [env -u X …] <bin> …"'`（`macTerminalArgs`：逐段 shell-quote、再跳脫成 AppleScript 字串），spawn 的 env 也拿掉 `unset`；以結束碼判斷（沒給「控制 Terminal」權限＝非 0）→ 回 **Promise<boolean>**（呼叫端一律 `await`）。
- **測試不開真的 Terminal.app**：macOS 分支在 `CC_HOME`／`CC_BOOT_TEST` 而沒注入 `run` 時直接回 false、不呼叫 `launch()`（同憑證庫的 fail-closed）。其他平台 false。
- Claude 登入終端：**選定了登入方式**（任何一種）才清 `AUTH_VARS`（AC13.7）；未指定不清（D31「Windows 位元組不變」與 B12；R17 的「一律」只在選定後成立——#121 的裁定）。

## 畫面

- `agentaccount.js`：`endpointsOf(id)`（三家都是 `/api/agents/<id>/account/*`，T-036 S9 起 claude 也走新前綴）是唯一寫端點的地方，每個請求帶 `AG(id)`（AC11.5 的測試守：沒有寫死的 `api.post('/api/…`）。`STATUS.codex／gemini`＝`cliStatus`（`plan`：codex 自存 key 時顯示「codex 自己保存的 API key」）。帳號那段：已登入＝「重新登入」＋（有 `logout`）「登出」／（gemini）ⓘ `noLogout`；未登入＝「登入」＋ⓘ `loginHint`；逾時／看不出來／gemini 不確定各一行說明。舊名 `fetchClaudeAccount`／`claudeLogin`… 照留（包一層）。
- 列上狀態：Claude＝`claudeLoginOf`／`claudeStatusOf`（agents-page.md）；codex／gemini＝`cliStatusOf`（選定 key＝看 creds；未指定且有環境變數＝外部設定；已登入（ChatGPT／Google）；查詢逾時；gemini 看不出來＝「不確定（第一次開 gemini 時會問）」；codex 未登入＝「未登入」＋登入連結、`needs`）。`rowsOf` 在偵測回來、而且 `info.list[i].auth` 有值時才走它（帳號沒回＝「檢查中…」）。
- `agentpage.js`：`loadAccount(id)` 三家共用；codex／gemini 只在啟用中、偵測 `result.ok` 之後才查（`acctOn`）；「重新檢查」、存／清金鑰、登出後 `changed()` 重查。
- **首次畫面（AC12.7）**：server 做過首次偵測＝`/api/agents` 多 `firstRun:{ at, enabled }`（沒做過＝沒有這個鍵）。`app.js` 的 `firstRunCheck`：`onboardingAgent`（有 firstRun、`localStorage cc2.firstRunSeen`≠`at`、預設 agent 啟用且有帳號區）→ 記下 `at` → 查它的帳號 → `loginOf(...).login` 才 `openSettings('Agent', { agent, focus:'account' })`。**claude 不在此列**：只用 Claude 的全新安裝第一個畫面不變。

## 待實測（這台不能跑真的 claude／codex／gemini、不能開真的終端）

- 狀態詞：選定 key 未存＝「未就緒（還沒存 API key）」沿用 Claude 的用詞（附錄 C 寫「已選用 X，尚未設定」，三家要一起改）；「已登入（codex 自己保存的 API key）」不在附錄 C，等 Q13g 決定要不要留。
- Q13a／d／g：`codex login status` 三種狀態的輸出與結束碼（目前假設與 codex-rs 原始碼相同、印在 stderr）；只設 `OPENAI_API_KEY` 時的輸出；`auth.json` 只有舊 API key 時。不同就改 `parseLoginStatus`。
- Q13b：`codex login` 會不會自己開瀏覽器並結束（會的話 D31 改成背景跑、不開終端）；沒有瀏覽器時的 `--device-auth`（**未實作**）；Q13c：只靠環境變數切不切得過 `auth.json`（不行走 D29 退路：`-c forced_login_method=…`，接縫在 `codex/launch.js` 的 argv 與 runner，**未實作**）；Q13f：`codex logout` 的結束碼與對 API key 登入的影響。
- Q14a：`settings.json` 的鍵與值、憑證檔名（改三個常數）；Q14b：互動式 gemini 的第一個畫面（改 `LOGIN_HINT`）；Q14c：`GEMINI_API_KEY` 能不能蓋過已選的 Google 登入（不行走 D29 退路 `GEMINI_DEFAULT_AUTH_TYPE`，**未實作**，或只在 ⓘ 說明 `/auth`）；Q14e：有沒有登出。
- Q16d：`claude auth logout` 的確認與結束碼；Q16e：wt 把分頁交給已開著的 Windows Terminal 時前綴夠不夠、Terminal.app 的 login shell 會不會又 export 回 `auth.vars`。

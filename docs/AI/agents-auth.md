# 多代理：登入方式與系統憑證庫 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改此模組。上限 150 行。
> 三家共用的底層：系統憑證庫（#114，S20）＋選定的登入方式怎麼注入每個啟動點（#121，S21；codex／gemini 的宣告 #122）。帳號區的後端（Claude 的 `/api/account`、codex／gemini 的 `/api/agents/:id/account`）、搬進工作台、外部終端在 [agents-account.md](agents-account.md)；帳號區的畫面在 [agents-page.md](agents-page.md)「帳號區」。

## 範圍

- 涵蓋：`v2/core/keystore.js`（三平台後端、fail-closed、`agents[id].creds` 紀錄的讀寫）、`v2/core/settings.js` 的 `normalizeCreds`／`authMethod`／`AUTH_METHODS` 與 `applySettingsPatch` 擋 `creds`；
  `v2/core/agents/auth.js`（`authEnv`／`applyAuthEnv`／`maskSecrets`）、各 adapter 的 `auth`、接線點（`server/index.js` `withAuth`、`core/pty.js`、`core/bgjobs.js` `runBackground`、三個 runner 的 `env`、`routes/misc.js` `/api/external`）
- 測試：`v2/test/keystore.test.js`、`v2/test/agent-auth.test.js`（啟動點的 env、未就緒、不落地）、`v2/test/agent-auth-cli.test.js`（codex／gemini 的分頁與背景工作 env，AC13.3）；假憑證庫 `v2/test/fake-keystore.cjs`（`CC_KEYSTORE_BIN`＋`FAKE_KEYSTORE_DIR`）
- 需求：spec `docs/specs/T-002_多代理分頁.md` 的 R17、R18、D29、D32、AC13.x、AC14.1～AC14.4、AC14.9、Q15、Q16a～c；issue #114、#121、#122

## 介面（`core/keystore.js`）

| 成員 | 形狀 |
|---|---|
| `available()` | `Promise<boolean>`；不 spawn |
| `status()` | `{ available, backend: 'macos'\|'windows'\|'linux'\|'fake'\|null, reason: null\|'test-mode'\|'no-security'\|'no-secret-tool'\|'no-dbus'\|'unsupported' }`（畫面要分 Linux 的說明時看 `reason`） |
| `get(account)` | `Promise<string\|null>`：有＝值；**沒有這一筆＝`null`**；其他失敗（鎖住、拒絕、逾時、讀回不合格）**throw**——呼叫端不可把 throw 當成「沒有」去清紀錄（AC14.9 只在 `null` 時 `forgetCred`） |
| `set(account, value)` | `Promise<void>`，同名覆蓋；失敗 throw |
| `del(account)` | `Promise<void>`；本來就沒有也算成功 |
| `createKeystore({ platform, env, run, exists, timeout })` | 可注入的工廠；`platform`／`env` 可給值或函式（每次呼叫才讀）；`run` 形狀同 `cliquery.runTracked` |
| `saveCred({ store, agent, kind, value, savedAt?, keystore? })` | 先 `set`，成功才寫 `creds[kind]`，回 `{ set:true, tail, savedAt }`；失敗＝舊值與舊紀錄照用（「更換」存好才覆蓋） |
| `removeCred({ store, agent, kind, keystore? })` | 先 `del`，成功才清紀錄，回 `{ set:false }` |
| `forgetCred({ store, agent, kind })` | 只清紀錄、不碰憑證庫（紀錄說有、`get` 回 `null` 時） |
| `credsView(se, agent)` | `{ token: {set, tail?, savedAt?}, key: {...} }`；只看設定檔，**不讀憑證庫**（開 Agent 頁、查狀態用這個） |

- 錯誤一律 `KeystoreError`，`code`＝`invalid`（帳號或值不合格，沒 spawn）／`unavailable`（沒 spawn）／`backend`（固定文字＋結束碼）。訊息是中文固定句，可直接顯示。
- `store` 是 `core/settings.js` 的 `settings`（呼叫端傳入；keystore.js 不 import settings，後端測試不牽到 paths）。
- 帳號名稱 `<agent>:<kind>`，agent 過 `AGENT_ID_RE`、kind 只有 `token`／`key`（`claude:token`、`claude:key`、`codex:key`、`gemini:key`）；服務 `overworkbench`；標籤 `overworkbench (<帳號>)`。舊版服務名 `cc-workbench`（`LEGACY_SERVICE`）：get 新的沒有（44）才讀舊的，讀舊的失敗照樣丟錯；set 只寫新的（舊的留著，讀取優先新的）；del 新舊都刪、新的刪失敗就停。
- 值的白名單 `[A-Za-z0-9._~+/=-]`、長度 8～4096；不合格在唯一的 spawn 咽喉（`exec`）前就擋下。

## 後端選擇（只在 `status()` 一處，順序固定）

1. `CC_KEYSTORE_BIN` 有設 → 假指令（`.js/.cjs/.mjs` 用 `process.execPath` 跑；Electron 裡加 `ELECTRON_RUN_AS_NODE=1`，同 `quota.js`）。
2. `CC_HOME` 或 `CC_BOOT_TEST` 有設 → **不可用**（fail-closed）：`get`／`set`／`del` 都丟 `unavailable`，真的 `security`／`powershell`／`secret-tool` 一次都不 spawn。`CC_BOOT_TEST` 也算是保守做法（spec「自檢同此」）。
3. 平台：
   - **macOS**：`/usr/bin/security` 存在才可用。set＝argv `['-i']`，stdin 一行 `add-generic-password -U -s overworkbench -a <帳號> -l "<標籤>" -w "<值>"\n`；get＝`find-generic-password -s … -a … -w`（值只在 stdout）；del＝`delete-generic-password -s … -a …`。找不到＝結束碼 44。set 要結束碼 0 **且 stderr 沒字**才算成功（`-i` 裡子指令失敗時整體結束碼待 Q15a；寧可誤判失敗也不把沒寫進去的金鑰記成已存）。
   - **Windows**：一律可用（PowerShell 5.1 內建）。`powershell.exe -NoProfile -NonInteractive -Command <WIN_SCRIPTS[op]>`；腳本是固定純 ASCII 常數，服務名／帳號／值經 env `CC_S`／`CC_A`／`CC_V`（只有 set 帶 `CC_V`），讀出走 stdout。WinRT `PasswordVault`；`Retrieve` 找不到（HRESULT 0x80070490）→ `exit 44`；其他例外只寫固定 `failed`、`exit 1`。
   - **Linux**：PATH 上有 `secret-tool` 且有 D-Bus session（`DBUS_SESSION_BUS_ADDRESS` 或 `$XDG_RUNTIME_DIR/bus`）才可用；判斷不 spawn（探測查詢在鑰匙圈鎖著時可能跳解鎖視窗）。set＝`secret-tool store --label=<標籤> service overworkbench account <帳號>`，值從 stdin（不加換行）；get＝`lookup`（找不到＝結束碼 1 且沒有輸出）；del＝`clear`。
   - 其他平台不可用。
- 每個後端是 `BACKENDS[name] = { cmd, notFound, setOk }`，平台差異只在這張表裡。
- 子行程一律經 `cliquery.runTracked`：整組終止、逾時（預設 30 秒，留時間給 macOS 授權視窗）、App 結束時收掉。

## 不變量（改之前先確認不會破）

- 金鑰原文只出現在：子行程的 stdin（macOS set、Linux set、假指令 set）、Windows 子行程的 env `CC_V`、get 的 stdout。**不上任何命令列**。
- 錯誤不帶後端的 stderr／stdout（`security -i` 出錯時可能回顯整行、含值）：只有「系統憑證庫寫入／讀取／刪除失敗（結束碼 N）」；`KeystoreError` 不掛 `cause` 或 run 的結果物件。也不寫 log。
- `get` 只在結束碼 0 且 stdout 過白名單時回值；逾時的半截輸出不當值。
- 設定檔只存 `agents[id].creds[kind] = { tail, savedAt }`（末 4 碼＋ISO 日期）。`normalizeCreds` 嚴格（kind 只收 token／key、`tail` 恰 4 個白名單字元、`savedAt` 可解析且 ≤ 40 字），**空的時候不產生 `creds` 鍵**（舊設定零差異）。
- `creds` 只由 keystore.js 寫：`applySettingsPatch` 丟掉 patch 裡的 `creds`（`POST /api/settings` 與遠端裝置不能偽造或清掉紀錄）。
- 讀憑證庫（`get`）只由 `authEnv` 呼叫（啟動 agent、測試連線），每次都讀、不快取；開 Agent 頁、`GET /api/account`、外部終端（選定 token／key 直接擋）都不讀。

## 假憑證庫（`v2/test/fake-keystore.cjs`）

- `CC_KEYSTORE_BIN=v2/test/fake-keystore.cjs`＋`FAKE_KEYSTORE_DIR=<拋棄式資料夾>`（沒設 DIR 直接失敗，不退回別處）。
- 子指令 `get|set|del <服務> <帳號>`，值只從 stdin。`calls.log` 每次一行 argv JSON（不記 stdin）；`items/` 一筆一檔；`mode` 檔＝`fail`（結束碼 1、把 stdin 回顯到 stderr，用來測遮值）／`hang`（等逾時）。找不到＝44。

## 待實測（Q15；這台不能跑真的憑證庫指令）

- macOS（Q15a）：`security -i` 子指令失敗時整體結束碼是不是非 0、成功時 stderr 是否真的沒字（目前兩者都要成立才算成功）、引號規則、會不會留歷史檔、第一次讀會不會跳授權、鎖住時的錯誤、讀取耗時。不成立的退路：`osascript -l JavaScript` 從 stdin 收腳本與值、呼叫 `SecItemAdd`／`SecItemCopyMatching`。
- Windows（Q15b）：非封裝桌面程式能不能用 `PasswordVault`、`Add` 同名是否覆蓋、認證管理員看不看得到、冷啟動耗時、受限語言模式。不行就把 `WIN_SCRIPTS` 換成 `Add-Type` P/Invoke `CredWriteW`／`CredReadW`／`CredDeleteW`——**只換一條，不做執行期自動退路**（值會寫進一邊、從另一邊讀）。
- Linux（Q15c）：有 D-Bus 但沒有 Secret Service 時的錯誤文字與結束碼（目前這種情形 `available()` 仍是 true，存取時回失敗）。

## 登入方式（#121，R17、D32）

- **設定**：`settings.agents[id].authMethod`＝`account`／`token`（只有 claude）／`key`；**鍵不存在＝未指定**。`normalizeAgents` 只在值合法時保留（`authMethodsOf(id)`，與 adapter 的 `auth.methods` 同一份、測試守），**不補預設**；`null` 或不合法＝刪鍵（「進階 → 不指定」送 `authMethod:null`）。遠端裝置改它 → `POST /api/settings` 403（同 `bin`）。
- **adapter 的 `auth`**（選填成員）：`{ vars, methods:[{ id, label, short, set:[變數…] }], imports:{ 變數: kind } }`。`vars`＝選定後一律拿掉的憑證變數；`set`＝選定那段從憑證庫帶入的變數（account 是空的；codex 的 key 帶兩個）；`imports`＝「搬進工作台」認得的舊變數。`/api/agents` 只送 `methods` 的 id／label／short（變數名不送前端）。claude 的 `vars` 與 `core/account.js` 的 `AUTH_VARS` 同一份。
- **`authEnv(id, se, { keystore, store })`**：未指定或沒有 `auth`＝`{ unset:[], set:{} }`、**不讀憑證庫**；account＝`{ unset: vars, set:{} }`；token／key＝讀 `<id>:<kind>`：有值＝`{ unset: vars, set:{ 變數: 值 } }`；`null`＋有紀錄＝`forgetCred`＋「系統憑證庫裡找不到 …」（`code:'missing'`，AC14.9）；`null`＋沒紀錄＝「… 選用 API key，但還沒有儲存：到「設定 → Agent」」（`not-ready`）；`get` 拋錯＝`unreadable`、**不清紀錄**。
- **`applyAuthEnv(env, plan)`**：空計畫回**同一個物件**（零差異的關鍵）；否則複製、拿掉 unset 與 set 的鍵（win32 不分大小寫）再寫入 set。`maskSecrets(text, plan)` 把注入的值換成 `[已遮蔽]`。`unsetPrefix(vars, platform)`：win32＝`set "X=" &`、其他＝`env -u X`。
- **接線點**（每處先 await `authEnv`、再套在 adapter 回的 env 上；`launch()` 維持同步）：
  - WS `start`（新對話、resume）：`server/index.js` 的 `withAuth` 在 `launchable` 之後組計畫；空計畫不加任何鍵；有計畫＝`cfg.auth` → `TermManager.start` 的 `applyAuthEnv({ ...env, ...extra }, opts.auth)`；錯誤＝`unavailable`＋`authBlocked`（不 spawn 的分頁，termInfo 只在這種分頁多 `authBlocked:true`，前端 `tabs.js` 加一條「到「設定 → Agent」」）。
  - `/api/external`：選定的那段要帶金鑰（token／key，`methodNeedsSecret`）＝不讀憑證庫就擋，回 `EXTERNAL_BLOCKED_TEXT`；account＝`openTerminal(…, { unset: vars })`；未指定＝argv 與改動前逐字相同（各平台的指令見 agents-account.md「外部終端」）。
  - `runBackground`：用 `pickRunner` 退路之後真正執行的 `p.agent`；未指定＝不加 `env`（runner 的 spawn 選項與改動前相同）；有計畫＝先 `ensureShellPath()` 再 `o.env = applyAuthEnv(process.env, plan)`，三個 runner 只在有 `env` 時才放進 `spawnOpts`；回覆文字、結構化結果（`data`）、進度事件（`onEvent`）與錯誤訊息經 `maskSecrets`／`maskDeep`（PTY 的輸出不遮：那是使用者自己的終端）；未就緒＝拋同一句（job `error`）。
  - 測試連線（Claude `/api/account/test`、codex／gemini `/api/agents/:id/account/test`）也套同一份計畫；帳號狀態、登入、登出一律拿掉憑證變數。路由細節見 agents-account.md。
  - **對話裡再跑 claude**（CC-126，`agents/claude/childauth.js`）：Claude Code 會把 `CLAUDE_CODE_OAUTH_TOKEN` 從它開的所有子行程（Bash／PowerShell 工具、hook）環境刪掉，子行程的 `claude` 只剩 `/login` 那份，過期就要求 `claude auth login`。claude 選定 token／key 時，`withAuth` 多帶 `cfg.childAuth`（adapter `childAuth.order(se)`：選定的先、另一種有存紀錄的接後），`TermManager.start` 再經 `childAuth.env` 讓 PTY 環境多兩樣**非金鑰**的東西：PATH 最前面的轉接資料夾 `cc-client/bin`（`claude`＋Windows 的 `claude.cmd`，內容只有執行檔路徑，指向 `childauth-run.mjs`）與 `CC_WB_CLAUDE_AUTH`（嘗試順序）。轉接程式照順序讀憑證庫、第一個讀到的只放進真的 claude 的環境；子行程環境本來就有憑證變數＝不動；都讀不到＝原樣執行（退回 `/login`）。未指定＝不裝轉接（零差異）；選 account＝不裝，但 `withAuth` 照樣帶空順序，讓 `childAuth.env` 拿掉繼承來的 `CC_WB_CLAUDE_AUTH`（工作台分頁裡再開的工作台，CC-128）。測試：`claude-childauth.test.js`。已知限制：經 `claude.cmd`（cmd.exe／PowerShell）傳的參數照 cmd 規則解析（`%VAR%` 會展開、參數裡不能有換行），長提示請走 stdin。
- 不接（不屬於 R17 的啟動點）：`fetchModels`（`claude` 的模型清單）、`claude plugin …`、`claude --version`——照舊繼承環境。
- **codex／gemini**：`auth` 宣告在各自的 `index.js`（vars、methods、imports；與 spec R17 的表同一份，`agent-auth.test.js` 守）。啟動點本來就三家共用；codex 的 key 兩個變數（`OPENAI_API_KEY`、`CODEX_API_KEY`）帶同一把（Q13c 證實後縮成一個）。

## 待實測（Q16a～c：Claude 的登入方式；這台不能跑真的 claude）

- (a) 選定 API key 時第一次會不會跳「use this API key?」（回答記在 `~/.claude.json`，工作台不代寫）；(b) 選定長效 token 而 `/login` 也登著時 `/status` 顯示哪一種；(c) 選定 /login 時拿掉環境的 `ANTHROPIC_API_KEY` 後確實走訂閱帳號。登出（Q16d）與外部終端（Q16e）見 agents-account.md。

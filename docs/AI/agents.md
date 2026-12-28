# 多代理（Agent adapter）— AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改／擴充 agent 這一層。上限 150 行。
> 入口文件：registry 與 adapter 形狀、啟動、指令偵測、閘控、設定、徽章、新增 agent、測試。其他主題各一份：存檔與綁定 [agents-session.md](agents-session.md)；按鍵、注入、動作目錄 [agents-tui.md](agents-tui.md)；啟用規則、預設 agent、claude 可關 [agents-enable.md](agents-enable.md)；背景工作 runner [agents-runner.md](agents-runner.md)；登入方式與系統憑證庫 [agents-auth.md](agents-auth.md)；帳號區（三家的狀態、登入、外部終端）[agents-account.md](agents-account.md)；設定 → Agent 頁與設定頁的慢查詢 [agents-page.md](agents-page.md)。出處票號寫在括號裡（例 `（#81）`）。

## 範圍

- 涵蓋：`v2/core/agents/`（`index.js` registry、`gate.js`、`detect.js`、`launchable.js`、`fsread.js`、`claude/`、`codex/`、`gemini/` 的 `index.js`／`launch.js`）、`v2/core/shellpath.js`、`v2/core/pty.js` 的 `TermManager.start`／`_unavailable`、`v2/core/plugins.js` 的 `agents` 欄位與閘門、`v2/core/settings.js` 的 `defaultAgent`／`agents`、`v2/server/routes/agents.js`、`v2/server/index.js` 的 `resolveStart`、`v2/server/routes/misc.js` 的 `/api/settings`／`/api/external`、前端 `v2/web/js/agents-map.js`（純邏輯）、`agentbadge.js`、`store.js` 的 agent 段落、`ui/newconv.js`
- Spec：`docs/specs/T-002_多代理分頁.md`（需求 R、AC、決策 D、附錄 A3 按鍵對照，這裡不重複）；GitHub #74
- 相關人類文件：無

## 設計決策

- 前端沒有 bundler、不 import adapter（D4）：可序列化的部分由伺服器下發——`caps`／`label`／`efforts`／`badge`／`runner`（supports）／`auth`（只有分段的 id、label、short）經 `GET /api/agents`（`agentInfo` 逐欄挑），TuiProfile 經 `termInfo`。路徑（`home`、`bin`、存檔位置）與憑證變數名一律不送前端與遠端。
- 依賴方向只有「其他模組 → agents」。`agents/` 底下不可 import `conversations.js`／`plugins.js`／`knowledge.js`／`actions.js`／`pty.js`／`core/claude.js`（它們反過來 import agents，會成環）；`core/claude.js` 反過來 re-export `pickClaudeBin`、用 `claudeBin`。
- claude 專屬（c 類）功能的程式留在原檔（D13），只由宣告處（manifest／動作的 `agents`、`FEATURES`、caps、catalog、tui）決定適用哪些 agent；claude 關掉時再加一道「claude 是否啟用」（`declOn`，見 agents-enable.md）。必須用 claude 的東西時一律寫死 `agents.get('claude')`（`bin()`、`home`、`store.withResumableCopy`），不寫 `agents.get(id).home`。
- 背景工作（附錄 B1 的 10 項＋T-031 的盤點，共 11 項）不經 `launch`：一律 `core/bgjobs.js` 的 `runBackground` → 有效背景 agent 的 `runner`（claude／codex／gemini 都有），見 agents-runner.md。
- 模型清單（#130，改寫 D10）：claude 照舊 `/api/models`＝`core/claude.js` 的 `fetchModels`（SDK initialize，前端 `S.models`；開新視窗與打開新對話框時在背景問一次，claude 沒更新就回快取，見 [agents-page.md](agents-page.md)）；其他 agent 是 adapter 的選填成員 `models({ bin, env, signal, timeout })`→`[{ value, name, desc, efforts }]`，經 `GET /api/agents/models?id=`（前端 `S.agentModels[id]`、`loadAgentModels`）。目前只有 codex 有（`codex/models.js`：先讀 `$CODEX_HOME/models_cache.json`，沒有或壞掉才跑 `codex debug models`，只取 `visibility:'list'`、依 `priority`；失敗一律 `[]`）；gemini 沒有清單來源＝不給這個成員。路由對沒啟用的 agent 回空清單、不讀它的家也不跑指令；不看 `x-cc-agent`。兩個下拉（新對話框、Agent 頁「對話模型」）都經 `agents-map.js` 的 `modelOptions(id, S)`：非 claude 一律補 `'default'`（CLI 預設）在最前（claude 照舊不補），前端拿到非空清單就留著、refresh 才重問，清單外的名稱照舊在「進階」自由輸入。claude 沒併進 `models()`：它的清單要 spawn claude、有 refresh 與內建後備，介面不同。每個模型的 `efforts` 已下發，思考強度還沒依模型收斂。
- 右上模型選單（`app.js` 的 `renderModelSel`，手機頂列「更多」的第二層選單讀同一個 `<select>`）：給 `/model <ID>` 收參數的 agent（`modelsel-map.js` 的 `MODEL_MENU_AGENTS`／`modelMenuOn`，#129）：claude 與 codex；gemini 的 `/model` 只開互動選單、沒有清單來源，不顯示。codex 0.171 實測 `/model <slug>` 直接換、只限這個 session（不寫 `config.toml`），不認得的回 `Model '…' is unavailable`；codex 分頁的選單由 `agentModelMenu` 組（清單＝`S.agentModels.codex`，`renderModelSel` 沒有就 `loadAgentModels`、回來發 `agent-models` 再畫）：全列、不分層、不列 `default`，目前是 `default`／還沒紀錄＝一行 disabled 的「CLI 預設」，對不到＝disabled 的「不在清單」，清單還沒回來＝目前的值當一般選項。claude 分頁的內容由 `modelMenu` 決定：alias（value 不含版號）在上、設定 `modelShown` 勾選的固定 ID 收進 `<optgroup>`「其他版本」（#127，`null`＝只顯示 alias；過時一律以 claude 回報的清單為準）、目前對話的模型不管有沒有勾都列；對不到清單＝一行 disabled 的「目前：X（不在清單）」並選中（#128，選不到、不會送 `/model X`）。

## registry 與 adapter

```
agents/index.js       LEGACY_AGENT='claude'；ADAPTERS=[claude, codex, gemini]（順序＝清單合併、設定頁、defaultAgentOf 的「第一個啟用的」、pickRunner 的退路）
                      get(id)→adapter|null（沒有預設參數）；has(id)；list()→副本；register(a)→取消註冊的函式（只給測試）
                      isEnabled(se,id)／enabledIds(se)／defaultAgentOf(se)／settleAgentSwitch(before,after)（啟用規則，見 agents-enable.md）
agents/<id>/index.js  export default 凍結物件 { id, label, caps, launch, requires?, efforts?, badge?, store?, tui?, catalog?, runner?, auth?, account?, models?, live?, bin?, binReady?, home? }
```

- 載入時 `checkShape`（#90）：`id`（`AGENT_ID_RE`）、`caps`（物件）、`launch`（函式）必填；`OPTIONAL`（`store`／`tui`／`catalog`／`badge`／`home`／`runner`／`auth`／`live`）有給就要是物件；id 重複也拋。`account` 不在 `OPTIONAL`、不檢查形狀（只有 codex／gemini 有，路由自己判斷）；`models`（函式，只有 codex）同樣不檢查，路由看 `typeof ad.models === 'function'`。不合格在載入當下就炸。
- 呼叫端對選填成員一律保守（`ad?.store`、`ad?.caps?.skillsDir`、`ad?.catalog?.defaultPins`、`ad.tui ?? null`、`a.runner?.supports`）；缺 store／tui／catalog 的 adapter 下清單、`/api/actions`、`/api/agents` 照常（`agent-compat.test.js`）。
- `register()` 晚註冊的不會補：`actions.js` 的 `CATALOG_ACTIONS` 在載入時取、存檔監看在 `start()` 時 sync。測試要在 `start()` 前註冊，且設定裡 `enabled:true` 才會被掃描。
- 不認得的 id：`get()` 回 null，呼叫端報可讀的錯（「未知的 agent：x」）。

| 成員 | 意義 | claude | codex | gemini |
|---|---|---|---|---|
| `requires` | `{ cmd, env, minVersion }`：有就要過指令偵測 | 無（找指令在 `claude/launch.js`；首次偵測與設定頁經 `binReady`） | `CC_CODEX_BIN`、0.170.0 | `CC_GEMINI_BIN`、0.68.0 |
| `efforts` | 思考強度選項；不在清單的值 `launch` 不帶 | 無（前端用 claude 那份） | low～ultra | 無 |
| `bin()`／`binReady()` | `CC_CLAUDE_BIN` → `which`／`where` → Windows 只有 npm shim 時改指 `claude.exe`；PATH 補好後才快取。要 spawn 的用 async 的 `binReady()`（先等 PATH，見「補 PATH」） | ✓ | — | — |
| `home` | claude 的家：`root`／`projects`／`handoff`／`techKb`／`notes`／`skills`／`settings`／`sessions`（值＝`paths.js` 常數或 `CLAUDE_HOME` 底下的路徑，#89；`sessions`＝執行中行程的 `<pid>.json`，#143） | ✓ | — | — |
| `live` | 即時狀態 `{ by?, watch, parse? }`：server 只用 `watch({ onChange })` 與 `by`（終端上拿哪一欄當 key，預設 `'pid'`）。claude＝`{ parse, watch }`（`claude/live.js`，見下方「live」）；codex＝`{ by:'sessionId', watch }`（`codex/live.js`，livestatus.md「codex」） | ✓（#143） | ✓ | — |
| `runner` | 背景工作 `{ supports, run }`（agents-runner.md） | ✓（#113） | ✓（#118） | ✓（#119） |
| `auth` | 登入方式 `{ vars, methods, imports }`（agents-auth.md；合法 id 另列在 `settings.js` 的 `AUTH_METHODS`） | ✓（#121） | ✓ | ✓ |
| `account` | 帳號區的 CLI 操作 `{ status, login, logout?, noLogout?, test }`（agents-account.md） | —（走 `core/account.js`） | ✓（#122） | ✓（#122） |

- `paths.js` 的 claude 家常數（`PROJECTS_DIR`、`HANDOFF_DIR`、`TECH_KB_DIR`、`NOTES_DIR`、`SKILLS_DIR`…）**只有 `agents/claude/` 可以 import**（`claude-home.test.js` 讀碼守）；新的 claude 專屬功能要路徑就加一個 `home` 鍵。工作台資料根 `DATA_DIR`（`cc-client/`）與 `CLAUDE_HOME` 分開，值都是 `CC_HOME || ~/.claude`。
- 刻意不經 `home`：`quota.js`／`ctxwin.js` 的 `CLAUDE_CONFIG_DIR || ~/.claude`（跟著使用者環境，語意與 `CC_HOME` 不同）、`shellpath.js` 的 `~/.claude/local`、插件 hook 腳本。

### caps（只放布林／枚舉：會送到前端與遠端）

| 欄位 | claude | codex | gemini | 誰讀 |
|---|---|---|---|---|
| `preassignSessionId` | true | false | true | `TermManager.start`：true 先 `randomUUID()`；false 以 `sessionId:null` 開、等綁定 |
| `sessionFileOn` | `'spawn'` | `'firstMessage'` | `'firstMessage'` | `pty.js` 選重綁路徑（見 agents-session.md） |
| `contextWindow` | `'relay'` | `'rollout'` | `'none'` | 只是宣告，沒有程式讀這欄：實際行為看 `store.usage()` 回什麼（帶 `contextWindow`＝rollout 分母；`null`＝卡片不出現；其他走 relay 記錄） |
| `model`／`effort` | true／true | true／true | true／false | 新對話框與設定 → Agent 顯示哪些欄位 |
| `lifecycle.archive` | true | false | false | `lifecycleOk`、`canLifecycle`、`/clear` 自動歸檔 |
| `skillsDir` | true | false | false | `allActions` 列不列 Skills |
| `store.mayVanish` | false | false | true | `scanAll`、資訊欄 `noRecordText` |

## `launch(opts) → { bin, args, env }`（同步、不 spawn、不讀憑證庫）

- 參數 `mode`（`'new'`｜`'resume'`，其他拋錯）、`sessionId`、`cwd`（**已解好**：不存在時退回家目錄是 `TermManager` 的事——node-pty 對不存在的 cwd 會在 worker 拋錯讓 App 崩）、`model`／`effort`（`null`＝不帶）、`prefill`、`target`（`'pty'`｜`'external'`）、`bin`（有 `requires` 的 agent 必填，同步函式不能自己偵測；沒有就拋「找不到 … 指令」）。
- argv：claude `[-r id | --session-id id] [--model m] [--effort e] [--settings <statusline relay>] [prefill]`；codex `[resume id] | [-m m] [-c model_reasoning_effort=e]` ＋ `[prefill]`；gemini `[--resume id | --session-id id] [-m m] [-i prefill]`。resume 一律忽略 model／effort。gemini 的第一句用 `-i`：positional 在 gemini 是非互動的一次性執行（未在真 gemini 驗過）。
- external（沒有 PTY，`POST /api/external` → `reveal.openTerminal(cwd, () => launch({…, target:'external'}), { unset })`）：只有 Windows 與 macOS 會開（細節與測試環境的規則見 agents-account.md「外部終端」）。resume＝`-r id`／`resume id`／`--resume id`，新對話＝`[]`（claude 沒有 `--session-id`、沒有 relay——現況如此，不要順手補）。外部終端的細節在 agents-account.md「外部終端」。
- env：claude＝`interactiveEnv()`（去掉上層 claude session 的 `PARENT_SESSION_VARS`，漏了互動式 claude 不寫 jsonl）＋ `compactEnv(autoCompactAt)`（CC-74：設定 `agents.claude.autoCompactAt` 是「上下文到多少就自動壓縮」，換成 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`＝觸發點＋33000，因為 claude 2.1.294 的觸發點＝視窗 − min(最大輸出, 20000) − 13000、視窗最小 100000；0＝不帶。server 的 `prepared()` 對新對話與 resume 都帶，external 不帶；claude 改了這個換算時改 `COMPACT_HEADROOM`）；codex／gemini＝`process.env` 原樣（工作台不設 `CODEX_HOME`／`GEMINI_CLI_HOME`、不給 gemini 掛 hook）。`TermManager` 再疊 `opts.env(termId)`（一次問完的 `CC_WB_ASK`）。選定了登入方式時，啟動點另外套 `applyAuthEnv`（`core/agents/auth.js`；未指定＝env 不動），見 agents-auth.md「登入方式」。
- statusline relay（`ctxwin.relayArgs`）只在 claude 的 launch 裡，拋錯就不帶。任何 `new TermManager` 開 claude 都會掛 relay：單元測試要把 `HOME`／`USERPROFILE` 指到拋棄式目錄並刪掉 `CLAUDE_CONFIG_DIR`。
- 零差異基準 `claude-launch.snap.json`（真 server＋假 PTY 記 `(bin, args, env 差異)`）；刻意改 claude 啟動行為才 `CC_SNAPSHOT_UPDATE=1 node --test v2/test/claude-launch.test.js` 重錄並在 commit 說明。

### live（#143，`claude/live.js`）

- 來源 `home.sessions/<pid>.json`（無官方文件，claude 2.1.x 實測；`/exit` 即刪）。`parse(text, { pid, startedAt })`：`undefined`＝解析不了（寫到一半，沿用上一次）、`null`＝追蹤的 pid 不是正整數、檔裡 pid 不完全相等／缺、`startedAt` 早於追蹤值 10 秒以上或缺（pid 重用、殘檔）、不是物件；否則凍結的 `{ pid, sessionId, cwd, startedAt, name, nameSource, status, raw }`——`status` 只收 `idle/busy/waiting`（`shell` 等→`null`，`raw` 留原字串），其他欄位（socket 路徑、`updatedAt`…）不輸出。
- `watch(opts)`＝`createLiveWatch({ dir: home.sessions, ...opts })` → `track(pid, { startedAt })`／`untrack`／`start`／`stop`／`get`；`onChange(pid, v|null)` 只在輸出變了才發。`fs.watch` 目錄＋`pollMs`（2 秒）stat 輪詢退路；目錄不存在不建立、輪詢每次重試 watch；watcher `error` 只關掉、不崩；ENOENT→`null`，其他讀檔錯誤（EBUSY）沿用；每次讀檔帶序號，晚回來的舊結果、`untrack`／`stop` 後回來的都丟掉；輪詢遇到進行中的讀檔就跳過那一輪；`stop()` 與重新 `track` 同一個 pid 時，原本有值的發 `onChange(null)`（`untrack` 不發），`stop()` 後 `get` 一律 `null`；watcher 與 interval 都 `unref`。可注入 `read`／`stat`／`watch`／`timers`（`claude-live.test.js`）。**`<pid>.<hash>.key` 是機密，絕不讀**：只用追蹤中的 pid 組 `<pid>.json`，不列目錄，watch 的檔名只拿 `^\d+\.json$` 挑 pid。建立 watch 不碰檔案、`start()` 才讀：claude 停用時呼叫端不要 `start`。server 接線（pid 對應、`setLive` 四欄、WS `live` 事件、與 `storeWatch.sync` 同開關）見 [livestatus.md](livestatus.md)（#145）。

## 指令偵測與「開哪個 agent」

- `detect.js`（有 `requires` 的 adapter；claude 只在 `probe`／`peek`／`locate`，見 agents-enable.md「首次啟動」）：來源 `process.env[requires.env]` > `settings.agents[id].bin`（一律經 `launchable.js` 的 `binSetting`）> PATH 上全部（`which -a`／`where`，realpath 去重）。**設了 env 就不掃 PATH**——測試與自檢靠它保證不執行使用者的真指令。
- 每個候選 `execFile(<bin>, ['--version'])`（5 秒逾時、關 stdin）；Windows 的 `.cmd`／`.bat` 交給 `cmd.exe /d /c`，路徑含 cmd 特殊字元就不執行、回 `broken`。結果 `{ ok, reason:'ok'|'missing'|'old'|'broken', bin, version, source, candidates, message, hint }`，`candidates[]` 帶 `onPath`（設定頁判斷自訂路徑），`message` 含 PATH 上其他同名指令與版本、`hint`＝合格的另一支（設定頁「改用」）。
- 快取 key＝`[env 值, 設定的 bin]`：`check()` 同 key 回快取、`refresh:true` 重跑；`peek()` 只讀快取；`locate()` 只列路徑不執行。伺服器啟動時只查**已啟用**的；設定頁重新檢查／啟用／改路徑走 `POST /api/agents/detect`；開分頁只用快取（快取說可用但檔案已不在才重查一次）。
- `GET /api/agents/detect?id=` → `{ ok, agent, required, enabled, min, result, found, notice }`：沒啟用時 `result` 只給快取；`result` 是 null 時 `found`＝`locate()`（只列路徑、不執行），`notice`（store 的選用成員）只對已啟用的呼叫。遠端可讀與重查；設定 `bin`、`authMethod` 只限本機（遠端 patch 帶這兩個鍵 → 403）。
- `pickAgent(requested, se)`：明確選的要已註冊且啟用（claude 也要，#112）否則拋可讀的錯，**不偷偷改開別的**；沒選＝`defaultAgentOf(se)`，`null` 拋 `NO_AGENT_TEXT`。`resumeAgent(conv, se)`：記錄的 agent（缺＝`LEGACY_AGENT`）沒啟用拋「<label> 未啟用」。
- `launchable(id, se)` → `{ agent }`｜`{ agent, bin }`｜`{ agent, unavailable }`（只管能不能 spawn，不看啟用）。`resolveStart`：resume 用 `resumeAgent`（沿 `store.follow` 走到最新、`resumable === false` 拋 `RESUME_EMPTY`）；新對話用 `pickAgent(m.agent, se)`，model／effort 預設取 `se.agents[id]`。之後 `withAuth` 組登入方式的計畫（agents-auth.md）。
- **只啟用 claude 時的零差異守門**（改這一層後要再驗）：新對話框沒有 agent 選單、WS `start` 不帶 `agent`、`.nc-opts` 的 outerHTML 與改動前逐字相同；`plugins.list()` 只在 `agents` 是非空陣列時才放這個鍵（`/api/plugins` 回應不變）；`badgeFor` 回 null、`preloadTargets` 是 `[]`。
- `sessionId:null`（綁定前的 codex 分頁）的其他保護：`saveWinTabs` 經 `winmode-map` 只收合法 UUID、拖出分頁要有 `sessionId`。
- 偵測不過：`TermManager._unavailable` 不 spawn，開 `alive:false` 的分頁、紅字原因、標題「<label> 無法啟動」；`/api/external` 回 `{ ok:false, unavailable:true, error }`。選定的登入方式未就緒也走這條（多 `authBlocked`）。

## 閘控（a／b／c，R5／D13）

- `agents` 欄位可出現在 manifest、`APP_ACTIONS`、自訂動作（`normalizeAction`）。值＝id 陣列；**沒寫／不是陣列／空陣列＝全部**。`agentFits` 只看 `includes`、不查 registry（前後端各一份，`gate.js`／`agents-map.js`，`agent-gate.test.js` 逐格比）；實際閘門是 `declOn`＝`agentFits`＋「清單上至少一個已啟用」（agents-enable.md「claude 關掉時」）。
- 「目前分頁 agent」經 header **`x-cc-agent`**：前端 `api.js` 的 `req` 帶 `store.curAgent()`（分頁的 agent → `defaultAgentOf`；零啟用＝不帶）；單一請求改報用 `{ agent }`，`agent:null`＝不帶；上傳與 WS 不帶。伺服器 `agentOf(req)` 只認 `AGENT_ID_RE`（排除 `Object.prototype` 上的名稱），沒帶＝`null`。**是能力閘門、不是安全邊界**。
- `apiGate` 掛在 `server/index.js` 的 token 檢查之後、所有路由之前；遠端入口走同一個 `app`，所以遠端的 header 走同一條閘門。
- 回應形狀一律 `{ ok:false, unsupported:true, error }`（`unsupported(name, agent)`、`declGate`、`bgUnsupported`）；前端照舊把 `ok:false` 當讀取失敗而不顯示。閘門位置：

| 入口 | 怎麼判 |
|---|---|
| 插件 API（manifest 的 `api`） | `apiGate`：先看開關（關著回原本的 `{ off:true }`）→ 再 `declGate(manifest, agentOf(req), se)` |
| 插件路由但不在 manifest `api` | `plugins.agentGate(id, agent, se)`（`/api/issues*`） |
| 帶對話 id 的插件 API | `plugins.convGate(id, conv, se)`：以**那筆對話的 agent** 為準（notes、`/harvest`——header 是作用中分頁，不能拿來放行 fork 別家存檔） |
| 不屬於插件的 c 類 | `gate.js` 的 `FEATURES`（`account`、`marketplace`）＋路由前 `featureGate(id, getSettings)`；前端 `featureOn(id)` |
| 背景工作（11 項） | `pickRunner` 為 `null` → `bgUnsupported()`（agents-runner.md） |
| 歸檔／還原／刪除 | `lifecycleOk(c)`，在關分頁之前回 |

- `activeOn(se, m, agent)` 省略 agent＝不看 header（仍看「至少一個已啟用」）；**設定頁的插件開關與意見回報的環境清單刻意不傳 agent**（插件本身的開關不能因為在 codex 分頁就顯示成關）。
- 前端（`store.js`）：`pluginOn(id, agent)`＝`pluginSwitch(id)`＋manifest；`pluginFitsAgent`（只看 manifest，給看資料有沒有的卡片：接續、目錄待辦）；`featureOn`；`agentCan(cap)`（`true` 或非 `'none'` 字串才算）；`canLifecycle(c)`（看那筆對話的 agent）；`bgOk(id)`（背景工作入口）。一列一個對話的地方（側欄）傳 `c.agent`。bus `agent` → `loadActions()`＋`applyPlugins()`＋`loadIssues()`，`ui/quota.js` 自己重查。
- 分類（附錄 A3）：quota、handoff、knowledge＝manifest `["claude"]`（`agent-gate.test.js` 的 `CLAUDE_ONLY` 白名單守）；notes（相關筆記）宣告三家 `["claude","codex","gemini"]`（`DECLARED` 守；解析靠各家 store 的 `noteTouches`，路由另擋「對話的 agent 沒啟用」，見 agents-session.md）；帳號、marketplace 插件安裝＝`FEATURES`；歸檔類＝`caps.lifecycle.archive`；advisor、Ctrl+S、Ctrl+Enter、Skills＝catalog／tui／`skillsDir`；relay＝claude launch 內部；其餘插件（devflow、tabcolor、remote、feedback、grill、spec、vibe、themes）與 🧠 卡片不標（背景工作由 runner 判斷）。
- 動作的歸屬：動作自己有 `agents` 鍵就以它為準，沒有才繼承插件 manifest（#92；插件開關仍先判）。`b-resume-handoff` 寫 `agents:[]`（所有 agent，不繼承 handoff）、`b-review`（`/code-review`）寫 `['claude']`。
- **`tabcolor` 不可標成 claude 專屬**：它同時閘控色塊與 `convColor()`，標了 codex 的顏色會整個消失（`convmeta.test.js` 守）。

## 設定與遷移（`core/settings.js`）

- `defaultAgent`／`backgroundAgent`（只驗形狀）＋`agents[id] = { model, effort, enabled, toolModel, fastModel, bin?, authMethod?, creds? }`：`AGENT_DEFAULTS` claude `opus`／`medium`／啟用／`sonnet`／`haiku`；codex、gemini 全 `default`、**關閉**；表外的合法 id 保留（最多 20 個）。`bin` 只收絕對路徑；`model` 過 `MODEL_RE`（會進 argv）；claude 的 effort 只收 `EFFORTS`，其他只驗形狀。`authMethod` 沒有預設（鍵不存在＝未指定）、`creds` 只由 `keystore.js` 寫（agents-auth.md）。查表一律 `Object.hasOwn`。
- 遷移在 `normalizeSettings`：claude 的 model／effort／toolModel 逐欄位取「`agents.claude` → 舊鍵 `newConvModel`／`newConvEffort`／`toolModel` → 預設」，冪等；`migrateV1` 直接寫 `agents.claude`。
- **舊鍵鏡射（#90）**：舊版 App 可能讀寫同一份檔。`Store` 第三參數只作用在落檔：`withLegacySettings` 寫回 `newConvModel`／`newConvEffort`／`toolModel`，`withLegacyState` 寫回 `pins`＝`pinsByAgent.claude`（沒存過寫 `null`）。記憶體與 API 都沒有舊鍵；舊版存檔會丟掉新鍵，新版下次讀檔從舊鍵還原（codex／gemini 的設定會遺失）。之後搬別的鍵照同一招。
- 寫入一律 `applySettingsPatch`：`agents` 逐 id、逐欄位合併，`null`＝清掉那欄，patch 裡的 `creds` 丟掉。不變式（最後一個啟用、指標移轉）在 `settleAgentSwitch`（agents-enable.md）。改到 `agents` 時 `/api/settings` 呼叫 `storeWatch.sync()`＋`convChanged()`；改到 adapter 的 `live.setting` 鍵（`codexLive`）時只呼叫 `storeWatch.sync()`（livestatus.md）。

## 徽章（R6）

- adapter `badge: { icon, color, label }`（`label` 與 adapter 的 `label` 相同，測試守）。`icon` 要在 `tools/icons.mjs` 的 `NAMES`（否則 `icon()` 靜靜退回 `puzzle`，`agent-badge.test.js` 擋），`color` 只收 `#RRGGBB`（會進 style）。
- `badgeFor(info, settings, agent)`：**唯一啟用的 agent 就是這一列的 agent → `null`**（#92 使用者裁定），所以只用 claude 時 DOM 與改動前逐字相同、停用 codex 後還開著的 codex 分頁照樣有徽章；不認得、沒宣告、顏色不合格也是 `null`。誰的 agent：分頁 `tab.agent`、側欄 `c.agent`、資訊欄 `t.agent || c?.agent`。設定 → Agent 頁直接讀 `info.list[].badge`、不經 `badgeFor`。
- `agentBadge(agent)` → `span.abadge`（`title`／`aria-label`＝label、`--agent-color`）；顏色是 D6 的例外，不借 `--tab-color`／`--conv-color`（`/color` 色條照常並存）。分頁與資訊欄只在 `badgesKey()`（`agentbadge.js`，包 `agents-map.js` 的純函式 `badgeKey`＝啟用集合）變了才由 `app.js` 補重畫。畫不了 SVG 的地方（結束訊息 `exitNotice`、toast）用 `agentLabel`。

## 新增一個 agent 要動哪些地方

1. `v2/core/agents/<id>/`：`index.js`（`id`、`label`、`caps`、`requires`、`efforts?`、`badge`）、`launch.js`、`store.js`、`tui.js`、`catalog.js`；加進 `agents/index.js` 的 `ADAPTERS`。讀家目錄的 env（如 `CODEX_HOME`）每次呼叫才讀。
2. `settings.js` 的 `AGENT_DEFAULTS` 加一筆（`enabled:false`）。
3. 徽章圖示加進 `tools/icons.mjs` 的 `NAMES`，重產 `v2/web/icons.svg`。
4. store 照 agents-session.md 的契約寫，**只讀不寫**、`lifecycle.archive:false`、不給 `rename`；TuiProfile 與目錄照 agents-tui.md，目錄 id 用自己的前綴（claude `b-*`、codex `x-*`、gemini `g-*`）。
5. 選用：背景工作 `runner`（agents-runner.md「新增一個 runner」）、登入方式 `auth`＋`settings.js` 的 `AUTH_METHODS`（agents-auth.md）、帳號區 `account`（agents-account.md）、安裝指令 `installCmds`／`upgradeCmds`＋`tools/install.ps1` 的 `$Agents`（agents-page.md）、首次啟動偵測自動涵蓋有 `requires` 的。
6. 如果它也支援某個 claude 專屬功能：改那個 manifest／`FEATURES` 的 `agents`，並更新 `agent-gate.test.js` 的白名單。
7. 假 CLI `v2/test/fake-<id>.cjs`（git 保留 +x）＋測試檔，加在 `package.json` 的 `test` 清單最後。新對話框、設定 → Agent、`/api/agents` 都由資料驅動，不用改。

## 測試與假 CLI

- 測試：`agents.test.js`、`agent-compat.test.js`（形狀、缺選填、舊鍵鏡射、原型鍵、store 拋錯）、`agent-gate.test.js`、`agent-settings.test.js`、`agent-badge.test.js`、`agent-readonly.test.js`、`claude-launch.test.js`、`claude-home.test.js`、`claude-live.test.js`、`codex-agent.test.js`、`gemini-agent.test.js`；其他主題的測試列在各自的文件。
- 假指令一律**絕對路徑**（相對路徑會在對話 cwd 下找不到、分頁直接結束）：`CC_CLAUDE_BIN=<repo>/v2/test/fake-claude-tui.cjs`、`CC_CODEX_BIN=<repo>/v2/test/fake-codex.cjs`＋拋棄式 `CODEX_HOME`、`CC_GEMINI_BIN=<repo>/v2/test/fake-gemini.cjs`＋拋棄式 `GEMINI_CLI_HOME`（它是 `.gemini` 的**上一層**）、憑證庫 `CC_KEYSTORE_BIN=<repo>/v2/test/fake-keystore.cjs`＋`FAKE_KEYSTORE_DIR`。模擬規則與 `FAKE_*` 變數在各檔檔頭。
- 任何會打開「設定 → Agent」或啟用 codex／gemini 的自檢都要帶對應的 `CC_*_BIN`，否則會對使用者機器跑 `which -a`（啟用時還有 `--version`）。
- **Electron 自檢不改 `HOME`**（macOS 會跳 Keychain 對話框）；隔離只靠 `CC_HOME`／`CODEX_HOME`／`GEMINI_CLI_HOME`。node 單元測試可以把 `HOME` 指到拋棄式目錄。**任何驗證都不開真的終端、不跑真的 `claude`／`codex`／`gemini` 登入**（macOS 的外部終端在 `CC_HOME`／`CC_BOOT_TEST` 下 fail-closed；Windows 的 `wt.exe` 分支沒有，驗證一律注入 `run`；見 agents-account.md「外部終端」）。
- 會起伺服器的 node 測試：開頭設 `CC_NO_FIRST_RUN=1`（否則拋棄式 `CC_HOME` 被當成全新安裝去偵測，見 agents-enable.md）＋`CC_NO_UPDATE_CHECK=1`；會開終端的再加 `CC_CLAUDE_BIN`＝拋棄式資料夾底下**不存在**的路徑＋`CC_NO_SHELL_PATH=1`（termshare.test 的作法）。不設 `CC_NO_SHELL_PATH` 的話啟動就在背景跑使用者的 login shell，第一次 `start` 要等它；也**不要**指向 `fake-claude-tui.cjs`——它不回 `claude plugin list` 等子指令，要等 20 秒逾時。要測這些查詢用 `fake-claude-cli.cjs`（`FAKE_CLI_MODE=hang|reply`、`FAKE_CLI_LOG` 數份數、`FAKE_CLI_CHILD` 驗整組終止；`cliquery.test.js`）。測試計時一律等條件成立、不靠固定 sleep（#93）。
- `POST /api/settings` 對不相干的存檔不跑 agent 偵測、不重建監看：`storeWatch.sync()` 只在 patch 有 `agents` 鍵（或即時狀態的開關 `codexLive`）時跑（`fs.watch` 出錯後靠下一次存 `agents` 設定復原），`agents-store.test.js` 的「不相干的設定存檔…（#93）」守著。
- 自檢作法：`node v2/test/fixtures.js <空資料夾>` 後在它的 `v2-settings.json` 加 `agents.<id>.enabled=true`、拋棄式家目錄放一份存檔；腳本（`CC_BOOT_SHOT_SCRIPT`）的 `js` 步驟用 `import('/js/tabs.js')` 的 `startConversation({ cwd, agent })`／`openConversation` 開非 claude 分頁，`FAKE_*_LOG` 比對送進 PTY 的位元組。「只啟用 claude 時零差異」用 `git archive <改動前 commit>` 解到暫存資料夾（連 `node_modules`）跑同一份腳本，比對 DOM（`#tabs`、`#convlist`、`#inspector`、`#actionbar` 的 outerHTML）。

## 補 PATH（非同步，#97、#109）

- `shellpath.js`：`createShellPath()`（可注入 env／run／timeoutMs）＋共用一份的 `ensureShellPath()`（回 promise、行程內只跑一次、永不 reject）／`shellPathSettled()`／`stopShellPath()`。login shell 用 `spawn`（stdin 關掉、detached 自成行程群組，收掉時整組 SIGKILL；shell 結束後 stdout 被子行程佔著最多再等 200ms）；呼叫端最多等 5 秒，逾時記 log、用現有 PATH 繼續，shell 15 秒內晚到的結果照樣補上（之後收掉）。`settled()`＝PATH 已定案（逾時放棄等待不算）。開跑當下 PATH 先補固定清單，回來後重排成「原 PATH → login shell → 固定清單」；`CC_NO_SHELL_PATH=1` 只補固定清單。
- 伺服器 `start()` 一開頭就開跑（Electron 與 `cc web` 都經它）；WS `start` 先 await，同一個 `sessionId` 正在開時（`starting` map）後到的等它開好再接上同一個；`/api/external`、`detect.js`、`remote.execTailscale`、`update.gh()`、codex／gemini 的 runner、`routes/account.js`（codex／gemini 分支）找指令前、有登入方式計畫的 `runBackground` 各自 await。server 沒有「哪些路由會跑 claude」的清單：「等 PATH＋找 claude」只在 `claude/launch.js` 的 `claudeBinReady()`，claude runner（結構化版帶 `envVar:'SP_CLAUDE_BIN'`、不看 `CC_CLAUDE_BIN`）、模型清單、`plugins.js`、`account.js`、`feedback.js`、首次偵測經 adapter 的 `binReady()` 在 spawn 前 await，等完已取消就不 spawn；新的 spawn 點也呼叫它。同步的 `claudeBin()` 只剩 `launch()` 與 `account.openExternal` 的 Windows 分支；PATH 沒定案時找到的不快取。測試：`shellpath.test.js`、`shellpath-server.test.js`。

## 已知限制與實機項目

- 待實機（這台不能跑真 CLI）：gemini 換行 `\x1b\r`（退路 `keys.newline:'\n'`）；codex／gemini 的 `timing.submitGapMs:250` 夠不夠、gemini 包 bracketed paste 的指令會不會被執行（退路 `wrapInject:false`）；gemini `/clear` 是否在下一句前就寫新檔（是的話 `sessionFileOn` 改 `'spawn'`）；gemini `-i` 第一句；`GEMINI_CLI_HOME` 的語意（存檔在 `<它>/.gemini/` 還是 `<它>/`）；Windows 的 codex `.cmd` 偵測；徽章顏色觀感。runner、憑證庫、帳號區的待實測（Q11～Q16）列在各自的文件。
- `defaultAgent` 指到沒啟用的 agent 時 normalize 不擋，`defaultAgentOf` 退回下一順位。

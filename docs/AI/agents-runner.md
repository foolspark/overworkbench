# 多代理：背景工作 runner — AI Context

> 讀者：AI agent。目的：改背景工作（App 自己發起、不注入分頁的一次性 AI 呼叫）或新增一個 runner 前，不必重讀全部原始碼。上限 150 行。
> 入口文件是 [agents.md](agents.md)（registry、adapter 形狀）。出處票號寫在括號裡。

## 範圍

- 涵蓋：`v2/core/bgjobs.js`（`BG_JOBS`、`pickRunner`、`modelFor`、`runBackground`、`startBgJob`、`assertBgRunner`）、`v2/core/agents/claude/runner.js`（claude 的 runner）、`agents/<id>/index.js` 的 `runner` 成員、`v2/core/agents/codex/runner.js`（codex 的 runner，#118）、`v2/core/agents/gemini/runner.js`＋`agents/schema-prompt.js`（gemini 的 runner，#119）、`v2/core/agents/runchild.js`（三個 runner 共用的子行程骨架，#125）、`v2/core/bgsessions.js`（背景 session 黑名單）；呼叫點 `core/claude.js` `genTitle`、`features/knowledge/server/knowledge.js` `/enrich`、`core/feedback.js`、`core/vibe.js`、`core/visualize.js`、`core/aitheme.js`、`core/git.js` `reorganize`、`core/harvest.js`、`core/spec/flow/claude.js`（spec 的入口）、`features/grill/server/grill.js`、`core/triage.js` `runTriage`（T-031 盤點）；前端 `web/js/agents-map.js` 的 `bgPick`／`bgFits`／`bgAgents`／`bgGaps`、`store.js` 的 `bgOk`／`bgPick`；測試 `v2/test/bg-runner.test.js`＋`bg-runner.snap.json`、`v2/test/bg-jobs.test.js`、`v2/test/bg-pick.test.js`、`v2/test/codex-runner.test.js`（假 codex `fake-codex.cjs` 的 `exec` 模式）、`v2/test/gemini-runner.test.js`（假 gemini `fake-gemini.cjs` 的 `-p` 模式）、`v2/test/runchild.test.js`（骨架本身）、`v2/test/bg-utf8.test.js`、`v2/test/cost-view.test.js`（費用顯示）
- Spec：`docs/specs/T-002_多代理分頁.md` 的 R14、D21～D25、D27、附錄 B1、AC10.x、Q11（codex）、Q12（gemini）；GitHub #113（S12）、#116（S13）、#118（S15）、#119（S16）、#124、#125、#126
- 不在這裡：登入方式的環境注入（`authEnv`）見 [agents-auth.md](agents-auth.md)；設定頁「背景工作」段的版面見 [agents-page.md](agents-page.md)

## 形狀（D21）

```
core/bgjobs.js
  BG_JOBS[id] = { id, needs, tier, tools, claudeArgs, timeoutMs }   凍結；順序＝附錄 B1
  pickRunner(jobId, se, adapters?) → { agent, runner, from, note } | null（null＝unsupported）
  runBackground(jobId, opts, { runner, agent, settings, adapters }?) → runner.run({ ...opts, model, tools, timeoutMs, claudeArgs })
adapter.runner = { supports, run }（選用成員）
  supports = { text, web, repoWrite, claudeSession, readonly, stream, effort, schema:'native'|'prompt'|false, system:'flag'|'prompt' }
  run({ prompt, system?, cwd?, model?, effort?, schema?, tools?, stream?, onEvent?, signal?, timeoutMs?, claudeArgs? })
    → Promise<{ text, data?, cost?, turns?, ms?, sessionId? }>
```

- **唯一入口是 `runBackground`**：呼叫端不 import runner、不自己 spawn。runner 由 `pickRunner` 依當下設定挑（見下節）；第三個參數可注入 `runner`＋`agent`（直接用它，`agent` 只用來取模型設定，預設 `'claude'`）、`settings`、`adapters`（測試用）。
- `opts` 沒給的 `tools`、`timeoutMs` 用 `BG_JOBS` 的宣告；呼叫端給的優先（spec 每一步的 `tools` 與 `MINUTES[step]`）。
- `claudeArgs` 是 claude 的旗標**原樣當資料**（D21：從 `needs` 反推必然差幾個旗標，快照就驗不了）。要帶呼叫當下的值時寫成函式：`harvest` 的 `({ session, addDir }) => ['--resume', session, '--fork-session', '--add-dir=' + addDir, …]`；`session`／`addDir` 只用來組旗標，不往下傳。交出去的是複本。
- `needs`：第一個是類別（`text`／`web`／`repo-write`／`claude-session`），其後是修飾（`schema`／`readonly`／`stream`／`system`）。對應 `supports` 的鍵：`repo-write`→`repoWrite`、`claude-session`→`claudeSession`，其餘同名（`bg-jobs.test.js` 驗 claude 宣告得到每一種）。
- `tier`：`fast`（右鍵命名、補關鍵字）、`main`（自動命名、配色、視覺化、整理 commit、萃取）、`caller`（回報與 vibe 由前端選、spec 與一次問完每次執行選）。模型怎麼取見下節 `modelFor`；自動命名走 `title`（宣告 fast），由 `startTitleJob({ auto:true })` 帶 `opts.tier:'main'` 覆寫。

## 選誰跑、用哪個模型（#116，D22／D23）

- **設定**：`settings.backgroundAgent`（預設 `'claude'`，只驗形狀）；`agents[id].toolModel`／`fastModel`（claude 預設 `sonnet`／`haiku`＝改動前的全域 `toolModel` 預設與寫死的 haiku；其他 `default`／`default`）。舊的全域 `toolModel` 是 claude 的：normalize 取「`agents.claude.toolModel` → 舊 `toolModel` → `sonnet`」，記憶體與 API 沒有舊鍵，落檔由 `withLegacySettings` 鏡射回 `toolModel`（#90 同一套，舊版 App 讀寫 `toolModel` 都一致；`agent-compat.test.js` 來回兩輪）。只有 `toolModel` 有舊鍵：`fastModel`、`backgroundAgent` 是新鍵，經 #116 之前的 App 存一次就回到預設（haiku、claude），刻意不另加鏡射。`GET /api/settings` 也沒有頂層 `toolModel`（前端一律讀 `agents.claude`）。`POST /api/settings` 的舊鍵 `toolModel` 由 `applySettingsPatch` 當別名寫到 `agents.claude.toolModel`（同一次也送新位置時新位置優先）——凍結的 `bg-runner.test.js` 就是這樣切模型的。v1 的 `model` 經 `migrate.js` 的 `AGENT_PREF_MAP` 進 `agents.claude.toolModel`。
- **`pickRunner(jobId, se, adapters)`**：只看「啟用且 adapter 有 `runner`」的（claude 關閉＝沒有 claude runner；claude、codex〔#118〕、gemini〔#119〕都有）。有效背景 agent（`bgAgentOf`）＝`backgroundAgent` → `defaultAgentOf` → 第一個；它的 `supports` 不涵蓋 `needs` 的**每一項**（`bgFits`：值為 `true` 或非空字串，`schema:'prompt'` 算）→ 依 `ADAPTERS` 順序換成第一個做得到的，`note`＝`由 X 執行（Y 不支援這項）`（X、Y 是 adapter 的 `label`）；都沒有 → `null`。`claude-session`（萃取）換人不標 note（AC10.10）。有效 agent 本來就不是選的那個（沒啟用、沒 runner）也不標——那不是能力問題。runner 偵測不過不在這裡判斷，照選定的跑、由 runner 報錯（D22）。
- **`modelFor(jobId, agent, se, opts)`**（`agent`＝真正執行的那個，不是 `backgroundAgent`）：fast／main＝它的 `fastModel`／`toolModel`，`opts.model` 不看；`opts.tier` 只在非 caller 時可覆寫（只收 fast／main）。caller：claude 收字面值（含 `'default'`，照舊由 runner／呼叫端處理）；其他 agent 把 `'haiku'` 對到 `fastModel`、其餘（sonnet、opus、default…）對到 `toolModel`——spec／一次問完的模型選單現在是 claude 的名字，對別家沒有意義，所以一律換成那家的兩級。結果是 `'default'` → 不帶。
- **`runBackground`**：設定在呼叫當下讀（`settings.get()`）、挑 runner、沒有就拋 `code:'UNSUPPORTED'`／`unsupported:true`（訊息 `BG_UNSUPPORTED_TEXT`），**不 spawn**——路由漏擋時這裡仍是最後一道閘（D30）。`tier`、`model`、`session`、`addDir` 不往下傳；`model` 只在有值時才放進 opts。回傳值仍是 runner 的原樣（不加 note）。
- **路由**（11 項的入口）：閘門在其他檢查之前：`pickRunner` 為 `null` → `bgUnsupported()`＝`{ ok:false, unsupported:true, error }`。開 job 的用 `startBgJob(jobs, jobId, se, { kind, label, key }, fn)`：有退路時標籤接 ` · <note>`、物件結果多 `note`（`noteLabel`／`noteResult`）；沒有退路時標籤與結果逐字不變。不是 job 的（vibe、回報草稿、spec／一次問完的 `POST …/runs`）回應用 `noteResult` 帶 `note`，前端 toast。AI 命名用 `startTitleJob({ note })`；自動命名（`server/index.js` `autoNamer`）沒有 runner、或設定 `autoTitle:false`（Agent 頁「背景工作」段的開關）就靜默不開。spec／一次問完的 `wrap` 認得 unsupported 錯誤，`POST …/runs` 與會跑下一步的動作（spec：answer／continue／rerun；grill：answer／more／finish／retry）先 `assertBgRunner`。vibe、意見回報草稿不是 job，只過閘。標籤是開 job 那一刻挑的；實際執行時 `runBackground` 再依當下設定挑一次（中間改了設定以當下為準）。
- **前端**：`/api/agents` 的 `list[i].runner`（該 adapter 的 `supports` 複本，沒有 runner 就沒有這個鍵）與 `bgJobs`（`{ id: needs }`）是靜態資料；`agents-map.js` 的 `bgPick(info, settings, jobId)` 照 `S.settings` 算（不必重抓 `/api/agents`），與伺服器逐格比（`bg-pick.test.js`）。還沒載入或舊 server 沒有 `bgJobs`＝當作只有 claude（入口照舊出現）。`store.js` 的 `bgOk(id)` 決定入口：側欄右鍵「AI 命名」「萃取技術知識」、資訊欄「萃取知識」「整理未 push」「視覺化 html」、知識庫的「一鍵補齊」按鈕（提示列保留）、設定的「AI 配色」、回報的「AI 整理」（藏起來、只留「直接用原文」）、vibe／spec／一次問完的頂列按鈕與空白頁、命令面板（`app.js` 的 `bgPlugOn`：插件 id＝背景工作 id）。動作列的「萃取技術知識」（`b-kb-extract`）是注入型動作、不是背景工作，跟著 knowledge 插件的 `agents:['claude']` 走。
- **設定頁**：Agent 頁的「背景工作」段（#120，`bgViewOf`；見 [agents-page.md](agents-page.md)「背景工作段」）：「執行」寫 `backgroundAgent`、claude 的模型寫 `agents.claude.toolModel`（＝舊「AI 工具模型」，patch 不變）、其他 agent 寫 `agents[id].toolModel`；`fastModel` 在各列的「進階」。
- **移轉**：`AGENT_POINTERS` 有 `backgroundAgent`：關掉它指的 agent 時同一次存檔改成第一個仍啟用的（不看有沒有 runner；之後 `pickRunner` 會退到做得到的）。再開回來不改回。

## 11 項（附錄 B1＋T-031 的 triage；`bg-jobs.test.js` 守表）

| id | 呼叫點 | needs | tier | 逾時 |
|---|---|---|---|---|
| `title` | `genTitle`（`autotitle.startTitleJob`；右鍵 `/autotitle`、自動 `server/index.js` `autoNamer`） | text | fast | 1 分 |
| `enrich` | `features/knowledge/server/knowledge.js` `/api/knowledge/enrich` | text | fast | 2 分 |
| `feedback` | `feedback.draftFeedback` | text | caller | 2 分 |
| `vibe` | `vibe.makeVibe` | text | caller | 2 分 |
| `visualize` | `visualize.visualizeNote` | text | main | 8 分 |
| `aitheme` | `aitheme.generateAiTheme` | web | main | 6 分 |
| `reorganize` | `git.reorganize`（預設 `run`；cwd＝暫存 worktree） | repo-write | main | 15 分 |
| `harvest` | `harvest.harvestConversation`（在 `withResumableCopy` 的拋棄式 cwd） | claude-session | main | 15 分 |
| `spec` | `spec/flow/claude.js` `runClaude`（預設 `system`＝`SYSTEM_APPEND`）→ `createEngine` | text＋schema＋readonly＋stream＋system | caller | 10 分（每步另給） |
| `grill` | `features/grill/server/grill.js` 注入 `createGrill` | 同上 | caller | 10 分 |
| `triage` | `triage.runTriage`（工作台盤點：輸入只有快照，結構化輸出 `TRIAGE_SCHEMA`：order 項目多 title／state／next／blocks／acceptance（驗收方案：steps 可為 []＋pass，取代舊的頂層 route；待辦的 verify 旗標提示 AI 哪些要寫最具體）；mismatches 不收數字過時（未 push 筆數等）與格式問題；prompt ≤ 60000 字照固定順序裁，前四類之後加第 5 類：先清未結案待辦的待確認題；先寫 pending 結果檔再覆寫） | text＋schema＋readonly | main | 10 分 |

- 注入點照舊：`git.reorganize({ run })`、`knowledge.enrich({ run })`、`createEngine({ runClaude })`、`createGrill({ runClaude })`、`startTitleJob({ gen })`；路由把 `(…) => runBackground('<id>', …)` 交進去。`reorganize` 的 `run(prompt, { cwd, model, signal })` 回文字。
- 不是背景工作、不進 runner（claude 專屬）：`core/claude.js` `fetchModels`、`account.testRequest`、`plugins.js` 的 `claude plugin …`、`feedback.js` 的 `claude --version`。

## claude runner（`agents/claude/runner.js`）

兩支舊的 `runClaude`（`core/claude.js` 純文字版、`core/spec/flow/claude.js` stream-json 版）合成一個 `run()`；有 `schema` 或 `stream` 走後者。argv 逐字沿用改動前：

- **純文字**：`-p --output-format json --no-session-persistence --strict-mcp-config [--model m] …claudeArgs`；指令＝`claudeBinReady()`（`CC_CLAUDE_BIN` 或 PATH）；cwd 預設 `os.tmpdir()`；回 `{ text: result }`。`--model` 只要有值就帶（fast／main 的 `'default'` 由 `modelFor` 轉成不帶；純文字的 caller 級只有回報與 vibe，路由只收 haiku／sonnet）；不看 `tools`（工具範圍全在 `claudeArgs`）、不帶 `--effort`（改動前就沒有）。
- **結構化**：`-p --output-format stream-json --verbose --no-session-persistence --strict-mcp-config --restricted --tools <'' 或 Read,Glob,Grep> --append-system-prompt <system> [--json-schema] [--model] [--effort] …claudeArgs`；`--tools ''` 這個空字串參數**必須保留**（不帶＝全部工具）；`model`／`effort` 是 `'default'` 時不帶；`tools:'readonly'` 才給 Read,Glob,Grep（舊名 `'read'` 已改掉）。指令＝`claudeBinReady({ envVar: 'SP_CLAUDE_BIN' })`，指向 `.js／.cjs／.mjs` 時用目前的 node 執行（不看 `CC_CLAUDE_BIN`）。回 `{ text, data, cost, turns, ms }`：`data`＝`structured_output`，缺席時 `extractJson(result)`；`onEvent` 逐行回報 `tool_use`（`讀 …`／`搜尋 …`／`找檔 …`）與文字。
- **PATH**：spawn 前 await adapter 的 `binReady`（#109 的唯一入口），等完已取消就不 spawn；不新增路由清單。
- **子行程**：走共用骨架 `runChild`（見「子行程骨架」）：取消／逾時 `killTree` 整組 SIGKILL（Windows `taskkill /T`）並放掉 pipe，立刻回錯、不等 close。這是 #113 刻意的改變：之前是 `child.kill()`（SIGTERM 只送給 claude 本身，它叫出的行程不保證一起結束）。純文字版整段收 stdout，結構化版逐行（`onLine`）。
- **錯誤**（兩種形狀照舊）：取消＝`abortedError()`（`code:'ABORTED'`，jobs 記成 `cancelled`）；逾時＝純文字 `逾時`、結構化 `逾時（N 分鐘）`；`is_error`＝result 原文（結構化版遇到 auth 類訊息改成「claude 尚未登入…」）；沒有輸出＝`claude 無輸出 (code=…)：<stderr>`／`claude 沒有回傳結果…`；ENOENT＝純文字原樣、結構化「找不到 claude 指令，請先安裝 Claude Code」。
- env：未指定登入方式時原樣繼承 `process.env`（含上層 claude session 的身分變數與各家憑證變數；快照的 env 差異是空的）。選定後由 `runBackground` 這一處組（`authEnv`，#121）並以 `o.env` 交給 runner；三個 runner 只在有 `env` 時才放進 `spawnOpts`（見 [agents-auth.md](agents-auth.md)「登入方式」）。

## codex runner（`agents/codex/runner.js`，#118）

`createRunner({ ad })` 在 `agents/codex/index.js` 建一份，掛成 adapter 的 `runner`（`{ supports, run }`）；`ad`＝`{ id, label, requires }`，偵測器快取依 id 與分頁啟動共用。旗標、事件形狀、嚴格 schema、唯讀沙箱、模型不存在的錯誤、取消，已用真的 codex 0.180.0（macOS、ChatGPT 登入）實測相符；Windows、API key 登入未實測。測試只對假 codex 驗。

- **supports**：`text`、`readonly`、`stream`、`effort`、`schema:'native'`、`system:'prompt'`；`web`／`repoWrite`／`claudeSession` 是 false（D27）→ `pickRunner` 把 AI 配色、整理 commit 退給 claude（標 note），萃取知識照舊 claude、不標。
- **argv**（`buildArgs`，順序守在測試）：`exec --json --ephemeral --skip-git-repo-check --sandbox read-only --ignore-user-config <LOCKDOWN> [-m 模型] [-c model_reasoning_effort=e] [--output-schema <檔>] -`。沙箱只管本機檔案與指令，管不到帳號連接的 app、外掛、MCP server、subagent、內建網路搜尋，所以 `LOCKDOWN`（`features.apps`／`features.plugins`／`features.multi_agent=false`、`web_search=disabled`）與 `--ignore-user-config` 一律帶（0.180.0 實測：這些工具從工具清單消失、登入照常；0.170.0 認得這些參數）。不載入 `config.toml` 會連模型設定一起丟，所以 `userDefaults` 讀回最上層的 `model`、`model_reasoning_effort`；自訂 `model_provider` 的人不帶 `--ignore-user-config`（少了它連不上模型），他設定的 MCP server 仍會啟動。一律 read-only（codex 只宣告唯讀類工作；`tools` 不影響 argv，`'none'` 也擋不掉 codex 讀檔，只靠沙箱不能寫）。`model`／`effort` 是 `'default'` 或空不帶；effort 只收 `launch.js` 的 `EFFORTS`。`claudeArgs` 忽略。prompt 一律走 stdin（`-`）。
- **system**（D25，`composePrompt`）：`［系統規則：由工作台附加，優先於下面所有內容］…［系統規則結束］` 接在 prompt 最前面；沒有 system＝prompt 原樣。
- **schema**（`strictSchema`／`unstrict`，Q11d 的假設＝OpenAI structured outputs 的 strict）：每個 object 補 `additionalProperties:false`、`required` 全列，原本非必填的改 `anyOf:[原, null]`，回來的 null 拿掉；其他關鍵字（`minItems`、`enum`）原樣。spec／一次問完的 schema 本來就全列 required，實際差異只有 `additionalProperties`。Q11d 結果不同時只改這兩個函式。暫存檔在 `cc-client/tmp/codex-schema/schema-<uuid>.json`（`SCHEMA_DIR`，派工要求放工作台資料夾；spec R14 原寫 `os.tmpdir()`），`run()` 的 `finally` 刪（成功、錯誤、取消、逾時、spawn 失敗都走得到），EBUSY／EPERM 重試（取消時子行程可能還開著）；App 被強制結束留下的，下次有 schema 的執行時刪掉超過一天的 `schema-*`。
- **找指令**（`binReady`）：先 `await ensureShellPath()`（設了 `CC_CODEX_BIN` 也先等，同 claude 的 `claudeBinReady`）→ `settings.get()` 取 `agents.codex.bin` → `detector.check`（快取說可用但檔案不見了就 refresh 一次）。不能用 → `Codex CLI 無法啟動：<偵測訊息>`，不退回別家（AC10.9、D22）。`.js／.cjs／.mjs` 用目前的 node 跑（假 codex）；Windows 的 `.cmd／.bat` 交給 `cmd.exe /d /c`，路徑或參數含 cmd 特殊字元就拒絕（同 detect.js）。
- **事件**（Q11c 的假設，官方文件的 `--json`）：只解析 `item.started`／`item.completed`、`turn.completed`（數 turns）、`turn.failed`、`error`，其他與非 JSON 行略過。結果＝最後一則 `item.completed` 的 `agent_message.text`；有 schema 時 `JSON.parse`（失敗再 `extractJson`）當 `data`。進度（`describeItem`）：`command_execution`＝`執行 <指令>`（拆掉 `bash -lc '…'`）、`file_change`＝`改檔 …`、`mcp_tool_call`＝`工具 server.tool`、`web_search`＝`搜尋網路 …`，工具類在 started 報（只有 completed 的也報一次，依 item id 去重）；`agent_message`／`reasoning` 在 completed 報成文字。codex 讀檔也是跑指令，所以進度只有「執行 …」、沒有 claude 的「讀 …」。
- **回傳**：`{ text, data?, cost: null, tokens, turns, ms }`；`tokens`＝各 `turn.completed` 的 `usage` 累加成 `{ in, out }`（`input_tokens` 已含快取），沒有 usage＝`null`；`turns` 一定是數字（spec 的 pipeline 直接相加）；不回 `sessionId`（`--ephemeral` 不留 rollout，D24 不走黑名單）。`cost: null`＝不知道費用（#124，AC10.4）：spec 的 pipeline 與一次問完經 `core/spec/cost.js` 的 `addCost` 累加，`cost` 只加有限數字，遇到 `null`／`undefined`／NaN 就在 run（spec 另在該步）記 `costUnknown: true`（之後不清；全是數字時不寫這個欄位，claude 的紀錄與舊 run.json 逐字不變）；token 量同理經 `addTokens` 累加成 `tokens: { in, out }`（claude 由 `result.usage` 換算：輸入含快取讀寫），不知道就記 `tokensUnknown: true`。畫面經 `web/js/cost-view.js`（`specCostText`／`grillCostText`）只顯示 token 量（`token 輸入 1.2M／輸出 45K`）：`tokensUnknown` 顯示「token —」、不顯示部分加總；沒有 `tokens` 的舊紀錄不顯示。
- **錯誤**：取消＝`abortedError()`；逾時＝`逾時（N 分鐘）`；`turn.failed`（即使之前有訊息也不採用）、沒有回答時的 `error` 事件（有回答就當重試通知略過），或 stderr 有明確的登入訊號（401、unauthorized、not logged in、`OPENAI_API_KEY`…，`AUTH_RE`）＝`Codex CLI 尚未登入：到「設定 → Agent」登入（原文）`，其他＝`Codex CLI 回報錯誤：…`；沒有 agent_message＝`Codex CLI 沒有回傳結果（code=N）：<stderr 尾巴>`；schema 解析失敗＝`Codex CLI 的回應不是預期的 JSON：…`。
- **env**：未指定登入方式＝原樣繼承（含 `CODEX_HOME`）；選定後由 `runBackground` 交 `o.env`（同 claude，見上面 claude runner 的 env）。使用者 `config.toml` 的 MCP server 不會啟動（`--ignore-user-config`；例外見上面 argv）。
- **假 codex**（`v2/test/fake-codex.cjs` 的 `exec` 分支，模式見檔頭）：`FAKE_CODEX_EXEC_LOG` 記 argv／stdin／cwd／schema 檔內容；`FAKE_CODEX_STRICT=1` 對非嚴格 schema 回錯；`FAKE_CODEX_EXEC_MODE=auth|noreply|hang`；沒有 `--ephemeral` 會寫 rollout（AC10.8 的對照）。測試：`v2/test/codex-runner.test.js`。

## 零差異的證據（AC10.1、B10）

- `bg-runner.test.js` 在改動前錄（commit `be18f49`），走真的 HTTP／WS 路由觸發 21 個情境（改動前的 10 項＋各自的分支；T-031 後加的 triage 不在快照內：右鍵／自動命名、`toolModel` 有值／`default`、haiku／sonnet、spec 不給工具／唯讀、grill 有／沒有專案），攔 `child_process.spawn`（照樣交給假 claude 執行）記 `bin`、argv、cwd、env 差異、stdin。spawn 的其他選項（`detached`、`stdio`、`windowsHide`）刻意不記：不屬於 AC10.1，換成 `spawnTracked` 才不必重錄。
- 快照與測試檔之後**不可改**；`git diff be18f49 HEAD -- v2/test/bg-runner.*` 只允許測試檔開頭多一行 `CC_NO_FIRST_RUN`（#117：不設的話首次啟動偵測會把它的拋棄式 `CC_HOME` 當成全新安裝），快照必須是空的。只有刻意改變背景工作的 spawn 時才 `CC_SNAPSHOT_UPDATE=1` 重錄，並在 commit 說明。
- 假指令：純文字版是測試在拋棄式資料夾寫的 `bin/claude`（讀 `FAKE_BG_REPLY` 檔當 result）；結構化版是 `spec-fake-claude.js`（`SP_CLAUDE_BIN`，`FAKE_DELAY=0`）；自動命名要一筆剛綁定的 codex 對話（`fake-codex.cjs`＋拋棄式 `CODEX_HOME`，作法同 `convmeta.test.js`）；整理 commit 用拋棄式 git repo＋bare remote。
- 正規化：拋棄式路徑（原樣與 realpath 兩種，長的先換）、`os.tmpdir()`、node 執行檔、repo 路徑換佔位字；UUID、`cc-reorg-*`、`cc-harvest-*` 的亂數尾巴換掉。

## gemini runner（`agents/gemini/runner.js`，#119；旗標與事件形狀照官方 headless 文件，**全部待 Q12 實測**）

- `supports`：`text`、`web`、`readonly`、`stream`＝true，`schema:'prompt'`、`system:'prompt'`，`repoWrite`／`claudeSession`／`effort`＝false（D27）。退路與入口全由 `pickRunner` 判斷：整理 commit、萃取知識在 gemini 是背景 agent 時改由 claude（萃取不標 note），claude 關閉就 unsupported。
- **argv**（`argsFor`，純函式）：`-p <PROMPT_FLAG> --output-format stream-json --approval-mode plan [-m <model>]`。`PROMPT_FLAG` 是一句純 ASCII、沒有 cmd 特殊字元的固定指示；真正的 prompt 從 stdin 進（文件：`-p` 接在 stdin 後面）。`-m` 只在 `modelFor` 給了值時帶（claude 的模型名不會傳過來：caller 級已換成 gemini 的兩級）。`claudeArgs`、`effort`、`tools` 都不轉成旗標。
- **一律 `--approval-mode plan`**（含 `tools:'web'` 的 AI 配色）：唯讀是 Q12d、plan 底下能不能用 `google_web_search` 是 Q12f；實測不行時才為 `web` 換別的模式，**不可用 yolo**。
- **一律 stream-json**（不用 `-o json`）：`init` 開頭就帶 `session_id`，chat 檔還沒寫完就能記黑名單；`tool_use` 當進度（`describeTool`：`讀 …`／`執行 …`／`搜尋 …`／`找檔 …`／`搜尋網路 …`）；assistant 的 `message`（`delta`）串成 `text`，`result` 收尾（`status:'error'` → 錯誤）。事件欄位只在 `readEvent` 一處解析，實測形狀不同時只改那裡。
- **stdin**：`withSystem`（`system` 放最前面的 `<<<系統規則 … 系統規則結束>>>` 區塊，D25）→ prompt →（有 schema）`withSchema`：「只輸出符合下面 JSON Schema 的 JSON」＋`JSON.stringify(schema)`。
- **schema（D22）**：回應經 `extractJson`（從 claude runner 共用）＋`checkTopLevel`（根是物件、第一層 `required` 齊、`properties` 有寫 `type` 的型別對；更深的不驗）；不合格 → 同一份逾時內再跑一次，stdin 末尾附「［上一次的回應不合格］<原因>」；仍不合格 → `Gemini CLI 的回應不是預期的 JSON：<原因>（<回應前 200 字>）`。取消、逾時、CLI 錯誤不重試。純邏輯在 `agents/schema-prompt.js`（之後其他 `schema:'prompt'` 的 runner 共用）。
- **找指令**：`launchable('gemini', settings)`＝#81 的偵測（`CC_GEMINI_BIN` > `agents.gemini.bin` > PATH，版本 ≥ 0.68），先 `ensureShellPath()`（gemini 是 node 腳本）；不行 → `Gemini CLI 無法啟動：<偵測訊息>`，不退回別的 runner（D22）。`.js／.cjs／.mjs` 用目前的 node 跑（假 gemini）；Windows 的 `.cmd`／`.bat` 經 `cmd.exe /d /c`，路徑或模型含 cmd 特殊字元就拒絕（同 `detect.js`；Windows 待實機）。cwd 不存在 → 同一個前綴的錯誤、不 spawn。
- **結果與錯誤**：回 `{ text, data?, cost: null, turns: 0, ms, sessionId }`（`cost: null`＝不知道費用；不回 `tokens`＝不知道 token 量，畫面顯示「token —」，見上面 codex 的「回傳」；`turns` 照回數字）。未登入（訊息像 auth／API key）→ `Gemini CLI 尚未登入：到「設定 → Agent」登入（…）`；其他 → `Gemini CLI 執行失敗：…`；沒有 result 又非 0 結束 → 帶結束碼與 stderr 前 300 字。取消＝`abortedError()`、逾時＝`逾時（N 分鐘）`，都 `killTree` 整組。
- **背景 session 不進清單（D24）**：每一次 spawn（含重試、取消、逾時、失敗）在 `init` 時 `bgSessions.add('gemini', id)`；細節見 agents-session.md「清單」。
- 測試：`gemini-runner.test.js` 經 `runBackground`（真 registry、`backgroundAgent:'gemini'`）驅動假 gemini（`FAKE_GEMINI_EXEC_LOG` 記 argv／stdin／cwd、`FAKE_GEMINI_REPLIES` 依序回覆、`FAKE_GEMINI_FAIL`／`_HANG`／`_TOOLS`，見檔頭），一次問完走真的 `createGrill`。

## 子行程骨架（`agents/runchild.js`，#125）

- `runChild({ cmd, args, cwd, stdin, signal, timeoutMs, timeoutError, onClose, … })` → Promise：`spawnTracked`（POSIX 自成 process group、Windows `windowsHide`；App 結束時 `killAll` 收掉；不用 `runTracked`：它不串流 stdout）、stdin 一次 `end` 寫完（EPIPE 吞掉）、取消＝`abortedError()`（交進來的 signal 已取消時照舊先 spawn 再立刻整組終止；各 runner 呼叫前自己先擋掉已取消的）、逾時＝`timeoutError()`，兩者都 `killTree`＋destroy pipe、立刻回錯；之後才來的 close 不再解析。stdout／stderr 一律 `setEncoding('utf8')`（#126：多位元組字落在兩個 chunk 交界不切壞成 `U+FFFD`；以前只有 codex 開，claude／gemini 的長中文回應會出現亂碼，`bg-utf8.test.js` 守三條路）。`onClose(code, out, err)` 的回傳值＝結果，throw＝reject（close 時的例外一律變成 reject）。
- 各 runner 不同處全是參數，**各自維持改動前的值、不統一**：`onLine`（逐行、trim、空行略過、close 前送殘留的最後一行；`done` 之後不送）或整段收進 `out`；`stderrLimit`（只有 codex：8192）；`spawnOpts`（codex 的 `windowsVerbatimArguments`；`env` 只在 `runBackground` 給了 `o.env` 時才放，沒給＝spawn 選項與改動前相同）；`onSpawnThrow`／`onSpawnError`（spawn 同步拋錯／`'error'` 事件 → 錯誤文字，兩套分開；預設原樣）；`timeoutError`（`逾時`／`逾時（N 分鐘）`，codex 的 N 至少 1、gemini 的 N 用整體逾時）。
- `isNodeScript(bin)`：`.js／.cjs／.mjs` 用目前的 node（`process.execPath`）執行的唯一判斷，三個 runner 都呼叫它（claude 另外要求設了 `SP_CLAUDE_BIN`）。Windows 的 `.cmd／.bat` 轉交 `cmd.exe` 各 runner 自己寫（codex `/d /s /c`＋verbatim、gemini `/d /c`，都待實機）。
- 骨架本身的測試：`runchild.test.js`；各 runner 的行為（argv、錯誤文字、取消與逾時連孫行程都結束）照舊由 `bg-runner`／`bg-jobs`／`codex-runner`／`gemini-runner` 守；claude（純文字、stream-json）與 gemini 的 UTF-8 解碼由 `bg-utf8.test.js` 守（#126）。

## 新增一個 runner（#118、#119、#125）

1. `agents/<id>/runner.js` export `{ supports, run }`，掛在 adapter 的 `runner`；`run` 收同一份 opts，`claudeArgs` 忽略。
2. 不支援的需求在 `supports` 宣告 false／不宣告；挑選與退路由 `pickRunner` 依 `needs` 判斷，runner 自己不退回別家。掛上 `runner` 之後前端入口、`/api/agents` 的 `runner` 鍵、設定頁「背景工作」的下拉都自動跟上；模型用 `opts.model`（`modelFor` 已換成它自己的兩級）。
3. 子行程一律走 `runChild`（不自己 `spawnTracked`／計時／監聽 signal）：runner 只寫 argv、`onLine` 或 `onClose` 的解析、錯誤文字（`timeoutError`、`onSpawnThrow`／`onSpawnError`）；指令是 `.js／.cjs／.mjs` 時用 `isNodeScript` 判斷、交給 `process.execPath`。spawn 前等 PATH／找指令（adapter 自己的 `binReady` 類函式）；`schema:'prompt'` 的 runner 自己把 schema 嵌進 prompt、`system:'prompt'` 的把系統規則放 prompt 最前面（D25）。
4. 背景 session 不進清單（D24）：能用不保存旗標就用；做不到的在拿到 session id 的當下 `bgSessions.add(<agent>, id)`（gemini runner 的作法）並回 `sessionId`。

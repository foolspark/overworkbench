# 多代理：啟用規則、預設 agent 與 LEGACY_AGENT — AI Context

> 讀者：AI agent。目的：改「開哪個 agent」「claude 關掉時怎樣」之前，不重讀全部原始碼就知道規則在哪、哪些地方要一起改。上限 150 行。
> 入口文件是 [agents.md](agents.md)（registry、`launch`、偵測、閘控）；這份只管 R13（Claude Code 可關閉）的資料規則。出處票號寫在括號裡。

## 範圍

- 涵蓋：`v2/core/agents/index.js` 的 `LEGACY_AGENT`／`enabledIds`／`defaultAgentOf`／`settleAgentSwitch`／`NO_AGENT_TEXT`、`v2/core/agents/gate.js` 的 `isEnabled`／`declOn`／`declGate`／`featureGate`、`v2/core/agents/launchable.js` 的 `pickAgent`／`resumeAgent`、`v2/core/conversations.js` 的 `activeStores`／`scanAll` 預設／`storeOf`／`lifecycleOk`、`v2/core/plugins.js` 的 `switchOn`／`activeOn`／`pluginActive`／`apiGate`／`agentGate`／`convGate`、`v2/core/actions.js` 的 `allActions`、`v2/server/index.js` 的 handoff／tech-kb 監看、`v2/server/routes/misc.js` 的 `POST /api/settings`（不變式）／`/api/models`／`/api/external`、`routes/plugins.js`、`routes/agents.js` 的 `default`、前端 `v2/web/js/agents-map.js` 的同名規則與 `declOn`／`needsAgentText`、`store.js` 的 `curAgent`／`pluginOn`／`featureOn`、`ui/newconv.js` 與 `app.js` 的零啟用入口、`ui/settings.js` 的插件頁、`ui/agentpage.js` 的開關（`isLastEnabled` 在 `agents-map.js`）；首次啟動 `v2/core/agents/firstrun.js`、`detect.js` 的 `probe`（#117）、`tools/install.ps1`；測試 `v2/test/agent-default.test.js`、`v2/test/claude-off.test.js`、`v2/test/first-run.test.js`、`v2/test/install.test.js`
- Spec：`docs/specs/T-002_多代理分頁.md` 的 R13、D17、D18、D19、附錄 B2；切片 S10（#112）、S11（#115）、S13（#116）、S14（#117）
- 相關人類文件：無

## `'claude'` 的三種意思（D17，不可互換）

| 意思 | 用什麼 | 用在哪 |
|---|---|---|
| 沒指定時用誰 | `defaultAgentOf(se)`：`defaultAgent`（已註冊且啟用）→ 第一個啟用的（`ADAPTERS` 順序）→ `null` | `pickAgent` 不帶 agent、`allActions` 沒帶 header、`GET /api/agents` 的 `default`、前端 `curAgent()`、新對話框預設選誰／送不送 `agent` |
| 記錄、終端、請求缺 `agent` 欄位 | `LEGACY_AGENT`（永遠 `'claude'`：#78 之前的清單快取、舊 server、舊前端只有 claude） | `storeOf`、`lifecycleOk`、`TermManager.start`／`_adapter`、`resumeAgent`、`routes/conversations.js` 的顏色、前端 `exitNotice`／`resumeBlockedText`／`badgeFor`／`canLifecycle`、`tabs.js` 的提示、側欄的 `c.agent \|\| …` |
| 這是不是 claude | 直接比 `'claude'` | 新對話框的模型清單與稱呼、設定 → Agent 頁 Claude 列的模型清單與帳號區（#120，見 [agents-page.md](agents-page.md)） |

- 跟著預設走會把舊對話開成 codex——所以缺欄位一律 `LEGACY_AGENT`。新程式照這三類挑，別再寫 `|| 'claude'` 或 `|| S.agents.default`。
- `agents.get(id)` 沒有預設參數（省略回 `null`）；要 claude 的 c 類功能照舊寫死 `get('claude')`。
- `DEFAULT_AGENT` 舊名已刪（#115）：`convGate` 改用 `LEGACY_AGENT`、`/api/external` 改用 `resumeAgent`。

## 啟用

- 唯一的判斷 `isEnabled(se, id)`＝`se.agents[id].enabled === true`（hasOwn，原型上的名稱不算；不查 registry；`se` 缺 `agents`＝都沒啟用）。定義在 `gate.js`（`declOn` 要用，`gate.js` 不能反過來 import `index.js`），`index.js` re-export。`enabledIds(se)`＝已註冊且啟用的、`ADAPTERS` 順序。claude 與其他 agent 同一條；`AGENT_DEFAULTS.claude.enabled` 照舊是 `true`，所以沒寫 `enabled` 的既有設定檔＝claude 啟用（normalize 補上，D19）。
- `activeStores(se)`（清單掃描、存檔監看）只含啟用的 agent。`se` 省略或 `null`＝**一個都沒有**（fail-closed，#115）。`scanAll()` 省略 `stores`／`handoff` 時自己讀設定（`handoff` 預設＝claude 啟用）；server 一律明確傳。`storeWatch.sync` 讀不到設定時維持原狀（不新開、不拆）。
- `pickAgent(requested, se)`：明確選的要已註冊且啟用（claude 也是，「預設 agent 免啟用」的例外拿掉了），否則「<label> 還沒啟用：到「設定 → Agent」打開」；不帶＝`defaultAgentOf`，`null` 拋 `NO_AGENT_TEXT`。
- `resumeAgent(conv, se)`：記錄的 agent（缺＝`LEGACY_AGENT`）沒啟用就拋「<label> 未啟用：…」，`resolveStart` 不 spawn。已經開著的分頁不受影響：WS `start` 在 `resolveStart` 之前就 `bySession` 接回去，停用不 kill（同停用 codex）。
- `launchable` 只管「能不能 spawn」（偵測），不看啟用。

## 前端（`agents-map.js`，與伺服器逐格比：`agent-default.test.js`）

- 同一份 `LEGACY_AGENT`、`NO_AGENT_TEXT`、`defaultAgentOf(info, settings)`、`enabledAgents`（零啟用回 `[]`，不再退回 claude）、`noAgentEnabled`；`newConvAgent` 是 `defaultAgentOf` 的舊名。
- 前端以 `S.settings` 自己算預設 agent，**不讀** `/api/agents` 的 `default`（那份只在第一次載入時抓，存設定後會舊）。`info.list` 是空的或 `settings.agents` 還不是物件＝還沒載入＝當作只有 claude（與改動前相同：開機那一刻不多發 bus `agent`、`x-cc-agent` 照舊）。
- `curAgent()`＝分頁的 agent → `defaultAgentOf`（零啟用＝`null`：REST 不帶 header）。沒有分頁時改了預設 agent，`loadSettings`／`saveSettings` 之後 `agentMaybeChanged` 補發 bus `agent`（只在值真的變了）。

## 零啟用（合法狀態）

- 來源：手改設定檔、全新安裝一個都沒找到（#117 的首次偵測）。`normalizeSettings` 不擋、不改值。
- 伺服器照常起來；`/api/agents` 的 `default:null`；WS `start` 不帶 agent 回 `{ t:'error', m: NO_AGENT_TEXT }`、不 spawn；`allActions()` 回 `{ list:[], pins:[], tui:null, agent:null, custom }`（`savePins` 沒有 agent 時不寫，不會出現 `pinsByAgent.null`）。
- 畫面：主視窗開機時直接開 Agent 頁（#117，見下面「零啟用的第一個畫面」）；`openNewConversation` 一開頭就 toast＋`openSettings('Agent')`（所有「新對話」入口都經它）；空白頁主按鈕換成那句（`settings` 圖示）、`#new-btn` 換成「還沒有啟用任何 agent」＋`title`＋class `no-agent`（側欄底列換行、它佔一整列，`style.css`），翻回來時放回原本的節點（`app.js` 的 `syncNoAgent`，只在狀態翻轉時動）。只用 claude 時這兩處 DOM 不變。
- 背景工作在零啟用時一律 `unsupported`（#116 的 `pickRunner`，見 [agents-runner.md](agents-runner.md)「選誰跑、用哪個模型」）。

## `POST /api/settings` 的不變式（D18）

- `settleAgentSwitch(before, after)` 在 `settings.update` 的回呼裡跑（`after`＝已套 patch 的草稿）；回字串＝拒絕：回呼拋錯、Store 不寫檔，路由回 `{ ok:false, error }`。不放 `normalizeSettings`：零啟用要能表示，舊版 App 寫回的檔也不該在讀取時被改值。
- 只拒絕「本來有啟用、這次變成零」（`LAST_AGENT_TEXT`＝「至少要啟用一個 agent」）。已經是零啟用時存不相干的設定照常。
- `AGENT_POINTERS`（`defaultAgent`、`backgroundAgent`〔#116〕）：這次被關掉的正好是它指的 agent → 同一次存檔改成第一個仍啟用的。本來就指到沒啟用的不修（`defaultAgentOf`／`pickRunner` 會退下一順位；AC9.1 要求不相干的存檔 `defaultAgent` 不變）。
- 拒絕時不跑 `storeWatch.sync`、`remote.sync` 等後續（路由在 `update` 之後就 return）。

## claude 關掉時（#115；R13 後半、D20）

**判準**：claude 沒啟用時，除了白名單（`cc-client/**`、`cache/cc-client-v2-index.json`）不碰 claude 的家（`CC_HOME`／`~/.claude`、`CLAUDE_CONFIG_DIR`），也沒有任何路徑執行 claude（背景工作經 #116 的 `pickRunner`）。

- **`declOn(decl, agent, se)`**（`gate.js`；前端 `agents-map.js` 同名，`agent-gate.test.js` 逐格比）：沒宣告 `agents`＝真；宣告了＝清單上至少一個 `isEnabled`，且（有 agent 時）agent 在清單上。**沒帶 header 也要過「至少一個已啟用」**——`agentFits` 對 `agent:null` 一律放行，只用它的話 claude 關掉時設定頁、全域面板仍會跑 claude。`declGate(decl, agent, se, name)` 回 `null` 或 `{ ok:false, unsupported:true, error }`；「都沒啟用」那種一律 `needsEnabled(name, ids)`（`/api/models`、quota 第二層、插件開關共用）。
- 套用處（都要拿到設定；漏傳拋錯，不默默放行或關掉）：
  - manifest：`activeOn`＝`switchOn`（開關）＋`declOn`；`pluginActive(se, id)` 給伺服器內部（`kbOn`、`handoffOn`、home 監看）。`apiGate` 先 `switchOn`（關著回原本的 `off:true`）再 `declGate`。`agentGate(id, agent, se)`／`convGate(id, conv, se)`（`se` undefined 拋錯）。
  - `FEATURES`：`featureGate(id, getSettings)`（必填）。`/api/models` **不走 FEATURES**、只看 claude 是否啟用：每個請求都帶分頁的 `x-cc-agent`，走 header 規則會讓 codex 分頁的新對話框選 claude 時拿不到模型清單。
  - 動作：`allActions` 用 `declOn(decl, id, se)`；Skills 只在那個 agent 啟用時讀（claude 停用後還開著的 claude 分頁也不讀 `skills/`）。`b-resume-handoff` 寫 `agents:[]`，照列。
- **各處怎麼不讀 claude 的家**：`projects/`＝`activeStores`；`handoff/`、`tech-kb/` 的 `fs.watch` 只在 claude 啟用且插件開著時（`server/watchhub.js` 的 `syncHomeWatch`，隨 `storeWatch.sync`；插件開關改了走 `storeWatch.syncHome()`，不重建 store 的監看——#93 的守門）；`scanAll({ handoff })` 由 `handoffOn`（`pluginActive`）決定；啟動時的 `rebuildIndex` 看 `kbOn`；`/api/plugins` 不跑 `claudeStatus`（有 Claude 端的每包回 `{ state:'unsupported', unsupported:true }`）；`/api/feedback/env` 的 claude 列寫「（未啟用）」（`collectEnv({ claudeOn })` 必填）；`quota.get` 第二層擋（`apiGate` 先擋），存設定時 claude 關掉也 `quota.reset()`。
- `/api/plugins/toggle`：宣告的 agent 都沒啟用時不讓**打開**（關掉照常）。前端插件頁：開關 `disabled`＋旁註 `needsAgentText`（「需要啟用 Claude Code」；空字串時不加節點）；Claude 端安裝區與「其他 Claude Code 插件」不出現（`featureOn('marketplace')`）；資訊欄的用量、筆記、接續、萃取知識經 `pluginOn`／`pluginFitsAgent` 自然隱藏；設定 → Agent 頁不查 Claude 帳號（#120）。
- 前端例外：`settings.agents` 還不是物件（`/api/settings` 還沒回）＝當作只有 claude 啟用，開機那一刻 claude 專屬入口不閃；伺服器沒有設定一律不放行。
- `/api/external` 的 resume 先 `resumeAgent`（沒啟用＝「Claude Code 未啟用」、不開終端）。claude 關掉後它的對話會離開清單，這條只在快照還留著那筆時走得到。
- 打開 claude（存設定）不用重啟：`storeWatch.sync` 監看 `projects/`＋handoff／tech-kb，清單重掃，c 類入口恢復；再關掉時 watcher 收掉、清單拿掉 claude 對話、開著的 claude 分頁不 kill（AC9.8，`claude-off.test.js` 最後一個 test 經 `POST /api/settings` 走一輪）。
- **背景工作**（#116 的 `pickRunner`，見 [agents-runner.md](agents-runner.md)）：claude 關掉、別家沒有 runner 時 10 個入口都 `unsupported`。`claude-off.test.js` 把它們放在 `BG_ENDPOINTS`（併進 c 類 API 清單一起斷言不 spawn），自動命名（`startAutoTitle`）與 `runBackground` 另有一個直接呼叫的 test。
- 已知邊界：claude 停用後還開著的 claude 分頁照常跑（不 kill）；它若 `/clear`，PTY 的新 session 綁定仍會快照 `projects/`（`dropNewSessionWatches` 只收掉停用當下已在等的）——不在 AC9.6 的 Given 內。

## 露出開關、首次啟動偵測、安裝檔（#117）

能關 claude 的前提（D30）是 c 類閘（#115）＋`pickRunner`（#116）都在：claude 關掉時沒有任何路徑會 spawn claude。改這兩處之一時要重跑 `claude-off.test.js`。

- **首次啟動**（D19，`core/agents/firstrun.js`）：`shouldDetect({ existed })`＝設定檔原本不存在（與 `pluginBase` 同一個判定點，`existed` 在 `migrateV1` 之前取）且沒設 `CC_NO_FIRST_RUN`。`detectAgents(list)` 對有 `requires`（codex／gemini：含最低版本）或有 `binReady`（claude）的 adapter 平行 `detector.probe`，出錯算沒有；兩者都沒有的（測試註冊的）不偵測、不寫。`firstRunPatch(found, ids)` 對每個偵測過的寫**明確的** `enabled`（normalize 會把沒寫的 claude 補成 true），`defaultAgent`／`backgroundAgent`＝ids 順序第一個啟用的；一個都沒有＝全部 false、不動指標（`defaultAgentOf` 回 null）。`server/index.js` 在 `pluginBase` 那段之前 **await 完**、在同一次 `settings.update` 裡 `applyFirstRun`（不經 `settleAgentSwitch`：零啟用要寫得進去），早於啟動偵測迴圈、`kbOn`、`storeWatch.sync()`——否則全新安裝在寫回前 claude 是預設的啟用，會先去碰 `projects/`。只跑一次；之後 PATH 變動不改設定。啟動 log 一行「首次啟動：啟用 …」。
- **`CC_NO_FIRST_RUN`**：跳過偵測、當成既有使用者的 agent 預設（claude 啟用）；`pluginBase` 照舊（設定檔不存在＝`minimal`）。**所有會起 server 的測試都要設**（拋棄式 `CC_HOME` 多半沒有設定檔，又把 `CC_CLAUDE_BIN` 指到不存在的路徑——不設就變成「全新安裝、零啟用」，或去執行使用者機器上的 CLI）。目前寫在每個測試檔的 `CC_NO_UPDATE_CHECK` 旁邊（`donate`、`update-schedule` 在設 `CC_HOME` 旁邊）；`bg-runner.test.js` 是凍結檔，只加了這一行、快照沒重錄。`first-run.test.js` 是唯一不設的（子行程各起一次真 server）。Electron 自檢用 `fixtures.js`（已預寫設定檔）不受影響；用空的 `CC_HOME` 自檢時要嘛設它、要嘛三個 `CC_*_BIN` 都指到假的或不存在的路徑。
- **`detect.js` 認得 claude**：`probe(ad)`＝有 `requires` 的同 `check()`；claude（沒有 `requires`、有 `binReady`）用 `binReady()`（#109 的唯一來源）找指令，不是絕對路徑或不存在＝`missing`（`findClaudeOnPath` 找不到時回裸字串 `'claude'`），再跑 `--version`，讀得到版本＝`ok`（不設最低版本）。快取 key＝`CC_CLAUDE_BIN`；`peek()`／`locate()` 也認得 claude（`locate` 只跑 which／where）。**`check()` 與 `launchable` 對 claude 照舊直接算可用**：launch 不變、既有使用者不多跑 `claude --version`、開分頁不多一道閘。
- **`/api/agents/detect?id=claude`**：`required:false`；GET 回 `{ enabled, min:null, result: peek(), found: result ? null : locate(), notice:null }`——**不執行 claude**（claude 關掉時設定頁也會打這支，AC9.6）。POST（使用者按「重新檢查」、打開 Claude 開關）才 `probe(refresh)`。
- **Agent 頁**：#120 整併成一個 agent 一列（版面、開關、安裝與升級指令、展開規則都在 [agents-page.md](agents-page.md)）。#117 定下的規則照舊：最後一個啟用的開關停用（`isLastEnabled`）、找不到指令的列給安裝方式（`installCmds(id, S.platform)`，改了要同步 `install.ps1` 的 `$Agents`）。
- **零啟用的第一個畫面**：主視窗 `boot()` 最後（`!WIN.extra`）直接 `openSettings('Agent')`；全新安裝三列都顯示安裝方式（零啟用時沒裝的列預設展開，#120 的 `expandOf`）。
- **安裝檔**（`tools/install.ps1`）：「AI agent 命令列（至少一個）」：`$Agents` 表（cmd、label、最低版本、安裝指令）逐一 `Get-AgentCmd`（claude 沿用 `Get-ClaudeCmd`；codex／gemini 用 `Get-Command -CommandType Application`＝.exe／.cmd）＋`--version`；個別沒有＝「沒有（選用）」、太舊的照列不算有；一個都沒有才記 required 的 bad（訊息「…至少要裝一個」＋三家安裝指令，提議跑 Claude 官方安裝程式）。「Claude 登入」只在有 claude 時檢查（有 claude 時照舊是必要）。仍存 UTF-8 含 BOM。動態行為只能在 Windows 實跑：腳本開頭的 `Refresh-Path` 從登錄檔重讀 PATH，測試隔離不了本機裝的 agent，`install.test.js` 只守腳本內容。
- **背景工作**：claude 關掉後由啟用中、做得到的 runner（codex／gemini）接手；沒有人做得到的（零啟用；沒有 claude 時的整理 commit 與萃取知識；只有 codex 時的 AI 配色）`unsupported`。`claude-off.test.js` 最後一個 test 照當下的 `pickRunner` 判斷：沒有 runner 做得到的一定要 `unsupported`，做得到的不檢查結果——兩種情況都要假 claude 0 次、claude 的家零存取；另外 vibe、回報草稿兩項斷言由假 codex exec 執行（spec／一次問完的正向斷言在前面的 AC9.6 test）。

## 測試

- `first-run.test.js`（#117）：`firstRunPatch`／`shouldDetect` 純函式、`probe` 認得 claude（注入 exec）、子行程情境（只有假 codex、三個都沒有、claude＋太舊的 codex、設定檔已存在＝不偵測、`CC_NO_FIRST_RUN`）、`isLastEnabled`／`installCmds`。
- `agent-default.test.js`：前後端規則逐格比、LEGACY（設 `defaultAgent:'codex'` 時舊記錄仍是 claude）、不變式純函式、端到端（真 server＋假 PTY：零啟用起得來與 WS 錯誤、只用 claude 的基準、預設 agent＝codex、關掉 claude 後 resume、設定檔逐位元組不變）。設定直接用 `settings.update` 改（＝手改設定檔，繞過不變式）。
- `claude-off.test.js`（#115）：import 伺服器前把 `fs`／`fs/promises` 的每個函式包一層間諜（含 `realpathSync.native` 這類屬性），記下落在 `CC_HOME`（去掉白名單）、`$HOME/.claude`、`CLAUDE_CONFIG_DIR` 的存取；`CC_CLAUDE_BIN`／`SP_CLAUDE_BIN`／`CC_QUOTA_CRED_BIN` 指到「被執行就記一行」的 shell 腳本。claude 關掉走一輪（c 類 API 不帶 header 與帶 codex、設定每一頁、清單、WS 開 codex／要 claude／接續 claude）兩份紀錄都要空；最後打開 claude 當對照組（這時必須有紀錄，否則間諜壞了也會「通過」）。在 `d5f74ab` 上跑是紅的。
- 只用 claude 的零差異：四份快照（`claude-launch`、`sessionstore`、`agent-actions`、`tui-bytes`）不重錄；Electron 自檢比對 `#tabs`、`#convlist`、`#inspector`、`#actionbar`、`#empty`、`#new-btn` 的 outerHTML 與改動前（作法見 agents.md「測試與假 CLI」）。

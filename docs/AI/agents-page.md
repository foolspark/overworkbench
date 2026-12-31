# 多代理：設定 → Agent 頁 — AI Context

> 讀者：AI agent。目的：改 Agent 頁（列、展開、帳號區、info 提示、背景工作段）之前，不重讀全部原始碼就知道結構與規則。上限 150 行。
> 入口文件是 [agents.md](agents.md)；啟用規則在 [agents-enable.md](agents-enable.md)、背景工作的挑選在 [agents-runner.md](agents-runner.md)、金鑰與登入方式在 [agents-auth.md](agents-auth.md)、帳號區的後端與三家的狀態詞在 [agents-account.md](agents-account.md)。

## 範圍

- 涵蓋：`v2/web/js/agentpage-map.js`（純邏輯）、`v2/web/js/ui/agentpage.js`（頁面）、`v2/web/js/ui/agentaccount.js`（帳號區）、`v2/web/js/ui/infotip.js`（info 提示）、`v2/web/js/ui/setform.js`（`irow`／`sel`／`chk`／`save`／`warnBox`）、`v2/web/js/ui/slowget.js`（設定頁的慢請求）、`v2/web/js/ui/settings.js` 的分類列與 `openSettings`、`v2/web/css/settings.css` 的 `.ag-*`／`.info` 與手機區塊、`v2/core/agents/detect.js` 的 `candidates[].onPath`、`v2/core/cliquery.js`（設定頁背後的慢查詢）；測試 `v2/test/agent-page.test.js`、`v2/test/cliquery.test.js`（假 claude `v2/test/fake-claude-cli.cjs`）
- Spec：`docs/specs/T-002_多代理分頁.md` 的 R15、R16（偵測、安裝指令、模型預設）、D26、D28、附錄 C；版面依據 `docs/specs/T-002/agent-settings-mock.html`（使用者定版；mock 與 spec 不同的 7 處以 spec 為準，見附錄 C）；切片 S17（#120）；慢查詢 #94
- 相關人類文件：無

## 分類列與舊頁名（#120）

- `PAGES`（8 個：一般、外觀、終端、Agent、動作、插件、遠端存取、關於）只定義在 `agentpage-map.js`，`settings.js` import（`remote-wizard.test.js` 讀那裡）。
- 「模型」「帳號」兩頁與「一般」的「/clear 後自動歸檔」「Context 視窗大小」都搬進 Claude 列；**設定鍵與存檔 patch 不變**（`agent-page.test.js` 守字面）。
- 舊頁名：`resolvePage(p)`（`LEGACY_PAGES`）把「帳號」「模型」換成 `{ page:'Agent', agent:'claude', focus:'account'|'model' }`；`openSettings(p, focus)` 與頁內的 `go(p)` 都經它。`pendingFocus` 只用一次：Agent 頁強制展開那一列（`expandOf` 的 `focus`）並捲到 `[data-part=account|model]`。命令面板「設定：Claude 帳號與長效 token」＝`openSettings('Agent', { agent:'claude', focus:'account' })`，條件 `featureOn('account', 'claude')`（claude 啟用就列，不看目前分頁）。

## 一列一個 agent（`rowsOf`）

- 輸入 `info`（`/api/agents`）、`S.settings`、`status`（頁面模組層的 `{ <id>: { detect, account, checking } }`，跨重畫保留＝先畫上次結果）。
- 狀態詞（附錄 C）：沒啟用＋已安裝＝空白（`off`）；沒裝＝「未安裝」；啟用中：沒裝／版本太舊／無法執行＝warn 且 `needs`；claude＝`claudeLoginOf(/api/agents/claude/account)`（「已登入（/login）」「已登入（OAuth token）」「使用 API key」「未登入 · 按這裡登入」）；codex／gemini（有 `auth`）＝偵測回來之後 `cliLoginOf(/api/agents/<id>/account)`（#122）；偵測還沒回＝「檢查中…」。
- 開關：最後一個啟用的停用＋info「至少要啟用一個 agent」（`isLastEnabled`，伺服器也拒絕，D18）；沒啟用而且沒裝的停用；Claude 開關可按時 info 放舊的說明（`CLAUDE_TOGGLE_HINT`）。打開開關＝存 `enabled` → `POST /api/agents/detect` → 整頁 soft 重畫（其他列的開關、新對話預設、背景工作段都跟著啟用集合變）；那一列只在這次展開（模組層 `openNext`，**不寫** `cc2.agentCards`——打開開關不算手動展開，下次照 `needs`）。
- 可展開：啟用中，或沒裝（看安裝指令）。已安裝沒啟用＝不可展開（只 `locate()`）。徽章直接讀 `info.list[].badge`（`.abadge` 的 `--agent-color`；不經 `badgeFor`，那個在只啟用一個時回 null）。

## 展開規則（`expandOf`，R15、D26 (c)）

- 只啟用一個＝那一列 `forced` 展開（列頭不可點、箭頭隱藏、手動紀錄不算）；≥ 2＝`cc2.agentCards[id]`（手動）→ `needs`；零啟用＝沒裝的全部展開。不可展開的一律關。
- `cc2.agentCards`：localStorage，每台裝置各自、不寫伺服器；形狀 `{ <id>: bool, '<id>:adv': bool }`，`parseCards` 只收這兩種鍵與布林值；讀寫都 try/catch（隱私模式照常畫）。
- 非同步結果（偵測、帳號）回來只重畫那一張卡片（`refreshCard`）：焦點在那張卡片的細項裡（正在打字）就只換列頭的狀態。soft 重畫時整頁還沒掛上，`drawCard` 用 `parentNode === listEl` 判斷，不看 `isConnected`（否則卡片會重複）。

## 展開後的順序（R15 (a)）

1. **帳號區的位置**：store 的 `notice`（gemini 還沒有 `projects.json`，#87）以 `warnBox` 放最上面；沒裝＝安裝指令（`installCmds`，各一顆複製）＋「安裝好了，重新檢查」；版本太舊＝目前版本＋`upgradeCmds`＋「升級好了，重新檢查」；無法執行＝訊息＋重新檢查；多支候選而選中的不合格＝「找到多個版本」選單（`picker.urgent`）；都正常＝`accountArea(id, ctx)`。
2. **對話模型、思考強度**：claude 用 `S.models`／`EFFORTS`（只有 claude 啟用時才 `loadModels`）；其他 agent 經 `modelOptions(id, S)`：codex 在啟用且偵測過關後（開頁、「重新檢查」＝refresh）`loadAgentModels` 取本機模型目錄（#130，`loadModelsFor`；清單變了只換 `data-role="model-sel"` 那個下拉，焦點在細項裡也照樣更新），gemini 只有「CLI 預設」；`efforts` 有才列思考強度（R16）。claude 的模型下拉（對話模型、背景工作兩級）經 `claudeModelOpts(keep)`＝`modelsel-map.js` 的 `filterShown`（設定 `modelShown`，目前值一律留著）；「進階」的「顯示在選單的模型」勾選清單（#127，`shownRows`／`toggleShown`：改一項就把整份現況寫回，「新」＝表態過後清單新冒出的、「已不在清單」＝勾過但 claude 不再列；「回到預設」寫 `null`）。
3. **「進階」**（`<details>`，預設收合；`'<id>:adv'` 記手動）：claude 的 Context 視窗、/clear 自動歸檔（`caps.lifecycle.archive`）、模型清單重新取得；每個 agent 的「指令與版本」＋重新檢查、多支都合格時的選單、自訂對話模型（非 claude）、背景工作的快速模型（有 runner 的，D23）、指令路徑自由輸入（有 `requires` 的，放最下面，D28）。

## 指令與版本（`cmdViewOf`，R16、D28）

- 路徑預設不出現。`picker`＝`result.candidates` 超過一支才有，只列偵測到的路徑與版本，選了寫 `agents[id].bin` 再 POST 偵測；遠端裝置停用（伺服器也擋）。
- AC12.3：`detect.js` 的每個 candidate 多 `onPath`（PATH 上找到的＝true）。`agents[id].bin` 有值但不在 PATH 候選裡＝自訂路徑（偵測結果回來才判斷）→ 「進階」展開**一次**：第一次自動展開時寫 `'<id>:adv'=false`、這次執行中靠模組層 `advAuto` 保持展開，下次開 App 就收合；輸入框顯示原值、不清。
- 升級指令（`upgradeCmds`）：codex README 沒寫升級，用同一個管道加 `@latest`／`brew upgrade --cask codex`；gemini README 的 `@latest`／`brew upgrade gemini-cli`；claude＝`claude update`（claude 沒有最低版本，實際不會出現）。改了要同步 `tools/install.ps1` 的 `$Agents`（安裝指令那份）。

## 帳號區（`agentaccount.js`＋純邏輯 `agentauth-map.js`，#121、#122）

- 介面：`accountArea(id, ctx)`（ctx＝`{ label, account, refreshing, remote, changed(), redraw() }`）、`authAdvancedRow(id, ctx)`（「進階 → 登入方式：不指定」，已選定才有）、`fetchAccount(id, { fresh })`、`accountFresh(id)`、`lastAccount(id)`、`agentLogin(id)`、`hasAccount(id)`（Claude 的舊名照留）。端點只在 `endpointsOf(id)`，**每個請求帶 `AG(id)`＝那一列的 agent**（AC11.5）。codex／gemini 的部分見 [agents-account.md](agents-account.md)「畫面」。
- 分段是資料驅動：`/api/agents` 的 `list[i].auth.methods`；選中與圓點看 `S.settings.agents[id].authMethod`＋`creds`（存了金鑰後 `reloadSettings()` 立刻反映），狀態（登入、身份、`procs`、`env`、`keystore`）看 `STATUS[id](帳號回應)`。沒有 `STATUS[id]` 的 agent 畫佔位。三家共用：分段資料（`auth.methods`）、`authViewOf` 的判斷、`accountPart`（`st.logout`／`noLogout`／`loginHint` 決定按鈕與 ⓘ）、`credPart`、測試連線、搬進工作台；列上的狀態詞 Claude 用 `claudeStatusOf`、codex／gemini 用 `cliStatusOf`（#122）。
- 判斷全在 `authViewOf`（測在 `agent-account.test.js`）：未指定＝依 claude 優先序推斷那一段、不畫圓點、info「目前依環境決定，尚未指定」；點任何一段＝一次 `POST /api/settings` 存 `authMethod`＋toast「新開的分頁才會用新方式」；警告只在：選定 key（按量計費）、帳號登入且 `procs ≥ 2`、未指定而環境有 `ANTHROPIC_API_KEY`／`AUTH_TOKEN`、選定 token／key 未就緒（spec 列的四種，舊帳號頁的 `stale` 提示拿掉了）。外部設定：搬進工作台只在未指定時給，Machine 層與 macOS／Linux 常駐「去哪裡移除」。憑證庫不可用＝輸入框停用＋`KEYSTORE_TEXT[reason]`。「更換」只打開輸入框（存好才覆蓋）；眼睛只換 input 的 type、不重畫（重畫會清掉剛貼上的值）；送出後清空輸入框。
- 列上的狀態詞：`claudeLoginOf(acc, settings)` → `claudeStatusOf`（選定 account 看 `/login`；token／key 看 creds；未指定且有環境變數＝「外部設定（環境變數 X）」；其他照舊看 `effective`）。設定檔的 creds 形狀是 `{ tail, savedAt }`，要先換成 `{ set:true, … }`。
- 選定方式未就緒的分頁：`tabs.js` 在 `termInfo.authBlocked` 時在 pane 下方加 `.auth-blocked`（按鈕 `openSettings('Agent', { agent, focus:'account' })`）。

## info 提示（`infotip.js`，AC11.8）

- `infoTip(text, label)` → `button.info`（`aria-describedby` 指向 `span.tip[role=tooltip]`）。開合只看 `tipNext(state, ev)`：enter／focus 暫時開、leave／blur 收（釘住的不收）、tap（click）釘住／再點收、點別處與 Esc 收；同時最多一個。CSS 只看 `aria-expanded`，**不用 `:hover`**（會出現兩個）。觸控的 pointerenter 不算 hover（只認 `pointerType === 'mouse'`）。
- click 不冒泡（在列頭裡不會展開那一列）。Esc 掛 `window` capture，只在有提示開著時吃掉（早於 `layer.js` 在 document capture 關圖層的那個）。右半邊的提示加 `.tip-r` 往左開，不撐出橫向捲動。
- Agent 頁與帳號區沒有常駐說明行：一律 `irow(k, v, tip)`，不用 `settings.js` 舊的 `row(k, v, d)`（測試守 `h('div.d'` 不出現）。

## 背景工作段（`bgViewOf`，R15、R14、D22）

- 「執行」：`bgAgents`（啟用且有 runner）≥ 2 才給下拉（寫 `backgroundAgent`），一個＝「由 X 執行」、零個＝`BG_NONE_TEXT`。「模型」：有效背景 agent 是 claude＝模型清單（寫 `agents.claude.toolModel`，＝舊「AI 工具模型」）；其他＝「CLI 預設」＋段內「進階」自由輸入（寫 `agents[id].toolModel`）。
- 下方一行：`bgGaps` 依改由誰執行合併（「AI 配色、整理 commit：改由 Claude Code 執行」），沒人做得到的另一行；萃取知識換人不列。

## 手機版面

- 規則只在 `css/mobile.css` 手機區塊：列頭 ≥ 44px；開關視覺 40×22，`::before` 補到 ≥ 44 高的可點範圍（全站 checkbox 24px 的規則要覆寫）；`.info` 視覺 22px、`::before` inset -11px＝44px（全站 `button { min-height:44px }` 對它改回 22px）；「進階」summary 44px；輸入框沿用全站 16px。

## 設定頁背後的慢查詢（`core/cliquery.js`、`ui/slowget.js`，#94）

- `GET /api/models`（`fetchModels`）、`/api/plugins`＋`/api/plugins/external`（`claude plugin list`）、`GET /api/agents/claude/account`（`claude auth status` ×2）、`GET /api/agents/codex/account`（`codex login status`）會等 CLI 結束。前端走 HTTP/1.1，同一台主機最多 6 條連線，CLI 卡住時這些請求一佔滿，其他 `/api` 就排隊（改動前自檢量到 `/api/actions` 排隊 4～6 秒）。
- `cliquery.js`：`spawnTracked`／`runTracked`／`runTree` 讓子行程自成 process group，逾時、取消、伺服器 `shutdown`／行程 `exit` 時 `killTree` 整組 SIGKILL（Windows `taskkill /T`），不等 close 就回；`killAll` 只碰還沒 close 的（防 pid 重用）。使用者：上面的唯讀查詢、claude／codex 登出與測試連線、`keystore.js`、runner 的 `runChild`（`spawnTracked`）、`remote.js` 的 tailscale（`runTree`＋`track:false`，不進 `killAll`；見 `remote.md`）。安裝插件、更新、token 實測、登錄檔照舊 `account.run`。`verbatim` 選項給 Windows `.cmd`（沒給＝spawn 選項與改動前相同）。
- `createFlights()`：同 key 進行中共用一份；已取消的 signal 直接 reject、不開新的。帶 `signal` 的呼叫者全取消才中止底下那份；**不帶 signal 的（安裝／移除 job）會釘住**，HTTP 那端取消不會殺掉它在等的查詢。失敗、逾時、取消的立即移出，不快取。
- 快取：`plugin list` 成功結果從完成起留 10 秒（key＝執行目錄，project scope 各一份），`claudeOp`／`externalOp` 結束時 `dropLists()`；模型清單留到 claude 執行檔的指紋（realpath＋mtime＋size，`createModelCache`）變了或 `refresh` 才重問——claude 會在工作台開著時自動更新；指紋在 spawn 前取，讀不到指紋當沒變，自動重問失敗回舊清單；`auth status` 只共用不快取（key＝憑證值的雜湊）；`codex login status` 以 `[bin, CODEX_HOME]` 共用、不快取。
- 逾時：唯讀查詢一律 `queryTimeout()`＝20 秒（只讀本機設定，正常幾秒；給慢機器冷啟動約 5 倍餘裕），`CC_CLI_TIMEOUT_MS` 只給測試縮短。會改東西的照舊 120～300 秒。
- 路由用 `abortOnClose(res)` 把「瀏覽器先關掉請求」轉成 signal；`/api/plugins` 在 list 回來**之後**才讀設定（共用期間開關過的插件照最新的回）。
- 前端 `slowGet`（`ui/slowget.js`）：同網址還在等就共用（同一頁重點、重畫不重送）；換頁或關設定 `abortSlow()`，中止的回 `{ aborted:true }`、頁面函式直接結束；資料變了（`plugins-changed`、存／移除金鑰）帶 `fresh` 中止舊的再送。`store.loadModels` 進行中共用（要 refresh 而進行中的不是 refresh 才另送）；開 App 時那個 `/api/models` 不屬於設定頁、不中止（最多一條連線、20 秒逾時）。

## 自檢

- 截圖與量測腳本的作法：`node v2/test/fixtures.js <空資料夾>`、改寫 `v2-settings.json` 的 `agents`／`theme`，`CC_NO_FIRST_RUN=1`、`CC_CLAUDE_BIN=v2/test/fake-claude-cli.cjs`＋`FAKE_CLI_MODE=reply`（否則會跑本機真的 `claude auth status`）、`CC_CODEX_BIN`／`CC_GEMINI_BIN` 指到假 CLI 或不存在的絕對路徑（＝未安裝）、`FAKE_CODEX_VERSION=0.0.1`（＝版本太舊）、拋棄式 `CODEX_HOME`／`GEMINI_CLI_HOME`；不改 `HOME`。`CC_BOOT_SHOT_SCRIPT` 的 `js` 步驟量 `.ag-card` 的 `open`／狀態／開關、包住 `fetch` 記 `/api/settings` 的 patch；info 的 hover／focus 用 `dispatchEvent`（視窗在背景時 `el.focus()` 不一定觸發 focus 事件），Esc 測試前要先有提示開著（否則 Esc 會關掉整個設定）。多支候選不靠改 PATH 做（設了 `CC_*_BIN` 就不掃 PATH），用 `createDetector` 注入在 `agent-page.test.js` 驗。

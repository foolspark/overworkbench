# 多代理：TuiProfile、注入、動作目錄與釘選 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改「送進 PTY 的位元組」與動作清單。上限 150 行。入口與 adapter 形狀見 [agents.md](agents.md)。

## 範圍

- 涵蓋：`v2/core/agents/{claude,codex,gemini}/tui.js`（`TUI`）與 `catalog.js`（`CATALOG`）、`v2/core/pty.js` 的 `_trackLine`／`_unwrapPaste`／`isNewSessionLine`／`termInfo`、`v2/core/actions.js`（`APP_ACTIONS`、`allActions`）、`v2/core/settings.js` 的 `normalizePinsByAgent`／`mergePinsByAgent`／`normalizeAction`、`v2/core/migrate.js` 的舊模板去重、`v2/server/routes/misc.js` 的 `/api/actions`／`/api/state`、前端 `v2/web/js/tui-map.js`（純邏輯）、`store.js` 的 `tabTui`／`loadActions`／`preloadActions`／`savePins`／`actionsReady`、`tabs.js`（Shift+Enter、Ctrl+Enter、`trackDraft`、`inject`、貼圖）、`softkeys(-map).js`、`ui/{actionbar,palette,inspector,settings}.js`、`app.js` 的 bus `active`／`agent`
- 測試：`tui-profile.test.js`（profile 值、純函式、`nextDraft` 對舊 `trackDraft` 的隨機比對、追行）、`agent-settings.test.js`＋`agent-actions.snap.json`、`agent-gate.test.js`（動作歸屬）；端到端位元組 `tui-bytes.boot.json`＋`tui-bytes.mjs`＋`tui-bytes.snap.json`（錄法在 `tui-bytes.mjs` 檔頭）
- 重錄：claude 的位元組 `node v2/test/tui-bytes.mjs <log> --update`；動作清單 `CC_SNAPSHOT_UPDATE=1 node --test --test-name-pattern=基準 v2/test/agent-settings.test.js`。只在刻意改動時。

## 設計決策

- TuiProfile 是**純資料**（可 JSON 序列化、deep freeze），決策全在前端 `tui-map.js` 的純函式（D4：前端不 import adapter）。三家的實際值在各自 `tui.js`，旁邊有依據註解；這裡只寫形狀與規則。
- 寧可不送也不送別家的按鍵：claude 的 `\x13`（Ctrl+S）在 codex 是 history、gemini 是 mouse mode；`\x18`（Ctrl+X）在 gemini 開外部編輯器（AC3.2）。所以缺欄位＝不支援，不退回 claude 的值。
- 內建「對話」動作用 canonical（`key`＝按鍵名、`cmd`＝指令名），執行與顯示時查分頁的 profile；查不到＝這個 agent 不支援、不顯示。同語意的動作在各家目錄用同一個 canonical（例 gemini 的 `compact` 對到 `/compress`），canonical 名稱不必等於指令名。

## TuiProfile 形狀（`adapter.tui`）

| 欄位 | 意義 | 缺席時 |
|---|---|---|
| `keys.stash` | inject 前暫存輸入框草稿的鍵（送出後 TUI 自己還原；只有 claude） | 不送 |
| `keys.sendNow` | Ctrl+Enter 的和弦，陣列每塊分開送（間隔 `CHORD_GAP_MS`） | Ctrl+Enter 送 `\r` |
| `keys.newline` | Shift+Enter 與手機鍵列「換行」 | Shift+Enter 交給 xterm（＝送出）、鍵列不送 |
| `keys.killLineStart` | macOS ⌘⌫：刪到行首（claude：Ctrl+U；#140） | ⌘⌫ 交給 xterm（＝一般 Backspace） |
| `input.box` | 輸入框畫法；`'rules'`＝上下各一條整列框線、第一列有提示符號（claude）。有才做點擊定位與 ⌘↑↓／Ctrl+Home／End 跳頭尾（#140） | 不做 |
| `keys.cycleMode`／`keys.interrupt` | 動作 `*-mode`（`key:'cycleMode'`）／只是資料，沒有呼叫端 | 動作不顯示 |
| `paste.wrapInject` | inject **單行**也包 bracketed paste（codex、gemini：paste-burst）。多行一律包、`pastePaths`（貼圖與上傳的路徑）一律包，都與這欄無關 | 不包 |
| `paste.imagePath` | 貼上的圖檔路徑會被當成圖片；`=== false` 時貼圖直接 toast | 允許 |
| `timing.submitGapMs` | 「本文 → Enter」的間隔，**不論有沒有包都蓋掉**共用值（codex、gemini＝250） | `SUBMIT_GAP_MS`（30）／包了用 `SUBMIT_GAP_PASTE_MS`（120） |
| `newSessionCommands` | `[{ cmd, args }]`：送出這行＝開新 session；trim 後整行等於 `cmd`，或 `args` 時以 `cmd + ' '` 開頭 | 不重綁 |
| `commands` | canonical → slash 文字（`compact`、`clear`、`context`、`model`…；各家可多自己的鍵） | 那個 canonical 不支援 |

- 共用間隔在 `tui-map.js`：`STASH_GAP_MS=60`、`SUBMIT_GAP_MS=30`、`SUBMIT_GAP_PASTE_MS=120`、`CHORD_GAP_MS=30`。
- 新 agent 缺的鍵就不寫（不要寫空字串以外的佔位）。

## 資料怎麼到前端

- 伺服器把 `t.tui` 放進 `termInfo`（`pty.js` 的 `pub`：`started`／`replay`／`term`／`hello.terms[]`／`/api/conversations` 的 `terms`），前端 `createTab({...info})` 後是 `tab.tui`、`tab.agent`；遠端前端拿同一份。`pub` 送 `tui: t.tui ?? null`。
- 沒有作用中分頁時（命令面板、設定 → 動作）用 `/api/actions` 回的 `tui`（`S.actions.tui`，屬於 `S.actions.agent`）。`allActions` 對「有 adapter 但沒有 tui」回 `null`、不認得的 agent 退回 `LEGACY_AGENT` 的。
- **前端取 profile 一律 `store.js` 的 `tabTui(tab)`**＝`tuiFor(tab, S.actions.tui, S.actions.agent)`：
  - `tab.tui` 不是 `undefined` → 用它（`null`＝這個 agent 沒有 profile，不支援）。
  - `tab.tui` 缺席而分頁的 agent 與 `S.actions.agent` 不同（切分頁後還沒重抓）→ `null`。
  - 兩邊都沒有 agent（#77 之前的舊 server：改 web 只按 Ctrl+R 的常見情況）→ `S.actions.tui` → `LEGACY_TUI`。
- `LEGACY_TUI` 是前端唯一一份 profile 副本、只給舊 server，**必須與 `agents/claude/tui.js` 的 `TUI` 逐欄相同**（`agent-compat.test.js` 比對）；改 claude 的 profile 兩邊一起改。

## 前端純函式（`tui-map.js`）與呼叫端

- `resolveAction(action, tui)` → `{ key }`｜`{ text, submit }`｜`null`；優先序 `key`（查 `tui.keys`）→ `cmd`（查 `tui.commands`）→ `text`。`runAction` 換成 `{ ...a, ...r }` 再走 `feed`（按鍵型，不經 `inject`、不送暫存鍵、不補 Enter）或 `inject`（文字）。
- `actionsFor(list, tui)`：看得到的動作（順序不變；`cmd` 動作補上 `text` 給提示與搜尋）。動作列、命令面板、「更多」都經 `palette.js` 的 `visibleActions()`，**`actionsReady()` 為假時回 `[]`**（不列上一個 agent 的釘選與 Skills）。
- `injectPlan(text, tui, { submit, draft })` → `[{ d, wait }]`：暫存鍵（`submit && draft !== false && keys.stash`）→ 本文（多行或 `wrapInject` 才包 `\x1b[200~…\x1b[201~`）→ `\r`。`inject()` 經 `runPlan` 直接 `wsSend`（**不經 `feed`**：不進貼上去重、不進 `trackDraft`），送完 `tab.draft = true`。
- `sendNowPlan`（Ctrl+Enter，經 `feed`）、`newlineKey`（Shift+Enter）、`imagePasteOk`、`tuiCommand(tui, name)`（資訊欄的壓縮、`#usage` 選單、模型選單、色塊的 `color`）、`nextDraft`（`trackDraft` 的判斷；`feed()` 仍是唯一咽喉）、`softKeySeq(id, { appCursor, tui })`（`tui` 不是 `undefined` 時「換行」查 `keys.newline`）。

## 桌面輸入框快速移動游標（#140）

- 純邏輯 `cursorjump-map.js`（測試 `cursorjump.test.js`），接線在 `tabs.js` 的 `cursorKey`／`wireClickMove`／`clickMove`，送出一律經 `feed()`，方向鍵與 Home／End 序列取自 `softKeySeq`（跟 DECCKM）。
- 依據是 claude 2.1.332 執行檔裡的按鍵處理（未實機驗證）：ctrl／meta＋←→ 已是跳詞、meta／ctrl＋Backspace 已是刪詞，**不攔**（xterm 送 `ESC[1;3D`、`ESC[1;5D`、`ESC DEL`）。⌘（superKey）組合 xterm 不送，所以 ⌘←→＝Home／End（任何有 profile 的 agent）、⌘⌫＝`keys.killLineStart`。
- 跳整段頭尾（⌘↑↓、Windows Ctrl+Home／End）與單擊定位要 `input.box`：從游標列往上下找框線得到框界（`inputBox`：框線要畫滿整列六成以上；往上找到的框線下一列沒有提示符號就繼續往上），**一次送一下** ↑↓、等重畫（`waitMoved`：游標動了而且輸出安靜 40ms）看實際落點再走下一步（`rowStep`，到了或再走會出框就停：第一列按 ↑ 會叫出歷史），再 Home／End 或在同一列按字元數送 ←→（全形字一下）。**不連送 ←**：空框時 claude 的 ← 有「再按一次 ←」的雙按動作。找不到框（權限詢問、選單）⌘↑↓ 不攔，免得 Home／End 動到選項。
- 單擊只認滑鼠、同一點、沒選取、`detail===1`，等過 250ms 雙擊間隔才動（期間再按下就取消）；`following(t)`、終端開了 mouse tracking、Terminal 分頁都不動作。有框的分頁關掉 xterm 的 `altClickMovesCursor`（它按格數算）。
- 前提：xterm 游標停在 claude 的插入點（claude 為了 IME 會擺過去）；找不到框就不動作。已知限制：輸入框高到內部捲動時 ⌘↑ 只到看得到的第一列；輸入內容裡畫滿整列的框線字元會被當成下框線；claude 若把 Tab 畫成多格空白，點在它後面會多算幾下。

## `pty.js` 追行（伺服器端唯一讀 `t.tui` 的地方）

- `write()` 逐字元追當前這一行，Enter 時 `isNewSessionLine(line, t.tui)` 為真就 `_newSessionLine`（之後的綁定見 agents-session.md；選路徑看 **caps** 不看 tui，測試會把測試用 profile 塞給 claude 終端）。沒有 tui 的終端一律不觸發。
- `paste.wrapInject` 為真時先 `_unwrapPaste`：`\x1b[200~…\x1b[201~` 換成內容；**內含換行的貼上整段換成一個控制字元**（作廢這一行：多行內容最後一行剛好是 `/clear` 不算）；跨多次 `write()` 的貼上記在 `t.paste`，超過 `PASTE_KEEP` 字作廢。**claude（`false`）不可剝**：否則使用者貼上的 `/clear` 會開始觸發重綁。

## ActionCatalog（`adapter.catalog`）與 `allActions`

- `catalog = { actions: [{ id, icon, name, key|cmd, group, desc? }], defaultPins }`（deep freeze）；`desc`／`submit`／`builtin` 由 `actions.js` 的 `builtin()` 統一補。claude 目錄＝改動前 `BUILTIN_ACTIONS` 的前 8 顆（`b-*`，id、文字、順序不變，舊 pins 只認 id）；codex `x-*`、gemini `g-*`。
- 刻意不收：codex `/new`（git repo 內跳 worktree 選擇器，注入會卡住——但追行仍認它）、`/rollout`；gemini `/restore`、`/quit`；兩家的 `/resume`、`/fork`、`/chat resume`（同一個 TUI 裡換 session，分頁不跟過去）。**加指令要同時加進 `tui.js` 的 `commands` 與目錄**。
- `defaultPins` 只放自己目錄的動作（claude 的可以含 App 動作 id，濾掉不在清單上的）；App 動作有的屬於 claude 專屬插件。
- `APP_ACTIONS`：與 agent 無關的純文字動作（`b-resume-handoff`、`b-wrap`、`b-review`、`b-test`、`b-explain`、`b-kb-extract`），外加 **App 型動作**（帶 `app`、不帶 `text`；`b-terminal`＝開 Terminal，見 `terminal.md`；`b-relay`＝傳給…，見 `relay.md`）：`resolveAction` 回 `{ app }`、任何 tui（含 null）都看得到，`palette.js` 的 `runAction` 直接執行、不送進 PTY。Terminal 分頁只列 App 型動作（`tui-map.js` 的 `shellActions`）。新增內建動作要出現在已存過的釘選上時，把 id 加進 `migrate.js` 的 `NEW_PINS`（啟動時 `addNewPins` 每個 id 只補一次，記在 `state.pinsAdded`）；改了清單要重錄 `agent-actions.snap.json`。`BUILTIN_ACTIONS`／`DEFAULT_PINS` 只是舊名（migrate 去重與測試用）；**組清單一律經 `allActions`**。
- `allActions(agent)` → `{ list, pins, tui, agent, custom }`，`id = agent || defaultAgentOf(se)`（**沒帶 header 也以預設 agent 過濾**，清單與 pins 一定屬於同一個 agent；零啟用＝`{ list:[], pins:[], tui:null, agent:null }`，#112）：
  - `list`＝目錄 → App 動作（插件開著才列）→ 自訂動作 → Skills（`caps.skillsDir` 才列；路徑 `home.skills`），再過 agent 閘（動作自己的 `agents` 優先，否則繼承插件 manifest，見 agents.md「閘控」）。不認得的 agent：沒有目錄、沒有 Skills、`defaultPins:[]`。
  - `pins`＝`state.pinsByAgent[id]`，**沒有那格**才用 `catalog.defaultPins`，再濾掉不在 `list` 的。`custom`＝所有自訂動作（不依 agent 過濾）：設定 → 動作的 `actionEditorGroups` 用，標了別的 agent 的也能編輯刪除（標 `other`、不能在這裡釘）。
- 自訂動作可帶 `agents:[…]`（`normalizeAction` 只收合法 id）；畫面沒有這欄，`editAction` 存檔時把原值帶回去。

## 釘選與切分頁

- `state.pinsByAgent = { [agent]: [動作 id] }`：**沒有鍵＝沒存過（用預設）、`[]`＝使用者清空**，兩者不可混，不要把預設值寫進 state。遷移：`normalizeState` 把舊 `pins` 搬成 `pinsByAgent.claude`，落檔時再鏡射回 `pins`（見 agents.md「設定與遷移」）。`POST /api/state` 經 `mergePinsByAgent` 只換送來的那幾格（`null`＝刪掉那格）；舊 `pins` 鍵不收。刪除自訂動作會清掉每格裡的 id。
- 前端唯一寫入口 `savePins(next)`：寫回 **`S.actions.agent`**（這份清單所屬，不是存檔當下的 `curAgent()`），再 `loadActions()`。`togglePin`、動作列拖曳、「更多」、設定 → 動作都走它。拖曳排序只重排看得到的那幾格。
- 切分頁：`app.js` 在 bus `active` 呼叫 `setTabAgent(tab.agent)`；`curAgent()` 真的變了才發 bus `agent`（→ `loadActions()`）。`setTabAgent` 先從 `actionsCache`（每個 agent 一份，記憶體）**同步**換上那份並發 `actions`。`loadActions` 用序號：比已套用的舊就丟；回應的 `agent` 已不是目前分頁的只進快取。
- **預先載入**（`preloadActions`，#92）：`preloadTargets`＝已啟用、不是目前分頁、快取沒有也沒在送的 agent；只寫快取、不動 `S.actions` 與序號（例外：回來時已切到它而 `actionsReady()` 仍假，就先套上）。`app.js` 在 `boot` 第一次 `loadActions` 之後與每次 bus `settings` 呼叫。只啟用 claude 時 `[]`，不多打請求。
- 為什麼要預先載入：自檢環境裡假 claude 不回 `plugin list`／`auth status`／模型清單，六條請求佔滿 Chromium 對同一 host 的連線上限，第一次切分頁的 `/api/actions` 在瀏覽器裡排隊數秒。伺服器端本身 1～13ms，沒有改它。真 claude 的 CLI 卡住時任何 `/api` 都會這樣排隊（沒處理）。

## 已知限制

- 沒有 `keys.newline` 的 agent：Shift+Enter 交給 xterm（送出）而鍵列「換行」不送，兩者不一致；三家都有填，出現沒有換行鍵的 agent 時要再決定。
- 第一次切到某 agent 而那次 `/api/actions` 失敗（且沒預先載入到）：動作列只剩「更多」，直到下一次重抓。快取的清單可能舊（之後關了插件），切過去時先頂上、重抓後蓋掉。
- `tui-bytes.boot.json` 沒有點色塊的步驟：要守 `/color` 的位元組回歸時加進去並照檔頭 `--update`（應得 `\x13`、`/color green`、`\r`）。
- codex／gemini 的 250ms、gemini 的 `\x1b\r` 與 `wrapInject` 都待真 CLI 實機確認（退路寫在各自 `tui.js` 的註解與 agents.md「已知限制」）。

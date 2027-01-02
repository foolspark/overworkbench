# 多代理：對話存檔、清單、新 session 綁定、convmeta — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改 SessionStore 與綁定。上限 150 行。入口與 adapter 形狀見 [agents.md](agents.md)。

## 範圍

- 涵蓋：`v2/core/agents/{claude,codex,gemini}/store.js`、`claude/jsonl.js`、`codex/rollout.js`、`gemini/chat.js`、`agents/fsread.js`、`v2/core/bgsessions.js`（背景 session 黑名單）、`v2/core/conversations.js`（`scanAll`／`activeStores`／`storeOf`／`lifecycleOk`／歸檔類／`rename`）、`v2/core/pty.js` 的綁定與重綁、`v2/server/watchhub.js` 的 `storeWatch`、`v2/server/index.js` 的 `onRebind`／`autoNamer`／`resolveStart`、`v2/core/cleararchive.js`、`v2/core/convmeta.js`、`v2/core/autotitle.js`、`v2/server/routes/conversations.js`（歸檔類守門、`/color`、`/autotitle`、`/usage`）、前端 `tabs.js` 的 `ws:rebind`、`ui/inspector.js`（色塊、`noRecordText`）、`agents-map.js` 的 `resumeBlocked`
- 測試：`sessionstore.test.js`＋`sessionstore.snap.json`（claude 清單／全文／搜尋／用量的零差異基準）、`agents-store.test.js`（codex store、綁定、唯讀間諜）、`gemini-agent.test.js`、`gemini-runner.test.js`（黑名單）、`convmeta.test.js`、`agent-readonly.test.js`、`core.test.js` 的 pty／歸檔測試
- 重錄 claude 基準：`CC_SNAPSHOT_UPDATE=1 node --test v2/test/sessionstore.test.js`（只在刻意改清單內容時）

## 設計決策

- 存檔在哪、長什麼樣只有 store 知道。**呼叫端絕不自己 `basename`／`join(root, id + '.jsonl')`**：codex 的 id 是檔名尾段、gemini 檔名只有 id 前 8 碼。
- **非 claude 的存檔一律唯讀**（R10）：codex／gemini 的 store 與解析檔只有讀檔呼叫；改名、顏色寫工作台自己的 `cc-client/convmeta.json`。測試用間諜包 `fs`／`fs/promises` 證明 App 對 `CODEX_HOME`／`GEMINI_CLI_HOME` 零寫入、fixture 指紋不變。
- 沒啟用的 agent 的存檔**連 `existsSync` 都不做**：`activeStores(se)`＝`se.agents[id].enabled === true` 的（claude 也一樣，#112）；`se` 省略或 `null`＝一個都沒有（fail-closed，#115；`scanAll()` 省略 `stores` 時自己讀設定）。規則在 agents-enable.md。清單、存檔監看、`notice()` 都走這條。
- claude 的標題不寫 convmeta：否則之後終端裡的 `/rename`、claude 自己寫的 `ai-title` 會永遠被蓋掉（spec 只給顏色回寫）。

## SessionStore interface（`adapter.store`，凍結物件）

| 成員 | 輸入 → 輸出 | 失敗時 |
|---|---|---|
| `agent` | adapter id（清單記錄的 `agent`） | — |
| `roots()` | `[{ dir, recursive, match, resync? }]`：server 對每個 `fs.watch`，相對路徑 `match` 就 `index.touch()`＋廣播 changed；`resync`＝這個檔變了要重算監看 | 目錄不存在＝那次不監看，下次 sync 再試 |
| `sessionIdOf(rel)` | 監看到的路徑 → session id｜`null`（給 `terms.noteFileChange`；`parse` 失敗時當記錄 id） | `null` |
| `list()` | `[{ file, state:'recent'\|'archived', folder?, legacy?, legacyFolder? }]`；`folder` 沒給由 `scanAll` 用 `folderOf(cwd)` 算 | 讀不到的略過 |
| `titles()`（選填） | `Map<sessionId, title>`：獨立索引的原生名稱，每次掃描疊到清單副本，`titleSource:'native'`，不進 rollout 快取；App convmeta 標題優先 | 缺檔／讀不到回空 Map |
| `parse(file, prev)` | 記錄資料；`prev`＝同 agent 上次的結果（增量沿用） | 會拋；`scanAll` 記一筆 `error` 記錄 |
| `fileOf(cwd, id)` | 那個 session 的檔（存在才回） | `null` |
| `follow(file)` | `{ sessionId, file\|null }`：agent 自己把對話接續到的下一個 session（一跳） | `null`，不拋 |
| `clearedFrom(file)`（選填，只有 claude） | `{ from, settled }`｜`null`：檔頭（第一則訊息前）的 `derived-from` 裡第一個 `via:'clear'` 的 id＝這檔是哪筆 `/clear` 出來的；`settled:false`＝剛建還沒寫到，下次寫入再看 | `null`（讀不到） |
| `snapshot(cwd)` | 不透明快照（只交回 `newSessionSince`） | 不拋；讀不到＝空快照 |
| `newSessionSince(cwd, snap)` | `[{ sessionId, file, born }]`：快照後才出現、屬於這個 cwd，依建立時間由早到晚 | `[]` |
| `messages(file, q)`／`search(file, q)`／`usage(file)`／`excerpt(file)` | 全文（截 8000 字、標 `hit`）／`{count, snippet}`／`{ tokens, model, contextWindow? }`／摘錄 | 拋（路由 500）／`null`／`null`／`''` |
| `rename(conv, title)`（選填） | 有＝寫進自己的檔（claude append `custom-title`）；沒有＝`conversations.rename` 寫 convmeta | 拋 |
| `noteTouches(text, cwd, acc, { isNote })`（選填） | 「相關筆記」：從一段完整的存檔行抓碰過的檔，就地 push 進 `acc.uses`（`{ id, path, ts }`）回傳 `acc`；`core/notes.js` 的 `touchesOf(file, cwd, collector)` 增量餵文字（claude 沒有這個成員，用 `notes.js` 自己的 jsonl 解析：Read／Write／Edit 的 `file_path`（可靠）＋Bash 的 `command` 走同一支 `commandReads`（候選）＋回覆文字的絕對路徑（候選，`mention`）＋`subagents/*.jsonl` 的 Write／Edit（可靠））。codex（`codex/notes.js`）＝apply_patch 標頭（可靠）＋指令裡讀的檔；gemini（`gemini/notes.js`）＝`read_file`／`write_file`／`replace` 的 `file_path`（可靠）＋`run_shell_command` 讀的檔。「指令裡讀的檔」共用 `agents/notescan.js`：只收讀寫檔指令（cat／sed／head／rg／python／node…）的參數，略過 glob 與 `-g` 這類樣式；一段開頭的 `cd <目錄>` 改之後的相對路徑基準，`f=路徑` 之後的 `$f`／`${f}` 換成該路徑（賦值本身不算），回成候選 `maybe:true`，存在與否由 `notes.js` 每次回清單時判斷；codex 的相對路徑以那次呼叫的 `workdir` 為準；gemini 同一 id 之後變成 error／cancelled＝記進 `acc.failed`。路由 `features/notes/server/notes.js` 另擋「這筆對話的 agent 沒啟用」（manifest 宣告三家，claude 關掉時 `convGate` 會放行 claude 的對話）| 不拋（解析不了的行略過） |
| `notice()`（選填） | 設定頁「對話存檔」列的提示字串｜`null` | — |

- claude store 的專屬成員（不屬於 interface）：`sidecarOf(file)`／`restoreTarget(conv)`（歸檔路徑規則，`conversations.js` 只負責搬檔、回收區與 `assertLifecycle`；`caps.lifecycle.archive=true` 的 agent 才需要）、`withResumableCopy(conv, fn)`（萃取知識把 jsonl 複製到拋棄式 cwd 再 resume）。
- `excerpt()` 現在沒有呼叫端（AI 命名改用 `messages()`），interface 仍保留。
- store 出錯不可讓行程崩（#90）：計時器與監看回呼裡呼叫 store 的地方一律 try/catch＋只 `console.warn` 一次。新增呼叫點照同一招。

## 三家的存檔

| | claude | codex | gemini |
|---|---|---|---|
| 位置 | `CLAUDE_HOME/projects/<folder>/<id>.jsonl`；歸檔 `cc-client/archive/conversations/`、舊版 `archive/`、`trash/` | `CODEX_HOME/sessions/YYYY/MM/DD/rollout-<時間>-<uuid>.jsonl`（`CODEX_HOME` 預設 `~/.codex`，桌面版 thread 也在這） | `<家>/tmp/<slug>/chats/session-<UTC>-<id 前 8 碼>.jsonl`，`<家>`＝`$GEMINI_CLI_HOME/.gemini` 或 `~/.gemini` |
| cwd 從哪來 | 檔內 `cwd`（資料夾名不可逆） | 第一行 `session_meta.payload.cwd` | `projects.json` 的 `{ <cwd>: <slug> }`＋`tmp/<slug>/.project_root` 二次驗證（`sameDir` 含 realpath） |
| `roots()` | `projects/`（遞迴，`.jsonl`／`.md`） | `sessions/`（遞迴）＋ `CODEX_HOME`（非遞迴，只認 `session_index.jsonl`） | `<家>`（只認 `projects.json`，`resync`）＋每個專案目錄（遞迴，只認 `chats/session-*.jsonl`；`chats/` 要到第一句才建立） |
| id 對照 | 檔名 | 檔名尾段 uuid；`idFile` 表給 `fileOf` | parse／`fileOf`／`newSessionSince` 讀 metadata 時記「檔 → id」，`sessionIdOf` 查表 |
| `follow` | 舊檔尾 `continued-in` | `null`（`forked_from_id` 是分叉不是接續） | `null` |
| `snapshot` | 那個 cwd 資料夾的檔名（非同步） | **呼叫當下同步讀**前後一天的日期資料夾（本地與 UTC） | 呼叫當下同步讀這個 cwd 專案的 `chats/` |
| 不讀 | — | `*.jsonl.zst`、`archived_sessions/`（`session_index.jsonl` 只讀名稱，不列對話） | `projects.json` 沒列的 tmp 目錄（舊 sha256）、`.json`、logs |
| 多的欄位 | `colorMark`（只交給 convmeta） | `originator`、`cliVersion`、`turnEndTs` | `resumable` |
| `usage` | 最後一輪 tokens（分母走 relay）；最後一筆用量之後有 `compact_boundary` 時改用 `compactMetadata.postTokens`（標 `compacted`），沒有 postTokens 回 `tokens:null`＋`pending`（徽章顯示「已壓縮」） | 最後 `token_count` 的 tokens 與 `model_context_window` | `null` |

- 解析一律檔頭 64KB＋檔尾 128KB；codex 檔尾找不到使用者訊息時最多往回 4MB（`SCAN_BACK_MAX`），不整檔讀。全文／搜尋整檔讀。codex 訊息優先 `event_msg` 的 `user_message`／`agent_message`，整份沒有才退 `response_item`（略過 `<environment_context>`）。gemini 同一個訊息 `id` 以最後一次為準、沒有 `type` 的行略過；`kind` 不是 `main` 的不給 `newSessionSince`（清單照列）。
- 讀別家家目錄的 env（`CODEX_HOME`、`GEMINI_CLI_HOME`）**每次呼叫才讀**：測試在 import 之後才設也生效。

## 清單（`scanAll`）

- 合併 `activeStores(se)` 的 `list()`（註冊順序）。`parse` 給 `sessionId, cwd, title, titleSource, preview, color, colorSrc, firstTs, lastTs, promptTs, replyTs, model, bytes`（新 agent 至少 `sessionId`／`cwd`／`title`／`preview`／`promptTs`／`firstTs`，其餘 `null`）；`scanAll` 加 `agent, id, file, state, legacy, folder, mtimeMs, size, activeAt`，之後 `projectCwd, project, handoff`。
- **背景 session 黑名單**（D24，#119）：`core/bgsessions.js` 的 `cc-client/bg-sessions.json`（`{ v:1, items:[{ agent, id, at }] }`，`keyOf` 驗 agent＋UUID、上限 500 丟最舊、`Store` 原子寫入）記 runner 跑背景工作留下的 session（gemini `-p` 不能不保存）；`scanAll({ bg })` 在 `seen.add` 之後才跳過（清單快取照留，不會每次重新解析），`bg:null`＝不過濾。`add()` 同步進記憶體、寫檔在背景（失敗只 warn），檔案只讀第一次；server 用 `onAdd` 接 `convChanged`；`pty.js` 的 `_findWatched`（`/clear` 後綁新 session）也略過黑名單裡的 id（spec／一次問完的背景工作會在專案 cwd 留 chat 檔）。不刪別家的檔。
- `activeAt`＝`promptTs` → `firstTs` → mtime。同 id 多處只留生命週期最前面的（recent 優先，再看 mtime）。不給 `folder` 的 agent 與同 cwd 的 claude 對話同一組。
- 清單索引 `cache/cc-client-v2-index.json` 版號 8（`CACHE_V`；v8 claude 記錄多了 `apiTs`／`compact`，T-025）：`items[file] = { sig:'<mtimeMs>:<size>', agent, data }`；`agent` 不符也重新解析。convmeta 的 title／color 疊在副本上、**不寫進快取**。
- **mayVanish**（gemini 空 session 結束時自刪）：stat 後 parse 前 `ENOENT`、而且 `caps.store.mayVanish` → 不列、從快取拿掉（其他 agent 照舊記 `error` 記錄）。分頁那邊資訊欄寫「結束時已被 agent 自己刪除」。
- **resumable**（只有 gemini 有這個鍵；`=== false` 才擋，沒有＝可接續）：至少一則內容非空的 user 訊息或有內容／`toolCalls`／`thoughts` 的 gemini 訊息。`v2/server/wshub.js` 的 `resolveStart` 拋 `RESUME_EMPTY`（不 spawn）；前端 `openConversation` 先看 `tabOf`（開著就切過去），否則 toast 不開分頁；側欄列加 `dim noresume`。

## 存檔監看（`server/watchhub.js` 的 `storeWatch`）

- `sync()`：`activeStores(設定)` 的每個 `roots()` 以 `${agent}\0${dir}` 比對現有 watcher：多的關、少的開、沒變的不動（存設定不中斷 claude 的監看）；排隊執行、不拋。`trustMs` 有 watcher＝10 秒、沒有＝1.5 秒。同時 `terms.dropNewSessionWatches(active)`：停用的 agent 的分頁綁定監看一併收掉（永久，再啟用也不補）。
- 何時 sync：啟動、`/api/settings` 改到 `agents`、`rebind` 的 `reason:'bind'`（第一次寫出存檔時資料夾可能剛建立）、`resync` 的檔變了（300ms 與 2 秒後各一次）。`fs.watch` 的 `'error'`：記一次 log、關掉、拿掉、`index.touch()`。

## 新 session 綁定（R9）與重綁

| 情況 | 路徑（`pty.js`） | 計時 |
|---|---|---|
| 新對話、`preassignSessionId=true`（claude、gemini） | 不綁：`sessionId` 一開始就有 | — |
| 新對話、`false`（codex） | `start()` 在 **spawn 前**拍快照 → `_watchNewSession`，`sessionId:null`、標題「新對話」 | 有 `prefill` 或 `sessionFileOn!=='firstMessage'` 一開始就計時；否則閒置到第一次送出 |
| 送出 `newSessionCommands`、`sessionFileOn==='firstMessage'`（codex、gemini） | `_newSessionLine` → `_watchNewSession(t, { armed:false, from:t.sessionId, reason })` | `/clear` 那下只拍快照；**下一句送出**才重拍並起算 |
| claude `/clear`（不論怎麼打：補全選單、Tab、貼上） | 監看到沒有終端接著的新檔 → `noteFileChange` → 300ms → `_checkClearChild`：`store.clearedFrom` 指向某個活著的分頁的 id 就重綁（每個 id 判定一次，`clearSeen`） | — |
| 送出 `newSessionCommands`、`'spawn'`（claude，備援） | `_beginClearWatch`（`clearedFrom`／`clearSnapshot`，與上面的 `t.newWatch` 完全分開）；`_findNewSession` 跳過檔頭寫明是別的 session 清出來的檔；await 之後已被 `_checkClearChild` 綁好就收手 | 從 `/clear` 當下起算 |
| claude 自己換 session（`continued-in`） | 監看到寫入 → `noteFileChange` → 400ms 合併 → `followContinued`（`store.follow`，最多 5 跳） | — |

- 共通：800ms 第一次查、之後每秒，`CLEAR_REBIND_MS`（90 秒；`TermManager` 的 `rebindMs` 只管 `_watchNewSession`，測試可縮短）。候選＝`newSessionSince` 裡第一個不是舊 id、沒被其他終端佔用的；`_watchNewSession` 的「佔用」在 await 之後才算、到設定 `sessionId` 之間沒有 await（兩個分頁不會綁同一筆，但一秒內同時送出可能互換）；claude `/clear` 的 `_findNewSession` 是在 await 之前就算好。
- `_watchNewSession` 的「送出」＝`isSubmit`：裸 `\r`；`\x1b\r`、`\n`、bracketed paste 內的換行不算。閒置 → 送出時**先重拍快照**（spawn 後別的 thread 在同 cwd 寫的不會被綁走），已在計時時再送出不延長。逾時回到閒置，下一次送出重新計時（codex 的信任資料夾提示也要按 Enter）；代價：自己的檔若在逾時後才出現會落進新快照而永遠綁不到。
- 綁定前 `sessionId:null` 的分頁：`bySession(null)`／`tabOf(null)` 一律 null（兩個 null 不互撞），側欄不列、關掉即消失。
- `rebind` 事件 `{ sessionId, from, reason }`：`'bind'`（`from:null`，新對話第一次綁到；codex 綁定前就 `/clear` 也是這個）→ 前端不提示、server sync 監看並登記自動命名；`'clear'`（`_watchNewSession` 路徑）→ 「/clear：已切到新對話」；`'continued'` → 「<label> 把對話接續到新的 session」；沒有 reason（claude 的 `/clear`）→ 文案照舊含「舊對話稍後自動歸檔」。
- 自動歸檔（設定 `archiveAfterClear`）：server 對**每一個** `rebind` 都呼叫 `createClearArchiver(...)` 的 `onRebind(from, t.agent)`（含 `continued`：被接續的舊檔也會歸檔；`bind` 的 `from` 是 null 直接 skip），回 `'skip'|'readonly'|'live'|'gone'|'archived'|'failed'`；**終端的 agent 不能歸檔就連設定都不讀**；8s、5s、5s、5s 重試（測試注入 `sleep`）。

## convmeta（`cc-client/convmeta.json`，R10／R12，#85）

- `{ v:1, items: { '<agent>:<sessionId>': { title?, color?, native?, mark?, cmd? } } }`。`keyOf` 要 `AGENT_ID_RE`＋UUID 形狀，不合格回 `null`（不寫不查）；讀檔逐鍵重建、查表 `Object.hasOwn`；最多 `MAX_ITEMS`（5000）筆，丟最舊。寫入經 `Store`（原子寫入＋`.bak`），路由寫完呼叫 `convChanged()`。
- `color` 白名單 `COLOR_NAMES`（＝前端 `CONV_COLORS` 的鍵，測試比對）＋`'default'`（明確不標示，蓋過 jsonl）。`POST /api/conversations/:id/color` 對所有 agent；key 由 server 用記錄的 agent＋id 組，不收前端報的 agent。
- 資訊欄色塊：`tuiCommand(tabTui(t), 'color')` 有（claude）＝終端活著才顯示，點下 `inject('/color <名>')`（位元組與改動前相同）再 POST，只對作用中分頁做；沒有（codex／gemini）＝只 POST，要有對話記錄才顯示。
- **jsonl → App 單向回寫**（只看有 convmeta 顏色的對話，規則在 `apply`／`isNewColorCmd`）：讀到**新的** `/color` 指令輸出（`colorMark` 與基準不同）才換；只有 `agent-color` 變（claude 補寫 metadata 帶回舊色）只更新基準。不比「與 App 值不同」：App 點色後立刻重掃時 jsonl 還是舊值，會蓋回去。
- 改名：`conversations.rename`（`cleanTitle`、90 字）→ store 有 `rename` 交給它，否則 `meta.setTitle`。
- AI 命名一律 `titleExcerpt(c)`＝`excerptOf(storeOf(c).messages())`，經 `runBackground('title', …)`（誰跑由 `pickRunner` 決定，見 agents-runner.md）；`startTitleJob` 結果經 `rename`。右鍵＝執行 agent 的 `fastModel`（`kind:'autotitle'`）；自動＝`tier:'main'`＝`toolModel`（`'autoname'`，成功失敗都不 toast；沒有 runner 就靜默不開）。自動觸發 `createAutoNamer`：只登記 `reason:'bind'`（不批次命名既有對話），每 2 秒查，`autoNameable`（store 沒有 `rename`）且 `turnDone`（`turnEndTs`，退回「`replyTs` 之後 2 分鐘沒新回覆」）才開，已有 convmeta 標題不開；6 小時或連續 15 次查不到放棄，不重試。

## 已知限制

- gemini 預指定 id、不會有 `bind` → 不自動命名（右鍵可用）。要做：WS `start` 時對「store 沒有 `rename`、預指定 id」的新對話 `autoNamer.watch`（代價：空分頁要 15 次強制重掃才放棄）。
- 追按鍵只認整行剛好是指令：從補全選單選、Tab 補完、貼上的 `/clear` 都漏判。claude 有檔頭 `derived-from` 補上；codex（只有子 agent 有 `parent_thread_id`）、gemini 的存檔沒找到 `/clear` 的上一筆連結，仍只靠追按鍵，漏判時分頁停在舊 id、從側欄點新對話會再起一個行程。
- TUI 內的 `/resume`、`/chat resume`、`/fork` 換 session：分頁不跟過去（目錄刻意不收這些指令）。
- 歸檔區只放 claude 的檔：要讓別的 agent 能歸檔時，store 加 `sidecarOf`／`restoreTarget` 並把 `archive/conversations/` 依 agent 分子資料夾（否則同名會撞）；convmeta 不隨歸檔搬（key 不含生命週期）。
- convmeta 不清理已刪除對話的紀錄（只有 `MAX_ITEMS`）；待命名清單只在記憶體。
- gemini 的子 agent session 若寫在 `chats/` 會多出列表項目。
- Codex 原生名稱：唯讀 `CODEX_HOME/session_index.jsonl`，同 id 取最後一筆完整行，壞行略過；名稱來源可能包含自動與手動命名，統一標 `native`。索引變更才重讀，刪除／截短／換 CODEX_HOME 作廢；家目錄只非遞迴監看此檔。優先順序：App convmeta ＞ 原生名稱 ＞ rollout 第一則訊息／id；原生名稱不觸發 autoNamer。App 改過名（含右鍵 AI 命名）之後，原生 `/rename` 不會蓋過 App 名稱。自動命名工作完成前再查一次 agent 開關，停用則不讀原生名稱也不寫回。

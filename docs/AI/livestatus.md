# 即時狀態（live）— AI Context

> 讀者：AI agent。目的：不重讀原始碼即可安全修改「agent 分頁的即時狀態」從來源到 WS 的這一段（claude：狀態檔；codex：app-server daemon，見「codex」）。
> 讀檔與解析（`claude/live.js`，#143）的細節在 [agents.md](agents.md)「live」；這裡是 server 接線與 WS 事件（#145）。前端顯示：分頁與側欄的狀態點見下方「前端」（#146），資訊欄的 session 名稱（#147，`livename-map.js`、`livename.test.js`、設定 `sessionInfo`）見 [sidebar.md](sidebar.md)。

## 範圍

- 涵蓋：`v2/server/livetrack.js` 的 `lives`／`liveTrack`／`liveDrop`／`pushLive`／`freshLive`（`v2/server/index.js` 建立並接到 `onEvent`）與 `v2/server/watchhub.js` 的 `storeWatch.sync` 裡的開關、`v2/server/wshub.js` 的 `toAttached`（`{t:'live'}` 只給接著該終端的前端）、`v2/core/agents/codex/live.js`、`v2/core/pty.js` 的 `t.pid`／`setLive`／`pub()` 的 `live`、`v2/test/live-status.test.js`、`v2/test/codex-live.test.js`、`v2/test/codex-live-status.test.js`、`v2/test/fake-claude-tui.cjs` 的 `FAKE_CLAUDE_SESSIONS`
- 不涵蓋：`sessions/<pid>.json` 的格式、解析規則、`createLiveWatch` 的去重與輪詢（agents.md「live」）

## 資料流

```
claude 行程 ──寫──▶ <claude 的家>/sessions/<pid>.json
                         │ fs.watch（目錄）＋2 秒 stat 輪詢（live.js）
                         ▼
watch.onChange(key, v|null) ─▶ lives.get(agent).keys: key → 終端 id ─▶ terms.setLive(id, v)
                                                             │ 四欄有變才回 true
                                                             ▼
                                        toAttached(id, { t:'live', id, live })
```

- `lives`：每個有 `adapter.live` 的 agent 一份 `{ by, watch, keys }`；`by`＝終端上拿哪一欄當 key（claude 沒寫＝`'pid'`，codex＝`'sessionId'`）。下面幾條講的是 claude（pid）；codex 見「codex」。
- **claude 用 PTY pid 對應，不用 sessionId**：`/clear`、continued-in 換 session 時 pid 不變，狀態照常更新；也不必等 jsonl 綁定。`TermManager.start` 與 `startShell` 經 `_takePid` 記 `t.pid`（`_unavailable` 不記）；PTY 在主機行程時 `t.pid` 來自主機代理物件的 `pid`（事件順序同樣是 pid、out、out；領養回來的 meta 目前只有 id，見 `ISSUES.md`）；**Windows 的 node-pty 在 `spawn()` 剛回傳時 `pid` 是 0**，改在第一次輸出補記並發內部事件 `pid`（server 這時才 `liveTrack`，不轉給前端；測試 `pty-latepid.test.js`）；**agent 終端的 `pid` 不進 `pub()`**，只有 Terminal（`kind:'shell'`）的 termInfo 帶 `pid`（資訊欄的 PID 分類，terminal.md）。Terminal 有 pid 也不追蹤（`liveTrack` 擋 `kind:'shell'`）。
- **只追蹤有 `adapter.live` 的 agent、非 `kind:'shell'`、活著、有 key（`t[by]`）的終端**：`liveTrack(t)` 在 WS `start` 開新終端後呼叫（`by:'sessionId'` 的另在 `rebind` 時重新追蹤）；接回既有終端（`start` 遇到同 sessionId、`attach`）不重新 track（重新 track 同 pid 會先發一次 null）。
- **`live` 只有四欄** `{ status, raw, name, nameSource }`（`setLive` 投影並凍結）：`status` 是 `idle`／`busy`／`waiting` 或 `null`（白名單外，例：`shell`），`raw` 是原字串；`name`＝claude 的 session 名稱，`nameSource` `derived`／`user`／`null`。**不帶 `messagingSocketPath`、`cwd`、`sessionId`、`pid`**——遠端前端也會收到 termInfo。
- **值沒變不推**：`createLiveWatch` 比的是整份解析結果（含 sessionId、cwd、startedAt），所以 `/clear` 後即使四欄相同也會呼叫 onChange；去重在 `setLive`（四欄逐一比），只有它回 true 才推。

## WS 事件與 termInfo

- `{ t:'live', id, live }`：`live` 是四欄物件或 `null`（讀不到、檔被刪、agent 停用、終端結束、codex 的 daemon 斷線／卡住）。只送給 `attached` 有這個終端的前端（`toAttached`）。
- termInfo（`hello` 的 `terms[]`、`started`、`replay` 的 `term`、廣播的 `term`、`busy()`）：**有值才有 `live` 鍵**；沒有值＝沒有這個鍵（`spec-dev-env.test.js` 逐字比對一般終端的欄位清單）。重連（Ctrl+R、斷線）靠 `hello`／`replay` 帶回，不另外補發事件。
- **沒 attach 的前端手上的 `live` 只是快照**：`hello`、廣播的 `term`（rebind、exit、開新終端）會把當下的 `live` 送給所有前端，但之後的 `{t:'live'}` 只給 attached 的前端。側欄這類「不是目前分頁」的畫面若要顯示狀態，只能信任自己 attach 著的終端（要改成 broadcast 的話，連同遠端流量一起評估）。
- 前端要把「沒有 `live` 鍵」當成「不知道」，退回現行判定（依 PTY 輸出推測）：pid 對不上（見下）、claude 版本不寫這個檔、舊 server 都是這種情況。

## 前端：分頁與側欄的狀態點（#146）

- 判定是純函式 `v2/web/js/livestate-map.js` 的 `tabState({ alive, live, busy, unread })` → `''`／`waiting`／`busy`／`unread`／`idle`（測試 `v2/test/livestate.test.js`）。`live.status` 在白名單（idle／busy／waiting）內才以它為準；沒有 `live`、`null`、`status:null` 一律退回 `markActivity` 依輸出推測的 `busy`。`unread` 兩種情況都照用，只在 idle 時顯示。
- `tabs.js`：`ws:live` 存進 `t.live` 後發 `tabs`；`ws:hello`、`ws:replay`、`ws:term`（以及 `ws:started` 接回既有分頁）一律寫 `live: <termInfo>.live`——沒有這個鍵時寫進 `undefined` 才會清掉舊值，不要改成「有才寫」。
- 畫面：waiting＝`icon('pause', 'warn fill')`、title「等你授權」，不動畫（不是進行中）。分頁 `.tab .st.waiting`；側欄 `ui/sidebar.js` 的 `convDot` → `.conv .dot.waiting`（側欄不顯示 unread，閒置與 unread 都是綠點 `live`，與 #146 之前相同）。
- 側欄直接信任 `tab.live`：側欄只替這個前端開著的分頁畫點，而這些終端都 attach 著（`hello`／`started`／adopt 都會 attach），收得到之後的 `{t:'live'}`。沒 attach 的終端在這個前端沒有分頁，不會用到過期快照。
- gemini／Terminal 分頁伺服器不追蹤，termInfo 沒有 `live`，畫面與之前相同。codex 見下方「codex」。
- waiting 的 title 由 `waitingTitle(live)` 決定：`raw === 'waitingOnUserInput'`＝「等你回答」，其他「等你授權」。

## codex（`codex/live.js`，`live.by:'sessionId'`）

- **預設關（設定 `codexLive`，使用者定案）**：只有設定裡 `codexLive === true` 才連 daemon（`core/settings.js` 的 `bool`，非 boolean 一律當關）。開關在「設定 → Agent」的 codex 卡片「即時狀態」，說明寫明 originator 副作用（見下）。伺服器不寫死 codex：adapter 宣告 `live.setting:'codexLive'`，`storeWatch.sync` 以 `isEnabled && (!setting || se[setting] === true)` 決定 `start()`／`stop()`；`/api/settings` 的 patch 有任何 adapter 的 `live.setting` 鍵就 sync（`routes/misc.js` 的 `LIVE_SETTINGS`）→ 切換立即生效（關＝斷線、推 `live:null`，前端退回依輸出推測；開＝連上並重讀追蹤中的 thread，不必重開分頁）。關著時追蹤清單照記（`track()` 在 `!running` 時不連），所以打開當下開著的分頁都會讀到。claude 的 `live` 沒有 `setting`，不受影響。
- **只能在這台電腦上切換（同用量額度）**：`codexLive` 開了就會連這台電腦的 codex daemon（originator 副作用），所以 `POST /api/settings` 的 patch 只要帶任何 adapter 的 `live.setting` 鍵（`LIVE_SETTINGS`，目前只有 `codexLive`；不在 server 寫死 codex）、請求又是從遠端入口進來（`isRemote(req)`，只看 listener，不看 Host／header）就整包 403（`即時狀態的開關只能在這台電腦上操作`），開與關都擋、夾帶的其他鍵也不存；沒帶這個鍵的設定遠端照舊可存。前端 Agent 頁在遠端（`peersData().remote === true`）把開關 `disabled`，說明前面加「只能在這台電腦上開關。」。測試：`remote.test.js` 的 AC4.4（遠端開／關／夾帶其他鍵都 403、本機可開關；前提 codex 沒啟用，本機打開也不連 daemon）、`agent-page.test.js`（前端停用）。
- 來源是本機共用 daemon 的 `$CODEX_HOME/app-server-control/app-server-control.sock`（WebSocket over Unix socket）。POSIX 直接 `net.connect`；Windows 以已偵測的 CLI 執行 `app-server proxy --sock <路徑>`，將 stdin/stdout 包成 Duplex 供 WebSocket 使用（Node 的 Windows `net.connect` 走 named pipe，不能直接連 AF_UNIX；`existsSync` 對這個 socket 也可能回 false，因此 Windows 不做這項預檢）。CLI 路徑由 server 的 `getBin` 提供，沿用環境變數／設定／PATH 的偵測優先序。只送 `initialize`、`initialized`、`thread/read`；不訂閱、不回應 server request、不啟動 daemon。沒有 daemon／CLI 時沒有 `live`；Windows 每次嘗試都要開行程，所以連不上時重試間隔倍增（上限 30 輪≈1 分鐘），連上、開新分頁追蹤、重新啟用時歸零；停用、斷線與逾時會銷毀 stream 並透過 `killTree` 收掉代理程序。
- 用 thread id（分頁的 `sessionId`）對應：resume 一開就追蹤；新分頁第一句送出、綁定（`rebind` reason `bind`）後才追蹤；`/clear`、`/new` 重綁時改追新 thread（舊 thread 的通知不再推）。只有追蹤中的分頁時才連線，最後一個 untrack 就斷線。
- 對應：`idle`→idle；`active`→busy；`active`＋`waitingOnApproval`／`waitingOnUserInput`→waiting（`raw` 留旗標，前端 `waitingTitle` 據此顯示「等你授權」／「等你回答」）；`systemError`→`status:null`；`notLoaded`、`thread/closed`、`thread/read` 回錯→沒有 `live`。`name`／`nameSource` 一律 `null`。
- 追蹤當下與每 2 秒輪詢各 `thread/read` 一次（接上之前的事件收不到）；問的期間收到通知就丟掉那份舊回應。同一個 thread 上一次還沒回就不再問。
- **斷線＝退回原判定**：daemon 結束、連線錯誤 → 所有追蹤中的值推 `null`，下一輪輪詢（約 2 秒）重連並重讀。**卡住也算斷線**：連上後 `timeoutMs`（5 秒）內 initialize 沒好、或任何請求超過 5 秒沒回（含 WebSocket handshake）→ 斷線推 `null`、下一輪重連。
- codex-cli 0.174.0 實測：沒訂閱的連線也收得到 `thread/status/changed`（含 `waitingOnApproval`）。`app-server` 是 experimental，升版後可能要重驗。
- **originator 風險（已決：預設關，開啟＝使用者同意這個副作用）**：daemon 的 originator 由**第一個** `initialize` 的 `clientInfo.name` 決定，整個 daemon 生命週期不變（之後的連線蓋不掉），而且會進 daemon 送上游的 `originator` header、`User-Agent` 與新 rollout 的 `originator`。工作台送 `overworkbench`：如果 daemon 剛起來（例：升版重啟）而工作台比 TUI 先連上，之後所有 thread 都會被記成 `overworkbench`。scratch daemon 實測（0.174.0）：觀察者先連 → TUI 建的 thread `originator:'overworkbench'`；probe-a 先連、probe-b 後連 → 兩者的 `userAgent` 與上游請求都是 `probe-a`。工作台照舊送 `overworkbench`（不冒充 TUI）。
- **限制：TUI 帶 `-c` 啟動（工作台指定思考強度的新對話）用自己內建的 server，daemon 收不到**（rollout `source:'cli'`；走 daemon 的是 `source:'vscode'`）→ 照舊依輸出推測；`-m` 與 resume 不受影響。決策點（讀 0.174.0 原始碼）在 `codex-rs/tui/src/daemon_startup.rs` 的 `exclusion()`／`config_exclusion()`：`--profile`、`--no-daemon`、`--oss` 等一律改用內建 server，`-c` 只放行 `features.<名>`、`suppress_unstable_features_warning`、`tui.fullscreen_transcript` 三種 bool；TUI 沒有專用的 effort 旗標。不用 `--remote` 的替代調查（0.174.0，scratch daemon＋假 endpoint 實測）：專案層 `<cwd>/.codex/config.toml` 的 `model_reasoning_effort` 可行（實測 `source:'vscode'`、effort 生效）但要寫進使用者專案、整個專案共用；`thread/settings/update {threadId, effort}`（要 `experimentalApi`）實測只在第一句之前改才生效、帶 prefill 時無效（原因沒查明），且讓工作台變成會寫入的 client；都未採用。
- **`--remote unix://` 實測**（0.174.0，scratch `CODEX_HOME`＋自己起的 `codex app-server --listen unix://<路徑>`＋`openai_base_url` 指到假 endpoint、假 key；啟動參數沒改）：
  - effort：`--remote … -c model_reasoning_effort=high` 的主要請求是 `high`（不帶 `-c` 是 daemon 設定的 `low`）；另一個沒有 rollout 的輔助 thread 用 daemon 的預設值。daemon 上收得到這個 thread 的 `thread/status/changed`。
  - **cwd：不帶 `-C` 時 thread 的 cwd 是 daemon 的工作目錄，不是 PTY 的 cwd**（rollout 的 cwd 跟著錯 → 分頁綁不到）；帶 `-C <cwd>` 才正確。要改用 `--remote` 必須同時帶 `-C`。
  - API key：兩種模式都**沒用到** TUI 環境的 `OPENAI_API_KEY`／`CODEX_API_KEY`：有 `auth.json`（apikey）時用檔裡的 key（daemon 環境的 key 也沒用到），沒有 `auth.json` 時直接出登入畫面。`--remote` 沒讓 key 變差，但這也表示互動式分頁的「API key」登入方式在 0.174 可能沒有生效（T-002 Q13c）。
- 測試：`v2/test/codex-live.test.js` 除 POSIX 的假 socket 外，也以假 CLI 轉傳 bytes 測 Windows proxy 的 HTTP upgrade、idle→waitingOnUserInput→waitingOnApproval、前端提示、不回應授權請求、停用與逾時清理、CLI 不存在時重試，以及等待 CLI 偵測途中停用的競態。`v2/test/codex-live-status.test.js` 的完整 server fixture 仍只測 POSIX（Windows 跳過測試與 before hook），涵蓋 resume／綁定／`/clear` 重綁、WS 與 hello、停用與重連。POSIX 暫存目錄用 `/tmp/ccxl-*` 以避開 socket 路徑長度限制；Windows 用 `os.tmpdir()`，避免在 skip 前就 ENOENT。Windows 0.174.0 實機已透過 proxy 讀到目前 thread 的 active；真實互動式等待選擇的畫面仍需驗收。

## 生命週期

| 時機 | 做什麼 |
|---|---|
| WS `start` 開出有 live 的 agent 終端 | `keys.set(t[by], id)`＋`watch.track(t[by], { startedAt: t.startedAt })`（key 還沒有＝codex 新對話：等綁定） |
| `rebind`（只限 `by:'sessionId'`） | `liveDrop(id)`（推 `live:null`）再 `liveTrack(t)`：改追新 thread。只有這一個分頁時追蹤清單會短暫變空 → 斷線再連一次（預期行為） |
| PTY `exit`（`onEvent`） | **先** `liveDrop(id)`（untrack＋`setLive(null)`＋推 `live:null`），再送 `exit` 與廣播 `term`——否則廣播的 termInfo 帶著舊狀態 |
| `kill`（`onKill`，任何一條路） | `liveDrop(id)`（終端已從 map 拿掉，不推事件；前端收 `term-closed`） |
| `storeWatch.sync()` | 每個 agent：`isEnabled(se, id)` 且（adapter 沒有 `live.setting`，或 `se[setting] === true`）→ `watch.start()`，否則 `stop()`（有值的終端收到 `live:null`；codex 同時斷線）。讀不到設定時維持原狀 |
| `storeWatch.close()`（shutdown） | 每個 `watch.stop()` |

- **agent 停用時絕不 `start()`（R13）**：與 `storeWatch.sync` 同一個開關，啟動時第一次 `sync` 前只建立、不讀。停用期間追蹤清單保留（開著的 claude 分頁不 kill），重新啟用時重讀目前的狀態。`/api/settings` 只在 patch 有 `agents` 鍵或 `live.setting` 鍵（`codexLive`）時才 sync（agents.md）。
- `untrack` 不發 onChange，所以 exit／kill 一定要自己 `setLive(null)`；`stop()` 與重新 track 同 pid 才會由 live 模組發 null。
- 輪詢遇到進行中的讀檔會跳過那一輪：最壞多延遲約 2 秒（live.js）。

## pid 對應的前提與限制

- 前提：PTY 的 pid 就是 claude 自己的 pid。macOS 實測（#145，真的 `@lydell/node-pty` 起 `fake-claude-tui.cjs`，經 shebang `/usr/bin/env node`）：`pty.pid`＝狀態檔名＝檔內 pid。shebang／`exec` 換程式不換 pid。
- 中間隔了一層會 **fork** 的包裝（Windows 的 npm `.cmd` shim、某些 shell wrapper）時 pid 對不上：檔名不同就讀不到、檔內 pid 不同 `parseLive` 回 null → 沒有 `live`，前端行為與沒有這個功能時相同。Windows 尚未實機驗證。
- 同目錄的 `<pid>.<hash>.key` 是機密：live 模組只用追蹤中的 pid 組 `<pid>.json`，不列目錄。
- 盤點快照（T-031，`features/handoff/lib/triage.js` 的 `readSessions`／`buildSnapshot`）是另一條獨立的讀取路徑：它**會列** `sessions/`，但只收檔名符合 `^\d+\.json$` 的檔（`.key` 連名字都不配對），開檔前先 `process.kill(pid, 0)` 確認行程還活著（EPERM 視為活著），死掉的不開；內容照樣用 `parseLive(text, {pid})` 解析，取 `sessionId` 對應對話（讀不到 sessionId 的檔不對應任何對話）。分頁開著時盤點分類以 session 檔的 status 優先，其次才是這裡的 `live`。這條路徑只在盤點時讀一次，不 track、不寫入，不影響上面的 pid 追蹤生命週期，`parseLive`／`createLiveWatch` 也不改。

## 測試與自檢

- `v2/test/live-status.test.js`：真的 server＋假 PTY（帶遞增的 pid）＋拋棄式 `CC_HOME/sessions/<pid>.json`（原子寫入）。斷言事件格式與四欄、只送接著的前端、四欄沒變不推（先寫一次不該推的改動，再寫一次該推的，斷言只收到後者）、`hello`／`replay` 帶回、`/clear` 真的重綁（寫新 jsonl 觸發 `rebind`）後廣播的 termInfo 帶著 live 且之後照常更新、Terminal 與 codex 分頁不讀 pid 狀態檔（codex 用 thread id，測試在 codex-live-status.test.js；那個 codex 分頁沒綁定，所以也沒有 live）、刪檔 → null、claude 停用推 null 且 `sessions/` 零存取（fs 間諜包 `fs.watch`／`fs.promises.stat|readFile`）、重新啟用恢復、exit 先推 null 再 exit、exit／kill 後不再讀。「沒有讀」要等過一輪輪詢（約 2.6 秒）。四欄去重另有直接呼叫 `TermManager.setLive` 的單元測試（整合測試裡 watch 事件可能合併，不保證每次都走到去重）。
- WS 整合測試在 win32 skip（Windows 未實機驗證：假 codex 是 shebang 腳本偵測不過、rename 覆蓋讀取中的檔可能 EPERM；`npm test` 是發布閘門）。實機驗過 Windows 後拿掉 skip。
- `CC_HOME/sessions` 要在 server 起來前建好（否則 fs.watch 失敗，只剩輪詢）；檔裡 `startedAt` 要在收到 `started` 之後寫（早於追蹤值 10 秒以上會被當殘檔）。
- 假 PTY 沒有 `pid` 的既有測試（spec-dev-env、termshare、claude-off、claude-launch）不追蹤、termInfo 不變。
- 自檢：`CC_CLAUDE_BIN=<repo>/v2/test/fake-claude-tui.cjs`＋`FAKE_CLAUDE_SESSIONS=<CC_HOME>/sessions`（模擬規則見檔頭：送出一行 → busy、`FAKE_CLAUDE_BUSY_MS` 後 idle、`/wait` → waiting、`/clear` 換 sessionId、啟動就有 derived 名稱、`/rename <名稱>` 改成 user、`/exit` 結束）。

# 遠端存取 — AI Context

> 讀者：AI agent。目的：不重讀全部原始碼即可安全修改此模組。上限 150 行。

## 範圍

- 涵蓋：`electron/remote-nav.js`＋`electron/peer-watch.js`＋`electron/main.js` 的遠端畫面（＋`electron/preload.cjs` 的遠端旗標）、`v2/core/remote.js`（純邏輯與 tailscale 指令）、`v2/server/wshub.js` 的 `acceptWs`／`wsAuthorized`（兩個 upgrade 入口共用）、`v2/server/index.js` 的遠端段落（listener、閘門接線、`remoteCtl`）、`features/remote/server/remote.js`（配對頁與 `/api/remote/*`）、`v2/web/js/remotewizard.js`＋`ui/remote.js`（設定精靈）、`peerlist.js`＋`ui/peers.js`（切換電腦）、`wsurl.js`、`v2/plugins/remote/plugin.json`
- 相關 Spec：`docs/specs/T-001_遠端存取插件.md`（需求 R1～R13、決策 D1～D13、S1 實測紀錄都在那裡，這份不重複）
- 相關人類文件：無（使用者說明在 `README.md` 的「遠端存取」段）

## 設計決策（為什麼是現在這樣）

- 遠端與否只看「從哪個 listener 進來」（D5）：Host／header 可以偽造，socket 不行。否決：看 `Tailscale-User-Login` 判定遠端——用戶端可自帶，而且 serve 的 header 長相還沒實測完。
- 開關只認 `settings.plugins.remote === true`（D6，`remoteCore.enabled`）：不走通用 `isOn`，`pluginBase:'full'` 的舊使用者不會被自動打開。前端 `registry-map.js` 的 `switchOf`（explicit 從 `GET /api/plugins/registry` 拿）、後端 `registry.switch` 是同一條規則的兩份。
- 一個開關（D8）：開＝遠端入口＋`tailscale serve`，沒有第二個開關。
- 配對碼放在網址的 fragment（不進 log、不送到伺服器），由配對頁的頁內腳本 POST 交換；配對頁是獨立 HTML，不含 token、不引用工作台的腳本，CSP 只准那一段帶 nonce 的腳本。
- 裝置 cookie `SameSite=Strict`，所以跨站點過來的第一個請求不帶 cookie：配對頁自己再導一次到 `/remote/pair`（D13，`pairStep`），不靠任何儲存。
- App 內的遠端畫面（D14，spec v1.8：一個視窗對一台電腦，切換規則見 `windows.md`；`electron/main.js` 的 `showPeer`／`showHome`／`dropPeer`／`guardRemote`＋純邏輯 `electron/remote-nav.js`）：裝置 cookie 綁瀏覽器，交給系統瀏覽器就是網頁版，所以 App 自己開。本機畫面＝`win.webContents`，一直載著；每台電腦一個 `WebContentsView` 疊在 `win.contentView` 上（`peerViews`：origin → view），`shown` 記目前顯示哪台（`null`＝本機）。同一視窗內換層只換 `setVisible`／移到最上層，不重載；**每次切換都要把鍵盤焦點交給顯示中的那層**（否則打字進了底下本機的終端）。遠端畫面：獨立持久 session `persist:cc-remote`、sandbox、contextIsolation；掛同一支 `preload.cjs` 但帶 `REMOTE_VIEW_ARG`（`--cc-remote-view`，preload 裡寫死同一字串，測試有比對）→ 只做標題列併進頂列、不提供 `ccNative`；另帶 `--cc-local-host=<本機 DNS 名稱>`（`peers.selfDns()`）→ preload 驗過格式後給頁面 `window.ccLocal.dnsName`，切換選單（`peerlist.js` 的 `localHost`）用它把人坐在前面的那台標「本機」（本機入口＝畫面這台自己；手機與一般瀏覽器不標）。標題列的 IPC（`cc:titlebar`／`cc:titlebar-ready`）認這個視窗裡所有層，各層的頂列記在 `bars`，只套用顯示中那層（`syncChrome`，同時換視窗標題；本機頁的標題更新在遠端顯示時被擋）。導覽只准同 origin；點到清單裡的其他電腦（`peer`）或這台自己（`home`，`peers.isSelf`，`createPeers` 記的自己網址）走 `switchTo`，其他網址交給系統瀏覽器；遠端頁面 `window.open` 同源也交給系統瀏覽器；子 frame 的跨源轉址只擋不開。主框架載入失敗（`-3` 中止除外）或 renderer 掛掉 → `dropPeer`：收掉那層、回本機、在本機頁 toast。載入完之後對方才斷線或關機（#70）這兩個事件都不會發生，頁面的 fetch／WS 又可能要等很久才失敗（連切換選單都打不開）：每個視窗的 `ctx.watch`（`electron/peer-watch.js` 純邏輯，`createPeerWatch`）只看顯示中的那台，`showPeer` 時立刻探一次、之後每 5 秒，用遠端畫面同一個 session（`credentials: include`）`HEAD <origin>/js/wsurl.js`（小靜態檔；有回應就算活著，含 403，但 502～504＝serve 還在、後面的工作台沒了算離線），4 秒逾時，連續 2 次失敗 → `dropPeer`（「已離線或連不上」）；重新顯示藏著的畫面（`recheck`）在探到活著之前一次失敗就收。取捨：網路閃斷約 10 秒也會被收回本機（切回去會重載、終端在對方伺服器上不受影響），沒有改成更寬的門檻是因為那等於卡得更久；`showHome` 停止、`powerMonitor` 的 `resume` 歸零重算（剛醒來網路還沒接回）。自檢 `CC_BOOT_PEER` 經一個轉送到本機的 proxy 切過去、載入完把 proxy 關掉，量 `peer.json` 的 `offline`。配對頁、錯誤頁沒有切換器：遠端畫面的 preload 在沒有 `#top` 的頁面左上角自己補一顆「回到這台電腦」（送 `cc:peer-home`，主行程只認 `remoteOwn` 裡的遠端畫面；由本機 preload 畫，不必對方升級；Windows 的選單列藏著，不能只靠選單），鈕會把 body 的上緣留白加到鈕下方（只加不減，免得窄視窗蓋到內容），選單「檢視 → 回到這台電腦」仍在。選單的重新載入自己接到 `activeWc()`（`reload` role 只認視窗本身＝本機畫面）；放大縮小、開發者工具的 role 作用在有焦點的 webContents，照用。前端不必知道自己在 App 裡：`window.open`／導覽由主行程接手。多視窗（#67）：`peerViews`／`shown` 掛在各視窗的 `WinCtx` 上（`showPeer(ctx, …)`），切換電腦只影響自己那個視窗；遠端畫面的 preload 也有 `window.ccWin`：拖出分頁（origin 取自 `remoteOwn`、只開那台電腦自己的工作台）與切換選單的「在新視窗開啟」（`cc:peer-window`，網址只認本機伺服器電腦清單裡的或這台自己，`routePeerWindow`）加上導覽到別台電腦（`switchTo`），是遠端頁面能叫主行程開出 App 視窗的路；開電腦視窗的兩條共用 800ms 限速，細節見 `windows.md`。
- 切換電腦清單的「在線」（`core/remote.js` 的 `createPeers`→`checkPeers`）：Tailscale 的 `Online` 只代表那台電腦連著 tailnet，工作台沒開、serve 沒接上時一樣是 true，選單卻會讓人點進去或「在新視窗開啟」。所以讀完 `tailscale status` 後再對每台 `Online` 的電腦並行 `HEAD <網址>/js/wsurl.js`（`probeWorkbench`，規則同 peer-watch：有回應就算、含 403，502～504 算離線），2.5 秒逾時或失敗就改成 `online:false`、重排；結果跟清單一起快取 10 秒。前端沿用既有分支：離線的不可點、標「離線」、沒有新視窗鈕。測試注入 `probe`（伺服器 `start({ remote: { peerProbe } })`）。
- 短配對碼（D14）：`createPairing` 同一組附 `short`（8 字元，去掉 0 O 1 I L），`redeem` 長短碼都收、用掉一個兩個都作廢、計入同一個鎖定。給電腦手打用；長碼留給 QR。
- 設定精靈的入口是設定頁左側的「遠端存取」分類（不在插件卡片裡）：插件頁要等 `claude plugin list` 幾秒才畫得出卡片，獨立頁可以立刻畫；spec AC7.2 的 Given 也是「設定 → 遠端存取」。
- 精靈與配對頁的文案原則是「只留要做的事」（使用者嫌說明太多）：四步全過時收成一行「遠端存取運作中（帳號）」（`wizardView` 的 `summary`），有沒過的才展開四步與「現在要做什麼」；插件介紹（`lead`）只在關著時顯示。配對區塊標題就叫「配對新裝置」（配對頁的步驟要使用者找這個名字）；產生後右欄只有短碼、倒數、手機要裝 Tailscale 登入同一帳號的提醒（真會卡住，所以留）、另一台電腦怎麼輸入、「複製連結」（長連結不攤開，只放在按鈕的 title）與「重新產生」（同一顆按鈕，產生後移進右欄，過期時移回原位）。「其他電腦」的「各自配對」提醒只在清單有電腦時顯示。配對頁只留標題、你連到的電腦、三步驟、輸入框、「每台電腦要各自配對一次」。

## 資料流 / 呼叫順序

```
手機 ──https──▶ tailscale serve（對外埠 8443）──▶ 遠端入口 127.0.0.1:<隨機埠>（remoteCtl.start 開的第二個 http server）
  remoteHandler / upgrade → gate.check(req)
      deny  → 403（碰不到任何路由、靜態檔、token）
      pair  → servePair：GET 配對頁；POST /remote/pair 用配對碼換 cookie → addDevice → onPaired
      allow → 檢查 revoked → remoteReqs.set(req) → 續期 cookie（touchDevice，每裝置每分鐘最多一次）→ 同一個 express app
      view  → 沒有裝置 cookie、GET／HEAD、檔案檢視頁的簽章驗得過（#71）→ remoteReqs.set(req) → viewApp（只有檢視 handler，見 viewer.md）
本機入口（原本的 listener）完全不經過閘門，照舊 isLocal＋token。

gate.check：插件沒開 → deny｜讀不到 Tailscale 身分 → deny｜checkRequest（Host＝<DNS 名稱>:<對外埠>、Origin 同源 https、
            Tailscale-User-Login＝本機登入帳號）不過 → deny｜cookie 找不到裝置 → pair｜否則 allow

開關：/api/plugins/toggle 或 /api/settings（帶 plugins）→ remoteCtl.sync() → doUp / doDown（同一條佇列）
  doUp：serve.ownedByOther() → 是：mark('other-instance')、不開遠端入口｜否：start() → 背景 serve.ensure(port)
  doDown：先 stop()（關 listener、切遠端 WS，立刻）→ serve.release()（跑 tailscale，可能慢）
serve.ensure：tailscale status --json → serve status --json → serveDecision → serve --bg --https=8443 http://127.0.0.1:<埠>
  每次狀態改變 → onChange → broadcast { t:'changed', what:'remote' } → 前端重抓 /api/remote/status、/devices、/peers
```

## 不變量與隱藏耦合

安全（改這些要有對應測試，寧可多擋）：

- 閘門在所有路由、靜態檔、token 注入之前；`remoteReqs`（WeakMap）只有遠端入口的 handler 在放行後寫入，`isRemote(req)` 只讀它。
- 未配對的遠端請求永遠拿不到 token：`pair` 分支不進 express app；`view` 分支（檔案檢視頁的簽章網址，#71）只進 `viewApp`，同樣碰不到 token 與其他路由。撤銷裝置會換檢視簽章的金鑰（`viewKeys.rotate()`）。
- `/api/remote/*` 對遠端預設全擋，白名單是 `features/remote/server/remote.js` 的 `REMOTE_OK`（目前只有 `GET /peers`）。產生配對碼、列出／撤銷裝置、狀態、重新檢查只限本機入口。遠端也不能開關這個插件（`/api/plugins/toggle`、`/api/settings` 兩處都擋）；「用量額度」插件同樣只能在本機開關（見 `quota.md`）。新增路由預設就是擋，不要為了前端方便放寬白名單。
- fail closed：讀不到身分、指令逾時、看不懂輸出都當拒絕或「不是自己的」。
- 兩個 listener 都只綁 `127.0.0.1`。
- 撤銷：先從 `devices.json` 移除，再 `remoteDevices.drop(id)`（記進 `revoked`＋切 WS）；`revoked` 在 HTTP、upgrade、連線登記三處都查，補閘門放行到登記之間的空隙。寫檔失敗也先在記憶體擋。撤銷時連 Store 的 `.bak` 一起換掉。

其他：

- `SERVE_STATES`（`core/remote.js`）與 `SERVE_VIEW`（`web/js/remotewizard.js`）要一一對應（`running` 除外），`remote-wizard.test.js` 會比對。
- 配對頁文案 `PAIR_TEXT.steps` 寫的路徑要跟實際入口一致（現在是「設定」裡的「遠端存取」），`remote.test.js` 有守。
- 精靈在「另一個視窗負責、還沒開始、其他錯誤」時前三步是「沒檢查過」，不可以畫成通過（那些狀態下根本沒問過 tailscale）。
- 精靈重畫只換步驟與清單的內容，配對區塊只建一次：否則每次 `changed/remote`（配對成功、裝置連線）都會把顯示中的 QR code 清掉。設定頁也只在這個插件自己的開關變了才整頁重畫。
- 前端判斷「這個瀏覽器是不是遠端」只看 `/api/remote/peers` 回的 `remote`（伺服器成功、失敗都帶），不看網址；遠端模式不呼叫只限本機的 API。請求根本沒到伺服器（沒有 `remote`）時是 `unknown` 模式：不畫開關與任何只限本機的操作，只給重試（`wizardMode`；不可以退回當成本機）。
- `serve.json`（`cc-client/remote/`）記 `{ publicPort, port, pid }`，不留 `.bak`（刪掉的記錄不能復活）。「另一個實例還活著」＝PID 存活且不是自己＋它記的本機埠真的有人在聽（D12）。`off` 與刪記錄前都重讀，已被別的實例接手就不動。
- 只收自己設的 8443：`serve status` 顯示它指向自己記的目標才執行 `serve --https=8443 off`。
- `tailscale serve` 在 Serve 未啟用時印完訊息不會結束：一律帶逾時（`SERVE_TIMEOUT` 8 秒），逾時整組終止（POSIX 殺 process group、Windows `taskkill /T /F`），因為 macOS 的 `/usr/local/bin/tailscale` 是 sh 包裝腳本。執行與整組終止用 `core/cliquery.js` 的 `runTree`（與 claude 唯讀查詢同一份，#110），`execTailscale` 帶 `track:false`：tailscale 子行程**不進** cliquery 的 `killAll`（伺服器 shutdown／行程 exit 時那一步），`tailscale serve` 的收尾只由 `remoteCtl.down()` 負責（shutdown 時 `killAll` 雖在 `down()` 之前、拿不到 down 的指令，但行程 `exit` 時的同步 `killAll` 可能殺到還在跑的 `serve … off`，兩邊各收各的才不互相干擾）。
- `start()` 回的 `shutdown()` 是 promise（要等收掉 8443）：Electron `before-quit`、`cc web` 的訊號處理都等它，上限 12 秒；測試一律 `await srv.shutdown()`。
- 首頁對遠端多准一個 `wss://<名稱>:8443`（CSP），本機首頁逐字不變。前端 WS 網址由 `wsurl.js` 依頁面協定選 `ws`／`wss`。
- Electron 本機畫面的 `setWindowOpenHandler` 經 `routeOpen`：Tailscale 自己的網頁交給系統瀏覽器、「最近一次電腦清單裡的網址」切到 App 內的遠端畫面，其他照舊。自檢時建過的遠端畫面記在 `CC_BOOT_SHOT` 資料夾的 `remote-windows.json`（`{ opened, open, shown }`）；`CC_BOOT_PEER=1` 把本機工作台當成另一台電腦切過去，截 `peer.png`、量 `peer.json`（`tbInset`、`ccNative`、焦點、切回後的狀態）。

## 外部介接契約

- 檔案：`cc-client/remote/devices.json` `{ version, devices:[{ id, hash, name, createdAt, lastUsedAt }] }`（`hash`＝cookie 的 sha256，原文不落地；上限 200，滿了擠掉最久沒用的）；`serve.json` 見上。
- cookie：`cc_device=<43 字元>; Max-Age=34560000; Path=/; HttpOnly; Secure; SameSite=Strict`。
- 配對：`POST /api/remote/pair-code`（本機）→ `{ url, short, svg, expiresAt, ttlMs }`（`short`＝`XXXX-XXXX`）；`url`＝`https://<名稱>:8443/remote/pair#<32 hex>`，5 分鐘、一次性、同時只有一組；`POST /remote/pair {code}`（遠端、未配對；`code` 是長碼或手打的短碼）→ 200＋`Set-Cookie`｜403｜429（連續 5 次失敗鎖 60 秒）。
- `GET /api/remote/status`（本機）→ `{ ok, enabled, running, port, publicPort, identity:{ login, dnsName, name }, url, serve:{ state, url?, enableUrl?, message? } }`；`POST /api/remote/recheck` 回同一份。
- `GET /api/remote/devices`（本機）→ `{ ok, devices:[{ id, name, createdAt, lastUsedAt, connected }] }`；`POST /api/remote/devices/revoke {id}` → `{ ok, removed }`。
- `GET /api/remote/peers`（本機＋已配對遠端）→ `{ ok, self:{ name, dnsName }, peers:[{ name, dnsName, os, online, url }], remote }`；只列同一個使用者的電腦（手機、別人的裝置不列），伺服器快取 10 秒。
- WS：`{ t:'changed', what:'remote' }`；client 物件有 `remote`、`device`。路由 ctx：`isRemote(req)`、`remote`（＝`remoteCtl`）、`pairing`、`remoteDevices.connected()／drop(id)`、`remoteChanged()`。
- `serve.state`：`idle`｜`checking`｜`not-installed`｜`not-logged-in`｜`not-connected`｜`serve-disabled`（附 `enableUrl`）｜`port-taken`｜`other-instance`｜`running`（附 `url`）｜`error`（附 `message`）。

## 測試

- `node --test v2/test/remote.test.js v2/test/remote-wizard.test.js`。起真的伺服器（拋棄式 `CC_HOME`）、注入假 PTY 與時鐘；安全條目多半有對照組與 mutation 驗過敏感度。
- **一律用假 tailscale**：`CC_TAILSCALE_BIN=v2/test/fake-tailscale.cjs`＋`FAKE_TS_DIR=<資料夾>`。絕對不要對真的 tailnet 執行 `tailscale serve`／`up`。
- 假 tailscale 的檔案（都在 `FAKE_TS_DIR`）：`tailscale-status.json`（`status --json` 的輸出；不在＝指令失敗）、`tailscale-serve.json`（`serve status --json`；不在＝`{}`）、`tailscale-calls.log`（每次呼叫一行）、`tailscale-mode`（空＝成功｜`disabled`＝Serve 未啟用、印訊息後卡住｜`fail`｜`off-fail`｜`off-hang`）、`tailscale-hang.pids`。「沒裝」＝把 `CC_TAILSCALE_BIN` 指向不存在的路徑。
- **計時（#93，負載下偶發失敗的教訓）**：`remoteCtl.settled()` 只等開關佇列與 `serve.ensure` 那一段；serve 變成 `running` 時 `onChange` 另外在背景 `gate.identity(true)`（多一次 `status --json`），**不在 settled 裡**（AC5.1 斷言開機剛好 4 筆呼叫，靠的就是這一點）。要斷言「之後零呼叫」的測試先 `await srv.remote.identity(true)` 再清記錄。`serveTimeout` 套在**每一個** tailscale 指令上，假 tailscale 每次都要起一個 node，負載下起得比 700ms 慢就會被判逾時；`boot({ serveTimeout })` 預設仍是 700ms（`disabled` 開機、`off-hang` 這類要等逾時觸發的測試需要它）；靠「關掉」中止卡住指令的「AC9.1 tailscale 卡住時開關不卡」給 60 秒，免得逾時搶先收掉。整檔設 `CC_NO_SHELL_PATH`（第一次 `start` 不跑同步的 login shell）與 `CC_NO_UPDATE_CHECK`。
- 畫面：Electron 自檢＋`CC_BOOT_SHOT_SCRIPT` 開「設定 → 遠端存取」截圖（環境變數見 `CLAUDE.md` 的「驗證」）；`serve-disabled` 要等超過 8 秒才出現。

## 已知的坑 / 限制

- 遠端畫面的 `-webkit-app-region: drag`（拖曳視窗）在子 `WebContentsView` 上是否生效，自檢量不出來，要真機手動拖拖看。
- 遠端畫面的配色、設定、前端版本都是對方電腦的（對方伺服器給的頁面）；兩台版本不同時畫面本來就會有差。

- 有設定時的 `tailscale serve status --json` 格式沒有在真機量過（tailnet 未啟用 Serve）：`servePortUse` 寬容地走整份 JSON，看不懂就當「不是自己的」。Host／`Tailscale-User-Login` 的實際值同樣待真機確認（spec「假設與待確認」）；不成立時遠端會全部 403，不會放行。
- **只限本機的插件操作**（T-011 D6，刻意改變的舊行為 B22）：`POST /api/plugins/claude`、`POST /api/plugins/external`（以前遠端也能打）、`/api/plugins/packs/*`（預覽、安裝、更新、移除）、`POST /api/plugins/discover/install`、marketplace 增刪，遠端一律 403（`isRemote`）；`GET /api/plugins/external`、`GET /api/plugins/available` 這類唯讀查詢照常。開關 `remote`／`quota` 的 403 見上。
- 已配對的遠端裝置有 PTY，等於這台電腦的 shell：`/api/remote` 的 403 是護欄不是邊界（spec GAP-1）。
- 直接手改 `v2-settings.json` 不會即時開關 listener（只有兩條路由會呼叫 `sync()`）；新請求仍會被閘門擋。
- 各台電腦的對外埠假設都是 8443（切換電腦的連結這樣組）。
- 電腦清單與閘門的身分各自快取、各跑一次 `tailscale status --json`；`op` 與 `createServe` 的 `serial` 是兩份同形的佇列；撤銷時 `changed/remote` 會多發幾次（前端用序號擋）。都是已知、刻意沒收的重複。

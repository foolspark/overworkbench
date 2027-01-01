# Electron 自檢與假指令

- 涵蓋：`electron/main.js` 的 `CC_BOOT_*` 自檢、`v2/test/boot-probe.js`、`v2/test/fixtures.js`、`v2/test/fake-*.cjs`；基本用法與證據規格見根目錄 `CLAUDE.md`「驗證」「拿證據的方法」

## 自檢的環境變數

都要 `CC_BOOT_TEST=1`，沒設時行為不變。結果寫在 `electron-boot-ok.txt`；自檢時要交給系統瀏覽器的網址只記到 `opened.json`，不真的開。

- `CC_BOOT_PTY=1`：真的起一個 claude。
- `CC_BOOT_SHOT=<資料夾>`：截圖；`CC_BOOT_SHOT_JPEG=<品質>`、`CC_BOOT_SHOT_WIDTH=<寬>` 壓縮。
- `CC_BOOT_SIZE=<寬>x<高>`：視窗內容尺寸，手機用 `390x844`。
- `CC_BOOT_TOUCH=1`：模擬觸控裝置。
- `CC_BOOT_REDUCED_MOTION=1`：模擬系統的「減少動態效果」，可與觸控併用。
- `CC_BOOT_SHOT_SCRIPT=<json>`：照腳本點、量、截圖：`[{ name, keep, steps:[{click}|{js}|{tap,hold}|{swipe,dx,dy,hold}|{mouse}|{wheel,dy}|{wait}] }]`，`js` 的回傳值寫進 `<name>.json`。`click` 是 `el.click()`、沒有 mousedown，要驗焦點用 `mouse`（真的滑鼠按下放開；帶 `hold`＋`during`＝按住時量一次，`tap` 同，用來量 `:active`）；`wheel` 送真的滾輪、`dy` 負＝往上捲。
- `CC_BOOT_SHOT_PLUGIN=<插件名稱>`：截「設定 → 插件」那張卡片；`_SCROLL`／`_CLICK`＝卡片內的選擇器、`_AFTER`＝點完再等幾毫秒多截一張。
- `CC_BOOT_PEER=1`：把本機工作台當成另一台電腦切過去，截 `peer.png`、量 `peer.json`。
- `CC_BOOT_TABOUT=1`：分頁拖出成新視窗，量 `tabout.json`；配 `CC_CLAUDE_BIN=v2/test/fake-claude-tui.cjs`。
- `CC_BOOT_QUIT=1|skip`：關閉 App 前確認，假對話框走真的 before-quit／close，量 `quit.json`；配假 claude＋`FAKE_CLAUDE_SPIN=1`，細節見 `windows.md`。
- `CC_BOOT_RESULT=<檔案>`：結果不寫 `electron-boot-ok.txt`，同一個工作樹同時跑兩個自檢時用。
- `CC_BOOT_PROBE=<js 檔>`（T-013）：改跑這支 probe（預設匯出在畫面裡執行的程式碼字串），結果檔多一行 `boot=`（`whenReadyAt` 與 server 的 `bootTimings`）；側欄第一筆對話出現的絕對時刻由 dom-ready 注入的觀察器記在 `window.__ccConvlistAt`。截圖與腳本都跑完、結束前另寫 `errors-after.txt`（在 `CC_BOOT_SHOT` 資料夾，沒截圖就在結果檔旁）。現成的量測工具是 `tools/bench.mjs`（`npm run bench`，probe 用 `tools/bench-probe.js`，說明見 `workflow.md`「基準量測」）。

## PTY 主機開關：CC_PTY_HOST（T-035）

不需要 `CC_BOOT_TEST`，任何 server 啟動（`cc web`、Electron、測試）都讀。`resolvePtyMode`（`v2/ptyhost/client.js`）判定，結果在 `/api/health`、hello 的 `ptyMode`／`ptyReason`。

- `'0'`：行程內 node-pty（舊行為），`ptyReason='env'`；不起主機。
- `'1'`：起 detached 的 PTY 主機行程，`ptyReason='env'`；連不上主機（逾時、協定不合、no-pty）退回行程內 node-pty，並記原因。
- 沒設（或其他值）：走預設＝等同 `'1'`（主機），`ptyReason='default'`；其他值（例如 `true`、空字串）不當成開關。
- 測試一律先設 `'0'`：`tools/test.mjs` 與 `v2/test/fake-env.js` 在沒設時補 `'0'`；要明確測主機的測試自己設 `'1'` 並用拋棄式 `CC_HOME`，主機日誌與連線檔都在 `CC_HOME` 底下，測完必須收掉主機（`tools/ptyhost-leftovers.mjs` 檢查殘留，`npm test` 結束時跑；完整 `npm test` 分階段執行，每個階段後都查殘留，`npm test -- --tier=<unit|integration|e2e>` 只跑一層也一樣查）。
- `CC_PTYHOST_TAG`：`tools/test.mjs` 設的標記，主機指令列多帶 `--cc-ptyhost-tag=<tag>`，殘留檢查靠它辨認。
- `CC_PTYHOST_PTY_MODULE=<模組路徑>`：主機行程改載這個假 PTY 模組（`v2/test/ptyhost-fake-pty.mjs`），不開真的 node-pty。

## 拍照工具（CC-85）

`node tools/shot.mjs <拍照清單.json> [--keep]`：準備拋棄式假資料 → 起 Electron 離屏視窗跑 v2 server（假 PTY，不起真的 claude；取幀走 paint 事件，代理工作階段不會拿到舊幀）→ 逐張跑步驟、量預期、裁切、存 `<name>.jpg`（寬超過 1600 先縮，單檔超過 2 MB 自動降品質重壓）→ 在輸出資料夾寫 `<清單檔名>-report.txt` 並印到 stdout，家目錄換成 `<HOME>`。結束碼：全部符合 0；有不符合、出錯或圖超過 2 MB 為 1；清單有錯為 2。`--keep` 留下暫存資料夾除錯。檔案：`tools/shot.mjs`（啟動、準備資料、判定與報告）、`tools/shot-electron.mjs`（畫面端，只量不判）、`tools/shot-lib.mjs`（純邏輯）；守門 `v2/test/shot-tool.test.js`。

清單（路徑都相對於清單所在資料夾）：

```json
{
  "out": "../T-0xx_evidence",
  "size": "1400x900",
  "data": { "fixtures": true, "codex": false, "settings": { "plugins": { "spec": true } }, "prep": "prep.mjs" },
  "env": { "CC_CLAUDE_BIN": "../../v2/test/fake-claude-cli.cjs" },
  "url": null,
  "shots": [
    { "name": "S4-ac9.3", "ac": "AC9.3", "clip": ".card.result", "quality": 80,
      "steps": [ { "click": "#req-btn" }, { "js": "(() => { const r = [...document.querySelectorAll('.menu button')].find((b) => { const c = b.cloneNode(true); c.querySelectorAll('.msub, .mdot').forEach((e) => e.remove()); return c.textContent.trim() === '完整規格'; }); if (!r) throw new Error('找不到完整規格項'); r.click(); })()" }, { "waitFor": ".sp-list" }, { "click": "[data-id=\"{{a}}\"]", "wait": 800 } ],
      "expect": [ { "sel": "#o-rebase", "text": "重審", "disabled": false, "visible": true }, { "sel": ".sp-drift button", "count": 2 }, { "js": "document.title", "includes": "工作台" } ] }
  ]
}
```

- 點深度項的選取規則（T-042）：頂列三顆需求鈕已收成一顆，一律先 `click` `#req-btn`，再用 `js` 步驟在 `.menu button` 內找「label 部分」等於指定 label 的列點下。label 部分＝扣掉 `.msub`、`.mdot` 子元素後的文字，`trim()` 後比對（不能用整列 `textContent`，列帶副標時會選不到）。上面範例選「完整規格」，找不到列就丟錯。
- `data`：`fixtures`（預設 true）＝`v2/test/fixtures.js` 的示範資料，`codex` 多造 codex 存檔；`settings` 併進 `v2-settings.json`；`prep` 以 `node <prep> <repo> <暫存資料夾> <CC_HOME>` 執行（環境已帶 `CC_HOME`），最後一行印 JSON 的話，鍵值在清單裡用 `{{鍵}}` 引用（內建 `{{home}}`、`{{work}}`、`{{repo}}`；fixtures 的輸出鍵也可用）。`env` 不能改 `CC_HOME`、`CC_NO_FIRST_RUN`、`CC_NO_UPDATE_CHECK`。
- `url`：改載別的頁面（例：報告 html 的路徑），沒設＝工作台首頁。
- 每張：`keep: true` 不先關圖層；`shot: false` 只量不拍；`clip` 裁到選擇器對到的所有元素的聯集（外推 8px）；`ac` 只寫進報告。
- 步驟（一步做一件事，之後等 `wait` 毫秒，預設 300；可另帶 `waitFor: 選擇器`＋`timeout` 等元素出現）：`click`（`el.click()`）、`mouse`（真的滑鼠按下放開，有焦點轉移）、`wheel`＋`dy`（負＝往上捲）、`type`＋`text`（聚焦後輸入文字）、`key`＋`mods`（例 `{ "key": "Escape" }`、`{ "key": "K", "mods": ["control"] }`）、`js`／`jsFile`（回傳值寫進報告的「量測」）、單獨的 `wait`／`waitFor`。
- 預期：`sel` 量第一個對到的元素，可比 `exists`、`count`、`text`（含）、`textNot`、`visible`、`disabled`、`value`、`attr: {名: 值}`、`css: {屬性: 計算值}`；沒寫 `exists`／`count` 時先確認存在，只寫 `sel`＝要存在。`js` 預期比回傳值 `equals`（深度相等）或 `includes`。`label` 換掉報告裡的名稱。
- 報告每條預期一列：`符合｜#o-rebase 文字含「重審」｜實際：…`。
- 做不到的（觸控、減少動態效果、遠端、分頁拖出、關閉確認）用下面的 `CC_BOOT_*` 自檢。

## 假指令

- `CC_TAILSCALE_BIN`：假 tailscale（`v2/test/fake-tailscale.cjs`＋`FAKE_TS_DIR`，模式見檔頭）；指向 `.js／.cjs／.mjs` 時用目前的 node 執行。
- `CC_QUOTA_CRED_BIN`＋`CC_QUOTA_URL`：用量額度的假憑證指令與假 endpoint（`fake-quota-cred.cjs`＋`FAKE_QUOTA_DIR`／`fake-quota-api.cjs`，見檔頭；`CC_QUOTA_URL` 只收本機位址）。
- `CC_CLAUDE_BIN`：`fake-claude-tui.cjs`＝互動 TUI（加 `FAKE_CLAUDE_SESSIONS=<CC_HOME>/sessions` 會像真的 claude 寫 `<pid>.json` 即時狀態、依輸入切 status、`/rename` 改名稱，見檔頭與 `livestatus.md`）；`fake-claude-cli.cjs`＝`plugin list`／`auth status` 等唯讀子指令，`FAKE_CLI_MODE=hang|reply`。
- `SP_CLAUDE_BIN`：背景工作結構化版的假 claude（`test/spec-fake-claude.js`）。經 bgjobs 跑時會走 `authEnv` 查憑證庫，所以用到它（或測試裡建 git commit）的測試檔，第一個 import 一定要是 `./fake-env.js`：沒設 `CC_HOME` 時給拋棄式的（憑證庫 fail-closed，不開 powershell 讀真的認證管理員），並用 `GIT_CONFIG_COUNT` 把 `core.hooksPath` 指到空資料夾（不跑使用者全域 git hook）。守門：`fake-world.test.js`。
- `CC_CODEX_BIN`／`CC_GEMINI_BIN`：`fake-codex.cjs`／`fake-gemini.cjs`，配拋棄式 `CODEX_HOME`／`GEMINI_CLI_HOME`。
- `CC_KEYSTORE_BIN`＋`FAKE_KEYSTORE_DIR`：`fake-keystore.cjs` 假系統憑證庫；設了 `CC_HOME` 而沒設它＝憑證庫不可用。
- `CC_RELEASE_API`：打包版更新檢查要打的 GitHub API 根網址（測試指向本機假 http）；`CC_HOME`／`CC_BOOT_TEST` 下沒設就 fail-closed、不連真的 GitHub。
- `ULOOP_BIN`：假 uloop（`v2/test/fake-uloop.js`，給 `v2/core/spec/shot-unity-cli.js` 的測試用）；指到 `.js、.cjs、.mjs` 時用目前的 node（`process.execPath`）執行，指到 `.cmd／.bat` 時走 `cmd.exe /d /s /c`。`FAKE_ULOOP_SCENARIO` 指到情境 JSON `{"<佇列名>":[回應, …]}`，同一佇列依序取用、用完回 `{exit:0}`；佇列名：一般子指令用子指令名，control-play-mode 用 `control-play-mode:<action>`（例 `control-play-mode:Play`），execute-dynamic-code 的 `--code-file` 檔名是 `OpenScene.cs` 時用 `openScene`、其他用 `execute-dynamic-code`。回應欄位、`FAKE_ULOOP_LOG`（JSONL 呼叫紀錄，也是佇列計數來源）、`FAKE_ULOOP_DONE_MARKER` 見檔頭；`SHOT_UNITY_CALL_TIMEOUT_SEC` 可把每次呼叫逾時縮到 1 秒。
- `CC_BROWSER_BIN`：`cc web` 開瀏覽器的指令。

## 會起 server 的測試與自檢要關掉的東西

- `CC_NO_FIRST_RUN=1`：否則空 `CC_HOME` 被當成全新安裝，去偵測本機的 claude／codex／gemini。
- `CC_NO_UPDATE_CHECK=1`：否則會去 fetch 真 repo。

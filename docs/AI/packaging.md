# 打包、重新打包、更新檢查

- 涵蓋：`tools/pack.mjs`、`tools/relaunch.mjs`＋`relaunch-lib.mjs`、package.json 的 `build`、`v2/core/update.js`＋`v2/server/routes/update.js`、前端更新提示；發布流程見根目錄 `CLAUDE.md`「版號與發布」

## Windows 打包

- 雙擊根目錄「打包.cmd」或跑 `npm run pack`（AI 呼叫用 `node tools/pack.mjs`：非互動，成功結束碼 0、最後一行是 exe 路徑）。產出 `dist/win-unpacked/overworkbench.exe`（`dist/` 已 gitignore）。
- 打的是**目前工作目錄**（不自動 pull），開頭會印分支、commit、是否有未 commit 變更。打包版只反映打包當下的程式，改了要重打。
- electron-builder 設在 package.json 的 `build`。**`asar: false` 與 `npmRebuild: false` 不可改**：外部 claude 要讀 `v2/plugins`（marketplace、.cjs hook），node-pty 的 conpty 檔也要在實體路徑；目前唯一的原生模組 `@lydell/node-pty` 是 N-API 預編譯，不需要對 Electron 重編。`productName` 保持 ASCII。
- 驗證：`node v2/test/fixtures.js <空資料夾>`，再 `CC_HOME=<該資料夾> CC_BOOT_TEST=1 "dist/win-unpacked/overworkbench.exe"`，看 `resources/app/electron-boot-ok.txt` 要 `pty=true`、`errors=0`。
- 打包版沒有 .git：「檢查更新」走 packaged 模式、關於頁無 commit。它與原始碼版會各自把 `overworkbench` marketplace 註冊到不同路徑，來回切換會重新註冊。

## macOS 打包

- 雙擊根目錄「打包.command」（等同打包.cmd；需有執行權限，git 會保留 +x）或跑同一支 `node tools/pack.mjs` 依當前平台與 arch 打包（只能打本機平台，node-pty 原生元件是 optionalDependencies），產出 `dist/mac-arm64/overworkbench.app`（x64 為 `dist/mac/`）。
- `build.mac` 設 `identity: null`＝不簽章，首次開啟要右鍵「打開」或 `xattr -cr`。
- 自檢同上，執行檔是 `overworkbench.app/Contents/MacOS/overworkbench`，結果在 `Contents/Resources/app/electron-boot-ok.txt`。
- 刪除對話在 macOS 用 `/usr/bin/trash`（macOS 15 起內建），沒有時退回 `osascript` 叫 Finder 刪；explorer 定位在 macOS 尚未支援。
- **Finder／Dock 啟動的 GUI app 只有精簡 PATH**：`core/shellpath.js` 的 `ensureShellPath()` 在伺服器啟動時就於背景（非同步）向 login shell 要 PATH 併進 `process.env.PATH`，開分頁與偵測／執行外部指令前先 await 它（#97；`CC_NO_SHELL_PATH=1` 可關）。驗證 PTY 相關改動要用 `env -i HOME=$HOME PATH=/usr/bin:/bin:/usr/sbin:/sbin` 啟動，從終端機啟動會繼承完整 PATH 而測不出問題。

## macOS 重新打包並重開（#60）

- 雙擊根目錄「重新打包並重開.command」或跑 `node tools/relaunch.mjs`（`--dry-run` 只印步驟、`--no-build` 只關掉再重開）：先脫離成獨立行程（App 一關 PTY 會被收掉），關閉打包版 → 用**目前工作目錄**重新打包（不 git pull）→ 重開，進度在 `cc-client/relaunch.log`。
- 可測的邏輯在 `tools/relaunch-lib.mjs`（`relaunch.test.js`，全部注入假 ps／kill／fs）：App 在 SIGKILL 後仍沒關乾淨就中止、不動 `dist/`；打包失敗把舊版搬回原位，搬不回去就從備份位置 `dist/mac-arm64.old-<時間>` 開，不會落得沒有 App 可開。
- 同時只跑一個（`cc-client/relaunch.lock` 記脫離後的 pid）；從備份位置開的 App 下次也認得、關得掉，打包成功後清掉所有 `.old-*`；路徑先 `realpath`、比對不分大小寫。

## 更新檢查（#41／#44／#45）

- `createUpdater({root})` 只有 `get()`／`check()`；同時只跑一次。`CC_APP_ROOT` 可覆寫要檢查的根目錄（測試用）。
- 有 `.git` ＝ source：fetch 後比 `HEAD...origin/<分支>`，只有 behind>0 且 ahead=0 才 `available`；`items`＝新 commit 標題。
- 否則 packaged（#45）：直接 `fetch` `https://api.github.com/repos/foolspark/overworkbench/releases/latest`（公開 repo，不需 gh、不帶 token；未登入每小時 60 次，排程每 5 分鐘一次夠用），tag 去 `v` 後與本機 package.json 版號 `compareSemver`，遠端較新才 `available`；`latest.id`＝tag、`items`＝Release 說明、`url`＝Release 頁；連不上／404／超過查詢上限（403＋`x-ratelimit-remaining: 0` 或 429）／其他 HTTP／非 JSON 各有可讀的 `error`，只顯示在「關於」頁；`CC_RELEASE_API` 可指向假 GitHub（`update-packaged.test.js` 起本機 http），**`CC_HOME`／`CC_BOOT_TEST` 下沒指定就 fail-closed、不連真的 GitHub**（安全底線 6）；`POST /api/update/open-release` 只開狀態裡本 repo releases 網址。
- 狀態 `{mode,current,latest,behind,ahead,items,url,available,checkedAt,error}` 存 `cc-client/update.json`，失敗只更新 `error`／`checkedAt`；`latest.id` 是略過／toast 比對用的目標 id。
- API `GET /api/update`、`POST /api/update/check`（回 `{ok,status}`、並廣播 WS `{t:'update',status}`）。
- **自動排程**（#44）：`createUpdateSchedule`（同檔）啟動即檢查、之後每 5 分鐘，每次推 WS `update`；設定 `updateCheck`（預設開）經 `POST /api/settings` 切換立即 `sync`；`CC_NO_UPDATE_CHECK=1` 整個不排程。
- 前端 `store.js` 的 `updateNotify()`＝available 且無 error 且 `latest.id` ≠ state `updateDismissed`（「略過這版」寫它）→ 設定內「關於」旁小點（`.nav-dot`）＋每個 id 只跳一次 toast（localStorage `cc2.updateToasted`）；設定鈕小點（`.has-dot`）另外要求還沒打開過設定（`updateUnseen`，打開設定即 `markUpdateSeen` 記 localStorage `cc2.updateSeen`）。

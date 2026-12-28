# 打包、重新打包、更新檢查

- 涵蓋：`tools/pack.mjs`、`tools/relaunch.mjs`＋`relaunch-lib.mjs`、package.json 的 `build`、`v2/core/update.js`＋`v2/server/routes/update.js`、前端更新提示；發布流程見根目錄 `CLAUDE.md`「版號與發布」

## Windows 打包

- 雙擊根目錄「打包.cmd」或跑 `npm run pack`（AI 呼叫用 `node tools/pack.mjs`：非互動，成功結束碼 0、最後一行是 exe 路徑）。產出 `dist/win-unpacked/overworkbench.exe`（`dist/` 已 gitignore）。
- 打的是**目前工作目錄**（不自動 pull），開頭會印分支、commit、是否有未 commit 變更。打包版只反映打包當下的程式，改了要重打。
- electron-builder 設在 package.json 的 `build`。**`asar: false` 與 `npmRebuild: false` 不可改**：外部 claude 要讀 `v2/plugins`（marketplace、.cjs hook），node-pty 的 conpty 檔也要在實體路徑；目前唯一的原生模組 `@lydell/node-pty` 是 N-API 預編譯，不需要對 Electron 重編。`productName` 保持 ASCII。
- **NSIS 安裝檔（CC-139）**：`node tools/pack.mjs --installer` 不重打，把既有的 `dist/win-unpacked` 以 `--prepackaged` 包成 `dist/overworkbench-<版本>-win-x64-setup.exe`（`--publish never`）。設定在 `build.nsis`：逐步安裝、繁中介面、可選安裝路徑與「只為我／所有使用者」（預設 `perMachine: false`＝`%LOCALAPPDATA%\Programs\overworkbench`、免管理員）、解除安裝不刪 userData、開始選單＋桌面捷徑；`tools/installer.nsh`（UTF-8 含 BOM）在已裝同一版時先問「修復／移除」（比登錄的 `DisplayVersion`，不同版直接安裝），移除＝執行登錄的 `UninstallString`；檔名規則要和 `v2/core/update.js` 的 `pickDownload` 對得上（`packaging-config.test.js` 守）。升版時安裝程式預設沿用登錄裡上次的安裝路徑，插件 marketplace 的註冊路徑不變（使用者手動改路徑才會變）（zip 每版解壓到不同資料夾會變）。不簽章、不接 electron-updater；更新走「設定 → 關於」的「下載安裝檔」。release 流程：打包 → 自檢 win-unpacked → `--installer` → 改名打 zip；附檔另有 `SHA256SUMS.txt`（publish job 算）與 build provenance（`actions/attest-build-provenance`，build job 要 `id-token`／`attestations: write`）。
- **App 圖示（CC-140）**：來源是 `tools/app-icon-source.png`（1024px 透明底），`npm run icon -- [新圖.png]`（`tools/app-icon.cjs`，要用 Electron 跑）產出 `electron/icon/app.ico`（16/24/32/48/256；<256 存 BMP、NSIS 才吃，≤48 先裁到圖案本體再縮）、`app.icns`、`app.png`（512）與 `v2/web/favicon.ico`，產物都 commit。接到 `build.win.icon`／`build.mac.icon`（NSIS 安裝檔、解除安裝檔、捷徑跟著 win.icon）、`electron/main.js` 的 `APP_ICON`（非 macOS 的 BrowserWindow `icon`；macOS 原始碼版設 Dock）、`index.html` 的 favicon、`install.ps1` 捷徑的 IconLocation（舊捷徑會被判過期重建）。`win.signAndEditExecutable: true` 才會用 rcedit 改寫 exe 的圖示與版本資訊；沒有憑證時簽章自動略過（log 印 `no code signing certificate configured`），不需要下載或設定任何簽章工具。`app.icns` 執行期用不到，`build.files` 排除。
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
- 否則 packaged（#45）：直接 `fetch` `https://api.github.com/repos/foolspark/overworkbench/releases/latest`（公開 repo，不需 gh、不帶 token；未登入每小時 60 次，排程每 5 分鐘一次夠用），tag 去 `v` 後與本機 package.json 版號 `compareSemver`，遠端較新才 `available`；`latest.id`＝tag、`items`＝Release 說明、`url`＝Release 頁；連不上／404／超過查詢上限（403＋`x-ratelimit-remaining: 0` 或 429）／其他 HTTP／非 JSON 各有可讀的 `error`，只顯示在「關於」頁；`CC_RELEASE_API` 可指向假 GitHub（`update-packaged.test.js` 起本機 http），**`CC_HOME`／`CC_BOOT_TEST` 下沒指定就 fail-closed、不連真的 GitHub**（安全底線 6）；`POST /api/update/open-release` 只開狀態裡本 repo releases 網址，**遠端裝置 403**；`GET /api/update` 多回 `local`（是否本機），遠端時「關於」改成在手機上直接開 Release 連結、不顯示下載鈕。
- 手動更新（CC-139，不自動安裝）：packaged 的狀態多一個 `download`＝`pickDownload(rel.assets)`（Windows 挑 `-win-x64-setup.exe`、macOS 挑 `-mac-<arch>.zip`，網址要以 `https://github.com/foolspark/overworkbench/releases/download/` 開頭，否則 null）；「關於」在 available 且有 download 時顯示「下載安裝檔」／「下載新版」，打 `POST /api/update/open-download` 用系統瀏覽器開那個網址。**遠端裝置一律 403**（安全底線 3，`remote.test.js` 守）。
- 狀態 `{mode,current,latest,behind,ahead,items,url,download,available,checkedAt,error}` 存 `cc-client/update.json`，失敗只更新 `error`／`checkedAt`；`latest.id` 是略過／toast 比對用的目標 id。
- API `GET /api/update`、`POST /api/update/check`（回 `{ok,status}`、並廣播 WS `{t:'update',status}`）。
- **自動排程**（#44）：`createUpdateSchedule`（同檔）啟動即檢查、之後每 5 分鐘，每次推 WS `update`；設定 `updateCheck`（預設開）經 `POST /api/settings` 切換立即 `sync`；`CC_NO_UPDATE_CHECK=1` 整個不排程。
- 前端 `store.js` 的 `updateNotify()`＝available 且無 error 且 `latest.id` ≠ state `updateDismissed`（「略過這版」寫它）→ 設定內「關於」旁小點（`.nav-dot`）＋每個 id 只跳一次 toast（localStorage `cc2.updateToasted`）；設定鈕小點（`.has-dot`）另外要求還沒打開過設定（`updateUnseen`，打開設定即 `markUpdateSeen` 記 localStorage `cc2.updateSeen`）。

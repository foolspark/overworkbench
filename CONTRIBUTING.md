# 參與開發

歡迎送 issue 和 PR。流程圖解看 `docs/dev-flow.html`（用瀏覽器開）。功能與操作看 `README.md`；架構、模組邊界與不能破的規則看 `CLAUDE.md` 和 `docs/AI/`（用 AI 協作時它們會自動載入）。

## 開發環境

- Node.js 22 以上，`npm ci` 裝相依套件。
- `npm start`（Electron）或 `npm run web`（瀏覽器）啟動；改了 `v2/web/*` 按 Ctrl+R，改了 `v2/server/*`、`v2/core/*`、`electron/main.js` 要完全關閉再重開。

## 流程

1. 先開 issue 或在既有 issue 留言說要做，避免兩個人做同一件事。
2. 從最新的 `main` 開分支，命名 `feat/…`、`fix/…`、`docs/…`。
3. 一個 PR 只做一件事。PR 會以 squash 合併，PR 標題就是 main 上那筆 commit 的訊息，格式 `類型(範圍): 說明`，例如 `fix(terminal): 分頁拖出後游標位置錯誤`；類型用 `feat`、`fix`、`perf`、`refactor`、`docs`、`test`、`chore`。squash 的預設訊息維持「PR 標題＋各 commit 訊息」（repo 設定 `squash_merge_commit_message=COMMIT_MESSAGES`），main 上那筆的內文才留著 spec 切片的 `[<編號> AC…]` 標記，不要改成只留 PR 描述或空白。
4. 送 PR 前本機跑 `npm test`（分階段執行；開發中可用 `--changed` 或 `--tier=unit` 只跑一部分，push 前仍跑完整的）；CI 會在 Windows 上跑完整測試並檢查版號，審查由必過檢查 `review-gate`（`.github/workflows/review-gate.yml`）把關，先要 AI 通過：CodeRabbit 核准（設定在 `.coderabbit.yaml`；沒自動開始就在 PR 留言 `@coderabbitai review`），或本機 AI 審查判定通過。再看作者在 repo 的角色：①admin（含組織 owner）AI 通過就能合；②其他人（write、maintain、外部 fork）還要一位 admin 核准。有寫入權的人「要求修改」就擋，狀態描述會列出成立的是哪一條。本機 AI 審查是雙擊根目錄「AI審查.cmd」（`tools/ai-review.mjs`），用自己本機登入的 claude 審 PR 最新的 commit、留言並回報 `ai-review-local` 狀態。核准與審查都只算 PR 最新的 commit（之後再 push 就要重審）。admin 照常可以 bypass。三項檢查（`test`、`version-guard`、`review-gate`）都綠燈才能合併。
5. 加上標籤 `enhancement`、`bug` 或 `documentation`，Release 說明依它分組。

## 版號與發布

- **功能 PR 不要改 `package.json` 的 `version`**，CI 會擋。
- 發版由維護者執行 `node tools/release.mjs <patch|minor>`：從最新的 `main` 開 `release/x.y.z` 分支、只改版號並 commit，push 後開成 release PR；合併進 `main` 後 `.github/workflows/release.yml` 自動打包 Windows／macOS 並建立 Release。
- 只有修正就升 patch；含新功能升 minor。發出去的版本不刪 tag、不改附檔，有問題就修好再發下一個 patch。

## 必守規則

`CLAUDE.md` 的「安全底線」是硬限制（token 驗證、CSP、遠端閘門、憑證不外流、刪除進回收區、測試只碰假的外部世界、公開閘門），每條都有守門測試，改到相關程式先跑那支。特別注意：

- 測試只能用拋棄式 `CC_HOME` 和假指令，不碰真的憑證庫、終端或網路服務。
- 追蹤的檔案不得出現個人資訊（家目錄使用者名稱、email、token、金鑰），網址與品牌名要在 `tools/public-gate/allowlist.json` 的白名單內；`v2/test/public-gate.test.js` 會檢查。

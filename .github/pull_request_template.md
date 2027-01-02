## 改了什麼

<!-- 一兩句說明這個 PR 做什麼、為什麼；有對應 issue 寫 Closes #編號 -->

## 怎麼驗證

<!-- 跑了哪些測試、手動試了什麼；畫面改動附截圖 -->

## 自檢

- [ ] 本機 `npm test` 全綠（分階段執行；至少 `npm test -- --changed`，或 `--tier=unit` 先跑單層）
- [ ] 沒有改 `package.json` 的 `version`（版號只由 release PR 改）
- [ ] 動到某個功能時讀過它的模組宣告（`docs/AI/features.md`），改了宣告或 `v2/server/index.js` 行號有跑 `node tools/features.mjs --sync-lines`
- [ ] 沒有放進個人資訊（家目錄使用者名稱、email、token、金鑰）或白名單外的網址
- [ ] 加上標籤：`enhancement`（新功能）、`bug`（修正）或 `documentation`（文件），Release 說明依它分組

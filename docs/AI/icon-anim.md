# 圖示點擊動態 — AI Context

> 讀者：AI agent。目的：新增或修改「點擊圖示播一次動畫」前讀這份。上限 150 行。

## 範圍

- 涵蓋：`v2/web/js/icon-anim-map.js`（純邏輯：圖示名稱＋環境 → 動畫 class 或 null）、`icon-anim.js`（文件層級委派、掛／拆 class）、`style.css` 緊接 `.ic.spin` 之後的動畫、`v2/web/icons.anim.LICENSE`、`v2/test/icon-anim.test.js`
- 相關 issue：spec #95、子票 #107（機制＋示範 `refresh-cw`）；第一批移植 #108
- 動畫時長與 easing 走 `docs/AI/motion.md` 的 tokens；減少動態規則也在那份

## 運作

- `wireIconAnim()`（`app.js`）在 `document` 掛一個 **capture** 的 `click`：找被點的 `button, [role=button]`，對裡面第一個 `svg.ic` 呼叫 `playIcon`。**不** `preventDefault`／`stopPropagation`、不動焦點，各處的點擊行為不受影響；呼叫點不用改。
- `playIcon`：讀 `<use href="#i-名稱">` → `iconAnim(名稱, {reduced, disabled, spinning})`；有動畫才播：先停掉等待中的結束監聽、拿掉所有已登記的動畫 class、`getBoundingClientRect()` 強制 reflow、再加 class（連點＝從頭重播，不疊加）。class 由 `whenAnimationDone`（`leave.js`，名稱相符的 `animationend`，逾時保險＝slow＋200ms）拿掉。
- 不播的情況：減少動態（`prefersReducedMotion()`；CSS 端 `--motion-slow` 也歸零，雙保險）、按鈕 `disabled`／`aria-disabled="true"`、圖示本身是 `spin`（載入中）、未登記的圖示。
- 只動 `transform`（svg 根元素），不改尺寸與按鈕點擊區；顏色不動（`currentColor`）。與 #103 的按鈕 `:active` 縮放作用在不同元素（button vs 裡面的 svg），可共存。
- 限制：capture 階段就掛 class，若點擊處理器同一刻把整顆按鈕重畫（`replaceChildren`），新元素不會有動畫（舊 svg 已脫離）。

## 已登記（#107＋#108）

`refresh-cw`、`copy`、`check`、`settings`、`download`、`rotate-ccw`（lucide-animated）；`sparkles`（Ultra Lab spark）、`search`（Ultra Lab search）、`scan-search`（Ultra Lab scan）。
- 動畫只作用在 svg 根元素：sprite 的 `<use>` 內部頁面樣式表碰不到，所以原作「內部分件」的動畫（copy 兩張紙錯位、download 只有箭頭動、check 描線）一律改成整顆圖示的 `transform`（check 另加 `opacity`）。
- 結尾必須與靜態重合（class 一拿掉就是原樣）：keyframes 不寫 `100%`／`to`、不用 `forwards`；唯一例外 `settings` 轉 180deg（齒輪點對稱）。`icon-anim.test.js` 守這條。
- 全部用 `--motion-slow`（`whenAnimationDone` 的逾時保險只到 slow＋200ms，更長會被截斷）。
- lucide-animated 沒有 `trash-2`／`pin`／`star`：維持靜態，不硬湊。

## 新增一個動畫

1. `icon-anim-map.js` 的 `ICON_ANIMS` 登記 `'圖示名稱': 'ic-anim-名稱'`（圖示必須在 `icons.svg`；沒有就先改 `tools/icons.mjs` 的 `NAMES`）。
2. `style.css` 加 `.ic.ic-anim-名稱 { animation: ic-anim-名稱 var(--motion-slow|base|fast) var(--motion-ease-out); }` 與 `@keyframes`（只動 `transform`／`opacity`／`stroke-dashoffset`，不寫死毫秒，不動版面屬性；`motion.test.js` 會掃）。
3. 素材來源：lucide-animated（MIT）把 Motion 的 variants 轉寫成 CSS，不引入 React／Motion、不在執行期載入外部資源。來源檔、版本（commit）寫進 `icons.anim.LICENSE`；Ultra Lab 素材用到時同樣在該檔補一段。
4. `icon-anim.test.js` 自動對照三件事（圖示在 icons.svg、keyframes 與 class 在 style.css、授權檔存在）。

## 驗證（#107）

- `node --test v2/test/icon-anim.test.js`；`npm test`。
- Electron 自檢（`CC_BOOT_SHOT_SCRIPT`，`js` 步驟在頁面注入一顆 `<button><svg class="ic"><use href="#i-refresh-cw"/></svg></button>`，真的 `mouse` 點擊，量 `svg.getAttribute('class')`、`svg.getAnimations()`、按鈕 `getBoundingClientRect()`）：點後 class 掛上、animation `ic-anim-refresh` 240ms、約 450ms 後 class 移除；第二次點擊時動畫 `currentTime` 回到小值（重播）；按鈕位置與尺寸不變；點擊處理器照常執行、`defaultPrevented` 為 false。配 `CC_BOOT_REDUCED_MOTION=1`：class 從不掛上、`getAnimations()` 為空、點擊照常。

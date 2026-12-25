# 動態規範（motion tokens） — AI Context

> 讀者：AI agent。目的：新增或修改任何 transition／animation（含 JS 動畫）前讀這份，不必重讀全部樣式。上限 150 行。

## 範圍

- 涵蓋：`v2/web/style.css` 開頭的 `:root` motion tokens 與全域 `@media (prefers-reduced-motion: reduce)`、全站所有 `transition`／`animation` 的引用方式、`v2/test/motion.test.js`（靜態守門）、`electron/main.js` 的 `CC_BOOT_REDUCED_MOTION`（自檢模擬減少動態）
- 相關 issue：spec #96（動態規範）與子票 #101（本文件、tokens、CSS 遷移）、#102（JS 動畫時長模組）、#103（按鈕 hover／`:active`／`:focus-visible` 與審計附錄）、#104（圖層、選單、toast 的進出場）、#105（桌面側欄／資訊欄開關的進出場）、#106（分頁與對話清單項目的進出場）；#99（側欄／資訊欄、分頁、清單的結構動態，含 `#terms` 實測）；#95（圖示點擊動態）
- 相關人類文件：無

## Tokens（命名是契約，下游票照名字引用，不要改名）

全部定義在 `style.css` 開頭的 `:root`（與配色變數分開；主題由 `theme.js` 寫在 body 的 inline style，蓋不到也不該帶 `--motion-*`，`motion.test.js` 會擋 `core/themes.js` 出現這個前綴）。

| token | 值 | 用在 |
|---|---|---|
| `--motion-fast` | 100ms | hover、按下（`:active`）、焦點、拖曳把手淡入：高頻、小面積 |
| `--motion-base` | 160ms | 選單、清單項目、toast、開關（switch）、摺疊箭頭、拖曳陰影與回彈 |
| `--motion-slow` | 240ms | 圖層（`.layer`／`.box`）、手機底部面板、手機抽屜、大面積切換 |
| `--motion-fast-out`／`-base-out`／`-slow-out` | `calc(進場 * .65)` | 退場（關閉、收起）。退場一律比進場短 |
| `--motion-ease-out` | `cubic-bezier(.2, .8, .2, 1)` | 進場、回饋（預設選它） |
| `--motion-ease-in` | `cubic-bezier(.4, 0, 1, 1)` | 退場 |
| `--motion-ease-in-out` | `cubic-bezier(.4, 0, .2, 1)` | 原地位置移動（開關的圓鈕） |
| `--motion-loop` | `infinite` | 持續型動畫（轉圈、脈動）的次數；減少動態時是 `0` |

- 全站只有這三檔。要整體調快／調慢只改 `:root` 的數值，不改各處引用。
- `-out` 是由進場推出來的（不是另一組毫秒），所以減少動態時只要把三檔設成 `0ms` 就一起歸零。
- 寫法：`transition: transform var(--motion-base) var(--motion-ease-out);`、`animation: box-in var(--motion-slow) var(--motion-ease-out);`。一個元素兩個方向要不同節奏時，進場值寫在「開」的狀態、退場值寫在基本狀態（transition 用的是目標狀態那條規則），例：手機抽屜 `#sidebar`（關＝`--motion-slow-out` ＋ ease-in、`visibility 0s var(--motion-slow-out)`）與 `body.m-side #sidebar`（開＝`--motion-slow` ＋ ease-out）。

## 減少動態效果

- 全站**只有一條** `@media (prefers-reduced-motion: reduce)`，緊接在 tokens 之後：三檔設 `0ms`、`--motion-loop` 設 `0`。引用 token 的過渡與動畫自動變成直接切換；持續型動畫播 0 次＝停在元素本身的靜態樣式（轉圈的環停住、脈動停在不透明），仍看得出「進行中」。
- 不要在別處（含手機區塊）另寫 reduced-motion 規則；原本 5 條零星規則已整併掉（`motion.test.js` 會擋）。
- 必須寫 `0ms` 不能寫 `0`：時間不收無單位的 0，`calc(0 * .65)` 會讓引用它的整條宣告失效、退回瀏覽器預設。
- 時長 0 的 **animation 仍會發 `animationend`**；時長 0 的 **transition 不會發 `transitionend`**。要「等動畫結束才做事」（例：#104 的先退場再移除、#99 的先退場再加 `no-side`）一律用 animation＋`animationend`，並加逾時保險，不要依賴 `transitionend`。
- JS 動畫（`element.animate()`）不受 CSS 規則影響：一律用 `v2/web/js/motion-map.js`（純邏輯）取時長——`animOpts('base')`（回 `{duration, easing}`，減少動態時 duration 為 0）、`motionMs(level, {out, reduced})`、`motionEase(name)`、`prefersReducedMotion()`。數值（`DURATIONS`、`OUT_RATIO`、`EASINGS`）與 `:root` tokens 重複一份，`motion.test.js` 對照 style.css 擋住漂移；改 token 數值要同步改它。未知類別回 `base`，不拋錯。

## 例外（狀態動畫，不屬於三檔）

宣告上要加註解 `/* motion-ok：原因 */`，緊跟在那則宣告的分號後面（只放行它緊跟的那一則），而且只能是下面這幾種（`motion.test.js` 的 `EXCEPTIONS`）。新增例外要先改這張表與測試的清單。

| 動畫 | 時長 | 為什麼不用 token | 減少動態時 |
|---|---|---|---|
| `hold-fill`、`#actionbar button.holding` 的 `scale` | `var(--hold, .35s)` | 長按蓄力的進度，時長＝`dragsort.js` 的 `HOLD`（JS 用 `--hold` 傳進來），必須與計時器一致 | 照播：它是唯一的長按進度提示（底色由左往右填滿；動作列按鈕同時縮到 97%，幅度極小、與進度同步）。是否要在減少動態時拿掉那 3% 縮放留給 #96 的人工驗收裁決 |
| `drop-flash` | .8s | 落定後的高亮要停留夠久才看得到；`dragsort.js` 等它的 `animationend` 才拿掉 class | 照播：只有顏色淡出，沒有位移（不可改成 `animation: none`，否則 `animationend` 不發、class 不會被移除） |
| `spin`、`ic-spin`、`sp-spin` | .8s／1.1s | 持續型（轉圈）一圈的週期，只在進行中出現 | 次數 `var(--motion-loop)`＝0，停住 |
| `pulse` | 1.2s／1.6s | 持續型（脈動）週期，只在進行中出現 | 同上 |

- 字面的 `0s`（例如 `visibility 0s var(--motion-slow-out)` 的「立即」）不是一檔時長，放行。
- `linear` 放行（轉圈、進度條要等速）；其他 easing 關鍵字（`ease`、`ease-out`…）與 `cubic-bezier()` 在非例外宣告裡一律改引用 token。

## 禁止

- 不對版面屬性做 transition／animation：`width`／`height`（含 min／max）、`top`／`right`／`bottom`／`left`／`inset`、`margin*`、`padding*`、`flex*`、`grid*`、`gap`、`font-size`、`line-height`、`border*-width`、`zoom`；也不用 `transition: all`（或只寫時間的 `transition: .2s`＝all）。`@keyframes` 裡同樣不可出現這些屬性。只動 `transform`（含 `scale`／`translate`）、`opacity`、顏色類、`box-shadow`、`background-size`。
- 目前沒有動畫函式庫，所有動態由 tokens＋CSS／`.animate()` 處理；要引入時，時長同樣接 motion tokens，並一起處理減少動態效果。
- 不在 `transition`／`animation` 寫死毫秒數（例外見上）；JS 的 `.animate()` 也不寫死 `duration`（`motion.test.js` 掃 `web/js/**/*.js`，要改用 `animOpts`／`motionMs`）。
- 平時畫面保持安靜：持續型動畫只用在「進行中」的狀態。

## 與終端 refit 的關係（#99 實測）

- #99 實測（#105 之前的舊行為，現況見下方「側欄與資訊欄開關」）：桌面側欄／資訊欄開關（`toggleLayout`，body 的 `no-side`／`no-insp`）是 `display: none` 直接切換；`#terms` 寬度一步跳變，ResizeObserver 只觸發一次，`tabs.js` 的 ResizeObserver 還有 60ms debounce，所以 `fitTab()` 只在版面落定後跑一次。
- `fitTab()` 會送 PTY `size`，牽動多前端共用終端的尺寸規則（#49，`docs/AI/termshare.md`）。所以**任何會讓 `#terms` 或其祖先寬高連續變化的動畫都不可以做**：版面一步到位，只對面板內容做 `transform`／`opacity`；關閉要先播退場（animation＋`animationend`＋逾時保險）再切版面 class。
- 手機抽屜是 `position: absolute` 疊在內容上、只動 `transform`，不改 `#terms` 尺寸，所以可以有過渡。

## 已遷移的對照（#101）

- fast：`.gutter::after` 底色、`.palette .it .grip` 淡入。
- base：摺疊箭頭（`.grp-h .tw`、`.sub-h .tw`、`.fold .fcaret`、`.ag-chev`）、拖曳中的陰影（`#actionbar button.dragging`、`.palette .it.dragging`）、動作列按鈕回彈 `scale`、開關（`input.ag-sw`、`.rw-switch`；圓鈕用 ease-in-out）。
- slow：`.layer`（`layer-in`）、`.box`（`box-in`）、手機 `.layer.sheet .box`（`sheet-in`）、`lift-pop`、手機抽屜 `#sidebar`／`#m-scrim`（開 slow＋ease-out、關 slow-out＋ease-in）。
- 數值變化：圖層原本 .12s／.16s → 240ms、手機抽屜 .2s → 開 240ms／關 156ms、摺疊箭頭 .12s／.15s → 160ms、hover 類 .12s／.15s → 100ms。手感由 #96 的人工驗收判斷，要調只改 token。

## 驗證

- `node --test v2/test/motion-map.test.js`：JS 時長模組（已知類別、減少動態回 0、未知類別）。
- `node --test v2/test/motion.test.js`：（另含 JS 端：`.animate()` 不寫死 duration、motion-map 數值與 CSS tokens 一致）tokens 存在且 fast < base < slow、退場比例 0.6–0.7、tokens 只在 `:root` 與減少動態規則裡定義、全域只有一條 reduced-motion 且歸零、不寫死時長／easing、例外只在清單內、持續型用 `--motion-loop`、沒有版面屬性動畫，以及偵測規則本身的自我測試。
- Electron 自檢模擬減少動態：`CC_BOOT_TEST=1 CC_BOOT_REDUCED_MOTION=1`（DevTools 協定 `Emulation.setEmulatedMedia`，可與 `CC_BOOT_TOUCH` 併用），配 `CC_BOOT_SHOT_SCRIPT` 的 `js` 步驟量 `matchMedia('(prefers-reduced-motion: reduce)').matches`、`getComputedStyle(...).animationDuration／transitionDuration`、`document.getAnimations()`。開、關模擬各跑一次對照（只看到一個 `0s` 可能只是沒在動）。

## 基礎互動回饋（#103）

- **全域 `button`**：`transition` 含 `background-color／border-color／color／transform／filter`（`--motion-fast`）。`:active`＝`transform: scale(.97)`＋`filter: brightness(.9)`，只用 CSS、不掛 pointer／mouse 事件，不改版面盒子（`offsetWidth／Left`、中心點不變；視覺縮 3%）。不套縮放的：`#softkeys button`（有自己的 `.down`）、`#actionbar button`（只 `filter`；`.holding`／`.dragging` 有自己的 scale）、`.menu button`（用底色）、`:disabled`。
- **列狀項目**（`.tab .conv .grp-h .sub-h .menu button .palette .it` 等）：底色／文字色／框線／box-shadow 的 fast 過渡；`:active` 底色＝accent 16% 混 `--hover`。
- **`:focus-visible`**：按鈕類 `outline: 2px solid var(--accent)`、offset 1px；列狀項目 offset -2px（外層 overflow 會切外框）。
- 觸控沒有 hover，`:active` 是主要回饋。守門：`motion.test.js` 的 #103 四條。

## 審計附錄（#103，全站互動元件 × 狀態）

「有」＝已走 token；「缺」＝已知缺口。量測用 Electron 自檢（`{mouse, hold, during}` 步驟，按住 250ms 量 `:active`）。

| 元件 | hover | active | focus-visible | disabled | loading | 進場／退場 |
|---|---|---|---|---|---|---|
| 一般 `button`（icon／chip／primary／danger） | 有（fast） | 有（scale＋brightness） | 有 | `opacity .5`、無按下回饋 | — | — |
| 鍵列 `#softkeys button` | 刻意取消 | `.down`（原有） | 不適用（`tabindex=-1`） | — | — | — |
| 動作列 `#actionbar button` | 有 | `filter`；長按 `.holding` scale | 有 | — | — | 拖曳 `lift-pop` |
| 分頁 `.tab` | 有 | 有（底色） | 缺：不可聚焦（非 button、無 tabindex） | — | `.st.busy` 轉圈 | `tab-in`／`tab-out`（#106，base） |
| 側欄 `.conv／.grp-h／.sub-h` | 有 | 有 | 缺：同上 | — | `.dot.busy` | `.conv`：`row-in`／`row-out`（#106，base）；群組無 |
| 選單項目 `.menu button` | 有 | 有（底色） | 有 | — | — | `.menu` 進場 `menu-in`、退場 `.leaving`（#104，base） |
| 圖層 `.layer／.box` | — | — | 有 | — | — | 進場有；退場 `.leaving`（#104，slow-out；`layer.js` 經 `leave()`） |
| toast | — | — | — | — | — | 進場 `toast-in`、退場 `.leaving`（#104，base） |
| 開關 `ag-sw／rw-switch` | 有 | — | 有 | `opacity .45` | — | 圓鈕 base 過渡 |
| 頂列 working 按鈕 | — | — | — | — | `pulse`（持續型） | — |

**spec 標「待確認」的項目結論**

1. 圖層關閉方式：原為同步 `layer.remove()`，#104 改為先退場再移除（見下節）。
2. `.menu`、`.toast`：原無進出場，#104 補上。
3. 桌面側欄／資訊欄開合：原為 `display: none` 直接切換，#105 補上進出場（見「側欄與資訊欄開關」）。
4. 分頁、列表項目不可鍵盤聚焦：`:focus-visible` 規則已備好，但要有 `tabindex`＋Enter／Space 處理才有意義，屬鍵盤操作的產品決策，本票不做。
5. 觸控 `:active`：Electron 自檢用 CDP 觸控注入量不到 `:active`（`:hover` 也是 false），只能實機驗；按鈕 44px 尺寸未變。
6. 自檢工具：`mouse`／`tap` 步驟新增 `during`（按住 `hold` 毫秒時量一次）；`mouse` 座標依 `webContents.getZoomFactor()` 換算（頁面縮放≠1 時原本會點歪）。

## 先退場再移除（#104，共用模式）

- `v2/web/js/leave.js` 的 `leave(el, level)`：加 class `leaving`（CSS 播 `*-out` 動畫＋`pointer-events: none`，`forwards`）、設 `inert`，等**該元素自己**的 `animationend`（`e.target === el`，子元素冒泡的不算）或 `leaveDeadline(level)`（退場時長＋80ms 保險，`motion-map.js`）才 `remove()`；減少動態同步移除（不等事件）；重複呼叫無效。#99 之後要「先退場再隱藏」沿用它或同一做法。
- 狀態一律先生效、只有視覺延後：`layer.js` 的 `close()` 先 `splice` 堆疊、再 `leave(layer,'slow')`、再 `onClose`（回呼只呼叫一次；Esc 對象立即換成下一層；`hasLayer()` 立即為 false）。`closeMenu()` 先清 `openMenu` 再 `leave`。toast 到時間才 `leave`。
- CSS：進場 `.menu`（`menu-in`）、`.toast`（`toast-in`）用 base；`.layer.leaving`／`.layer.leaving .box`／`.layer.sheet.leaving .box`（slow-out＋ease-in）、`.menu.leaving`／`.toast.leaving`（base-out）。只動 `opacity`／`transform`。
- 量測（Electron，`CC_BOOT_SHOT_SCRIPT` 的 `js` 步驟；`CC_BOOT_REDUCED_MOTION` 是「有設就開」，要關得 unset 而非設 0）：一般模式圖層 `layer-out` 0.156s、關閉當下元素仍在、`inert`、`pointer-events: none`，約 165ms 後移除；選單 0.104s、toast 0.104s；連續 12 次開關＋重複 close：`onClose` 12 次、`#layers` 無殘留。減少動態：全部同步移除（0ms）。
- 測試：`test/leave.test.js`（假元素：移除時機、逾時保險、減少動態、守門 layer.js 不直接 remove）、`motion-map.test.js` 的 `leaveDeadline`、`motion.test.js` 的 #104 CSS 守門。

## 側欄與資訊欄開關（#105，`v2/web/js/panelfx.js`）

- 版面仍一步到位，只動面板內容：開＝當下拿掉 `no-side`／`no-insp`（#terms 變一次）再加 `.entering`（`panel-in`，slow＋ease-out）；關＝先加 `.leaving`＋`inert`（`panel-out`，slow-out＋ease-in、forwards、`pointer-events: none`），等面板**自己的、名稱相符的** `animationend`（或逾時保險）才加 class，終端那時才 fit。位移 `--panel-dx`（側欄 -12px、資訊欄 12px，往所在邊緣）；退場中旁邊的 gutter 不能拖。
- `toggleLayout` 的方向看 `panelShown()`（退場中＝已關），**不看 body 的 class**；layout 按下當下就存；`setPanel` 的 `onLayout` 只在 class 真的切換時呼叫（補 window `resize`）。退場中再按＝取消退場（版面沒動、0 次 RO；內容從透明度 0 重新進場）；進場中再按＝轉退場（從透明度 1 起播）。這兩個跳點是已知取捨，手感留給 #99 的人工驗收。減少動態＝同步切換，與 #105 之前完全相同。
- 「等自己的 animationend 或逾時」的核心在 `leave.js` 的 `whenAnimationDone(el, name, ms, fn)`（回傳取消函式），`leave()` 也用它。
- 手機區塊對 `.entering`／`.leaving` 設 `animation: none`（JS 在手機只走抽屜，這只防跨斷點時殘留的一次，由逾時保險收尾）。
- 量測（Electron 自檢，假 claude，掛 `WebSocket.prototype.send` 記 `size`、逐幀量 `#terms` 寬）：關閉 RO 1 次在約 167ms（動畫幀寬度不變）、開啟 RO 1 次在當下；單次開關的 size 序列與改動前相同；減少動態與手機尺寸（390x844＋觸控）的 RO／size／狀態序列與改動前逐項相同。測試：`test/panelfx.test.js`。

## 分頁與清單項目（#106，`v2/web/js/listfx.js`＋純邏輯 `listfx-map.js`）

- 分頁列（`renderTabs`）與側欄（`renderSidebar`）每次都整片 `replaceChildren`，活動標記、`convs`、`active` 一秒內就會重畫好幾次，所以不能「元素出現就播」：
  - **誰該播看源頭**：分頁進場只在 `ws:started` 真的新建分頁時 `tabFx.enter(id)`（`ws:hello` 接回、重連不播）；退場只在 `closeTab`（拖出 `detachTab`、伺服器收掉的不播）。側欄比 `S.convs` 的 `id|state`（`changedIds`，還沒載入過＝不當上一份），再由 `planRows` 挑「資料有變的 id」的新列／消失的列；列鍵＝`群組鍵|id`（`data-fx`）。收合、「更多」、`projectSort`、換位、重送同一份資料都不播；歸檔＝舊列退場＋已歸檔裡的新列進場（群組收合時看不到）。一次超過 `MAX_ROW_FX`（10）列＝整批換清單（開關 agent、伺服器重啟、全部歸檔），整批直接切換。
  - **重畫不重播**：進場中的鍵，每次重畫出來的新元素加 `.entering`＋`animation-delay: -經過毫秒`（插進畫面前就標好，不多一次 DOM 變動），自己的 `animationend`（或逾時）拿掉。
  - **退場用複本**：`leave(el)` 在重畫前 `cloneNode`，拿掉 `data-id`／`data-cpin`／`active`／`draggable`／`title`，加 `.leaving`＋`inert`＋`aria-hidden`，記前後鄰居的 `data-fx`；每次重畫後 `restore(root)` 插回（前一列之後 → 後一列之前 → 分頁列放到新分頁鈕前；側欄找不到鄰居就不插，例如整個專案群組跟著消失）。播完（名稱相符的 `animationend` 或 `leaveDeadline` 逾時）移除；被下一次重畫換掉的舊複本取消等待。分頁全部關掉時（`T.tabs` 空）不留複本（`clear()`）：手機版面分頁比新分頁鈕高 1px，複本撐著分頁列會讓 `#terms` 多變一次。
- 狀態一律先生效：`T.tabs`、`T.active`、焦點在 `removeTab` 當下就換好（Ctrl+Shift+W 連按不受影響），複本 `inert`＋`pointer-events: none` 點不到。合併插入點（`xMarks`）用 `.tab:not(.leaving)`；`holdToSort`／`flashDrop` 認 `data-cpin`，複本沒有。
- CSS：`.tab.entering`／`.tab.leaving`（`tab-in`／`tab-out`，`scale(.94)`＋淡入淡出，`transform-origin` 底邊，不超出分頁列、不出捲軸）、`.conv.entering`／`.conv.leaving`（`row-in`／`row-out`，往左 8px）。進場 base＋ease-out、退場 base-out＋ease-in。分頁列寬度不做動畫：複本佔位到退場結束，之後一步到位。
- 已知取捨（手感留給 #99 人工驗收）：進場還沒播完就關掉，複本從不透明起播退場；退場中拖曳換序，複本跟著原本的鄰居走。
- 減少動態：`enter`／`leave` 直接不做事（不加 class、不留複本），DOM 變動與 #106 之前相同。
- `#terms`：分頁列高度固定（`--tabs-h`／34px）；只有「分頁列剛好超出寬度、出現橫向捲軸（+2px）」時，關掉一個讓捲軸消失的那次 `#terms` 變化會延後到複本移除（約 104ms），RO 與 PTY `size` 次數不變。
- 量測（Electron 自檢，假 claude，逐幀量 `#terms`、`#tabs`、RO、WebSocket `size`、`MutationObserver`）：開／關／連關 4 個／選單關多個／開了馬上關／開關期間連續 `emit('tabs'|'convs')`：RO、size、`#terms` 尺寸序列與改動前相同，opacity 逐幀單調；側欄閒置 5 秒 0 變動、重送同一份 `convs` 的變動數與改動前相同。測試：`test/listfx.test.js`（判定＋接線守門）、`motion.test.js` 的 #106 CSS 守門。

# brief：需求三段的共用結構與決策排序

> T-007（spec：`docs/specs/T-007_需求三段串成可升級流程.md`）。需求簡報（插件 id `vibe`）→ 需求問答（`grill` 面板版）→ 需求規格（`spec`）是同一條需求流程的三種深度，用同一份 brief 逐段升級。顯示名稱改了，id、資料夾、設定鍵沒改。三種深度的入口（頂列、空白頁、手機「更多」）T-042 起收進同一個「需求」選單（`v2/web/js/req-map.js` 產生項目），Ctrl+K 的三條指令照舊。

## brief 的形狀（`v2/core/brief.js`）

```
{ schemaVersion: 1, goal, background, do[], dont[], ac[], proof[], open[] }
```

- `open` 每題 ＝ spec 的題目形狀 `QUESTION`（`id kind askWho question background blocks reversible options[{key,text,recommended}] cost default`），另加：
  - `resolveBy`：`lookup`（讀檔或實驗能回答）｜`human`（要人決定）。**不要和 `kind` 混用**：`kind` 是 spec 原意的「判斷／確認」（D8）。
  - `ref`：`'<插件>:<題號>'`（`vibe:O1`、`grill:Q3`）；**最後回答它的插件覆寫 ref，原本的存進 `from`**（D9）。
  - `decision`：`{choice,text,by,basis,date}`，由程式依作答填；沒答＝`null`。AI 不填。
- `normalizeBrief(raw)`：不是物件或 `schemaVersion !== 1` 丟錯（API 回 400、不建紀錄），缺的欄位補空字串／空陣列。外部帶進來的 brief 一律先過它。
- `BRIEF_ROUND`：需求問答面板版每一輪的結構化輸出 `{ done, questions: QUESTION[], brief: {goal…proof} }`；沒 done 時 brief 各欄是空的，程式只在 done 時採用（D27）。

## 作答與決策（spec 的 ask／review 與面板版共用）

- `normalizeQuestions(qs, { step, prefix, start, round })`：選項補 key、沒標推薦的第一個當推薦、必答題（`mustAnswer`＝不能回頭或會擋住需求）清掉 default。
- `decide(q, answer, { by, auto, date })`：一題 → 一筆決策；`basis` 只有「照建議／改選／另外指定／AI 建議／沒回就照預設」五種（spec 的 `decisionLine` 印得出來）。
- `renumber(ds)`：照陣列順序重編 D1…Dn。
- spec 的 `answer()` 遇到必答題沒回 → 400；**面板版沒回就是略過**（不產生決策、留在 brief.open，D10）。

## 決策整體排序（`orderDecisions`）

brief 帶進來的（q 是 `插件:題號`）→ `GOAL`（更正目標）→ ask 的 `Q` → review 的 `GAP-` → 調整的 `ADJ-`，同類照原順序。

- 調整中（`keep`＝調整前 base 的決策數）：前 keep 筆原樣不動，這次調整新增的接在後面、GOAL 排最前，其餘照發生順序（GAP-22：既有調整流程 ADJ 在該次調整的 GAP 前面，`writeAdjusted` 也靠「base 之後的就是這次調整的決策」寫變更紀錄）。
- 沒有 brief 和 GOAL 時結果和改動前相同（B3）。
- 需求規格從 brief 起跑：ask 一開始就把已決定題轉成 D1…Dk（`preDecisions`），掃描又出了同一題文字就濾掉；重跑 ask／classify 時依 `run.input.brief` 補回。
- 更正目標：`run.goal {text,by,date}` 以最後一次為準，ask 每次重組時寫成一筆 GOAL；已完成的 run 走調整升版、GOAL 放在 `adjusting.goal`（取消調整就撤回）。

## 三段怎麼接（前端 `v2/web/js/upgrade-map.js`）

| 從 | 到 | 原文 | brief |
|---|---|---|---|
| 需求簡報 | 需求問答 | `topic`＝編輯後的 vibe 文字 | 原始產出（不跟著 textarea 改，D17） |
| 需求簡報 | 需求規格 | `raw`＝編輯後的 vibe 文字 | 同上 |
| 需求問答 | 需求規格 | `raw`＝`run.topic`（不混入 brief 的 Markdown，D26） | `run.brief` |

- 按鈕照 `bgPlugOn(目標插件)` 顯示（`store.js`），`plugins-changed` 時重畫；升級不清空來源的內容。
- 需求問答收到 brief：還沒決定的 `human` 題直接成為第 1 輪（不呼叫 AI，`from`＝原 ref）；`lookup` 題寫進下一輪提示詞讓 AI 先查（D11）。沒有 human 題就照常由 AI 出第 1 輪。
- 起始表單的預填帶 `prefill:true`，關掉圖層就清掉（`formAfterClose`）；一般開啟的草稿照舊保留（B21）。
- 需求簡報「填入目前對話」：brief 還有沒決定的題、而且需求問答開著時先問「要先需求問答嗎？」（取消｜直接填入｜先去需求問答）。

## 舊紀錄相容

- 需求規格：沒有 `goalRestated`／`howItWorks`／`whyRecord`／`input.brief`／`goal` 的紀錄照常開啟與重跑；how／why 兩段、why 檢查項、前端卡片都整段略過。
- 需求問答：沒有 `format` 的舊紀錄整條走舊的 `SCHEMA`／`buildPrompt`／`core/grill.js` 的 `normalize`／`toMarkdown`／DOM 題目卡，不轉檔；新紀錄是 `format:'brief'`。對話版（skill grill-board）完全不動。

## 測試

`v2/test/brief.test.js`（結構與共用邏輯）、`spec-brief.test.js`（從 brief 起跑、排序）、`spec-goal.test.js`（更正目標）、`grill-brief.test.js`（面板版新紀錄、舊紀錄 fixture）、`vibe-brief.test.js`（vibe 產出 brief、退路）、`upgrade.test.js`（三段串接）。假 claude（`spec-fake-claude.js`）認得［需求簡報］，`FAKE_BRIEF`／`FAKE_VIBE_BAD` 兩個開關。

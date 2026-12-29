# 詳細接續文件（T-026／CC-73，handoff 插件）

規格：`docs/specs/T-026_詳細接續文件.md`（以「CC-82 變更」「CC-83 變更」為準）。只有手動入口：按「用詳細接續開新對話」時，工作台讀那個對話的存檔寫一份詳細接續（零注入），再開新對話指向它。CC-82 拿掉了定時自動詳細接續（排程、逐筆開關、模型設定）；CC-83 拿掉 Haiku 摘要，整個流程不叫模型、數秒內完成。

## 檔案與格式

- 位置：claude 的家的 `handoff/`（`agents.get('claude').home.handoff`，`CC_HOME` 可換），檔名只用 session id（UUID 格式檢查，`SID_RE`）。
- `<id>-brief.md`：frontmatter `session`、`cwd`、`source`、`writtenAt`，另依來源：
  - `source: compact`：對話壓縮過。本文＝最後一份壓縮摘要＋它之後的事實；另記 `since`（那份摘要的時間）。不叫模型。
  - `source: facts`：沒壓縮過。本文＝一句「沒有經過摘要，請新對話自己整理」＋`factsText`。CC-83 之前寫的檔是 `source: brief`（Haiku 摘要）。
- 可再生，直接覆寫、不自動刪。`loadHandoffs()`（`v2/core/conversations.js`）跳過 `-full.md`、`-brief.md`，不會被當成接續報告（R11）；CC-82 之前寫的 `<id>-full.md` 留在磁碟上，不再讀寫。
- 寫入一律經 `writeTextAtomic`，內容都過 `maskSecrets`（`v2/web/js/fullho-map.js`）。

## 擷取（`features/handoff/lib/fullho.js`）

- `extractFacts(file, { since, dir, cwd, replies, compact })`：逐行串流讀 jsonl。使用者原話（非 `isMeta`／`isCompactSummary`／`toolUseResult`、只收文字區塊、不收 CC-81 之前的注入句 `isFullPrompt`，最後 40 則 × 300 字）、改過的檔（`Edit`／`Write`／`MultiEdit`／`NotebookEdit` 的路徑，去重、最近 50 個）、Bash 指令（最後 30 則 × 200 字）；`replies`＞0 時另收最後幾則 claude 回覆的文字區塊（各 3000 字）；`dir`（路由用 `knownDirsOf` 確認過的已知專案）有給才讀 ISSUES.md 未完成行（最多 20）與 `git.recentOf`（`log --oneline -5`、`status --porcelain` 檔名最多 30，不跑 diff）。
- `compact: true`：遇到壓縮摘要就記下全文（留最後一份），清掉之前收的原話、檔案、指令、回覆，`since` 改成摘要的時間；回傳的 `compact` 沒壓縮過是 `null`。
- `factsText(facts, { max: 24000 })`：超過時依序砍指令（舊的先）→ 較舊的回覆（留最新一則）→ 較舊的原話 → 檔案清單尾端，最後硬截。

## 寫檔（`runBrief`）

- `extractFacts(file, { dir, cwd, replies: REPLIES(5), compact: true })`。
- 有 `compact` → 「# 壓縮摘要」＋摘要全文＋`factsText` 直接寫檔，回 `{ path, source:'compact' }`。
- 沒有 → `FACTS_NOTE`＋`factsText` 直接寫檔，回 `{ path, source:'facts' }`。不經 `bgjobs`（`fullho.test.js` 守：fullho.js 與路由不 import 背景工作）。
- 路由 `POST /api/handoff/:id/brief` 經 `jobs.start` 開 job（key `handoff-brief:<id>`，同一對話互斥），WS `job` 推進度。不需要背景 runner，claude 以外的 agent 當背景 agent 也照常可用。

## 路由（`features/handoff/server/handoff-full.js`，`mountHandoffFull`）

- 只有 `POST /api/handoff/:id/brief`。
- 守門順序：遠端 listener 一律 403 → id 不是 UUID 400 → 不是 claude 對話 404；插件關閉／claude 停用由 `apiGate`（`plugin.json` 的 `contributes.api: ^/api/handoff/`）回 off／unsupported。

## 前端（`v2/web/js/ui/handoff-full.js`）

- 「用詳細接續開新對話」：側欄右鍵（`fullNewMenuItem`）與 CC-72 小卡（`registerHintAction`，帶 `when` 只在插件開時列），都經 `plug.on('handoff.more-fullnew', 'claude')`。
- `newFromHandoff(c)`：POST `/brief` → 等 job 結束 → `startConversation({ cwd: c.cwd || c.projectCwd, agent:'claude', prefill: newPrefill(...) })`，第一句只帶路徑（D7）。

## 測試

- `v2/test/fullho-map.test.js`：舊設定與狀態鍵被丟掉、`newPrefill`、`isFullPrompt`、`maskSecrets`、小卡選項順序。
- `v2/test/fullho.test.js`：`loadHandoffs` 過濾、`extractFacts`（含 `replies`、`compact`）、路由（拋棄式 express、遠端用注入的 `isRemote`；兩條路都不叫模型、零注入）。

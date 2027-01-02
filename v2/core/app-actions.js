// 與 agent 無關的 App 動作定義（純資料，不 import 任何核心模組）。
// 放在獨立檔是為了讓 plugins.js（registry 要認得有哪些動作 id）與 actions.js（組清單）都能讀，又不形成 actions.js ↔ plugins.js 循環。
// 動作屬於哪個插件不寫在這裡：只在 features/<id>/plugin.json 的 contributes.actions 宣告一次，由 registry.actionOwner(id) 推導（T-038 R10）。

// 刻意不依賴 dev-summary skill（知識庫插件可單獨安裝）；格式要與 harvest.js 一致
export const KB_EXTRACT_PROMPT = '請回顧這段對話，把值得長期沉澱、可跨專案重用的技術知識（踩過的坑、非顯而易見的作法、決策與理由、可複用的模式）寫進 ~/.claude/tech-kb/：檔名「<技術主題>_技術筆記.md」，去專案化、繁體中文，內容含適用情境、核心作法、坑與原因、範例；frontmatter 要有 keywords（5–10 個，含英文技術名詞）與一句話 summary。先看 tech-kb/INDEX.md，已有相近主題就合併進既有那篇，不要新建重複的。若這段對話沒有可沉澱的技術點，直接說明即可，不要硬寫。';

// agent 自己的「對話」動作在各 adapter 的 catalog（claude：agents/claude/catalog.js，#79）
// icon：前端 SVG 圖示名稱（Lucide，見 tools/icons.mjs 的 NAMES）
export const builtin = (a) => ({ ...a, desc: a.desc || '', submit: !a.key, builtin: true });
export const APP_ACTIONS = [
  // fill：前端執行時換成目前對話「接續」的下一步；沒有接續時用 text
  // agents:[]＝所有 agent，且不繼承 handoff 的 claude 專屬標記（#92：它只注入文字；接續紀錄只有 claude 的 Stop hook 會寫，其他 agent 送的是 text）
  { id: 'b-resume-handoff', icon: 'play', name: '依接續繼續', text: '請依上次「📌 接續」小報告的「下一步」繼續；先用一句話確認進度再動手。', group: '對話', desc: '帶入「接續」第 1 個未完成步驟與完成判準', fill: 'handoff-step', agents: [] }, // emoji-ok：text 送給 Claude，引用它實際寫的「📌 接續」標題
  { id: 'b-wrap', icon: 'flag', name: '收尾', text: '收尾', group: '開發', desc: 'dev-wrap-up：審查→總結→拆 commit' },
  { id: 'b-review', icon: 'scan-search', name: '審查目前變更', text: '/code-review', group: '開發', agents: ['claude'] }, // /code-review 是 Claude Code 的 skill（#92）；同包其他動作照舊所有 agent
  { id: 'b-test', icon: 'flask-conical', name: '跑測試並修正', text: '請執行這個專案的測試，若有失敗請修正後重新執行，直到通過或說明卡點。', group: '開發' },
  { id: 'b-explain', icon: 'lightbulb', name: '解釋這個專案', text: '請閱讀並解釋這個專案：整體架構、用途、主要檔案與如何執行。', group: '學習' },
  { id: 'b-kb-extract', icon: 'library', name: '萃取技術知識', text: KB_EXTRACT_PROMPT, group: '知識', desc: '把這段對話值得沉澱的技術點寫進 tech-kb' },
  // App 型動作（app 欄位）：不送任何東西進對話，前端 runAction 直接做那件事。'terminal'＝在目前分頁的工作目錄開乾淨的 Terminal 分頁（docs/AI/terminal.md）
  { id: 'b-terminal', icon: 'terminal', name: '開 Terminal', app: 'terminal', group: '工具', desc: '在目前分頁的工作目錄開一個乾淨的 shell（不跑 agent）', agents: [] },
  { id: 'b-relay', icon: 'send', name: '傳給…', app: 'relay', group: '工具', desc: '把選取的文字或最後一則回覆，傳給另一個開著的對話', agents: [] },
].map(builtin);

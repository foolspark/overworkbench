// 「動作」＝任何送進對話的文字：內建、Skills（從磁碟列出）、使用者自訂。例外是內建的 App 型動作（帶 app、不帶 text）：前端直接執行，不送進對話。
// submit=true 送出（尾端補 \r）；false 只填入輸入列讓使用者補完（例：含 <票號> 佔位）。
// 按鍵型動作（#66，只有內建）：帶 key、不帶 text；前端直接 feed，不暫存草稿、不補 Enter，執行後動作列不收。
// 內建「對話」動作用 canonical（T-002 #77）：key＝按鍵名、cmd＝指令名，前端執行與顯示時查目前分頁 agent 的 TuiProfile
// （web/js/tui-map.js 的 resolveAction；claude 的值在 agents/claude/tui.js），查不到＝這個 agent 不支援、不顯示。
import fsp from 'node:fs/promises';
import path from 'node:path';
import { settings, state } from './settings.js';
import { registry } from './plugins.js';
import { declOn, isEnabled } from './agents/gate.js';
import * as agents from './agents/index.js';

const SKILLS_DIR = agents.get('claude').home.skills; // claude 的家只經 claude adapter（#89）

// 刻意不依賴 dev-summary skill（知識庫插件可單獨安裝）；格式要與 harvest.js 一致
export const KB_EXTRACT_PROMPT = '請回顧這段對話，把值得長期沉澱、可跨專案重用的技術知識（踩過的坑、非顯而易見的作法、決策與理由、可複用的模式）寫進 ~/.claude/tech-kb/：檔名「<技術主題>_技術筆記.md」，去專案化、繁體中文，內容含適用情境、核心作法、坑與原因、範例；frontmatter 要有 keywords（5–10 個，含英文技術名詞）與一句話 summary。先看 tech-kb/INDEX.md，已有相近主題就合併進既有那篇，不要新建重複的。若這段對話沒有可沉澱的技術點，直接說明即可，不要硬寫。';

// 與 agent 無關的 App 動作（純文字）。agent 自己的「對話」動作在各 adapter 的 catalog（claude：agents/claude/catalog.js，#79）
// icon：前端 SVG 圖示名稱（Lucide，見 tools/icons.mjs 的 NAMES）
const builtin = (a) => ({ ...a, desc: a.desc || '', submit: !a.key, builtin: true });
export const APP_ACTIONS = [
  // fill：前端執行時換成目前對話「接續」的下一步；沒有接續時用 text
  // agents:[]＝所有 agent，且不繼承 handoff 的 claude 專屬標記（#92：它只注入文字；接續紀錄只有 claude 的 Stop hook 會寫，其他 agent 送的是 text）
  { id: 'b-resume-handoff', icon: 'play', name: '依接續繼續', text: '請依上次「📌 接續」小報告的「下一步」繼續；先用一句話確認進度再動手。', group: '對話', desc: '帶入「接續」第 1 個未完成步驟與完成判準', fill: 'handoff-step', plugin: 'handoff', agents: [] }, // emoji-ok：text 送給 Claude，引用它實際寫的「📌 接續」標題
  { id: 'b-wrap', icon: 'flag', name: '收尾', text: '收尾', group: '開發', desc: 'dev-wrap-up：審查→總結→拆 commit', plugin: 'devflow' },
  { id: 'b-review', icon: 'scan-search', name: '審查目前變更', text: '/code-review', group: '開發', plugin: 'devflow', agents: ['claude'] }, // /code-review 是 Claude Code 的 skill（#92）；同包其他動作照舊所有 agent
  { id: 'b-test', icon: 'flask-conical', name: '跑測試並修正', text: '請執行這個專案的測試，若有失敗請修正後重新執行，直到通過或說明卡點。', group: '開發', plugin: 'devflow' },
  { id: 'b-explain', icon: 'lightbulb', name: '解釋這個專案', text: '請閱讀並解釋這個專案：整體架構、用途、主要檔案與如何執行。', group: '學習' },
  { id: 'b-kb-extract', icon: 'library', name: '萃取技術知識', text: KB_EXTRACT_PROMPT, group: '知識', desc: '把這段對話值得沉澱的技術點寫進 tech-kb', plugin: 'knowledge' },
  // App 型動作（app 欄位）：不送任何東西進對話，前端 runAction 直接做那件事。'terminal'＝在目前分頁的工作目錄開乾淨的 Terminal 分頁（docs/AI/terminal.md）
  { id: 'b-terminal', icon: 'terminal', name: '開 Terminal', app: 'terminal', group: '工具', desc: '在目前分頁的工作目錄開一個乾淨的 shell（不跑 agent）', agents: [] },
  { id: 'b-relay', icon: 'send', name: '傳給…', app: 'relay', group: '工具', desc: '把選取的文字或最後一則回覆，傳給另一個開著的對話', agents: [] },
].map(builtin);
// 每個 agent 的目錄動作（補過 desc／submit／builtin），adapter 沒有 catalog＝空
const CATALOG_ACTIONS = new Map(agents.list().map((ad) => [ad.id, (ad.catalog?.actions || []).map(builtin)]));
const catalogActions = (id) => CATALOG_ACTIONS.get(id) || [];
// 舊名：claude 的目錄＋App 動作（順序＝改動前的內建動作）。migrate 的舊模板去重與測試用；組清單一律經 allActions
export const BUILTIN_ACTIONS = [...catalogActions('claude'), ...APP_ACTIONS];
export const DEFAULT_PINS = agents.get('claude').catalog.defaultPins;

let skillCache = { at: 0, list: [] };
export async function listSkills() {
  if (Date.now() - skillCache.at < 30000) return skillCache.list;
  const list = [];
  let dirs = []; try { dirs = await fsp.readdir(SKILLS_DIR, { withFileTypes: true }); } catch { /* */ }
  for (const d of dirs) {
    if (!d.isDirectory() || d.name.startsWith('_') || d.name.startsWith('.')) continue;
    const file = path.join(SKILLS_DIR, d.name, 'SKILL.md');
    let head; try { head = (await fsp.readFile(file, 'utf8')).slice(0, 4000); } catch { continue; }
    const fm = (head.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
    const get = (k) => { const m = fm.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')); return m ? m[1].trim().replace(/^["']|["']$/g, '') : ''; };
    if (/^user-invocable:\s*false/m.test(fm)) continue;
    const name = get('name') || d.name;
    list.push({ id: 'skill-' + name, name, text: '/' + name, group: 'Skills', icon: 'puzzle', desc: get('description').slice(0, 300), submit: true, skill: true, file });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  return (skillCache = { at: Date.now(), list }).list;
}

// agent：請求宣告的分頁 agent（agents/gate.js 的 agentOf）；省略＝預設 agent（defaultAgentOf：只用 claude 時＝claude，與改動前相同）。
// 一個都沒啟用、又沒帶 agent：{ list:[], pins:[], tui:null, agent:null }（沒有 agent 就沒有可送的動作；custom 照列，設定 → 動作仍可編輯）
// 清單＝該 agent 的目錄＋App 動作（插件啟用才列）＋使用者自訂動作＋Skills（caps.skillsDir 才列）；不認得的 agent 沒有目錄也沒有 Skills（#79）
// 動作帶 agents:[…] 時只列給那些 agent；屬於插件的動作（plugin 欄位）沒寫 agents 時繼承那包 manifest 的 agents（#80）。
// 動作自己有 agents 鍵就以它為準、不再看 manifest（#92；agents:[]＝所有 agent）——插件仍要開著才列
// pins＝state.pinsByAgent[agent]，沒存過用 adapter 的 catalog.defaultPins；agent＝這份清單與 pins 屬於哪個 agent（前端存釘選寫回這格）
// custom＝所有自訂動作（不依 agent 過濾）：設定 → 動作的編輯器用，標了 agents:[codex] 的在 claude 分頁也要能編輯、刪除（#90）
export async function allActions(agent) {
  const [st, se] = await Promise.all([state.get(), settings.get()]);
  const id = agent || agents.defaultAgentOf(se), ad = agents.get(id);
  const user = st.actions.map((a) => ({ ...a, user: true }));
  if (!id) return { list: [], pins: [], tui: null, agent: null, custom: user };
  // Skills 讀的是那個 agent 的家（claude 的 ~/.claude/skills）：agent 沒啟用就不讀（R13；例：claude 關掉後還開著的 claude 分頁）
  // 使用者包的文字動作（T-011）：id 已加 <包 id>- 前綴、plugin＝包 id，跟 App 動作一樣用 registry.switch 過濾；排在 App 動作之後、自訂動作之前
  const packActions = registry.list().filter((m) => m.user).flatMap((m) => m.pack.actions.map((a) => ({ ...a, desc: a.desc || '', pack: m.id })));
  const list = [...catalogActions(id), ...APP_ACTIONS.filter((a) => !a.plugin || registry.switch(se, a.plugin)), ...packActions.filter((a) => registry.switch(se, a.plugin)), ...user, ...(ad?.caps?.skillsDir && isEnabled(se, id) ? await listSkills() : [])]
    // 用 id 過濾：清單與 pins 一定屬於同一個 agent。declOn（D20）：宣告的 agent 都沒啟用時（claude 關掉）claude 專屬的動作也不列
    .filter((a) => (Object.hasOwn(a, 'agents') || !a.plugin ? declOn(a, id, se) : declOn(registry.get(a.plugin), id, se)));
  const pins = (Object.hasOwn(st.pinsByAgent, id) ? st.pinsByAgent[id] : ad?.catalog?.defaultPins || []).filter((x) => list.some((a) => a.id === x));
  // tui：沒有作用中分頁時（命令面板、設定 → 動作）解析 canonical 動作用；不認得的 agent 退回 LEGACY_AGENT 的（舊前端只認得 claude）；
  // 認得但沒有 TuiProfile 的 adapter 回 null（＝不支援，前端不會再退到別的 agent 的位元組，#90）
  return { list, pins, tui: ad ? ad.tui ?? null : agents.get(agents.LEGACY_AGENT).tui, agent: id, custom: user };
}

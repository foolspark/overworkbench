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
import { APP_ACTIONS, KB_EXTRACT_PROMPT, builtin } from './app-actions.js';

const SKILLS_DIR = agents.get('claude').home.skills; // claude 的家只經 claude adapter（#89）

// App 動作（與 agent 無關）定義在 app-actions.js；歸屬（屬於哪個插件）不寫在這裡，由 registry.actionOwner 依 contributes.actions 推導（T-038 R10）
export { KB_EXTRACT_PROMPT, APP_ACTIONS };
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
  // App 動作的歸屬由 registry 依 contributes.actions 推導；輸出照舊帶 plugin 欄位（/api/actions 零差異）
  const appActions = APP_ACTIONS.map((a) => { const owner = registry.actionOwner(a.id); return owner ? { ...a, plugin: owner } : a; });
  const list = [...catalogActions(id), ...appActions.filter((a) => !a.plugin || registry.switch(se, a.plugin)),...packActions.filter((a) => registry.switch(se, a.plugin)), ...user, ...(ad?.caps?.skillsDir && isEnabled(se, id) ? await listSkills() : [])]
    // 用 id 過濾：清單與 pins 一定屬於同一個 agent。declOn（D20）：宣告的 agent 都沒啟用時（claude 關掉）claude 專屬的動作也不列
    .filter((a) => (Object.hasOwn(a, 'agents') || !a.plugin ? declOn(a, id, se) : declOn(registry.get(a.plugin), id, se)));
  const pins = (Object.hasOwn(st.pinsByAgent, id) ? st.pinsByAgent[id] : ad?.catalog?.defaultPins || []).filter((x) => list.some((a) => a.id === x));
  // tui：沒有作用中分頁時（命令面板、設定 → 動作）解析 canonical 動作用；不認得的 agent 退回 LEGACY_AGENT 的（舊前端只認得 claude）；
  // 認得但沒有 TuiProfile 的 adapter 回 null（＝不支援，前端不會再退到別的 agent 的位元組，#90）
  return { list, pins, tui: ad ? ad.tui ?? null : agents.get(agents.LEGACY_AGENT).tui, agent: id, custom: user };
}

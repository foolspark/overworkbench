// Claude Code 的 adapter：工作台認識 claude 的唯一入口（形狀與欄位意義見 docs/AI/agents.md「registry 與 adapter」）。
// 一個 agent 一個資料夾，內部可分檔；已掛上 store（SessionStore，#78）、tui（TuiProfile，#77）、catalog（ActionCatalog，#79）、home（claude 的家，#89）。
import path from 'node:path';
import { CLAUDE_HOME, PROJECTS_DIR, HANDOFF_DIR, TECH_KB_DIR, NOTES_DIR, SKILLS_DIR } from '../../paths.js';
import { claudeBin, claudeBinReady, launch } from './launch.js';
import { SUPPORTS as RUNNER_SUPPORTS, run as runnerRun } from './runner.js';
import store from './store.js';
import { TUI } from './tui.js';
import { CATALOG } from './catalog.js';
import { parseLive, createLiveWatch } from './live.js';
import { childOrder, childAuthEnv } from './childauth.js';
import * as acct from './account.js';

const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

// 能力表：只放布林／枚舉（可序列化、可送前端，不含路徑）。值＝claude 現況。
export const CAPS = deepFreeze({
  preassignSessionId: true,   // 新對話可用 --session-id 預先指定 id（false 的 agent 走「快照檔名 → 新冒出的檔」綁定，spec R9）
  sessionFileOn: 'spawn',     // 'spawn'｜'firstMessage'：綁定監看的逾時從觸發當下起算，或等第一次使用者 Enter 才起算（Codex）
  contextWindow: 'relay',     // 🧠 用量分母從哪來：'relay'（statusline relay，core/ctxwin.js）｜'rollout'｜'file'｜'none'
  model: true,                // 啟動可指定 model（新對話對話框顯示 model 欄）
  effort: true,               // 啟動可指定思考強度
  lifecycle: { archive: true }, // 對話可歸檔／還原／刪除（搬動這個 agent 的存檔；false＝唯讀，spec R10）
  skillsDir: true,            // 有 Skills 動作（claude 的 ~/.claude/skills；路徑在 adapter 的 home.skills）
  store: { mayVanish: false }, // 存檔會不會被 agent 自己刪掉（gemini：空 session 結束時自刪）
});

// claude 的家（#89）：claude 專屬功能（帳號、知識庫、接續、插件安裝、Skills…）要知道 claude 的檔在哪，一律從這裡拿，
// 不直接 import paths.js 的常數（值仍定義在 paths.js，位置不變）。只有 claude 有：其他 agent 沒有這個成員＝那些功能不支援。
// 對話存檔（projects/）的讀法不在這裡，經 store。全是伺服器端路徑，不送前端（/api/agents 逐欄挑，不含 home）。
const HOME = Object.freeze({
  root: CLAUDE_HOME,                                   // ~/.claude（CC_HOME 可覆寫）；裝插件時當 CLAUDE_CONFIG_DIR
  projects: PROJECTS_DIR,                              // 對話存檔＋各專案的 memory/（知識庫「專案記憶」、帳號頁的登出偵測）
  handoff: HANDOFF_DIR,                                // 接續報告（handoff 插件的 Stop hook 寫）
  techKb: TECH_KB_DIR,                                 // 技術筆記與 INDEX.md（knowledge 插件）
  notes: NOTES_DIR,                                    // 知識庫的「筆記」
  skills: SKILLS_DIR,                                  // ~/.claude/skills/<名>/SKILL.md（Skills 動作、手動安裝判定）
  settings: path.join(CLAUDE_HOME, 'settings.json'),   // 全域設定（讀 hooks 判斷手動安裝）
  sessions: path.join(CLAUDE_HOME, 'sessions'),        // 執行中行程的狀態檔 <pid>.json（live，#143）；同目錄的 <pid>.<hash>.key 是機密，不可讀
});

// 即時狀態（#143，無官方文件的 sessions/<pid>.json）：parse＝純函式；watch(opts)＝createLiveWatch，目錄預設 home.sessions。
// 建立不碰檔案，start() 才開始讀：claude 停用時呼叫端不要 start（docs/AI/agents.md「live」）
const LIVE = Object.freeze({
  parse: parseLive,
  watch: (opts = {}) => createLiveWatch({ dir: HOME.sessions, ...opts }),
});

// 登入方式（T-002 R17；docs/AI/agents-auth.md「登入方式」）：vars＝選定方式之後一律從子行程環境拿掉的憑證變數（＝core/account.js 的 AUTH_VARS；
// claude 的優先序 ANTHROPIC_AUTH_TOKEN > ANTHROPIC_API_KEY > CLAUDE_CODE_OAUTH_TOKEN > /login）；methods＝分段（順序＝畫面順序），
// set＝選定那段時從系統憑證庫帶入的變數（空＝不帶，CLI 自己的帳號登入）；imports＝「搬進工作台」認得的舊變數 → 存成哪一種（D33）。
// ANTHROPIC_AUTH_TOKEN（代理／gateway 的 bearer）沒有對應的分段：要用它的使用者維持「不指定」
export const AUTH = deepFreeze({
  vars: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  methods: [
    { id: 'account', label: '/login 訂閱帳號', short: '/login', set: [] },
    { id: 'token', label: 'Long-lived OAuth token', short: 'OAuth token', set: ['CLAUDE_CODE_OAUTH_TOKEN'] },
    { id: 'key', label: 'API key', short: 'API key', set: ['ANTHROPIC_API_KEY'] },
  ],
  imports: { CLAUDE_CODE_OAUTH_TOKEN: 'token', ANTHROPIC_API_KEY: 'key' },
});

export default Object.freeze({
  id: 'claude',
  label: 'Claude Code', // 給人看的名稱（新對話框的 agent 選單、設定頁；#81）
  badge: Object.freeze({ icon: 'bot', color: '#C06E50', label: 'Claude Code' }), // 徽章（#82）：Lucide 圖示＋官方主題色；畫不畫由前端 badgeFor 決定（唯一啟用的就是這個 agent 時不畫，#92）
  caps: CAPS,
  bin: claudeBin,  // () → 指令路徑（同步、不等 PATH；給 launch 與 Windows 專用的外部終端）
  binReady: claudeBinReady, // async () → 指令路徑，PATH 還在補就先等（#109）：帳號、插件、意見回報等要 spawn claude 的都用這個
  launch,          // ({ mode, sessionId, cwd, model, effort, prefill, target, autoCompactAt }) → { bin, args, env }
  store,           // SessionStore：對話存檔怎麼列、解析、追接續、找 /clear 後的新 session、改名（docs/AI/agents-session.md）
  tui: TUI,        // TuiProfile：送進 PTY 的 TUI 詞彙（純資料，隨 termInfo 下發；見 docs/AI/agents-tui.md）
  catalog: CATALOG, // ActionCatalog：{ actions, defaultPins }，「對話」動作與預設釘選（docs/AI/agents-tui.md）
  home: HOME,      // claude 的家（docs/AI/agents.md「registry 與 adapter」）；claude 專屬，其他 agent 不實作
  runner: Object.freeze({ supports: RUNNER_SUPPORTS, run: runnerRun }), // 背景工作 runner（claude -p，#113）；只經 core/bgjobs.js 的 runBackground 呼叫（docs/AI/agents-runner.md）
  live: LIVE,      // 即時狀態 { parse, watch }（#143）；選填，其他 agent 沒有＝前端照舊依 PTY 輸出推測
  // 帳號轉接（T-036 S8）：包 core/account.js，形狀同 codex／gemini；路由的 claude 分支仍直接用 core/account.js，這個成員只用來通過閘門的有無檢查與 checkShape
  account: Object.freeze({ status: acct.status, login: Object.freeze({ args: acct.LOGIN_ARGS, hint: acct.LOGIN_HINT }), logout: acct.logout, test: acct.test }),
  auth: AUTH,      // 登入方式（R17）：憑證變數、分段、搬進工作台的對應；環境只在 core/agents/auth.js 組（docs/AI/agents-auth.md）
  // 對話裡再跑 claude 時補登入方式（CC-126，childauth.js）：order(se)→嘗試順序；env(env, order)→PTY 環境加上轉接。選填，其他 agent 沒有
  childAuth: Object.freeze({ order: childOrder, env: (env, order) => childAuthEnv(env, order, { real: claudeBin() }) }),
});

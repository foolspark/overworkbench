// OpenAI Codex CLI 的 adapter（spec T-002 S5；形狀見 docs/AI/agents.md）。
// #81：launch＋caps＋requires（找指令與最低版本）；#82：badge；#83：store（rollout 唯讀、綁定）；#84：tui（TuiProfile）＋catalog（動作目錄）；
// #118：runner（背景工作的 codex exec，docs/AI/agents-runner.md）。
import { launch, EFFORTS } from './launch.js';
import store from './store.js';
import { TUI } from './tui.js';
import { CATALOG } from './catalog.js';
import { createRunner } from './runner.js';
import * as acct from './account.js';
import { models } from './models.js';
import { createLiveWatch } from './live.js';

const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const CAPS = deepFreeze({
  preassignSessionId: false,      // codex 沒有 --session-id：新對話先以 sessionId:null 開，之後由 store 綁定（R9，#83）
  sessionFileOn: 'firstMessage',  // rollout 在第一句訊息送出後才建立（Q9a 實測 0.170）
  contextWindow: 'rollout',       // 🧠 分母從 rollout 的 token_count 取（Q7）
  model: true,                    // -m <model>
  effort: true,                   // -c model_reasoning_effort=<值>
  lifecycle: { archive: false },  // 存檔唯讀：不歸檔／不刪除（R10、D5）
  skillsDir: false,               // 沒有 Skills 動作
  store: { mayVanish: false },
});

// 找指令的規則（agents/detect.js）：CC_CODEX_BIN > settings.agents.codex.bin > PATH；版本 ≥ 0.170.0（Q10：/clear＝新 thread、resume 清單、rollout 格式實測過）
const REQUIRES = { cmd: 'codex', env: 'CC_CODEX_BIN', minVersion: '0.170.0' };
const RUNNER = createRunner({ ad: { id: 'codex', label: 'Codex CLI', requires: REQUIRES } }); // 偵測器的快取依 id，與分頁啟動共用同一份

// 登入方式（T-002 R17；形狀同 claude 的 AUTH，見 docs/AI/agents-auth.md）：key 兩個變數都帶同一把
// （互動式與 exec 認的變數可能不同；Q13c 證實後縮成一個）
export const AUTH = deepFreeze({
  vars: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  methods: [
    { id: 'account', label: 'Sign in with ChatGPT', short: 'ChatGPT', set: [] },
    { id: 'key', label: 'API key', short: 'API key', set: ['OPENAI_API_KEY', 'CODEX_API_KEY'] },
  ],
  imports: { OPENAI_API_KEY: 'key', CODEX_API_KEY: 'key' },
});

export default deepFreeze({
  id: 'codex',
  label: 'Codex CLI',
  badge: { icon: 'square-terminal', color: '#6C81F1', label: 'Codex CLI' }, // 徽章（#82）：Lucide 圖示＋官方主題色
  caps: CAPS,
  requires: REQUIRES,
  efforts: EFFORTS, // 新對話框與設定頁的思考強度選項（各家名稱不同）
  launch,           // ({ mode, sessionId, model, effort, prefill, target, bin }) → { bin, args, env }
  store,            // SessionStore：$CODEX_HOME/sessions 的 rollout（唯讀；只有啟用時才被掃描與監看，#83）
  tui: TUI,         // TuiProfile：沒有暫存／立即送出、單行注入也包 bracketed paste、/clear 與 /new 開新 thread（#84）
  catalog: CATALOG, // codex 分頁的「對話」動作與預設釘選（#84）
  runner: { supports: RUNNER.supports, run: RUNNER.run }, // 背景工作 runner（codex exec，#118）；只經 core/bgjobs.js 的 runBackground 呼叫
  auth: AUTH,       // 登入方式（R17）；環境只在 core/agents/auth.js 組
  // 帳號區（#122，docs/AI/agents-account.md）：狀態＝codex login status、登入＝外部終端 codex login、登出＝codex logout、測試連線＝codex exec
  // 模型清單（#130，選用成員；改寫 D10）：({ bin, env, signal }) → [{ value, name, desc, efforts }]，讀 models_cache.json、退回 codex debug models，失敗回 []。
  // 只有已啟用時才呼叫（routes/agents.js 的 GET /api/agents/models）
  models,
  // 即時狀態（docs/AI/livestatus.md）：共用 daemon 的 thread 狀態，用 sessionId 對應。setting：設定裡這個鍵明確是 true 才連 daemon（預設關：
  // 工作台若比 TUI 先連上剛起來的 daemon，originator 會被寫成 overworkbench）
  live: { by: 'sessionId', watch: createLiveWatch, setting: 'codexLive' },
  account: Object.freeze({ status: acct.status, login: Object.freeze({ args: acct.LOGIN_ARGS, hint: acct.LOGIN_HINT }), logout: acct.logout, test: acct.test }),
});

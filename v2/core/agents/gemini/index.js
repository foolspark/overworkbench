// Google Gemini CLI 的 adapter（spec T-002 S7；形狀見 docs/AI/agents.md，存檔與綁定見 agents-session.md）。
// launch（預指定 --session-id、--resume <uuid>）＋caps＋requires（找指令與最低版本 0.68）＋badge＋store（新格式存檔，唯讀、會自己消失）
// ＋tui（TuiProfile）＋catalog（動作目錄）＋runner（背景工作的 gemini -p，#119）。
import { launch } from './launch.js';
import store from './store.js';
import { TUI } from './tui.js';
import { CATALOG } from './catalog.js';
import { SUPPORTS as RUNNER_SUPPORTS, run as runnerRun } from './runner.js';
import * as acct from './account.js';

const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };

export const CAPS = deepFreeze({
  preassignSessionId: true,       // 0.68 的 --session-id <uuid>（Q10 實測：檔名與 metadata 的 sessionId 就是給定的 id）
  // 只影響 /clear 重綁（新對話已預先指定 id）：gemini 的 session 檔在第一句送出時才建立（Q10），
  // /clear 後要到下一句送出才有新檔 → 走 _watchNewSession，下一句送出才起算 CLEAR_REBIND_MS（理由見 docs/AI/agents-session.md「新 session 綁定」）
  sessionFileOn: 'firstMessage',
  contextWindow: 'none',          // 估不到分母：不顯示 🧠 用量（Q8）
  model: true,                    // -m <model>
  effort: false,                  // 沒有思考強度旗標
  lifecycle: { archive: false },  // 存檔唯讀：不歸檔／不刪除（R10、D5）
  skillsDir: false,               // 沒有 Skills 動作
  store: { mayVanish: true },     // 空 session 結束時 gemini 自己刪檔（Q10）：清單與分頁要容忍
});

// 登入方式（T-002 R17；形狀同 claude 的 AUTH，見 docs/AI/agents-auth.md）。GOOGLE_GENAI_USE_VERTEXAI 不是金鑰，但會改走 Vertex：選定後一併拿掉
export const AUTH = deepFreeze({
  vars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'],
  methods: [
    { id: 'account', label: 'Sign in with Google', short: 'Google', set: [] },
    { id: 'key', label: 'API key', short: 'API key', set: ['GEMINI_API_KEY'] },
  ],
  imports: { GEMINI_API_KEY: 'key', GOOGLE_API_KEY: 'key' },
});

export default deepFreeze({
  id: 'gemini',
  label: 'Gemini CLI',
  badge: { icon: 'sparkle', color: '#4885CF', label: 'Gemini CLI' }, // 徽章（#82、spec D6）：Lucide 圖示＋官方主題色
  caps: CAPS,
  // 找指令的規則（agents/detect.js）：CC_GEMINI_BIN > settings.agents.gemini.bin > PATH；版本 ≥ 0.68.0（--session-id 與新版存檔格式，Q10）
  requires: { cmd: 'gemini', env: 'CC_GEMINI_BIN', minVersion: '0.68.0' },
  launch,           // ({ mode, sessionId, model, prefill, target, bin }) → { bin, args, env }
  store,            // SessionStore：projects.json 列出的 tmp/<slug>/chats/*.jsonl（唯讀；只有啟用時才被掃描與監看）
  tui: TUI,         // TuiProfile：沒有暫存／立即送出、單行注入也包 bracketed paste、/clear 開新 session
  catalog: CATALOG, // gemini 分頁的「對話」動作與預設釘選
  runner: Object.freeze({ supports: RUNNER_SUPPORTS, run: runnerRun }), // 背景工作 runner（gemini -p，#119）；只經 core/bgjobs.js 的 runBackground 呼叫（docs/AI/agents-runner.md）
  auth: AUTH,       // 登入方式（R17）；環境只在 core/agents/auth.js 組
  // 帳號區（#122，docs/AI/agents-account.md）：狀態＝只讀推斷（settings.json＋憑證檔存在與否）、登入＝外部終端開互動式 gemini、
  // 沒有登出（noLogout＝ⓘ 的說明）、測試連線＝gemini -p
  account: Object.freeze({ status: acct.status, login: Object.freeze({ args: acct.LOGIN_ARGS, hint: acct.LOGIN_HINT }), noLogout: acct.NO_LOGOUT_HINT, test: acct.test }),
});

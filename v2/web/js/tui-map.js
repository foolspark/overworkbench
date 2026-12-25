// tui-map.js — 送進 PTY 的 TUI 詞彙怎麼用（spec T-002 R3）：純邏輯，不碰 DOM、不 import 其他模組，node 測試直接 import（v2/test/tui-profile.test.js）。
// tui＝目前分頁 agent 的 TuiProfile，隨 termInfo 下發（tab.tui）；沒有作用中分頁時用 /api/actions 回的預設 agent 那份（S.actions.tui）。
// 形狀與欄位意義見 docs/AI/agents-tui.md；claude 的值在 v2/core/agents/claude/tui.js。

// 時間間隔（毫秒）：所有 agent 共用的預設（改了就是改送進 PTY 的節奏）。
// 「本文 → Enter」可由 profile 的選用欄位 timing.submitGapMs 整個蓋掉（不論有沒有包 bracketed paste；#84，codex 的 paste-burst）；沒寫＝照下面兩個
export const STASH_GAP_MS = 60;       // 暫存鍵 → 本文：兩次寫入要分開送，同一塊送進去 claude 不一定拆得開
export const SUBMIT_GAP_MS = 30;      // 單行本文 → Enter
export const SUBMIT_GAP_PASTE_MS = 120; // 包成 bracketed paste 的本文 → Enter（等 TUI 收完整段貼上）
export const CHORD_GAP_MS = 30;       // 和弦的每一塊之間（Ctrl+X → Ctrl+S 分兩次送才會被當成和弦）

const keysOf = (tui) => (tui && tui.keys) || {};

// 伺服器完全沒給 TuiProfile 時的退路（#90）：新前端配上 #77 之前的 server 行程（改了 web 只按 Ctrl+R、server 還是舊的），
// termInfo 與 /api/actions 都沒有 tui 這欄。那時只有 claude，所以退回改動前前端寫死的 claude 位元組；
// 值必須與 core/agents/claude/tui.js 的 TUI 相同（agent-compat.test.js 逐欄比對），改 claude 的 profile 時兩邊一起改。
export const LEGACY_TUI = Object.freeze({
  keys: Object.freeze({ stash: '\x13', sendNow: Object.freeze(['\x18', '\x13']), newline: '\x1b\r', cycleMode: '\x1b[Z', interrupt: '\x1b', killLineStart: '\x15' }),
  input: Object.freeze({ box: 'rules' }),
  paste: Object.freeze({ wrapInject: false, imagePath: true }),
  newSessionCommands: Object.freeze([Object.freeze({ cmd: '/clear', args: false })]),
  commands: Object.freeze({ compact: '/compact', clear: '/clear', context: '/context', model: '/model', rename: '/rename', effort: '/effort', advisor: '/advisor', color: '/color' }),
});

/**
 * 分頁該用哪份 TuiProfile。tab.tui：undefined＝server 沒給這欄（舊 server）→ 退回 fallback（/api/actions 的 tui，即 S.actions.tui），
 * fallback 也沒給 → LEGACY_TUI；null＝這個 agent 沒有 profile（不支援，照原樣傳下去）。profile 在但欄位缺席＝那項不支援，由各函式判斷。
 * tab 省略（沒有作用中分頁）＝只看 fallback。
 * fallbackAgent＝fallback 屬於哪個 agent（S.actions.agent）：分頁標了別的 agent 時 fallback 不是它的（切分頁後 /api/actions 還沒回來，#84）
 * → 回 null（當作不支援，寧可不送也不送別家的按鍵）。沒給（舊 server、舊呼叫端）＝不比對。
 */
export function tuiFor(tab, fallback, fallbackAgent) {
  if (tab && tab.tui !== undefined) return tab.tui;
  if (tab && tab.agent && fallbackAgent && tab.agent !== fallbackAgent) return null;
  return fallback !== undefined ? fallback : LEGACY_TUI;
}

/** 貼上的圖片檔路徑會被這個 agent 當成圖片嗎（tui.paste.imagePath；沒有 profile 或沒寫＝照舊允許）。 */
export const imagePasteOk = (tui) => !(tui && tui.paste && tui.paste.imagePath === false);

/** canonical 指令 → 這個 agent 的 slash 指令文字；不支援回 null。 */
export const tuiCommand = (tui, name) => (tui && tui.commands && tui.commands[name]) || null;

/**
 * 動作在這個 agent 上要送什麼。內建動作用 canonical：key（按鍵名，查 tui.keys）、cmd（指令名，查 tui.commands）；
 * 其他動作（使用者自訂、Skills、App 的純文字動作）照 text 送。
 * @returns {{ key: string } | { text: string, submit: boolean } | null} null＝這個 agent 不支援（不顯示、不執行）
 */
export function resolveAction(action, tui) {
  if (!action) return null;
  if (action.app) return { app: action.app }; // App 型動作（開 Terminal…）：不送進 PTY，任何 agent（含沒有 TuiProfile 的）都可用
  if (action.key) { const k = keysOf(tui)[action.key]; return typeof k === 'string' && k ? { key: k } : null; }
  const text = action.cmd ? tuiCommand(tui, action.cmd) : action.text;
  return text ? { text, submit: action.submit !== false } : null;
}

/** Terminal 分頁（沒有 agent，docs/AI/terminal.md）看得到的動作：只有 App 型（app 欄位）。文字與按鍵動作會直接打進 shell，一律不給。 */
export const shellActions = (list) => (list || []).filter((a) => a && a.app);

/** 動作清單 → 這個 agent 看得到的那些；cmd 動作補上解析出的 text（動作列的提示、命令面板的搜尋與「(/compact)」都讀 text）。順序不變。 */
export function actionsFor(list, tui) {
  const out = [];
  for (const a of list || []) {
    const r = resolveAction(a, tui);
    if (r) out.push(a.cmd ? { ...a, text: r.text } : a);
  }
  return out;
}

/**
 * inject（動作、回覆、交辦）送進 PTY 的步驟：[{ d, wait }]，wait＝距上一步的毫秒（第一步 0＝同步送）。
 * - 多行一律包 bracketed paste（才會被當成一整段而不是逐行送出）；單行看 tui.paste.wrapInject。
 * - submit 且輸入框可能有草稿（draft !== false；還不知道也當作有）且 agent 有暫存鍵：先送暫存鍵。
 * - submit：最後補 Enter（\r），間隔見 submitGap（tui.timing.submitGapMs 優先）。
 */
export function injectPlan(text, tui, { submit = true, draft } = {}) {
  const multi = /\n/.test(text);
  const wrap = multi || !!(tui && tui.paste && tui.paste.wrapInject);
  const body = wrap ? `\x1b[200~${text}\x1b[201~` : text;
  const stash = submit && draft !== false ? keysOf(tui).stash : null;
  const steps = [];
  if (stash) steps.push({ d: stash, wait: 0 });
  steps.push({ d: body, wait: stash ? STASH_GAP_MS : 0 });
  if (submit) steps.push({ d: '\r', wait: submitGap(tui, wrap) });
  return steps;
}
// 本文 → Enter：profile 有 timing.submitGapMs（正數）就用它，否則依有沒有包 bracketed paste 用共用值
function submitGap(tui, wrap) {
  const ms = tui && tui.timing && tui.timing.submitGapMs;
  return Number.isFinite(ms) && ms > 0 ? ms : wrap ? SUBMIT_GAP_PASTE_MS : SUBMIT_GAP_MS;
}

/** Ctrl+Enter：agent 有 sendNow 和弦就分塊送；沒有就送一般 Enter（不可送 Ctrl+X：gemini 會開外部編輯器）。 */
export function sendNowPlan(tui) {
  const chord = keysOf(tui).sendNow;
  if (!Array.isArray(chord) || !chord.length) return [{ d: '\r', wait: 0 }];
  return chord.map((d, i) => ({ d, wait: i ? CHORD_GAP_MS : 0 }));
}

/** Shift+Enter／鍵列「換行」：換行不送出的序列；agent 沒有就回 null（交給 xterm 照預設處理）。 */
export const newlineKey = (tui) => keysOf(tui).newline || null;

// 控制字元與 escape 序列（方向鍵、焦點回報…）：去掉後還有字＝使用者打了字
const CTRL_SEQ = /\x1b\[[0-9;?<>]*[ -/]*[@-~]|\x1b[O\x1b]?.?|[\x00-\x1f\x7f]/g;
/**
 * 粗估輸入框有沒有還沒送出的草稿（給 inject 決定要不要先送暫存鍵）：回傳新的 draft。寧可估「有」：
 * 漏判＝草稿又黏著指令送出；誤判只多送一個暫存鍵，輸入框空且沒有暫存時 claude 不做事（實測）。
 * 所以 Enter 不清旗標。Ctrl+C 清空輸入框；單獨的暫存鍵是使用者自己暫存／叫回（toggle）；接在和弦第一塊後面的是 sendNow，維持原值。
 */
export function nextDraft(draft, prev, d, tui) {
  const k = keysOf(tui);
  if (d === '\x03') return false;
  if (Array.isArray(k.sendNow) && k.sendNow.length > 1 && prev === k.sendNow[0] && d === k.sendNow[1]) return draft;
  if (k.stash && d === k.stash) return !draft;
  if (d.replace(CTRL_SEQ, '')) return true;
  return draft;
}

/** 照步驟送：第一步 wait 為 0 時同步送，之後每一步在上一步送出後 wait 毫秒再送。計時器可注入（測試用）。 */
export function runPlan(steps, write, st = setTimeout) {
  const go = (i) => {
    if (i >= steps.length) return;
    const fire = () => { write(steps[i].d); go(i + 1); };
    if (steps[i].wait) st(fire, steps[i].wait); else fire();
  };
  go(0);
}

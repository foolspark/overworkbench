// Codex CLI 的帳號（T-002 R16 的 Codex 列、R17、D31；#122，S18）：狀態查詢、登入指令、登出、測試連線。細節見 docs/AI/agents-account.md。
// - 狀態＝`codex login status`（Q13a：輸出與結束碼待實測——解析集中在 parseLoginStatus 一處，stdout 與 stderr 都看，認不出來就回「不確定」＋固定句，不帶原文）。
//   走 cliquery 的 runTree（逾時整組終止、App 結束時收掉）＋createFlights（同一支指令同一個 CODEX_HOME 進行中只跑一份）。
// - 登入＝外部終端跑 `codex login`（D31：Q13b 證實會自己開瀏覽器並結束之前，一律走外部終端）；登出＝背景 `codex logout`（Q13f）。
// - 測試連線＝`codex exec --ephemeral --skip-git-repo-check -`，prompt 走 stdin（AC12.10；--ephemeral＝不留 rollout，不進對話清單）。
// 環境由呼叫端給：狀態、登入、登出＝拿掉 auth.vars（acctkit.cliEnv）；測試連線＝新分頁那份套上 authEnv 的計畫。這裡不讀系統憑證庫。
import { runTree, runTracked, createFlights, queryTimeout } from '../../cliquery.js';
import { cliCommand, errLine } from '../acctkit.js';

export const STATUS_ARGS = Object.freeze(['login', 'status']);
export const LOGIN_ARGS = Object.freeze(['login']);
export const LOGOUT_ARGS = Object.freeze(['logout']);
export const TEST_ARGS = Object.freeze(['exec', '--ephemeral', '--skip-git-repo-check', '-']);
export const TEST_PROMPT = 'Reply with exactly: OK';
export const LOGIN_HINT = '會開一個外部終端跑 codex login（瀏覽器登入 ChatGPT），完成後回來按「重新檢查」。';
const TIMEOUT_TEXT = '查詢逾時';

/**
 * `codex login status` 的結果 → 帳號狀態（純函式）。
 * @returns {{ loggedIn: boolean, via: 'chatgpt'|'apikey'|null, unknown?: true, error?: string, timedOut?: true }}
 * via：chatgpt＝ChatGPT 登入；apikey＝codex 自己在 auth.json 存的 API key（以前跑過 --with-api-key，Q13g）
 */
export function parseLoginStatus(r) {
  if (r.timedOut) return { loggedIn: false, via: null, error: TIMEOUT_TEXT, timedOut: true };
  if (r.aborted) return { loggedIn: false, via: null, error: '已取消' };
  if (r.notFound) return { loggedIn: false, via: null, error: '找不到 codex 指令' };
  const text = `${r.out || ''}\n${r.err || ''}`;
  if (/\bnot logged in\b/i.test(text)) return { loggedIn: false, via: null };
  if (/logged in using chatgpt/i.test(text)) return { loggedIn: true, via: 'chatgpt' };
  if (/logged in using an? api key/i.test(text)) return { loggedIn: true, via: 'apikey' };
  // 認不出來的輸出不原樣回前端（GET 遠端裝置也看得到；新版 codex 可能把憑證的一部分印出來）：只回固定句＋結束碼
  return { loggedIn: false, via: null, unknown: true, error: `認不出 codex login status 的輸出（結束碼 ${r.code}）` };
}

const flights = createFlights();
/** 帳號狀態（single-flight：同一支指令、同一個 CODEX_HOME 進行中共用一份；不快取結果，登入狀態可能剛在外部終端改過） */
export function status({ bin, env, signal } = {}) {
  const key = JSON.stringify([bin, env?.CODEX_HOME || '']);
  return flights.get(key, async (sig) => {
    const c = cliCommand(bin, [...STATUS_ARGS]);
    if (!c) return { loggedIn: false, via: null, error: '指令路徑含特殊字元，不執行' };
    return parseLoginStatus(await runTree(c.cmd, c.argv, { env, signal: sig, timeout: queryTimeout(), verbatim: c.verbatim }));
  }, { signal });
}

/** 登出（AC12.11）：背景跑 codex logout；env＝拿掉 auth.vars 的那份 */
export async function logout({ bin, env, signal } = {}) {
  const c = cliCommand(bin, [...LOGOUT_ARGS]);
  if (!c) return { ok: false, error: '指令路徑含特殊字元，不執行' };
  const r = await runTree(c.cmd, c.argv, { env, signal, timeout: queryTimeout(), verbatim: c.verbatim });
  if (r.code === 0) return { ok: true };
  return { ok: false, error: r.timedOut ? 'codex logout 逾時' : r.aborted ? '已取消' : `codex logout 失敗（結束碼 ${r.code}）` }; // 不帶 stderr（同上）
}

/**
 * 測試連線（AC12.10）：env＝新分頁那份套上 authEnv 的計畫；mask＝遮掉這次注入的金鑰（呼叫端給 maskSecrets(·, plan)；回覆與錯誤先遮再截）。
 * @returns {Promise<{ ok: true, reply: string } | { ok: false, error: string }>}
 */
export async function test({ bin, env, mask = (x) => x, timeout = 90000 } = {}) {
  const c = cliCommand(bin, [...TEST_ARGS]);
  if (!c) return { ok: false, error: '指令路徑含特殊字元，不執行' };
  const r = await runTracked(c.cmd, c.argv, { env, stdin: TEST_PROMPT, timeout, verbatim: c.verbatim });
  if (r.code === 0 && r.out) return { ok: true, reply: errLine(r.out, mask, 40) };
  return { ok: false, error: errLine(r.err || r.out || (r.code === -1 ? '逾時' : `結束碼 ${r.code}`), mask) || '失敗' };
}

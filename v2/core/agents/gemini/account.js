// Gemini CLI 的帳號（T-002 R16 的 Gemini 列、R17、D31；#122，S18）：狀態只讀推斷、登入指令、測試連線。沒有登出（Q14e：v0.6 不提供）。
// 細節見 docs/AI/agents-account.md。
// - 狀態：gemini 沒有狀態子指令 → 只看 <gemini 家>/settings.json 記錄的登入方式＋快取的 Google 憑證檔「存不存在」（D29 (7)）。
//   **不讀憑證檔內容**（只 stat）、對 <gemini 家> 零寫入。檔名與鍵是 Q14a 的候選值（待實測）：集中在下面兩個常數。
// - 登入＝外部終端開互動式 gemini（使用者在它的選單選 Sign in with Google，完成後 /quit）；環境拿掉 auth.vars（呼叫端給）。
// - 測試連線＝`gemini -p <固定一句> --output-format json`，prompt 走 stdin（AC12.10）。gemini 會把這次寫成一筆 chat：session id 記進
//   bgSessions（同背景工作的 runner，D24），對話清單不列它。
import fs from 'node:fs';
import path from 'node:path';
import { runTracked } from '../../cliquery.js';
import { cliCommand, errLine } from '../acctkit.js';
import { bgSessions } from '../../bgsessions.js';
import { geminiDir } from './store.js';

// Q14a 待實測：settings.json 裡記錄登入方式的鍵（新版 security.auth.selectedType、舊版 selectedAuthType）與 Google 登入的值、快取的憑證檔名
export const SELECTED_TYPE_PATHS = Object.freeze([['security', 'auth', 'selectedType'], ['selectedAuthType']]);
export const GOOGLE_TYPES = Object.freeze(['oauth-personal']);
export const CRED_FILES = Object.freeze(['oauth_creds.json']);
const SETTINGS_MAX = 256 * 1024; // settings.json 超過這個大小就不讀（不是正常的設定檔）

export const LOGIN_ARGS = Object.freeze([]);
export const LOGIN_HINT = '會開一個外部終端執行 gemini：在它的選單選 Sign in with Google，完成後輸入 /quit，再回來按「重新檢查」。';
export const NO_LOGOUT_HINT = 'Gemini CLI 沒有登出指令，工作台不提供登出。要換帳號：在 gemini 裡輸入 /auth 重新選一次。';
export const TEST_FLAG = 'Follow the instructions in the input above and reply.'; // 純 ASCII、沒有 cmd 特殊字元（同 runner 的 PROMPT_FLAG）
export const TEST_ARGS = Object.freeze(['-p', TEST_FLAG, '--output-format', 'json']);
export const TEST_PROMPT = 'Reply with exactly: OK';

// settings.json 可能有註解（JSONC）：去掉字串外的 // 與 /* */ 再 parse；壞掉＝null
export function parseJsonc(text) {
  let out = '', i = 0, str = false;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (str) { out += c; if (c === '\\') { out += n ?? ''; i += 2; continue; } if (c === '"') str = false; i++; continue; }
    if (c === '"') { str = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 2; continue; }
    out += c; i++;
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
}
const dig = (o, keys) => keys.reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);

/**
 * 只讀推斷（純讀檔、不 spawn）。dir＝<gemini 家>（預設 $GEMINI_CLI_HOME/.gemini 或 ~/.gemini）。
 * @returns {{ loggedIn: boolean, selectedType: string|null, credsFile: boolean, unknown: boolean }}
 *  loggedIn＝選的是 Google 登入、而且憑證檔存在；看不出來＝unknown（「不確定（第一次開 gemini 時會問）」）
 */
export function inferStatus({ dir = geminiDir() } = {}) {
  let selectedType = null;
  try {
    const f = path.join(dir, 'settings.json'), st = fs.statSync(f);
    if (st.isFile() && st.size <= SETTINGS_MAX) {
      const j = parseJsonc(fs.readFileSync(f, 'utf8'));
      for (const p of SELECTED_TYPE_PATHS) { const v = dig(j, p); if (typeof v === 'string' && v) { selectedType = v; break; } }
    }
  } catch { /* 沒有設定檔：第一次開 gemini 時它自己會問 */ }
  const credsFile = CRED_FILES.some((n) => { try { return fs.statSync(path.join(dir, n)).isFile(); } catch { return false; } });
  const loggedIn = GOOGLE_TYPES.includes(selectedType) && credsFile;
  return { loggedIn, selectedType, credsFile, unknown: !loggedIn };
}

/** 帳號狀態（與 codex 的 status 同一個形狀；同步讀檔包成 Promise） */
export async function status() {
  const s = inferStatus();
  return { loggedIn: s.loggedIn, via: s.loggedIn ? 'google' : null, ...(s.unknown ? { unknown: true } : {}), selectedType: s.selectedType };
}

/** 測試連線（AC12.10）：env＝新分頁那份套上 authEnv 的計畫；mask＝遮掉這次注入的金鑰（呼叫端給），回覆與錯誤先遮再截 */
export async function test({ bin, env, mask = (x) => x, timeout = 90000, sessions = bgSessions } = {}) {
  const c = cliCommand(bin, [...TEST_ARGS]);
  if (!c) return { ok: false, error: '指令路徑含特殊字元，不執行' };
  const r = await runTracked(c.cmd, c.argv, { env, stdin: TEST_PROMPT, timeout, verbatim: c.verbatim });
  let j = null; try { j = JSON.parse(r.out); } catch { /* 不是 JSON：照文字看 */ }
  if (j && typeof j.session_id === 'string' && j.session_id) { try { sessions.add('gemini', j.session_id); } catch { /* 記不進去：清單多一筆而已 */ } }
  if (r.code === 0 && j && typeof j.response === 'string' && !j.error) return { ok: true, reply: errLine(j.response, mask, 40) };
  if (r.code === 0 && !j && r.out) return { ok: true, reply: errLine(r.out, mask, 40) };
  const msg = (j && j.error && (j.error.message || JSON.stringify(j.error))) || r.err || r.out || (r.code === -1 ? '逾時' : `結束碼 ${r.code}`);
  return { ok: false, error: errLine(msg, mask) || '失敗' };
}

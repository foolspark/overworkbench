// claude adapter 的啟動部分：找指令（含 Windows shim）、清洗環境、組 argv（含 statusline relay）。
// 工作台其他程式不直接 import 這裡，一律經 agents.get('claude')（見 docs/AI/agents.md）；
// 例外是同資料夾的 runner.js（背景工作的 claude -p）與 core/claude.js 的模型清單，它們本來就只跑 claude。
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureShellPath, shellPathSettled } from '../../shellpath.js';
import { relayArgs } from '../../ctxwin.js';

let _bin = null;

// 從 where／which 的結果挑出能直接 spawn 的 claude。
// Windows 上 npm 全域安裝只有 shim（無副檔名的 sh 腳本與 claude.cmd），直接 spawn 會得到 error 193；
// 真正的 exe 在 shim 旁的 node_modules 裡，要改指過去。platform 測試用。
export function pickClaudeBin(out, { platform = process.platform } = {}) {
  const exe = out.find((p) => /\.exe$/i.test(p));
  if (exe || platform !== 'win32') return exe || out[0];
  for (const p of out) {
    const real = path.join(path.dirname(p), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (fs.existsSync(real)) return real;
  }
  return out[0];
}

// 在 PATH 上找 claude（which／where，Windows shim 改指 claude.exe）；PATH（core/shellpath.js）定案後找到的路徑快取在行程內（找不到不快取），
// 還沒定案時用當下的 PATH 找、不快取（#97）。不看任何環境變數覆寫（CC_CLAUDE_BIN、SP_CLAUDE_BIN 由 claudeBin／claudeBinReady 在外層處理）。
let _found = null;
function findClaudeOnPath() {
  if (_found) return _found;
  ensureShellPath(); // 沒開跑的話開跑（不等）：PATH 先補上固定清單
  const ready = shellPathSettled();
  let bin = null;
  try {
    const out = execSync(process.platform === 'win32' ? 'where claude' : 'which claude', { encoding: 'utf8' }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    bin = pickClaudeBin(out);
  } catch { /* */ }
  if (ready && bin) _found = bin; // 找不到不快取（#117）：使用者照設定頁的安裝方式裝好後，按「重新檢查」不必重開 App
  return bin || 'claude';
}

// 優先取原生 claude.exe：可直接 spawn、不需 shell。CC_CLAUDE_BIN 優先。
// 同步、不等 PATH：只給同步的 launch()（呼叫端 WS start、/api/external 已先 await ensureShellPath()）與 Windows 專用的
// account.openExternal（Windows 不補 PATH）。其他要 spawn claude 的一律用 claudeBinReady()。
export function claudeBin() {
  if (_bin) return _bin;
  if (process.env.CC_CLAUDE_BIN) return (_bin = process.env.CC_CLAUDE_BIN);
  return findClaudeOnPath();
}

/**
 * 「等 PATH＋找 claude」的唯一一處（#109）：先 await ensureShellPath()（PATH 已定案時立刻回），再取 process.env[envVar]，沒設就 findClaudeOnPath()。
 * 一律先等：設了覆寫變數時子行程的環境也要是補好的 PATH（與改動前 server 先等 PATH 相同）。
 * 要 spawn claude 的模組都在 spawn 前 await 這裡（adapter 的 binReady；背景工作 runner 的結構化版帶 envVar 'SP_CLAUDE_BIN'），
 * 不靠 server 的路由清單先等。
 * @param {{ envVar?: string }} [o] 覆寫指令的環境變數（預設 CC_CLAUDE_BIN）
 * @returns {Promise<string>}
 */
export async function claudeBinReady({ envVar = 'CC_CLAUDE_BIN' } = {}) {
  await ensureShellPath();
  return process.env[envVar] || findClaudeOnPath();
}

// 從某個 claude session 裡啟動工作台時會繼承這些變數；CLAUDE_CODE_CHILD_SESSION 會讓互動式 claude 不寫 jsonl，整個工作台失明
const PARENT_SESSION_VARS = ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH'];
/** 給互動式 claude 用的環境：去掉從上層 claude session 繼承的身分變數。 */
export function interactiveEnv(env = process.env) {
  const out = { ...env };
  for (const k of PARENT_SESSION_VARS) delete out[k];
  return out;
}

// 自動壓縮提早觸發（CC-74）：claude 只收「視窗」，觸發點＝視窗 − min(模型最大輸出, 20000) − 13000（2.1.294 的實作），
// 視窗會被夾在 100000 以上；所以「到 at 就壓縮」要帶 at + 33000。變數放在啟動環境（寫在 settings.json 的 env 常不生效），優先於使用者的 /autocompact 設定
export const COMPACT_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const COMPACT_HEADROOM = 33000;
/** 觸發點 → 要加進環境的變數；0／沒給＝不加（照 claude 自己的設定） */
export function compactEnv(at) {
  return Number.isFinite(at) && at > 0 ? { [COMPACT_ENV]: String(Math.round(at) + COMPACT_HEADROOM) } : {};
}

/**
 * 互動式 claude 的啟動參數（契約見 docs/AI/agents.md「launch」）。同步、不 spawn、不檢查 cwd 存不存在（呼叫端先解好）。
 * - target 'pty'（預設）：[-r <id> | --session-id <id>] [--model m] [--effort e] [--settings <statusline relay>] [prefill]
 *   resume 忽略 model／effort，prefill 一律最後（flag 必須在 positional prompt 之前）；relay 組不出來不擋啟動。
 * - target 'external'（沒有 PTY 時開外部終端）：resume＝[-r <id>]、新對話＝[]，不帶其他旗標（現況如此）。
 * - autoCompactAt：自動壓縮觸發點（compactEnv）；新對話與 resume 都帶（環境變數每個行程各自生效）；external 不帶。
 * - ctxRelay:false：不帶 --settings（不掛 statusline relay，使用者自己的 statusLine 照 claude 原本的設定跑；🧠 分母退回設定值）。
 * @param {{ mode?: 'new'|'resume', sessionId?: string, cwd?: string, model?: string|null, effort?: string|null, prefill?: string, target?: 'pty'|'external', autoCompactAt?: number, ctxRelay?: boolean }} o
 * @returns {{ bin: string, args: string[], env: Record<string, string> }}
 */
export function launch({ mode = 'new', sessionId, cwd, model, effort, prefill, target = 'pty', autoCompactAt, ctxRelay } = {}) {
  if (mode !== 'new' && mode !== 'resume') throw new Error(`未知的啟動模式：${mode}`);
  const resume = mode === 'resume';
  if (resume && !sessionId) throw new Error('resume 需要 sessionId');
  if (target === 'external') return { bin: claudeBin(), args: resume ? ['-r', sessionId] : [], env: interactiveEnv() };
  if (target !== 'pty') throw new Error(`未知的啟動目標：${target}`);
  if (!sessionId) throw new Error('claude 新對話要預先指定 sessionId（caps.preassignSessionId）');
  const args = resume ? ['-r', sessionId] : ['--session-id', sessionId];
  if (!resume && model) args.push('--model', model);
  if (!resume && effort) args.push('--effort', effort);
  if (ctxRelay !== false) try { args.push(...relayArgs(cwd)); } catch { /* statusline 轉接（core/ctxwin.js）組不出來不擋開對話 */ }
  if (prefill) args.push(prefill);
  return { bin: claudeBin(), args, env: { ...interactiveEnv(), ...compactEnv(autoCompactAt) } };
}

// codex／gemini 帳號區（T-002 #122，S18）共用的小工具：登入／登出／狀態查詢的環境、偵測到的指令怎麼執行。細節見 docs/AI/agents-account.md。
// 不認識任何 agent：變數名由呼叫端給（adapter 的 auth.vars）。
import { isNodeScript } from './runchild.js';
import { CMD_META } from './detect.js';

/**
 * 狀態查詢、登入、登出的環境（R17：一律拿掉這個 agent 的 auth.vars、不帶任何金鑰）。複製 base，不改它。
 * Windows 的變數名不分大小寫：比對一律轉大寫。
 */
export function cliEnv(vars, base = process.env, platform = process.platform) {
  const norm = platform === 'win32' ? (k) => k.toUpperCase() : (k) => k;
  const drop = new Set((vars || []).map(norm));
  return Object.fromEntries(Object.entries(base || {}).filter(([k]) => !drop.has(norm(k))));
}

/**
 * 背景跑偵測到的指令 → { cmd, argv, verbatim? }；組不出安全指令回 null（不跑）。
 * .js／.cjs／.mjs（假 CLI、直接指到 npm 套件的入口）用目前的 node；Windows 的 npm shim（.cmd／.bat）經 cmd.exe /s /c 轉交（同 codex runner 的 commandFor），
 * 含 cmd 特殊字元或換行的一律不跑。
 */
export function cliCommand(bin, args, platform = process.platform) {
  if (!bin) return null;
  if (isNodeScript(bin)) return { cmd: process.execPath, argv: [bin, ...args] };
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    if ([bin, ...args].some((a) => CMD_META.test(a) || /[\r\n]/.test(a))) return null;
    return { cmd: process.env.ComSpec || 'cmd.exe', argv: ['/d', '/s', '/c', `"${[bin, ...args].map((a) => `"${a}"`).join(' ')}"`], verbatim: true };
  }
  return { cmd: bin, argv: args };
}

/** 外部終端裡要跑的 argv（給 reveal.openTerminal 的 launch）：.js 類用目前的 node；其他原樣（Windows 的 cmd /k 自己會跑 .cmd） */
export const terminalArgv = (bin, args) => (isNodeScript(bin) ? [process.execPath, bin, ...args] : [bin, ...args]);

/** 子行程的錯誤輸出 → 給人看的一行：先遮（mask）再截，金鑰不會因為剛好被截在邊界而漏出半截 */
export const errLine = (s, mask = (x) => x, max = 300) => mask(String(s || '').trim()).replace(/\s+/g, ' ').slice(0, max);

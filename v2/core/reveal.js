// 開 Windows 檔案總管、外部終端這類「平台專屬指令」的共用出口。
// 指令不存在時 spawn 是用非同步的 error 事件回報，try/catch 接不到，沒人聽就會讓整個工作台行程結束；
// 所以射後不理的 spawn 走 spawnDetached（同一個 tick 掛 error）；要看結果的（如 account.js 的 openExternal）自己掛 error，不可以裸 spawn。
import { spawn } from 'node:child_process';
import os from 'node:os';
import { unsetPrefix } from './agents/auth.js';

export const WIN_ONLY = '這個功能目前只支援 Windows';

// 檔案總管的指令（純函式）。select：選取該檔，要寫成 /select,"路徑"，不能讓 node 把整段加引號（所以用 verbatim；呼叫端要先確認路徑不含引號）
export function explorerCommand(target, { select = false } = {}) {
  return select
    ? { cmd: 'explorer.exe', args: [`/select,"${target}"`], opts: { detached: true, stdio: 'ignore', windowsVerbatimArguments: true } }
    : { cmd: 'explorer.exe', args: [target], opts: { detached: true, stdio: 'ignore' } };
}

// 射後不理的 spawn：回傳 child（起不來回 null）。失敗不是錯，呼叫端不需要知道。
export function spawnDetached(cmd, args, opts = {}) {
  try {
    const child = spawn(cmd, args, opts);
    child.on('error', () => { /* 指令不存在就算了 */ });
    child.unref();
    return child;
  } catch { return null; }
}

// 路由直接把回傳值給前端：非 Windows 不嘗試 spawn，回一句白話讓前端 toast。run 測試可注入。
export function explorer(target, { select = false, platform = process.platform, run = spawnDetached } = {}) {
  if (platform !== 'win32') return { ok: false, error: WIN_ONLY };
  const { cmd, args, opts } = explorerCommand(target, { select });
  run(cmd, args, opts);
  return { ok: true };
}

// 用系統的檔案管理員開資料夾（資訊欄點專案路徑）：Windows 檔案總管、macOS Finder、其他平台 xdg-open。純函式。
export function openDirCommand(dir, platform = process.platform) {
  if (platform === 'win32') return explorerCommand(dir);
  return { cmd: platform === 'darwin' ? 'open' : 'xdg-open', args: [dir], opts: { detached: true, stdio: 'ignore' } };
}
export function openDir(dir, { platform = process.platform, run = spawnDetached } = {}) {
  const { cmd, args, opts } = openDirCommand(dir, platform);
  run(cmd, args, opts);
  return { ok: true };
}

// 外部終端開一個 agent（無 PTY 時的退路、codex／gemini 的登入，T-002 D31）。launch() 回 { bin, args, env }（adapter 的
// launch({ target: 'external' })，或帳號區組好的登入指令），這裡不認識任何 agent。platform／run 測試可注入。
// unset（T-002 R17）：要拿掉的憑證變數。外部終端不保證把 spawn 的 env 交給 CLI（wt 可能把分頁交給已開著的 Windows Terminal、
// Terminal.app 的 do script 開的是全新的 login shell），所以拼進指令本身（變數名不是金鑰，可以上命令列）。
// - Windows：wt.exe -d <dir> <bin> <args>；有 unset＝wt.exe -d <dir> cmd /k set "X=" & … & <bin> <args>（verbatim，每段自己加引號）。
//   沒有要拿掉的＝與改動前逐字相同。回 boolean（射後不理）
// - macOS（#122）：osascript 叫 Terminal.app 開新視窗跑 cd <dir> && [env -u X …] <bin> <args>（macTerminalArgs）。以結束碼判斷（沒給
//   「控制 Terminal」的權限時回非 0）→ 回 Promise<boolean>。測試與自檢（CC_HOME／CC_BOOT_TEST）沒注入 run＝不開真的 Terminal.app、回 false，
//   也不呼叫 launch()（同 account.openExternal 與憑證庫的 fail-closed）
// - 其他平台：false（不找指令；前端顯示指令讓使用者自己跑）
export function openTerminal(cwd, launch, { platform = process.platform, run, unset = [] } = {}) {
  if (platform === 'darwin') return openMacTerminal(cwd, launch, { run, unset });
  if (platform !== 'win32') return false;
  const sp = run || spawnDetached;
  const { bin, args = [], env } = launch();
  if (!unset.length) return !!sp('wt.exe', ['-d', cwd || '.', bin, ...args], { detached: true, stdio: 'ignore', env });
  const line = winTerminalArgs(cwd || '.', [bin, ...args], unset);
  if (!line) return false;
  return !!sp('wt.exe', line, { detached: true, stdio: 'ignore', env: dropVars(env, unset), windowsVerbatimArguments: true });
}
function openMacTerminal(cwd, launch, { run, unset }) {
  if (!run && (process.env.CC_HOME || process.env.CC_BOOT_TEST)) return Promise.resolve(false);
  const sp = run || spawn;
  const { bin, args = [], env } = launch();
  return new Promise((resolve) => {
    let c; try { c = sp('osascript', macTerminalArgs(cwd || os.homedir(), [bin, ...args], unset), { stdio: 'ignore', env: dropVars(env || process.env, unset) }); } catch { return resolve(false); }
    if (!c || typeof c.on !== 'function') return resolve(false);
    c.on('error', () => resolve(false)); // osascript 不存在是非同步 ENOENT
    c.on('close', (code) => resolve(code === 0));
  });
}

// ── 外部終端裡跑一個指令、先清掉幾個變數（T-002 R17；Claude 的 /login、setup-token 與 PTY 不可用時的退路）──
// 變數名不是金鑰，可以上命令列；金鑰本身一律不經這裡（選定 token／key 時呼叫端不開外部終端）。指令由伺服器組（偵測到的 bin＋固定子指令），
// 不接受前端傳來的字串。實際行為（wt 會不會把 env 交給已開著的行程、Terminal.app 的 login shell 會不會又 export 回來）待 Q16e。
const dropVars = (env, vars) => { if (!env || !vars.length) return env; const up = new Set(vars.map((v) => v.toUpperCase())); return Object.fromEntries(Object.entries(env).filter(([k]) => !up.has(k.toUpperCase()))); };
// Windows cmd 的一段：沒有空白與特殊字元就原樣，否則包雙引號。組不出安全指令的一律回 null（不開）：
// 雙引號、換行；wt 的子命令分隔 ;（引號內也算）；cmd 會展開的 %（引號內也會）；要加引號又以 \ 結尾（\" 會把結尾引號跳脫掉）
const winQuote = (a) => {
  if (/["\r\n;%]/.test(a)) return null;
  if (/^[A-Za-z0-9_\-.:\\/=@]+$/.test(a)) return a;
  return /\\$/.test(a) ? null : `"${a}"`;
};
/** wt.exe 的 verbatim 參數：-d <dir> cmd /k [set "X=" & …] <argv>。任何一段含雙引號＝null（不開） */
export function winTerminalArgs(dir, argv, unset = []) {
  const parts = [dir, ...argv].map(winQuote);
  if (parts.some((x) => x == null)) return null;
  return ['-d', parts[0], 'cmd', '/k', ...unsetPrefix(unset, 'win32'), ...parts.slice(1)];
}
// POSIX shell 的單引號；AppleScript 字串的跳脫（\ 與 "）
const shQuote = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;
const asString = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** macOS：osascript 的 argv（Terminal.app 開新視窗跑 cd <dir> && [env -u X …] <argv>）。dir、argv 逐段 shell-quote */
export function macTerminalArgs(dir, argv, unset = []) {
  const line = `cd ${shQuote(dir)} && ${[...unsetPrefix(unset, 'darwin'), ...argv].map(shQuote).join(' ')}`;
  return ['-e', `tell application "Terminal" to do script ${asString(line)}`, '-e', 'tell application "Terminal" to activate'];
}

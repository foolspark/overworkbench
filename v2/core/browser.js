// 用系統預設瀏覽器開網址（cc web 用）。開不起來不是錯：終端機已印出網址，使用者可以自己開。
import { spawn } from 'node:child_process';
import { openNote } from './notes.js';

// 依平台選開瀏覽器的指令（純函式）。CC_BROWSER_BIN：自訂指令，只帶網址一個參數（測試指向假指令，不真的開視窗）。
export function browserCommand(url, platform = process.platform, env = process.env) {
  if (env.CC_BROWSER_BIN) return { cmd: env.CC_BROWSER_BIN, args: [url] };
  if (platform === 'win32') return { cmd: env.ComSpec || 'cmd.exe', args: ['/c', 'start', '', url] };
  if (platform === 'darwin') return { cmd: 'open', args: [url] };
  return { cmd: 'xdg-open', args: [url] };
}

// 回傳 child（起不來回 null）。指令不存在時 spawn 是用非同步的 error 事件回報，try/catch 接不到，
// 沒人聽就會讓整個行程結束，所以一定要掛 error；結束碼非 0 也不管。
export function openBrowser(url, { platform = process.platform, env = process.env } = {}) {
  const { cmd, args } = browserCommand(url, platform, env);
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* 開不起來就算了 */ });
    child.unref();
    return child;
  } catch { return null; }
}

// 在這台電腦用系統瀏覽器開網址（更新頁、分支頁）：Windows 走 openNote 的 PowerShell（會挑預設瀏覽器），其他平台走 openBrowser。
// 路由不直接 spawn（#40）；開不起來拋錯，由路由轉成 { ok:false, error }。
export async function openUrl(url, { platform = process.platform } = {}) {
  if (platform === 'win32') return openNote(url);
  if (!openBrowser(url)) throw new Error('開不起瀏覽器');
}

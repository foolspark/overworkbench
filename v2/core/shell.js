// shell.js — 乾淨的 Terminal 分頁要 spawn 什麼（不屬於任何 agent，docs/AI/terminal.md）。
// 純函式：同步、不 spawn、不檢查檔案存不存在；平台與環境可注入（測試用）。
import { interactiveEnv } from './agents/claude/launch.js';

/**
 * 使用者的互動式 shell。
 * - macOS／Linux：`$SHELL`（沒有＝macOS 的 /bin/zsh、其他的 /bin/bash），帶 `-l`（login shell：跟系統終端機一樣讀 profile、PATH 完整）
 * - Windows：PowerShell（`powershell.exe -NoLogo`，Windows 內建；不假設有 pwsh 或 Git Bash）
 * 環境：去掉從上層 claude session 繼承的身分變數（在這個 shell 裡再跑 claude 時才會正常寫 jsonl），終端類型照 xterm.js 給。
 * @param {{ platform?: string, env?: Record<string, string|undefined> }} [o]
 * @returns {{ bin: string, args: string[], env: Record<string, string> }}
 */
export function shellLaunch({ platform = process.platform, env = process.env } = {}) {
  const out = { ...interactiveEnv(env), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  if (platform === 'win32') return { bin: 'powershell.exe', args: ['-NoLogo'], env: out };
  const bin = env.SHELL && env.SHELL.startsWith('/') ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  return { bin, args: ['-l'], env: out };
}

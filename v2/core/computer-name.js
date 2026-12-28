import os from 'node:os';
import { execFileSync } from 'node:child_process';

let cached;

/** 這台電腦給人看的名稱（macOS 的「電腦名稱」如 Rex's MacBook Pro；其他平台用 hostname）。 */
export function computerName() {
  if (cached !== undefined) return cached;
  let name = '';
  // os.hostname() 在 macOS 是 Rexs-MacBook-Pro.local，撇號與空白都沒了
  if (process.platform === 'darwin') {
    try { name = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000, windowsHide: true }).trim(); } catch { /* 退回 hostname */ }
  }
  if (!name) name = os.hostname().replace(/\.local$/i, '');
  return (cached = name);
}

export const appTitle = () => `Overworkbench${computerName() ? ' — ' + computerName() : ''}`;

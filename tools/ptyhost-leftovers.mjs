// npm test 的 PTY 主機殘留檢查（T-035 R22）：純函式＋行程表讀取。tools/test.mjs 匯入。
// 只認 `--cc-ptyhost-tag=<本次 tag>` 這個完整 token；開發者實機上的主機沒有這個 tag，不會被誤判。
import { execFile } from 'node:child_process';

/** rows：[{ pid, cmd }]（cmd 可為 null）。回帶有本次 tag 的列。 */
export function findLeftovers(rows, tag) {
  const want = `--cc-ptyhost-tag=${tag}`;
  return (rows || []).filter((r) => String(r && r.cmd != null ? r.cmd : '').split(/\s+/).includes(want));
}

/** 有殘留回 1，沒有回 0 */
export const leftoverExitCode = (found) => (found && found.length ? 1 : 0);

/** `ps -axo pid,command` 的輸出 → rows */
export function parsePsOutput(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), cmd: m[2] });
  }
  return rows;
}

/** PowerShell `Get-CimInstance Win32_Process | ConvertTo-Json` 的輸出 → rows（只有一列時 PowerShell 回單一物件） */
export function parseCimJson(text) {
  let v; try { v = JSON.parse(String(text || '').trim() || '[]'); } catch { return []; }
  return (Array.isArray(v) ? v : [v]).map((x) => ({ pid: Number(x.ProcessId), cmd: x.CommandLine == null ? null : String(x.CommandLine) }));
}

/** 列出目前系統行程（Windows：PowerShell Get-CimInstance；其他：ps） */
export function listProcesses() {
  return new Promise((resolve) => {
    const done = (err, out, parse) => resolve(err ? [] : parse(out));
    if (process.platform === 'win32') {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress'],
        { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (e, out) => done(e, out, parseCimJson));
    } else {
      execFile('ps', ['-axo', 'pid,command'], { maxBuffer: 64 * 1024 * 1024 }, (e, out) => done(e, out, parsePsOutput));
    }
  });
}

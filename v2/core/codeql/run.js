// v2/core/codeql/run.js — 伺服器在子行程跑 codeql-cli.js（--json）：gh／git 是同步呼叫，放子行程才不卡伺服器（路由不直接 spawn）
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 同一個 repo 的鎖定鍵：共用 git 目錄的絕對路徑（根目錄、子目錄、linked worktree 都同一把；狀態檔也放在那裡）。不是 git repo 就用資料夾本身 */
export function repoKey(dir) {
  const norm = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
  return new Promise((resolve) => execFile('git', ['rev-parse', '--git-common-dir'], { cwd: dir, windowsHide: true }, (e, out) => resolve(norm(e || !out.trim() ? dir : path.resolve(dir, out.trim())))));
}

const cliPath = fileURLToPath(new URL('./codeql-cli.js', import.meta.url));
/** 給 AI 對話用的指令路徑（正斜線） */
export const CLI = cliPath.replace(/\\/g, '/');

/** 在 dir 跑 codeql-cli；input 有給就以 JSON 寫進 stdin；回解析後的最後一行（失敗時 error 帶指令輸出） */
export function runCli(dir, args, input) {
  return new Promise((resolve) => {
    const env = process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env; // Electron 裡 execPath 是 Electron 本身（同 quota.js）
    const p = spawn(process.execPath, [cliPath, ...args, '--json'], { cwd: dir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => resolve({ ok: false, error: e.message }));
    p.on('close', () => {
      try { const j = JSON.parse(out.trim().split('\n').pop()); resolve(j.ok ? j : { ...j, error: (j.lines || []).join('\n') || err.trim() }); }
      catch { resolve({ ok: false, error: err.trim() || '修正清單指令沒有回應' }); }
    });
    p.stdin.on('error', () => {}); // 子行程先結束時寫 stdin 會 EPIPE
    p.stdin.end(input == null ? '' : JSON.stringify(input));
  });
}

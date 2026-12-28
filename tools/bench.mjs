// bench.mjs — 基準量測工具（T-034）。npm run bench -- [--concurrency=N] [--baseline=<基準.json>] [--timeout=<秒>] [--out=<檔>]
// 從外層用子行程呼叫 node tools/test.mjs 量牆鐘時間與行程樹峰值記憶體（只有 Windows 量記憶體）；不改 test.mjs。
// 這支只准被 npm run bench 直接執行，不可被 v2/test 的測試 import（會遞迴跑 npm test）；可測邏輯都在 bench-lib.mjs。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { autoConcurrency, REPO } from './test.mjs';
import { argValue, pickConcurrency, composeTestResult, machineInfo, runTestMeasure, formatReport } from './bench-lib.mjs';

/** Windows 行程列表：[{pid, ppid, ws}]；其他平台不量記憶體，不會呼叫 */
function listProcs() {
  const ps = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress';
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        const j = JSON.parse(stdout);
        resolve((Array.isArray(j) ? j : [j]).map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, ws: Number(p.WorkingSetSize) || 0 })));
      } catch (e) { reject(e); }
    });
  });
}

/** 收掉整棵行程樹：Windows 用 taskkill /T /F，其他平台直接 kill */
function killTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    else { try { process.kill(pid, 'SIGKILL'); } catch { /* 已結束 */ } resolve();
    }
  });
}

async function main(argv) {
  const basePath = argValue(argv, 'baseline');
  let baseline = null;
  if (basePath) {
    try { baseline = JSON.parse(fs.readFileSync(path.resolve(basePath), 'utf8')); } catch (e) { console.error(`讀不到基準檔：${e.message}`); return 2; }
  }
  let pick;
  try { pick = pickConcurrency({ argv, baseline, auto: autoConcurrency() }); } catch (e) { console.error(e.message); return 2; }
  const timeoutSec = argValue(argv, 'timeout') === null ? 900 : Number(argValue(argv, 'timeout'));
  if (!(timeoutSec > 0)) { console.error('--timeout 要是正數（秒）'); return 2; }

  const m = await runTestMeasure({
    spawn: () => spawn(process.execPath, [path.join(REPO, 'tools', 'test.mjs'), `--concurrency=${pick.n}`], { cwd: REPO, stdio: 'inherit', windowsHide: true }),
    killTree, timeoutMs: timeoutSec * 1000, listProcs,
  });
  const out = formatReport({ mode: 'test', machine: machineInfo(os), test: composeTestResult(m, pick) }, { home: os.homedir(), host: os.hostname() });
  console.log(out.text);
  const outFile = argValue(argv, 'out');
  if (outFile) fs.writeFileSync(path.resolve(outFile), out.json + '\n');
  else console.log(out.json);
  return m.valid ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

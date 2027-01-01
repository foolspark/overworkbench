// bench.mjs — 基準量測工具（T-034）。npm run bench -- [--runs=N] [--concurrency=N] [--baseline=<基準.json>] [--timeout=<秒>] [--out=<檔.json>] [--ptyhost [--samples=N --survival-runs=N --mem-samples=N]]
// --ptyhost（T-035 S4）：另用 tools/bench-ptyhost.mjs 量 PTY 主機原型（輸入延遲、重啟存活、主機 RSS），輸出多 6 個新鍵並印可行判定
// 每一次量測：Electron 自檢量啟動三時點（whenReady、server listen、側欄第一筆對話）與行程樹記憶體，起不來就退回只量 start()；
// 再從外層用子行程呼叫 node tools/test.mjs 量牆鐘時間與行程樹峰值記憶體（只有 Windows 量記憶體）。不改 test.mjs、不寫 electron/ 底下的檔。
// 這支只准被 npm run bench 直接執行，不可被 v2/test 的測試 import（會遞迴跑 npm test）；可測邏輯都在 bench-lib.mjs。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { autoConcurrency, REPO } from './test.mjs';
import { argValue, pickConcurrency, composeTestResult, machineInfo, runTestMeasure, formatReport, buildBootSpawn, sampleMemory, measureBoot, summarizeRuns, judgeFeasibility, compareToBaseline, testSpawnArgs, normalizeTestNumbers, makeRedactor } from './bench-lib.mjs';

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

/** 收掉整棵行程樹：Windows 用 taskkill /T /F；其他平台先收整個程序群組（npm test 以 detached 起、自成一組），不是組長時退回只收它自己 */
function killTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    else {
      try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 已結束 */ } }
      resolve();
    }
  });
}

function electronVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', 'electron', 'package.json'), 'utf8')).version; } catch { return null; }
}

/** 拋棄式工作資料夾：CC_HOME 放 fixtures、獨立 user-data-dir、結果檔都在裡面；量完整個刪掉 */
export function makeTmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bench-'));
  const home = path.join(root, 'cc-home');
  execFileSync(process.execPath, [path.join(REPO, 'v2', 'test', 'fixtures.js'), home], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
  return root;
}

/** 起 Electron 自檢（CC_BOOT_PROBE＝tools/bench-probe.js），取樣行程樹記憶體到它結束，讀結果檔 */
export async function launchElectron({ signal, tmpRoot }) {
  const sp = buildBootSpawn({ tmpRoot, repo: REPO });
  delete sp.env.ELECTRON_RUN_AS_NODE; // 從 Electron 內呼叫時帶著它，electron.exe 會變成 node
  const spawnAt = Date.now();
  const child = spawn(sp.cmd, sp.args, { env: sp.env, stdio: 'ignore', windowsHide: true });
  let spawnErr = null;
  const exited = new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', (e) => { spawnErr = e; resolve(); });
  });
  if (signal) signal.addEventListener('abort', () => { if (child.pid) killTree(child.pid); });
  const memory = child.pid ? sampleMemory({ rootPid: child.pid, listProcs, exited }) : Promise.resolve({ na: true, reason: 'spawn 失敗' });
  await exited;
  if (spawnErr) throw spawnErr;
  let text = null;
  try { text = fs.readFileSync(sp.env.CC_BOOT_RESULT, 'utf8'); } catch { /* 沒寫出結果檔 */ }
  return { text, spawnAt, memory: await memory };
}

/** server-only：另起一個 node 子行程 import server 並 start()，回 bootTimings（CC_HOME 在 import 時就固定，所以不在本行程起） */
export function startServerChild({ tmpRoot }) {
  const server = pathToFileURL(path.join(REPO, 'v2', 'server', 'index.js')).href;
  const code = `const { start } = await import(${JSON.stringify(server)});
const srv = await start({ port: 0 });
process.stdout.write('RESULT ' + JSON.stringify(srv.bootTimings || null) + '\\n');
await srv.shutdown().catch(() => {});
process.exit(0);`;
  const env = { ...process.env, CC_HOME: path.join(tmpRoot, 'cc-home'), CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1' };
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['--input-type=module', '-e', code], { env, windowsHide: true, timeout: 60000, cwd: REPO }, (err, stdout) => {
      const line = String(stdout || '').split(/\r?\n/).find((l) => l.startsWith('RESULT '));
      if (!line) return reject(err || new Error('start() 子行程沒有回報 bootTimings'));
      resolve({ bootTimings: JSON.parse(line.slice(7)), shutdown: async () => {} });
    });
  });
}

/** 量一次：啟動（含記憶體）＋npm test；任何一步拋錯就整次算失敗（回 null） */
async function oneRun({ pick, timeoutSec, skipTest }) {
  let tmpRoot = null;
  try {
    tmpRoot = makeTmpRoot();
    const root = tmpRoot;
    const b = await measureBoot({ launch: ({ signal }) => launchElectron({ signal, tmpRoot: root }), startServer: () => startServerChild({ tmpRoot: root }) });
    let test = null;
    if (!skipTest) {
      const m = await runTestMeasure({
        spawn: () => spawn(process.execPath, testSpawnArgs(REPO, pick.n), { cwd: REPO, stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true, detached: process.platform !== 'win32' }),
          onOutput: (t) => process.stdout.write(t),
        killTree, timeoutMs: timeoutSec * 1000, listProcs,
      });
      test = composeTestResult(m, pick);
    }
    return { mode: b.mode, boot: b.boot, memory: b.memory, test };
  } catch (e) {
    console.error(`這次量測失敗：${e && e.message ? e.message : e}`);
    return null;
  } finally {
    if (tmpRoot) { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* Electron 剛結束可能還鎖著檔 */ } }
  }
}

async function main(argv) {
  const basePath = argValue(argv, 'baseline');
  let baseline = null;
  if (basePath) {
    try { baseline = JSON.parse(fs.readFileSync(path.resolve(basePath), 'utf8')); } catch (e) { console.error(`讀不到基準檔：${makeRedactor({ home: os.homedir(), host: os.hostname() })(e.message)}`); return 2; }
  }
  let pick;
  try { pick = pickConcurrency({ argv, baseline, auto: autoConcurrency() }); } catch (e) { console.error(e.message); return 2; }
  const timeoutSec = argValue(argv, 'timeout') === null ? 900 : Number(argValue(argv, 'timeout'));
  if (!(timeoutSec > 0)) { console.error('--timeout 要是正數（秒）'); return 2; }
  const runsN = argValue(argv, 'runs') === null ? 1 : Number(argValue(argv, 'runs'));
  if (!Number.isInteger(runsN) || runsN < 1) { console.error('--runs 要是 1 以上的整數'); return 2; }

  const ptyhost = argv.includes('--ptyhost');
  const results = [];
  // --ptyhost（T-035）：CC_BENCH_SKIP_BOOT=1 時不量 Electron 啟動（只量原型），給自動測試用
  const skipBoot = ptyhost && process.env.CC_BENCH_SKIP_BOOT === '1';
  for (let i = 0; !skipBoot && i < runsN; i++) {
    if (runsN > 1) console.error(`量測 ${i + 1}／${runsN}`);
    results.push(await oneRun({ pick, timeoutSec, skipTest: process.env.CC_BENCH_SKIP_TEST === '1' }));
  }
  const sum = summarizeRuns(results);
  const report = { ...sum, machine: machineInfo(os, { electron: electronVersion() }) };
  const baseTest = normalizeTestNumbers(baseline);
  if (baseTest) report.baseline = baseTest; // bench-retro 沒給 --before 時用它當本期前
  let extra = '';
  let protoOk = true;
  if (ptyhost) {
    try {
      const proto = await runPtyhostProto(argv);
      // 含主機的合計：同定義的 stableMB（Electron 行程樹，不含 detached 主機）＋主機行程樹；Electron 沒量到時用量測腳本自己的 RSS 當伺服器替身
      const serverMB = report.memory && !report.memory.na && Number.isFinite(report.memory.stableMB) ? report.memory.stableMB : proto.serverStableMB;
      Object.assign(report, {
        hostStableMB: proto.hostStableMB, hostPeakMB: proto.hostPeakMB,
        totalStableMB: Number.isFinite(serverMB) && Number.isFinite(proto.hostStableMB) ? Math.round((serverMB + proto.hostStableMB) * 10) / 10 : null,
        inputLatency: proto.inputLatency, restartSurvival: proto.restartSurvival, forceKillSurvival: null, // forceKillSurvival 由人工實測補（AC1.3）
      });
      const verdict = judgeFeasibility({ ...report, sidebarFirstMs: report.boot.convlistMs }, baseline);
      extra += `feasibility: ${verdict.feasible ? 'feasible' : 'not feasible'}  reasons=${verdict.reasons.join(',') || '-'}  softWarnings=${verdict.softWarnings.join(',') || '-'}\n`;
      protoOk = true;
    } catch (e) {
      console.error(`PTY 主機原型量測失敗：${e && e.message ? e.message : e}`);
      protoOk = false;
    }
  }
  if (baseline) {
    const rows = compareToBaseline(report, baseline);
    extra += 'compare to baseline:\n' + rows.map((r) => `  ${r.key}: base=${r.base ?? 'n/a'} now=${r.now ?? 'n/a'} delta=${r.delta ?? 'n/a'}${r.note ? ` (${r.note})` : ''}`).join('\n') + '\n';
  }
  const out = formatReport(report, { home: os.homedir(), host: os.hostname() });
  out.text += extra;
  console.log(out.text);
  const outFile = argValue(argv, 'out');
  if (outFile) {
    const abs = path.resolve(outFile);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, out.json + '\n', 'utf8');
    fs.writeFileSync(abs.replace(/\.json$/i, '') + '.txt', out.text, 'utf8');
  }
  if (!protoOk) return 1;
  if (skipBoot) return 0;
  return sum.runs.failed < sum.runs.requested && (!sum.test || sum.test.valid) ? 0 : 1;
}

/** 起 tools/bench-ptyhost.mjs 當子行程（拋棄式 CC_HOME、假回聲 PTY），讀它最後的 RESULT 行 */
function runPtyhostProto(argv) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bench-pty-'));
  const home = path.join(root, 'cc-home');
  fs.mkdirSync(home, { recursive: true });
  const args = [path.join(REPO, 'tools', 'bench-ptyhost.mjs'), ...['samples', 'survival-runs', 'mem-samples'].filter((k) => argValue(argv, k) !== null).map((k) => `--${k}=${argValue(argv, k)}`)];
  const env = { ...process.env, CC_HOME: home, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { env, cwd: REPO, windowsHide: true, timeout: 300000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 主機剛結束可能還鎖著檔 */ }
      const line = String(stdout || '').split(/\r?\n/).find((l) => l.startsWith('RESULT '));
      if (!line) return reject(new Error(`量測子行程沒有回報結果：${err ? err.message : ''}${stderr ? `\n${stderr}` : ''}`));
      try { resolve(JSON.parse(line.slice(7))); } catch (e) { reject(e); }
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

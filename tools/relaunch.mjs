// macOS：完全關閉打包版工作台 → 重新打包（tools/pack.mjs）→ 重新開啟。
//   node tools/relaunch.mjs              正式執行
//   node tools/relaunch.mjs --dry-run    只印步驟、不關 App、不打包、不開 App
//   node tools/relaunch.mjs --no-build   只關掉再重開，不打包
// 會在 App 裡的終端被呼叫：App 一關，那個 PTY 跟裡面的 claude 都會被收掉，
// 所以自己先脫離成獨立行程（detached、新 session、輸出只寫 log），之後的步驟都在脫離的行程裡跑。
// 進度寫在 ~/.claude/cc-client/relaunch.log，結束時發一則系統通知。
// 打包失敗：把舊的 .app 搬回原位並照樣重開舊版；搬不回去就從備份位置開，不會落得沒有 App 可開。
// App 沒關乾淨（SIGKILL 後仍有行程）就中止，不動 dist/。不會 git pull：打的是目前工作目錄。
// 可測的邏輯（找行程、關閉、搬開／打包／還原）在 relaunch-lib.mjs（v2/test/relaunch.test.js）。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PS_ARGS, quitApp, swapBuild, staleBackups } from './relaunch-lib.mjs';

// realpath：從 symlink 的路徑執行時，ps 裡的 App 路徑是實體路徑，不先解開會比對不到、以為 App 沒在跑
const root = fs.realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const self = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const NO_BUILD = args.includes('--no-build');
const CHILD = args.includes('--detached-child');

if (process.platform !== 'darwin') { console.error('relaunch：目前只支援 macOS'); process.exit(1); }

const APP_NAME = 'overworkbench';
const outDir = path.join(root, 'dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac');
const APP = path.join(outDir, `${APP_NAME}.app`);
const logDir = path.join(os.homedir(), '.claude', 'cc-client');
const logFile = path.join(logDir, 'relaunch.log');
// 同時只跑一個（連點兩次 .command、Finder 與 App 終端各跑一次）：兩個流程會互相搬動、刪掉對方的 dist/。
// 鎖檔記著脫離後那個行程的 pid；它結束時刪掉，pid 已不在（當掉、重開機）就當作沒鎖
const lockFile = path.join(logDir, 'relaunch.lock');
const lockPid = () => { try { const pid = +fs.readFileSync(lockFile, 'utf8').trim(); process.kill(pid, 0); return pid; } catch { return 0; } };

// ── 第一段：在呼叫者的終端裡跑。先把會失敗的檢查做完，再脫離 ──
if (!CHILD) {
  const problems = [];
  if (!fs.existsSync(path.join(root, 'tools', 'pack.mjs'))) problems.push('找不到 tools/pack.mjs');
  if (!NO_BUILD && spawnSync('npm', ['--version'], { encoding: 'utf8' }).status !== 0) problems.push('PATH 裡找不到 npm（打包要用）');
  if (NO_BUILD && !fs.existsSync(APP)) problems.push(`找不到 ${APP}`);
  const busy = lockPid();
  if (busy) problems.push(`已經有一個 relaunch 在跑（pid ${busy}），進度看 ${logFile}`);
  if (problems.length) { console.error(`relaunch 無法開始：\n- ${problems.join('\n- ')}`); process.exit(1); }

  fs.mkdirSync(logDir, { recursive: true });
  const fd = fs.openSync(logFile, 'w');
  // detached：新 session，App 收掉 PTY 時不會連帶收到 SIGHUP；stdio 不能指向 PTY
  const child = spawn(process.execPath, [self, ...args, '--detached-child'], {
    cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env,
  });
  child.unref();
  fs.writeFileSync(lockFile, String(child.pid));
  console.log(`已在背景開始（pid ${child.pid}）${DRY ? '［dry-run］' : ''}`);
  console.log(`App 會${NO_BUILD ? '' : '關閉、重新打包後'}自動重開；進度：${logFile}`);
  if (!DRY) console.log('注意：App 裡所有分頁的 claude 都會隨 App 關閉而結束。');
  process.exit(0);
}

// ── 第二段：脫離後的行程 ──
process.on('exit', () => { try { if (+fs.readFileSync(lockFile, 'utf8').trim() === process.pid) fs.rmSync(lockFile); } catch { /* */ } });
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
function notify(msg) {
  if (DRY) return log(`（通知）${msg}`);
  spawnSync('osascript', ['-e', `display notification "${esc(msg)}" with title "${APP_NAME}"`], { timeout: 5000 });
}

const procDeps = {
  ps: () => spawnSync('ps', PS_ARGS, { encoding: 'utf8' }).stdout,
  quit: (app) => spawnSync('osascript', ['-e', `tell application "${esc(app)}" to quit`], { timeout: 10000 }).status,
  kill: (pid, sig) => process.kill(pid, sig),
  alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
  sleep, log, outDir, appName: APP_NAME, selfPid: process.pid, dry: DRY,
};

function openApp(app = APP) {
  log(`開啟 ${app}`);
  if (DRY) return true;
  // 用 open 交給 LaunchServices：新 App 不是這支腳本的子行程、也不繼承這裡的環境
  return spawnSync('open', [app], { timeout: 15000 }).status === 0;
}

(async () => {
  log(`relaunch 開始${DRY ? '［dry-run］' : ''}${NO_BUILD ? '［不打包］' : ''}  App：${APP}`);
  const q = await quitApp(procDeps);
  if (!q.ok) {
    // App 沒關乾淨：不搬 dist/、不打包、不再開一個實例（舊的可能還佔著埠或檔案）
    const msg = `App 沒有完全關閉（pid ${q.left.join(',')}），已中止；請手動結束後再試`;
    log(msg); notify(msg); process.exit(1);
  }

  let built = true, target = APP, stranded = null;
  if (!NO_BUILD) {
    // pack.mjs 會先刪掉輸出資料夾；先把舊版搬開（同一磁碟 rename，瞬間完成），失敗時搬回來
    ({ built, open: target, stranded } = await swapBuild({
      fs, outDir, backup: `${outDir}.old-${Date.now()}`, appName: APP_NAME, sleep, log, dry: DRY,
      pack: () => spawnSync(process.execPath, [path.join(root, 'tools', 'pack.mjs')], { cwd: root, stdio: 'inherit' }).status === 0,
    }));
  }

  // 打包成功：清掉之前留下的舊備份（還原失敗、刪不掉的），App 已確認全關，不會刪到正在跑的那份
  if (built && !NO_BUILD && !DRY) {
    const dir = path.dirname(outDir);
    for (const n of staleBackups(fs.readdirSync(dir), path.basename(outDir))) {
      try { fs.rmSync(path.join(dir, n), { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); log(`清掉舊備份 ${n}`); } catch (e) { log(`舊備份 ${n} 刪不掉：${e.code || e.message}`); }
    }
  }

  const opened = target && (DRY || fs.existsSync(target)) ? openApp(target) : false;
  if (!opened) log('開不起 App');
  const msg = !built ? (!opened ? '打包失敗，也開不起舊版（看 relaunch.log）'
    : stranded ? `打包失敗，舊版搬不回原位，已從 ${stranded} 開啟（看 relaunch.log）` : '打包失敗，已重開舊版（看 relaunch.log）')
    : opened ? (NO_BUILD ? '已重新開啟' : '已重新打包並開啟') : '開啟失敗（看 relaunch.log）';
  log(msg);
  notify(msg);
  process.exit(built && opened ? 0 : 1);
})().catch((e) => { log(`例外：${e.stack || e}`); notify('重開失敗（看 relaunch.log）'); process.exit(1); });

// relaunch-lib.mjs — tools/relaunch.mjs 的可測邏輯（#60）：找 App 行程、關閉並確認關乾淨、搬開舊版／打包／失敗還原。
// 行程、fs、時間全部由呼叫端注入，測試（v2/test/relaunch.test.js）用假的；這裡不 import 任何東西、不碰真的行程與 dist/。

// -ww：command 欄不限寬度。輸出不是 tty 時 BSD ps 本來就不截斷（spawnSync 是 pipe），這是保險，免得哪天改成在 tty 上跑就靜靜找不到 App
export const PS_ARGS = ['-ww', '-axo', 'pid=,ppid=,command='];

export const parsePs = (stdout) => String(stdout || '').split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
  .map(([, pid, ppid, cmd]) => ({ pid: +pid, ppid: +ppid, cmd }));

const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// App 執行檔的比對式：dist/<輸出資料夾> 或它的備份 <輸出資料夾>.old-<時間>（上次還原失敗、從備份位置開的那個也要關得掉）底下 .app 的
// Contents/MacOS（主程式）或 Contents/Frameworks（Helper）。只比對 command 開頭：其他 claude 行程的 --settings 參數也含 App 路徑，不能寬鬆比對。
// 不分大小寫：APFS 預設不分，從 Finder 開與從腳本開的路徑大小寫可能不同（symlink 由呼叫端先 realpath）。
const appRe = (outDir, appName, part) => new RegExp(`^${reEsc(outDir)}(\\.old-\\d+)?/${reEsc(appName)}\\.app/Contents/${part}/`, 'i');
export const appProcs = (rows, { outDir, appName }, selfPid) => {
  const re = appRe(outDir, appName, '(MacOS|Frameworks)');
  return rows.filter((p) => p.pid !== selfPid && re.test(p.cmd));
};
export const isMain = (p, { outDir, appName }) => appRe(outDir, appName, 'MacOS').test(p.cmd);
// 主程式底下所有子孫行程（PTY 裡的 shell、shell 底下的 claude、claude 的子行程），不含 App 自己的 Helper；App 被強制結束時可能沒被收掉
export function ptyKids(rows, mainPids, where) {
  const re = appRe(where.outDir, where.appName, '(MacOS|Frameworks)');
  const set = new Set(mainPids), out = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const p of rows) if (!set.has(p.pid) && set.has(p.ppid) && !re.test(p.cmd)) { set.add(p.pid); out.push(p); grew = true; }
  }
  return out;
}
// 打包成功後可以清掉的舊備份：同一層的 <輸出資料夾>.old-<時間>
export const staleBackups = (names, outBase) => names.filter((n) => new RegExp(`^${reEsc(outBase)}\\.old-\\d+$`).test(n));

async function waitGone(pids, ms, { alive, sleep }) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!pids.some(alive)) return true; await sleep(300); }
  return !pids.some(alive);
}

// 關閉 App：正常 quit → SIGTERM → SIGKILL，每一步都確認。quit(app) 回傳 osascript 的結束碼。回傳 { ok, left }：
// ok:false＝SIGKILL 之後還有 App 行程活著（例如卡在不可中斷的 I/O），呼叫端必須中止，不可搬動 dist/ 或再開一個實例。
// 殘留的終端子行程盡量收，收不掉只記 log、不擋（它們不握 .app 的檔案）。
export async function quitApp({ ps, quit, kill, alive, sleep, log, outDir, appName, selfPid, dry = false, waits = {} }) {
  const w = { quit: 30000, term: 5000, kill: 3000, kids: 3000, ...waits };
  const where = { outDir, appName };
  const rows = parsePs(ps());
  const procs = appProcs(rows, where, selfPid);
  if (!procs.length) { log('App 沒有在執行，略過關閉'); return { ok: true, left: [] }; }
  const mainProcs = procs.filter((p) => isMain(p, where));
  const main = mainProcs.map((p) => p.pid);
  const kids = ptyKids(rows, main, where);
  const all = procs.map((p) => p.pid);
  log(`關閉 App（主程式 ${main.join(',')}，終端子行程 ${kids.length} 個）`);
  if (dry) return { ok: true, left: [] };
  const d = { alive, sleep };
  const send = (pids, sig) => { for (const p of pids) { try { kill(p, sig); } catch { /* 已經不在 */ } } };

  // 正常結束：before-quit 會收終端與 tailscale serve。從備份位置開的那個也要各自 quit（路徑不同）
  for (const app of new Set(mainProcs.map((p) => p.cmd.split('/Contents/MacOS/')[0]))) {
    const st = quit(app);
    if (st !== 0) log(`正常結束要求失敗（osascript 結束碼 ${st}，可能沒有自動化權限）；等逾時後改送 SIGTERM`);
  }
  if (!(await waitGone(all, w.quit, d))) {
    log(`${Math.round(w.quit / 1000)} 秒內沒有結束，送 SIGTERM`);
    send(all.filter(alive), 'SIGTERM');
    if (!(await waitGone(all, w.term, d))) {
      log('仍未結束，送 SIGKILL');
      send(all.filter(alive), 'SIGKILL');
      if (!(await waitGone(all, w.kill, d))) {
        const left = all.filter(alive);
        log(`SIGKILL 之後仍有 App 行程沒有結束：${left.join(',')}`);
        return { ok: false, left };
      }
    }
  }
  // 送 signal 前重讀 ps，只收 pid 與指令都還對得上的（等了幾十秒，pid 可能已被系統重用給別的行程；父行程死了 ppid 會變，不比 ppid）
  const still = (list) => { const now = new Map(parsePs(ps()).map((p) => [p.pid, p.cmd])); return list.filter((k) => now.get(k.pid) === k.cmd).map((k) => k.pid); };
  const leftKids = still(kids);
  if (leftKids.length) {
    log(`收掉殘留的終端子行程 ${leftKids.join(',')}`);
    send(leftKids, 'SIGTERM');
    if (!(await waitGone(leftKids, w.kids, d))) send(still(kids.filter((k) => leftKids.includes(k.pid))), 'SIGKILL');
  }
  log('App 已完全關閉');
  return { ok: true, left: [] };
}

// fs 操作失敗時重試（Finder 開著資料夾會一直寫 .DS_Store，rm 可能丟 ENOTEMPTY／EBUSY）。成功回 true、用完次數回 false，不丟例外
async function retry(fn, what, { log, sleep, retries }) {
  for (let i = 1; i <= retries; i++) {
    try { fn(); return true; } catch (e) {
      log(`${what}失敗（第 ${i} 次）：${e.code || e.message}`);
      if (i < retries) await sleep(500 * i);
    }
  }
  return false;
}

// 搬開舊版 → 打包 → 成功刪備份／失敗搬回。pack() 回傳成敗。回傳 { built, open, stranded }：
// open＝要開的 .app 路徑（null＝沒有任何版本可開）；stranded＝舊版搬不回原位、留在備份路徑（要寫進 log 與通知）。
// 原則：任何一步失敗都不丟例外，而是退回「開得起來的舊版」——不會落得沒有 App 可開。
export async function swapBuild({ fs, outDir, backup, appName, pack, log, sleep, retries = 5, dry = false }) {
  const appIn = (dir) => `${dir}/${appName}.app`;
  const o = { log, sleep, retries };
  const hadOld = fs.existsSync(outDir);
  log(hadOld ? `舊版搬到 ${backup}` : '沒有舊版可備份');
  if (!dry && hadOld && !(await retry(() => fs.renameSync(outDir, backup), '搬開舊版', o))) {
    log('舊版搬不開，不打包，照樣開舊版');
    return { built: false, open: fs.existsSync(appIn(outDir)) ? appIn(outDir) : null, stranded: null };
  }
  log('執行 node tools/pack.mjs …');
  const built = dry ? true : (() => { try { return !!pack() && fs.existsSync(appIn(outDir)); } catch (e) { log(`打包丟出例外：${e.message}`); return false; } })();
  if (built) {
    log('打包完成');
    if (!dry && hadOld && !(await retry(() => fs.rmSync(backup, { recursive: true, force: true }), '刪除備份', o))) log(`備份沒刪掉，可手動刪除：${backup}`);
    return { built: true, open: appIn(outDir), stranded: null };
  }
  log('打包失敗，還原舊版');
  if (!hadOld) return { built: false, open: null, stranded: null };
  const restored = (await retry(() => fs.rmSync(outDir, { recursive: true, force: true }), '清掉打包失敗的輸出', o))
    && (await retry(() => fs.renameSync(backup, outDir), '舊版搬回原位', o));
  if (restored) return { built: false, open: appIn(outDir), stranded: null };
  log(`舊版搬不回原位，改開備份位置的舊版：${backup}`);
  return { built: false, open: fs.existsSync(appIn(backup)) ? appIn(backup) : null, stranded: backup };
}

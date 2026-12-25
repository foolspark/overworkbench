// 外部 CLI 子行程的管理：設定頁背後代跑 claude 的唯讀查詢（plugin list、auth status、模型清單）與 remote.js 的 tailscale 指令。
// CLI 卡住時不讓它們一直佔著瀏覽器連線、也不在 App 結束後留下孤兒行程。claude 的安裝、更新這類會改東西的不走這裡（照舊 account.run）。
// - spawnTracked：POSIX 上子行程自成一個 process group（wrapper 腳本、claude.cmd、/usr/local/bin/tailscale 這種 sh 包裝衍生的行程同組），
//   killTree 整組終止；Windows 用 taskkill /T。還沒結束的預設都記著，伺服器 shutdown／行程 exit 時 killAll 收掉；
//   track:false 不進 killAll（tailscale：收尾歸 remoteCtl.down()，理由見 docs/AI/remote.md）。
// - createFlights：同一個查詢進行中共用一份（single-flight）；帶 signal 的呼叫者全部取消了才中止底下那份，沒帶 signal 的（背景工作）一直算在內。
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';

// 唯讀查詢的逾時：這些都只讀本機設定，正常幾秒內回來；20 秒給慢機器冷啟動留約 5 倍餘裕，
// 又不讓卡住的 CLI 把一條瀏覽器連線佔到 45～120 秒。CC_CLI_TIMEOUT_MS 只給測試用（每次呼叫才讀）。
export const queryTimeout = () => Number(process.env.CC_CLI_TIMEOUT_MS) || 20000;

const unclosed = new Set(); // 還沒 close 的子行程：killTree 只對它們送 kill(-pid)，close 之後 pid 可能已被重用
const tracked = new Set(); // 其中要由 killAll 收掉的（track 沒關的）
let exitHooked = false;

export function killTree(child, { sync = false } = {}) {
  if (!child || !child.pid || !unclosed.has(child)) return;
  if (process.platform === 'win32') {
    const args = ['/pid', String(child.pid), '/T', '/F'];
    try { if (sync) spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout: 3000 }); else spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch { /* */ }
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* */ } }
}

// 收掉還在跑的查詢。sync（行程 exit 時）：Windows 用一次 taskkill 帶全部 pid，不逐一等
export function killAll({ sync = false } = {}) {
  const list = [...tracked];
  if (sync && process.platform === 'win32') {
    if (list.length) try { spawnSync('taskkill', [...list.flatMap((c) => ['/pid', String(c.pid)]), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 }); } catch { /* */ }
    return;
  }
  for (const c of list) killTree(c, { sync });
}
export const liveCount = () => tracked.size; // killAll 會收的還有幾個

// 參數同 child_process.spawn（stdio 預設 pipe）；另收 track（預設 true，false＝不進 killAll）。回 child（spawn 失敗照樣 throw）。
export function spawnTracked(bin, args, { track = true, ...opts } = {}) {
  const child = spawn(bin, args, { cwd: os.tmpdir(), windowsHide: true, ...opts, detached: process.platform !== 'win32' });
  if (child.pid) {
    unclosed.add(child);
    if (track) tracked.add(child);
    const gone = () => { unclosed.delete(child); tracked.delete(child); };
    child.on('close', gone);
    child.on('error', gone);
    if (track && !exitHooked) { exitHooked = true; process.once('exit', () => killAll({ sync: true })); }
  }
  return child;
}

// 兩種回傳形狀共用的執行核心：回 { how, code, out, err, e }（未 trim），how＝spawn｜error｜close｜timeout｜abort。
// stdin 為 null＝不接（ignore），字串＝pipe 寫入後關上。逾時／取消時整組終止、放掉 pipe 與事件迴圈，
// 立刻回已收到的輸出（不等 close：衍生的行程握著 pipe 時 close 不會來）。
// verbatim：Windows 的 windowsVerbatimArguments（.cmd 經 cmd.exe /s /c 轉交時，呼叫端自己加好引號）；沒給＝不帶這個選項（與改動前相同）
function runChild(bin, args, { env, stdin, timeout, cwd, signal, track, verbatim }) {
  return new Promise((resolve) => {
    let child;
    try { child = spawnTracked(bin, args, { cwd: cwd || os.tmpdir(), env: env || process.env, track, stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...(verbatim ? { windowsVerbatimArguments: true } : {}) }); }
    catch (e) { return resolve({ how: 'spawn', code: -1, out: '', err: '', e }); }
    let out = '', err = '', done = false;
    const finish = (how, extra) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve({ how, out, err, ...extra }); };
    const stop = (how) => {
      killTree(child);
      for (const s of [child.stdout, child.stderr]) { try { s.destroy(); } catch { /* */ } }
      try { child.unref(); } catch { /* */ }
      finish(how, { code: -1 });
    };
    const onAbort = () => stop('abort');
    const timer = setTimeout(() => stop('timeout'), timeout);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish('error', { code: -1, e }));
    child.on('close', (code) => finish('close', { code }));
    if (child.stdin) {
      child.stdin.on('error', () => {}); // 子行程先結束時寫 stdin 會 EPIPE
      child.stdin.end(stdin);
    }
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  });
}
const errText = (e) => String(e?.message || e);

// 執行到結束：回 { code, out, err }（out／err 已 trim），逾時 err＝'逾時'、取消 err＝'已取消' 且 aborted:true，
// 兩者都整組終止、立刻回已收到的輸出（不等 close：衍生的行程握著 pipe 時 close 不會來）。
// 回傳形狀與 account.run 相同（plugins.js 的 JSON 解析共用）
export async function runTracked(bin, args, { env, stdin, timeout = 30000, cwd, signal, verbatim } = {}) {
  const r = await runChild(bin, args, { env, stdin: stdin || '', timeout, cwd, signal, track: true, verbatim });
  switch (r.how) {
    case 'spawn': case 'error': return { code: -1, out: r.out, err: errText(r.e) };
    case 'timeout': return { code: -1, out: r.out, err: r.err || '逾時' };
    case 'abort': return { code: -1, out: r.out, err: '已取消', aborted: true };
    default: return { code: r.code, out: r.out.trim(), err: r.err.trim() };
  }
}

// 執行到結束（remote.js 的 tailscale 指令用）：回 { code, out, err, timedOut?, aborted?, notFound? }，out／err 一律 trim，
// 逾時／取消時 err 是已收到的 stderr；被訊號終止的 code 是 -1。stdin 不接、cwd 固定暫存資料夾。逾時、取消同樣整組終止、不等 close 就回。
export async function runTree(bin, args, { timeout = 8000, signal = null, env = process.env, track = true, verbatim } = {}) {
  const r = await runChild(bin, args, { env, stdin: null, timeout, signal, track, verbatim });
  const base = { out: r.out.trim(), err: r.err.trim() };
  switch (r.how) {
    case 'spawn': case 'error': return { ...base, code: -1, err: errText(r.e), notFound: r.e?.code === 'ENOENT' };
    case 'timeout': return { ...base, code: -1, timedOut: true };
    case 'abort': return { ...base, code: -1, aborted: true };
    default: return { ...base, code: r.code === null ? -1 : r.code };
  }
}

export const abortedError = () => Object.assign(new Error('已取消'), { code: 'ABORTED' });

// get(key, fn, { signal, ttl, keep })：fn(signal) 只在沒有同 key 的進行中／未過期結果時才跑。
// 呼叫者的 signal 取消＝這個呼叫者 reject ABORTED；最後一個帶 signal 的也取消（且沒有不帶 signal 的）＝中止 fn 的 signal、移出表。
// 成功且 keep(v) 為真時留 ttl 毫秒（從完成起算）；失敗、取消、keep 為假的立即移出。drop() 讓之後的呼叫重跑（進行中的照常跑完）。
export function createFlights() {
  const map = new Map();
  const drop = (key) => { if (key === undefined) map.clear(); else map.delete(key); };
  function get(key, fn, { signal, ttl = 0, keep = () => true } = {}) {
    if (signal?.aborted) return Promise.reject(abortedError()); // 已取消的請求不開新的子行程
    let f = map.get(key);
    if (f && f.done && Date.now() - f.at >= f.ttl) { map.delete(key); f = null; }
    if (!f) {
      const ac = new AbortController();
      const me = f = { ac, ttl, done: false, at: 0, waiters: 0, pinned: false };
      f.p = Promise.resolve().then(() => fn(ac.signal)).then((v) => {
        if (map.get(key) === me) { if (!ac.signal.aborted && ttl > 0 && keep(v)) { me.done = true; me.at = Date.now(); } else map.delete(key); }
        return v;
      }, (e) => { if (map.get(key) === me) map.delete(key); throw e; });
      f.p.catch(() => {}); // 所有呼叫者都取消時沒人接 reject
      map.set(key, f);
    }
    if (f.done) return f.p;
    if (!signal) { f.pinned = true; return f.p; }
    const flight = f;
    flight.waiters++;
    return new Promise((resolve, reject) => {
      let left = false; // 這個呼叫者已離開（取消或 flight 結束），只扣一次
      const leave = () => { if (left) return false; left = true; flight.waiters--; signal.removeEventListener('abort', onAbort); return true; };
      const onAbort = () => {
        if (!leave()) return;
        if (flight.waiters <= 0 && !flight.pinned && !flight.done) { if (map.get(key) === flight) map.delete(key); flight.ac.abort(); }
        reject(abortedError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      flight.p.then((v) => { if (leave()) resolve(v); }, (e) => { if (leave()) reject(e); });
    });
  }
  return { get, drop, size: () => map.size };
}

// express 的回應在送出前就被關掉（瀏覽器 abort、分頁關掉）時 abort 的 signal
export function abortOnClose(res) {
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  return ac.signal;
}

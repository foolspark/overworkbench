// 補齊 GUI app 的 PATH（與 agent 無關的共用工具；core/claude.js 照舊 re-export）。
// macOS／Linux 從 Finder／Dock 啟動的 GUI app 只有精簡 PATH（/usr/bin:/bin:/usr/sbin:/sbin），找不到 ~/.local/bin 的 claude。
// 向 login shell 要完整 PATH 併進 process.env.PATH（claude 開的子行程也靠它找 node／git 等），再補常見安裝位置。
// 非同步（#97）：login shell 要 1～5 秒，同步跑會擋住整個伺服器。伺服器啟動時就開跑，要 spawn／找指令的地方先 await ensureShellPath()。
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const SEP = ':'; // 只在 macOS／Linux 跑（win32 一開始就返回），login shell 的 PATH 一律用 :（測試在 Windows 注入 platform:'darwin' 時也對）
const PROBE = ['-ilc', 'printf "__CCPATH__%s__CCPATH__" "$PATH"'];
const TIMEOUT_MS = 5000;   // 呼叫端最多等這麼久
const KILL_MS = 15000;     // login shell 最多跑這麼久（等不到的先走，晚到的結果照樣補上）

const split = (s) => String(s || '').split(SEP).filter(Boolean);
const merge = (base, extra) => {
  const out = split(base), have = new Set(out);
  for (const d of extra) if (d && !have.has(d)) { have.add(d); out.push(d); }
  return out.join(SEP);
};

// 預設執行器：spawn login shell，stdin 關掉（-i 可能等輸入）、stderr 丟掉；回 stdout。
// 自成一個行程群組（detached，也不碰啟動它的終端機）：killMs 到了或 stop() 時整組 SIGKILL（interactive shell 會忽略 SIGTERM，
// rc 檔起的子行程會佔著 stdout）。shell 結束後 stdout 若被留下的子行程佔著，最多再等 200ms 就用已收到的內容
function defaultRun(sh, args, { killMs }) {
  let child = null;
  const killTree = () => { const c = child; if (!c) return; try { process.kill(-c.pid, 'SIGKILL'); } catch { try { c.kill('SIGKILL'); } catch { /* */ } } };
  const p = new Promise((resolve, reject) => {
    let out = '', drain = null;
    try { child = spawn(sh, args, { stdio: ['ignore', 'pipe', 'ignore'], detached: true }); } catch (e) { return reject(e); }
    const timer = setTimeout(killTree, killMs);
    const finish = () => { clearTimeout(timer); clearTimeout(drain); const c = child; child = null; try { c?.stdout.destroy(); } catch { /* */ } resolve(out); };
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', (e) => { clearTimeout(timer); child = null; reject(e); });
    child.on('exit', () => { drain = setTimeout(finish, 200); });
    child.on('close', finish);
  });
  p.stop = killTree;
  return p;
}

/**
 * 可注入（測試用）：env（預設 process.env，PATH 寫回這裡）、run(sh, args, { killMs }) → Promise<stdout>、timeoutMs、killMs、log。
 * ensure()：第一次呼叫開跑、之後回同一個 promise；永不 reject，最多等 timeoutMs（逾時用現有 PATH 繼續、記 log；shell 在 killMs 內晚到的結果照樣補上）。
 * 還沒回來時 PATH 已先補上固定清單（給等不了的同步呼叫端），回來後依「原 PATH → login shell → 固定清單」重排，與舊的同步版結果相同。
 * settled()：PATH 已定案（login shell 回來、失敗或被收掉；逾時放棄等待不算）——同步呼叫端只在這之後快取結果。
 * stop()：收掉還在跑的 login shell（伺服器 shutdown）。
 */
export function createShellPath({ env = process.env, platform = process.platform, homedir = os.homedir, run = defaultRun, timeoutMs = TIMEOUT_MS, killMs = KILL_MS, log = (m) => console.warn(m) } = {}) {
  let promise = null, settled = platform === 'win32', job = null;
  function ensure() {
    if (promise) return promise;
    if (platform === 'win32') return (promise = Promise.resolve());
    const h = homedir();
    const fixed = [path.join(h, '.local', 'bin'), path.join(h, '.claude', 'local'), path.join(h, '.bun', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
    const base = env.PATH || '';
    const provisional = merge(base, fixed);
    env.PATH = provisional;
    if (env.CC_NO_SHELL_PATH) { settled = true; return (promise = Promise.resolve()); }
    const apply = (out) => {
      const m = /__CCPATH__(.*)__CCPATH__/s.exec(String(out || '')); // 用標記包住輸出：rc 檔若印了東西才不會混進 PATH
      if (!m) return;
      const shellDirs = split(m[1]);
      env.PATH = env.PATH === provisional ? merge(base, [...shellDirs, ...fixed]) : merge(env.PATH, shellDirs);
    };
    try { job = run(env.SHELL || '/bin/zsh', PROBE, { killMs }); } catch (e) { job = Promise.reject(e); }
    const result = Promise.resolve(job).then(apply, () => { /* 拿不到就靠固定清單 */ }).finally(() => { job = null; settled = true; });
    let timer;
    const cap = new Promise((resolve) => { timer = setTimeout(() => { log(`[cc] login shell 補 PATH 逾時（${timeoutMs}ms），先用現有 PATH 繼續`); resolve(); }, timeoutMs); });
    promise = Promise.race([result.then(() => clearTimeout(timer)), cap]);
    return promise;
  }
  return { ensure, settled: () => settled, stop: () => { job?.stop?.(); } };
}

const shared = createShellPath();
/** 補 PATH（非同步、行程內只跑一次）；要 spawn 或找指令前 await 它。 */
export const ensureShellPath = () => shared.ensure();
/** PATH 已定案（同步呼叫端用來決定結果能不能快取；逾時放棄等待時仍是 false）。 */
export const shellPathSettled = () => shared.settled();
/** 收掉還在跑的 login shell（伺服器 shutdown 用）。 */
export const stopShellPath = () => shared.stop();

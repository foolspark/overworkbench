// 外部 agent 指令的偵測（spec T-002 R8、AC1.3、AC1.4）：找哪一支、版本夠不夠、PATH 上還有哪些同名指令。
// 只有宣告了 requires 的 adapter 才查（claude 沒有：它找指令的規則照舊在 agents/claude/launch.js，不多跑任何東西）。
// 例外（#117，R13／D19）：claude 這類「沒有 requires、有 binReady」的 adapter 只經 probe()／peek()／locate() 認得——
// 首次啟動偵測與設定頁的 Claude 列用；check() 與 launchable 對它照舊直接算可用（launch 不變、既有使用者不多跑 claude --version）。
// 一律 execFile（argv、帶逾時、stdin 關掉），不經 shell 字串。結果依「env／設定的路徑」快取；手動重新檢查才重跑。
// 形狀與呼叫端見 docs/AI/agents.md「指令偵測與「開哪個 agent」」；claude 的 probe 見 docs/AI/agents-enable.md「露出開關、首次啟動偵測、安裝檔」。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureShellPath } from '../shellpath.js';
import { isNodeScript } from './runchild.js';

const EXEC_TIMEOUT_MS = 5000;
// claude 的覆寫變數（與 agents/claude/launch.js 的 claudeBin／claudeBinReady 同一個）：只用來標來源與當快取 key，找指令一律經 adapter 的 binReady()
const CLAUDE_ENV = 'CC_CLAUDE_BIN';
const isAbs = (p) => typeof p === 'string' && (path.posix.isAbsolute(p) || path.win32.isAbsolute(p));
/** 沒有 requires、有 binReady 的 adapter（claude）：只經 probe／peek／locate 認得（首次偵測、設定頁的 Claude 列、/api/agents/detect）。 */
export const probesBin = (ad) => !!ad && !ad.requires && typeof ad.binReady === 'function';

/** `codex --version` 之類的輸出 → 'x.y.z'（取第一組三段數字）；讀不到回 null。 */
export function parseVersion(out) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(out || ''));
  return m ? `${+m[1]}.${+m[2]}.${+m[3]}` : null;
}
/** 三段數字比大小：a<b → 負、相等 → 0、a>b → 正。 */
export function compareVersion(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}

// 預設的執行器：execFile、逾時、關 stdin（有些 CLI 會等輸入）；失敗時 reject（含逾時）
function defaultExec(file, args) {
  return new Promise((resolve, reject) => {
    const cp = execFile(file, args, { timeout: EXEC_TIMEOUT_MS, windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) { err.stdout = stdout; err.stderr = stderr; reject(err); } else resolve(String(stdout || '') + String(stderr || ''));
    });
    try { cp.stdin?.end(); } catch { /* */ }
  });
}
// Windows 的 npm shim（.cmd／.bat）不能直接 execFile（Node 會拒絕）：交給 cmd.exe，路徑仍是獨立的 argv 一項
// cmd.exe 會把 /c 後面重新當命令列解析：路徑含 cmd 的特殊字元就不執行（寧可報「無法執行」，也不讓路徑被當成指令）
export const CMD_META = /[&|<>^%!"()]/;
// .js／.cjs／.mjs（測試的假 CLI）用目前的 node 跑：Windows 不能直接 execFile 腳本（EFTYPE），同 runner 的作法
const runVersion = (exec, bin, platform) => {
  if (isNodeScript(bin)) return exec(process.execPath, [bin, '--version']);
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(bin)) return exec(bin, ['--version']);
  if (CMD_META.test(bin)) return Promise.reject(Object.assign(new Error('路徑含 cmd 特殊字元，不執行'), { code: '路徑含特殊字元' }));
  return exec(process.env.ComSpec || 'cmd.exe', ['/d', '/c', bin, '--version']);
};

// PATH 上所有同名指令（which -a／where），依 PATH 順序、以 realpath 去重；找不到回 []
async function defaultWhich(cmd, { exec, platform }) {
  await ensureShellPath();
  let out = '';
  try { out = await exec(platform === 'win32' ? 'where' : 'which', platform === 'win32' ? [cmd] : ['-a', cmd]); }
  catch (e) { out = e && e.stdout ? String(e.stdout) : ''; } // which 找不到時結束碼非 0
  let list = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (platform === 'win32') list = list.filter((p) => /\.(exe|cmd|bat|com)$/i.test(p)); // where 也會列出 .ps1 與無副檔名的 sh shim
  return list;
}
const dedupe = (list, real) => {
  const seen = new Set(), out = [];
  for (const p of list) { let k = p; try { k = real(p); } catch { /* 讀不到就用原路徑 */ } if (!seen.has(k)) { seen.add(k); out.push(p); } }
  return out;
};

/**
 * 偵測器（可注入，測試用）：exec(file, args) → Promise<輸出字串>；which(cmd) → Promise<路徑[]>；exists／real：fs。
 * env：讀 adapter.requires.env（例 CC_CODEX_BIN）。
 */
export function createDetector({ exec = defaultExec, which, exists = fs.existsSync, real = fs.realpathSync, env = process.env, platform = process.platform, now = Date.now } = {}) {
  const findAll = which || ((cmd) => defaultWhich(cmd, { exec, platform }));
  const cache = new Map(); // agent id → { key, promise }
  const keyOf = (req, settingBin) => JSON.stringify([env[req.env] || '', settingBin || '']);

  async function versionOf(bin) {
    try { const v = parseVersion(await runVersion(exec, bin, platform)); return v ? { version: v } : { version: null, error: '讀不到版本號' }; }
    catch (e) { return { version: null, error: e && e.killed ? '執行逾時' : String((e && (e.code || e.message)) || e) }; }
  }

  async function run(ad, settingBin) {
    const req = ad.requires, name = req.cmd, label = ad.label || ad.id;
    const envBin = env[req.env] || '';
    // 來源優先序：CC_<ID>_BIN > settings.agents[id].bin > PATH 上第一支。設了 env 就不掃 PATH（測試與自檢靠它保證不碰真的指令）
    const explicit = envBin ? { path: envBin, source: 'env' } : settingBin ? { path: settingBin, source: 'setting' } : null;
    const onPath = envBin ? [] : dedupe(await findAll(name), real);
    const paths = dedupe([...(explicit ? [explicit.path] : []), ...onPath], real);
    const candidates = [];
    // onPath：這一支是不是 PATH 上找到的（設定的路徑不在 PATH 上＝自訂路徑；設定頁據此決定「進階」要不要展開，#120 AC12.3）
    const realOr = (p) => { try { return real(p); } catch { return p; } };
    const onPathSet = new Set(onPath.map(realOr));
    const isOnPath = (p) => onPathSet.has(realOr(p));
    for (const p of paths) {
      if (!exists(p)) { candidates.push({ path: p, version: null, ok: false, missing: true, error: '檔案不存在', onPath: isOnPath(p) }); continue; }
      const v = await versionOf(p);
      candidates.push({ path: p, version: v.version, ok: !!v.version && compareVersion(v.version, req.minVersion) >= 0, ...(v.error ? { error: v.error } : {}), onPath: isOnPath(p) });
    }
    const chosenPath = explicit ? explicit.path : onPath[0] || null;
    const chosen = chosenPath ? candidates.find((c) => c.path === chosenPath) : null;
    const source = explicit ? explicit.source : chosen ? 'path' : null;
    const others = candidates.filter((c) => c !== chosen);
    const r = { agent: ad.id, cmd: name, min: req.minVersion, source, bin: chosen ? chosen.path : null, version: chosen ? chosen.version : null, candidates, checkedAt: now() };
    const where = source === 'env' ? `環境變數 ${req.env} ` : '設定';
    if (!chosen) r.reason = 'missing';
    else if (chosen.missing) r.reason = 'missing';
    else if (!chosen.version) r.reason = 'broken';
    else if (!chosen.ok) r.reason = 'old';
    else r.reason = 'ok';
    r.ok = r.reason === 'ok';
    const lines = [];
    if (r.reason === 'missing') lines.push(explicit ? `找不到 ${name} 指令：${where}指定的 ${explicit.path} 不存在。` : `找不到 ${name} 指令：PATH 上沒有 ${name}。請先安裝 ${label}（${req.minVersion} 以上），或到「設定 → Agent」指定指令路徑。`);
    else if (r.reason === 'broken') lines.push(`無法執行 ${name}（${chosen.path}）：${chosen.error || '讀不到版本號'}。`);
    else if (r.reason === 'old') lines.push(`${name} 版本太舊，請升級到 ${req.minVersion} 以上。目前版本 ${chosen.version}（${chosen.path}）。`);
    if (!r.ok && others.length) {
      lines.push(`PATH 上其他 ${name}：`);
      for (const c of others) lines.push(`  ${c.path}　${c.version || c.error || '版本不明'}${c.ok ? '（符合，可在「設定 → Agent」指定這一支）' : c.version ? '（太舊）' : ''}`);
    }
    r.message = lines.join('\n');
    r.hint = !r.ok && others.some((c) => c.ok) ? others.find((c) => c.ok).path : null; // 有合格的另一支：設定頁可以一鍵填入
    return r;
  }

  // 沒有 requires 的 adapter（claude）：bin＝adapter.binReady()（#109 的唯一來源：覆寫變數或 PATH 上的，PATH 補好才找）；
  // 找不到時 binReady 回裸字串 'claude'（不是絕對路徑）＝沒有。不設最低版本：--version 讀得到版本號就算可用（R13）
  const binKey = () => JSON.stringify([env[CLAUDE_ENV] || '']);
  const binPath = async (ad) => { let b = null; try { b = await ad.binReady(); } catch { /* */ } return isAbs(b) && exists(b) ? b : null; };
  async function runBin(ad) {
    const label = ad.label || ad.id, name = ad.id, envBin = env[CLAUDE_ENV] || '';
    const bin = await binPath(ad);
    const r = { agent: ad.id, cmd: name, min: null, source: envBin ? 'env' : bin ? 'path' : null, bin, version: null, candidates: [], checkedAt: now() };
    if (!bin) r.reason = 'missing';
    else {
      const v = await versionOf(bin);
      r.version = v.version;
      r.candidates.push({ path: bin, version: v.version, ok: !!v.version, ...(v.error ? { error: v.error } : {}) });
      r.reason = v.version ? 'ok' : 'broken';
      if (v.error) r.error = v.error;
    }
    r.ok = r.reason === 'ok';
    r.message = r.reason === 'missing' ? (envBin ? `找不到 ${name} 指令：環境變數 ${CLAUDE_ENV} 指定的 ${envBin} 不存在。` : `找不到 ${name} 指令：PATH 上沒有 ${name}。請先安裝 ${label}。`)
      : r.reason === 'broken' ? `無法執行 ${name}（${bin}）：${r.error || '讀不到版本號'}。` : '';
    r.hint = null;
    return r;
  }
  const cached = (ad, key, run, refresh) => {
    const hit = cache.get(ad.id);
    if (hit && hit.key === key && !refresh) return hit.promise;
    const promise = run();
    cache.set(ad.id, { key, promise });
    promise.catch(() => { if (cache.get(ad.id)?.promise === promise) cache.delete(ad.id); });
    return promise;
  };
  const checkReq = (ad, settingBin, refresh) => {
    if (!ad || !ad.requires) return Promise.resolve({ agent: ad && ad.id, ok: true, reason: 'ok', bin: null });
    return cached(ad, keyOf(ad.requires, settingBin), () => run(ad, settingBin), refresh);
  };

  return {
    /** 版本檢查（會執行指令的 --version）。沒有 requires 的 adapter 直接算可用。快取：同一組 env／設定路徑只查一次，refresh 才重跑。 */
    check(ad, { settingBin = '', refresh = false } = {}) {
      return checkReq(ad, settingBin, refresh);
    },
    /**
     * 「本機有沒有這個 agent」（首次啟動偵測、設定頁的重新檢查用）：有 requires 的同 check()；claude（binReady）找到指令後跑 --version；
     * 兩者都沒有的 adapter 直接算可用。結果一樣快取，refresh 才重跑。
     */
    probe(ad, { settingBin = '', refresh = false } = {}) {
      if (!probesBin(ad)) return checkReq(ad, settingBin, refresh);
      return cached(ad, binKey(), () => runBin(ad), refresh);
    },
    /** 已查過（而且路徑設定沒變）就回結果，否則 null；不執行任何指令。 */
    async peek(ad, { settingBin = '' } = {}) {
      const hit = ad && (ad.requires || probesBin(ad)) && cache.get(ad.id);
      if (!hit || hit.key !== (ad.requires ? keyOf(ad.requires, settingBin) : binKey())) return null;
      try { return await hit.promise; } catch { return null; }
    },
    /** 只列路徑、不執行該指令（agent 還沒啟用時設定頁用來提示「本機有這個指令」）。 */
    async locate(ad) {
      if (probesBin(ad)) { const b = await binPath(ad); return b ? [b] : []; } // claude：binReady 只跑 which／where，不執行 claude
      if (!ad || !ad.requires) return [];
      const envBin = env[ad.requires.env];
      if (envBin) return exists(envBin) ? [envBin] : [];
      try { return dedupe(await findAll(ad.requires.cmd), real); } catch { return []; }
    },
  };
}

// 行程內共用的一份（server 與路由用）；測試用 createDetector 注入假的 exec／which
export const detector = createDetector();

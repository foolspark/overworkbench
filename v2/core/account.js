// 帳號頁後端：登入狀態、長效 token 寫入/移除、外部終端申請。
// token 原文只經 stdout/env 傳遞、不放命令列；回前端一律用 tokenInfo() 遮罩。PowerShell 指令維持純 ASCII（PS 5.1 會把中文解壞）。
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import * as agents from './agents/index.js';
import { runTracked, createFlights, queryTimeout } from './cliquery.js';
import { winTerminalArgs, macTerminalArgs } from './reveal.js';
import { maskSecrets } from './agents/auth.js';
const claudeAdapter = () => agents.get('claude'); // claude 專屬功能：指令路徑從 claude adapter 拿
// 要 spawn claude 的先等 PATH（#109）。env 是呼叫端在等之前用 envFor 複製的 process.env：PATH 換成補好之後的
// （envFor 不設 PATH；Windows 不補 PATH、鍵名也不是 PATH，原樣不動）
async function binAndEnv(env) {
  const bin = await claudeAdapter().binReady();
  return { bin, env: env && typeof env.PATH === 'string' && env.PATH !== process.env.PATH ? { ...env, PATH: process.env.PATH } : env };
}

export const TOKEN_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';
// 會影響「新對話用哪種憑證」的環境變數；優先序 ANTHROPIC_AUTH_TOKEN > ANTHROPIC_API_KEY > CLAUDE_CODE_OAUTH_TOKEN > /login
export const AUTH_VARS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', TOKEN_VAR]; // ＝claude adapter 的 auth.vars（agent-auth.test.js 守）
export const TOKEN_RE = /^sk-ant-oat01-[A-Za-z0-9_\-]{20,}$/;

export function run(bin, args, { env, stdin, timeout = 30000, cwd } = {}) {
  return new Promise((resolve) => {
    let child; try { child = spawn(bin, args, { cwd: cwd || os.tmpdir(), windowsHide: true, env: env || process.env }); }
    catch (e) { return resolve({ code: -1, out: '', err: String(e?.message || e) }); }
    let out = '', err = '', done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { try { child.kill(); } catch { /* */ } finish({ code: -1, out, err: err || '逾時' }); }, timeout);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish({ code: -1, out, err: String(e?.message || e) }));
    child.on('close', (code) => finish({ code, out: out.trim(), err: err.trim() }));
    child.stdin.end(stdin || '');
  });
}
const ps = (script, opts) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], opts);

const REG_KEYS = { User: 'HKCU\\Environment', Machine: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment' };
// names：要看哪些變數（預設 claude 的 AUTH_VARS；codex／gemini 的帳號區傳自己的 auth.vars，#122）
export function parseRegQuery(out, names = AUTH_VARS) {
  const h = {};
  for (const ln of String(out || '').split(/\r?\n/)) {
    const m = ln.match(/^\s+(\S+)\s+REG_\w+(?:\s{4}(.*))?$/);
    if (m && names.includes(m[1])) h[m[1]] = m[2] || null;
  }
  return h;
}

// 讀登錄檔最新值：process.env 是啟動當下的快照，設定後不會更新。
// Windows 先用 reg.exe（約 50ms；PowerShell 冷啟動約 350ms，帳號頁每次開都要等），失敗才退回 PowerShell。
export async function readEnvScopes(vars = AUTH_VARS) {
  const list = vars.filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)); // 拼進 PowerShell 字串：只收變數名的字元
  if (process.platform === 'win32') {
    const [u, m] = await Promise.all([run('reg', ['query', REG_KEYS.User]), run('reg', ['query', REG_KEYS.Machine])]);
    if (u.code === 0 && m.code === 0) return { User: parseRegQuery(u.out, list), Machine: parseRegQuery(m.out, list) };
  }
  const names = list.map((n) => `'${n}'`).join(',');
  const r = await ps(`$o=@{}; foreach($s in 'User','Machine'){ $h=@{}; foreach($k in @(${names})){ $h[$k]=[Environment]::GetEnvironmentVariable($k,$s) }; $o[$s]=$h }; $o | ConvertTo-Json -Compress`);
  try { const j = JSON.parse(r.out); return { User: j.User || {}, Machine: j.Machine || {} }; }
  catch { return { User: {}, Machine: {}, error: r.err || 'PowerShell 讀取失敗' }; }
}
// value 為空＝刪除。值經 env 傳入，不出現在命令列（工作管理員看得到命令列）。
export async function setUserEnv(name, value, { allowed = AUTH_VARS } = {}) {
  if (!allowed.includes(name)) throw new Error('不允許的變數名稱');
  const r = await ps("[Environment]::SetEnvironmentVariable($env:CC_K, $env:CC_V, 'User')", { env: { ...process.env, CC_K: name, CC_V: value || '' }, timeout: 30000 });
  if (r.code !== 0) throw new Error(r.err || '寫入使用者環境變數失敗');
}

export function tokenInfo(v) {
  if (!v) return { set: false };
  const t = v.trim();
  return { set: true, len: v.length, prefixOk: t.startsWith('sk-ant-oat01-'), ws: v !== t, tail: t.slice(-4) };
}
const fresh = (scopes, k) => scopes.User[k] || scopes.Machine[k] || scopes.Process?.[k] || '';

// 'effective' = 現在新開的 claude 會用到的組合（登錄檔最新值）；'login' = 拿掉所有 env 憑證，只看 /login 存的那份。
export function envFor(mode, scopes, override) {
  const env = { ...process.env };
  for (const k of AUTH_VARS) delete env[k];
  if (mode === 'effective') for (const k of AUTH_VARS) { const v = fresh(scopes, k); if (v) env[k] = v; }
  if (override) Object.assign(env, override);
  return env;
}

// 同一組憑證的查詢進行中就共用（帳號頁重開、兩個前端同時開）；不快取結果：登入狀態可能在外部終端剛改過。
// key 是憑證值的雜湊（不把 token 原文留在記憶體的表裡）
const authFlights = createFlights();
const authKey = (env) => crypto.createHash('sha256').update(JSON.stringify([...AUTH_VARS, 'CLAUDE_CONFIG_DIR'].map((k) => env[k] || ''))).digest('hex');
export function authStatus(env, { signal } = {}) {
  return authFlights.get(authKey(env), (sig) => authStatusNow(env, sig), { signal });
}
async function authStatusNow(env, signal) {
  // 唯讀查詢走 runTracked（整組終止、可取消、App 結束時收掉）；其他（token 實測、登錄檔、安裝插件）照舊用 run
  const r = await binAndEnv(env);
  if (signal.aborted) return { loggedIn: false, error: '已取消' }; // 等 PATH 的期間沒人在等了：不 spawn（呼叫端都已收到 ABORTED）
  const bin = r.bin, opts = { env: r.env, signal, timeout: queryTimeout() };
  const [j, t] = await Promise.all([runTracked(bin, ['auth', 'status', '--json'], opts), runTracked(bin, ['auth', 'status', '--text'], opts)]);
  let o = {}; try { o = JSON.parse(j.out); } catch { return { loggedIn: false, error: j.err || j.out || '無法解析 claude auth status' }; }
  const kv = {}; for (const ln of (t.out || '').split(/\r?\n/)) { const m = ln.match(/^([^:]+):\s*(.+)$/); if (m) kv[m[1].trim()] = m[2].trim(); }
  return { loggedIn: !!o.loggedIn, authMethod: o.authMethod || 'none', apiProvider: o.apiProvider || '', method: kv['Login method'] || kv['Auth token'] || kv['API key'] || '', org: kv['Organization'] || '', email: kv['Email'] || '' };
}

// auth status 只檢查憑證「有沒有」，要實際送一則請求才知道能不能用。
// plan（選用）：這次注入的金鑰（authEnv 的計畫）——先遮再截，金鑰不會因為剛好被截在 300 字處而漏出半截
export async function testRequest(env, { plan = null } = {}) {
  const { bin, env: e } = await binAndEnv(env);
  const r = await run(bin, ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--model', 'haiku'], { env: e, stdin: 'Reply with exactly: OK', timeout: 90000 });
  let j = null; try { j = JSON.parse(r.out); } catch { /* */ }
  if (j && !j.is_error) return { ok: true, reply: maskSecrets(String(j.result || ''), plan).slice(0, 40) };
  return { ok: false, error: maskSecrets(String((j && j.result) || r.err || r.out || '失敗'), plan).slice(0, 300) };
}

export async function countClaudeProcs() {
  if (process.platform !== 'win32') return null;
  const r = await run('tasklist', ['/FI', 'IMAGENAME eq claude.exe', '/FO', 'CSV', '/NH']);
  return r.out.split(/\r?\n/).filter((l) => /^"claude\.exe"/i.test(l)).length;
}

// 外部終端跑 claude auth login／setup-token（T-002 D31、R17）。刻意不在 App 分頁裡跑：token 不會進任何 jsonl。
// unset：要先清掉的憑證變數——選定了登入方式才給（呼叫端傳 AUTH_VARS，AC13.7）；未指定＝[]，Windows 的 argv 與改動前逐字相同（D31「Windows 位元組不變」）。
// 拿掉變數一律拼進指令本身（外部終端不保證繼承 spawn 的 env），值不上命令列（這裡只有變數名）。
// - Windows：wt.exe -d <家> cmd /k [set "X=" & …] <claude> <子指令>（cmd /k 讓視窗在指令結束後留著，方便複製 token）；wt 不在退回 cmd /c start
// - macOS：osascript 叫 Terminal.app 開新視窗跑 cd <家> && [env -u X …] <claude> <子指令>（D31；之前 macOS 開不起來）
// - 其他平台：回 false（前端顯示指令讓使用者自己跑）
// run／platform：測試可注入假的 spawn 與平台
export async function openExternal(kind, { run: sp = spawn, platform = process.platform, unset = [] } = {}) {
  const sub = kind === 'login' ? ['auth', 'login', '--claudeai'] : ['setup-token'];
  if (platform === 'darwin') {
    // 測試與自檢（CC_HOME／CC_BOOT_TEST）不開真的 Terminal.app（同 keystore 的 fail-closed）：只有注入的 run 才走下去
    if (sp === spawn && (process.env.CC_HOME || process.env.CC_BOOT_TEST)) return false;
    const bin = await claudeAdapter().binReady();
    return new Promise((resolve) => {
      const opts = unset.length ? { stdio: 'ignore', env: envFor('login', { User: {}, Machine: {} }) } : { stdio: 'ignore' }; // 選定後 osascript 本身也不帶憑證變數
      let c; try { c = sp('osascript', macTerminalArgs(os.homedir(), [bin, ...sub], unset), opts); } catch { return resolve(false); }
      c.on('error', () => resolve(false));
      c.on('close', (code) => resolve(code === 0)); // 沒給「控制 Terminal」的權限時 osascript 回非 0
    });
  }
  if (platform !== 'win32') return false;
  // Windows 不補 PATH（shellpath 一開始就定案）：同步取指令、不等（#109）
  let wt, start, extra;
  if (!unset.length) { // 未指定：與改動前逐字相同
    const cmd = ['cmd', '/k', claudeAdapter().bin(), ...sub];
    wt = ['-d', os.homedir(), ...cmd]; start = ['/c', 'start', '', ...cmd]; extra = {};
  } else {
    wt = winTerminalArgs(os.homedir(), [claudeAdapter().bin(), ...sub], unset);
    if (!wt) return false;
    // 退路多一層 cmd /c：& 要寫成 ^&，否則外層 cmd 會先把它吃掉（新視窗只跑第一個 set）
    start = ['/c', 'start', '""', ...wt.slice(2).map((x) => (x === '&' ? '^&' : x))];
    extra = { env: envFor('login', { User: {}, Machine: {} }), windowsVerbatimArguments: true };
  }
  return new Promise((resolve) => {
    const fallback = () => {
      let c; try { c = sp(process.env.ComSpec || 'cmd.exe', start, { detached: true, stdio: 'ignore', cwd: os.homedir(), ...extra }); }
      catch { return resolve(false); }
      c.on('error', () => resolve(false)); // 連 cmd 都沒有是非同步 ENOENT，沒人聽會讓整個行程結束
      c.on('spawn', () => { c.unref(); resolve(true); });
    };
    let child; try { child = sp('wt.exe', wt, { detached: true, stdio: 'ignore', ...extra }); } catch { return fallback(); }
    child.on('error', fallback); // wt 不存在是非同步 ENOENT，try/catch 接不到
    child.on('spawn', () => { child.unref(); resolve(true); });
  });
}

// 登出（T-002 D31、AC12.11）：背景跑 claude auth logout，環境拿掉 AUTH_VARS（不帶任何金鑰）。實際行為（要不要確認、結束碼、對長效 token 的影響）待 Q16d
export async function logout({ signal } = {}) {
  const { bin, env } = await binAndEnv(envFor('login', { User: {}, Machine: {} }));
  const r = await runTracked(bin, ['auth', 'logout'], { env, signal, timeout: queryTimeout() });
  return r.code === 0 ? { ok: true } : { ok: false, error: r.aborted ? '已取消' : `claude auth logout 失敗（結束碼 ${r.code}）` };
}

// 「外部設定」看的環境（T-002 R16、D33）：Windows 讀登錄檔最新值（User／Machine），其他平台讀 process.env（記成 Process 層）
// names：要看哪些變數（預設 claude 的 AUTH_VARS；codex／gemini 傳自己的 auth.vars，#122）
export async function envScopes({ platform = process.platform, env = process.env, read = readEnvScopes, names = AUTH_VARS } = {}) {
  if (platform === 'win32') return { ...(await read(names)), Process: {} };
  const p = {}; for (const k of names) if (env[k]) p[k] = env[k];
  return { User: {}, Machine: {}, Process: p };
}

// 只看得到 session 進行中被登出的情況；啟動時就沒登入的不會寫進 jsonl。
export async function scanAuthErrors(days = 14) {
  const since = Date.now() - days * 86400000;
  const hits = [];
  const projects = agents.get('claude').home.projects; // claude 的家（#89）
  let folders = []; try { folders = await fsp.readdir(projects, { withFileTypes: true }); } catch { return hits; }
  for (const f of folders) {
    if (!f.isDirectory()) continue;
    const dir = path.join(projects, f.name);
    let files = []; try { files = await fsp.readdir(dir); } catch { continue; }
    for (const n of files) {
      if (!n.endsWith('.jsonl')) continue;
      const fp = path.join(dir, n);
      let st; try { st = await fsp.stat(fp); } catch { continue; }
      if (st.mtimeMs < since || st.size > 30 * 1024 * 1024) continue;
      let txt; try { txt = await fsp.readFile(fp, 'utf8'); } catch { continue; }
      if (!txt.includes('"authentication_failed"')) continue;
      for (const ln of txt.split('\n')) {
        if (!ln.includes('"authentication_failed"')) continue;
        let j; try { j = JSON.parse(ln); } catch { continue; }
        if (j.error !== 'authentication_failed' || !j.isApiErrorMessage) continue;
        const ts = Date.parse(j.timestamp || '');
        if (!(ts >= since)) continue;
        const c = j.message && Array.isArray(j.message.content) ? j.message.content.find((x) => x && x.type === 'text') : null;
        hits.push({ ts, sessionId: n.slice(0, -6), folder: f.name, cwd: j.cwd || '', text: String((c && c.text) || '').slice(0, 120) });
      }
    }
  }
  return hits.sort((a, b) => b.ts - a.ts).slice(0, 50);
}

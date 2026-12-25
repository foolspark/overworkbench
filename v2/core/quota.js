// 用量額度（插件 quota，#57）：讀本機 Claude Code 的登入 token，查 GET https://api.anthropic.com/api/oauth/usage（與 claude 的 /usage、
// 桌面版 Claude.app 同一個查詢；無官方文件），把回應解析成畫面用的資料（quota-map.js）。
// 安全：token 只留在記憶體（不寫檔、不進 log、不回前端、不放命令列）；只打 api.anthropic.com（CC_QUOTA_URL 只收本機位址，測試用）；
// 不碰 refreshToken；讀憑證失敗／被拒／逾時後不自動重試（macOS 讀 Keychain 可能跳「允許存取」視窗），只有手動重新整理才再讀。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseUsage, parseCodexLimits, parseCreds, tokenExpired, scrubRaw } from './quota-map.js';
import { isEnabled, needsEnabled } from './agents/gate.js';

export const PLUGIN_ID = 'quota';
// explicit 插件：只認明確的 true（pluginBase:'full' 不算開）；與 plugins.js 的 registry、前端 registry-map.js 的 switchOf 同一條規則
export const enabled = (se) => se?.plugins?.[PLUGIN_ID] === true;

export const DEFAULT_URL = 'https://api.anthropic.com/api/oauth/usage';
export const TTL = { ok: 60e3, fail: 20e3, timeout: 10e3 };
export const REREAD_GAP_MS = 60e3;   // 過期後因對話活動重讀憑證的最小間隔
const FETCH_TIMEOUT_MS = 10e3;
const CRED_TIMEOUT_MS = 30e3;        // Keychain 視窗等使用者按，給寬一點
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const SLOW_READ_MS = 1500;           // 讀憑證超過這麼久＝大概在等人按 Keychain 視窗：之後不自動重讀
// claude 的憑證優先序裡排在 /login 之前的環境變數（core/account.js 的 AUTH_VARS）。App 開的 claude 繼承 process.env，
// 有設就代表 claude 用的不是 /login 那份，Keychain 裡的可能是另一個帳號或空的 → 不查（長效 token 官方文件說只能打模型請求）
export const ENV_AUTH_VARS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];

// 測試用的 CC_QUOTA_URL 只接受本機位址：token 不可能被送到別的服務
export function endpoint(env = process.env) {
  const o = env.CC_QUOTA_URL;
  if (!o) return { url: DEFAULT_URL };
  let u; try { u = new URL(o); } catch { return { error: 'CC_QUOTA_URL 不是網址' }; }
  if (!/^https?:$/.test(u.protocol) || !LOOPBACK.has(u.hostname)) return { error: 'CC_QUOTA_URL 只接受本機位址（測試用）' };
  return { url: u.href };
}

// 憑證位置（官方文件 authentication「Credential management」＋ claude 2.1.325 的 Keychain service 規則）：
// macOS＝Keychain「Claude Code-credentials」（設了 CLAUDE_CONFIG_DIR 時多 -<sha256(目錄)[0:8]>），寫不進 Keychain 時 claude 退回 .credentials.json；
// Windows／Linux＝<設定目錄>/.credentials.json。設定目錄＝CLAUDE_CONFIG_DIR 或 ~/.claude（App 開的 claude 用的就是 process.env）。
// CC_QUOTA_CRED_BIN（假憑證指令，測試用）優先；CC_HOME（拋棄式家目錄）時只讀那裡的檔案，自檢絕不碰 Keychain。
export function credSource(env = process.env, platform = process.platform, home = os.homedir()) {
  const bin = env.CC_QUOTA_CRED_BIN;
  if (bin) return /\.(c|m)?js$/i.test(bin) ? { kind: 'cmd', bin: process.execPath, args: [bin] } : { kind: 'cmd', bin, args: [] };
  if (env.CC_HOME) return { kind: 'file', file: path.join(env.CC_HOME, '.credentials.json') };
  const dir = (env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')).normalize('NFC');
  const file = path.join(dir, '.credentials.json');
  if (platform !== 'darwin') return { kind: 'file', file };
  const suffix = env.CLAUDE_CONFIG_DIR ? '-' + createHash('sha256').update(dir).digest('hex').slice(0, 8) : '';
  const user = env.USER || safeUser();
  const account = /^[a-zA-Z0-9._-]+$/.test(user) ? user : 'claude-code-user';
  return { kind: 'keychain', bin: '/usr/bin/security', args: ['find-generic-password', '-a', account, '-w', '-s', `Claude Code-credentials${suffix}`], file };
}
function safeUser() { try { return os.userInfo().username; } catch { return 'claude-code-user'; } }

// 跑指令讀 stdout（execFile，不經 shell；token 只在 stdout，不在命令列）。
// security 的結束碼 44＝找不到項目；逾時＝timeout；其他非 0（使用者按拒絕等）＝denied
function runCred(bin, args, timeout) {
  return new Promise((resolve) => {
    // 以「目前的 node」跑假指令時，在 Electron 裡 execPath 是 Electron 本身：要它當 node 用（同 remote.js）
    const env = bin === process.execPath && process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
    execFile(bin, args, { timeout, env, windowsHide: true, maxBuffer: 1 << 20, encoding: 'utf8' }, (err, stdout) => {
      if (!err) return resolve({ out: stdout });
      if (err.killed || err.signal) return resolve({ fail: 'timeout' });
      if (err.code === 44) return resolve({ fail: 'none' });
      if (err.code === 'ENOENT') return resolve({ fail: 'error' });
      resolve({ fail: 'denied' });
    });
  });
}
async function readFile(file) {
  try { return { out: await fs.readFile(file, 'utf8') }; } catch (e) { return { fail: e?.code === 'ENOENT' ? 'none' : 'error' }; }
}

export async function readCredentials(src = credSource(), { timeoutMs = CRED_TIMEOUT_MS } = {}) {
  let r = src.kind === 'file' ? await readFile(src.file) : await runCred(src.bin, src.args, timeoutMs);
  if (src.kind === 'keychain' && r.fail === 'none') r = await readFile(src.file); // Keychain 沒有 → claude 寫不進 Keychain 時的退路檔
  return r.fail ? { ok: false, reason: r.fail } : parseCreds(r.out);
}

// 打 endpoint：不跟隨轉址（token 不會被帶去別處）；錯誤只回分類，不帶訊息
export async function fetchUsage(token, url, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200) { res.body?.cancel?.().catch(() => {}); return { status: res.status }; }
    let body = null; try { body = await res.json(); } catch { /* */ }
    return { status: 200, body };
  } catch (e) {
    return e?.name === 'TimeoutError' || e?.name === 'AbortError' ? { timeout: true } : { error: true };
  }
}

const HINT_EXPIRED = '登入憑證已過期（claude 沒在跑時常見），開一個對話後會自動更新';
const MESSAGES = {
  'no-credentials': '找不到 Claude Code 的登入資料。用 claude 的 /login 登入訂閱帳號後，按重新整理。',
  'not-subscription': '目前的登入不是 claude.ai 訂閱帳號（API key 沒有方案額度可查）。',
  denied: '沒有取得讀取登入資料的權限。要再試一次請按重新整理。',
  'cred-timeout': '讀取登入資料逾時。要再試一次請按重新整理。',
  'cred-error': '讀不到登入資料。要再試一次請按重新整理。',
  expired: HINT_EXPIRED,
  timeout: '查詢逾時，稍後會再試。',
  error: '查詢失敗，稍後會再試。',
};
const CRED_STATE = { none: 'no-credentials', 'not-subscription': 'not-subscription', denied: 'denied', timeout: 'cred-timeout' };

export function createQuota({ getSettings, codexLimits, readCreds, fetchUsage: fetchFn = fetchUsage, now = Date.now, env = process.env } = {}) {
  readCreds ||= () => readCredentials(credSource(env));
  let token = null, tokenExp = null, plan = null;
  let last = null;            // { data, raw, at }：最後一次成功
  let state = 'idle', message = '', checkedAt = 0;
  let nextAt = 0;             // 這之前直接回快取
  let latched = false;        // 讀憑證失敗：只有手動重新整理才再讀
  let waiting = false;        // 過期：等對話活動（poke）才再讀
  let lastCredAt = -Infinity;
  let slowRead = false;       // 上次讀憑證很慢：過期後不因對話活動自動重讀
  let inflight = null;
  let gen = 0;                // reset() 就換代：進行中的查詢回來時發現換代了，結果丟掉

  const clear = () => { gen++; slowRead = false; token = null; tokenExp = null; plan = null; last = null; state = 'idle'; message = ''; nextAt = 0; latched = false; waiting = false; lastCredAt = -Infinity; };
  const view = () => ({ ok: true, state, message, data: last ? last.data : null, fetchedAt: last ? last.at : null, checkedAt, manualOnly: latched });
  const settle = (s, { ttl = 0, latch = false, wait = false, msg } = {}) => {
    state = s; message = msg ?? MESSAGES[s] ?? ''; checkedAt = now();
    latched = latch; waiting = wait; nextAt = wait ? Infinity : checkedAt + ttl;
    return view();
  };
  const read = async () => {
    lastCredAt = now();
    const c = await readCreds();
    slowRead = now() - lastCredAt > SLOW_READ_MS;
    if (!c || !c.ok) { token = null; return { fail: CRED_STATE[c?.reason] || 'cred-error' }; }
    token = c.token; tokenExp = c.expiresAt ?? null; plan = c.plan ?? plan;
    return {};
  };

  async function refresh() {
    const ep = endpoint(env);
    if (ep.error) return settle('bad-endpoint', { latch: true, msg: ep.error });
    const envVar = ENV_AUTH_VARS.find((k) => env[k]);
    if (envVar) return settle('env-credentials', { latch: true, msg: `環境變數 ${envVar} 有設：claude 可能用它而不是 /login 的登入，額度可能屬於另一個帳號，所以不查。` });
    let reread = false;
    if (!token || tokenExpired(tokenExp, now())) {
      const r = await read(); reread = true;
      if (r.fail) return settle(r.fail, { latch: true });
    }
    if (tokenExpired(tokenExp, now())) { token = null; return settle('expired', { wait: true }); } // 過期的不送
    let res = await fetchFn(token, ep.url);
    if (res.status === 401) {
      const old = token; token = null;
      if (reread) return settle('expired', { wait: true });
      const r = await read();
      if (r.fail) return settle(r.fail, { latch: true });
      if (token === old || tokenExpired(tokenExp, now())) { token = null; return settle('expired', { wait: true }); }
      res = await fetchFn(token, ep.url);
      if (res.status === 401) { token = null; return settle('expired', { wait: true }); }
    }
    if (res.timeout) return settle('timeout', { ttl: TTL.timeout });
    if (res.status === 403) return settle('not-subscription', { latch: true }); // token 沒有查額度的權限：重查也一樣
    if (res.status !== 200 || !res.body || typeof res.body !== 'object' || Array.isArray(res.body)) return settle('error', { ttl: TTL.fail });
    last = { data: parseUsage(res.body, { plan, now: now() }), raw: res.body, at: now() };
    return settle('ok', { ttl: TTL.ok });
  }

  return {
    async get({ force = false } = {}) {
      const my = gen; // 在任何 await 之前記下：等設定的期間被 reset() 也算
      const se = await getSettings();
      if (!enabled(se)) { clear(); return { ok: false, off: true }; }
      if (!isEnabled(se, 'claude')) { clear(); return needsEnabled('用量額度', ['claude']); } // R13：claude 沒啟用不讀它的憑證（apiGate 已先擋，這裡是第二層）
      if (inflight) return inflight;
      if (!force && (latched || now() < nextAt)) return view();
      if (my !== gen) return view();
      inflight = refresh().then((v) => (my === gen ? v : (clear(), { ok: true, ...view() }))).finally(() => { inflight = null; });
      return inflight;
    },
    // codex 分頁的額度：讀本機 rollout 最後一次回報的 rate_limits（不碰憑證、不打網路，所以不快取、不閂住）。
    // fetchedAt＝codex 回報當時的時間：畫面會寫「N 分鐘前」，沒有新對話數字就不會動
    async getCodex() {
      const se = await getSettings();
      if (!enabled(se)) return { ok: false, off: true };
      if (!isEnabled(se, 'codex')) return needsEnabled('用量額度', ['codex']);
      let info = null; try { info = codexLimits ? await codexLimits() : null; } catch { /* 讀不到當作沒有 */ }
      const t = now();
      if (!info) return { ok: true, state: 'no-data', message: '還沒有 codex 回報過額度，開始一次對話後會出現。', data: null, fetchedAt: null, checkedAt: t, manualOnly: false };
      return { ok: true, state: 'ok', message: '', data: parseCodexLimits(info, { now: t }), fetchedAt: info.at ?? t, checkedAt: t, manualOnly: false };
    },
    // 有對話活動（projects 底下的 jsonl 有寫入）：claude 在跑、可能剛刷新 token。過期狀態才有作用，重讀至少隔 REREAD_GAP_MS
    poke() { if (waiting && !slowRead) { waiting = false; nextAt = lastCredAt + REREAD_GAP_MS; } },
    raw: () => scrubRaw(last ? last.raw : null, token ? [token] : []),
    reset: clear,
  };
}

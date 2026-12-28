// claude 的帳號轉接成員（T-036 S8）：把 core/account.js 包成和 codex／gemini 同形的 { status, login, logout, test }。
// 只用來讓 claude 通過帳號閘門的「有 account／auth」檢查與 checkShape；路由的 claude 分支仍直接用 core/account.js（accountDeps 注入），不經這裡取資料。
// core/account.js 也 import agents（循環）：這裡改成呼叫時才動態載入它，載入期不碰。
import fsp from 'node:fs/promises';
// 動態載入 core/account.js：它 import agents/index.js、agents 又 import 這個 adapter，靜態 import 會循環（TDZ）
const core = () => import('../../account.js');
import { LEGACY_PREFS } from '../../paths.js';

const TOKEN_DAYS = 365;
const daysLeftOf = (at) => { const t = Date.parse(at || ''); return Number.isFinite(t) ? Math.floor((t + TOKEN_DAYS * 86400000 - Date.now()) / 86400000) : null; };
export const tokenDates = (setAt) => {
  if (!setAt) return { setAt: null, expiresAt: null, daysLeft: null };
  return { setAt, expiresAt: new Date(Date.parse(setAt) + TOKEN_DAYS * 86400000).toISOString(), daysLeft: daysLeftOf(setAt) };
};
// 舊長效 token 的設定日存在舊版設定檔 prefs.json 的 accountTokenSetAt
const readTokenDate = async () => { try { return JSON.parse(await fsp.readFile(LEGACY_PREFS, 'utf8')).accountTokenSetAt || null; } catch { return null; } };

export const LOGIN_ARGS = Object.freeze(['auth', 'login', '--claudeai']);
export const LOGIN_HINT = '會開一個外部終端跑 claude auth login，完成後回來按「重新檢查」。';

/**
 * 帳號狀態：{ token, stale, procs, effective, tokenDates }（形狀同 GET /api/account 的對應欄位）。
 * bin／env 不使用（core/account.js 自己等 PATH、自己組環境）；deps 只給測試注入：{ account（覆蓋 core/account.js 的函式）, setAt }。
 */
export async function status({ signal, deps = {} } = {}) {
  const accountCore = await core();
  const acc = { ...accountCore, ...(deps.account || {}) };
  const T = accountCore.TOKEN_VAR;
  const procsP = acc.countClaudeProcs();
  procsP.catch(() => {});
  const setAtP = deps.setAt !== undefined ? Promise.resolve(deps.setAt) : readTokenDate();
  const scopes = await acc.envScopes({ platform: process.platform, read: acc.readEnvScopes });
  const effectiveP = acc.authStatus(acc.envFor('effective', scopes), { signal });
  effectiveP.catch(() => {});
  const [effective, procs, setAt] = await Promise.all([effectiveP, procsP, setAtP]);
  const fresh = scopes.User[T] || scopes.Machine[T] || scopes.Process?.[T] || '';
  return {
    token: { user: acc.tokenInfo(scopes.User[T] || scopes.Process?.[T]), machine: acc.tokenInfo(scopes.Machine[T]), ...tokenDates(setAt) },
    stale: process.platform === 'win32' && (process.env[T] || '') !== fresh,
    procs, effective, tokenDates: tokenDates(setAt),
  };
}

export const logout = async ({ signal } = {}) => (await core()).logout({ signal });

/** 測試連線：env 由呼叫端組（新分頁那份套上 authEnv 的計畫）；mask 遮掉注入的金鑰 */
export async function test({ env, mask = (x) => x } = {}) {
  const accountCore = await core();
  const r = await accountCore.testRequest(env, {});
  return r.ok ? { ok: true, reply: mask(r.reply) } : { ok: false, error: mask(String(r.error || '')) };
}

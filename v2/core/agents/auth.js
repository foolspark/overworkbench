// 登入方式真的生效（T-002 R17、D32）：App 啟動 agent 時，子行程的環境只在這裡組。細節見 docs/AI/agents-auth.md「登入方式」。
// - 未指定（settings.agents[id].authMethod 不存在）＝不動環境：authEnv 回空計畫、不讀系統憑證庫（B12：既有使用者零差異）。
// - 選定之後：先拿掉 adapter 宣告的全部憑證變數（auth.vars），再只帶選定那段的變數（值從系統憑證庫讀，R18）。
// - 選定 token／key 但憑證庫裡沒有（或讀不到）＝回 { error }，呼叫端不 spawn、不退回別的方式。
// 每個啟動點（PTY 新對話與 resume、外部終端、runBackground、測試連線）在呼叫 launch()／runner.run() 之前 await authEnv，
// 再用 applyAuthEnv 把計畫套在 adapter 回的 env 上；launch() 維持同步、不碰憑證庫。
// 金鑰原文只出現在回傳的 plan.set 與套用後的 env 裡：不記 log、不放進錯誤訊息；子行程輸出回流前用 maskSecrets 遮掉。
import * as registry from './index.js';
import * as defaultKeystore from '../keystore.js';
import { accountOf, forgetCred } from '../keystore.js';

const EMPTY = Object.freeze({ unset: Object.freeze([]), set: Object.freeze({}) });
const KIND_TEXT = { token: '長效 token', key: 'API key' };
const sp = (t) => (/^[A-Za-z]/.test(t) ? ' ' : ''); // 中文後面接英文才空一格
const labelOf = (ad, id) => (ad && ad.label) || id;

/** 這個 agent 選定的登入方式（'account'｜'token'｜'key'）；未指定或不是這個 agent 的分段＝null */
export function authMethodOf(se, id, { agents = registry } = {}) {
  const m = se && se.agents && se.agents[id] && se.agents[id].authMethod;
  const methods = agents.get(id)?.auth?.methods || [];
  return typeof m === 'string' && methods.some((x) => x.id === m) ? m : null;
}

// 給人看的固定句（R17、R18；AC13.4、AC14.9）：不含任何金鑰
export const notReadyText = (label, kind) => `${label} 選用${sp(KIND_TEXT[kind] || kind)}${KIND_TEXT[kind] || kind}，但還沒有儲存：到「設定 → Agent」`;
export const missingText = (label, kind) => `系統憑證庫裡找不到 ${label} 的 ${KIND_TEXT[kind] || kind}：到「設定 → Agent」重新貼上`;
export const unreadableText = (label, kind, why) => `${label} 選用${sp(KIND_TEXT[kind] || kind)}${KIND_TEXT[kind] || kind}，但讀不到系統憑證庫（${why}）：到「設定 → Agent」確認`;
// 外部終端帶不進金鑰（不放命令列，R18）：選定 token／key 時不開
export const EXTERNAL_BLOCKED_TEXT = '選定 API key（或長效 token）時不支援在外部終端開啟：請安裝 PTY 元件（@lydell/node-pty），或改用帳號登入';

/**
 * 啟動這個 agent 的環境計畫。
 * @returns {Promise<{ unset: string[], set: Record<string,string> } | { error: string, code: 'not-ready'|'missing'|'unreadable', agent: string, kind: string }>}
 * - 未指定、或 adapter 沒有 auth：{ unset: [], set: {} }（不讀憑證庫）
 * - account：{ unset: auth.vars, set: {} }
 * - token／key：讀憑證庫（每次都讀、不快取）。null＝沒有這一筆：設定裡有紀錄（使用者在系統裡自己刪了）就清掉紀錄、回 missing；
 *   沒紀錄回 not-ready。get 拋錯（鎖住、拒絕、逾時、不可用）回 unreadable，**不清紀錄**（throw 不等於沒有）。
 * store：settings Store（清紀錄用）；keystore 可注入（測試注入 createKeystore 的結果，不碰真的 security）
 */
export async function authEnv(id, se, { agents = registry, keystore = defaultKeystore, store = null } = {}) {
  const ad = agents.get(id), auth = ad && ad.auth;
  if (!auth) return EMPTY;
  const m = authMethodOf(se, id, { agents });
  if (!m) return EMPTY;
  const method = auth.methods.find((x) => x.id === m);
  const unset = [...auth.vars];
  if (!method.set || !method.set.length) return { unset, set: {} };
  const label = labelOf(ad, id);
  let v;
  try { v = await keystore.get(accountOf(id, m)); }
  catch (e) { return { error: unreadableText(label, m, (e && e.code === 'unavailable') ? '這台沒有可用的系統憑證庫' : (e && e.message) || '讀取失敗'), code: 'unreadable', agent: id, kind: m }; }
  if (v == null) {
    if (se?.agents?.[id]?.creds?.[m]) {
      if (store) await forgetCred({ store, agent: id, kind: m }).catch(() => {});
      return { error: missingText(label, m), code: 'missing', agent: id, kind: m };
    }
    return { error: notReadyText(label, m), code: 'not-ready', agent: id, kind: m };
  }
  return { unset, set: Object.fromEntries(method.set.map((k) => [k, v])) };
}

/** 選定的那段要從憑證庫帶金鑰（token／key）：外部終端用它先擋下，不必讀憑證庫 */
export function methodNeedsSecret(se, id, { agents = registry } = {}) {
  const m = authMethodOf(se, id, { agents });
  return !!(m && agents.get(id).auth.methods.find((x) => x.id === m).set.length);
}

/** 遮 maskSecrets 的深層版：結構化結果（runner 的 data）與進度事件裡的字串都遮 */
export function maskDeep(v, plan) {
  if (typeof v === 'string') return maskSecrets(v, plan);
  if (Array.isArray(v)) return v.map((x) => maskDeep(x, plan));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x, plan)]));
  return v;
}

/** 計畫是空的（未指定）：呼叫端照改動前的方式 spawn，一個字都不改 */
export const planEmpty = (plan) => !plan || (!(plan.unset && plan.unset.length) && !Object.keys(plan.set || {}).length);

/**
 * 把計畫套在 env 上（純函式）。空計畫回傳同一個 env 物件（不複製，零差異）；否則回新物件：拿掉 unset 與 set 的鍵再寫入 set。
 * Windows 的變數名不分大小寫，{ ...process.env } 的複本卻分：win32 上比對時一律轉大寫。
 */
export function applyAuthEnv(env, plan, { platform = process.platform } = {}) {
  if (planEmpty(plan)) return env;
  const norm = platform === 'win32' ? (k) => k.toUpperCase() : (k) => k;
  const drop = new Set([...(plan.unset || []), ...Object.keys(plan.set || {})].map(norm));
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (!drop.has(norm(k))) out[k] = v;
  return Object.assign(out, plan.set || {});
}

/** 子行程輸出（錯誤訊息、stderr、回覆）回流到前端、job、紀錄檔之前，遮掉這次注入的金鑰 */
export function maskSecrets(text, plan) {
  if (typeof text !== 'string' || !plan || !plan.set) return text;
  let s = text;
  for (const v of new Set(Object.values(plan.set))) if (typeof v === 'string' && v.length >= 8) s = s.split(v).join('[已遮蔽]');
  return s;
}

/**
 * 外部終端（Windows Terminal、macOS Terminal.app）不保證把 spawn 的 env 交給 CLI：要拿掉的變數拼進指令本身（變數名不是金鑰，可以上命令列）。
 * → 要接在指令前面的 token 陣列：win32＝set "X=" & …（每個變數一段，後面接 &）；其他平台＝env -u X …（之後直接接指令）。沒有要拿掉的＝[]
 */
export function unsetPrefix(vars, platform = process.platform) {
  const v = (vars || []).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
  if (!v.length) return [];
  if (platform === 'win32') return v.flatMap((k) => ['set', `"${k}="`, '&']);
  return ['env', ...v.flatMap((k) => ['-u', k])];
}

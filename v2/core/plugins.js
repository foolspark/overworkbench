// 插件：核心之外、可個別開關的功能包。每包一個資料夾 v2/plugins/<id>/：plugin.json（App 端 manifest）＋ claude/（Claude Code plugin）。
// App 端開關存 settings.plugins；Claude 端「安裝」＝代跑 claude plugin marketplace add（v2/plugins）＋ install。
// 沒明確開關過的插件跟著 settings.pluginBase：既有安裝升級上來是 'full'，全新安裝是 'minimal'。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { FEATURES_ROOT, MARKETPLACE_ROOT, FEATURES_DIR, MARKETPLACE_DIR, REPO_ROOT } from './plugin-roots.js';
import * as agents from './agents/index.js';
import { agentOf, declOn, declGate } from './agents/gate.js';
const claudeBinReady = () => agents.get('claude').binReady(); // claude 專屬功能：指令路徑從 claude adapter 拿（async，PATH 還在補就先等，#109）
import { run } from './account.js';
import { createFlights, queryTimeout, runTracked } from './cliquery.js';
import { installedManifests, USER_MARKETPLACE, LEGACY_USER_MARKETPLACE } from './packs.js';
import { DATA_DIR } from './paths.js';
import { parseDetails } from './plugin-details.js';
import { migrateTiers } from './plugin-tier.js';
import { APP_ACTIONS } from './app-actions.js'; // 純資料；不 import actions.js（它 import 本檔），避免循環
import { settings, writeTierMigration } from './settings.js';

export { FEATURES_ROOT, MARKETPLACE_ROOT, FEATURES_DIR, MARKETPLACE_DIR, REPO_ROOT };
export const MARKETPLACE = 'overworkbench';
// 舊版登記的名稱。Claude Code 以「登記當下」marketplace.json 的 name 為準，之後改檔名也不變，同一資料夾再 add 也沿用舊名
// （claude 2.1.294 實測）；所以舊機器沿用 cc-workbench 照常安裝／更新／移除，全新登記才是 overworkbench
export const LEGACY_MARKETPLACE = 'cc-workbench';
const OWN_NAMES = [MARKETPLACE, LEGACY_MARKETPLACE];
const USER_NAMES = [USER_MARKETPLACE, LEGACY_USER_MARKETPLACE];
const endsWithAny = (id, names) => names.some((n) => String(id).endsWith('@' + n));
// marketplace list 裡登記在 dir、名稱是 names 之一的那一筆；沒有就退而求其次回同名但路徑不同的（呼叫端再決定要不要重登記）
export function registeredAt(rows, names, dir) {
  const own = (Array.isArray(rows) ? rows : []).filter((x) => x && names.includes(x.name));
  const same = own.find((x) => path.resolve(String(x.path || x.installLocation || '')).toLowerCase() === path.resolve(dir).toLowerCase());
  return same ? { mk: same, same: true } : { mk: own[0] || null, same: false };
}
export const ID_RE = /^[a-z][a-z0-9-]{0,30}$/;
// 三級開關（T-038 O-15）：plugin.json 的 tier。沒寫 tier 的舊格式假 manifest：explicit:true＝optional，其餘 recommended
export const TIERS = Object.freeze(['core', 'recommended', 'optional']);
// 舊 defaultOn 的推導來源：全新安裝（pluginBase 還是 null）時預設開的插件。前端 registry-map.js、packs.js 各有一份同值的內嵌常數（逐格比對防漂移）
export const LEGACY_DEFAULT_ON = Object.freeze(['feedback']);
const tierOf = (m) => (TIERS.includes(m.tier) ? m.tier : m.explicit === true ? 'optional' : 'recommended');

const readJsonSync = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// manifest 的 contributes：這包貢獻了哪些入口（T-011 R1）。值一律是字串陣列：
// menu＝頂列按鈕與選單（含側欄右鍵與列標記）、command＝命令面板與快捷鍵、inspector＝資訊欄區塊、settings＝設定頁區塊、
// actions＝core/actions.js 的動作 id、api＝apiGate 擋的路徑（regex）、routes＝不經 apiGate、由路由自己擋的路徑（regex；只登記）。
// 前端用 '<包 id>.<入口 id>' 問 registry（web/js/registry-map.js），入口 id 必須寫在這裡。
export const CONTRIB_KINDS = ['menu', 'command', 'inspector', 'settings', 'actions', 'api', 'routes'];
const REGEX_KINDS = new Set(['api', 'routes']);
const strList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
/** manifest（plugin.json 原文）的 contributes 有什麼不對：未知類型、值不是字串陣列、api／routes 不是合法 regex。回錯誤訊息陣列（空＝沒問題），每則都點名包 id 與鍵 */
export function contribErrors(m) {
  const id = String(m?.id || '?'), c = m?.contributes;
  if (c === undefined) return [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return [`${id}：contributes 要是物件`];
  const out = [];
  for (const [k, v] of Object.entries(c)) {
    if (!CONTRIB_KINDS.includes(k)) { out.push(`${id}：contributes 有未知的貢獻類型「${k}」（認得的：${CONTRIB_KINDS.join('、')}）`); continue; }
    if (!strList(v)) { out.push(`${id}：contributes.${k} 要是字串陣列`); continue; }
    if (REGEX_KINDS.has(k)) for (const re of v) { try { new RegExp(re); } catch { out.push(`${id}：contributes.${k} 的「${re}」不是合法的 regex`); } }
  }
  return out;
}
/** 宣告的入口（menu、command、inspector、settings）在前端原始碼 src 裡找不到 '<包 id>.<入口 id>' 的就點名（前端拿這個 key 問 registry） */
export function frontContribErrors(ms, src) {
  const out = [];
  for (const m of ms) for (const k of ['menu', 'command', 'inspector', 'settings']) for (const it of m.contributes?.[k] || [])
    if (!src.includes(`'${m.id}.${it}'`)) out.push(`${m.id}：contributes.${k} 的「${it}」在前端找不到對應的入口（'${m.id}.${it}'）`);
  return out;
}
const normContrib = (c) => Object.fromEntries(CONTRIB_KINDS.filter((k) => strList(c?.[k])).map((k) => [k, c[k].map(String)]));

let manifests = null, manifestErrs = [];
let activeRoot = FEATURES_ROOT; // 掃描根；測試用 useRoot() 換成假的 features 根（AC3.2），null＝回正式根
export function useRoot(root) { activeRoot = root || FEATURES_ROOT; manifests = null; manifestErrs = []; }
// manifest 缺漏或 id 不符：不收進清單、stderr 印一行（不靜默略過）；listErrors() 回這些錯誤，start() 看到非空就拒絕啟動
export function listErrors() { list(); return manifestErrs.map((e) => ({ ...e })); }
export function list(root = activeRoot) {
  if (manifests && root === activeRoot) return manifests;
  const out = [], errs = [];
  let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && ID_RE.test(d.name)); } catch { /* */ }
  const claudeRoot = root === FEATURES_ROOT ? MARKETPLACE_ROOT : root; // claude/ 在 marketplace 根；注入的假根兩者同處
  for (const d of dirs) {
    const m = readJsonSync(path.join(root, d.name, 'plugin.json'));
    if (!m || m.id !== d.name) {
      const reason = !m ? 'missing-manifest' : 'id-mismatch';
      errs.push({ dir: d.name, reason }); console.error(`[plugins] ${d.name}: ${reason}`);
      continue;
    }
    const c = m.claude && typeof m.claude.plugin === 'string' ? m.claude : null;
    const cm = c && readJsonSync(path.join(claudeRoot, d.name, 'claude', '.claude-plugin', 'plugin.json'));
    const ags = Array.isArray(m.agents) && m.agents.length ? m.agents.map(String) : null;
    const contributes = normContrib(m.contributes);
    if (!contributes.api && strList(m.api)) contributes.api = m.api.map(String); // 舊格式：頂層的 api（測試的假 manifest）
    out.push({
      id: m.id, name: String(m.name || m.id), icon: String(m.icon || 'puzzle'), version: String(m.version || ''), desc: String(m.desc || ''),
      features: Array.isArray(m.features) ? m.features.map(String) : [],
      tier: tierOf(m),                 // core 一律開、recommended 預設開、optional 必須明確打開（見 switchOn）
      defaultOn: LEGACY_DEFAULT_ON.includes(m.id), // 舊輸出照舊：由 LEGACY_DEFAULT_ON 推導
      explicit: tierOf(m) === 'optional', // 必須明確打開：不跟 pluginBase（例：遠端存取）；由 tier 推導
      api: [...contributes.api || []], // 屬於這包的 API 路徑（regex，contributes.api）：關閉時伺服器一律回「未啟用」
      ...(ags ? { agents: ags } : {}), // 只適用這些 agent 的分頁（#80）；沒寫或空陣列＝全部，鍵也不出現（/api/plugins 回應與改動前相同）
      claude: c && { plugin: c.plugin, pluginId: `${c.plugin}@${MARKETPLACE}`, version: (cm && cm.version) || '', provides: (c.provides || []).map(String), without: String(c.without || ''), manualHooks: (c.manualHooks || []).map(String), manualSkills: (c.manualSkills || []).map(String) },
      contributes, // T-011：/api/plugins 唯一新增的鍵（B4）
    });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  // 使用者包（T-011 B 段，cc-client/packs/）排在內建之後；只有正式清單才併（測試注入的假 root 不併）。撞名的不收（安裝時就會擋）
  if (root === activeRoot) { if (root === FEATURES_ROOT) for (const p of installedManifests()) if (!out.some((m) => m.id === p.id)) out.push(p); manifests = out; manifestErrs = errs; }
  return out;
}
// 升級遷移（T-038 R7）：把舊規則的有效開關凍結成明確布林；全新安裝（pluginsTiered 沒設且 pluginBase 沒判定）寫 pluginsTiered＋pluginBase:'full'。
// 一次內部寫入；寫入失敗不拋出（回 { migrated:false, error }），行為退回舊規則、下次啟動補做。also＝同一次寫入再套的草稿修改；fail＝測試注入寫入失敗
export async function ensureTiers({ also, fail } = {}) {
  try {
    const result = migrateTiers(await settings.get(), { manifests: list().map((m) => ({ id: m.id, tier: m.tier })) });
    if (!result) return { migrated: false };
    if (fail) throw new Error('injected write failure');
    await writeTierMigration(result, also || undefined);
    return { migrated: true };
  } catch (e) { return { migrated: false, error: String(e?.message || e) }; }
}
export const get = (id) => list().find((m) => m.id === id) || null;
// 執行中重新載入（T-011 R1）：清掉快取、下次 list() 重讀 manifest；apiGate 每個請求都向 list() 取規則，不必重啟伺服器
export function reload() { manifests = null; return list(); }
// 帶對話 id 的插件 API（#86）：以「那筆對話」的 agent 為準——header 報的是作用中分頁，不一定是被操作的那筆
// （claude 分頁右鍵 codex 對話按萃取知識）。缺 agent 的記錄＝LEGACY_AGENT。不適用 → unsupported 回應；適用（或沒有這包）→ null
export const convGate = (id, conv, se) => agentGate(id, (conv && conv.agent) || agents.LEGACY_AGENT, se);
// 插件 id 的 manifest 容不下這個 agent，或宣告的 agent 一個都沒啟用（D20：claude 關掉時 claude 專屬插件，沒帶 header 也一樣）→ unsupported 回應；
// 容得下（agent 為 null＝不看 header）或沒有這包 → null（#86）。se＝目前設定，必填：undefined 直接拋錯（漏傳會讓功能對只用 claude 的人無聲消失）
export function agentGate(id, agent, se) {
  if (se === undefined) throw new Error(`agentGate(${id})：se 必填`);
  const m = get(id);
  return m ? declGate(m, agent, se, m.name) : null;
}

// 與 v2/web/js/store.js 的 pluginSwitch 同一條規則，改了要同步（看分頁 agent 的 pluginOn 對應 activeOn(se, m, agent)）
export const isOn = (se, id) => (typeof se?.plugins?.[id] === 'boolean' ? se.plugins[id] : se?.pluginBase === 'full');
// 插件本身的開關：manifest 標 explicit 的插件只認明確的 true（pluginBase:'full' 也不算開）；其餘照 isOn。前端同一條規則在 store.js 的 pluginSwitch
// 順序（T-038）：① core 一律開 ② optional（explicit）只認明確 true ③ 明確布林照它 ④ pluginsTiered 設了時 recommended 開
// ⑤ 其餘走舊規則（pluginBase full 開；pluginBase 為 null 時 LEGACY_DEFAULT_ON 開）。沒有 tier 的使用者包只走 ③⑤
export const switchOn = (se, m) => {
  if (m.tier === 'core') return true;
  const v = se?.plugins?.[m.id];
  if (m.explicit) return v === true;
  if (typeof v === 'boolean') return v;
  if (se?.pluginsTiered === true && m.tier === 'recommended') return true;
  return se?.pluginBase === 'full' || (se?.pluginBase === null && LEGACY_DEFAULT_ON.includes(m.id));
};
// 插件現在算不算開＝開關 && declOn（D20：manifest 宣告的 agent 至少一個已啟用；claude 關掉時 claude 專屬插件一律算關，不看 header）。
// agent（#80）：給了就再看 manifest 的 agents（目前分頁的 agent 不在清單上＝視為關）；省略＝不看分頁 agent。前端同一條規則在 store.js 的 pluginOn
// 設定頁的開關狀態（routes/plugins.js）、意見回報的環境清單不帶 agent：那是插件本身的開關，與目前分頁無關。
export const activeOn = (se, m, agent) => switchOn(se, m) && declOn(m, agent, se);
// 這包插件在目前設定下算不算開（伺服器內部用，不看分頁 agent）：沒有這包＝關
export const pluginActive = (se, id) => { const m = get(id); return !!m && activeOn(se, m); };

// ── registry（T-011 R1）：前後端只經這裡問插件開不開；規則就是上面的 switchOn／activeOn，原樣轉出 ──
// switch＝插件本身的開關（＝switchOn，explicit 只認 === true）；active＝switch && declOn（＝activeOn）；沒有這包＝關。
// on('<包 id>.<入口 id>')＝active，而且那個入口寫在 contributes 裡（沒宣告的入口一律當關）。x 可以是包 id 或 manifest
const manifestOf = (x) => (typeof x === 'string' ? get(x) : x) || null;
const declared = (m, item) => CONTRIB_KINDS.some((k) => (m.contributes?.[k] || []).includes(item));
// App 動作的歸屬（T-038 R10）：只在 features/<id>/plugin.json 的 contributes.actions 宣告一次，這裡讀出來。只看內建包（使用者包的動作 id 有自己的前綴，不在 APP_ACTIONS）
const builtinOwners = () => list().filter((m) => !m.user);
const actionOwner = (actionId) => builtinOwners().find((m) => (m.contributes?.actions || []).includes(actionId))?.id || null;
/** contributes.actions 有什麼不對：同一個動作 id 被兩包以上宣告（duplicate），或宣告了 APP_ACTIONS 沒有的 id（unknown）。回字串陣列（空＝沒問題） */
const actionOwnerErrors = () => {
  const known = new Set(APP_ACTIONS.map((a) => a.id)), seen = new Map(), out = [];
  for (const m of builtinOwners()) for (const aid of new Set(m.contributes?.actions || [])) {
    if (!known.has(aid)) { out.push(`${m.id}：contributes.actions 的「${aid}」不是 App 動作（unknown）`); continue; }
    if (!seen.has(aid)) seen.set(aid, [m.id]); else seen.get(aid).push(m.id);
  }
  for (const [aid, ids] of seen) if (ids.length > 1) out.push(`動作「${aid}」被多包宣告（duplicate）：${ids.join('、')}`);
  return out;
};
export const registry = Object.freeze({
  actionOwner,
  actionOwnerErrors,
  list: () => list(),
  get: (id) => get(id),
  reload,
  switch: (se, x) => { const m = manifestOf(x); return !!m && switchOn(se, m); },
  active: (se, x, agent) => { const m = manifestOf(x); return !!m && activeOn(se, m, agent); },
  on: (se, key, agent) => { const [id, item] = String(key).split(/\.(.*)/s); const m = get(id); return !!m && (!item || declared(m, item)) && activeOn(se, m, agent); },
  // GET /api/plugins/registry 的內容：只有 id、tier、explicit、contributes、agents（有宣告才有），不跑 claudeStatus（D11）；使用者包沒有 tier
  info: () => list().map((m) => ({ id: m.id, ...(m.tier ? { tier: m.tier } : {}), explicit: m.explicit, contributes: m.contributes, ...(m.agents ? { agents: [...m.agents] } : {}) })),
});

// 路徑落在某包 manifest 的 api 範圍、而該包沒啟用 → 回「未啟用」（前端當成讀取失敗，自然不顯示）；
// 啟用了、但請求宣告的分頁 agent（header x-cc-agent，見 agents/gate.js）不在 manifest 的 agents 上，或 manifest 宣告的 agent 一個都沒啟用（D20，不看有沒有帶 header）→ 回 unsupported。
// 先判 off（只看開關 switchOn）：關著的插件回應不變。
// plugins 可注入（測試用假 manifest，固定不變）；預設＝每個請求向 registry 取正式清單（T-011：reload 後規則跟著換，不必重啟伺服器）
const ruleCache = new WeakMap(); // list() 回的陣列 → 編好的規則（清單沒換就不重編）
const rulesOf = (ms) => { let r = ruleCache.get(ms); if (!r) ruleCache.set(ms, (r = ms.flatMap((m) => m.api.map((re) => ({ re: new RegExp(re), m }))))); return r; };
export function apiGate(getSettings, { plugins } = {}) {
  return async (req, res, next) => {
    const p = String(req.originalUrl || req.url).split('?')[0]; // 掛在 '/api' 底下時 req.path 會去掉前綴，用完整路徑比對
    const hit = rulesOf(plugins || registry.list()).find((r) => r.re.test(p));
    if (!hit) return next();
    const se = await getSettings();
    if (!switchOn(se, hit.m)) return res.json({ ok: false, off: true, error: `「${hit.m.name}」插件未啟用（設定 → 插件）` });
    const no = declGate(hit.m, agentOf(req), se, hit.m.name); // 開著、但分頁 agent 不在清單上或宣告的 agent 都沒啟用（D20）
    if (no) return res.json(no);
    next();
  };
}

// CC_HOME（測試用拋棄式家目錄）時讓 claude 也用那份設定，裝插件不會碰到真的 ~/.claude
const claudeHome = () => agents.get('claude').home; // claude 的家（#89）
const cliEnv = () => (process.env.CC_HOME ? { ...process.env, CLAUDE_CONFIG_DIR: claudeHome().root } : process.env);
const withJson = (r) => {
  let j = null;
  try { j = JSON.parse(r.out); } catch { for (const l of r.out.split(/\r?\n/).reverse()) { try { j = JSON.parse(l); break; } catch { /* */ } } }
  return { ...r, j };
};
// 測試接縫：注入假的 claude plugin 執行（args, { timeout, cwd }）→ { code, out, err }；null＝真的 claude。所有 claude plugin 呼叫都經這裡
let fakeCli = null;
export function useFakeCli(fn) { fakeCli = typeof fn === 'function' ? fn : null; dropLists(); }
async function cli(args, timeout = 120000, cwd) {
  if (fakeCli) return withJson(await fakeCli(args, { timeout, cwd }));
  const bin = await claudeBinReady(); // 先等 PATH 再組 env（cliEnv 在 CC_HOME 時會複製 process.env）
  return withJson(await run(bin, args, { env: cliEnv(), timeout, cwd }));
}
// 成功＝結束碼 0 且 JSON 的 outcome 不是錯誤（update 已是最新時 outcome 不一定是 ok）
const okOf = (r) => r.code === 0 && !(r.j && /error|fail/i.test(String(r.j.outcome || '')));
const failMsg = (r) => String((r.j && (r.j.message || r.j.error)) || r.err || r.out || '失敗').slice(0, 300);
// 給 packs.js 用的 claude plugin 呼叫（同一個 cli，測試時同樣經 useFakeCli）：多帶 ok／msg
export async function pluginCli(args, timeout, cwd) { const r = await cli(args, timeout, cwd); return { ...r, ok: okOf(r), msg: failMsg(r) }; }

// 全域 settings.json 裡所有 hook 指令（手動安裝＝腳本直接掛在這裡）
export async function hookCommands(file = claudeHome().settings) {
  let s; try { s = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return []; }
  const out = [];
  for (const groups of Object.values(s.hooks || {})) for (const g of Array.isArray(groups) ? groups : []) for (const hk of (g && g.hooks) || []) if (hk && typeof hk.command === 'string') out.push(hk.command);
  return out;
}

// 各插件 Claude 端狀態：{ [id]: { state:'plugin'|'manual'|'partial'|'none'|'unknown', installed, enabled, version, outdated, manualFound } }
// 手動＝manifest 的 manualHooks 掛在全域 settings.json、manualSkills 放在 ~/.claude/skills/<名>/SKILL.md
// listInstalled 可注入（測試不跑 claude）；回 null 代表查不到（claude 不可用）
// signal／fresh 轉交給 listInstalled（設定頁的請求被關掉時不必再等 claude plugin list）
export async function claudeStatus({ listInstalled = installedPlugins, commands, skillsDir = claudeHome().skills, signal, fresh } = {}) {
  const [installed, cmds] = await Promise.all([listInstalled({ signal, fresh }).catch(() => null), commands ? Promise.resolve(commands) : hookCommands()]);
  const out = {};
  for (const m of list()) {
    if (!m.claude) continue;
    const want = [...m.claude.manualHooks, ...m.claude.manualSkills.map((n) => `skills/${n}`)];
    const manualFound = [
      ...m.claude.manualHooks.filter((n) => cmds.some((c) => c.includes(n))),
      ...m.claude.manualSkills.filter((n) => fs.existsSync(path.join(skillsDir, n, 'SKILL.md'))).map((n) => `skills/${n}`),
    ];
    const legacyId = `${m.claude.plugin}@${LEGACY_MARKETPLACE}`;
    const p = installed && (installed.find((x) => x.id === m.claude.pluginId) || installed.find((x) => x.id === legacyId));
    let state = p ? 'plugin' : manualFound.length && manualFound.length === want.length ? 'manual' : manualFound.length ? 'partial' : 'none';
    if (!p && installed === null && state === 'none') state = 'unknown';
    out[m.id] = { state, installed: !!p, pluginId: p ? p.id : m.claude.pluginId, enabled: !!(p && p.enabled), version: p ? p.version || '' : '', outdated: !!(p && m.claude.version && p.version !== m.claude.version), manualFound };
  }
  return out;
}
// claude plugin list：進行中就共用一份（設定頁重開、/api/plugins 與 /api/plugins/external 同時到），
// 成功的結果留 10 秒（從完成起算）；失敗、逾時、取消的不留。安裝／移除／更新後 dropLists() 讓下一次重跑。
// key：'' ＝在暫存資料夾跑（user scope），其他＝project／local scope 所屬專案的資料夾
const lists = createFlights();
const LIST_TTL_MS = 10000;
async function listNow(dir, signal) {
  if (fakeCli) { const { j } = withJson(await fakeCli(['plugin', 'list', '--json'], { cwd: dir || undefined })); return Array.isArray(j) ? j : null; }
  const bin = await claudeBinReady();
  if (signal.aborted) return null; // 等 PATH 的期間沒人在等了：不 spawn（呼叫端都已收到 ABORTED）
  const r = await runTracked(bin, ['plugin', 'list', '--json'], { env: cliEnv(), timeout: queryTimeout(), cwd: dir || undefined, signal });
  const { j } = withJson(r); return Array.isArray(j) ? j : null;
}
const listIn = (dir, signal) => lists.get(dir, (sig) => listNow(dir, sig),
  { signal, ttl: LIST_TTL_MS, keep: (v) => v !== null });
const dropLists = () => lists.drop();
export function installedPlugins({ fresh = false, signal } = {}) {
  if (fresh) dropLists();
  return listIn('', signal);
}

// 回傳實際登記的名稱（新登記＝overworkbench；舊機器沿用 cc-workbench），呼叫端用它組 <插件>@<名稱>
async function ensureMarketplace(progress) {
  const r = await cli(['plugin', 'marketplace', 'list', '--json'], 45000);
  if (!Array.isArray(r.j)) throw new Error('無法執行 claude plugin（claude 未安裝或版本太舊）：' + failMsg(r));
  const { mk, same } = registeredAt(r.j, OWN_NAMES, MARKETPLACE_ROOT);
  if (same) return mk.name;
  if (mk) { progress('repo 位置變了，重新登記 marketplace…'); await cli(['plugin', 'marketplace', 'remove', mk.name, '--json']); }
  progress(`登記本機 marketplace（${MARKETPLACE}）…`);
  const a = await cli(['plugin', 'marketplace', 'add', MARKETPLACE_ROOT, '--json']);
  if (!okOf(a)) throw new Error('加入 marketplace 失敗：' + failMsg(a));
  return OWN_NAMES.includes(a.j?.marketplace) ? a.j.marketplace : MARKETPLACE;
}

// op：install｜uninstall｜update。手動安裝的不讓再裝 plugin（同一組 hook 會跑兩次）。
export async function claudeOp(id, op, { progress = () => {}, status = claudeStatus } = {}) {
  const m = get(id); if (!m || !m.claude) throw new Error('這個插件沒有 Claude 端');
  const st = (await status())[id] || {};
  const pid = st.pluginId || m.claude.pluginId; // 已安裝的用它實際的 id（可能是舊版的 @cc-workbench）
  try {
    if (op === 'install') {
      if (st.state === 'manual' || st.state === 'partial') throw new Error(`已手動裝在 ~/.claude（${st.manualFound.join('、')}），再裝 plugin 會重複執行；要改用 plugin 請先移除手動那份`);
      const pid = `${m.claude.plugin}@${await ensureMarketplace(progress)}`;
      progress(`安裝 ${pid}…`);
      const r = await cli(['plugin', 'install', pid, '--scope', 'user', '--json']);
      if (!okOf(r)) throw new Error(failMsg(r));
    } else if (op === 'uninstall') {
      progress(`移除 ${pid}…`);
      const r = await cli(['plugin', 'uninstall', pid, '--json']);
      if (!okOf(r)) throw new Error(failMsg(r));
    } else if (op === 'update') {
      const name = await ensureMarketplace(progress);
      progress('更新 marketplace…'); await cli(['plugin', 'marketplace', 'update', name, '--json']);
      progress(`更新 ${pid}…`);
      const r = await cli(['plugin', 'update', pid, '--json']);
      if (!okOf(r)) throw new Error(failMsg(r));
    } else throw new Error('未知操作');
  } finally { dropLists(); }
  return { id, op, note: '新開的對話才會套用（已開著的 claude 要重開）' };
}

// ── 其他 Claude Code 插件（非工作台自家）：代跑 enable／disable／update／uninstall ──
const EXT_ID_RE = /^[A-Za-z0-9._-]{1,100}@[A-Za-z0-9._-]{1,100}$/;
const SCOPES = ['user', 'project', 'local'];
export const EXT_OPS = { enable: '啟用', disable: '停用', update: '更新', uninstall: '移除' };

const sameRow = (a, b) => a.id === b.id && String(a.scope || 'user') === String(b.scope || 'user') && String(a.projectPath || '') === String(b.projectPath || '');

export async function externalList({ signal } = {}) {
  const all = await installedPlugins({ signal });
  if (!all) return null;
  const rows = all.filter((p) => p && typeof p.id === 'string' && !endsWithAny(p.id, [...OWN_NAMES, ...USER_NAMES])).map((p) => ({ // 使用者包（@overworkbench-user）在上方自己的卡片，不重複列（T-011 R7）
    id: p.id, name: p.id.split('@')[0], marketplace: p.id.split('@')[1], version: String(p.version || ''),
    scope: String(p.scope || 'user'), enabled: !!p.enabled, projectPath: p.projectPath ? String(p.projectPath) : '',
    mcp: Object.keys(p.mcpServers || {}), skillsDir: p.id.endsWith('@skills-dir'),
  }));
  // project／local scope 的 enabled 取決於在哪裡執行 plugin list，要到所屬專案底下再查一次
  const dirs = [...new Set(rows.filter((r) => r.scope !== 'user' && r.projectPath).map((r) => r.projectPath))].filter((d) => fs.existsSync(d));
  await Promise.all(dirs.map(async (d) => {
    const j = await listIn(d, signal);
    if (!j) return;
    for (const row of rows) if (row.projectPath === d) { const x = j.find((y) => y && sameRow(y, row)); if (x) row.enabled = !!x.enabled; }
  }));
  return rows;
}

// skills-dir 插件就是 ~/.claude/skills 底下的資料夾，不讓移除／更新（移除會刪掉使用者的檔案）
export function externalArgs(p, op) {
  if (!p || !EXT_ID_RE.test(String(p.id))) throw new Error('插件 id 不合法');
  if (!EXT_OPS[op]) throw new Error('未知操作');
  if (endsWithAny(p.id, OWN_NAMES)) throw new Error('工作台自家插件請在上方各插件卡片操作');
  if (endsWithAny(p.id, USER_NAMES)) throw new Error('使用者包請在上方那個使用者包的卡片操作');
  if (p.skillsDir && (op === 'update' || op === 'uninstall')) throw new Error('skills-dir 插件只能開關');
  const scope = SCOPES.includes(p.scope) ? p.scope : 'user';
  const args = ['plugin', op, p.id, '--scope', scope, '--json'];
  if (op === 'uninstall') args.push('--keep-data'); // 插件的資料目錄算使用者資料，不跟著刪
  return args; // update 刻意不帶 -y：marketplace 宣告的安裝指令變了要人看過，不能代為接受
}

// 同一個 id 可能同時裝在不同 scope／專案，以 id＋scope＋projectPath 認列
export async function externalOp(target, op, { progress = () => {} } = {}) {
  const id = target.id;
  const p = ((await externalList()) || []).find((x) => sameRow(x, target));
  if (!p) throw new Error('找不到這個插件（可能已被移除）');
  const args = externalArgs(p, op);
  let cwd;
  if (p.scope !== 'user') {
    if (!p.projectPath || !fs.existsSync(p.projectPath)) throw new Error(`這個插件屬於專案 ${p.projectPath || '（未知）'}，該資料夾不存在`);
    cwd = p.projectPath; // project／local scope 依執行位置決定是哪個專案
  }
  progress(`${EXT_OPS[op]} ${id}…`);
  try {
    const r = await cli(args, 180000, cwd);
    if (r.j && r.j.shownCommand) throw new Error('marketplace 宣告了要執行的安裝指令，需要人工確認：請在 claude 裡用 /plugin 更新');
    if (!okOf(r)) throw new Error(failMsg(r));
    const msg = r.j && r.j.message ? String(r.j.message).slice(0, 200) + '　' : '';
    return { id, op, note: msg + '新開的對話才會套用（已開著的 claude 要重開）' };
  } finally { dropLists(); }
}

// ── Discover（T-011 C 段，#39）：claude plugin list --available --json 的結果（約 4000 筆）快取在 cc-client/cache/plugins-available.json，
// 24 小時過期、可手動重新整理（D2、D19）；在記憶體裡搜尋、一頁 50 筆。排除自家的 @overworkbench、@overworkbench-user（含舊名 @cc-workbench、@cc-workbench-user）──
export const AVAILABLE_FILE = () => path.join(DATA_DIR, 'cache', 'plugins-available.json');
export const AVAILABLE_TTL_MS = 24 * 3600 * 1000;
export const PAGE_SIZE = 50;
const ownMarket = (id) => endsWithAny(id, [...OWN_NAMES, ...USER_NAMES]);
let availMem = null, availFlight = null;
export const dropAvailable = () => { availMem = null; };
// 真實輸出（claude 2.1.294）：{ installed:[…], available:[{ pluginId, name, description, marketplaceName, source, installCount?, version? }] }
const normAvail = (x) => (x && typeof x.pluginId === 'string' && EXT_ID_RE.test(x.pluginId) ? {
  id: x.pluginId, name: String(x.name || x.pluginId.split('@')[0]), description: String(x.description || '').slice(0, 1000),
  marketplace: String(x.marketplaceName || x.pluginId.split('@')[1]), version: x.version ? String(x.version) : '', installCount: Number(x.installCount) || 0,
} : null);
/** 可安裝的插件清單 { at, list }：快取還新（24 小時內）就用快取，fresh 或過期才跑一次 claude（進行中就共用同一次） */
export async function availableList({ fresh = false } = {}) {
  if (!fresh) {
    if (!availMem) { const c = (() => { try { return JSON.parse(fs.readFileSync(AVAILABLE_FILE(), 'utf8')); } catch { return null; } })(); if (c && Array.isArray(c.list) && typeof c.at === 'number') availMem = c; }
    if (availMem && Date.now() - availMem.at < AVAILABLE_TTL_MS) return availMem;
  }
  if (!availFlight) availFlight = (async () => {
    const r = await cli(['plugin', 'list', '--available', '--json'], 180000);
    const arr = Array.isArray(r.j?.available) ? r.j.available : null;
    if (!arr) throw new Error('無法取得可安裝的插件清單（claude 未安裝或版本太舊）：' + failMsg(r));
    const list = arr.map(normAvail).filter((x) => x && !ownMarket(x.id));
    availMem = { at: Date.now(), list };
    await fsp.mkdir(path.dirname(AVAILABLE_FILE()), { recursive: true });
    await fsp.writeFile(AVAILABLE_FILE(), JSON.stringify(availMem));
    return availMem;
  })().finally(() => { availFlight = null; });
  return availFlight;
}
/** 在清單裡搜尋（空白分隔的每個詞都要出現在 id、名稱或說明裡，不分大小寫）：{ total, page, pageSize, items }。安裝數多的排前面 */
export function searchAvailable(list, q = '', page = 1) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const hit = words.length ? list.filter((x) => { const s = `${x.id} ${x.name} ${x.description}`.toLowerCase(); return words.every((w) => s.includes(w)); }) : list;
  const sorted = [...hit].sort((a, b) => b.installCount - a.installCount || a.id.localeCompare(b.id));
  const p = Math.max(1, Math.min(Math.ceil(sorted.length / PAGE_SIZE) || 1, Number(page) || 1));
  return { total: sorted.length, page: p, pageSize: PAGE_SIZE, items: sorted.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE) };
}

const SHA_RE = /^[a-f0-9]{64}$/i;
/**
 * 從 Discover 安裝（AC9.2、AC9.3）：claude plugin install <id> --scope <scope> --json，project／local 在選到的專案底下跑。
 * marketplace 宣告了安裝指令時 CLI 不會安裝、回 shownCommand：原樣回 { needsConfirm, command, sha256 }（雜湊是 CLI 給的，D17），
 * 人確認後再帶 acceptCommand 呼叫一次，轉傳 --accept-command <同一個值>。external 的 update 維持原樣（不走這條）
 */
export async function discoverInstall({ id, scope = 'user', projectPath = '', acceptCommand = '' } = {}, { progress = () => {} } = {}) {
  id = String(id || '');
  if (!EXT_ID_RE.test(id)) throw new Error('插件 id 不合法');
  if (ownMarket(id)) throw new Error('工作台自家插件與使用者包請在上方的卡片操作');
  if (!SCOPES.includes(scope)) throw new Error('scope 只能是 user、project、local');
  if (acceptCommand && !SHA_RE.test(acceptCommand)) throw new Error('確認用的雜湊格式不合');
  let cwd;
  if (scope !== 'user') {
    if (!projectPath || !path.isAbsolute(projectPath) || !fs.existsSync(projectPath)) throw new Error(`專案資料夾不存在：${projectPath || '（沒選）'}`);
    cwd = projectPath; // project／local scope 依執行位置決定是哪個專案
  }
  progress(`安裝 ${id}（${scope}）…`);
  try {
    const r = await cli(['plugin', 'install', id, '--scope', scope, '--json', ...(acceptCommand ? ['--accept-command', acceptCommand] : [])], 300000, cwd);
    const sc = r.j && r.j.shownCommand;
    if (sc && !okOf(r)) {
      const command = typeof sc === 'string' ? sc : String(sc.command ?? sc.text ?? sc.display ?? sc.cmd ?? JSON.stringify(sc));
      return { needsConfirm: true, id, command, sha256: String(sc.sha256 || '') };
    }
    if (!okOf(r)) throw new Error(failMsg(r));
    const msg = r.j && r.j.message ? String(r.j.message).slice(0, 200) + '　' : '';
    return { id, note: msg + '新開的對話才會套用（已開著的 claude 要重開）' };
  } finally { dropLists(); }
}

// ── Marketplace 增刪（T-011 R10）：代跑 claude plugin marketplace add／remove；工作台自己的兩個（overworkbench、overworkbench-user，含舊名）不能從這裡移除。
// 成功後清掉 Discover 的快取（清單要跟著變）。只限本機（路由那邊擋遠端）──
export const OWN_MARKETPLACES = Object.freeze([...OWN_NAMES, ...USER_NAMES]);
const MK_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const dropAvailableCache = async () => { availMem = null; await fsp.unlink(AVAILABLE_FILE()).catch(() => {}); }; // 可再生的快取檔（不是使用者資料）
export async function marketplaceList() {
  const r = await cli(['plugin', 'marketplace', 'list', '--json'], 45000);
  if (!Array.isArray(r.j)) throw new Error('無法列出 marketplace：' + failMsg(r));
  // 真實形狀（claude 2.1.294）：{ name, source:'github'|'directory', repo|path, installLocation }
  return r.j.filter((m) => m && typeof m.name === 'string').map((m) => ({ name: m.name, source: String(m.repo || m.url || m.path || m.source?.repo || m.source?.url || m.source?.path || m.installLocation || ''), own: OWN_MARKETPLACES.includes(m.name) }));
}
/** source：owner/repo、git 或 https 網址、本機路徑（照 claude plugin marketplace add 的說明）；不能以 - 開頭（會被當成選項） */
export async function marketplaceAdd(source, { progress = () => {} } = {}) {
  const s = String(source || '').trim();
  if (!s || s.startsWith('-') || /[\r\n]/.test(s) || s.length > 500) throw new Error('marketplace 來源不合法（owner/repo、網址或本機路徑）');
  progress(`加入 marketplace：${s}…`);
  const r = await cli(['plugin', 'marketplace', 'add', s, '--json'], 300000);
  if (!okOf(r)) throw new Error('加入 marketplace 失敗：' + failMsg(r));
  await dropAvailableCache();
  return { note: '已加入；「找插件」的清單會重新讀取' };
}
export async function marketplaceRemove(name, { progress = () => {} } = {}) {
  const n = String(name || '').trim();
  if (OWN_MARKETPLACES.includes(n)) throw new Error(`「${n}」是工作台自己的 marketplace，不能從這裡移除`);
  if (!MK_NAME_RE.test(n)) throw new Error('marketplace 名稱不合法');
  progress(`移除 marketplace：${n}…`);
  try {
    const r = await cli(['plugin', 'marketplace', 'remove', n, '--json'], 120000);
    if (!okOf(r)) throw new Error('移除 marketplace 失敗：' + failMsg(r));
  } finally { dropLists(); }
  await dropAvailableCache();
  return { note: '已移除；從它裝的插件也會一併移除（Claude Code 的行為）' };
}

// 元件明細（T-011 R11）：claude plugin details <name>（沒有 --json）→ plugin-details.js 解析；解析不了回 { parsed:false, raw }（畫面顯示原文）
const DETAIL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(@[A-Za-z0-9._-]{1,100})?$/; // 開頭不能是 -（會被當成選項）
export async function pluginDetails(name) {
  const n = String(name || '');
  if (!DETAIL_NAME_RE.test(n)) throw new Error('插件名稱不合法');
  const r = await cli(['plugin', 'details', n], 60000);
  if (r.code !== 0 && !r.out) throw new Error(failMsg(r));
  return parseDetails(r.out);
}

export async function updateMarketplaces({ progress = () => {} } = {}) {
  const l = await cli(['plugin', 'marketplace', 'list', '--json'], 45000);
  if (!Array.isArray(l.j)) throw new Error('無法列出 marketplace：' + failMsg(l));
  const names = l.j.map((m) => m && m.name).filter((n) => typeof n === 'string' && EXT_ID_RE.test(`x@${n}`));
  const failed = [];
  for (const [i, n] of names.entries()) { // --json 不接受「不指定名稱＝全部」，只能逐一更新
    progress(`更新 marketplace ${n}（${i + 1}/${names.length}）…`);
    const r = await cli(['plugin', 'marketplace', 'update', n, '--json'], 300000);
    if (!okOf(r)) failed.push(`${n}：${failMsg(r)}`);
  }
  if (failed.length) throw new Error(`${names.length - failed.length}/${names.length} 個成功；失敗：${failed.join('；')}`);
  return { note: `已更新 ${names.length} 個 marketplace 目錄；插件本身要再各自按「更新」` };
}

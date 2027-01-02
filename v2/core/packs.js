// 使用者插件包（T-011 B 段）：只收宣告式內容——plugin.json＋選用的 actions.json（文字動作）、themes.json（配色）、claude/（Claude Code plugin：skills、hooks）。
// 不跑任何 App 端程式：manifest 帶了路由、資訊欄自訂畫面、App 端 js、explicit 或 tier，或包根目錄（claude/ 之外）有 .js 檔就拒絕（PACK_FORBIDDEN）。
// 裝在 ~/.claude/cc-client/packs/<id>/（鐵律 1）；有 claude/ 的包在 Claude 端共用 marketplace overworkbench-user（舊機器沿用 cc-workbench-user；packs/.claude-plugin/marketplace.json）。
// 這支不 import plugins.js（plugins.js 的 list() 會讀這裡的已安裝清單，避免循環）；要呼叫 claude 時在函式裡動態 import。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { FEATURES_ROOT } from './plugin-roots.js';
import { DATA_DIR } from './paths.js';
import { normalizeAction, PLUGIN_ID_RE } from './settings.js';
import { fillTheme, PACK_THEME_RE } from './themes.js';
import { AGENT_ID_RE } from './agents/gate.js';

export const PACKS_DIR = path.join(DATA_DIR, 'packs');
export const USER_MARKETPLACE = 'overworkbench-user';
export const LEGACY_USER_MARKETPLACE = 'cc-workbench-user'; // 舊版登記的名稱：舊機器沿用它（理由同 plugins.js 的 LEGACY_MARKETPLACE）
export const PACK_ID_RE = PLUGIN_ID_RE; // 與 settings.plugins 的鍵同一條（/^[a-z][a-z0-9-]{0,30}$/），也是包 id 的規則
const ITEM_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/; // 包內動作、配色的原 id
export { PACK_THEME_RE }; // 包配色 id（D12）的正則在 themes.js（settings.js 也要用）
export const META_FILE = '.cc-pack.json'; // 安裝時寫在包資料夾裡：來源（dir／git、網址、branch）與安裝時間
const BUILTIN_ROOT = FEATURES_ROOT;

// 禁止項（docs/AI/plugin-packs.md 列的就是這份，AC8.3 逐項比對）：key＝manifest 的鍵（頂層或 contributes 底下）；'*.js'＝包根目錄的程式檔
export const PACK_FORBIDDEN = Object.freeze([
  { key: 'api', what: 'API 路由（頂層 api 或 contributes.api）' },
  { key: 'routes', what: '路由（頂層 routes 或 contributes.routes）' },
  { key: 'inspector', what: '資訊欄自訂畫面（頂層 inspector 或 contributes.inspector）' },
  { key: 'menu', what: '頂列按鈕與選單（contributes.menu；要有 App 端程式才畫得出來）' },
  { key: 'command', what: '命令面板指令（contributes.command）' },
  { key: 'settings', what: '設定頁區塊（contributes.settings）' },
  { key: 'main', what: 'App 端程式入口（main）' },
  { key: 'js', what: 'App 端程式（js）' },
  { key: 'script', what: 'App 端程式（script）' },
  { key: 'module', what: 'App 端程式（module）' },
  { key: 'explicit', what: 'explicit（必須明確打開的插件；使用者包一律由安裝時打開，D1）' },
  { key: 'defaultOn', what: 'defaultOn（使用者包的預設開由安裝流程寫入，D1）' },
  { key: 'tier', what: 'tier（三級開關只給內建插件；使用者包一律明確布林加 pluginBase 退路，T-038 O-15）' },
  { key: '*.js', what: '包根目錄（claude/ 之外）的 .js／.mjs／.cjs 檔' },
]);
const FORBIDDEN_KEYS = PACK_FORBIDDEN.filter((f) => f.key !== '*.js').map((f) => f.key);
const CODE_RE = /\.(m|c)?js$/i;
const MAX_ACTIONS = 100, MAX_THEMES = 30;

const readJson = async (f) => { try { return { v: JSON.parse(await fsp.readFile(f, 'utf8')) }; } catch (e) { return e.code === 'ENOENT' ? { missing: true } : { bad: e.message }; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
export const builtinIds = () => { try { return fs.readdirSync(BUILTIN_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(BUILTIN_ROOT, d.name, 'plugin.json'))).map((d) => d.name); } catch { return []; } };
export const installedIds = (root = PACKS_DIR) => { try { return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && PACK_ID_RE.test(d.name) && fs.existsSync(path.join(root, d.name, 'plugin.json'))).map((d) => d.name); } catch { return []; } };

// claude/ 之外（不含 .git）的程式檔：相對路徑清單
function codeFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!rel && (e.name === 'claude' || e.name === '.git')) continue; walk(path.join(d, e.name), r); }
      else if (CODE_RE.test(e.name)) out.push(r);
    }
  };
  walk(dir, '');
  return out.sort();
}

// claude/ 的 hooks：hooks/hooks.json 的 { hooks: { 事件: [{ matcher, hooks: [{ type:'command', command }] }] } }，或 plugin.json 的 hooks（物件或相對路徑）
const flatHooks = (h) => {
  const out = [];
  for (const [event, groups] of Object.entries(h && typeof h === 'object' ? h : {}))
    for (const g of Array.isArray(groups) ? groups : []) for (const hk of (g && g.hooks) || []) if (hk && typeof hk.command === 'string') out.push({ event, matcher: String(g.matcher || ''), command: hk.command });
  return out;
};
async function claudeSide(dir, id, errors) {
  const c = path.join(dir, 'claude');
  if (!isDir(c)) return { claude: false, skills: [], hooks: [] };
  const pj = await readJson(path.join(c, '.claude-plugin', 'plugin.json'));
  if (!pj.v) { errors.push(`claude/.claude-plugin/plugin.json ${pj.missing ? '不存在' : '不是合法的 JSON'}（有 claude/ 的包必須是 Claude Code plugin）`); return { claude: true, skills: [], hooks: [] }; }
  if (pj.v.name !== id) errors.push(`Claude 端名稱「${pj.v.name}」必須等於包 id「${id}」（D14）`);
  let skills = []; try { skills = fs.readdirSync(path.join(c, 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(c, 'skills', d.name, 'SKILL.md'))).map((d) => d.name).sort(); } catch { /* 沒有 skills */ }
  const hooks = [];
  const hj = await readJson(path.join(c, 'hooks', 'hooks.json'));
  if (hj.bad) errors.push('claude/hooks/hooks.json 不是合法的 JSON');
  if (hj.v) hooks.push(...flatHooks(hj.v.hooks));
  if (pj.v.hooks && typeof pj.v.hooks === 'object') hooks.push(...flatHooks(pj.v.hooks.hooks || pj.v.hooks));
  else if (typeof pj.v.hooks === 'string') {
    const f = path.resolve(c, pj.v.hooks);
    if (!f.startsWith(c + path.sep)) errors.push(`claude/.claude-plugin/plugin.json 的 hooks 指到包外面（${pj.v.hooks}）`);
    else if (path.resolve(f) !== path.join(c, 'hooks', 'hooks.json')) { const x = await readJson(f); if (x.v) hooks.push(...flatHooks(x.v.hooks)); }
  }
  return { claude: true, skills, hooks };
}

/**
 * 驗證並解析一個包資料夾（不寫檔、不呼叫 claude）。
 * installedIds：已安裝的包 id（預設讀 packs/；更新時傳不含自己的清單）。回 { ok:true, pack } 或 { ok:false, errors:[…] }（每則點名違規的欄位或檔案）
 * pack＝{ id, name, version, desc, icon, agents?, actions:[已加前綴、plugin:<包 id>], themes:[pack-<包 id>-<原 id>、20 色補齊], skills:[名稱], hooks:[{ event, matcher, command }], claude }
 */
export async function validatePack(dir, { installedIds: inst = installedIds() } = {}) {
  const errors = [];
  const mj = await readJson(path.join(dir, 'plugin.json'));
  if (!mj.v || typeof mj.v !== 'object' || Array.isArray(mj.v)) return { ok: false, errors: [`plugin.json ${mj.missing ? '不存在' : '不是合法的 JSON 物件'}`] };
  const m = mj.v, id = typeof m.id === 'string' ? m.id : '';
  if (!PACK_ID_RE.test(id)) errors.push(`包 id「${id}」格式不合（要符合 /^[a-z][a-z0-9-]{0,30}$/：小寫英文開頭，只有小寫英數與連字號，最多 31 字）`);
  else if (builtinIds().includes(id)) errors.push(`包 id「${id}」和內建插件撞名`);
  else if (inst.includes(id)) errors.push(`包 id「${id}」和已安裝的包撞名（要更新請在設定 → 插件的那張卡片按更新）`);
  const c = m.contributes && typeof m.contributes === 'object' && !Array.isArray(m.contributes) ? m.contributes : {};
  for (const k of FORBIDDEN_KEYS) if (k in m || k in c) errors.push(`不能有「${k}」：${PACK_FORBIDDEN.find((f) => f.key === k).what}；使用者包只收宣告式內容`);
  for (const k of Object.keys(c)) if (!FORBIDDEN_KEYS.includes(k) && !['actions', 'themes'].includes(k)) errors.push(`contributes 不能有「${k}」：使用者包只允許 actions、themes（動作與配色放在 actions.json、themes.json）`);
  for (const f of codeFiles(dir)) errors.push(`包根目錄（claude/ 之外）不能有程式檔：${f}`);
  const agents = m.agents === undefined ? [] : Array.isArray(m.agents) && m.agents.every((a) => typeof a === 'string' && AGENT_ID_RE.test(a)) ? [...new Set(m.agents)] : (errors.push('agents 要是 agent id 的陣列'), []);

  const actions = [];
  const aj = await readJson(path.join(dir, 'actions.json'));
  if (aj.bad || (aj.v && !Array.isArray(aj.v))) errors.push('actions.json 要是動作的陣列（core/actions.js 的格式）');
  else for (const [i, a] of (aj.v || []).slice(0, MAX_ACTIONS).entries()) {
    const raw = a && typeof a === 'object' ? a : {};
    if (!ITEM_ID_RE.test(String(raw.id || ''))) { errors.push(`actions.json 第 ${i + 1} 個動作的 id「${raw.id ?? ''}」不合格式（小寫英數與連字號）`); continue; }
    const n = normalizeAction(raw);
    if (!n) { errors.push(`actions.json 的動作「${raw.id}」缺名稱或內容`); continue; }
    actions.push({ ...n, id: `${id}-${raw.id}`, plugin: id }); // 動作 id 加 <包 id>- 前綴（D8）；plugin 欄位＝跟著包的開關
  }
  const themes = [];
  const tj = await readJson(path.join(dir, 'themes.json'));
  if (tj.bad || (tj.v && !Array.isArray(tj.v))) errors.push('themes.json 要是配色的陣列');
  else for (const [i, t] of (tj.v || []).slice(0, MAX_THEMES).entries()) {
    const raw = t && typeof t === 'object' ? t : {};
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
    if (!ITEM_ID_RE.test(String(raw.id || '')) || !name) { errors.push(`themes.json 第 ${i + 1} 套配色缺 id（小寫英數與連字號）或名稱`); continue; }
    const tid = `pack-${id}-${raw.id}`;
    if (!PACK_THEME_RE.test(tid)) { errors.push(`配色 id「${tid}」太長`); continue; }
    themes.push({ id: tid, name, pack: id, ...fillTheme(raw) }); // 缺漏或格式錯的色用 base 補齊（D12）
  }
  const cs = await claudeSide(dir, id, errors);
  if (errors.length) return { ok: false, errors };
  return { ok: true, pack: { id, name: String(m.name || id).slice(0, 60), version: String(m.version || ''), desc: String(m.desc || '').slice(0, 500), icon: typeof m.icon === 'string' ? m.icon : 'puzzle', ...(agents.length ? { agents } : {}), actions, themes, ...cs } };
}

/** 安裝前給人看的清單（AC6.1）：動作、配色、skill 名稱，以及每條 hook 的事件與指令全文（不截斷） */
export const previewOf = (pack) => ({
  id: pack.id, name: pack.name, version: pack.version, desc: pack.desc, claude: pack.claude,
  actions: pack.actions.map((a) => ({ id: a.id, name: a.name, text: a.text })),
  themes: pack.themes.map((t) => ({ id: t.id, name: t.name })),
  skills: [...pack.skills], hooks: pack.hooks.map((h) => ({ ...h })),
});

// ── 已安裝的包（plugins.js 的 list() 同步讀）：每包的 .cc-pack.json 存安裝時驗證過的內容與來源 ──
const readJsonSync = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const metaOf = (id) => readJsonSync(path.join(PACKS_DIR, id, META_FILE));
/** 已安裝的包轉成 registry 的 manifest 形狀（user:true；不會有 api、explicit、defaultOn）；壞掉的跳過 */
export function installedManifests() {
  return installedIds().sort().map((id) => {
    const meta = metaOf(id), p = meta && meta.pack;
    if (!p || p.id !== id) return null;
    return {
      id, name: String(p.name || id), icon: String(p.icon || 'puzzle'), version: String(p.version || ''), desc: String(p.desc || ''), features: [],
      defaultOn: false, explicit: false, api: [], ...(Array.isArray(p.agents) && p.agents.length ? { agents: [...p.agents] } : {}),
      contributes: p.actions?.length ? { actions: p.actions.map((a) => a.id) } : {},
      claude: null, // 內建的 claude 欄位是工作台自家 marketplace 的；包的 Claude 端在 pack.claude
      user: true, source: meta.source || { type: 'dir' },
      pack: { claude: !!p.claude, actions: p.actions || [], themes: p.themes || [], skills: p.skills || [], hooks: p.hooks || [] },
    };
  }).filter(Boolean);
}
// 包本身的開關（使用者包不會是 explicit，規則＝plugins.js 的 isOn／switchOn）；配色跟著包的開關，不跟「配色模板」插件（D1）
// 沒有 tier：只走「明確布林 → 舊規則（pluginBase full 開；pluginBase 為 null 時 LEGACY_DEFAULT_ON 開）」，pluginsTiered 不影響（AC6.2）。
// LEGACY_DEFAULT_ON 在 plugins.js 有同值的一份（packs.js 不能 import plugins.js），tier.test.js 逐格比對
const LEGACY_DEFAULT_ON = ['feedback'];
export const packOn = (se, id) => (typeof se?.plugins?.[id] === 'boolean' ? se.plugins[id] : se?.pluginBase === 'full' || (se?.pluginBase === null && LEGACY_DEFAULT_ON.includes(id)));
export const packThemes = (se) => installedManifests().filter((m) => packOn(se, m.id)).flatMap((m) => m.pack.themes);

// ── Claude 端：共用 marketplace overworkbench-user（舊機器沿用 cc-workbench-user；D7）──
const plugins = () => import('./plugins.js'); // 動態 import：plugins.js 的 list() 會讀這支
const MK_FILE = () => path.join(PACKS_DIR, '.claude-plugin', 'marketplace.json');
/** 依已安裝、有 claude/ 的包重新產生 marketplace.json（name＝包 id，D14）；沒有 claude/ 的包不列 */
export async function writeMarketplace() {
  const list = installedManifests().filter((m) => m.pack.claude && isDir(path.join(PACKS_DIR, m.id, 'claude')));
  await fsp.mkdir(path.dirname(MK_FILE()), { recursive: true });
  const mk = { name: USER_MARKETPLACE, owner: { name: 'overworkbench' }, description: 'overworkbench 的使用者插件包（~/.claude/cc-client/packs）。由工作台在安裝、移除時重新產生，請勿手動修改。',
    plugins: list.map((m) => ({ name: m.id, source: `./${m.id}/claude`, description: m.desc || m.name })) };
  await fsp.writeFile(MK_FILE(), JSON.stringify(mk, null, 2) + '\n');
}
const USER_NAMES = [USER_MARKETPLACE, LEGACY_USER_MARKETPLACE];
async function listMarketplaces() {
  const { pluginCli } = await plugins();
  const r = await pluginCli(['plugin', 'marketplace', 'list', '--json'], 45000);
  if (!Array.isArray(r.j)) throw new Error('無法執行 claude plugin（claude 未安裝或版本太舊）：' + r.msg);
  return r.j;
}
// D15：list → 沒登記或路徑不同就 add（路徑不同先 remove），已登記就 update → 呼叫端再 install。
// 回傳實際登記的名稱（新登記＝overworkbench-user；舊機器沿用 cc-workbench-user），呼叫端用它組 <包 id>@<名稱>
async function ensureUserMarketplace(progress) {
  const { pluginCli, registeredAt } = await plugins();
  const { mk, same } = registeredAt(await listMarketplaces(), USER_NAMES, PACKS_DIR);
  if (same) { progress(`更新 marketplace（${mk.name}）…`); const u = await pluginCli(['plugin', 'marketplace', 'update', mk.name, '--json']); if (!u.ok) throw new Error('更新 marketplace 失敗：' + u.msg); return mk.name; }
  if (mk) { progress('packs 位置變了，重新登記 marketplace…'); await pluginCli(['plugin', 'marketplace', 'remove', mk.name, '--json']); }
  progress(`登記使用者包的 marketplace（${USER_MARKETPLACE}）…`);
  const a = await pluginCli(['plugin', 'marketplace', 'add', PACKS_DIR, '--json']);
  if (!a.ok) throw new Error('加入 marketplace 失敗：' + a.msg);
  return USER_NAMES.includes(a.j?.marketplace) ? a.j.marketplace : USER_MARKETPLACE;
}
// 只查不登記（移除、開關用）：登記在 packs 的那個名稱；查不到就用新名
export async function userMarketplaceName() {
  const { registeredAt } = await plugins();
  const { mk, same } = registeredAt(await listMarketplaces(), USER_NAMES, PACKS_DIR);
  return same ? mk.name : USER_MARKETPLACE;
}

// ── 預覽 → 確認才安裝（R6）：預覽只驗證、不寫 packs/、不呼叫 claude ──
const previews = new Map(); // previewId → { dir, source, pack, tmp }
const PREVIEW_TTL_MS = 60 * 60 * 1000;
export const hasPreview = (id) => previews.has(String(id));
function keepPreview(p) {
  const now = Date.now();
  for (const [k, v] of previews) if (now - v.at > PREVIEW_TTL_MS) { previews.delete(k); dropTmp(v); }
  const id = randomUUID(); previews.set(id, { ...p, at: now }); return id;
}
const dropTmp = (p) => { if (p?.tmp) fs.rm(p.tmp, { recursive: true, force: true }, () => {}); }; // Git 預覽 clone 到 packs/.staging 的暫存（App 自己造的，不是使用者資料）

/** 本機資料夾的預覽：{ previewId, preview }；驗證不過就丟錯（訊息點名違規的欄位或檔案） */
export async function previewPack(src) {
  const dir = path.resolve(String(src || ''));
  if (!src || !isDir(dir)) throw new Error(`找不到資料夾：${src || '（空白）'}`);
  const v = await validatePack(dir);
  if (!v.ok) throw new Error(v.errors.join('；'));
  return { previewId: keepPreview({ dir, source: { type: 'dir', path: dir }, pack: v.pack }), preview: previewOf(v.pack) };
}
/** 取消預覽：丟掉暫存（Git 的 clone），之後同一個 previewId 不能再安裝 */
export function cancelPreview(previewId) { const p = previews.get(String(previewId)); previews.delete(String(previewId)); dropTmp(p); return !!p; }

const copyPack = (from, to) => fsp.cp(from, to, { recursive: true, filter: (s) => path.relative(from, s).split(path.sep)[0] !== '.git' });
/**
 * 確認安裝（AC5.1）：複製到 packs/<id>/、寫 .cc-pack.json、重新產生 marketplace.json；有 claude/ 的走 overworkbench-user（舊機器 cc-workbench-user）的 list／add|update／install；
 * 成功才寫 settings.plugins[<id>]=true（D1）並 reload registry。Claude 端失敗時收回剛複製的那份（App 自己造的副本，來源不動）。
 */
export async function confirmInstall(previewId, { progress = () => {} } = {}) {
  const pv = previews.get(String(previewId));
  if (!pv) throw new Error('預覽已過期或已取消，請重新預覽');
  previews.delete(String(previewId));
  try {
    const v = await validatePack(pv.dir);
    if (!v.ok) throw new Error(v.errors.join('；'));
    if (JSON.stringify(previewOf(v.pack)) !== JSON.stringify(previewOf(pv.pack))) throw new Error('包的內容在預覽之後變了，請重新預覽');
    const id = v.pack.id, dest = path.join(PACKS_DIR, id);
    if (fs.existsSync(dest)) throw new Error(`包 id「${id}」和已安裝的包撞名`);
    progress(`複製 ${id}…`);
    await fsp.mkdir(PACKS_DIR, { recursive: true });
    if (pv.tmp) await fsp.rename(pv.tmp, dest); else await copyPack(pv.dir, dest);
    await fsp.writeFile(path.join(dest, META_FILE), JSON.stringify({ source: pv.source, installedAt: new Date().toISOString(), pack: v.pack }, null, 2) + '\n');
    try {
      await writeMarketplace();
      if (v.pack.claude) {
        const mkName = await ensureUserMarketplace(progress);
        progress(`安裝 ${id}@${mkName}…`);
        const { pluginCli } = await plugins();
        const r = await pluginCli(['plugin', 'install', `${id}@${mkName}`, '--scope', 'user', '--json']);
        if (!r.ok) throw new Error(r.msg);
      }
    } catch (e) {
      await fsp.rm(dest, { recursive: true, force: true }); // 收回這次的副本：Claude 端沒裝成，不留半套
      await writeMarketplace().catch(() => {});
      throw e;
    }
    const { settings } = await import('./settings.js');
    await settings.update((d) => { d.plugins = { ...d.plugins, [id]: true }; }); // 預設開（D1）：安裝流程自己寫 true，不靠 pluginBase
    (await plugins()).registry.reload();
    return { id, note: v.pack.claude ? '新開的對話才會套用 Claude 端（已開著的 claude 要重開）' : '' };
  } finally { dropTmp(pv); }
}

/**
 * 移除（AC5.4）：有 Claude 端的先 uninstall（--scope user --json，不帶 --keep-data），整個資料夾送進系統回收區（鐵律 3，絕不用 rm），
 * 重新產生 marketplace.json、拿掉 settings.plugins 的鍵、reload registry。recycle／platform 可注入（測試）；平台不支援時什麼都不做就拒絕（AC5.5）
 */
export async function removePack(id, { recycle, platform = process.platform, progress = () => {} } = {}) {
  id = String(id || '');
  const dir = path.join(PACKS_DIR, id);
  if (!PACK_ID_RE.test(id) || !fs.existsSync(path.join(dir, 'plugin.json'))) throw new Error('沒有這個使用者包');
  const { sendToRecycleBin, RECYCLE_UNSUPPORTED } = await import('./conversations.js');
  if (!recycle && platform !== 'win32' && platform !== 'darwin') throw new Error(RECYCLE_UNSUPPORTED);
  const m = installedManifests().find((x) => x.id === id);
  if (m?.pack.claude) {
    const mkName = await userMarketplaceName().catch(() => USER_MARKETPLACE); // 查不到就用新名，失敗由 uninstall 回報
    progress(`移除 Claude 端 ${id}@${mkName}…`);
    const { pluginCli } = await plugins();
    const r = await pluginCli(['plugin', 'uninstall', `${id}@${mkName}`, '--scope', 'user', '--json']);
    if (!r.ok) throw new Error('移除 Claude 端失敗：' + r.msg);
  }
  progress('送進回收區…');
  await (recycle || ((p) => sendToRecycleBin(p, { platform })))(dir);
  await writeMarketplace();
  const { settings } = await import('./settings.js');
  await settings.update((d) => { const p = { ...d.plugins }; delete p[id]; d.plugins = p; if (m?.pack.themes.some((t) => t.id === d.theme)) d.theme = 'dark'; }); // 選用中的包配色退回 dark（D13、AC7.4）
  (await plugins()).registry.reload();
  return { id, note: '包資料夾已送進回收區，可從回收區還原' };
}

// 舊名（S5 的測試與安裝入口）：驗證 → 預覽 → 確認一次做完；驗證不過就丟錯，不寫檔、不呼叫 claude
export async function installPack(dir, opts = {}) {
  const { previewId } = await previewPack(dir);
  return confirmInstall(previewId, opts);
}


// ── Git 來源（T-011 S7、D9）：系統 git，https 或本機路徑，選填 branch／tag；私有 repo 靠系統 git 既有的憑證。ssh 與其他協定不支援 ──
let fakeGit = null; // 測試接縫：注入假的 git run（args, { cwd, timeout }）→ { ok, out, err }
export function useFakeGit(fn) { fakeGit = typeof fn === 'function' ? fn : null; }
const gitOpts = () => (fakeGit ? { run: fakeGit } : {});
const STAGING = () => path.join(PACKS_DIR, '.staging'); // 和 packs/ 同一顆磁碟：確認安裝時直接 rename 過去
/** Git 來源的網址：https:// 或本機的絕對路徑；其他（ssh、git@、file:、以 - 開頭）一律拒絕 */
export function gitSourceError(url) {
  const s = String(url || '').trim();
  if (/^https:\/\/[^\s]+$/i.test(s)) return null;
  if (!s.startsWith('-') && path.isAbsolute(s) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null;
  return `只支援 https 網址或本機路徑（ssh 與其他協定不支援）：${s || '（空白）'}`;
}
const BRANCH_RE = /^[\w][\w./-]{0,100}$/;
async function cloneToStaging(url, branch, progress) {
  const { clone } = await import('./git.js');
  await fsp.mkdir(STAGING(), { recursive: true });
  const tmp = path.join(STAGING(), randomUUID());
  progress(`下載 ${url}${branch ? `（${branch}）` : ''}…`);
  try { await clone(url, { branch, dest: tmp, ...gitOpts() }); }
  catch (e) { fs.rm(tmp, { recursive: true, force: true }, () => {}); throw e; }
  return tmp;
}
/** Git 來源的預覽（長任務裡跑）：clone 到 packs/.staging/ 的暫存資料夾 → 驗證；失敗或驗證不過就清掉暫存、丟錯（packs/、marketplace 都不動） */
export async function previewGit(url, { branch = '', progress = () => {} } = {}) {
  const bad = gitSourceError(url); if (bad) throw new Error(bad);
  if (branch && !BRANCH_RE.test(branch)) throw new Error(`branch／tag 名稱不合法：${branch}`);
  const tmp = await cloneToStaging(url, branch, progress);
  const v = await validatePack(tmp);
  if (!v.ok) { fs.rm(tmp, { recursive: true, force: true }, () => {}); throw new Error(v.errors.join('；')); }
  return { previewId: keepPreview({ dir: tmp, tmp, source: { type: 'git', url, branch }, pack: v.pack }), preview: previewOf(v.pack) };
}

// hook 指令的增刪改（R6）：同一個事件＋matcher 底下依序對位；位置一樣、指令不同＝變更，多出來的＝新增，少掉的＝刪除
export function hookDiff(oldHooks, newHooks) {
  const key = (h) => `${h.event}\u0000${h.matcher}`;
  const group = (hs) => { const m = new Map(); for (const h of hs) { if (!m.has(key(h))) m.set(key(h), []); m.get(key(h)).push(h); } return m; };
  const a = group(oldHooks || []), b = group(newHooks || []), out = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const xs = a.get(k) || [], ys = b.get(k) || [];
    for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
      const x = xs[i], y = ys[i];
      if (x && y) out.push(x.command === y.command ? { status: 'same', ...y } : { status: 'changed', ...y, old: x.command });
      else if (y) out.push({ status: 'added', ...y });
      else out.push({ status: 'removed', ...x });
    }
  }
  return out;
}
/** 更新前的預覽（AC6.3）：照安裝時的網址與 branch 重新 clone 到暫存 → 驗證 → 列出新清單與 hook 的增刪改；這時包資料夾完全不動 */
export async function previewUpdate(id, { progress = () => {} } = {}) {
  const meta = metaOf(String(id || ''));
  if (!meta?.pack) throw new Error('沒有這個使用者包');
  if (meta.source?.type !== 'git') throw new Error('只有 Git 來源的包可以更新');
  const tmp = await cloneToStaging(meta.source.url, meta.source.branch || '', progress);
  const v = await validatePack(tmp, { installedIds: installedIds().filter((x) => x !== id) });
  if (!v.ok || v.pack.id !== id) { fs.rm(tmp, { recursive: true, force: true }, () => {}); throw new Error(v.ok ? `新版的包 id 變成「${v.pack.id}」，不能當成同一包更新` : v.errors.join('；')); }
  const { headOf } = await import('./git.js');
  const commit = await headOf(tmp, gitOpts());
  return { previewId: keepPreview({ dir: tmp, tmp, update: id, commit, source: meta.source, pack: v.pack }), preview: previewOf(v.pack), diff: { hooks: hookDiff(meta.pack.hooks, v.pack.hooks) } };
}
/** 確認更新：在包資料夾 git pull，拉下來的必須是預覽的那一版（遠端又變了就請人重新預覽）→ 重新驗證、寫 .cc-pack.json、marketplace；有 Claude 端的跑 plugin update */
export async function confirmUpdate(previewId, { progress = () => {} } = {}) {
  const pv = previews.get(String(previewId));
  if (!pv || !pv.update) throw new Error('預覽已過期或已取消，請重新預覽');
  previews.delete(String(previewId));
  try {
    const id = pv.update, dir = path.join(PACKS_DIR, id);
    const { pull, headOf } = await import('./git.js');
    progress(`更新 ${id}（git pull）…`);
    await pull(dir, gitOpts());
    const head = await headOf(dir, gitOpts());
    if (pv.commit && head !== pv.commit) throw new Error('遠端在預覽之後又更新了，請重新按「更新」看一次變動');
    const v = await validatePack(dir, { installedIds: installedIds().filter((x) => x !== id) });
    if (!v.ok) throw new Error(v.errors.join('；'));
    const old = metaOf(id) || {};
    await fsp.writeFile(path.join(dir, META_FILE), JSON.stringify({ ...old, updatedAt: new Date().toISOString(), pack: v.pack }, null, 2) + '\n');
    await writeMarketplace();
    if (v.pack.claude) {
      const mkName = await ensureUserMarketplace(progress);
      const { pluginCli } = await plugins();
      const args = old.pack?.claude ? ['plugin', 'update', `${id}@${mkName}`, '--scope', 'user', '--json'] : ['plugin', 'install', `${id}@${mkName}`, '--scope', 'user', '--json'];
      const r = await pluginCli(args);
      if (!r.ok) throw new Error(r.msg);
    }
    (await plugins()).registry.reload();
    return { id, note: v.pack.claude ? '新開的對話才會套用 Claude 端（已開著的 claude 要重開）' : '' };
  } finally { dropTmp(pv); }
}

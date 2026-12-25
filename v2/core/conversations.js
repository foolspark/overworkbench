// 對話的掃描與生命週期。清單＝所有啟用 agent 的 SessionStore 合併（每筆帶 agent；存檔怎麼列、怎麼解析在 agents/<id>/store.js）。
// 生命週期＝檔案位置（不另存索引，避免與外部操作不同步）；目前只有 claude 能歸檔（caps.lifecycle.archive）：
//   recent   ~/.claude/projects/<folder>/<id>.jsonl
//   archived cc-client/archive/conversations/<id>.jsonl，或舊版封存 cc-client/archive/*.jsonl
// 「刪除」直接送進系統的回收區（Windows 資源回收筒／macOS 垃圾桶）；舊版的 cc-client/trash/ 啟動時收進歸檔（absorbTrash）。
// 歸檔要「搬出」projects：claude 會依 cleanupPeriodDays 自動刪舊對話。
// 附屬資料夾（subagents/、tool-results/）：在 projects 是 <folder>/<id>/，移出後放 <同名>.files/。
// 路徑規則（附屬資料夾在哪、還原回哪）是 claude store 的 sidecarOf／restoreTarget（#89）；這裡只管搬、送回收區與唯讀閘控。
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ARCHIVE_CONV_DIR, TRASH_DIR, CACHE_FILE, folderOf, projectName } from './paths.js';
import * as agents from './agents/index.js';
import { readJson, writeJsonAtomic } from './store.js';
import { settings } from './settings.js';
import { convmeta, cleanTitle, keyOf } from './convmeta.js';
import { bgSessions } from './bgsessions.js';
import { parseIssueLine, ownerOf, optionsOf, ID_RE } from './issues.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (p) => fsp.access(p).then(() => true, () => false);

// Windows 上 claude 剛放開檔案時 rename 可能短暫 EBUSY/EPERM
async function renameRetry(src, dst) {
  for (let i = 0; ; i++) {
    try { return await fsp.rename(src, dst); } catch (e) {
      if (i >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      await sleep(120 * (i + 1));
    }
  }
}
async function uniquePath(p) {
  if (!(await exists(p))) return p;
  const ext = path.extname(p), base = p.slice(0, -ext.length);
  for (let i = 2; ; i++) { const c = `${base}.${i}${ext}`; if (!(await exists(c))) return c; }
}
// 附屬資料夾搬移失敗不擋主流程，但回報。sidecarOf：那個 agent 的 store 的規則
async function moveWithSidecar(src, dst, sidecarOf) {
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  await renameRetry(src, dst);
  const s = sidecarOf(src), d = sidecarOf(dst);
  if (await exists(s)) {
    try { if (!(await exists(d))) { await fsp.mkdir(path.dirname(d), { recursive: true }); await renameRetry(s, d); } return { sidecar: 'moved' }; }
    catch (e) { return { sidecar: 'failed', error: String(e.message || e) }; }
  }
  return { sidecar: 'none' };
}

// 對話記錄屬於哪個 agent 的 SessionStore（記錄沒帶 agent＝LEGACY_AGENT：舊記錄只可能是 claude，不跟著預設 agent 走）
export function storeOf(conv) {
  const a = agents.get((conv && conv.agent) || agents.LEGACY_AGENT);
  if (!a || !a.store) throw new Error(`不支援這個對話的 agent：${conv && conv.agent}`);
  return a.store;
}
// 已啟用、有 SessionStore 的 agent 的 store（清單與 server 的存檔監看共用這一條，#83）。
// 每個 agent（含 claude，R13）都要 settings.agents[id].enabled === true；沒啟用的 agent 的存檔（例 ~/.codex）絕不掃描、不監看。
// se 沒給（null／undefined）＝一個都沒有（fail-closed，R13）：不知道 claude 開了沒就不碰 ~/.claude。scanAll() 省略 stores 時自己讀設定再呼叫這裡
export const activeStores = (se = null) => agents.list().filter((a) => a.store && agents.isEnabled(se, a.id)).map((a) => a.store);
// 存檔唯讀的 agent（caps.lifecycle.archive=false，例 codex）：歸檔／還原／刪除一律拒絕，不搬、不刪別家的檔（R10；畫面與 unsupported 回應是 #86）
export function lifecycleOk(conv) { return agents.get((conv && conv.agent) || agents.LEGACY_AGENT)?.caps?.lifecycle?.archive === true; }
const assertLifecycle = (conv) => { if (!lifecycleOk(conv)) throw new Error(`這個 agent 的對話存檔是唯讀的，不能歸檔、還原或刪除：${conv && conv.agent}`); };
// 能歸檔的 agent 的 store 要有路徑規則 sidecarOf／restoreTarget（目前只有 claude）；caps 說能歸檔卻沒給＝adapter 寫錯，可讀地拒絕
function lifecycleStore(conv) {
  const store = storeOf(conv);
  if (typeof store.sidecarOf !== 'function' || typeof store.restoreTarget !== 'function') throw new Error(`這個 agent 的 store 沒有歸檔用的路徑規則：${store.agent}`);
  return store;
}
// 舊版回收區、舊版封存都是 claude 的檔
const claudeStore = () => agents.get('claude').store;

// ── 掃描 ──
const CACHE_V = 8; // 版本不符就整批重掃（v4 多了 replyTs、v6 多了 color／colorSrc、v7 每筆多了 agent、v8 claude 多了 apiTs／compact）
let cache = null; // Map<file, {sig, agent, data}>
async function loadCache() {
  if (cache) return cache;
  const raw = (await readJson(CACHE_FILE)) || {};
  cache = new Map(Object.entries(raw.v === CACHE_V ? raw.items || {} : {}));
  return cache;
}
// 活躍對話每則訊息都會讓索引變髒：延後合併成一次寫入（漏寫只是下次啟動多解析幾筆）
let saveT = null;
function saveCache() {
  if (saveT) return;
  saveT = setTimeout(async () => {
    saveT = null;
    try { await writeJsonAtomic(CACHE_FILE, { v: CACHE_V, items: Object.fromEntries(cache) }); } catch { /* 可再生 */ }
  }, 5000);
  saveT.unref?.();
}

async function listJsonl(dir) {
  try { return (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isFile() && /\.jsonl$/i.test(d.name)).map((d) => path.join(dir, d.name)); }
  catch { return []; }
}
// 依 agent 註冊順序、各 store 自己的順序串起來（順序會影響同分排序與同資料夾專案名）
async function enumerate(stores) {
  const out = [];
  for (const store of stores) for (const ent of await store.list()) out.push({ ...ent, store });
  return out;
}

// handoff 檔：frontmatter 的 issues 是 Stop hook 累積的「這個對話歷來動過的 issue」（接續本文只有最新一輪的變動）
const handoffCache = new Map(); // id → {mtimeMs, body, issueIds, updatedAt, missedAt}（updated／missed 是 frontmatter 的原字串，沒寫＝null）
export async function loadHandoffs() {
  const dir = agents.get('claude').home.handoff; // handoff 是 claude 的 Stop hook 寫的（claude 的家）
  let names = []; try { names = await fsp.readdir(dir); } catch { return handoffCache; }
  // T-026 的詳細接續（<id>-full.md）與備援版（<id>-brief.md）不是接續報告：不當成名為 <id>-full 的對話接續（R11）
  await Promise.all(names.filter((n) => n.endsWith('.md') && !/-(full|brief)\.md$/.test(n)).map(async (n) => {
    const id = n.slice(0, -3), f = path.join(dir, n);
    try {
      const st = await fsp.stat(f); const c = handoffCache.get(id);
      if (c && c.mtimeMs === st.mtimeMs) return;
      const text = await fsp.readFile(f, 'utf8');
      const fm = (text.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
      const issueIds = ((fm.match(/^issues:\s*(.*)$/m) || [])[1] || '').split(/[,，\s]+/).map((x) => x.toUpperCase()).filter((x) => ID_RE.test(x));
      const fmStr = (k) => ((fm.match(new RegExp(`^${k}:[ \\t]*(.*)$`, 'm')) || [])[1] || '').trim() || null;
      handoffCache.set(id, { mtimeMs: st.mtimeMs, body: text.replace(/^---[\s\S]*?\n---\s*/, '').trim(), issueIds, updatedAt: fmStr('updated'), missedAt: fmStr('missed') });
    } catch { /* 單檔壞掉略過 */ }
  }));
  return handoffCache;
}
// missed 只在「晚於 updated」且「不早於該對話最後一次送出訊息」時才算：之後又補寫過、或使用者已送出新一輪就不再提示（T-028 R7）
function missedOf(h, promptTs) {
  const m = Date.parse(h.missedAt); if (!h.missedAt || !Number.isFinite(m)) return null;
  const u = Date.parse(h.updatedAt); if (h.updatedAt && Number.isFinite(u) && m <= u) return null;
  const p = Date.parse(promptTs); if (Number.isFinite(p) && m < p) return null;
  return h.missedAt;
}
// 「📌 接續」→ { topic, done, next, step, todo, steps, issues, issueIds, structured, raw }
// 格式：「主題」（選填，沒寫＝null）、「目前」（舊名「目前狀態」「這輪做了」）、「下一步」只一件（選項放句尾括號）、「待辦」是 issue 行（見 issues.js）。
// 舊格式（編號多步）照樣解析；next／todo 保留字串版給側欄、分頁提示、搜尋用。
const OWNER_LABEL = { me: '我', claude: 'Claude', ext: '外部' };
const SEC_KEY = { 主題: 'topic', 目前狀態: 'done', 這輪做了: 'done', 目前: 'done', 下一步: 'next', 本對話待辦: 'todo', 待辦: 'todo' };
function stepOf(raw, n, numbered) {
  let s = raw.trim(), done = false, owner = '', ownerName = '';
  const dm = s.match(/^(\[[xX]\]|✅)\s*/); if (dm) { done = true; s = s.slice(dm[0].length); }
  const om = s.match(/^〔([^〕]*)〕\s*/); const o = om && ownerOf(om[1]);
  if (o) { ({ owner, ownerName } = o); s = s.slice(om[0].length); }
  const keep = []; let doneWhen = '';
  for (const p of s.split('｜')) { const k = p.match(/^\s*完成(?:判準)?\s*[：:]\s*(.*)$/); if (k) doneWhen = k[1].trim(); else if (p.trim()) keep.push(p.trim()); }
  const { text, options, question } = optionsOf(keep.join('｜'), { relaxQuestion: true });
  const ask = owner === 'me' && (options.length > 0 || question || /[？?]$/.test(text)); // 要使用者回覆／確認
  return { n, owner, ownerName, text, options, ask, doneWhen, done, numbered, raw: raw.trim() };
}
export const stepLabel = (st) => (st.owner ? `〔${st.ownerName ? '外部：' + st.ownerName : OWNER_LABEL[st.owner]}〕` : '') + st.text;
export function parseHandoff(body) {
  if (!body) return null;
  const lines = String(body).split(/\r?\n/);
  // 正文裡也可能提到「📌 接續」→ 一律從最後一個獨立成行的標記開始
  let start = -1;
  lines.forEach((l, i) => { if (/^\s*📌\s*接續\s*$/.test(l)) start = i; });
  if (start < 0) lines.forEach((l, i) => { if (/^\s*📌\s*接續/.test(l)) start = i; });
  const sec = { topic: [], done: [], next: [], todo: [] }; let cur = null;
  for (const ln of lines.slice(Math.max(0, start))) {
    const m = ln.match(/^\s*[-*]\s*(?:\*\*)?(主題|目前狀態|這輪做了|目前|下一步|本對話待辦|待辦)(?:\*\*)?\s*[：:]\s*(.*)$/);
    if (m) { cur = SEC_KEY[m[1]]; if (m[2].trim()) sec[cur].push({ s: m[2].trim(), inline: true }); continue; }
    if (cur && ln.trim()) sec[cur].push({ s: ln.trim(), inline: false });
  }
  const steps = [];
  for (const { s, inline } of sec.next) {
    // 「1. … 2. 〔我〕…」寫在同一行也拆開
    const parts = /^\d{1,2}[.、)]\s*/.test(s) ? s.split(/\s+(?=\d{1,2}[.、)]\s*〔)/) : [s];
    for (const p of parts) {
      const m = p.match(/^(?:(\d{1,2})[.、)]|[-*])\s*(.*)$/);
      if (m) steps.push(stepOf(m[2], m[1] ? +m[1] : steps.length + 1, true));
      else if (steps.length && !inline) { const last = steps[steps.length - 1]; steps[steps.length - 1] = stepOf(`${last.raw} ${p}`, last.n, last.numbered); } // 換行續寫
      else steps.push(stepOf(p, steps.length + 1, false));
    }
  }
  const issues = [], notes = [];
  for (const { s } of sec.todo) { const it = parseIssueLine(s); if (it) issues.push(it); else notes.push(s.replace(/^[-*]\s*/, '')); }
  const first = steps.find((x) => !x.done) || null; // 下一步只呈現一件：舊格式寫了多步也只取第一個未完成的
  return {
    topic: sec.topic.map((x) => x.s).join(' ') || null,
    done: sec.done.map((x) => x.s).join('\n'), // 多行「目前」保留換行（T-028 AC6.1）
    next: first ? stepLabel(first) + (first.options.length ? `（${first.options.join('／')}）` : '') : '',
    step: first,
    todo: [...notes, ...issues.map((i) => `${i.id} ${i.title}`.trim())].join('；'),
    steps, issues, issueIds: issues.map((i) => i.id), structured: steps.some((x) => x.numbered || x.owner) || issues.length > 0, raw: body,
  };
}

const RANK = { recent: 0, archived: 1 };
// 排序與「幾分鐘前」用最後一次送出訊息的時間（見 jsonl.promptAt），沒有就用建立時間。
// 不用 mtime：開／關分頁、回合結束後的摘要都會補寫檔案，沒動過的對話會被頂上去。
const activeAtOf = (d, mtimeMs) => Date.parse(d.promptTs) || Date.parse(d.firstTs) || mtimeMs;
// handoff=false：「接續與待辦」插件關閉時用，每筆 handoff 一律 null；stores 可注入（測試）。
// 省略 stores／handoff＝照目前設定：已啟用 agent 的 store；handoff＝claude 啟用（handoff/ 在 claude 的家，R13；不看插件開關＝沿用改動前「預設讀」）。
// 插件開關由呼叫端決定：server 一律明確傳兩者（handoffOn＝pluginActive）
// meta：工作台的 convmeta（#85）——title／color 疊在這次的記錄副本上（不進清單快取），claude 的 /color 在這裡回寫；null＝不疊
// bg：背景工作留下的別家 session 黑名單（bgsessions.js，D24）——在裡面的不列（快取照留）；null＝不過濾
export async function scanAll({ handoff, stores, meta = convmeta, bg = bgSessions } = {}) {
  if (stores === undefined || handoff === undefined) {
    const se = await settings.get();
    stores ??= activeStores(se);
    handoff ??= agents.isEnabled(se, 'claude');
  }
  const c = await loadCache();
  const hidden = bg ? await bg.keys() : null;
  const seen = new Set(); const list = []; const marks = new Map(); let dirty = false;
  const ents = await enumerate(stores);
  const stats = await Promise.all(ents.map((e) => fsp.stat(e.file).catch(() => null)));
  for (const [i, ent] of ents.entries()) {
    const st = stats[i]; if (!st) continue;
    const sig = `${st.mtimeMs}:${st.size}`;
    const { store } = ent, agent = store.agent;
    let rec = c.get(ent.file);
    if (!rec || rec.sig !== sig || rec.agent !== agent) {
      let data;
      const prev = rec && rec.agent === agent ? rec.data : null;
      try { data = await store.parse(ent.file, prev); } catch (e) {
        // 存檔會被 agent 自己刪掉的（caps.store.mayVanish，gemini 的空 session）：stat 之後才消失＝不列，不留一筆錯誤記錄（#87）
        if (e && e.code === 'ENOENT' && agents.get(agent)?.caps?.store?.mayVanish) { if (c.delete(ent.file)) dirty = true; continue; }
        const base = store.sessionIdOf(ent.file) || path.basename(ent.file); data = { sessionId: base, title: base, cwd: null, preview: '', error: String(e) };
      }
      rec = { sig, agent, data }; c.set(ent.file, rec); dirty = true;
    }
    seen.add(ent.file);
    if (hidden && hidden.has(keyOf(agent, rec.data.sessionId))) continue; // 背景工作的 session（gemini -p 留下的 chat 檔）
    const { colorMark, ...d } = rec.data; // colorMark：claude 的 /color 是哪一行（只交給 convmeta 判斷回寫，不進清單記錄，#85）
    const folder = ent.folder || (d.cwd ? folderOf(d.cwd) : ent.legacyFolder || null); // folder：分組用的鍵（claude 的 projects 資料夾名；其他 agent 由 cwd 算）
    const item = { ...d, agent, id: d.sessionId, file: ent.file, state: ent.state, legacy: !!ent.legacy, folder, mtimeMs: st.mtimeMs, size: st.size, activeAt: activeAtOf(d, st.mtimeMs) };
    list.push(item);
    if (colorMark) marks.set(item, colorMark);
  }
  for (const k of c.keys()) if (!seen.has(k)) { c.delete(k); dirty = true; }
  if (dirty) saveCache();
  // 原生名稱可能存在獨立索引（codex），每次掃描疊在副本上，不受 rollout 快取影響。
  for (const store of stores) {
    if (typeof store.titles !== 'function') continue;
    try {
      const titles = await store.titles();
      for (const s of list) {
        if (s.agent !== store.agent) continue;
        const title = titles.get(s.id);
        if (title) { s.title = title; s.titleSource = 'native'; }
      }
    } catch (e) { console.warn('[cc] 原生名稱讀取失敗：', e?.message || e); }
  }
  if (meta) { try { await meta.apply(list, marks); } catch (e) { console.warn('[cc] convmeta 讀取失敗（清單照存檔顯示）：', e?.message || e); } }

  // 同資料夾統一專案名：任一筆有 cwd 就用它（剛開、還沒寫 cwd 的新對話不會自成一組醜名）
  const folderCwd = new Map();
  for (const s of list) if (s.cwd && s.folder && !folderCwd.has(s.folder)) folderCwd.set(s.folder, s.cwd);
  const ho = handoff ? await loadHandoffs() : new Map();
  for (const s of list) {
    s.projectCwd = s.cwd || folderCwd.get(s.folder) || null;
    s.project = projectName(s.projectCwd, s.folder);
    const h = ho.get(s.id); s.handoff = h ? parseHandoff(h.body) : null;
    if (s.handoff) {
      s.handoff.issueIds = [...new Set([...h.issueIds, ...s.handoff.issueIds])];
      s.handoff.updatedAt = h.updatedAt || null; // 寫入時間只認 frontmatter，不拿 mtime 補（T-028 AC7.2）
      s.handoff.missedAt = missedOf(h, s.promptTs);
    }
  }
  // 同 id 出現在多處（例：還原後舊封存副本還在）→ 只留生命週期最前面的那份
  const byId = new Map();
  for (const s of list) { const o = byId.get(s.id); if (!o || RANK[s.state] < RANK[o.state] || (RANK[s.state] === RANK[o.state] && s.mtimeMs > o.mtimeMs)) byId.set(s.id, s); }
  return [...byId.values()].sort((a, b) => b.activeAt - a.activeAt);
}

// ── 生命週期 ──
export async function archive(conv) {
  assertLifecycle(conv);
  if (conv.state !== 'recent') throw new Error('只有一般對話可以歸檔');
  const store = lifecycleStore(conv);
  const dst = await uniquePath(path.join(ARCHIVE_CONV_DIR, `${conv.id}.jsonl`));
  return { file: dst, ...(await moveWithSidecar(conv.file, dst, store.sidecarOf)) };
}
// recycle 可注入（測試不碰真的回收區）
export async function remove(conv, { recycle = sendToRecycleBin } = {}) {
  assertLifecycle(conv);
  const side = lifecycleStore(conv).sidecarOf(conv.file);
  await recycle(conv.file);
  if (!(await exists(side))) return { sidecar: 'none' };
  try { await recycle(side); return { sidecar: 'removed' }; }
  catch (e) { return { sidecar: 'failed', error: String(e.message || e) }; }
}
// 路徑經 env 傳給 PowerShell（不放命令列；腳本維持純 ASCII，PS 5.1 會把中文解壞）
const RECYCLE_PS = "Add-Type -AssemblyName Microsoft.VisualBasic; $p=$env:CC_RECYCLE; $fs=[Microsoft.VisualBasic.FileIO.FileSystem]; if (Test-Path -LiteralPath $p -PathType Container) { $fs::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } elseif (Test-Path -LiteralPath $p) { $fs::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') } else { exit 3 }";
// macOS：系統內建的 /usr/bin/trash（macOS 15 起）優先，免權限詢問；舊版退回叫 Finder 刪（第一次會問「自動化」權限）。
// 一律寫絕對路徑：GUI 啟動的 PATH 很精簡，Homebrew 的同名 trash 也可能蓋過去。路徑都當參數傳，不拼進指令。
export const MAC_TRASH_BIN = '/usr/bin/trash';
const FINDER_AS = ['-e', 'on run argv', '-e', 'set f to POSIX file (item 1 of argv)', '-e', 'tell application "Finder" to delete f', '-e', 'end run'];
export const RECYCLE_UNSUPPORTED = '刪除目前只支援 Windows 資源回收筒與 macOS 垃圾桶';
const errText = (err, se) => String(se || err.message).trim().slice(0, 300);
const runFile = (cmd, args, opts) => new Promise((resolve, reject) => {
  execFile(cmd, args, opts, (err, so, se) => (err ? reject(Object.assign(err, { stderr: se })) : resolve()));
});
// platform／run／hasBin 可注入（測試在任何平台都能驗分流）
export async function sendToRecycleBin(p, { platform = process.platform, run = runFile, hasBin = exists } = {}) {
  if (platform === 'win32') {
    try { await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', RECYCLE_PS], { env: { ...process.env, CC_RECYCLE: p }, windowsHide: true, timeout: 60000 }); }
    catch (err) { throw new Error(err.code === 3 ? '檔案不存在' : errText(err, err.stderr)); }
    return;
  }
  if (platform === 'darwin') {
    // 錯誤訊息會依系統語言在地化，「不存在」先自己判斷，不解析 stderr
    if (!(await hasBin(p))) throw new Error('檔案不存在');
    try {
      if (await hasBin(MAC_TRASH_BIN)) await run(MAC_TRASH_BIN, [p], { timeout: 60000 });
      else await run('/usr/bin/osascript', [...FINDER_AS, p], { timeout: 60000 });
    } catch (err) { throw new Error(`送進垃圾桶失敗：${errText(err, err.stderr)}`); }
    return;
  }
  throw new Error(RECYCLE_UNSUPPORTED);
}
// 舊版回收區 → 歸檔。保留原檔名：檔名帶原資料夾名（<folder>__<id>），對話內沒有 cwd 時還原要靠它
export async function absorbTrash() {
  let moved = 0;
  for (const file of await listJsonl(TRASH_DIR)) {
    try { await moveWithSidecar(file, await uniquePath(path.join(ARCHIVE_CONV_DIR, path.basename(file))), claudeStore().sidecarOf); moved++; }
    catch { /* 被占用就留到下次啟動，期間仍當已歸檔列出 */ }
  }
  return moved;
}
export async function restore(conv) {
  assertLifecycle(conv);
  if (conv.state === 'recent') throw new Error('已是一般對話');
  const store = lifecycleStore(conv);
  const dst = store.restoreTarget(conv);
  if (!dst) throw new Error('無法判斷原專案資料夾（對話內沒有 cwd）');
  if (await exists(dst)) throw new Error('原位置已有同 id 的對話，未覆蓋');
  return { file: dst, ...(await moveWithSidecar(conv.file, dst, store.sidecarOf)) };
}
// 改名：store 有 rename（claude：append custom-title 進 jsonl，行為不變）就交給它；沒有（存檔唯讀的 agent，例 codex）
// 寫工作台的 convmeta.json，絕不寫別家的檔（R10）。meta 可注入（測試）
export async function rename(conv, title, { meta = convmeta } = {}) {
  const t = cleanTitle(String(title ?? ''));
  if (!t) throw new Error('標題不可空白');
  const store = storeOf(conv);
  if (typeof store.rename === 'function') await store.rename(conv, t);
  else await meta.setTitle(store.agent, conv.id, t);
  return t;
}

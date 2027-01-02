// 盤點（T-031）伺服器端：組快照（對話、sessions/<pid>.json、待辦、git）。全部由程式收集，不經 AI（R2–R4）。
// 分類等純函式在 v2/web/js/triage-map.js；這裡只 import 前端純函式（cacheState），不改其語意。
// 安全：<CLAUDE_HOME>/sessions/ 同目錄的 <pid>.<hash>.key 是機密——列目錄只收 ^\d+\.json$，且開檔前先確認行程還活著。
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, folderOf } from '../../../v2/core/paths.js';
import { writeTextAtomic } from '../../../v2/core/store.js';
import * as agents from '../../../v2/core/agents/index.js';
import { parseLive } from '../../../v2/core/agents/claude/live.js';
import * as issuesMod from '../../../v2/core/issues.js';
import { unpushed, recentSubjects } from '../../../v2/core/git.js';
import { gitInfo } from '../../../v2/core/spec/git.js';
import { cacheState } from '../../../v2/web/js/cachettl-map.js';
import { classify, orderRows } from '../../../v2/web/js/triage-map.js';
import { ID_RE as SHARED_ID_RE } from '../../../v2/web/js/issue-line.js';
import { BG_JOBS, runBackground } from '../../../v2/core/bgjobs.js';

const SESSION_FILE_RE = /^(\d+)\.json$/;
export const WAIT_ID_G = new RegExp(`(?<![A-Za-z0-9])${SHARED_ID_RE.source.slice(1, -1)}(?![A-Za-z0-9])`, 'g');

// 目錄一律先正規化：同一目錄不論大小寫與斜線都得到同一個 key
export const triageKey = (dir) => path.resolve(String(dir || '')).toLowerCase();

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; } // EPERM＝行程在、只是沒權限送訊號
};

// 讀活著的 sessions/<pid>.json → Map(sessionId → status)。讀不到 sessionId 的檔不進表（不讓任何對話 inSession）
export async function readSessions(claudeHome = agents.get('claude').home.root, readFile = (p) => fsp.readFile(p, 'utf8')) {
  const out = new Map();
  const sdir = path.join(claudeHome, 'sessions');
  let names; try { names = await fsp.readdir(sdir); } catch { return out; }
  for (const name of names) {
    const m = SESSION_FILE_RE.exec(name); if (!m) continue; // 只收 <pid>.json，<pid>.<hash>.key 連名字都不配對
    const pid = Number(m[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) continue; // 死掉的檔不開
    let text; try { text = await readFile(path.join(sdir, name)); } catch { continue; }
    const p = parseLive(String(text), { pid });
    if (!p) continue;
    let sessionId = p.sessionId;
    if (!sessionId) { try { const j = JSON.parse(text); sessionId = typeof j?.sessionId === 'string' ? j.sessionId : null; } catch { sessionId = null; } }
    if (!sessionId) continue;
    out.set(sessionId, p.status || null);
  }
  return out;
}

const waitsOf = (s) => [...String(s || '').matchAll(WAIT_ID_G)].map((m) => m[0]).filter((id) => issuesMod.ID_RE.test(id));

// T-032 D6：驗收候選的「下一步」關鍵字；asks 每題最多 120 字（超過加「…」）
const VERIFY_NEXT_RE = /跑完|實測|驗收|重開/;
const askText = (t) => { const s = String(t || ''); return s.length > 120 ? s.slice(0, 120) + '…' : s; };

// 待辦：只讀 readDir 的結果，先複製再加工（快取本體不動）
export async function snapIssues(dir) {
  let r = null; try { r = await issuesMod.readDir(dir); } catch { r = null; }
  const items = r && Array.isArray(r.items) ? r.items.map((it) => ({ ...it })) : [];
  const open = [], closed = [];
  for (const it of items) {
    if (issuesMod.OPEN.has(it.status)) {
      const qs = Array.isArray(it.asks) ? it.asks : [];
      const pick = [...qs.filter(issuesMod.askPending), ...qs.filter((q) => !issuesMod.askPending(q))].slice(0, 3).map((q) => askText(q.text));
      const next = it.next || '';
      const verify = it.kind === '驗證' || qs.some(issuesMod.askPending) || (it.status === 'wait' && VERIFY_NEXT_RE.test(next));
      open.push({ id: it.id, status: it.status, owner: it.owner || '', priority: it.priority || '', next, waits: waitsOf(it.blockedBy), title: it.title || '', kind: it.kind || '', doneWhen: it.doneWhen || '', asks: pick, verify });
    }
    else closed.push({ id: it.id, status: it.status });
  }
  return { open, closed };
}

// git：unpushed／recentSubjects／gitInfo 各自 try/catch，失敗的那項回 0 或空（R4）
export async function snapGit(dir) {
  const out = { unpushed: 0, unpublished: false, commits: [], subjects: [], changes: [], changedCount: 0 };
  try { const u = await unpushed(dir); out.unpushed = Number(u.ahead) || 0; out.unpublished = Number(u.unpublished) > 0; out.commits = Array.isArray(u.commits) ? u.commits.map((c) => ({ ...c })) : []; } catch { /* 留空 */ }
  try { out.subjects = await recentSubjects(dir, 50); } catch { /* 留空 */ }
  try { const i = await gitInfo(dir); out.changes = (i && i.changes || []).map((l) => String(l).replace(/^[ MADRCUT?!]{1,2}\s+/, '').trim()).filter(Boolean); } catch { /* 留空 */ }
  out.changedCount = out.changes.length;
  return out;
}

const handoffOf = (h) => (h ? {
  topic: h.topic ?? null, next: h.next || '', owner: (h.step && h.step.owner) || h.owner || null,
  ask: !!((h.step && h.step.ask) || h.ask), issueIds: Array.isArray(h.issueIds) ? [...h.issueIds] : [],
} : null);

/**
 * 組一個工作目錄的盤點快照。
 * @param {string} dir
 * @param {{ convs: Array|((fresh?:boolean)=>Promise<Array>), terms: {bySession(id):object|null, busy?(o?):Array}, now?: number,
 *           claudeHome?: string, readFile?: (p:string)=>Promise<string> }} o
 * @returns {Promise<{dir, key, at, conversations, issues:{open,closed}, git}>}
 */
export async function buildSnapshot(dir, { convs, terms, now = Date.now(), claudeHome = agents.get('claude').home.root, readFile } = {}) {
  const key = triageKey(dir);
  const list = typeof convs === 'function' ? await convs() : (convs || []);
  const busyIds = new Set();
  try { for (const t of (terms && typeof terms.busy === 'function' ? terms.busy({ now }) : [])) if (t && t.sessionId) busyIds.add(t.sessionId); } catch { /* 沒有 busy 就全當 false */ }
  const [sessions, issues, git] = await Promise.all([readSessions(claudeHome, readFile), snapIssues(dir), snapGit(dir)]);
  const conversations = [];
  for (const c of list) {
    if (!c || c.state !== 'recent' || !c.projectCwd || triageKey(c.projectCwd) !== key) continue;
    const term = terms && typeof terms.bySession === 'function' ? terms.bySession(c.id) : null;
    const st = sessions.has(c.id) ? sessions.get(c.id) : undefined;
    const at = Number.isFinite(c.activeAt) ? c.activeAt : Date.parse(c.activeAt);
    conversations.push({
      id: c.id, agent: c.agent || agents.LEGACY_AGENT, title: c.title || '', preview: c.preview || '',
      activeAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
      canArchive: agents.get(c.agent || agents.LEGACY_AGENT)?.caps?.lifecycle?.archive !== false,
      tabOpen: term != null,
      live: term && term.live && term.live.status ? { status: term.live.status } : null,
      busy: term != null && busyIds.has(c.id),
      cache: cacheState(c, now),
      inSession: st !== undefined, sessionStatus: st === undefined ? null : st,
      handoff: handoffOf(c.handoff),
    });
  }
  return { dir, key, at: new Date(now).toISOString(), conversations, issues, git };
}

// ===== 盤點結果存讀（R12）：DATA_DIR/triage/<folderOf(triageKey(dir))>/<at 的 ISO，「:」「.」換成「-」>.json =====
const RESULT_RE = /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/;
export const KEEP_RESULTS = 20;
// 結果檔名驗證（R11 第 1 步）：外部收到的檔名一律先過這關才拼路徑
export const isResultName = (file) => typeof file === 'string' && RESULT_RE.test(file) && path.basename(file) === file;
const resultDir = (dir) => path.join(DATA_DIR, 'triage', folderOf(triageKey(dir)));
const nameOfAt = (at) => String(at).replace(/[:.]/g, '-') + '.json';

// 純函式：回該刪的檔名（字典序最舊的，留最近 keep 份）
export function prune(files, keep = KEEP_RESULTS) {
  const sorted = files.filter(isResultName).sort();
  return sorted.slice(0, Math.max(0, sorted.length - keep));
}

async function listResults(dir) {
  try { return (await fsp.readdir(resultDir(dir))).filter(isResultName).sort(); } catch { return []; }
}

// 沒帶 file：照 result.at 開新檔；帶 file：覆寫那一份。回檔名
export async function saveResult(dir, result, file) {
  if (file !== undefined && file !== null && !isResultName(file)) throw new Error('結果檔名不合法');
  const name = file || nameOfAt(result.at);
  if (!isResultName(name)) throw new Error('結果檔名不合法');
  const d = resultDir(dir);
  await fsp.mkdir(d, { recursive: true });
  await writeTextAtomic(path.join(d, name), JSON.stringify(result, null, 1));
  for (const old of prune(await listResults(dir), KEEP_RESULTS)) {
    try { await fsp.rm(path.join(d, old), { force: true }); } catch { /* 刪不掉下次再清 */ }
  }
  return name;
}

async function readResult(dir, file) {
  try { return JSON.parse(await fsp.readFile(path.join(resultDir(dir), file), 'utf8')); } catch { return null; }
}

// 讀最新一份；沒有（或壞檔）回 {file:null, result:null}
export async function readLatest(dir) {
  const files = await listResults(dir);
  for (let i = files.length - 1; i >= 0; i--) {
    const result = await readResult(dir, files[i]);
    if (result) return { file: files[i], result };
  }
  return { file: null, result: null };
}

// 檔名比 file 早的結果，從新到舊，最多 n 份：[{file, result}]
export async function readPrev(dir, file, n = KEEP_RESULTS - 1) {
  if (!isResultName(file)) return [];
  const out = [];
  const files = (await listResults(dir)).filter((f) => f < file).reverse();
  for (const f of files) {
    if (out.length >= n) break;
    const result = await readResult(dir, f);
    if (result) out.push({ file: f, result });
  }
  return out;
}

// ===== 盤點背景工作（R9–R11）：BG_JOBS 的 triage，經 runBackground；輸入只有快照，AI 不讀 jsonl、不改檔 =====
export const TRIAGE_PROMPT_MAX = 60000; // 以 JS 字串 length 計
export const TRIAGE_CATEGORIES = Object.freeze(['可關', '進行中', '等我', '保留']);
/** job key：同一目錄不論大小寫只有一筆（新一輪與重試共用） */
export const triageJobKey = (dir) => 'triage:' + triageKey(dir);

const sStr = (description) => (description ? { type: 'string', description } : { type: 'string' });
const sObj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
/** AI 結構化輸出（R10）：order 每項帶 issueIds（至少 1 個）、owner、reason、acceptance（驗收方案，取代 T-032 的 route）；verdicts 只判不確定對話、category 限四類；mismatches 三欄 */
export const TRIAGE_SCHEMA = sObj({
  order: { type: 'array', description: '建議處理順序：照擋住關係、優先、負責人排；同一人要拍板的題目合成一批', items: sObj({
    issueIds: { type: 'array', minItems: 1, items: sStr(), description: '這一步處理的 issue 編號' },
    owner: sStr('誰要做，只能填「我」「Claude」「外部」或「外部：誰」，不加其他字'),
    reason: sStr('為什麼排這裡'),
    title: sStr('項目標題'),
    state: sStr('目前狀態'),
    next: sStr('下一步，沒有就填空字串'),
    blocks: { type: 'array', description: '擋住哪些待辦，沒有就填 []；以 ISSUES.md 的「等待：ID」為準，AI 推出來的 inferred 填 true', items: sObj({
      id: sStr('被擋住的待辦編號'),
      inferred: { type: 'boolean', description: 'false＝來自等待：ID；true＝AI 推出來的' },
    }) },
    acceptance: sObj({
      steps: { type: 'array', items: sStr(), description: '驗收步驟：每步一個具體動作（在哪裡、做什麼、看到什麼）' },
      pass: sStr('怎樣算通過：可觀察的條件'),
    }),
  }) },
  verdicts: { type: 'array', description: '只判「不確定」那一段的對話', items: sObj({
    id: sStr('對話 id'),
    category: { type: 'string', enum: [...TRIAGE_CATEGORIES] },
    reason: sStr(),
  }) },
  mismatches: { type: 'array', description: '待辦描述和現況不符的項目', items: sObj({
    issueId: sStr('issue 編號'),
    desc: sStr('待辦寫的是什麼、哪裡不符'),
    evidence: sStr('現況證據（commit 主旨、對話、git 狀態）'),
  }) },
});

const jp = (at, k) => (at ? `${at}.${k}` : k);
/**
 * 依 JSON schema 的子集（type object／array／string、required、properties、additionalProperties:false、items、minItems、enum）驗證。
 * 回錯誤字串陣列，每條以欄位路徑開頭（例：order[0].issueIds：至少 1 項）；空陣列＝通過。
 */
export function checkSchema(s, v, at = '') {
  const name = at || '(根)', out = [];
  if (!s || typeof s !== 'object') return out;
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return [`${name}：要是物件`];
    for (const k of s.required || []) if (v[k] === undefined) out.push(`${jp(at, k)}：缺少`);
    for (const [k, sub] of Object.entries(s.properties || {})) if (v[k] !== undefined) out.push(...checkSchema(sub, v[k], jp(at, k)));
    if (s.additionalProperties === false) for (const k of Object.keys(v)) if (!s.properties || !Object.hasOwn(s.properties, k)) out.push(`${jp(at, k)}：不認得的欄位`);
  } else if (s.type === 'array') {
    if (!Array.isArray(v)) return [`${name}：要是陣列`];
    if (Number.isFinite(s.minItems) && v.length < s.minItems) out.push(`${name}：至少 ${s.minItems} 項`);
    if (s.items) v.forEach((x, i) => out.push(...checkSchema(s.items, x, `${at}[${i}]`)));
  } else if (s.type === 'boolean') {
    if (typeof v !== 'boolean') return [`${name}：要是布林值`];
  } else if (s.type === 'string') {
    if (typeof v !== 'string') return [`${name}：要是字串`];
    if (Array.isArray(s.enum) && !s.enum.includes(v)) out.push(`${name}：只能是 ${s.enum.join('／')}`);
  }
  return out;
}

const PROMPT_HEAD = [
  '［盤點］',
  '你是工作目錄的盤點助手。下面是程式整理好的快照（對話、待辦、git），這就是全部輸入：不要讀檔、不要改檔、不要跑指令。',
  '請輸出三項：',
  '1. order：建議處理順序。照擋住關係（waits）、優先、負責人排，等外部的排最後；同一人要拍板的題目合成一批。每項 issueIds 至少 1 個編號、reason 寫理由，並帶 title（項目標題）、state（目前狀態）、next（下一步，可為空字串）、blocks（擋住哪些待辦，可為 []）、acceptance（驗收方案）。owner 只能填「我」「Claude」「外部」或「外部：誰」，不加其他字。blocks 以待辦的 waits（等待：ID）為準，inferred 填 false；你自己推出來的擋住關係要標 inferred:true。',
  '   acceptance 是使用者照著做就能驗完的方案，不要把 next 換句話說：steps 每步一個具體動作，寫清楚在哪裡做什麼、看到什麼（例：「完全關閉 App 再重開 → 開新對話用 Bash 跑 claude auth status → 看 loggedIn 是 true」）；待辦有待確認題（asks）時一題對一步、照題目寫；verify:true 的待辦步驟要最具體；同一步能順便驗其他待辦就在那步註明編號。pass 寫怎樣算通過，優先引用待辦的 doneWhen，沒有就寫可觀察的條件。要等外部事件或觀察期的，steps 寫事件發生時要查什麼、pass 寫觀察多久沒出事算過。',
  '2. verdicts：只判「不確定的對話」那一段的每一筆，category 只能是 可關／進行中／等我／保留，reason 寫理由。程式已分類的對話不要判。',
  '3. mismatches：只列「照待辦寫的去做會做錯事或白做」的項目：commit 主旨或對話顯示已做完、待辦卻沒結案；等待的編號已結案、卻還是等待中；下一步要做的動作已經做過；負責人或狀態跟現況明顯相反。以下都不算、不要列：未 push 筆數、未提交檔案數、落後／超前筆數這類數字過時；描述不夠詳細、格式或用字問題；wait 等的是外部事件所以沒有等待編號。每項寫 issueId、desc（哪裡不符、該改成什麼）、evidence（具體的 commit 主旨或對話標題）。沒有就給空陣列，寧缺勿濫。',
  "key 清單：order 每項 issueIds、owner、reason、title、state、next、blocks（每個 blocks 項目 id、inferred）、acceptance（steps、pass）。每個欄位都必須出現；沒有值就填 []、''，不可省略。",
];

/**
 * 組盤點 prompt（R9）。可關／進行中／等我的對話只給 id、分類、issueIds；title／preview／activeAt 只給不確定的對話（forAi='full' 另帶 handoff）；
 * 已結案待辦只給 id 與狀態；最近主旨照給。超過 TRIAGE_PROMPT_MAX 時依序裁：不確定（activeAt 最舊先）→ 已結案（尾端）→ 主旨（尾端）
 * → 已分類 id 清單（尾端）；前一類裁完才動下一類，全部裁完就停。
 * @returns {{ prompt: string, trimmed: number }} trimmed＝裁掉的總筆數
 */
export function buildTriagePrompt(snapshot, classified) {
  const snap = snapshot || {}, convById = new Map((snap.conversations || []).map((c) => [c.id, c]));
  const issues = snap.issues || {}, git = snap.git || {};
  const unc = [], cls = [];
  for (const k of classified || []) {
    const c = convById.get(k.id) || {};
    if (k.category === '不確定') {
      const o = { id: k.id, title: c.title || '', preview: c.preview || '', activeAt: c.activeAt || null };
      if (k.forAi === 'full' && c.handoff) { const h = c.handoff; o.handoff = { topic: h.topic ?? null, next: h.next || '', owner: h.owner ?? null, ask: !!h.ask, issueIds: h.issueIds || [] }; }
      const t = Date.parse(o.activeAt);
      unc.push({ line: '- ' + JSON.stringify(o), at: Number.isFinite(t) ? t : -Infinity });
    } else {
      const ids = (c.handoff && Array.isArray(c.handoff.issueIds)) ? c.handoff.issueIds : [];
      cls.push(`- ${k.id}｜${k.category}｜${ids.join(',')}`);
    }
  }
  const openLine = (i, asks) => '- ' + JSON.stringify({ id: i.id, status: i.status, owner: i.owner || '', priority: i.priority || '', next: i.next || '', waits: i.waits || [], title: i.title || '', kind: i.kind || '', doneWhen: i.doneWhen || '', asks, verify: i.verify === true });
  const openItems = issues.open || [];
  const open = openItems.map((i) => openLine(i, Array.isArray(i.asks) ? i.asks : []));
  const closed = (issues.closed || []).map((i) => `- ${i.id}｜${i.status}`);
  const subj = (git.subjects || []).map((s) => `- ${s}`);
  const gitLine = `未 push：${Number(git.unpushed) || 0} 筆；分支未發布：${git.unpublished ? '是' : '否'}；未提交變更：${Number(git.changedCount) || 0} 個檔`;
  // 依顯示順序組：每段標題固定（空段只剩標題），所以裁一筆＝少 line.length+1 個字
  const keepUnc = unc.map(() => true);
  const kept = { closed: closed.length, subj: subj.length, cls: cls.length };
  const render = () => [
    ...PROMPT_HEAD,
    '## 未結案待辦（JSON，每行一筆）', ...open,
    '## 已結案待辦（id｜狀態）', ...closed.slice(0, kept.closed),
    '## 程式已分類的對話（id｜分類｜關聯 issue）', ...cls.slice(0, kept.cls),
    '## 不確定的對話（請判定；JSON，每行一筆）', ...unc.filter((_, i) => keepUnc[i]).map((u) => u.line),
    '## git', gitLine,
    '## 最近的 commit 主旨（新的在前）', ...subj.slice(0, kept.subj),
  ].join('\n');
  let len = render().length, trimmed = 0;
  if (len > TRIAGE_PROMPT_MAX) {
    const byOld = unc.map((u, i) => [u.at, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [, i] of byOld) { if (len <= TRIAGE_PROMPT_MAX) break; keepUnc[i] = false; len -= unc[i].line.length + 1; trimmed++; }
    const tail = (k, arr) => { while (len > TRIAGE_PROMPT_MAX && kept[k] > 0) { kept[k]--; len -= arr[kept[k]].length + 1; trimmed++; } };
    tail('closed', closed); tail('subj', subj); tail('cls', cls);
    // 第 5 類（T-032 D5）：未結案待辦的待確認題，從最後一筆往前逐筆清成 []
    for (let j = open.length - 1; j >= 0 && len > TRIAGE_PROMPT_MAX; j--) {
      const cleared = openLine(openItems[j], []);
      if (cleared.length >= open[j].length) continue;
      len -= open[j].length - cleared.length; open[j] = cleared;
    }
  }
  return { prompt: render(), trimmed };
}

const timeoutText = (ms) => `逾時（${ms >= 60000 ? Math.round(ms / 60000) + ' 分鐘' : ms + ' 毫秒'}）`;
const parseJson = (t) => { try { return JSON.parse(t); } catch { return undefined; } };

/**
 * 跑一輪盤點（R9、R11）。沒帶 file：組快照（或用注入的 snapshot）→ classify → 先寫 ai.status='pending' 的新結果檔 → 跑 AI → 覆寫同一份。
 * 帶 file（重試 AI）：沿用那一份的快照與分類，只重跑 AI，覆寫那一份。AI 失敗、逾時、輸出不符 schema → ai.status='failed'＋ai.error，程式分類照留。
 * o：convs／terms／claudeHome／readFile 交給 buildSnapshot；runner／agent／settings／adapters 交給 runBackground（測試注入）；
 *    signal（job 取消）、timeoutMs（預設 BG_JOBS.triage）、onFile(file)（pending 檔寫好時呼叫，路由拿來回 {jobId, file}）。
 * @returns {Promise<{ file: string, status: 'ok'|'failed' }>}
 */
export async function runTriage(dir, o = {}) {
  const { runner, agent, settings, adapters, now = Date.now(), snapshot, convs, terms, claudeHome, readFile, file, signal, timeoutMs, onFile } = o;
  const startedAt = new Date().toISOString();
  let result;
  if (file !== undefined && file !== null) {
    if (!isResultName(file)) throw new Error('結果檔名不合法');
    const old = await readResult(dir, file);
    if (!old || !old.snapshot) throw new Error('找不到這份盤點結果');
    result = { ...old, ai: { status: 'pending', startedAt } };
  } else {
    const snap = snapshot || await buildSnapshot(dir, { convs, terms, now, claudeHome, readFile });
    const iss = snap.issues || {};
    const ctx = { issues: [...(iss.open || []), ...(iss.closed || [])], conversations: snap.conversations || [], now };
    const classified = (snap.conversations || []).map((c) => classify(c, ctx));
    result = { version: 1, dir, key: triageKey(dir), at: snap.at, snapshot: snap, classified, trimmed: 0, ai: { status: 'pending', startedAt } };
  }
  const { prompt, trimmed } = buildTriagePrompt(result.snapshot, result.classified);
  result.trimmed = trimmed;
  const name = await saveResult(dir, result, file ?? undefined);
  if (typeof onFile === 'function') { try { onFile(name); } catch { /* 呼叫端的事 */ } }
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : BG_JOBS.triage.timeoutMs;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  let timer, ai;
  try {
    const guard = new Promise((_, rej) => {
      timer = setTimeout(() => { rej(new Error(timeoutText(ms))); ctrl.abort(); }, ms); // 先定案逾時，abort 觸發的「已取消」不會蓋過它
      if (ctrl.signal.aborted) rej(new Error('已取消'));
      else ctrl.signal.addEventListener('abort', () => rej(new Error('已取消')), { once: true });
    });
    const run = runBackground('triage', { prompt, schema: TRIAGE_SCHEMA, cwd: dir, timeoutMs: ms, signal: ctrl.signal }, { runner, agent, settings, adapters });
    run.catch(() => {}); // 逾時或取消後才來的拒絕不留成未處理
    const r = await Promise.race([run, guard]);
    const data = r && r.data !== undefined ? r.data : parseJson(r && r.text);
    const errs = checkSchema(TRIAGE_SCHEMA, data);
    if (errs.length) throw new Error('AI 輸出格式不符：' + errs.slice(0, 3).join('；'));
    ai = { status: 'ok', order: orderRows(data.order).map((r) => r.item), verdicts: data.verdicts, mismatches: data.mismatches, startedAt, finishedAt: new Date().toISOString() };
  } catch (e) {
    ai = { status: 'failed', error: String((e && e.message) || e || '失敗'), startedAt, finishedAt: new Date().toISOString() };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  await saveResult(dir, { ...result, ai }, name);
  return { file: name, status: ai.status };
}

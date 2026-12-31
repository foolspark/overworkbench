// v2/core/spec/flow/rebase.js — 未開發 spec 的漂移重審（T-027）。
// S1：解析凍結時的基準 commit（resolveBase）。依序看 run.result.head → 磁碟 spec 檔頭 → steps.spec.markdown 檔頭，
// 不用 run.git.head（那是掃描當下的 HEAD）。解析出的 hash 先展開成完整 hash 再用 cat-file -e 確認；拿不到一律回 hash:null、不丟錯。
// S2：程式偵測（detect，不叫 AI）與能否重審（canRebase）。
import fs from 'node:fs';
import * as G from '../git.js';
import { isGitRepo, resolveCommit, commitExists } from '../git.js';
import { splitWhere, touchedPaths, versionDiffs, CHANGELOG_TITLE, CHANGELOG_PREV } from './render.js';

// 判讀與判讀摘要的上限（R12、R17）。這三個是實作預設、不是需求定案：日後校準只改這裡的常數
export const REBASE_TITLES_MAX = 200; // 提示詞裡「基準之後全部 commit」最多列幾筆標題
export const REBASE_SUMMARY_MAX = 2000; // 照判讀修訂／整份重跑用的判讀摘要最多幾個字（S6／S7 用）
export const REBASE_FILES_MAX = 20; // 每個漂移 commit 最多列幾個改到的檔

const HEADER_LINES = 6; // 檔頭在前幾行（render.js renderSpec 的標題＋引言兩行）；正文提到「基準 commit：」不算
const HEX = /^[0-9a-f]{4,40}$/i;

// 檔頭「基準 commit：`<hash>`」或「基準 commit：非 git 專案」→ { kind: 'hash', hash }｜{ kind: 'nogit' }｜{ kind: 'bad' }
export function parseBaseHeader(text) {
  const head = String(text || '').split(/\r?\n/).slice(0, HEADER_LINES).join('\n');
  const at = head.indexOf('基準 commit：');
  if (at < 0) return { kind: 'bad' };
  const rest = head.slice(at + '基準 commit：'.length);
  if (rest.startsWith('非 git 專案')) return { kind: 'nogit' };
  const m = rest.match(/^`([^`\n]*)`/);
  const h = m ? m[1].trim() : '';
  return HEX.test(h) ? { kind: 'hash', hash: h } : { kind: 'bad' };
}

const readText = (file) => { try { return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null; } catch { return null; } };

// → { hash: 完整 hash|null, source: 'result'|'file'|'markdown'|null, reason: 成功時 '' }
export async function resolveBase(run, project) {
  const dir = project || run?.input?.project;
  const none = (reason) => ({ hash: null, source: null, reason });
  if (!dir || !(await isGitRepo(dir))) return none('非 git 專案');
  let pick = null, bad = false;
  const saved = run?.result?.head;
  if (typeof saved === 'string' && HEX.test(saved.trim())) pick = { hash: saved.trim(), source: 'result' };
  else if (saved) bad = true;
  // 磁碟檔存在而且能解析時用它；不存在或解析不了才退到 markdown
  for (const [source, text] of [['file', () => readText(run?.result?.file)], ['markdown', () => run?.steps?.spec?.markdown || null]]) {
    if (pick) break;
    const t = text();
    if (t == null || t === '') continue;
    const p = parseBaseHeader(t);
    if (p.kind === 'nogit') return none('非 git 專案');
    if (p.kind === 'hash') pick = { hash: p.hash, source };
    else bad = true;
  }
  if (!pick) return none(bad ? '檔頭基準 commit 無法解析' : '找不到基準 commit');
  const full = await resolveCommit(dir, pick.hash);
  if (!full || !(await commitExists(dir, full))) return none('基準 commit 不存在（可能已 rebase）');
  return { hash: full, source: pick.source, reason: '' };
}

// ── 偵測（R3–R5）────────────────────────────────────────────────
const list = (a) => (Array.isArray(a) ? a : []);
const FILE_LINE = /^(.+?):(\d+)(?:-(\d+))?$/;
const LINE_ONLY = /^(\d+)(?:-(\d+))?$/;
// 基準線 where → [{ file, start, end }]：用 render.js 的共用切段（去反引號與括號註解、反斜線換 /），
// 只有行號的段沿用前一段的檔案，解析不出 file:line 的段（例如「推測」）略過
export function parseWhereRefs(where) {
  const out = [];
  let prev = null;
  for (const seg of splitWhere(where)) {
    const s = seg.replace(/^\.\//, '');
    let m = s.match(FILE_LINE), file = null, a, b;
    if (m && !/推測/.test(m[1]) && !/^https?:/.test(m[1])) [file, a, b] = [m[1], m[2], m[3]];
    else if ((m = s.match(LINE_ONLY)) && prev) [file, a, b] = [prev, m[1], m[2]];
    if (!file) continue;
    const x = Number(a), y = b ? Number(b) : x;
    out.push({ file, start: Math.min(x, y), end: Math.max(x, y) });
    prev = file;
  }
  return out;
}

const RANK = { same: 0, changed: 1, 'out-of-range': 2, missing: 3 };
// 每條 B 的 where 逐段比對 base 與 head 同一個行號範圍；多段取最嚴重的，整條沒有能解析的段＝skip
async function checkBaseline(dir, base, head, items, g) {
  const cache = new Map();
  const at = (rev, file) => { const k = `${rev}\0${file}`; if (!cache.has(k)) cache.set(k, g.lineAt(dir, rev, file)); return cache.get(k); };
  const segStatus = async ({ file, start, end }) => {
    const H = await at(head, file);
    if (!H) return 'missing';
    if (start < 1 || end > H.length) return 'out-of-range';
    const B = await at(base, file);
    if (!B || end > B.length) return 'changed';
    for (let i = start - 1; i < end; i++) if (B[i] !== H[i]) return 'changed';
    return 'same';
  };
  const out = [];
  for (const b of list(items)) {
    const where = String(b?.where ?? '');
    const refs = parseWhereRefs(where);
    let status = 'skip';
    if (refs.length) {
      status = 'same';
      for (const ref of refs) { const s = await segStatus(ref); if (RANK[s] > RANK[status]) status = s; }
    }
    out.push({ id: b?.id, where, status });
  }
  return out;
}

// → { ok, reason, base: 完整 hash|null, head: 完整 hash|null, paths: { count, commits: [{ hash: 7 碼, title, files }] }|null,
//     all: { count, titles }|null, baseline: [{ id, where, status }], versions: [{ id, file, wrote, head, level }] }
// spec 預設取 run.steps.spec.out；opts.git 可換掉 git.js 的查詢（測試計數用）
// countsOnly：列表的落後欄位只用筆數，跳過基準線比對與版號表（每筆各要十幾到二十幾次 git show），baseline／versions 回 []
export async function detect(run, project = run?.input?.project, { spec, git: g = G, countsOnly = false } = {}) {
  const dir = project || run?.input?.project;
  const sp = spec || run?.steps?.spec?.out || {};
  const fail = (reason, base = null, head = null) => ({ ok: false, reason, base, head, paths: null, all: null, baseline: [], versions: [] });
  const r = await resolveBase(run, dir);
  if (!r.hash) return fail(r.reason, null, r.reason === '非 git 專案' ? null : await g.resolveCommit(dir, 'HEAD'));
  const base = r.hash, head = await g.resolveCommit(dir, 'HEAD');
  if (!head || !(await g.isAncestor(dir, base, head))) return fail('基準不在目前分支上', base, head);
  const [pc, ac] = await Promise.all([g.commitsSince(dir, base, touchedPaths(sp), head), g.logSince(dir, base, head)]);
  if (!pc || !ac) return fail('git 查詢失敗', base, head);
  const baseline = countsOnly ? [] : await checkBaseline(dir, base, head, sp.baseline, g);
  const versions = countsOnly ? [] : versionDiffs(sp, await g.versionTable(dir, head)).map(({ id, file, wrote, head: h, level }) => ({ id, file, wrote, head: h, level }));
  return {
    ok: true, reason: '', base, head,
    paths: { count: pc.length, commits: pc.map((c) => ({ hash: c.hash.slice(0, 7), title: c.title, files: c.files })) },
    // hashes（7 碼，和 titles 同順序）：判讀時 AI 引用的 commit 要能對回這份清單（R12）
    all: { count: ac.length, titles: ac.map((c) => c.title), hashes: ac.map((c) => c.hash.slice(0, 7)) },
    baseline, versions,
  };
}

// ── 能否重審（R6、D7）──────────────────────────────────────────
// ISSUES 狀態 null／todo／wait、沒有 run.dev、沒有帶 [<ticket> 標記的 commit 才能重審
const BLOCKED = { doing: '開發中', done: '已完成', cancel: '已取消' };
export async function canRebase(run, project = run?.input?.project, issueStatus = null, { git: g = G } = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (issueStatus != null && issueStatus !== 'todo' && issueStatus !== 'wait') return no(BLOCKED[issueStatus] || `ISSUES 狀態是 ${issueStatus}`);
  if (run?.dev) return no('開發中');
  const h = await g.hasTicketCommits(project || run?.input?.project, run?.input?.ticketId);
  if (h === null) return no('查不到 commit 紀錄');
  if (h) return no('開發中');
  return { ok: true, reason: '' };
}

// ── 判讀結果（R12、R14）──────────────────────────────────────────
export const VERDICTS = ['不受影響', '需改', '已被取代'];
const isStr = (v) => typeof v === 'string';
const isStrs = (v) => Array.isArray(v) && v.every(isStr);
// 結構與 verdict 嚴格驗證：不符回錯誤文字，符合回 ''
function judgeShapeError(out) {
  if (!out || typeof out !== 'object' || Array.isArray(out)) return '判讀結果不是物件';
  for (const k of ['items', 'overturned', 'conflicts']) if (!Array.isArray(out[k])) return `判讀結果缺少 ${k} 陣列`;
  for (const [i, it] of out.items.entries()) {
    if (!it || typeof it !== 'object' || !isStr(it.id) || !it.id.trim() || !isStr(it.reason) || !isStrs(it.commits)) return `判讀結果 items 第 ${i + 1} 筆格式不對`;
    if (!VERDICTS.includes(it.verdict)) return `判讀結果 ${it.id} 的 verdict「${String(it.verdict)}」不是 ${VERDICTS.join('｜')}`;
  }
  for (const [i, o] of out.overturned.entries()) if (!o || typeof o !== 'object' || !isStr(o.decision) || !isStr(o.reason) || !isStrs(o.commits)) return `判讀結果 overturned 第 ${i + 1} 筆格式不對`;
  for (const [i, c] of out.conflicts.entries()) if (!c || typeof c !== 'object' || !isStr(c.text) || !isStrs(c.commits)) return `判讀結果 conflicts 第 ${i + 1} 筆格式不對`;
  return '';
}
// AI 引用的 hash：轉小寫、取前 7 碼，只留這次 detect.paths／detect.all 清單裡有的，其他直接丟掉、不報錯（同一個去重）
export function normalizeHashes(list, detect) {
  const ok = new Set([...(detect?.paths?.commits || []).map((c) => String(c.hash).toLowerCase().slice(0, 7)), ...(detect?.all?.hashes || []).map((h) => String(h).toLowerCase().slice(0, 7))]);
  return [...new Set((Array.isArray(list) ? list : []).map((h) => String(h).trim().toLowerCase().slice(0, 7)).filter((h) => ok.has(h)))];
}
// 判讀結果 → run.rebase 要寫的欄位 { status: 'done'|'error', judge, ratio, suggest, error }。
// acIds＝spec 解析出的全部 AC 編號：ratio 的分母是它（不是 items 筆數），沒有 AC 時 ratio=0；items 漏了任何一條 AC 就是 error、不算建議。
// 推翻決策或 ratio>1/3 建議整份重跑（rerun）；每一條都不受影響、也沒有新衝突時建議只換基準（none，不叫 AI 修訂），否則修訂（revise）；ratio 存原始數值
export function judgeOutcome(out, detect, acIds = []) {
  const bad = judgeShapeError(out);
  if (bad) return { status: 'error', judge: null, ratio: null, suggest: null, error: bad };
  const fix = (x) => ({ ...x, commits: normalizeHashes(x.commits, detect) });
  const judge = {
    items: out.items.map((it) => fix({ id: it.id.trim(), verdict: it.verdict, commits: it.commits, reason: it.reason })),
    overturned: out.overturned.map((o) => fix({ decision: o.decision.trim(), commits: o.commits, reason: o.reason })),
    conflicts: out.conflicts.map((c) => fix({ text: c.text, commits: c.commits })),
  };
  const seen = new Set(judge.items.map((it) => it.id));
  const missing = acIds.filter((id) => !seen.has(id));
  if (missing.length) return { status: 'error', judge, ratio: null, suggest: null, error: `判讀結果漏了 ${missing.join('、')}` };
  const acs = new Set(acIds);
  const hit = new Set(judge.items.filter((it) => acs.has(it.id) && it.verdict !== '不受影響').map((it) => it.id)).size;
  const ratio = acIds.length ? hit / acIds.length : 0;
  const clean = !judge.conflicts.length && judge.items.every((it) => it.verdict === '不受影響');
  return { status: 'done', judge, ratio, suggest: judge.overturned.length > 0 || ratio > 1 / 3 ? 'rerun' : clean ? 'none' : 'revise', error: null };
}

// ── 判讀摘要（R17：照判讀修訂與整份重跑共用，當 beginAdjust 的 text）──────────
// 只放需改／已被取代的條目、被推翻的決策、新衝突，每條一行；總長不超過 REBASE_SUMMARY_MAX，放不下時最後一行寫「…其餘見判讀報告」。
// 沒有任何一條可放時是固定的一行「重審：自 <from7>..<to7>，判讀無需改條目」，不會是空字串。rb＝run.rebase（{ from, to, judge }）
export const SUMMARY_MORE = '…其餘見判讀報告';
export function judgeSummary(rb) {
  const j = rb?.judge || {};
  const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const ev = (cs) => (Array.isArray(cs) && cs.length ? `（${cs.join('、')}）` : '');
  const rows = [
    ...list(j.items).filter((it) => it?.verdict === '需改' || it?.verdict === '已被取代').map((it) => `${it.verdict} ${one(it.id)}：${one(it.reason)}${ev(it.commits)}`),
    ...list(j.overturned).map((o) => `推翻 ${one(o?.decision)}：${one(o?.reason)}${ev(o?.commits)}`),
    ...list(j.conflicts).map((c) => `新衝突：${one(c?.text)}${ev(c?.commits)}`),
  ];
  if (!rows.length) return `重審：自 ${String(rb?.from || '').slice(0, 7)}..${String(rb?.to || '').slice(0, 7)}，判讀無需改條目`;
  const all = rows.join('\n');
  if (all.length <= REBASE_SUMMARY_MAX) return all;
  // 放不下：逐行放到「再放一行＋結尾」會超過為止；連第一行都放不下就截斷第一行
  const room = REBASE_SUMMARY_MAX - SUMMARY_MORE.length - 1;
  const out = [];
  let len = 0;
  for (const r of rows) {
    const add = (out.length ? 1 : 0) + r.length;
    if (len + add > room) break;
    out.push(r); len += add;
  }
  if (!out.length) out.push(rows[0].slice(0, room));
  return [...out, SUMMARY_MORE].join('\n');
}

// ── 只換基準（R10）：改寫磁碟上的 spec 檔 ─────────────────────────
// 只改兩處：檔頭的「基準 commit：`…`」與「git log <基準>..HEAD」換成 head7；變更紀錄段整段換成 lines（沒有這段就插入新段，
// 位置是 renderSpec 輸出順序中變更紀錄前一段的結尾，那些段都不在時附加在檔尾）。其他內容逐字不動。檔頭兩處缺任何一處回 null（不能改寫）
export function rewriteBase(text, head7, lines) {
  const eol = String(text).includes('\r\n') ? '\r\n' : '\n';
  const L = String(text).split(/\r?\n/);
  const n = Math.min(HEADER_LINES, L.length);
  const BASE = /(基準 commit：`)[0-9a-f]{4,40}(`)/i, LOG = /(git log )[0-9a-f]{4,40}(\.\.HEAD)/i;
  const bi = L.slice(0, n).findIndex((l) => BASE.test(l)), li = L.slice(0, n).findIndex((l) => LOG.test(l));
  if (bi < 0 || li < 0) return null;
  L[bi] = L[bi].replace(BASE, `$1${head7}$2`);
  L[li] = L[li].replace(LOG, `$1${head7}$2`);
  const sectionEnd = (i) => { let j = i + 1; while (j < L.length && !L[j].startsWith('## ')) j++; let k = j - 1; while (k > i && L[k] === '') k--; return k + 1; };
  const at = L.indexOf(`## ${CHANGELOG_TITLE}`);
  if (at >= 0) L.splice(at + 1, sectionEnd(at) - at - 1, ...lines);
  else {
    const prev = CHANGELOG_PREV.map((t) => L.indexOf(`## ${t}`)).find((i) => i >= 0);
    let pos = prev === undefined ? L.length : sectionEnd(prev);
    if (prev === undefined) while (pos > 0 && L[pos - 1] === '') pos--;
    L.splice(pos, 0, '', `## ${CHANGELOG_TITLE}`, ...lines);
  }
  return L.join(eol);
}

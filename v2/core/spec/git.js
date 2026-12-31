// v2/core/spec/git.js — 唯讀 git 查詢（目標專案）。失敗一律回空值，不丟錯：非 git 專案也要能跑完流程。
// 全部非同步（CC-65 改良 1）：同步 execFileSync 會停住伺服器的事件迴圈，git 慢（大 repo、OneDrive、防毒掃描）時所有終端與 API 都跟著卡
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// raw：不 trim（status --porcelain 行首的狀態欄有空白）
function git(dir, args, { timeout = 15000, raw = false } = {}) {
  return new Promise((resolve) => execFile('git', ['-C', dir, ...args], { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    (e, out) => resolve(e ? null : raw ? String(out) : String(out).trim())));
}
const isRepoAt = async (dir) => (await git(dir, ['rev-parse', '--is-inside-work-tree'])) === 'true';

export async function gitInfo(dir) {
  if (!(await isRepoAt(dir))) return { isRepo: false };
  const [head, branch, dirty, user, changes] = await Promise.all([
    git(dir, ['rev-parse', '--short', 'HEAD']),
    git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(dir, ['status', '--porcelain', '--untracked-files=no']),
    git(dir, ['config', 'user.name']),
    statusLines(dir), // T-015 R4：未 commit（含未追蹤）的檔案，給掃描與追問問開發環境前提
  ]);
  return { isRepo: true, head: head || '', branch: branch || '', dirty: !!dirty, user: user || '', changes };
}

export const isGitRepo = isRepoAt;

// ── 基準 commit（T-027 R1）──────────────────────────────────────
// rev（短碼、完整 hash 或 HEAD）展開成 40 碼完整 hash；不是 commit 或 git 失敗回 null
export async function resolveCommit(dir, rev) {
  if (!rev || String(rev).startsWith('-')) return null;
  const out = await git(dir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
  return out && /^[0-9a-f]{40}$/.test(out) ? out : null;
}
// cat-file -e：commit 物件存在才回 true
export async function commitExists(dir, hash) {
  if (!hash || String(hash).startsWith('-')) return false;
  return (await git(dir, ['cat-file', '-e', `${hash}^{commit}`])) !== null;
}
// 檔頭用的短碼（和 gitInfo 的 head 同一種縮寫）；失敗回 null
export async function shortHash(dir, rev) {
  if (!rev || String(rev).startsWith('-')) return null;
  return (await git(dir, ['rev-parse', '--short', rev])) || null;
}

// ── 重審偵測（T-027 R3、R4、R6）────────────────────────────────
// 全部加 -c core.quotePath=false（中文檔名原樣輸出，不是八進位跳脫加引號）；路徑查詢再加 --literal-pathspecs（路徑不當 glob）。
// 路徑一律先把反斜線換成 /。失敗照慣例回 null／不丟錯
const QP = ['-c', 'core.quotePath=false'];
const slash = (p) => String(p || '').replace(/\\/g, '/');
const safeRev = (r) => r && !String(r).startsWith('-');
// base 是不是 head 的祖先：true／false；git 失敗（含 base 不存在）也回 false
export async function isAncestor(dir, base, head = 'HEAD') {
  if (!safeRev(base) || !safeRev(head)) return false;
  return (await git(dir, [...QP, 'merge-base', '--is-ancestor', base, head])) !== null;
}
// base..HEAD 之間改到 paths 底下的 commit（新到舊）→ [{ hash: 完整 hash, title, files }]；files 是那筆 commit 改到的所有檔（--full-diff），
// 不帶 diff 內容。paths 是空陣列時回 []（不跑沒有路徑限制的 log）；失敗回 null
const REC = '\x1e', SEP = '\x1f';
export async function commitsSince(dir, base, paths = [], head = 'HEAD') {
  if (!safeRev(base) || !safeRev(head)) return null;
  const ps = [...new Set(paths.map(slash).filter(Boolean))];
  if (!ps.length) return [];
  const out = await git(dir, [...QP, '--literal-pathspecs', 'log', '--full-diff', '--name-only', `--format=${REC}%H${SEP}%s`, `${base}..${head}`, '--', ...ps]);
  if (out === null) return null;
  return out.split(REC).filter((b) => b.trim()).map((b) => {
    const [first, ...rest] = b.split(/\r?\n/);
    const [hash, title = ''] = first.split(SEP);
    return { hash: hash.trim(), title, files: rest.map((l) => l.trim()).filter(Boolean) };
  });
}
// base..HEAD 的全部 commit（新到舊）→ [{ hash, title }]；失敗回 null
export async function logSince(dir, base, head = 'HEAD') {
  if (!safeRev(base) || !safeRev(head)) return null;
  const out = await git(dir, [...QP, 'log', `--format=%H${SEP}%s`, `${base}..${head}`]);
  if (out === null) return null;
  return out.split(/\r?\n/).filter((l) => l.trim()).map((l) => { const [hash, title = ''] = l.split(SEP); return { hash: hash.trim(), title }; });
}
// rev 這個 commit 裡 file 的每一行（不含換行，去掉行尾 \r）；檔不存在或 git 失敗回 null
export async function lineAt(dir, rev, file) {
  if (!safeRev(rev) || !file) return null;
  const out = await git(dir, [...QP, 'show', `${rev}:${slash(file).replace(/^\.\//, '')}`], { raw: true });
  if (out === null) return null;
  if (out === '') return [];
  const lines = out.split('\n');
  if (out.endsWith('\n')) lines.pop();
  return lines.map((l) => l.replace(/\r$/, ''));
}
// 有沒有帶 [<ticket> 標記的 commit（和 issues.acProgress 同一個查詢，只取 1 筆；不經過 ISSUES.md 那一行）→ true／false；git 失敗回 null
export async function hasTicketCommits(dir, ticketId) {
  const id = String(ticketId || '').trim();
  if (!id) return null;
  const out = await git(dir, [...QP, 'log', '--format=%H', '--fixed-strings', `--grep=[${id} `, '-n', '1']);
  return out === null ? null : out.length > 0;
}

// git status --porcelain 的每一行（行首的狀態欄有空白，不能整段 trim）
async function statusLines(dir) {
  const out = await git(dir, ['status', '--porcelain'], { raw: true });
  return out === null ? [] : out.split(/\r?\n/).filter((l) => l.trim());
}

// ── 詳細掃描的路徑歷史（T-015 R1b）──────────────────────────────
// paths（影響分析列出的檔案或資料夾，可帶 :行號）→ 一段給 how／why 提示詞的文字：每個路徑引入它的 commit、最近 20 筆改動（訊息全文），
// docs/specs/ 裡提到它的舊 spec 的決策紀錄（D 行），CLAUDE.md 與 docs/adr/ 裡提到它的行。超過 maxChars 截斷並標出。
export async function pathHistory(dir, paths, { maxChars = 30000, maxPaths = 15 } = {}) {
  const clean = [...new Set((paths || []).map((p) => String(p || '').trim().replace(/\\/g, '/').replace(/:\d+(?:[-,]\d+)*$/, '')).filter((p) => p && !/^推測/.test(p)))].slice(0, maxPaths);
  const isRepo = await isRepoAt(dir);
  const docs = docLines(dir);
  const logs = [];
  for (const p of clean) { // 一個路徑接一個（每個路徑兩個指令並行），不一次開 30 個子行程
    logs.push(isRepo ? await Promise.all([
      git(dir, ['log', '--follow', '--diff-filter=A', '--date=short', '--format=%h %ad %an %s', '--', p]),
      git(dir, ['log', '-n', '20', '--date=short', '--format=--- %h %ad %an%n%B', '--', p]),
    ]) : null);
  }
  const parts = [];
  for (const [i, p] of clean.entries()) {
    const L = [`### ${p}`];
    if (isRepo) {
      const [added, recent] = logs[i];
      if (added) L.push(`引入：${added.split('\n').pop()}`);
      L.push(recent ? `最近的改動（新到舊）：\n${recent}` : '沒有 git 紀錄（還沒 commit 或路徑不存在）');
    }
    const base = path.posix.basename(p);
    const hits = docs.filter((d) => { const t = d.kind === 'spec' ? d.all : d.text; return t.includes(p) || (base.length > 3 && base.includes('.') && t.includes(base)); });
    const specHits = hits.filter((d) => d.kind === 'spec');
    if (specHits.length) L.push('舊 spec 的決策紀錄：', ...specHits.map((d) => `- ${d.file}：${d.text}`));
    const docHits = hits.filter((d) => d.kind === 'doc');
    if (docHits.length) L.push('文件提到的地方：', ...docHits.map((d) => `- ${d.file}:${d.line}：${d.text}`));
    parts.push(L.join('\n'));
  }
  const out = parts.join('\n\n');
  return out.length > maxChars ? out.slice(0, maxChars) + '\n…（已截斷）' : out;
}

// 舊 spec 的 D 行（docs/specs/*.md 裡「- **D」開頭的行；提到路徑的整份 spec 的 D 行都列）與 CLAUDE.md、docs/adr/*.md 的每一行
function docLines(dir) {
  const read = (rel) => { try { return fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { return null; } };
  const ls = (rel) => { try { return fs.readdirSync(path.join(dir, rel)).filter((n) => n.endsWith('.md')).map((n) => `${rel}/${n}`); } catch { return []; } };
  const out = [];
  for (const f of ls('docs/specs')) {
    const t = read(f); if (!t) continue;
    const ds = t.split(/\r?\n/).filter((l) => /^- \*\*D\d+\*\*/.test(l));
    // 整份 spec 提到路徑時，它的每一行 D 都和這個路徑有關：比對用整份內容（all），只輸出 D 行
    for (const l of ds) out.push({ kind: 'spec', file: f, text: l, all: t });
  }
  for (const f of ['CLAUDE.md', ...ls('docs/adr')]) {
    const t = read(f); if (!t) continue;
    t.split(/\r?\n/).forEach((l, i) => { if (l.trim()) out.push({ kind: 'doc', file: f, line: i + 1, text: l.trim() }); });
  }
  return out;
}

// 近 N 天的 commit 與改到的檔案；太長就截斷（給 AI 當背景，不是全部真相）
export async function recentLog(dir, { days = 30, maxChars = 8000 } = {}) {
  let out = await git(dir, ['log', `--since=${days}.days`, '--date=short', '--name-status', '--format=%n%h %ad %s', '-n', '150']);
  if (out === null) return '';
  if (!out) out = (await git(dir, ['log', '--date=short', '--name-status', '--format=%n%h %ad %s', '-n', '20'])) || '';
  return out.length > maxChars ? out.slice(0, maxChars) + '\n…（已截斷）' : out;
}

// ── why 紀錄的來源查證（T-007 R1、D14、D15）──────────────────────
// source 一條可以有多個來源，用「；」「;」「、」「,」分隔；每個來源認成 file:line[-line]／PR 號／commit SHA，都不是就 unknown。
// 查證結果 verified：true＝查到引入的 commit；false＝來源查不到（檔案不存在、超過檔尾、repo 裡沒有這個 SHA）；
// null＝沒查證（非 git 專案、PR 號、unknown、還沒 commit 的行）。commit 一律存完整 SHA，顯示時才取前 7 碼。
const FILE_RE = /^(.+?):(\d+)(?:-(\d+))?$/;
const PR_RE = /^(?:#|PR\s*)(\d+)$/i;
const SHA_RE = /^[0-9a-f]{7,40}$/i;

// exists(file)：有給時，檔名本身含分隔符（「列表分組、防重號.md:140」）就併回同一個來源（CC-46）；
// 「file:82,141」後面的純行號認成同一個檔的另一行
export function parseSources(source, exists) {
  const parts = String(source ?? '').split(/([；;、,])/);
  const clean = (t) => t.trim().replace(/^`|`$/g, '');
  const normFile = (f) => f.replace(/\\/g, '/').replace(/^\.\//, '');
  const pieces = []; // { text, from }：from＝這段從 parts 的第幾格開始
  for (let i = 0; i < parts.length; i += 2) {
    const text = clean(parts[i]);
    const prev = pieces.length ? parseOne(pieces[pieces.length - 1].text) : null;
    if (prev?.kind === 'file' && parts[i - 1] === ',' && /^\d+(?:-\d+)?$/.test(text)) {
      pieces.push({ text: `${prev.file}:${text}`, from: i });
      continue;
    }
    // 往回併：從最前面那段開始試，併起來剛好是存在的檔案就換成那一個
    const j = exists ? pieces.findIndex((p) => {
      const m = clean(parts.slice(p.from, i + 1).join('')).match(FILE_RE);
      return m && exists(normFile(m[1]));
    }) : -1;
    if (j >= 0) {
      const from = pieces[j].from;
      pieces.length = j;
      pieces.push({ text: clean(parts.slice(from, i + 1).join('')), from });
    } else pieces.push({ text, from: i });
  }
  return pieces.map((p) => p.text).filter(Boolean).map(parseOne);

  function parseOne(raw) {
    let m = raw.match(PR_RE);
    if (m) return { raw, kind: 'pr', pr: Number(m[1]) };
    if (SHA_RE.test(raw) && /[a-f]/i.test(raw)) return { raw, kind: 'sha', sha: raw.toLowerCase() };
    m = raw.match(FILE_RE);
    if (m) {
      const start = Number(m[2]), end = m[3] ? Number(m[3]) : start;
      return { raw, kind: 'file', file: normFile(m[1]), start: Math.min(start, end), end: Math.max(start, end) };
    }
    return { raw, kind: 'unknown' };
  }
}

// 一個 commit 的主旨與日期（查不到回 null）
async function commitInfo(dir, sha) {
  const out = await git(dir, ['log', '-1', '--format=%H%x00%s%x00%ad', '--date=short', sha]);
  if (!out) return null;
  const [commit, subject, date] = out.split('\0');
  return { commit, subject, date };
}

// blame 範圍內最早的 commit（最接近「引入那段程式」）：依 author-time，同秒時看誰是祖先
async function earliestInRange(dir, file, start, end) {
  const out = await git(dir, ['blame', '--porcelain', '-w', '-L', `${start},${end}`, '--', file]);
  if (out === null) return { error: true };
  const times = new Map();
  let cur = null;
  for (const line of out.split('\n')) {
    const h = line.match(/^([0-9a-f]{40}) \d+ \d+/);
    if (h) { cur = h[1]; if (!times.has(cur)) times.set(cur, null); continue; }
    const t = line.match(/^author-time (\d+)/);
    if (t && cur) times.set(cur, Number(t[1]));
  }
  const shas = [...times.keys()].filter((s) => !/^0+$/.test(s));
  if (!shas.length) return { uncommitted: true };
  const t = (s) => times.get(s) ?? 0;
  const min = Math.min(...shas.map(t));
  // 同秒的候選才要問誰是祖先：逐一比，祖先留下
  let best = null;
  for (const s of shas.filter((x) => t(x) === min)) {
    if (!best || (await git(dir, ['merge-base', '--is-ancestor', s, best])) !== null) best = s;
  }
  return { sha: best };
}

async function traceRef(dir, ref, isRepo) {
  if (ref.kind === 'pr') return { ...ref, verified: null, note: 'PR 號不查證' };
  if (ref.kind === 'unknown') return { ...ref, verified: null, note: '認不出來源格式' };
  if (!isRepo) return { ...ref, verified: null, note: '不是 git 專案，未查證' };
  if (ref.kind === 'sha') {
    if ((await git(dir, ['cat-file', '-e', `${ref.sha}^{commit}`])) === null) return { ...ref, verified: false, note: 'repo 裡沒有這個 commit' };
    const info = await commitInfo(dir, ref.sha);
    return info ? { ...ref, verified: true, ...info } : { ...ref, verified: false, note: 'repo 裡沒有這個 commit' };
  }
  // file:line
  let text;
  try { text = fs.readFileSync(path.join(dir, ref.file), 'utf8'); } catch { return { ...ref, verified: false, note: '檔案不存在' }; }
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  if (ref.start < 1 || ref.end > lines) return { ...ref, verified: false, note: `超過檔尾（共 ${lines} 行）` };
  const tracked = (await git(dir, ['ls-files', '--error-unmatch', '--', ref.file])) !== null;
  if (!tracked) return { ...ref, verified: null, note: '尚未 commit' };
  const e = await earliestInRange(dir, ref.file, ref.start, ref.end);
  if (e.uncommitted) return { ...ref, verified: null, note: '尚未 commit' };
  const info = e.sha && await commitInfo(dir, e.sha);
  return info ? { ...ref, verified: true, ...info } : { ...ref, verified: false, note: 'git blame 查不到' };
}

// 一條 whyRecord 的 source → { refs, verified, commit, subject, date, note }；摘要取第一個查到的 ref，
// 都沒查到時有任何一個 false 就是 false，否則 null。失敗一律回空值，不丟錯
export async function traceSource(dir, source) {
  let refs = [];
  try {
    const isRepo = await isRepoAt(dir);
    refs = await Promise.all(parseSources(source, (f) => fs.existsSync(path.join(dir, f))).map((r) => traceRef(dir, r, isRepo)));
  } catch { refs = []; }
  const ok = refs.find((r) => r.verified === true);
  if (ok) return { refs, verified: true, commit: ok.commit, subject: ok.subject, date: ok.date, note: '' };
  const bad = refs.find((r) => r.verified === false);
  if (bad) return { refs, verified: false, commit: '', subject: '', date: '', note: bad.note };
  return { refs, verified: null, commit: '', subject: '', date: '', note: refs.map((r) => r.note).filter(Boolean)[0] || (refs.length ? '' : '沒有來源') };
}

// ── 基準 commit 的版號表（T-010 R2、D3）──────────────────────────
// 讀 head 這個 commit 裡所有 package.json／plugin.json 的 version，一個檔一筆 { file, version }（file 是正斜線相對路徑）。
// 只有 Claude 端（路徑含 .claude-plugin/）那筆帶 name 別名：App 端 plugin.json 的 name 是中文顯示名，不拿來比對。失敗回 []。
export async function versionTable(dir, head) {
  if (!head) return [];
  const files = await git(dir, ['ls-tree', '-r', '--name-only', head]);
  if (!files) return [];
  const out = [];
  const list = files.split('\n').map((f) => f.trim()).filter((f) => /(^|\/)(package|plugin)\.json$/.test(f));
  const shown = [];
  for (let i = 0; i < list.length; i += 8) shown.push(...await Promise.all(list.slice(i, i + 8).map((file) => git(dir, ['show', `${head}:${file}`])))); // 一次最多 8 個子行程
  for (const [i, file] of list.entries()) {
    let j = null;
    try { j = JSON.parse(shown[i] || ''); } catch { continue; }
    if (!j || typeof j.version !== 'string' || !j.version.trim()) continue;
    out.push({ file, version: j.version.trim(), ...(file.includes('.claude-plugin/') && typeof j.name === 'string' && j.name.trim() ? { name: j.name.trim() } : {}) });
  }
  // CC-141：CI 有 version-guard（功能 PR 不准改版號）時，根目錄 package.json 標 releaseOnly，spec 不能寫升它的 AC
  const root = out.find((v) => v.file === 'package.json');
  if (root && (await git(dir, ['grep', '-l', '-F', 'version-guard', head, '--', '.github/workflows']))) root.releaseOnly = true;
  return out;
}

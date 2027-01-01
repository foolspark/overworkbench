// v2/core/codeql/codeql.js — 修正清單（CC-149 先行版，不經 spec）：純邏輯＋gh／git／CodeRabbit API 呼叫。
// 流程：collect（App 開啟時背景、或面板按重新整理）→ 面板列出、使用者勾選或自動挑 → start（依目標分支拆組，各開一個拋棄式 worktree）
//   → 每組一個對話，AI 判定並修正、寫判定檔 → pr --run（push、開 PR 或回覆 PR 的審查串）。
// 來源：main 的 CodeQL open 告警、CodeRabbit Deep Scan（有存 key 才抓）、每張開著的 PR 新增的 CodeQL 告警與 CodeRabbit 未解決審查串。
// 避免重複修正：修正中（開著的 run 認領）、已在 PR（開著的工具 PR 表格列過）的不再被選；不同來源指同一處的合併成一筆（dupOf）。
// 誤報清單以 PR 描述上看得到的「判為誤報」表格為準：使用者合併前刪掉某一列＝不同意那筆，下次 collect 就不會關它。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as keystore from '../keystore.js';
import { DATA_DIR } from '../paths.js';

export const BRANCH_PREFIX = 'fix/codeql-';
export const FP_HEAD = '### 判為誤報';
export const FIXED_HEAD = '### 已修正';
export const OPEN_HEAD = '### 未修正（維持 open）';
export const MARK_START = '<!-- cc-codeql:start -->';
export const MARK_END = '<!-- cc-codeql:end -->';
export const CR_ACCOUNT = 'coderabbit:key'; // 系統憑證庫裡的 CodeRabbit User API key
export const WT_DIR = path.join(DATA_DIR, 'codeql-wt'); // 拋棄式 worktree 放這裡（工作台資料根，不散到 repo 旁邊）
const CR_URL = 'https://api.coderabbit.ai';
const COMMENT_MAX = 280; // GitHub 的 dismissed_comment 上限
const PR_MAX = 20; // 一次最多看幾張開著的 PR（已合併的也是）
const MERGED_DAYS = 14; // 已合併 PR 上沒解決的 CodeRabbit 意見，只收最近幾天合併的
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const list = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (x == null ? '' : String(x));
const SEC = { critical: 4, high: 3, medium: 2, low: 1 };
const SEV = { error: 3, warning: 2, note: 1 };
const cweOf = (s) => { const m = /cwe-0*(\d+)/i.exec(str(s)); return m ? `CWE-${m[1]}` : ''; };

// ── 各來源 → 清單項目 { key, src, rule, severity, rank, title, path, line, endLine, message, url, cwe, target, … } ──
// target：{ kind: 'main' } 或 { kind: 'pr', pr, head, url, title }
const MAIN = { kind: 'main' };
/** CodeQL 告警：key＝告警編號 */
export function fromCodeql(a, target = MAIN) {
  const inst = a.most_recent_instance || {}, loc = inst.location || {};
  return {
    key: String(a.number), src: 'codeql', rule: str(a.rule?.id), severity: str(a.rule?.security_severity_level || a.rule?.severity),
    rank: (SEC[a.rule?.security_severity_level] || 0) * 10 + (SEV[a.rule?.severity] || 0),
    title: str(a.rule?.description), path: str(loc.path), line: loc.start_line || 0, endLine: loc.end_line || loc.start_line || 0,
    message: str(inst.message?.text), url: str(a.html_url), cwe: list(a.rule?.tags).map(cweOf).find(Boolean) || '', target,
  };
}
/** CodeRabbit Deep Scan 發現：key＝ds:<id> */
export function fromDeepScan(f) {
  return {
    key: `ds:${f.id}`, src: 'deepscan', rule: `deepscan/${str(f.category || f.cwe || 'finding')}`, severity: str(f.severity),
    rank: (SEC[f.severity] || 0) * 10 + 2, title: str(f.title), path: str(f.file_path), line: f.start_line || 0, endLine: f.end_line || f.start_line || 0,
    message: [str(f.description), f.recommendation ? `建議：${f.recommendation}` : '', f.reachability ? `可達性：${f.reachability}` : ''].filter(Boolean).join('\n'),
    url: str(f.fix_pr_url), cwe: cweOf(f.cwe), target: MAIN,
  };
}
// CodeRabbit 留言是 HTML＋markdown：拿掉註解、圖片與標籤，留文字（含「Prompt for AI Agents」那段）
export const cleanReview = (body) => str(body).replace(/<!--[\s\S]*?-->/g, '').replace(/<picture>[\s\S]*?<\/picture>/g, '').replace(/<img[^>]*>/g, '')
  .replace(/<\/?(details|summary|dl|dd|dt|br|h\d|p|div|sub|sup|b|strong|em|i|code|blockquote)[^>]*>/gi, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
// CodeRabbit 留言開頭的嚴重度標記（「_⚠️ Potential issue_ | _🟠 Major_」）；沒有就看類型
const CR_LEVELS = [[/critical/i, 4, 'critical'], [/major/i, 3, 'major'], [/minor/i, 2, 'minor'], [/trivial|nitpick/i, 1, 'trivial'], [/potential issue/i, 3, 'major'], [/refactor suggestion/i, 2, 'minor']];
export function crLevel(body) {
  const head = str(body).split('\n').slice(0, 4).join('\n');
  for (const [re, lvl, name] of CR_LEVELS) if (re.test(head)) return { lvl, name };
  return { lvl: 2, name: 'minor' };
}
// 開頭的等級列已轉成 rank，訊息裡拿掉：舊版「_⚠️ Potential issue_ | _🟠 Major_」、新版（去掉圖示後）「** Minor** · **類別** · **…**」。
// 只看第一行、每段內容不含分隔字元（_／*），比對不會回溯（CodeQL js/redos）
const LEVEL_LINE = /^(?:_[^_\n]*_(?:[ \t]*\|[ \t]*_[^_\n]*_)*|\*\*[^*\n]*\*\*(?:[ \t]*·[ \t]*\*\*[^*\n]*\*\*)+)[ \t]*$/;
export function stripLevelLine(text) {
  const i = text.indexOf('\n'), first = i < 0 ? text : text.slice(0, i);
  return LEVEL_LINE.test(first) ? (i < 0 ? '' : text.slice(i + 1).replace(/^\n+/, '')) : text;
}
/** CodeRabbit 審查串（GraphQL reviewThreads 的一筆）：key＝cr:<第一則留言的 databaseId> */
export function fromReviewThread(t, target) {
  const c = t.comments?.nodes?.[0] || {}, lv = crLevel(c.body);
  return {
    key: `cr:${c.databaseId}`, src: 'coderabbit', rule: 'coderabbit/review', severity: lv.name, rank: lv.lvl * 10 + 1,
    title: 'CodeRabbit 審查意見', path: str(t.path), line: t.line || t.originalLine || 0, endLine: t.line || t.originalLine || 0,
    message: stripLevelLine(cleanReview(c.body)), url: str(c.url), cwe: '', target, threadId: str(t.id), commentId: c.databaseId,
  };
}
export const isCodeRabbit = (t) => /^coderabbitai/.test(str(t.comments?.nodes?.[0]?.author?.login));

const sameTarget = (a, b) => a.target?.kind === b.target?.kind && (a.target?.kind !== 'pr' || a.target.pr === b.target.pr);
/** 不同來源指同一處的合併：同目標、同檔、行號差 ≤ 2，且同一個 CWE 或其中一筆是 CodeRabbit 意見。
 * 嚴重度高的當主項，其他標 dupOf（主項的 dups 列出它們）。回同一個陣列（已就地標好） */
export function dedupe(items) {
  const order = [...items].sort((x, y) => y.rank - x.rank || x.key.localeCompare(y.key, 'en', { numeric: true }));
  const prim = [];
  for (const it of order) {
    delete it.dupOf; it.dups = [];
    const p = prim.find((q) => q.src !== it.src && sameTarget(q, it) && q.path && q.path === it.path && Math.abs((q.line || 0) - (it.line || 0)) <= 2
      && ((q.cwe && q.cwe === it.cwe) || q.src === 'coderabbit' || it.src === 'coderabbit'));
    if (p) { it.dupOf = p.key; p.dups.push(it.key); } else prim.push(it);
  }
  return items;
}

// 表格儲存格：不換行、| 改全形（解析時才不會切錯）
const cell = (s) => str(s).replace(/\|/g, '｜').replace(/\s*\n\s*/g, ' ').trim();
const loc = (it) => `\`${cell(it.path)}${it.line ? `:${it.line}` : ''}\``;
const ref = (it) => (it.url ? `[${it.key}](${it.url})` : `[${it.key}]`); // 不用 #12：GitHub 會把它連成同號的 issue／PR

/** PR 描述裡工具區塊（MARK_START～MARK_END）；沒有標記時整份都算（舊版 fix/codeql-* PR） */
export function toolBlock(body) {
  const b = str(body), i = b.indexOf(MARK_START);
  if (i < 0) return b;
  const j = b.indexOf(MARK_END, i);
  return b.slice(i + MARK_START.length, j < 0 ? undefined : j);
}
/** 工具區塊裡表格的 key（`| [12](…) |`、`| [ds:…] |` 開頭的列）；section 給定時只看那一段（到下一個標題為止） */
export function tableAlerts(body, section = null) {
  return tableRows(body, section).map(({ key, line }) => {
    const cells = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    return { key, reason: cells[cells.length - 1] || '' };
  });
}
/** 同上，但回原始列文字 { key, line }（同一張 PR 再跑一批時沿用前面批次的列） */
function tableRows(body, section) {
  let text = toolBlock(body);
  if (section) {
    const i = text.indexOf(section);
    if (i < 0) return [];
    text = text.slice(i + section.length);
    const j = text.search(/\n#{1,3} /);
    if (j >= 0) text = text.slice(0, j);
  }
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(), m = /^\|\s*\[([^\]]+)\]/.exec(line);
    if (m) out.push({ key: m[1], line });
  }
  return out;
}
/** 開著的工具 PR 描述 → { key: { url, section: 'fixed'|'fp'|'open', reason } } */
export function claimsOf(prs) {
  const out = {};
  for (const p of prs) for (const [section, head] of [['fixed', FIXED_HEAD], ['fp', FP_HEAD], ['open', OPEN_HEAD]])
    for (const r of tableAlerts(p.body, head)) out[r.key] = { url: str(p.url), pr: p.number, section, reason: r.reason };
  return out;
}

const keyOf = (t) => str(t?.key ?? t?.n);
/** 主項的判定套到它的重複項上（重複項自己有判定就用自己的） */
export function expandTriage(batch, triage) {
  const byKey = new Map(list(triage?.items).map((t) => [keyOf(t), t]));
  const out = list(triage?.items).map((t) => ({ ...t, key: keyOf(t) }));
  for (const it of list(batch?.items)) {
    if (!it.dupOf || byKey.has(it.key)) continue;
    const p = byKey.get(it.dupOf);
    if (p) out.push({ ...p, key: it.key, reason: `同 ${it.dupOf}：${str(p.reason)}` });
  }
  return { ...triage, items: out };
}
/** 檢查 AI 寫的 triage 是否涵蓋整批（重複項可省略，跟主項）且欄位齊全。回錯誤字串陣列 */
export function checkTriage(batch, triage) {
  const errs = [], byKey = new Map(), items = list(batch?.items);
  for (const t of list(triage?.items)) byKey.set(keyOf(t), t);
  // 重複項可以省略（跟主項同判定），但主項或重複項有一邊是 CodeRabbit 時不行：併在一起只因位置相近，
  // 講的可能是不同問題，而 CodeRabbit 會收到以它的判定寫的回覆
  const crPair = (it) => it.src === 'coderabbit' || items.find((x) => x.key === it.dupOf)?.src === 'coderabbit';
  for (const it of items) {
    const t = byKey.get(it.key);
    if (!t) {
      if (!it.dupOf) errs.push(`${it.key}（${it.rule}）沒有判定`);
      else if (crPair(it)) errs.push(`${it.key}（${it.rule}，${it.dupOf} 的重複項）和 CodeRabbit 併在一起，要單獨寫判定`);
      continue;
    }
    if (!['fp', 'real', 'unsure'].includes(t.verdict)) errs.push(`${it.key} 的 verdict 要是 fp／real／unsure`);
    if (!str(t.reason).trim()) errs.push(`${it.key} 沒寫理由（reason）`);
    if (t.fixed !== undefined && typeof t.fixed !== 'boolean') errs.push(`${it.key} 的 fixed 要是 true 或 false（不是字串）`);
    if (t.verdict !== 'fp' && t.fixed && !str(t.fix).trim()) errs.push(`${it.key} 標了 fixed 卻沒寫修法（fix）`);
  }
  for (const k of byKey.keys()) if (!list(batch?.items).some((it) => it.key === k)) errs.push(`${k} 不在這一批裡`);
  return errs;
}

const SRC = { codeql: 'CodeQL', deepscan: 'Deep Scan', coderabbit: 'CodeRabbit' };
/** 由批次＋triage（已 expand）組 PR 標題與工具區塊（含首尾標記）。
 *  prev＝同一張 PR 現在的描述：前面批次還留著的列照抄（這批沒碰到的 key；使用者刪掉的列不會回來） */
export function prBody(batch, triage, prev = null) {
  const byKey = new Map(list(triage?.items).map((t) => [keyOf(t), t]));
  const rows = list(batch.items).map((it) => ({ ...it, t: byKey.get(it.key) || {} }));
  const fixed = rows.filter((r) => r.t.verdict !== 'fp' && r.t.fixed);
  const fp = rows.filter((r) => r.t.verdict === 'fp');
  const open = rows.filter((r) => r.t.verdict !== 'fp' && !r.t.fixed);
  const mine = new Set(rows.map((r) => r.key));
  const kept = (head) => (prev == null ? [] : tableRows(prev, head).filter((x) => !mine.has(x.key)).map((x) => x.line));
  const sect = {
    fixed: [...kept(FIXED_HEAD), ...fixed.map((r) => `| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${r.t.verdict === 'unsure' ? '不確定，保守修正' : '真問題'} | ${cell(r.t.fix)} |`)],
    fp: [...kept(FP_HEAD), ...fp.map((r) => `| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${cell(r.t.reason)} |`)],
    open: [...kept(OPEN_HEAD), ...open.map((r) => `| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${cell(r.t.reason)} |`)],
  };
  const rules = [...new Set(rows.map((r) => r.rule))];
  const title = `fix(codeql): 處理 ${rules.slice(0, 2).join('、')}${rules.length > 2 ? ' 等' : ''} ${rows.length} 筆告警（${batch.date}）`;
  const srcs = [...new Set(rows.map((r) => SRC[r.src] || r.src))].join('、');
  const L = [MARK_START, `## 自動修正（${batch.date}，來源：${srcs}）`, ''];
  L.push(`本批 ${rows.length} 筆，修正 ${fixed.length}、判為誤報 ${fp.length}、未修正 ${open.length}。`, '');
  const earlier = sect.fixed.length + sect.fp.length + sect.open.length - rows.length;
  if (earlier) L.push(`下表另含之前批次的 ${earlier} 筆。`, '');
  L.push(FIXED_HEAD, '');
  if (sect.fixed.length) L.push('| 項目 | 規則 | 位置 | 判定 | 修法 |', '| --- | --- | --- | --- | --- |', ...sect.fixed);
  else L.push('無');
  L.push('', FP_HEAD, '', '合併這個 PR＝同意下表的告警在 GitHub／CodeRabbit 上以「誤報」關閉（下次執行工具時關閉；CodeRabbit 審查串：審核中 PR 上的已直接回覆並解決，已合併 PR 上的在這個 PR 合併後解決）；不同意哪一筆，合併前把那一列刪掉。', '');
  if (sect.fp.length) L.push('| 項目 | 規則 | 位置 | 理由 |', '| --- | --- | --- | --- |', ...sect.fp);
  else L.push('無');
  L.push('', OPEN_HEAD, '');
  if (sect.open.length) L.push('| 項目 | 規則 | 位置 | 原因 |', '| --- | --- | --- | --- |', ...sect.open);
  else L.push('無');
  if (str(triage?.tests).trim()) L.push('', '### 測試', '', cell(triage.tests));
  L.push(MARK_END);
  return { title, body: L.join('\n') + '\n' };
}
/** 把工具區塊放進既有 PR 描述：已有就換掉，沒有就接在最後 */
export function mergeBody(old, block) {
  const b = str(old), i = b.indexOf(MARK_START), j = b.indexOf(MARK_END);
  if (i >= 0 && j > i) return b.slice(0, i) + block.trimEnd() + b.slice(j + MARK_END.length);
  return (b.trimEnd() ? b.trimEnd() + '\n\n' : '') + block;
}
/** 回覆 CodeRabbit 審查串的文字 */
export function replyText(t) {
  if (t.verdict === 'fp') return `判為不需修改：${str(t.reason)}（自動修正工具）`;
  if (t.fixed) return `已修正：${str(t.fix)}（自動修正工具）`;
  return `未修正：${str(t.reason)}（自動修正工具，留給人處理）`;
}

/** dismiss 用的說明（≤ 280 字） */
export const dismissComment = (pr, reason) => { const s = `誤報（自動修正 PR ${pr}）：${cell(reason)}`; return s.length > COMMENT_MAX ? s.slice(0, COMMENT_MAX - 1) + '…' : s; };

/** fix/codeql-<日期>，撞名就加 -2、-3… */
export function branchName(date, taken) {
  const base = `${BRANCH_PREFIX}${date}`, has = (b) => taken.includes(b);
  if (!has(base)) return base;
  for (let i = 2; ; i++) if (!has(`${base}-${i}`)) return `${base}-${i}`;
}

export const today = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

/** 每筆的狀態：修正中（開著的 run 認領）＞已處理（run 做完、清單還沒重抓）＞已在 PR（開著的工具 PR 表格列過；「未修正」那段除外）＞待修 */
export function statusOf(item, runs, inbox) {
  const run = runs.find((r) => r.status === 'open' && r.items.some((x) => x.key === item.key));
  if (run) return { status: 'fixing', run: run.id };
  const done = runs.find((r) => r.status === 'done' && r.doneAt > (inbox.fetchedAt || '') && r.items.some((x) => x.key === item.key));
  if (done) return { status: 'done', url: done.prUrl };
  const c = inbox.claims?.[item.key];
  if (c && c.section !== 'open') return { status: 'inpr', url: c.url };
  return c ? { status: 'todo', note: `之前未修正：${c.reason}`, url: c.url } : { status: 'todo' };
}

// ── 外部指令 ──
// CC_GH_BIN：測試用假 gh（v2/test/fake-gh.cjs）；指到 .js／.cjs／.mjs 時用目前的 node 執行
function ghCmd() {
  const bin = process.env.CC_GH_BIN || 'gh';
  return /\.(c|m)?js$/i.test(bin) ? [process.execPath, [bin]] : [bin, []];
}
const run = (cmd, args, cwd, input) => execFileSync(cmd, args, { cwd, encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
const errText = (e) => str(e.stderr || e.message).trim();
export const gh = (cwd, args, input) => { const [cmd, pre] = ghCmd(); try { return run(cmd, [...pre, ...args], cwd, input); } catch (e) { throw new Error(`gh ${args.slice(0, 2).join(' ')} 失敗：${errText(e)}`); } };
export const git = (cwd, args) => { try { return run('git', ['-c', 'core.quotePath=false', ...args], cwd); } catch (e) { throw new Error(`git ${args[0]} 失敗：${errText(e)}`); } };
const jsonLines = (out) => out.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

export const openAlerts = (cwd, ref = null) => jsonLines(gh(cwd, ['api', '--paginate', `repos/{owner}/{repo}/code-scanning/alerts?state=open&tool_name=CodeQL&per_page=100${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`, '--jq', '.[]']));
/** PR 上的 open 告警：依 workflow 寫法，CodeQL 掃的是 refs/pull/N/head 或 /merge，兩個都查、依編號合併 */
const prAlerts = (cwd, n) => [...new Map(['head', 'merge'].flatMap((r) => openAlerts(cwd, `refs/pull/${n}/${r}`)).map((a) => [String(a.number), a])).values()];
const prList = (cwd, state, fields) => list(JSON.parse(gh(cwd, ['pr', 'list', '--state', state, '--limit', '100', '--json', fields]) || '[]'));
/** 帶工具區塊的 PR（或舊版 fix/codeql-* 分支） */
export const isToolPr = (p) => str(p.headRefName).startsWith(BRANCH_PREFIX) || str(p.body).includes(MARK_START);
export const toolPrs = (cwd, state) => prList(cwd, state, 'number,headRefName,body,url').filter(isToolPr);
export function dismiss(cwd, n, comment) {
  gh(cwd, ['api', '-X', 'PATCH', `repos/{owner}/{repo}/code-scanning/alerts/${n}`, '-f', 'state=dismissed', '-f', 'dismissed_reason=false positive', '-f', `dismissed_comment=${comment}`]);
}
export const defaultBranch = (cwd) => gh(cwd, ['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']).trim() || 'main';
export function repoName(cwd) { const r = JSON.parse(gh(cwd, ['repo', 'view', '--json', 'owner,name'])); return { owner: r.owner?.login || r.owner, name: r.name }; }

const THREADS_Q = 'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine comments(first:1){nodes{databaseId url body author{login}}}}}}}}';
export function reviewThreads(cwd, repo, n) {
  const out = JSON.parse(gh(cwd, ['api', 'graphql', '-f', `query=${THREADS_Q}`, '-f', `owner=${repo.owner}`, '-f', `name=${repo.name}`, '-F', `n=${n}`]));
  return list(out?.data?.repository?.pullRequest?.reviewThreads?.nodes);
}
const RESOLVE_Q = 'mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}';
export const resolveThread = (cwd, id) => gh(cwd, ['api', 'graphql', '-f', `query=${RESOLVE_Q}`, '-f', `id=${id}`]);
export const replyComment = (cwd, pr, commentId, body) => gh(cwd, ['api', '-X', 'POST', `repos/{owner}/{repo}/pulls/${pr}/comments/${commentId}/replies`, '-f', `body=${body}`]);

// ── CodeRabbit Deep Scan（User API key 只在系統憑證庫；只在這個行程的記憶體、不印、不上命令列） ──
// CC_CODERABBIT_URL 只收本機位址（測試用）：key 不可能被送到別的服務
export function crBase(env = process.env) {
  const o = env.CC_CODERABBIT_URL;
  if (!o) return CR_URL;
  let u; try { u = new URL(o); } catch { throw new Error('CC_CODERABBIT_URL 不是網址'); }
  if (!/^https?:$/.test(u.protocol) || !LOOPBACK.has(u.hostname)) throw new Error('CC_CODERABBIT_URL 只接受本機位址（測試用）');
  return u.href.replace(/\/$/, '');
}
/** 讀 key：回 { key } 或 { skip: 原因 }（讀不到不當成錯誤，只略過 Deep Scan） */
export async function crKey(ks = keystore) {
  try { const key = await ks.get(CR_ACCOUNT); return key ? { key } : { skip: '沒存 CodeRabbit API key，略過 Deep Scan' }; }
  catch (e) { return { skip: `讀不到 CodeRabbit API key（${e.message}），略過 Deep Scan` }; }
}
const crFetch = (key, p, init = {}) => fetch(`${crBase()}${p}`, { ...init, headers: { 'x-coderabbitai-api-key': key, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
/** 這個 repo 的 open Deep Scan 發現（repo_name 比對 owner/name 或 name） */
export async function deepScanFindings(key, repo) {
  const want = [`${repo.owner}/${repo.name}`.toLowerCase(), repo.name.toLowerCase()];
  const out = [];
  let cursor = '';
  for (let i = 0; i < 50; i++) {
    const res = await crFetch(key, `/v1/security/findings?state=open&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (!res.ok) throw new Error(`CodeRabbit 列發現失敗（HTTP ${res.status}）`);
    const j = await res.json();
    out.push(...list(j.items).filter((f) => want.includes(str(f.repo_name).toLowerCase())));
    if (!j.next_cursor) break;
    cursor = j.next_cursor;
  }
  return out;
}
/** 以誤報關閉 Deep Scan 發現；409（已經不是 open）也算完成 */
export async function dismissFinding(key, id) {
  const res = await crFetch(key, `/v1/security/findings/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ state: 'dismissed', dismiss_reason: 'false_positive' }) });
  if (!res.ok && res.status !== 409) throw new Error(`HTTP ${res.status}`);
}

// ── 狀態檔：目標 repo 的 .git/cc-codeql/（所有 worktree 共用；不進 commit） ──
// inbox.json 清單、state.json 已處理的合併 PR、runs/<id>.json 每次修正（含項目）、runs/<id>.triage.json AI 判定
export function stateDir(cwd) {
  const common = git(cwd, ['rev-parse', '--git-common-dir']).trim();
  const d = path.join(path.resolve(cwd, common), 'cc-codeql');
  fs.mkdirSync(path.join(d, 'runs'), { recursive: true });
  return d;
}
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
const writeJson = (f, v) => { fs.writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 2) + '\n'); fs.renameSync(`${f}.tmp`, f); };
const slash = (p) => p.replace(/\\/g, '/');
const mainTop = (cwd) => path.dirname(path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir']).trim())); // worktree 裡也回主 repo
export function readRuns(sd) {
  const d = path.join(sd, 'runs');
  return fs.readdirSync(d).filter((f) => /^[\w-]+\.json$/.test(f) && !f.endsWith('.triage.json')).map((f) => readJson(path.join(d, f), null)).filter(Boolean)
    .sort((a, b) => str(b.createdAt).localeCompare(str(a.createdAt)));
}
const runFile = (sd, id) => path.join(sd, 'runs', `${id}.json`);
export const triageFile = (sd, id) => path.join(sd, 'runs', `${id}.triage.json`);

function cleanCheck(top) {
  const dirty = git(top, ['status', '--porcelain', '--untracked-files=no']).trim();
  return dirty ? `工作目錄有未 commit 的修改，先 commit 或收起來再跑：\n${dirty}` : '';
}

/** 已合併、帶工具區塊的 PR：關掉「判為誤報」表格裡還 open 的 CodeQL 告警與 Deep Scan 發現；
 *  表格（已修正或誤報）列到的已合併 PR 上的 CodeRabbit 意見，在這時解決審查串。
 *  審查串 id 取自開出這張 PR 的 run（存檔裡的項目），不靠這次 collect 的 14 天清單：修正 PR 晚合併也解得到 */
async function dismissMerged(top, st, openNs, cr, openDs, crMerged, runs, lines) {
  for (const pr of toolPrs(top, 'merged')) {
    if (st.handledPrs.includes(pr.number)) continue;
    let ok = true;
    const saved = new Map(runs.filter((r) => r.mode === 'main' && r.branch === pr.headRefName).flatMap((r) => r.items).filter((x) => x.src === 'coderabbit' && x.fromPr && x.threadId).map((x) => [x.key, x]));
    for (const f of [...tableAlerts(pr.body, FIXED_HEAD), ...tableAlerts(pr.body, FP_HEAD)]) {
      const it = saved.get(f.key) || crMerged.get(f.key);
      if (!it) continue;
      try { resolveThread(top, it.threadId); crMerged.delete(f.key); lines.push(`已解決 PR ${it.fromPr} 的 CodeRabbit 意見 ${f.key}（修正 PR ${pr.number} 已合併）`); }
      catch (e) { ok = false; lines.push(`解決 ${f.key} 失敗：${e.message}`); }
    }
    for (const f of tableAlerts(pr.body, FP_HEAD)) {
      try {
        if (/^\d+$/.test(f.key) && openNs.has(f.key)) { dismiss(top, f.key, dismissComment(pr.url || `#${pr.number}`, f.reason)); openNs.delete(f.key); lines.push(`已關閉誤報 ${f.key}（PR ${pr.number}）`); }
        else if (f.key.startsWith('ds:')) {
          if (!cr.key || cr.failed) { ok = false; continue; } // 沒 key 或這次查 Deep Scan 失敗：這張 PR 留到下次再處理
          if (openDs.has(f.key)) { await dismissFinding(cr.key, f.key.slice(3)); openDs.delete(f.key); lines.push(`已關閉 Deep Scan 誤報 ${f.key}（PR ${pr.number}）`); }
        }
      } catch (e) { ok = false; lines.push(`關閉誤報 ${f.key} 失敗：${e.message}`); }
    }
    if (ok) st.handledPrs.push(pr.number);
  }
}

/** 做完的修正，等它真的進了預設分支才自動清掉 worktree：累積組看開出的 PR、PR 組看那張 PR，都要已合併而且 base 是預設分支
 *  （還沒合進去的留著，中途 PR 被關或分支出事時 worktree 裡還有修正；放棄的不自動清，由人決定）。清不掉（有未 commit 的修改、對話還開著佔住資料夾）就下次再試 */
function autoClean(top, sd, base, lines) {
  for (const r of readRuns(sd).filter((x) => x.status === 'done' && !x.cleaned)) {
    const n = r.mode === 'pr' ? r.pr : Number(/(\d+)\/?$/.exec(str(r.prUrl))?.[1]); // 網址最後的數字＝PR 編號
    if (!n) continue;
    try {
      const p = JSON.parse(gh(top, ['pr', 'view', String(n), '--json', 'state,baseRefName']));
      if (p.state !== 'MERGED' || p.baseRefName !== base) continue;
      // detached worktree 上乾淨但沒 push 的後續 commit，worktree remove 不會擋：HEAD 不是發布時那個就留著
      if (fs.existsSync(r.cwd)) {
        const head = git(r.cwd, ['rev-parse', 'HEAD']).trim();
        if (!r.pushedHead || head !== r.pushedHead) { lines.push(`PR ${n} 已合併，但修正 ${r.id} 的工作目錄${r.pushedHead ? '有發布後才加的 commit' : '沒有發布時的版本紀錄'}，不自動清理（確認後按清理）`); continue; }
      }
      const c = clean(top, r.id);
      lines.push(c.code ? `PR ${n} 已合併，但清不掉修正 ${r.id} 的工作目錄（下次再試）：${c.lines.join(' ')}` : `PR ${n} 已合併進 ${base}，已清理修正 ${r.id} 的工作目錄`);
    } catch (e) { lines.push(`清理修正 ${r.id} 失敗（下次再試）：${e.message.split('\n')[0]}`); }
  }
}

/** collect：關掉已合併 PR 的誤報 → 抓各來源 → 合併重複 → 寫 inbox.json。回 { code, lines, inbox } */
export async function collect(cwd, { ks = keystore, now = new Date() } = {}) {
  const lines = [];
  const top = mainTop(cwd), sd = stateDir(top);
  const st = readJson(path.join(sd, 'state.json'), { handledPrs: [] });
  const old = readJson(path.join(sd, 'inbox.json'), { items: [] });
  const repo = repoName(top), base = defaultBranch(top);
  const mainAlerts = openAlerts(top);
  const openNs = new Set(mainAlerts.map((a) => String(a.number)));
  const cr = await crKey(ks);
  if (cr.skip) lines.push(cr.skip);
  let findings = [];
  if (cr.key) { try { findings = await deepScanFindings(cr.key, repo); } catch (e) { cr.failed = true; lines.push(`${e.message}，略過 Deep Scan`); } }
  const openDs = new Set(findings.map((f) => `ds:${f.id}`));
  // 最近合併的 PR 上還沒解決的 CodeRabbit 意見：PR 已經不在，轉進累積組（修在新的 fix 分支）
  const crMerged = new Map();
  const since = now.getTime() - MERGED_DAYS * 864e5;
  for (const p of prList(top, 'merged', 'number,headRefName,isCrossRepository,url,body,mergedAt').filter((x) => !x.isCrossRepository && !isToolPr(x) && Date.parse(x.mergedAt) >= since).slice(0, PR_MAX)) {
    try {
      for (const t of reviewThreads(top, repo, p.number).filter((x) => !x.isResolved && !x.isOutdated && isCodeRabbit(x))) {
        const it = fromReviewThread(t, { kind: 'main' });
        crMerged.set(it.key, { ...it, title: `CodeRabbit 審查意見（PR ${p.number} 已合併）`, fromPr: p.number, fromPrUrl: str(p.url) });
      }
    } catch (e) { lines.push(`已合併的 PR ${p.number}：${e.message}`); }
  }
  await dismissMerged(top, st, openNs, cr, openDs, crMerged, readRuns(sd), lines);
  writeJson(path.join(sd, 'state.json'), st);
  const items = [...mainAlerts.filter((a) => openNs.has(String(a.number))).map((a) => fromCodeql(a)), ...findings.filter((f) => openDs.has(`ds:${f.id}`)).map(fromDeepScan), ...crMerged.values()];
  const open = prList(top, 'open', 'number,headRefName,isCrossRepository,url,title,body');
  for (const p of open.filter((x) => !x.isCrossRepository && x.headRefName !== base).slice(0, PR_MAX)) {
    const target = { kind: 'pr', pr: p.number, head: p.headRefName, url: str(p.url), title: str(p.title) };
    try {
      items.push(...prAlerts(top, p.number).filter((a) => !openNs.has(String(a.number))).map((a) => fromCodeql(a, target)));
      items.push(...reviewThreads(top, repo, p.number).filter((t) => !t.isResolved && !t.isOutdated && isCodeRabbit(t)).map((t) => fromReviewThread(t, target)));
    } catch (e) { lines.push(`PR ${p.number}：${e.message}`); }
  }
  if (open.length > PR_MAX) lines.push(`開著的 PR 有 ${open.length} 張，只看前 ${PR_MAX} 張`);
  // 同一個 key 可能同時出現在 main 與 PR（PR 告警已扣掉 main 的，這裡只是保險）
  const seen = new Set(), uniq = items.filter((it) => (seen.has(it.key) ? false : seen.add(it.key)));
  const firstSeen = new Map(list(old.items).map((it) => [it.key, it.firstSeen]));
  const at = now.toISOString();
  for (const it of uniq) it.firstSeen = firstSeen.get(it.key) || at;
  dedupe(uniq);
  autoClean(top, sd, base, lines);
  const inbox = { fetchedAt: at, repo, base, items: uniq, claims: claimsOf(open.filter(isToolPr)), notes: lines };
  writeJson(path.join(sd, 'inbox.json'), inbox);
  lines.push(`清單 ${uniq.length} 筆（main ${uniq.filter((x) => x.target.kind === 'main').length}、PR ${uniq.filter((x) => x.target.kind === 'pr').length}）`);
  return { code: 0, lines, inbox };
}

/** list：清單＋每筆狀態＋修正紀錄（面板用） */
export function view(cwd) {
  const top = mainTop(cwd), sd = stateDir(top);
  const inbox = readJson(path.join(sd, 'inbox.json'), null);
  const runs = readRuns(sd);
  const items = list(inbox?.items).map((it) => ({ ...it, ...statusOf(it, runs, inbox) }));
  return { repo: top, fetchedAt: inbox?.fetchedAt || null, notes: list(inbox?.notes), items, runs: runs.map(({ items: its, ...r }) => ({ ...r, count: its.length })) };
}

// node_modules 不進 git：worktree 裡連到主 repo 那份（junction／symlink），清理時先拆連結、不碰本體
function linkModules(top, wt) {
  const src = path.join(top, 'node_modules'), dst = path.join(wt, 'node_modules');
  if (fs.existsSync(src) && !fs.existsSync(dst)) { try { fs.symlinkSync(src, dst, 'junction'); } catch { /* 連不起來就讓 AI 自己裝 */ } }
}
function unlinkModules(wt) {
  const dst = path.join(wt, 'node_modules');
  let s; try { s = fs.lstatSync(dst); } catch { return; }
  if (s.isSymbolicLink()) { try { fs.unlinkSync(dst); } catch { fs.rmdirSync(dst); } }
}

/** start：依目標分支把選取的 key 拆組，每組開一個拋棄式 worktree（detached HEAD）和一份 run。回 { code, lines, runs } */
export function start(cwd, keys, { date = today(), now = new Date() } = {}) {
  const top = mainTop(cwd), sd = stateDir(top);
  const inbox = readJson(path.join(sd, 'inbox.json'), null);
  if (!inbox) return { code: 1, lines: ['還沒有清單（先重新整理）'] };
  const runs = readRuns(sd);
  const byKey = new Map(list(inbox.items).map((it) => [it.key, it]));
  const want = new Set();
  const errs = [];
  for (const k of keys) {
    const it = byKey.get(String(k));
    if (!it) { errs.push(`${k} 不在清單裡（重新整理後再選）`); continue; }
    const s = statusOf(it, runs, inbox);
    if (s.status !== 'todo') { errs.push(`${k} ${s.status === 'fixing' ? '正在修正中' : '已在 PR 裡'}，不重複修`); continue; }
    want.add(it.dupOf || it.key);
  }
  if (errs.length) return { code: 1, lines: errs };
  if (!want.size) return { code: 1, lines: ['沒有選任何項目'] };
  // 主項＋它的重複項一起進同一批；展開進來的重複項也要是待修（可能已被別的 run 認領或列在 PR 表格裡）
  const picked = list(inbox.items).filter((it) => want.has(it.key) || want.has(it.dupOf));
  for (const it of picked) {
    const s = statusOf(it, runs, inbox);
    if (s.status !== 'todo') errs.push(`${it.key}（${it.dupOf ? `${it.dupOf} 的重複項` : '主項'}）${s.status === 'fixing' ? '正在修正中' : '已在 PR 裡'}，不重複修`);
  }
  if (errs.length) return { code: 1, lines: errs };
  const groups = new Map();
  for (const it of picked) { const g = it.target.kind === 'pr' ? `pr:${it.target.pr}` : 'main'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); }
  const taken = [...git(top, ['branch', '-r', '--format=%(refname:short)']).split(/\r?\n/).map((b) => b.trim().replace(/^origin\//, '')), ...runs.map((r) => r.branch)];
  const out = [], lines = [];
  // 一組失敗不影響其他組：前面建好的 run 照樣回傳，失敗那組的 worktree 收掉
  for (const [g, its] of groups) {
    const t = its[0].target;
    const id = `${date}-${crypto.randomBytes(3).toString('hex')}`;
    const wt = path.join(WT_DIR, `${path.basename(top)}-${id}`);
    try {
      let branch, base;
      if (t.kind === 'pr') {
        const info = JSON.parse(gh(top, ['pr', 'view', String(t.pr), '--json', 'state,isCrossRepository,headRefName']));
        if (info.state !== 'OPEN' || info.isCrossRepository) { lines.push(`PR ${t.pr} 已不是開著的同 repo PR，略過 ${its.length} 筆`); continue; }
        branch = base = info.headRefName;
      } else { base = inbox.base || defaultBranch(top); branch = branchName(date, taken); taken.push(branch); }
      git(top, ['fetch', 'origin', base]);
      fs.mkdirSync(WT_DIR, { recursive: true });
      git(top, ['worktree', 'add', '--detach', wt, `origin/${base}`]);
      linkModules(top, wt);
      const r = { id, repo: slash(top), cwd: slash(wt), mode: t.kind, pr: t.pr || null, prUrl: t.kind === 'pr' ? t.url : null, prTitle: t.title || '', base, branch, date, items: its, status: 'open', createdAt: now.toISOString() };
      writeJson(runFile(sd, id), r);
      out.push({ id, cwd: r.cwd, mode: r.mode, pr: r.pr, base, branch, count: its.length, runFile: slash(runFile(sd, id)), triageFile: slash(triageFile(sd, id)) });
      lines.push(`${g === 'main' ? `累積 ${its.length} 筆 → 新分支 ${branch}` : `PR ${t.pr} 的 ${its.length} 筆 → 分支 ${branch}`}（worktree ${slash(wt)}）`);
    } catch (e) {
      lines.push(`${g === 'main' ? '累積' : `PR ${t.pr}`} 的 ${its.length} 筆沒開成（其他組不受影響）：${e.message.split('\n')[0]}`);
      if (fs.existsSync(wt)) { try { unlinkModules(wt); git(top, ['worktree', 'remove', wt]); } catch { /* 留給 git worktree prune */ } }
    }
  }
  return { code: out.length ? 0 : 1, lines, runs: out };
}

/** pr --run：驗判定 → push → 累積開新 PR／PR 上的回覆並解決審查串、更新描述 → run 標成 done。回 { code, lines, url? } */
export async function openPr(cwd, id) {
  const top = mainTop(cwd), sd = stateDir(top);
  const r = readJson(runFile(sd, id), null);
  if (!r) return { code: 1, lines: [`找不到修正紀錄 ${id}`] };
  if (r.status !== 'open') return { code: 1, lines: [`這次修正已經是 ${r.status}`] };
  const wt = r.cwd;
  const triage0 = readJson(triageFile(sd, id), null);
  if (!triage0) return { code: 1, lines: [`找不到判定檔 ${slash(triageFile(sd, id))}`] };
  const errs = checkTriage(r, triage0);
  if (errs.length) return { code: 1, lines: ['判定檔有問題：', ...errs] };
  const triage = expandTriage(r, triage0);
  const byKey = new Map(triage.items.map((t) => [t.key, t]));
  const bodyFile = path.join(sd, 'runs', `${id}.body.md`);
  const save = (patch) => { Object.assign(r, patch); writeJson(runFile(sd, id), r); };
  const lines = [];
  // 第一段：push（累積組再開 PR）。發布過（有 pushedHead）就不重做，重跑只補第二段沒成功的步驟
  if (!r.pushedHead) {
    const dirty = cleanCheck(wt);
    if (dirty) return { code: 1, lines: [dirty] };
    // start 到現在可能隔很久：發布前重查目標（PR 還開著、同 repo、分支沒換、不是預設分支；累積組只推 fix/codeql-*）
    const def = defaultBranch(top);
    if (r.mode === 'pr') {
      const info = JSON.parse(gh(top, ['pr', 'view', String(r.pr), '--json', 'state,isCrossRepository,headRefName']));
      if (info.state !== 'OPEN' || info.isCrossRepository || info.headRefName !== r.branch || r.branch === def)
        return { code: 1, lines: [`PR ${r.pr} 已不是開著的同 repo PR（或分支換了），不 push；在面板放棄這次修正`] };
    } else if (!str(r.branch).startsWith(BRANCH_PREFIX) || r.branch === def) return { code: 1, lines: [`累積組只能推 ${BRANCH_PREFIX}* 分支`] };
    git(wt, ['fetch', 'origin', r.base]);
    const ahead = Number(git(wt, ['rev-list', '--count', `origin/${r.base}..HEAD`]).trim()) || 0;
    const behind = Number(git(wt, ['rev-list', '--count', `HEAD..origin/${r.base}`]).trim()) || 0;
    if (r.mode === 'pr' && behind) return { code: 1, lines: [`遠端 ${r.base} 有 ${behind} 筆新 commit：先在這個工作目錄 git rebase origin/${r.base}，再跑一次`] };
    let url = r.prUrl;
    if (r.mode === 'pr') {
      if (ahead) { git(wt, ['push', 'origin', `HEAD:refs/heads/${r.branch}`]); lines.push(`已 push ${ahead} 筆 commit 到 ${r.branch}`); }
      else lines.push('沒有新的 commit，不 push');
    } else {
      if (!ahead) git(wt, ['commit', '--allow-empty', '-m', `chore(codeql): 本批只有誤報（${r.date}）`]);
      const { title, body } = prBody(r, triage);
      fs.writeFileSync(bodyFile, body);
      git(wt, ['push', 'origin', `HEAD:refs/heads/${r.branch}`]);
      url = gh(top, ['pr', 'create', '--base', r.base, '--head', r.branch, '--title', title, '--body-file', bodyFile]).trim().split(/\r?\n/).pop();
      lines.push(`已 push ${r.branch} 並開 PR：${url}`);
    }
    save({ pushedHead: git(wt, ['rev-parse', 'HEAD']).trim(), prUrl: url });
  } else lines.push('之前已發布，不重新 push 或開 PR，只補做沒成功的步驟');
  // 第二段：PR 描述與審查串。逐項記下做完的，失敗的留著讓 run 維持修正中
  const failed = [], replied = new Set(list(r.replied)), resolved = new Set(list(r.resolved));
  if (r.mode === 'pr') {
    try {
      const old = JSON.parse(gh(top, ['pr', 'view', String(r.pr), '--json', 'body'])).body;
      fs.writeFileSync(bodyFile, mergeBody(old, prBody(r, triage, old).body)); // 同一張 PR 前面批次的列沿用
      gh(top, ['pr', 'edit', String(r.pr), '--body-file', bodyFile]);
    } catch (e) { failed.push(`更新 PR 描述失敗：${e.message}`); }
    for (const it of r.items.filter((x) => x.src === 'coderabbit')) {
      const t = byKey.get(it.key);
      try {
        if (!replied.has(it.key)) { replyComment(top, r.pr, it.commentId, replyText(t)); replied.add(it.key); }
        if ((t.verdict === 'fp' || t.fixed) && !resolved.has(it.key)) { resolveThread(top, it.threadId); resolved.add(it.key); }
      } catch (e) { failed.push(`回覆或解決 ${it.key} 失敗：${e.message}`); }
    }
    if (!failed.length) lines.push(`已回覆 CodeRabbit 審查串並更新 PR 描述：${r.prUrl}`);
  } else {
    // 已合併 PR 上的 CodeRabbit 意見：先回覆附上修正 PR，等修正 PR 合併後下次 collect 才解決審查串
    for (const it of r.items.filter((x) => x.src === 'coderabbit' && x.fromPr && !replied.has(x.key))) {
      try { replyComment(top, it.fromPr, it.commentId, `${replyText(byKey.get(it.key))}\n\n修正 PR：${r.prUrl}（合併後解決這個審查串）`); replied.add(it.key); }
      catch (e) { failed.push(`回覆 ${it.key} 失敗：${e.message}`); }
    }
  }
  save({ replied: [...replied], resolved: [...resolved] });
  if (failed.length) return { code: 1, lines: [...lines, ...failed, `修好原因後再跑一次 pr --run ${id}（已發布的 commit、PR 與成功的回覆不會重做）`], url: r.prUrl };
  save({ status: 'done', doneAt: new Date().toISOString() });
  return { code: 0, lines, url: r.prUrl };
}

/** release：放棄一次修正（項目回到待修；worktree 留著，用 clean 清） */
export function release(cwd, id) {
  const sd = stateDir(mainTop(cwd)), r = readJson(runFile(sd, id), null);
  if (!r) return { code: 1, lines: [`找不到修正紀錄 ${id}`] };
  if (r.status === 'open') writeJson(runFile(sd, id), { ...r, status: 'abandoned', doneAt: new Date().toISOString() });
  return { code: 0, lines: [`已放棄 ${id}，項目回到待修`] };
}
/** clean：移除做完或放棄的 worktree（git worktree remove，不加 --force：有未 commit 的修改就拒絕） */
export function clean(cwd, id) {
  const top = mainTop(cwd), sd = stateDir(top), r = readJson(runFile(sd, id), null);
  if (!r) return { code: 1, lines: [`找不到修正紀錄 ${id}`] };
  if (r.status === 'open') return { code: 1, lines: ['修正還在進行中：先放棄或等它開完 PR'] };
  if (fs.existsSync(r.cwd)) { unlinkModules(r.cwd); git(top, ['worktree', 'remove', r.cwd]); }
  git(top, ['worktree', 'prune']);
  writeJson(runFile(sd, id), { ...r, cleaned: true });
  return { code: 0, lines: [`已移除工作目錄 ${r.cwd}`] };
}

/** 伺服器用：存／刪／查 CodeRabbit API key（值不回前端） */
export const saveCrKey = (value, ks = keystore) => ks.set(CR_ACCOUNT, String(value || '').trim());
export const removeCrKey = (ks = keystore) => ks.del(CR_ACCOUNT);
export const hasCrKey = async (ks = keystore) => { try { return !!(await ks.get(CR_ACCOUNT)); } catch { return false; } };

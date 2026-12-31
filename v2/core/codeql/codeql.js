// v2/core/codeql/codeql.js — CodeQL 自動修正（CC-149 先行版，不經 spec）：純邏輯＋gh／git／CodeRabbit API 呼叫。
// 兩種模式，都是 prepare → 對話裡的 AI 判定並修正、寫 triage.json → pr：
// - main 模式：關掉已合併 PR 列的誤報 → 抓 main 的 open CodeQL 告警＋CodeRabbit Deep Scan 發現（有存 API key 才抓）
//   → 排除開著的 PR 已認領的 → 依規則分組挑一批 → 從遠端預設分支開 fix/codeql-<日期> → push、開 PR
// - PR 模式（--pr N）：抓那張 PR 新增的 CodeQL 告警（PR ref 有、main 沒有）＋CodeRabbit 還沒解決的審查串 → 切到 PR 分支
//   → 修完 push 回同一個分支、回覆並解決 CodeRabbit 審查串、PR 描述補上工具區塊（誤報表格）
// 誤報清單以 PR 描述上看得到的「判為誤報」表格為準：使用者合併前刪掉某一列＝不同意那筆，下次 prepare 就不會關它。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as keystore from '../keystore.js';

export const BRANCH_PREFIX = 'fix/codeql-';
export const BATCH_LIMIT = 15;
export const FP_HEAD = '### 判為誤報';
export const MARK_START = '<!-- cc-codeql:start -->';
export const MARK_END = '<!-- cc-codeql:end -->';
export const CR_ACCOUNT = 'coderabbit:key'; // 系統憑證庫裡的 CodeRabbit User API key
const CR_URL = 'https://api.coderabbit.ai';
const COMMENT_MAX = 280; // GitHub 的 dismissed_comment 上限
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const list = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (x == null ? '' : String(x));
const SEC = { critical: 4, high: 3, medium: 2, low: 1 };
const SEV = { error: 3, warning: 2, note: 1 };

// ── 各來源 → 批次項目 { key, src, rule, severity, rank, title, path, line, endLine, message, url, … } ──
/** CodeQL 告警：key＝告警編號 */
export function fromCodeql(a) {
  const inst = a.most_recent_instance || {}, loc = inst.location || {};
  return {
    key: String(a.number), src: 'codeql', rule: str(a.rule?.id), severity: str(a.rule?.security_severity_level || a.rule?.severity),
    rank: (SEC[a.rule?.security_severity_level] || 0) * 10 + (SEV[a.rule?.severity] || 0),
    title: str(a.rule?.description), path: str(loc.path), line: loc.start_line || 0, endLine: loc.end_line || loc.start_line || 0,
    message: str(inst.message?.text), url: str(a.html_url),
  };
}
/** CodeRabbit Deep Scan 發現：key＝ds:<id> */
export function fromDeepScan(f) {
  return {
    key: `ds:${f.id}`, src: 'deepscan', rule: `deepscan/${str(f.category || f.cwe || 'finding')}`, severity: str(f.severity),
    rank: (SEC[f.severity] || 0) * 10 + 2, title: str(f.title), path: str(f.file_path), line: f.start_line || 0, endLine: f.end_line || f.start_line || 0,
    message: [str(f.description), f.recommendation ? `建議：${f.recommendation}` : '', f.reachability ? `可達性：${f.reachability}` : ''].filter(Boolean).join('\n'), url: str(f.fix_pr_url),
  };
}
// CodeRabbit 留言是 HTML＋markdown：拿掉註解、圖片與標籤，留文字（含「Prompt for AI Agents」那段）
export const cleanReview = (body) => str(body).replace(/<!--[\s\S]*?-->/g, '').replace(/<picture>[\s\S]*?<\/picture>/g, '').replace(/<img[^>]*>/g, '')
  .replace(/<\/?(details|summary|dl|dd|dt|br|h\d|p|div|sub|sup|b|strong|em|i|code|blockquote)[^>]*>/gi, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
/** CodeRabbit 審查串（GraphQL reviewThreads 的一筆）：key＝cr:<第一則留言的 databaseId> */
export function fromReviewThread(t) {
  const c = t.comments?.nodes?.[0] || {};
  return {
    key: `cr:${c.databaseId}`, src: 'coderabbit', rule: 'coderabbit/review', severity: '', rank: 5,
    title: 'CodeRabbit 審查意見', path: str(t.path), line: t.line || t.originalLine || 0, endLine: t.line || t.originalLine || 0,
    message: cleanReview(c.body), url: str(c.url), threadId: str(t.id), commentId: c.databaseId,
  };
}
export const isCodeRabbit = (t) => /^coderabbitai/.test(str(t.comments?.nodes?.[0]?.author?.login));

/** 依規則分組挑一批：組依最高嚴重度、再依組大小（小的先）排序；整組放得進上限就整組收，
 * 一筆都還沒收而第一組就超過上限時只收它的前 limit 筆。輸入是批次項目。回 { items, rules, left } */
export function pickBatch(items, limit = BATCH_LIMIT) {
  const groups = new Map();
  for (const it of items) { if (!groups.has(it.rule)) groups.set(it.rule, []); groups.get(it.rule).push(it); }
  const ordered = [...groups.values()].map((g) => g.sort((x, y) => y.rank - x.rank || x.key.localeCompare(y.key, 'en', { numeric: true })))
    .sort((x, y) => y[0].rank - x[0].rank || x.length - y.length || x[0].rule.localeCompare(y[0].rule));
  const out = [];
  for (const g of ordered) {
    if (!out.length && g.length > limit) { out.push(...g.slice(0, limit)); break; }
    if (out.length + g.length <= limit) out.push(...g);
  }
  return { items: out, rules: [...new Set(out.map((it) => it.rule))], left: items.length - out.length };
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
  let text = toolBlock(body);
  if (section) {
    const i = text.indexOf(section);
    if (i < 0) return [];
    text = text.slice(i + section.length);
    const j = text.search(/\n#{1,3} /);
    if (j >= 0) text = text.slice(0, j);
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\|\s*\[([^\]]+)\]/.exec(line.trim());
    if (!m) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    out.push({ key: m[1], reason: cells[cells.length - 1] || '' });
  }
  return out;
}

const keyOf = (t) => str(t?.key ?? t?.n);
/** 檢查 AI 寫的 triage 是否涵蓋整批且欄位齊全。回錯誤字串陣列 */
export function checkTriage(batch, triage) {
  const errs = [], byKey = new Map();
  for (const t of list(triage?.items)) byKey.set(keyOf(t), t);
  for (const it of list(batch?.items)) {
    const t = byKey.get(it.key);
    if (!t) { errs.push(`${it.key}（${it.rule}）沒有判定`); continue; }
    if (!['fp', 'real', 'unsure'].includes(t.verdict)) errs.push(`${it.key} 的 verdict 要是 fp／real／unsure`);
    if (!str(t.reason).trim()) errs.push(`${it.key} 沒寫理由（reason）`);
    if (t.verdict !== 'fp' && t.fixed && !str(t.fix).trim()) errs.push(`${it.key} 標了 fixed 卻沒寫修法（fix）`);
  }
  for (const k of byKey.keys()) if (!list(batch?.items).some((it) => it.key === k)) errs.push(`${k} 不在這一批裡`);
  return errs;
}

const SRC = { codeql: 'CodeQL', deepscan: 'Deep Scan', coderabbit: 'CodeRabbit' };
/** 由批次＋triage 組 PR 標題與工具區塊（含首尾標記） */
export function prBody(batch, triage) {
  const byKey = new Map(list(triage?.items).map((t) => [keyOf(t), t]));
  const rows = list(batch.items).map((it) => ({ ...it, t: byKey.get(it.key) || {} }));
  const fixed = rows.filter((r) => r.t.verdict !== 'fp' && r.t.fixed);
  const fp = rows.filter((r) => r.t.verdict === 'fp');
  const open = rows.filter((r) => r.t.verdict !== 'fp' && !r.t.fixed);
  const rules = [...new Set(rows.map((r) => r.rule))];
  const title = `fix(codeql): 處理 ${rules.slice(0, 2).join('、')}${rules.length > 2 ? ' 等' : ''} ${rows.length} 筆告警（${batch.date}）`;
  const srcs = [...new Set(rows.map((r) => SRC[r.src] || r.src))].join('、');
  const L = [MARK_START, `## 自動修正（${batch.date}，來源：${srcs}）`, ''];
  L.push(`本批 ${rows.length} 筆，修正 ${fixed.length}、判為誤報 ${fp.length}、未修正 ${open.length}。${batch.mode === 'pr' ? '' : `還有 ${batch.left || 0} 筆 open 告警留給下一批。`}`, '');
  L.push('### 已修正', '');
  if (fixed.length) {
    L.push('| 項目 | 規則 | 位置 | 判定 | 修法 |', '| --- | --- | --- | --- | --- |');
    for (const r of fixed) L.push(`| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${r.t.verdict === 'unsure' ? '不確定，保守修正' : '真問題'} | ${cell(r.t.fix)} |`);
  } else L.push('無');
  L.push('', FP_HEAD, '', '合併這個 PR＝同意下表的告警在 GitHub／CodeRabbit 上以「誤報」關閉（下次執行工具時關閉；CodeRabbit 審查串已直接回覆並解決）；不同意哪一筆，合併前把那一列刪掉。', '');
  if (fp.length) {
    L.push('| 項目 | 規則 | 位置 | 理由 |', '| --- | --- | --- | --- |');
    for (const r of fp) L.push(`| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${cell(r.t.reason)} |`);
  } else L.push('無');
  L.push('', '### 未修正（維持 open）', '');
  if (open.length) {
    L.push('| 項目 | 規則 | 位置 | 原因 |', '| --- | --- | --- | --- |');
    for (const r of open) L.push(`| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${cell(r.t.reason)} |`);
  } else L.push('無');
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
/** 帶工具區塊的 PR（或舊版 fix/codeql-* 分支） */
export function toolPrs(cwd, state) {
  const out = gh(cwd, ['pr', 'list', '--state', state, '--limit', '100', '--json', 'number,headRefName,body,url']);
  return list(JSON.parse(out || '[]')).filter((p) => str(p.headRefName).startsWith(BRANCH_PREFIX) || str(p.body).includes(MARK_START));
}
export function dismiss(cwd, n, comment) {
  gh(cwd, ['api', '-X', 'PATCH', `repos/{owner}/{repo}/code-scanning/alerts/${n}`, '-f', 'state=dismissed', '-f', 'dismissed_reason=false positive', '-f', `dismissed_comment=${comment}`]);
}
export const defaultBranch = (cwd) => gh(cwd, ['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']).trim() || 'main';
export const repoName = (cwd) => JSON.parse(gh(cwd, ['repo', 'view', '--json', 'owner,name']));

const THREADS_Q = 'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine comments(first:1){nodes{databaseId url body author{login}}}}}}}}';
export function reviewThreads(cwd, n) {
  const r = repoName(cwd);
  const out = JSON.parse(gh(cwd, ['api', 'graphql', '-f', `query=${THREADS_Q}`, '-f', `owner=${r.owner?.login || r.owner}`, '-f', `name=${r.name}`, '-F', `n=${n}`]));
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
  try { const key = await ks.get(CR_ACCOUNT); return key ? { key } : { skip: '沒存 CodeRabbit API key，略過 Deep Scan（Ctrl+K「設定 CodeRabbit API key」）' }; }
  catch (e) { return { skip: `讀不到 CodeRabbit API key（${e.message}），略過 Deep Scan` }; }
}
async function crFetch(key, p, init = {}) {
  const res = await fetch(`${crBase()}${p}`, { ...init, headers: { 'x-coderabbitai-api-key': key, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  return res;
}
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

// 狀態放 .git/cc-codeql/（不進 commit、不被 Stop hook 當成未 commit 修改）
export function stateDir(cwd) {
  const common = git(cwd, ['rev-parse', '--git-common-dir']).trim();
  const d = path.join(path.resolve(cwd, common), 'cc-codeql');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n');
const slash = (p) => p.replace(/\\/g, '/');

function cleanCheck(top) {
  const dirty = git(top, ['status', '--porcelain', '--untracked-files=no']).trim();
  return dirty ? `工作目錄有未 commit 的修改，先 commit 或收起來再跑：\n${dirty}` : '';
}

/** 已合併、帶工具區塊的 PR：關掉「判為誤報」表格裡還 open 的 CodeQL 告警與 Deep Scan 發現。回更新後的 open 告警編號集合 */
async function dismissMerged(top, st, openNs, cr, openDs, lines) {
  for (const pr of toolPrs(top, 'merged')) {
    if (st.handledPrs.includes(pr.number)) continue;
    let ok = true;
    for (const f of tableAlerts(pr.body, FP_HEAD)) {
      try {
        if (/^\d+$/.test(f.key) && openNs.has(f.key)) { dismiss(top, f.key, dismissComment(pr.url || `#${pr.number}`, f.reason)); openNs.delete(f.key); lines.push(`已關閉誤報 ${f.key}（PR ${pr.number}）`); }
        else if (f.key.startsWith('ds:')) {
          if (!cr.key) { ok = false; continue; } // 沒 key：這張 PR 留到有 key 時再處理
          if (openDs.has(f.key)) { await dismissFinding(cr.key, f.key.slice(3)); openDs.delete(f.key); lines.push(`已關閉 Deep Scan 誤報 ${f.key}（PR ${pr.number}）`); }
        }
      } catch (e) { ok = false; lines.push(`關閉誤報 ${f.key} 失敗：${e.message}`); }
    }
    if (ok) st.handledPrs.push(pr.number);
  }
}

/** prepare：回 { code, lines, batchFile? }；code 0＝批次就緒、3＝沒有要處理的、1＝錯誤。pr 給定時走 PR 模式 */
export async function prepare(cwd, { limit = BATCH_LIMIT, date = today(), pr = null, ks = keystore } = {}) {
  const lines = [];
  const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  const dirty = cleanCheck(top);
  if (dirty) return { code: 1, lines: [dirty] };
  const sd = stateDir(top), stFile = path.join(sd, 'state.json');
  const st = readJson(stFile, { handledPrs: [] });
  const mainAlerts = openAlerts(top);
  const openNs = new Set(mainAlerts.map((a) => String(a.number)));
  const cr = await crKey(ks);
  if (cr.skip && !pr) lines.push(cr.skip);
  let findings = [];
  if (cr.key) {
    try { findings = await deepScanFindings(cr.key, (({ owner, name }) => ({ owner: owner?.login || owner, name }))(repoName(top))); }
    catch (e) { lines.push(`${e.message}，略過 Deep Scan`); }
  }
  const openDs = new Set(findings.map((f) => `ds:${f.id}`));
  await dismissMerged(top, st, openNs, cr, openDs, lines);
  writeJson(stFile, st);
  let batch;
  if (pr) {
    const info = JSON.parse(gh(top, ['pr', 'view', String(pr), '--json', 'number,headRefName,baseRefName,isCrossRepository,state,url']));
    if (info.state !== 'OPEN') return { code: 1, lines: [...lines, `PR ${pr} 不是開著的（${info.state}）`] };
    if (info.isCrossRepository) return { code: 1, lines: [...lines, `PR ${pr} 來自 fork，不能 push 回它的分支`] };
    const head = info.headRefName;
    if (head === defaultBranch(top)) return { code: 1, lines: [...lines, `PR ${pr} 的分支就是預設分支，不處理`] };
    const prNew = openAlerts(top, `refs/pull/${pr}/merge`).filter((a) => !openNs.has(String(a.number))).map(fromCodeql);
    const threads = reviewThreads(top, pr).filter((t) => !t.isResolved && !t.isOutdated && isCodeRabbit(t)).map(fromReviewThread);
    const all = [...prNew, ...threads];
    if (!all.length) return { code: 3, lines: [...lines, `PR ${pr} 沒有新的 CodeQL 告警，也沒有未解決的 CodeRabbit 審查串`] };
    git(top, ['fetch', 'origin', head]);
    const local = git(top, ['branch', '--list', head]).trim();
    if (local) { git(top, ['switch', head]); git(top, ['merge', '--ff-only', `origin/${head}`]); }
    else git(top, ['switch', '-c', head, '--track', `origin/${head}`]);
    const picked = pickBatch(all, limit);
    batch = { mode: 'pr', pr: Number(pr), prUrl: info.url, date, base: head, branch: head, items: picked.items, rules: picked.rules, left: picked.left };
    lines.push(`PR ${pr}：CodeQL 新告警 ${prNew.length} 筆、CodeRabbit 未解決審查串 ${threads.length} 筆；這批 ${picked.items.length} 筆`, `已切到 PR 分支 ${head}（已和 origin 同步）`);
  } else {
    const claimed = new Set(toolPrs(top, 'open').flatMap((p) => tableAlerts(p.body).map((x) => x.key)));
    const todo = [...mainAlerts.filter((a) => openNs.has(String(a.number))).map(fromCodeql), ...findings.filter((f) => openDs.has(`ds:${f.id}`)).map(fromDeepScan)].filter((it) => !claimed.has(it.key));
    if (claimed.size) lines.push(`開著的自動修正 PR 已認領 ${claimed.size} 筆，這次略過`);
    if (!todo.length) { lines.push('沒有要處理的 open 告警（都已被開著的 PR 認領或沒有告警）'); return { code: 3, lines }; }
    const picked = pickBatch(todo, limit);
    const base = defaultBranch(top);
    git(top, ['fetch', 'origin', base]);
    const taken = [...git(top, ['branch', '--format=%(refname:short)']).split(/\r?\n/), ...git(top, ['branch', '-r', '--format=%(refname:short)']).split(/\r?\n/).map((b) => b.replace(/^origin\//, ''))].map((b) => b.trim()).filter(Boolean);
    const branch = branchName(date, taken);
    git(top, ['switch', '-c', branch, `origin/${base}`]);
    batch = { mode: 'main', date, base, branch, items: picked.items, rules: picked.rules, left: picked.left };
    lines.push(`這批 ${picked.items.length} 筆（規則：${picked.rules.join('、')}），剩 ${picked.left} 筆留給下一批`, `已切到新分支 ${branch}（從 origin/${base}）`);
  }
  const batchFile = path.join(sd, 'batch.json');
  writeJson(batchFile, batch);
  fs.rmSync(path.join(sd, 'triage.json'), { force: true });
  lines.push(`批次：${slash(batchFile)}`, `判定寫到：${slash(path.join(sd, 'triage.json'))}`);
  return { code: 0, lines, batchFile };
}

/** pr：驗 triage → push → main 模式開新 PR／PR 模式回覆並解決 CodeRabbit 審查串、更新 PR 描述。回 { code, lines, url? } */
export async function openPr(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  const sd = stateDir(top);
  const batch = readJson(path.join(sd, 'batch.json'), null);
  if (!batch) return { code: 1, lines: ['找不到批次（先跑 prepare）'] };
  const triage = readJson(path.join(sd, 'triage.json'), null);
  if (!triage) return { code: 1, lines: [`找不到判定檔 ${slash(path.join(sd, 'triage.json'))}`] };
  const errs = checkTriage(batch, triage);
  if (errs.length) return { code: 1, lines: ['判定檔有問題：', ...errs] };
  const cur = git(top, ['branch', '--show-current']).trim();
  if (cur !== batch.branch) return { code: 1, lines: [`目前在 ${cur}，不是這批的分支 ${batch.branch}`] };
  const dirty = cleanCheck(top);
  if (dirty) return { code: 1, lines: [dirty] };
  const ahead = Number(git(top, ['rev-list', '--count', `origin/${batch.base}..HEAD`]).trim()) || 0;
  const { title, body } = prBody(batch, triage);
  const bodyFile = path.join(sd, 'pr-body.md');
  if (batch.mode === 'pr') {
    const lines = [];
    if (ahead) { git(top, ['push', 'origin', `HEAD:refs/heads/${batch.branch}`]); lines.push(`已 push ${ahead} 筆 commit 到 ${batch.branch}`); }
    else lines.push('沒有新的 commit，不 push');
    const byKey = new Map(list(triage.items).map((t) => [keyOf(t), t]));
    for (const it of batch.items.filter((x) => x.src === 'coderabbit')) {
      const t = byKey.get(it.key);
      try {
        replyComment(top, batch.pr, it.commentId, replyText(t));
        if (t.verdict === 'fp' || t.fixed) resolveThread(top, it.threadId);
      } catch (e) { lines.push(`回覆 ${it.key} 失敗：${e.message}`); }
    }
    const old = JSON.parse(gh(top, ['pr', 'view', String(batch.pr), '--json', 'body'])).body;
    fs.writeFileSync(bodyFile, mergeBody(old, body));
    gh(top, ['pr', 'edit', String(batch.pr), '--body-file', bodyFile]);
    lines.push(`已回覆 CodeRabbit 審查串並更新 PR 描述：${batch.prUrl}`);
    return { code: 0, lines, url: batch.prUrl };
  }
  if (!ahead) git(top, ['commit', '--allow-empty', '-m', `chore(codeql): 本批只有誤報（${batch.date}）`]);
  fs.writeFileSync(bodyFile, body);
  git(top, ['push', '-u', 'origin', batch.branch]);
  const url = gh(top, ['pr', 'create', '--base', batch.base, '--head', batch.branch, '--title', title, '--body-file', bodyFile]).trim().split(/\r?\n/).pop();
  return { code: 0, lines: [`已 push ${batch.branch} 並開 PR：${url}`], url };
}

/** 伺服器用：存／刪／查 CodeRabbit API key（值不回前端） */
export const saveCrKey = (value, ks = keystore) => ks.set(CR_ACCOUNT, String(value || '').trim());
export const removeCrKey = (ks = keystore) => ks.del(CR_ACCOUNT);
export const hasCrKey = async (ks = keystore) => { try { return !!(await ks.get(CR_ACCOUNT)); } catch { return false; } };

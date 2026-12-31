// v2/core/codeql/codeql.js — CodeQL 自動修正（CC-149 先行版，不經 spec）：純邏輯＋gh／git 呼叫。
// 流程：prepare（關掉已合併 PR 列的誤報 → 抓 open 告警 → 排除開著的 PR 已認領的 → 依規則分組挑一批 → 從遠端預設分支開 fix/codeql-<日期>）
// → 對話裡的 AI 判誤報並修正、寫 triage.json → pr（驗 triage、push 分支、開 PR，描述附誤報清單與理由）。
// 誤報清單以 PR 描述上看得到的「判為誤報」表格為準：使用者合併前刪掉某一列＝不同意那筆，下次 prepare 就不會關它。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const BRANCH_PREFIX = 'fix/codeql-';
export const BATCH_LIMIT = 15;
export const FP_HEAD = '### 判為誤報';
const COMMENT_MAX = 280; // GitHub 的 dismissed_comment 上限

const list = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (x == null ? '' : String(x));
const SEC = { critical: 4, high: 3, medium: 2, low: 1 };
const SEV = { error: 3, warning: 2, note: 1 };

/** 告警的嚴重度分數：先看 security_severity_level，再看規則 severity */
export const rank = (a) => (SEC[a.rule?.security_severity_level] || 0) * 10 + (SEV[a.rule?.severity] || 0);

/** gh API 的告警物件 → 批次用的精簡欄位 */
export function slim(a) {
  const inst = a.most_recent_instance || {}, loc = inst.location || {};
  return {
    n: a.number, rule: str(a.rule?.id), severity: str(a.rule?.security_severity_level || a.rule?.severity),
    title: str(a.rule?.description), path: str(loc.path), line: loc.start_line || 0, endLine: loc.end_line || loc.start_line || 0,
    message: str(inst.message?.text), url: str(a.html_url),
  };
}

/** 依規則分組挑一批：組依最高嚴重度、再依組大小（小的先）排序；整組放得進上限就整組收，
 * 一筆都還沒收而第一組就超過上限時只收它的前 limit 筆。回 { items, rules, left } */
export function pickBatch(alerts, limit = BATCH_LIMIT) {
  const groups = new Map();
  for (const a of alerts) { const k = str(a.rule?.id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
  const ordered = [...groups.values()].map((g) => g.sort((x, y) => rank(y) - rank(x) || x.number - y.number))
    .sort((x, y) => rank(y[0]) - rank(x[0]) || x.length - y.length || str(x[0].rule?.id).localeCompare(str(y[0].rule?.id)));
  const items = [];
  for (const g of ordered) {
    if (!items.length && g.length > limit) { items.push(...g.slice(0, limit)); break; }
    if (items.length + g.length <= limit) items.push(...g);
  }
  return { items: items.map(slim), rules: [...new Set(items.map((a) => str(a.rule?.id)))], left: alerts.length - items.length };
}

// 表格儲存格：不換行、| 改全形（解析時才不會切錯）
const cell = (s) => str(s).replace(/\|/g, '｜').replace(/\s*\n\s*/g, ' ').trim();
const loc = (it) => `\`${cell(it.path)}${it.line ? `:${it.line}` : ''}\``;
const ref = (it) => (it.url ? `[${it.n}](${it.url})` : `[${it.n}]`); // 不用 #12：GitHub 會把它連成同號的 issue／PR

/** PR 描述裡告警表格的編號（`| [12](…) |` 開頭的列）；section 給定時只看那一段（到下一個 ### 為止） */
export function tableAlerts(body, section = null) {
  let text = str(body);
  if (section) {
    const i = text.indexOf(section);
    if (i < 0) return [];
    text = text.slice(i + section.length);
    const j = text.search(/\n#{1,3} /);
    if (j >= 0) text = text.slice(0, j);
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\|\s*\[(\d+)\]/.exec(line.trim());
    if (!m) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    out.push({ n: Number(m[1]), reason: cells[cells.length - 1] || '' });
  }
  return out;
}

/** 檢查 AI 寫的 triage 是否涵蓋整批且欄位齊全。回錯誤字串陣列 */
export function checkTriage(batch, triage) {
  const errs = [], byN = new Map();
  for (const t of list(triage?.items)) byN.set(Number(t.n), t);
  for (const it of list(batch?.items)) {
    const t = byN.get(it.n);
    if (!t) { errs.push(`告警 ${it.n}（${it.rule}）沒有判定`); continue; }
    if (!['fp', 'real', 'unsure'].includes(t.verdict)) errs.push(`告警 ${it.n} 的 verdict 要是 fp／real／unsure`);
    if (!str(t.reason).trim()) errs.push(`告警 ${it.n} 沒寫理由（reason）`);
    if (t.verdict !== 'fp' && t.fixed && !str(t.fix).trim()) errs.push(`告警 ${it.n} 標了 fixed 卻沒寫修法（fix）`);
  }
  for (const n of byN.keys()) if (!list(batch?.items).some((it) => it.n === n)) errs.push(`告警 ${n} 不在這一批裡`);
  return errs;
}

/** 由批次＋triage 組 PR 標題與描述 */
export function prBody(batch, triage) {
  const byN = new Map(list(triage?.items).map((t) => [Number(t.n), t]));
  const rows = list(batch.items).map((it) => ({ ...it, t: byN.get(it.n) || {} }));
  const fixed = rows.filter((r) => r.t.verdict !== 'fp' && r.t.fixed);
  const fp = rows.filter((r) => r.t.verdict === 'fp');
  const open = rows.filter((r) => r.t.verdict !== 'fp' && !r.t.fixed);
  const rules = [...new Set(rows.map((r) => r.rule))];
  const title = `fix(codeql): 處理 ${rules.slice(0, 2).join('、')}${rules.length > 2 ? ' 等' : ''} ${rows.length} 筆告警（${batch.date}）`;
  const L = [];
  L.push(`CodeQL 自動修正（${batch.date}）：本批 ${rows.length} 筆，修正 ${fixed.length}、判為誤報 ${fp.length}、未修正 ${open.length}。還有 ${batch.left || 0} 筆 open 告警留給下一批。`, '');
  L.push('### 已修正', '');
  if (fixed.length) {
    L.push('| 告警 | 規則 | 位置 | 判定 | 修法 |', '| --- | --- | --- | --- | --- |');
    for (const r of fixed) L.push(`| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${r.t.verdict === 'unsure' ? '不確定，保守修正' : '真問題'} | ${cell(r.t.fix)} |`);
  } else L.push('無');
  L.push('', FP_HEAD, '', '合併這個 PR＝同意下表的告警在 GitHub 上以「誤報」關閉（下次執行工具時關閉）；不同意哪一筆，合併前把那一列刪掉。', '');
  if (fp.length) {
    L.push('| 告警 | 規則 | 位置 | 理由 |', '| --- | --- | --- | --- |');
    for (const r of fp) L.push(`| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${cell(r.t.reason)} |`);
  } else L.push('無');
  L.push('', '### 未修正（維持 open）', '');
  if (open.length) {
    L.push('| 告警 | 規則 | 位置 | 原因 |', '| --- | --- | --- | --- |');
    for (const r of open) L.push(`| ${ref(r)} | ${cell(r.rule)} | ${loc(r)} | ${cell(r.t.reason)} |`);
  } else L.push('無');
  if (str(triage?.tests).trim()) L.push('', '### 測試', '', cell(triage.tests));
  return { title, body: L.join('\n') + '\n' };
}

/** dismiss 用的說明（≤ 280 字） */
export const dismissComment = (pr, reason) => { const s = `誤報（CodeQL 自動修正 PR ${pr}）：${cell(reason)}`; return s.length > COMMENT_MAX ? s.slice(0, COMMENT_MAX - 1) + '…' : s; };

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

export function openAlerts(cwd) {
  return jsonLines(gh(cwd, ['api', '--paginate', 'repos/{owner}/{repo}/code-scanning/alerts?state=open&tool_name=CodeQL&per_page=100', '--jq', '.[]']));
}
export function codeqlPrs(cwd, state) {
  const out = gh(cwd, ['pr', 'list', '--state', state, '--limit', '100', '--json', 'number,headRefName,body,url']);
  return list(JSON.parse(out || '[]')).filter((p) => str(p.headRefName).startsWith(BRANCH_PREFIX));
}
export function dismiss(cwd, n, comment) {
  gh(cwd, ['api', '-X', 'PATCH', `repos/{owner}/{repo}/code-scanning/alerts/${n}`, '-f', 'state=dismissed', '-f', 'dismissed_reason=false positive', '-f', `dismissed_comment=${comment}`]);
}
export const defaultBranch = (cwd) => gh(cwd, ['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']).trim() || 'main';

// 狀態放 .git/cc-codeql/（不進 commit、不被 Stop hook 當成未 commit 修改）
export function stateDir(cwd) {
  const common = git(cwd, ['rev-parse', '--git-common-dir']).trim();
  const d = path.join(path.resolve(cwd, common), 'cc-codeql');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n');

/** prepare：回 { code, lines, batchFile? }；code 0＝批次就緒、3＝沒有要處理的告警、1＝錯誤 */
export function prepare(cwd, { limit = BATCH_LIMIT, date = today() } = {}) {
  const lines = [];
  const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  const dirty = git(top, ['status', '--porcelain', '--untracked-files=no']).trim();
  if (dirty) return { code: 1, lines: [`工作目錄有未 commit 的修改，先 commit 或收起來再跑：\n${dirty}`] };
  const sd = stateDir(top), stFile = path.join(sd, 'state.json');
  const st = readJson(stFile, { handledPrs: [] });
  let alerts = openAlerts(top);
  // 1. 已合併的 PR：關掉「判為誤報」表格裡還 open 的告警
  const openNs = new Set(alerts.map((a) => a.number));
  for (const pr of codeqlPrs(top, 'merged')) {
    if (st.handledPrs.includes(pr.number)) continue;
    const fps = tableAlerts(pr.body, FP_HEAD);
    let ok = true;
    for (const f of fps) {
      if (!openNs.has(f.n)) continue;
      try { dismiss(top, f.n, dismissComment(pr.url || `#${pr.number}`, f.reason)); openNs.delete(f.n); lines.push(`已關閉誤報 ${f.n}（PR ${pr.number}）`); } catch (e) { ok = false; lines.push(`關閉誤報 ${f.n} 失敗：${e.message}`); }
    }
    if (ok) st.handledPrs.push(pr.number);
  }
  writeJson(stFile, st);
  alerts = alerts.filter((a) => openNs.has(a.number));
  // 2. 開著的 codeql PR 已經在處理的告警不重做
  const claimed = new Set(codeqlPrs(top, 'open').flatMap((p) => tableAlerts(p.body).map((x) => x.n)));
  const todo = alerts.filter((a) => !claimed.has(a.number));
  if (claimed.size) lines.push(`開著的 CodeQL PR 已認領 ${claimed.size} 筆，這次略過`);
  if (!todo.length) { lines.push(`沒有要處理的 open 告警（open ${alerts.length} 筆，都已被開著的 PR 認領）`); return { code: 3, lines }; }
  const picked = pickBatch(todo, limit);
  // 3. 從遠端預設分支開新分支
  const base = defaultBranch(top);
  git(top, ['fetch', 'origin', base]);
  const taken = [...git(top, ['branch', '--format=%(refname:short)']).split(/\r?\n/), ...git(top, ['branch', '-r', '--format=%(refname:short)']).split(/\r?\n/).map((b) => b.replace(/^origin\//, ''))].map((b) => b.trim()).filter(Boolean);
  const branch = branchName(date, taken);
  git(top, ['switch', '-c', branch, `origin/${base}`]);
  const batch = { date, base, branch, items: picked.items, rules: picked.rules, left: picked.left };
  const batchFile = path.join(sd, 'batch.json');
  writeJson(batchFile, batch);
  try { fs.rmSync(path.join(sd, 'triage.json'), { force: true }); } catch { /* */ }
  lines.push(`這批 ${batch.items.length} 筆（規則：${batch.rules.join('、')}），剩 ${batch.left} 筆留給下一批`, `已切到新分支 ${branch}（從 origin/${base}）`, `批次：${batchFile.replace(/\\/g, '/')}`, `判定寫到：${path.join(sd, 'triage.json').replace(/\\/g, '/')}`);
  return { code: 0, lines, batchFile };
}

/** pr：驗 triage → 沒有 commit 時補一筆空 commit（只有誤報也要能開 PR）→ push → 開 PR。回 { code, lines, url? } */
export function openPr(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  const sd = stateDir(top);
  const batch = readJson(path.join(sd, 'batch.json'), null);
  if (!batch) return { code: 1, lines: ['找不到批次（先跑 prepare）'] };
  const triage = readJson(path.join(sd, 'triage.json'), null);
  if (!triage) return { code: 1, lines: [`找不到判定檔 ${path.join(sd, 'triage.json')}`] };
  const errs = checkTriage(batch, triage);
  if (errs.length) return { code: 1, lines: ['判定檔有問題：', ...errs] };
  const cur = git(top, ['branch', '--show-current']).trim();
  if (cur !== batch.branch) return { code: 1, lines: [`目前在 ${cur}，不是這批的分支 ${batch.branch}`] };
  const dirty = git(top, ['status', '--porcelain', '--untracked-files=no']).trim();
  if (dirty) return { code: 1, lines: [`還有未 commit 的修改，先 commit：\n${dirty}`] };
  const ahead = Number(git(top, ['rev-list', '--count', `origin/${batch.base}..HEAD`]).trim()) || 0;
  if (!ahead) git(top, ['commit', '--allow-empty', '-m', `chore(codeql): 本批只有誤報（${batch.date}）`]);
  const { title, body } = prBody(batch, triage);
  const bodyFile = path.join(sd, 'pr-body.md');
  fs.writeFileSync(bodyFile, body);
  git(top, ['push', '-u', 'origin', batch.branch]);
  const url = gh(top, ['pr', 'create', '--base', batch.base, '--head', batch.branch, '--title', title, '--body-file', bodyFile]).trim().split(/\r?\n/).pop();
  return { code: 0, lines: [`已 push ${batch.branch} 並開 PR：${url}`], url };
}

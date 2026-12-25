#!/usr/bin/env node
// Stop hook（T-009）：spec 開發對話沒更新 docs/specs/<id>_報告.html 時擋一次，不靠第一句指示記得出報告。
// - 認對話：環境變數 CC_WB_SPEC_DEV=auto:<id>／dev:<id>（工作台開分頁時帶）；沒有時從 transcript 檔頭找第一則真實使用者訊息，
//   照開發指示的開頭判定（與 v2/core/spec/devmark.js 同一套，改一處要兩處同步；spec-report-guard.test.js 有對照測試）。
// - 全自動（auto）：主對話這一輪自己用編輯工具改了檔（ISSUES.md 除外）或 git commit，卻沒寫到報告 → block（CC-89：派工、驗收不擋）。
// - 一般（dev）：這一輪用 Bash／PowerShell 跑了 git commit 卻沒寫到報告 → block。
// - 結案：這一輪碰了 ISSUES.md、ticket 那一行是 [x] → 查證據鏈（AC 都有 commit、報告有每條 AC、報告引用的證據檔在、回顧已寫、
//   docs/specs 底下該編號的檔都已 commit、實測題都回「符合」），缺了就 block 並列出缺什麼；兩種模式都查。
// - 未結案時這一輪有動手：報告判定符合（data-verdict="pass"）且帶題號（data-q）的題，ISSUES.md 那一題沒填「→」→ block。
// - stop_hook_active（補寫後那次）放行；不是 spec 開發對話不動作；任何錯誤一律放行（fail-open）。
// 與 handoff-guard.cjs 各自獨立（它只匯出 verifyAsks），「這一輪」的判定照抄它；要回退時拿掉 hooks.json 的這一行即可。
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const TAIL_BYTES = 1024 * 1024; // 這一輪：只讀 transcript 檔尾
const HEAD_BYTES = 256 * 1024;  // 第一則使用者訊息：只讀檔頭
const REPORT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);
const COMMIT_TOOLS = new Set(['Bash', 'PowerShell']);
const COMMIT_RE = /\bgit\b[^\n;&|]*?\scommit\b/;
const ID = '[A-Za-z0-9][\\w-]{0,30}'; // 同 server/routes/spec.js 收 ticketId 的檢查
const HEAD_RE = new RegExp(`^請照 (.+?) (全自動)?開發 (${ID})：`); // <檔> 可能含「：」，不切第一個「：」
const ENV_RE = new RegExp(`^(auto|dev):(${ID})$`);

// prefill → { mode, id } | null（同 devmark.parse）
function parse(prefill) {
  if (typeof prefill !== 'string') return null;
  const m = prefill.match(HEAD_RE);
  return m ? { mode: m[2] ? 'auto' : 'dev', id: m[3] } : null;
}

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}
function readLines(file, fromHead) {
  const size = fs.statSync(file).size;
  const n = Math.min(size, fromHead ? HEAD_BYTES : TAIL_BYTES);
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(n);
  fs.readSync(fd, buf, 0, n, fromHead ? 0 : size - n);
  fs.closeSync(fd);
  const lines = buf.toString('utf8').split('\n');
  if (n < size) { if (fromHead) lines.pop(); else lines.shift(); } // 截斷的那一行
  const out = [];
  for (const l of lines) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch { /* 截斷行 */ } }
  return out;
}
// 「這一輪」的邊界：與 handoff-guard 的 isRealUser 相同
const isTurnStart = (e) => {
  if (e.type !== 'user' || e.isSidechain) return false;
  const c = e.message && e.message.content;
  if (typeof c === 'string') return true;
  return Array.isArray(c) && !c.some((b) => b && b.type === 'tool_result');
};
// 認對話用的第一則真實使用者訊息：另外排除 isMeta（指令 caveat、hook 注入這類）
const isRealFirst = (e) => isTurnStart(e) && !e.isMeta;
const textOf = (e) => {
  const c = e.message.content;
  return typeof c === 'string' ? c : c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
};
function modeOf(env, tp) {
  const m = String(env.CC_WB_SPEC_DEV || '').match(ENV_RE);
  if (m) return { mode: m[1], id: m[2] };
  const first = readLines(tp, true).find(isRealFirst);
  return first ? parse(textOf(first)) : null;
}
function currentTurn(entries) {
  let i = entries.length - 1;
  while (i >= 0 && !isTurnStart(entries[i])) i--;
  return entries.slice(i + 1).filter((e) => e.type === 'assistant' && !e.isSidechain && e.message && Array.isArray(e.message.content));
}
const isReport = (p, id) => {
  const f = String(p || '').replace(/\\/g, '/').toLowerCase(), want = `docs/specs/${id}_報告.html`.toLowerCase();
  return f === want || f.endsWith('/' + want);
};
// 全自動（CC-89）：切片由子代理開發、更新報告並 commit，主對話只派工和驗收；派工（Agent）、驗收（git show、tail）和改 ISSUES.md
// 不算動手，只有主對話自己用編輯工具改了別的檔、或自己 git commit 才算。指令裡帶到報告檔名（git add、更新報告的腳本）也算寫了報告。
function analyze(turn, id) {
  let edits = 0, report = false, commit = false;
  const name = `${id}_報告.html`.toLowerCase();
  for (const e of turn) {
    for (const b of e.message.content) {
      if (!b || b.type !== 'tool_use') continue;
      const input = b.input || {};
      if (REPORT_TOOLS.has(b.name) && isReport(input.file_path, id)) report = true;
      else if ((REPORT_TOOLS.has(b.name) || b.name === 'NotebookEdit') && !ISSUES_RE.test(String(input.file_path || input.notebook_path || ''))) edits++;
      const cmd = String(input.command || '');
      if (COMMIT_TOOLS.has(b.name) && COMMIT_RE.test(cmd)) commit = true;
      if (COMMIT_TOOLS.has(b.name) && cmd.toLowerCase().includes(name)) report = true;
    }
  }
  return { autoWork: edits >= 1 || commit, report, commit };
}

const MARK = /(^|\n)[ \t>*_]*📌\s*接續/; // 與 handoff-guard 同一判定：要獨立成行
// 報告怎麼產生的重點（D14）：compact 之後第一則指示可能已不在上下文，reason 自己帶重點。
// CC-95 ①：報告由工作台的 report-cli.js 從切片 JSON 組出，跑那支指令時指令裡含 <id>_報告.html，wroteReport 就認得
const htmlKeys = (id) => `報告不要手寫 html：把每個切片的結果寫成 docs/specs/${id}_evidence/slices/S<n>.json（收尾另寫 final.json），再跑開發指示裡的報告指令（node <工作台>/v2/core/spec/report-cli.js docs/specs/${id}_報告.html）組出報告；指令列出資料問題時修好 JSON 再跑。非自動測試的 AC 判定符合一定要有證據圖片。詳細規格在 spec 檔的開發指示（這個對話的第一則訊息）。`;
function reason(mode, id) {
  const file = `docs/specs/${id}_報告.html`;
  if (mode === 'auto') return `這是 spec ${id} 的全自動開發對話：這一輪有動手，但沒有更新報告 ${file}。結束這一輪之前，先寫好（或更新）最終報告和 ${file} 並 commit；做完或中途要停都一樣。${htmlKeys(id)}如果這一輪跟 spec 無關（例如在做別的事），不用寫報告，在回覆裡說明這一輪跟 spec 無關即可。`;
  return `這是 spec ${id} 的開發對話：這一輪跑了 git commit，但沒有更新報告 ${file}。每個切片做完都要更新這份報告並 commit。${htmlKeys(id)}如果這次 commit 跟 spec 無關，不用更新報告，在回覆裡說明這次 commit 跟 spec 無關即可。`;
}

// ── 結案時的證據鏈：這一輪碰了 ISSUES.md、那張 ticket 是 [x] 才查（AC 的 commit 標記與 core/issues.js 的 acProgress 同一套）──
const ISSUES_RE = /(^|[\\/])ISSUES\.md$/i;
const VERIFY_OPTS = '（符合／不符合／沒測到）';
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function gitOut(dir, args) {
  try { return execFileSync('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
// 這一輪碰到的 ISSUES.md：Write／Edit 的路徑優先，指令裡提到的退回專案根目錄
function issuesFile(turn, cwd) {
  let touched = false;
  for (const e of turn) for (const b of e.message.content) {
    if (!b || b.type !== 'tool_use') continue;
    const input = b.input || {};
    if (REPORT_TOOLS.has(b.name) && ISSUES_RE.test(String(input.file_path || ''))) {
      const f = path.resolve(cwd, String(input.file_path));
      if (fs.existsSync(f)) return f;
      touched = true;
    }
    if (COMMIT_TOOLS.has(b.name) && String(input.command || '').includes('ISSUES.md')) touched = true;
  }
  return touched ? findIssues(cwd) : null;
}
// 專案根目錄的 ISSUES.md（worktree 時退回主工作目錄）
function findIssues(cwd) {
  const top = (gitOut(cwd, ['rev-parse', '--show-toplevel']) || '').trim();
  const common = (gitOut(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']) || '').trim();
  for (const d of [top, cwd, common && path.dirname(common)]) if (d && fs.existsSync(path.join(d, 'ISSUES.md'))) return path.join(d, 'ISSUES.md');
  return null;
}
// ticket 那一行與底下的待確認：{ status, spec, asks: [{ n, text }] }
function rowOf(text, id) {
  const lines = text.split(/\r?\n/), re = new RegExp(`^- \\[(.)\\] ${escRe(id)}(?=\\s|〔)`);
  const i = lines.findIndex((l) => re.test(l));
  if (i < 0) return null;
  const asks = [];
  for (let k = i + 1; k < lines.length && /^\s+\S/.test(lines[k]); k++) {
    const m = lines[k].match(/^\s+(\d+)\.\s+(.*)$/);
    if (m) asks.push({ n: Number(m[1]), text: m[2] });
    else if (asks.length) asks[asks.length - 1].text += '\n' + lines[k].trim();
  }
  return { status: lines[i].match(re)[1], spec: ((lines[i].match(/｜spec：([^｜]+)/) || [])[1] || '').trim(), asks };
}
function chainProblems(root, id, row) {
  const out = [], specs = path.join(root, 'docs', 'specs'), rel = (f) => path.relative(root, f).replace(/\\/g, '/');
  const isGit = gitOut(root, ['rev-parse', '--git-dir']) !== null;
  const tagRe = new RegExp(`\\[${escRe(id)}\\s+([^\\]]+)\\]`, 'gi');
  const pick = (s) => { const set = new Set(); for (const m of String(s).matchAll(tagRe)) for (const a of m[1].match(/AC\d+\.\d+/g) || []) set.add(a); return set; };
  let acs = [];
  if (row.spec) {
    try { acs = [...pick(fs.readFileSync(path.resolve(root, row.spec), 'utf8'))]; } catch { out.push(`讀不到 spec 檔 ${row.spec}`); }
  }
  if (isGit && acs.length) {
    const done = pick(gitOut(root, ['log', '--all', '--format=%B', '--fixed-strings', `--grep=[${id} `, '-n', '1000']) || '');
    const miss = acs.filter((a) => !done.has(a));
    if (miss.length) out.push(`這些 AC 沒有帶 [${id} AC…] 標記的 commit：${miss.join('、')}`);
  }
  const report = path.join(specs, `${id}_報告.html`);
  let html = null;
  try { html = fs.readFileSync(report, 'utf8'); } catch { out.push(`沒有報告 ${rel(report)}`); }
  if (html !== null) {
    const noCard = acs.filter((a) => !new RegExp(`${escRe(a)}(?![\\d])`).test(html));
    if (noCard.length) out.push(`報告裡沒有這些 AC 的卡片：${noCard.join('、')}`);
    const broken = new Set();
    for (const m of html.matchAll(/(?:src|href)\s*=\s*["']([^"'#?]+)["']/gi)) {
      if (!m[1].includes(`${id}_evidence/`) || /^[a-z]+:/i.test(m[1])) continue;
      let p; try { p = decodeURI(m[1]); } catch { p = m[1]; }
      if (!fs.existsSync(path.resolve(specs, p))) broken.add(p);
    }
    if (broken.size) out.push(`報告引用的證據檔不存在：${[...broken].join('、')}`);
  }
  const retro = path.join(specs, `${id}_回顧.md`);
  if (!fs.existsSync(retro)) out.push(`沒有回顧文件 ${rel(retro)}`);
  // CC-120：收尾的完整測試比對（baseline-cli --compare）有新增失敗不准結案；沒有比對結果（舊單、一般開發）不擋
  try {
    const added = JSON.parse(fs.readFileSync(path.join(specs, `${id}_evidence`, 'fulltest-compare.json'), 'utf8')).added;
    if (Array.isArray(added) && added.length) out.push(`完整測試比對開工前基準線有新增失敗 ${added.length} 條（先修好再重跑比對）：${added.slice(0, 5).join('、')}${added.length > 5 ? '…' : ''}`);
  } catch { /* 沒有比對結果 */ }
  if (isGit) {
    const dirty = (gitOut(root, ['status', '--porcelain=v1', '-z', '-uall', '--', 'docs/specs']) || '').split('\0').map((s) => s.slice(3)).filter((f) => f.includes(`${id}_`));
    if (dirty.length) out.push(`spec 相關檔有未 commit 的修改：${dirty.join('、')}`);
  }
  const unverified = row.asks.filter((q) => q.text.includes(VERIFY_OPTS) && !/^\s*符合/.test((q.text.split(VERIFY_OPTS).pop().match(/→\s*([^\n]*)/) || [])[1] || ''));
  if (unverified.length) out.push(`要人實測的題還沒回「符合」：${unverified.map((q) => `第 ${q.n} 題`).join('、')}`);
  return out;
}
// ── 往回 trace（T-019 R1）：帶 [<id> …] 標記的 commit 改到的檔，對不到 spec 影響地圖「碰到的地方」、也不在 docs/specs/<id>_* 底下的 ──
// 影響地圖的路徑：去掉反引號與 :行號；結尾是 / 的當資料夾（底下的檔都算），其餘要完全相同或是它底下的檔
function impactPaths(md) {
  const sec = (String(md).split(/\r?\n## 影響地圖\r?\n/)[1] || '').split(/\r?\n## /)[0];
  const out = new Set();
  for (const row of sec.split(/\r?\n/)) {
    const cells = row.split('|').map((c) => c.trim());
    if (cells.length < 4 || /^-+$/.test(cells[2]) || cells[2] === '碰到的地方') continue;
    for (const p of cells[2].split(/[,，、;；\s]+/)) {
      const f = p.replace(/[`'"]/g, '').replace(/:\d+(-\d+)?(、\d+(-\d+)?)*$/, '').replace(/\\/g, '/');
      if (f && /[/.]/.test(f) && !/推測/.test(f)) out.add(f);
    }
  }
  return [...out];
}
function scopeCreep(root, id, specRel) {
  let md = '';
  try { md = fs.readFileSync(path.resolve(root, specRel), 'utf8'); } catch { return []; }
  const allow = impactPaths(md);
  const log = gitOut(root, ['log', '--all', '--format=', '--name-only', '--fixed-strings', `--grep=[${id} `, '-n', '1000']) || '';
  const files = [...new Set(log.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
  const inScope = (f) => f.startsWith(`docs/specs/${id}_`) || allow.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p || f.startsWith(`${p}/`)));
  return files.filter((f) => !inScope(f)).sort();
}
// 結案那一輪：{ problems, creep }；不是結案輪回 null
function closing(turn, id, cwd) {
  const f = cwd && issuesFile(turn, cwd);
  if (!f) return null;
  const row = rowOf(fs.readFileSync(f, 'utf8'), id);
  if (!row || !/^[xX]$/.test(row.status)) return null;
  const top = (gitOut(cwd, ['rev-parse', '--show-toplevel']) || '').trim();
  const root = top && fs.existsSync(path.join(top, 'docs', 'specs')) ? top : path.dirname(f);
  const problems = chainProblems(root, id, row);
  let creep = [];
  try { if (!problems.length && row.spec) creep = scopeCreep(root, id, row.spec); } catch { /* fail-open */ }
  return { problems, creep };
}
const closingText = (id, problems) => `這一輪把 ISSUES.md 裡 ${id} 那一行改成 [x]，但證據鏈不完整：\n${problems.map((p) => `- ${p}`).join('\n')}\n補齊後再結案（要補 commit 的照「一個切片一筆」併進收尾那一筆）；確定要照現況結案（例如人已經同意），在回覆裡說明原因即可。`;
// ── AI 自驗通過卻沒填答案：報告卡片 data-verdict="pass" 且帶 data-q 的題，ISSUES.md 那一題句尾沒有「→」──
// 結案前的每一輪有動手（任何工具呼叫）就查：全自動模式由子代理更新報告與 ISSUES.md，主對話這一輪不一定碰得到那兩個檔。
// 舊報告沒有 data-q／data-verdict 時不查；已結案（[x]）交給證據鏈檢查。
function passedQs(html) {
  const out = new Set();
  for (const m of html.matchAll(/<[^>]*\bdata-verdict\s*=\s*["']\s*pass\s*["'][^>]*>/gi)) {
    const q = m[0].match(/\bdata-q\s*=\s*["']([^"']*)["']/i);
    for (const n of (q ? q[1].match(/\d+/g) : null) || []) out.add(Number(n));
  }
  return out;
}
function unfilled(turn, id, cwd) {
  if (!cwd || !turn.some((e) => e.message.content.some((b) => b && b.type === 'tool_use'))) return [];
  const f = findIssues(cwd);
  if (!f) return [];
  const row = rowOf(fs.readFileSync(f, 'utf8'), id);
  if (!row || /^[xX-]$/.test(row.status)) return [];
  const top = (gitOut(cwd, ['rev-parse', '--show-toplevel']) || '').trim();
  let html = '';
  for (const d of [top, path.dirname(f)]) { try { if (d) { html = fs.readFileSync(path.join(d, 'docs', 'specs', `${id}_報告.html`), 'utf8'); break; } } catch { /* 換下一個 */ } }
  const pass = passedQs(html);
  // 全自動先套用的缺口題（「預設：…｜已自動套用」）是等人過目的決策、不是 AI 自驗題：卡片判定符合也不要求接「→」（CC-116：T-020 每片被誤擋一次）
  const settled = (q) => !q.text.includes(VERIFY_OPTS) && /已自動套用/.test(q.text);
  return row.asks.filter((q) => pass.has(q.n) && !settled(q) && !/→/.test(q.text.includes(VERIFY_OPTS) ? q.text.split(VERIFY_OPTS).pop() : q.text)).map((q) => q.n);
}
const unfilledText = (id, ns) => `報告判定符合的題，ISSUES.md 裡 ${id} 那一行還沒填答案：${ns.map((n) => `第 ${n} 題`).join('、')}。AI 自己驗證通過的題要在那一題句尾（選項括號後面）接「→ 符合（AI 自驗：證據檔相對路徑）」，待辦清單才會收成已回覆、不算要人回覆的題；要留給人實測的，把報告那張卡片的判定改成待實測（data-verdict="wait"）。`;
const creepText = (id, creep) => `${id} 結案的往回 trace：這些檔案被帶 [${id} …] 標記的 commit 改到，但對不到影響地圖（可能是範圍蔓延，也可能是測試或工具；不擋結案，請確認後寫進報告）：\n${creep.map((f) => `- ${f}`).join('\n')}`;

function main() {
  let input = {};
  try { input = JSON.parse(readStdin() || '{}'); } catch { return; }
  const { transcript_path: tp, stop_hook_active: active } = input;
  if (active || !tp || !fs.existsSync(tp)) return;
  const dev = modeOf(process.env, tp);
  if (!dev) return;
  const turn = currentTurn(readLines(tp, false));
  const { autoWork, report, commit } = analyze(turn, dev.id);
  const reasons = [];
  if (!report && (dev.mode === 'auto' ? autoWork : commit)) reasons.push(reason(dev.mode, dev.id));
  let creep = [];
  try { const c = closing(turn, dev.id, input.cwd); if (c?.problems.length) reasons.push(closingText(dev.id, c.problems)); else if (c) creep = c.creep; } catch { /* fail-open */ }
  try { const ns = unfilled(turn, dev.id, input.cwd); if (ns.length) reasons.push(unfilledText(dev.id, ns)); } catch { /* fail-open */ }
  // T-028 AC3.1／AC3.2：兩支 hook 同時擋時補寫輪常只補報告，所以回覆還沒附獨立成行的「📌 接續」就在尾端再提醒一次
  const lam = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '';
  const tail = MARK.test(lam) ? '' : '\n結尾也要附 📌 接續。';
  if (reasons.length) process.stdout.write(JSON.stringify({ decision: 'block', reason: reasons.join('\n\n') + tail }));
  else if (creep.length) process.stdout.write(JSON.stringify({ systemMessage: creepText(dev.id, creep) })); // 只提醒、不擋（T-019 D2）
}

// 測試直接 require 判定函式時不跑 main（不讀 stdin）
if (require.main === module) { try { main(); } catch { /* fail-open */ } }
module.exports = { parse, scopeCreep };

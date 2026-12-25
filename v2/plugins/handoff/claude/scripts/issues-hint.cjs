#!/usr/bin/env node
// SessionStart hook：工作目錄有 ISSUES.md 時注入未完成項＋下一個新編號，讓新開項目不撞號；沒有檔就不輸出。
// 行格式與 v2/core/issues.js、handoff-guard.cjs 同步。錯誤一律放行（fail-open）。
// 自動歸檔：新開對話（非 resume）時已結案（[x]／[-]）的條目達 ARCHIVE_MIN 條，就連同底下縮排的子行附加到 ISSUES-archive.md 檔尾，
// 讓整份讀 ISSUES.md 的成本只剩未完成項；統計與下一個編號照兩份合算，不會撞號。寫入前再比一次 mtime，有人剛改過就這次不搬。
'use strict';
const fs = require('fs');
const path = require('path');

const ISSUE_RE = /^\s*(?:[-*+]\s*)?\[([ xX~?-])\]\s*([A-Za-z][A-Za-z0-9]{0,11}-\d{1,4})(?![\w-])/;
const MAX_LINES = 40, MAX_LEN = 220, ARCHIVE_MIN = 20;
const ARCHIVE = 'ISSUES-archive.md';
const ARCHIVE_HEAD = ['# ISSUES 歸檔', '', '已結案的待辦，開新對話時由 hook 從 ISSUES.md 自動搬來。查舊結論用 grep 找編號，不要整份讀。', ''];
const indentOf = (l) => l.match(/^\s*/)[0].length;

// 一條＝issue 行＋底下縮排更深的子行；同 id 多行以最後一行的狀態為準，結案就整組搬走。不到門檻回 null
function splitClosed(text) {
  const lines = text.split(/\r?\n/), owner = new Array(lines.length).fill(null), last = new Map();
  let cur = null;
  lines.forEach((l, i) => {
    const m = l.match(ISSUE_RE);
    if (m) { cur = { id: m[2].toUpperCase(), ind: indentOf(l) }; owner[i] = cur.id; last.set(cur.id, m[1]); return; }
    if (cur && l.trim() && indentOf(l) > cur.ind) owner[i] = cur.id;
    else if (l.trim()) cur = null;
  });
  const closed = new Set([...last].filter(([, s]) => /[xX-]/.test(s)).map(([id]) => id));
  if (closed.size < ARCHIVE_MIN) return null;
  const keep = [], moved = [];
  lines.forEach((l, i) => (owner[i] && closed.has(owner[i]) ? moved : keep).push(l));
  return { keep, moved, count: closed.size };
}

function archiveClosed(dir, file, text) {
  const cut = splitClosed(text);
  if (!cut) return null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const arch = path.join(dir, ARCHIVE);
  let old = ARCHIVE_HEAD.join(eol);
  try { old = fs.readFileSync(arch, 'utf8').replace(/\s*$/, eol); } catch { /* 第一次歸檔 */ }
  const keepText = cut.keep.join(eol).replace(/(\r?\n){3,}/g, eol + eol);
  if (fs.readFileSync(file, 'utf8') !== text) return null; // 剛被別的對話或 App 改過：下次再搬
  fs.writeFileSync(arch, old + cut.moved.join(eol) + eol);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, keepText);
  fs.renameSync(tmp, file);
  return { text: keepText, count: cut.count };
}

// 專案編號前綴（CC-49）：docs/specs/.ticket-prefix 有合格的前綴時，下一號照這個前綴編；算法與 v2/core/spec/prefix.js＋pipeline.js 的
// suggestTicketId 相同（同前綴的 spec 檔名分大小寫、ISSUES.md 的「- [.] 前綴-n」不分大小寫，取最大號加 1、至少 3 位），改一處要兩處同步。
// 沒設定、空檔或格式不合回 null，照舊取出現最多的前綴。
const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,11}$/;
function prefixNext(dir, text) {
  let pre;
  try { pre = fs.readFileSync(path.join(dir, 'docs', 'specs', '.ticket-prefix'), 'utf8').trim(); } catch { return null; }
  if (!PREFIX_RE.test(pre)) return null;
  pre = pre.toUpperCase();
  let max = 0, names = [];
  try { names = fs.readdirSync(path.join(dir, 'docs', 'specs')); } catch { /* */ }
  for (const n of names) { const m = n.match(new RegExp(`^${pre}-(\\d+)[_.-]`)); if (m) max = Math.max(max, +m[1]); }
  for (const m of text.matchAll(new RegExp(`^\\s*-\\s*\\[.\\]\\s*${pre}-(\\d+)\\b`, 'gim'))) max = Math.max(max, +m[1]);
  return `${pre}-${String(max + 1).padStart(3, '0')}`;
}

try {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { /* */ }
  const dir = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  if (!dir) process.exit(0);
  const file = path.join(dir, 'ISSUES.md');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { process.exit(0); }
  let archived = null;
  if (input.source !== 'resume') try { archived = archiveClosed(dir, file, text); } catch { /* 搬不了照舊注入 */ }
  if (archived) text = archived.text;
  let archText = '';
  try { archText = fs.readFileSync(path.join(dir, ARCHIVE), 'utf8'); } catch { /* 沒有歸檔 */ }
  const all = archText + '\n' + text; // 歸檔在前：同 id 兩邊都有時以 ISSUES.md 為準
  const last = new Map();   // id → { s, line }（同 id 多行以後面為準）
  const nums = new Map();   // 前綴 → { max, width, count }
  for (const line of all.split(/\r?\n/)) {
    const m = line.match(ISSUE_RE);
    if (!m) continue;
    const id = m[2].toUpperCase();
    last.set(id, { s: m[1], line: line.trim() });
    const [, pre, n] = id.match(/^(.+)-(\d+)$/);
    const p = nums.get(pre) || { max: 0, width: n.length, count: 0 };
    p.max = Math.max(p.max, Number(n)); p.width = Math.max(p.width, n.length); p.count++;
    nums.set(pre, p);
  }
  if (!last.size) process.exit(0);
  const open = [...last.values()].filter((x) => !/[xX-]/.test(x.s));
  const [pre, p] = [...nums.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  const nextId = prefixNext(dir, all) || `${pre}-${String(p.max + 1).padStart(p.width, '0')}`;
  const moved = archived ? `這次把 ${archived.count} 條已結案的搬到 ${ARCHIVE}。` : '';
  const arch = archText ? `已結案的舊條目在同目錄 ${ARCHIVE}，要查用 grep 找編號，不要整份讀。` : '';
  const out = [`[ISSUES] 這個目錄的跨對話待辦 ${file}：未完成 ${open.length}／共 ${last.size}；新開項目從 ${nextId} 編起。改檔前先重讀最新版（App 或其他對話可能改過），只改相關行。${moved}${arch}`];
  // resume：對話裡已有開場注入的完整清單，只補一行最新統計與編號，不重複整份
  if (input.source === 'resume') { process.stdout.write(out[0] + '需要細節時直接讀檔。\n'); process.exit(0); }
  for (const x of open.slice(0, MAX_LINES)) out.push(x.line.length > MAX_LEN ? x.line.slice(0, MAX_LEN) + '…' : x.line);
  if (open.length > MAX_LINES) out.push(`…另有 ${open.length - MAX_LINES} 條未完成，見檔案`);
  process.stdout.write(out.join('\n') + '\n');
} catch { /* fail-open */ }
process.exit(0);

// v2/core/spec/preflight-cli.js — 開工前檢查（T-029 R2）。
// 用法：node preflight-cli.js <spec md 路徑>（在 spec md 所在的 git repo 執行，只讀 git、不寫檔）
// 只算影響地圖路徑（scope.js 的 inScope），並排除 docs/specs/<編號>_ 開頭的檔與 ISSUES.md、ISSUES-archive.md。
// 三項：(1) 基準 commit 之後碰到影響路徑、不帶本單 `[<編號> …]` 標記的 commit；
//      (2) 目前 worktree 的未 commit／未追蹤檔（本單切片 JSON 的 handoff.files、tempFiles 視為中斷殘留，不算）；
//      (3) 其他 worktree（含主 worktree）有、目前 HEAD 沒有的 commit，以及它們的未 commit 檔。
// 標準輸出：「通過」（結束碼 0）或「重疊：」加逐行檔名（結束碼 2）；工具失敗結束碼 1、原因在 stderr。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseSpec } from './toolchain/card.js';
import { impactPaths, inScope, normPath, gitPaths } from './toolchain/scope.js';

const fail = (msg) => { console.error(msg); process.exit(1); };
const warn = (msg) => console.error(`警告：${msg}`);
const git = (cwd, args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const specFile = process.argv[2];
if (!specFile) fail('用法：node preflight-cli.js <docs/specs/<編號>_<標題>.md>');
const abs = path.resolve(specFile);
let text;
try { text = fs.readFileSync(abs, 'utf8'); } catch (e) { fail(`讀不到 spec：${e.message}`); }
const spec = parseSpec(text);
const id = (path.basename(abs).match(/^([A-Za-z]+-\d+)_/) || [])[1];
if (!id) fail('spec 檔名要以「<編號>_」開頭，取不到編號');
if (!spec.base) fail('spec 沒有「基準 commit：`…`」，沒有比對起點');
let top;
try { top = normPath(git(path.dirname(abs), ['rev-parse', '--show-toplevel']).trim()); } catch (e) { fail(`不是 git repo：${String(e.stderr || e.message).trim()}`); }

const paths = impactPaths(text);
const docPrefix = `docs/specs/${id}_`;
const relevant = (f) => !f.startsWith(docPrefix) && f !== 'ISSUES.md' && f !== 'ISSUES-archive.md' && inScope(f, paths);
const mark = new RegExp(`\\[${esc(id)} [^\\]]*\\]`);

// 本單切片 JSON 列出的中斷殘留
const residual = [];
try {
  const dir = path.join(top, 'docs', 'specs', `${id}_evidence`, 'slices');
  for (const f of fs.readdirSync(dir)) {
    if (!/\.json$/i.test(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const add = (x) => { const p = typeof x === 'string' ? x : x && x.path; if (typeof p === 'string') residual.push(normPath(p)); };
      for (const x of (j.handoff && Array.isArray(j.handoff.files)) ? j.handoff.files : []) add(x);
      for (const x of Array.isArray(j.tempFiles) ? j.tempFiles : []) add(x);
    } catch { /* 壞掉的切片 JSON 當作沒有 */ }
  }
} catch { /* 沒有 slices 資料夾 */ }
const isResidual = (f) => residual.some((r) => same(r, f) || (r.endsWith('/') && f.toLowerCase().startsWith(r.toLowerCase())));

const hits = []; const seen = new Set();
const add = (prefix, f) => { const line = prefix ? `${prefix}: ${f}` : f; if (!seen.has(line)) { seen.add(line); hits.push(line); } };

// 一段 git log 範圍內，不帶本單標記的 commit 改到的相關檔
function commitFiles(cwd, range) {
  const out = git(cwd, ['log', '--format=%H%x1f%B%x1e', ...range]);
  const files = [];
  for (const rec of out.split('\x1e')) {
    const [h, msg = ''] = rec.replace(/^\s+/, '').split('\x1f');
    if (!h || mark.test(msg)) continue;
    files.push(...gitPaths(cwd, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--root', h.trim()]).filter(relevant));
  }
  return files;
}

try { for (const f of commitFiles(top, [`${spec.base}..HEAD`])) add('', f); } catch (e) { fail(`git log 失敗：${String(e.stderr || e.message).trim()}`); }
for (const f of gitPaths(top, ['status']).filter(relevant)) if (!isResidual(f)) add('', f);

// 其他 worktree
let list = '';
try { list = git(top, ['worktree', 'list', '--porcelain']); } catch (e) { fail(`git worktree list 失敗：${String(e.stderr || e.message).trim()}`); }
for (const block of list.split(/\r?\n\r?\n/)) {
  const wt = {};
  for (const l of block.split(/\r?\n/)) {
    const m = l.match(/^(\S+)(?: (.*))?$/);
    if (m) wt[m[1]] = m[2] === undefined ? true : m[2];
  }
  if (!wt.worktree || wt.bare) continue;
  const wp = normPath(wt.worktree);
  if (same(wp, top)) continue;
  if (wt.prunable !== undefined || !fs.existsSync(wt.worktree)) { warn(`worktree 已不存在或可清理，略過：${wp}`); continue; }
  try {
    const ref = typeof wt.branch === 'string' ? wt.branch.replace(/^refs\/heads\//, '') : wt.HEAD;
    if (!ref) { warn(`worktree 沒有可比對的分支或 HEAD，略過：${wp}`); continue; }
    git(wp, ['rev-parse', '--git-dir']);
    for (const f of commitFiles(top, [`${spec.base}..${ref}`, '--not', 'HEAD'])) add(wp, f);
    for (const f of gitPaths(wp, ['status']).filter(relevant)) add(wp, f);
  } catch (e) { warn(`worktree 檢查失敗，略過：${wp}（${String(e.stderr || e.message).trim().split('\n')[0]}）`); }
}

if (!hits.length) { console.log('通過'); process.exit(0); }
console.log(['重疊：', ...hits].join('\n'));
process.exit(2);

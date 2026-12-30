// v2/core/spec/related-cli.js — T-029 R4：改動檔 → 相關的守護測試清單。
// 用法：node related-cli.js <spec md> [--diff [ref]] [--files a b …] [--filter]
// 搜尋詞＝改動檔的檔名主幹（長度 < 4 不用、stderr 警告）＋ .cs／.js 裡宣告的 class 名；拿去測試目錄做字面比對（不當 regex）。
// 結果與 guards-cli 的 tests（guardTests）、固定帶的全域守門（alwaysTests）依路徑去重合併；預設每行一個路徑，--filter 印 uloop 用的類別篩選字串。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseSpec, guardList, guardHits } from './toolchain/card.js';
import { gitPaths, normPath } from './toolchain/scope.js';

const DEFAULT_DIRS = ['v2/test', 'test', 'tests'];
const SKIP = new Set(['.git', 'node_modules', 'Library', 'Temp', 'obj', 'bin', 'Logs', '.uloop', '.claude']);
const MAX_BYTES = 2 * 1024 * 1024;

function walk(dir, visit) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, visit); } else if (e.isFile()) visit(p);
  }
}

function readText(p) {
  try {
    if (fs.statSync(p).size > MAX_BYTES) return null;
    const buf = fs.readFileSync(p);
    return buf.includes(0) ? null : buf.toString('utf8');
  } catch { return null; }
}

// 測試目錄：cc-slice.json 的 testDirs（只用它）；否則預設目錄加上整個 repo 裡叫 Tests 的資料夾
export function testRoots(root) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'cc-slice.json'), 'utf8'));
    if (Array.isArray(cfg.testDirs)) return cfg.testDirs.map((d) => path.resolve(root, String(d)));
  } catch { /* 沒設定或壞掉就用預設 */ }
  const dirs = DEFAULT_DIRS.map((d) => path.resolve(root, d));
  const walkTests = (dir) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      if (!e.isDirectory() || SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.name === 'Tests') dirs.push(p); else walkTests(p);
    }
  };
  walkTests(root);
  return dirs;
}

export function searchTerms(root, changed, warn = () => {}) {
  const terms = new Set();
  for (const f of changed) {
    const stem = path.posix.basename(f).replace(/\.[^.]*$/, '');
    if (stem.length < 4) warn(`警告：${f} 的檔名主幹「${stem}」不到 4 個字，不拿來當搜尋詞`);
    else terms.add(stem);
    if (/\.(cs|js)$/i.test(f)) {
      const txt = readText(path.resolve(root, f));
      if (txt) for (const m of txt.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)) terms.add(m[1]);
    }
  }
  return [...terms];
}

export function findTests(root, terms) {
  if (!terms.length) return [];
  const seen = new Set(); const out = [];
  for (const d of testRoots(root)) {
    walk(d, (p) => {
      const rel = normPath(path.relative(root, p));
      if (seen.has(rel)) return;
      seen.add(rel);
      const txt = readText(p);
      if (txt !== null && terms.some((t) => txt.includes(t))) out.push(rel);
    });
  }
  return out;
}

export function classNames(root, files) {
  const names = [];
  for (const f of files) {
    if (!/\.cs$/i.test(f)) continue;
    const txt = readText(path.resolve(root, f));
    if (txt) for (const m of txt.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)) if (!names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

// CC-131：每片固定帶上的全域守門——測試目錄裡的 public-gate.test.*，加上 cc-slice.json 的 alwaysTests（存在的才列）
export function alwaysTests(root) {
  const out = [];
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'cc-slice.json'), 'utf8'));
    if (Array.isArray(cfg.alwaysTests)) for (const t of cfg.alwaysTests) if (fs.existsSync(path.resolve(root, String(t)))) out.push(normPath(String(t)));
  } catch { /* 沒設定或壞掉就只帶公開閘門 */ }
  for (const d of testRoots(root)) walk(d, (p) => { if (/^public-gate\.test\./.test(path.basename(p))) out.push(normPath(path.relative(root, p))); });
  return out;
}

export function related({ spec, root, changed, warn }) {
  const found = findTests(root, searchTerms(root, changed, warn));
  const guard = guardHits(guardList(spec), changed).tests.map(normPath);
  const list = [];
  for (const p of [...found, ...guard, ...alwaysTests(root)]) if (p && !list.includes(p)) list.push(p);
  return list;
}

function main() {
  const args = process.argv.slice(2);
  const flag = (n) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
  const optArg = (n) => { const i = args.indexOf(n); if (i < 0) return null; const v = args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : ''; args.splice(i, v ? 2 : 1); return v; };
  const filter = flag('--filter');
  let files = null;
  const fi = args.indexOf('--files');
  if (fi >= 0) { let j = fi + 1; while (j < args.length && !args[j].startsWith('--')) j++; files = args.slice(fi + 1, j); args.splice(fi, j - fi); }
  const diff = optArg('--diff');
  const [file] = args;
  if (!file || !/\.md$/i.test(file)) { console.error('用法：node related-cli.js <docs/specs/<編號>_<標題>.md> [--diff [ref]] [--files a b …] [--filter]'); process.exit(1); }
  let spec;
  try { spec = parseSpec(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`讀不到 spec：${e.message}`); process.exit(1); }
  const specDir = path.dirname(path.resolve(file));
  let root = process.cwd();
  try { root = execFileSync('git', ['-C', specDir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || root; } catch { /* 非 git：用目前目錄 */ }
  let changed;
  if (files !== null) changed = files.map(normPath).filter(Boolean);
  else {
    const ref = diff || spec.base;
    if (!ref) { console.error('spec 沒有基準 commit，--diff 要給 ref'); process.exit(1); }
    changed = [...new Set([...gitPaths(root, ['diff', '--name-only', ref, '--']), ...gitPaths(root, ['ls-files', '--others', '--exclude-standard', '--full-name'])])];
  }
  const list = related({ spec, root, changed, warn: (m) => console.error(m) });
  if (filter) {
    const names = classNames(root, list).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    console.log(names.join('|'));
  } else if (list.length) console.log(list.join('\n'));
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

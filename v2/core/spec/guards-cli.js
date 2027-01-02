// v2/core/spec/guards-cli.js — 舊行為基準線的機器可讀清單（CC-103）。
// 用法：node <工作台>/v2/core/spec/guards-cli.js <spec md 路徑> [--diff [ref]] [--files a.js,b.unity]
// 不帶選項：印出每條 B 的 { id, title, where, guards:[{ file, object }], baseRef, guardTests } JSON。
// --diff：和 ref（預設 spec 的基準 commit）比，工作目錄改到的檔（含未追蹤）對 guards，--files 直接給檔名；
// 這兩種多印 changed 與 { hits, tests, unguarded }：tests＝要重跑的守護測試，unguarded＝碰到了卻沒有守護測試的 B。
// 給切片工具組（CC-96，改到 guards 的檔就跑 guardTests）與收尾驗收子代理（CC-97）用；只讀 spec md 與 git，不寫檔。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseSpec, guardList, guardHits } from './toolchain/card.js';

const args = process.argv.slice(2);
const take = (flag) => { const i = args.indexOf(flag); if (i < 0) return null; const v = args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : ''; args.splice(i, v ? 2 : 1); return v; };
const files = take('--files'), diff = take('--diff');
const [file] = args;
if (!file || !/\.md$/i.test(file)) { console.error('用法：node guards-cli.js <docs/specs/<編號>_<標題>.md> [--diff [ref]] [--files a.js,b.unity]'); process.exit(1); }
let spec;
try { spec = parseSpec(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`讀不到 spec：${e.message}`); process.exit(1); }
const out = { spec: file.replace(/\\/g, '/'), base: spec.base, baseline: guardList(spec) };
let changed = null;
if (files !== null) changed = files.split(/[,，、\s]+/).filter(Boolean);
else if (diff !== null) {
  const ref = diff || spec.base;
  if (!ref) { console.error('spec 沒有基準 commit，--diff 要給 ref'); process.exit(1); }
  const git = (...a) => execFileSync('git', ['-C', path.dirname(path.resolve(file)), ...a], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter(Boolean);
  try { changed = [...new Set([...git('diff', '--name-only', ref, '--'), ...git('ls-files', '--others', '--exclude-standard', '--full-name', ':/')])]; } catch (e) { console.error(`git diff 失敗：${e.message}`); process.exit(1); }
  out.ref = ref;
}
if (changed) Object.assign(out, { changed }, guardHits(out.baseline, changed));
console.log(JSON.stringify(out, null, 2));

// npm test 的執行器：自動收集 v2/test/*.test.js（不再在 package.json 逐檔列名），可只跑一部分，平行數看可用記憶體。
//   npm test                        全部，分階段執行 unit → main → 負載敏感低平行（push 前的最後一關；發布流程也跑）
//   npm test -- spec agents         只跑這些模組宣告的 tests（id 見 docs/AI/features.md）；也可直接給 v2/test/x.test.js
//   npm test -- --changed[=<ref>]   只跑和改動有關的測試（預設對 HEAD＝未 commit 的改動＋未追蹤檔；--changed=origin/main 連未 push 的 commit）
//   npm test -- --tier=<unit|integration|e2e>  只跑該層（層清單在 tools/test-layers.mjs），可和模組 id、--changed 疊加取交集
//   npm test -- --list              只印出會跑哪些檔（每行：路徑 tab 層名），不執行
//   --concurrency=N 或環境變數 CC_TEST_CONCURRENCY 指定平行數；其他參數（如 --test-name-pattern=...）原樣交給 node --test
// 改動對測試：模組宣告 files → tests、測試直接 import 的檔（經 v2/test 輔助檔也算）、測試內文提到改動檔的檔名；改到共用設定（ALL_TRIGGERS）就全跑。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { loadDecls } from './features.mjs';
import { LAYERS, TIERS, tierOf } from './test-layers.mjs';
import { findLeftovers, leftoverExitCode, listProcesses } from './ptyhost-leftovers.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEST_DIR = 'v2/test';
// 刻意不跑的測試檔：['某檔.test.js', '原因']
export const EXCLUDED = new Map([]);
// 改到這些檔就全跑（package.json 不算：每次升版都會改到）
export const ALL_TRIGGERS = new Set(['tools/test.mjs', 'tools/test-layers.mjs']);
export const MAX_CONCURRENCY = 4; // 8 最快，但 6 仍會讓開發機負載過高（docs/AI/workflow.md）
export const PER_WORKER = 800 * 1024 * 1024; // 每個平行的測試檔（含它起的 server／子行程）粗估
export const RESERVE = 1024 * 1024 * 1024; // 留給系統與其他程式

/** 全部要跑的測試檔（repo 相對路徑，照檔名排序） */
export function allTests(root = REPO) {
  return fs.readdirSync(path.join(root, TEST_DIR)).filter((f) => f.endsWith('.test.js') && !EXCLUDED.has(f)).sort()
    .map((f) => `${TEST_DIR}/${f}`);
}

/** 平行數：可用記憶體扣掉保留量後能撐幾份，限制在 1～MAX_CONCURRENCY、不超過 CPU 數 */
export function autoConcurrency(free = os.freemem(), cpus = os.availableParallelism?.() ?? os.cpus().length) {
  return Math.max(1, Math.min(MAX_CONCURRENCY, cpus, Math.floor((free - RESERVE) / PER_WORKER)));
}

export const MAX_UNIT_CONCURRENCY = 8; // 只有 unit 階段（純 in-process、不起 server）可以超過 MAX_CONCURRENCY
export const MAX_LOAD_SENSITIVE = 2;

/**
 * 各階段平行數（純函式）。flag＝--concurrency 的數值、env＝CC_TEST_CONCURRENCY 字串（flag 優先於 env，沿用 533c7cb）。
 * 指定 N：unit＝main＝N，loadSensitive＝min(N, 2)；沒指定：unit＝min(8, cpu, 記憶體公式)、main＝autoConcurrency、loadSensitive＝min(2, main)。
 */
export function phaseConcurrency({ cpu = 1, freeMem = 0, flag, env } = {}) {
  const given = Number(flag) || Number(env) || 0;
  if (given >= 1) {
    const n = Math.floor(given);
    return { unit: n, main: n, loadSensitive: Math.min(n, MAX_LOAD_SENSITIVE) };
  }
  const byMem = Math.max(1, Math.floor((freeMem - RESERVE) / PER_WORKER));
  const main = autoConcurrency(freeMem, cpu);
  return { unit: Math.max(1, Math.min(MAX_UNIT_CONCURRENCY, cpu, byMem)), main, loadSensitive: Math.min(MAX_LOAD_SENSITIVE, main) };
}

/** 排程順序（純函式）：有 slowMs 的由大到小、相同依路徑字典序，排在最前；沒有 slowMs 的接在後面依路徑字典序 */
export function scheduleFiles(files, layers = LAYERS) {
  const ms = (f) => layers[String(f).replace(/\\/g, '/')]?.slowMs;
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...files].sort((a, b) => {
    const x = ms(a), y = ms(b);
    if (x !== undefined && y !== undefined) return y - x || cmp(a, b);
    if (x !== undefined) return -1;
    if (y !== undefined) return 1;
    return cmp(a, b);
  });
}

const IMPORT_RE =/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+)['"]/gm;
const rel = (root, f) => path.relative(root, f).split(path.sep).join('/');

/** 一支測試直接碰到的 repo 檔：自己＋相對 import；只在 v2/test 內的輔助檔繼續往下追（不追進 server，否則起 server 的測試會牽動全部） */
function importClosure(root, file, cache) {
  const seen = new Set();
  const stack = [file];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    let deps = cache.get(f);
    if (!deps) {
      deps = [];
      let text = '';
      try { text = fs.readFileSync(path.join(root, f), 'utf8'); } catch { /* 檔不存在就當沒有相依 */ }
      for (const m of text.matchAll(IMPORT_RE)) {
        const p = rel(root, path.resolve(path.join(root, path.dirname(f)), m[1]));
        if (/\.(m|c)?js$/.test(p) && !p.startsWith('..') && !p.includes('node_modules/')) deps.push(p);
      }
      cache.set(f, deps);
    }
    if (f.startsWith(`${TEST_DIR}/`)) stack.push(...deps);
  }
  return seen;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 依模組 id／測試檔／改動檔挑測試。回 { files, all, unmapped }：all＝要全跑；unmapped＝對不到任何測試的程式檔。
 * mods：模組 id 或 v2/test 路徑；changed：repo 相對路徑（null＝不看改動）
 */
export function selectTests({ mods = [], changed = null, root = REPO, decls = loadDecls(root) } = {}) {
  const tests = allTests(root);
  const pick = new Set();
  const unknown = [];
  for (const m of mods) {
    const t = m.replace(/\\/g, '/');
    if (tests.includes(t)) { pick.add(t); continue; }
    const d = decls.find((x) => x.id === m);
    if (!d) { unknown.push(m); continue; }
    for (const x of Array.isArray(d.tests) ? d.tests : []) if (tests.includes(x)) pick.add(x);
  }
  if (unknown.length) throw new Error(`認不得的模組或測試檔：${unknown.join(', ')}（模組 id 見 docs/AI/features.md）`);
  const unmapped = [];
  if (changed) {
    const files = changed.map((f) => f.replace(/\\/g, '/'));
    if (files.some((f) => ALL_TRIGGERS.has(f))) return { files: tests, all: true, unmapped };
    const cache = new Map();
    const closures = new Map(tests.map((t) => [t, importClosure(root, t, cache)]));
    const texts = new Map(tests.map((t) => [t, fs.readFileSync(path.join(root, t), 'utf8')]));
    for (const f of files) {
      const hit = new Set();
      if (tests.includes(f)) hit.add(f);
      for (const d of decls) if (Array.isArray(d.files) && d.files.includes(f)) for (const x of d.tests || []) if (tests.includes(x)) hit.add(x);
      const base = new RegExp(`(^|[^\\w.-])${escapeRe(path.posix.basename(f))}(?![\\w-])`);
      for (const t of tests) if (closures.get(t).has(f) || base.test(texts.get(t))) hit.add(t);
      if (!hit.size && /^(v2|electron|bin|tools)\/.*\.(m|c)?js$/.test(f)) unmapped.push(f);
      for (const t of hit) pick.add(t);
    }
  }
  return { files: tests.filter((t) => pick.has(t)), all: false, unmapped };
}

/** git 上有改動的檔：對 ref 的差異（含暫存與工作樹）＋未追蹤檔 */
export function changedFiles(ref = 'HEAD', root = REPO) {
  const git = (args) => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: root, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  return [...new Set([...git(['diff', '--name-only', ref]), ...git(['ls-files', '--others', '--exclude-standard'])])];
}

/** 解析參數：回 { mods, changedRef, list, concurrency, tier, pass } */
export function parseArgs(argv) {
  const out = { mods: [], changedRef: null, list: false, concurrency: null, tier: null, pass: [] };
  for (const a of argv) {
    if (a.startsWith('--tier=')) { out.tier = a.slice('--tier='.length); continue; }
    if (a === '--changed') out.changedRef = 'HEAD';
    else if (a.startsWith('--changed=')) out.changedRef = a.slice('--changed='.length) || 'HEAD';
    else if (a === '--list') out.list = true;
    else if (a.startsWith('--concurrency=')) out.concurrency = Number(a.slice('--concurrency='.length));
    else if (a.startsWith('-')) out.pass.push(a);
    else out.mods.push(a);
  }
  return out;
}

function main(argv) {
  const opt = parseArgs(argv);
  if (opt.tier !== null && !TIERS.includes(opt.tier)) {
    console.error(`認不得的層：${opt.tier}（可用：${TIERS.join('、')}）`);
    return Promise.resolve(2);
  }
  const subset = opt.mods.length > 0 || opt.changedRef !== null || opt.tier !== null;
  const selecting = opt.mods.length > 0 || opt.changedRef !== null;
  let files, unmapped = [];
  try {
    if (selecting) ({ files, unmapped } = selectTests({ mods: opt.mods, changed: opt.changedRef ? changedFiles(opt.changedRef) : null }));
    else files = allTests();
  } catch (e) { console.error(e.message); return Promise.resolve(2); }
  if (opt.tier !== null) files = files.filter((f) => tierOf(f) === opt.tier);
  for (const f of unmapped) console.error(`注意：${f} 對不到任何測試（沒有宣告、沒被 import、測試內文沒提到）`);
  if (opt.list) { if (files.length) console.log(files.map((f) => `${f}\t${tierOf(f)}`).join('\n')); return Promise.resolve(0); }
  if (!files.length) { console.log('沒有要跑的測試'); return Promise.resolve(0); }
  const concurrency = phaseConcurrency({ cpu: os.availableParallelism?.() ?? os.cpus().length, freeMem: os.freemem(), flag: opt.concurrency || undefined, env: process.env.CC_TEST_CONCURRENCY });
  const total = allTests().length;
  console.log(`# 跑 ${files.length}/${total} 支測試檔，平行 unit ${concurrency.unit}／main ${concurrency.main}／低平行 ${concurrency.loadSensitive}${subset ? '（部分；push 前仍要跑一次完整 npm test）' : ''}`);
  // 本次 tag：測試子行程帶 CC_PTYHOST_TAG，主機看到就在 argv 多帶 --cc-ptyhost-tag=<tag>；跑完只找這個 tag（T-035 R22）
  const ac = new AbortController();
  const onSigint = () => ac.abort();
  process.once('SIGINT', onSigint);
  return runPhases({ files, layers: LAYERS, concurrency, pass: opt.pass, env: process.env, isTTY: Boolean(process.stdout.isTTY), write: (s) => process.stdout.write(s), signal: ac.signal })
    .then((r) => { process.removeListener('SIGINT', onSigint); return r.code; });
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g; // eslint-disable-line no-control-regex
const INFO_KEYS = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms'];
const FAIL_HEAD = '✖ failing tests:';

/**
 * 合併各階段輸出的摘要（純函式）：每段取最後一組連續的 ℹ 行加總，fail>0 時接上各段該組之後的「✖ failing tests:」內容。
 * 讓 baseline-cli、evidence-cli 只讀最後一段也拿得到全部計數與失敗名稱。
 */
export function mergeReports(phaseOutputs) {
  const sum = Object.fromEntries(INFO_KEYS.map((k) => [k, 0]));
  const failing = [];
  for (const raw of phaseOutputs) {
    const lines = String(raw).replace(ANSI_RE, '').split(/\r?\n/);
    let end = -1;
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i].startsWith('ℹ ')) { end = i; break; }
    if (end < 0) continue;
    let start = end;
    while (start > 0 && lines[start - 1].startsWith('ℹ ')) start--;
    for (const l of lines.slice(start, end + 1)) {
      const m = l.match(/^ℹ (\w+) (-?[\d.]+)\s*$/);
      if (m && m[1] in sum) sum[m[1]] += Number(m[2]);
    }
    const h = lines.findIndex((l, i) => i > end && l.startsWith(FAIL_HEAD));
    if (h >= 0) failing.push(lines.slice(h + 1).join('\n').trim());
  }
  sum.duration_ms = Number(sum.duration_ms.toFixed(6));
  const out = INFO_KEYS.map((k) => `ℹ ${k} ${sum[k]}`);
  if (sum.fail > 0 && failing.length) out.push('', FAIL_HEAD, '', failing.filter(Boolean).join('\n\n'));
  return `${out.join('\n')}\n`;
}

/** 單一階段：擷取子行程輸出逐行轉印，回 { code, output, left } */
function runOne(name, args, { env, write, spawn: sp, findLeftovers: find, tag, signal }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let output = '';
    const child = sp(process.execPath, args, { cwd: REPO, stdio: ['inherit', 'pipe', 'pipe'], env });
    let aborted = false;
    const onAbort = () => { aborted = true; try { child.kill(); } catch { /* 已結束 */ } resolve({ code: 130, output, aborted: true }); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const feed = (stream) => {
      const dec = new StringDecoder('utf8');
      let pending = '';
      const emit = (s) => { output += s; write(s); };
      stream.on('data', (b) => {
        pending += dec.write(b);
        const i = pending.lastIndexOf('\n');
        if (i >= 0) { emit(pending.slice(0, i + 1)); pending = pending.slice(i + 1); }
      });
      return () => { pending += dec.end(); if (pending) { emit(`${pending}\n`); pending = ''; } };
    };
    const flushOut = feed(child.stdout);
    const flushErr = feed(child.stderr);
    child.on('close', async (code, sig) => {
      if (aborted) return;
      if (signal) signal.removeEventListener('abort', onAbort);
      flushOut(); flushErr();
      write(`# 階段 ${name} ${Math.round(Date.now() - t0)}ms\n`);
      const left = await find(tag);
      resolve({ code: leftoverExitCode(left) || (code ?? (sig ? 1 : 0)), output });
    });
  });
}

/** 把檔案分成 unit／main／loadSensitive 三組（不相交；有 loadSensitive 的一律進最後一組、不分層） */
export function splitPhases(files, layers = LAYERS) {
  const sens = (f) => Boolean(layers[String(f).replace(/\\/g, '/')]?.loadSensitive);
  return {
    unit: files.filter((f) => !sens(f) && tierOf(f, layers) === 'unit'),
    main: files.filter((f) => !sens(f) && tierOf(f, layers) !== 'unit'),
    loadSensitive: files.filter(sens),
  };
}

/**
 * 依序跑 unit → main → loadSensitive 三個階段（空的階段不啟動）。擷取子行程輸出經 write 逐行轉印，最後印合併摘要。
 * 每個階段後做殘留檢查；signal abort 時 kill 當前子行程、不再啟動後續階段、再做一次殘留檢查。
 * 回 { code, outputs }；spawn、findLeftovers 可注入（測試用假的）。concurrency：數字（各階段同值）或 { unit, main, loadSensitive }。
 */
export async function runPhases({ files, layers = LAYERS, concurrency, pass = [], env = process.env, isTTY = false, write = (s) => process.stdout.write(s), spawn: sp = spawn, findLeftovers: find = checkLeftovers, signal } = {}) {
  const conc = (name) => (typeof concurrency === 'object' && concurrency !== null ? (concurrency[name] ?? concurrency.main) : concurrency);
  const tag = `test-${process.pid}-${Date.now().toString(36)}`;
  const childEnv = { ...env, CC_PTYHOST_TAG: tag, CC_PTY_HOST: env.CC_PTY_HOST ?? '0' };
  if (isTTY && childEnv.FORCE_COLOR === undefined) childEnv.FORCE_COLOR = '1';
  const ownReporter = pass.some((a) => a.startsWith('--test-reporter'));
  const reporter = ownReporter ? [] : ['--test-reporter=spec', '--test-reporter-destination=stdout'];
  const groups = splitPhases(files, layers);
  // 各階段是獨立的 node --test 子行程：報表寫進檔案時後一階段會覆寫前一階段，合併不了就明確拒絕（寫到 stdout／stderr 不受影響）
  const fileDest = pass.some((a, i) => {
    const v = a.startsWith('--test-reporter-destination=') ? a.slice('--test-reporter-destination='.length) : a === '--test-reporter-destination' ? pass[i + 1] : null;
    return v != null && v !== 'stdout' && v !== 'stderr';
  });
  if (fileDest && ['unit', 'main', 'loadSensitive'].filter((n) => groups[n].length).length > 1) {
    write('# --test-reporter-destination 指到檔案時，分階段執行會讓後一階段覆寫前一階段的報表；請改寫到 stdout，或用 --tier／模組 id 縮到只剩一個階段\n');
    return { code: 2, outputs: [] };
  }
  const outputs = [];
  let code = 0;
  for (const name of ['unit', 'main', 'loadSensitive']) {
    if (!groups[name].length) continue;
    if (signal?.aborted) { code = code || 130; break; }
    const args = ['--test', `--test-concurrency=${conc(name)}`, ...reporter, ...pass, ...scheduleFiles(groups[name], layers)];
    const r = await runOne(name, args, { env: childEnv, write, spawn: sp, findLeftovers: find, tag, signal });
    outputs.push(r.output);
    if (r.aborted) { code = 130; break; }
    code = code || r.code;
  }
  if (signal?.aborted) {
    const left = await find(tag);
    code = leftoverExitCode(left) || code || 130;
  }
  if (!ownReporter && outputs.length) write(`\n${mergeReports(outputs)}`);
  return { code, outputs };
}

export const LEFTOVER_RETRY_MS = 500;
export const LEFTOVER_WAIT_MS = 5000;
/** 殘留檢查：有命中每 500ms 重查，最多等 5000ms；仍在就印 pid 並回殘留列。列舉行程失敗時印錯誤並回一筆 enumFailed 列（非零結束，不當成沒有殘留） */
export async function checkLeftovers(tag, { list = listProcesses, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retryMs = LEFTOVER_RETRY_MS, waitMs = LEFTOVER_WAIT_MS } = {}) {
  let found;
  try {
    found = findLeftovers(await list(), tag);
    for (let waited = 0; found.length && waited < waitMs; waited += retryMs) {
      await sleep(retryMs);
      found = findLeftovers(await list(), tag);
    }
  } catch (e) {
    console.error(`# PTY 主機殘留檢查失敗（tag ${tag}）：無法列舉行程：${e && e.message ? e.message : e}`);
    return [{ pid: null, cmd: null, enumFailed: true }];
  }
  if (found.length) console.error(`# PTY 主機殘留（tag ${tag}）：pid ${found.map((r) => r.pid).join(', ')}`);
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

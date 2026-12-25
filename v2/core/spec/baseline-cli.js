// v2/core/spec/baseline-cli.js — 完整測試基準線（CC-120）。
// 用法：node baseline-cli.js <編號> --save [-- <完整測試指令…>]     開工前（派 S1 之前）跑一次，存基準線
//      node baseline-cli.js <編號> --compare [-- <完整測試指令…>]  收尾跑完整測試並比對基準線
// 沒給指令時：--compare 沿用基準線的指令；--save 自動偵測（Unity 專案 uloop run-tests，有 npm test 的用 npm test）。
// 存檔在 docs/specs/<編號>_evidence/：baseline.txt＋baseline.json（--save）、fulltest.txt＋fulltest-compare.json（--compare）。
// 失敗測試的鍵：node --test spec 格式「檔 › 名稱」（不含行號）、uloop 的 FailedTests[].FullName、TAP 的 not ok 名稱。
// 結束碼：0 通過（--save 存好；--compare 沒有新增失敗）；1 有新增失敗（沒有基準線時所有失敗都算新增）；
//        2 參數錯誤、不在 repo、啟動不了指令、輸出認不得或有失敗卻取不到測試名稱（不寫結果檔）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch, redactHome, parseCounts, isUloopRunTests, uloopAnalyze, findResultJson } from './evidence-cli.js';

const uniq = (a) => [...new Set(a)];

// node --test spec 格式：「✖ failing tests:」之後每筆是「test at <檔>:<行>:<欄>」接「✖ <名稱> (<毫秒>)」
function nodeSpecFailing(text) {
  const i = text.lastIndexOf('✖ failing tests:');
  if (i < 0) return null;
  const out = [];
  let file = null;
  for (const line of text.slice(i).split(/\r?\n/).slice(1)) {
    const at = line.match(/^test at (.+?):\d+:\d+\s*$/);
    if (at) { file = at[1].replace(/\\/g, '/').replace(/^\.\//, ''); continue; }
    const x = line.match(/^✖ (.+?)(?: \([\d.]+m?s\))?\s*$/);
    if (x && file !== null) { out.push(`${file} › ${x[1]}`); file = null; }
  }
  return out;
}

// NUnit 結果 XML 裡 result="Failed" 的 test-case fullname（uloop 的 FailedTests 只列前 10 筆，完整清單在 XmlPath）
const unXml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
export function nunitFailing(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<test-case\b([^>]*)>/g)) {
    const attr = (k) => (m[1].match(new RegExp(`\\s${k}="([^"]*)"`)) || [])[1];
    if (attr('result') === 'Failed' && attr('fullname')) out.push(unXml(attr('fullname')));
  }
  return uniq(out);
}
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

/**
 * 回 { parser, tests, pass, fail, failing: string[] }；認不得計數、或有失敗卻取不到完整的失敗名稱時回 null。
 * homes：要換成 <HOME> 的家目錄；readFile：讀 uloop 的 XmlPath（測試可換）
 */
export function parseFailures(raw, argv, homes = [process.env.HOME, process.env.USERPROFILE], readFile = readText) {
  const text = redactHome(String(raw), homes);
  if (isUloopRunTests(argv)) {
    const u = uloopAnalyze(text);
    if (!u || u.tests === null || u.fail === null) return null;
    const o = findResultJson(String(raw).replace(/﻿/g, ''));
    let failing = Array.isArray(o?.FailedTests) ? uniq(o.FailedTests.map((t) => String(t?.FullName || t?.Name || '')).filter(Boolean)) : [];
    if (failing.length < u.fail && typeof o?.XmlPath === 'string') {
      const xml = readFile(o.XmlPath);
      if (xml) failing = uniq([...failing, ...nunitFailing(xml)]);
    }
    if (failing.length < u.fail) return null;
    return { parser: 'uloop', tests: u.tests, pass: u.pass, fail: u.fail, failing };
  }
  const c = parseCounts(text, argv);
  if (!c) return null;
  let failing = nodeSpecFailing(text);
  let parser = 'node-spec';
  if (failing === null) {
    const tap = [...text.matchAll(/^\s*not ok \d+ - (.+?)\s*(?:#.*)?$/gm)].map((m) => m[1]);
    failing = tap; parser = tap.length ? 'tap' : 'node-spec';
  }
  failing = uniq(failing);
  if (c.fail > 0 && !failing.length) return null;
  return { parser, tests: c.tests, pass: c.pass, fail: c.fail, failing };
}

/** base 是 null（沒有基準線）時，現在的失敗全算新增 */
export function compareFailures(base, now) {
  if (!base) return { added: [...now], existing: [], fixed: [] };
  const b = new Set(base), n = new Set(now);
  return { added: now.filter((k) => !b.has(k)), existing: now.filter((k) => b.has(k)), fixed: base.filter((k) => !n.has(k)) };
}

/** 照專案型態猜完整測試指令；猜不到回 null */
export function detectCmd(top) {
  if (fs.existsSync(path.join(top, 'ProjectSettings', 'ProjectVersion.txt'))) return ['uloop', 'run-tests'];
  try { if (JSON.parse(fs.readFileSync(path.join(top, 'package.json'), 'utf8'))?.scripts?.test) return ['npm', 'test']; } catch { /* 沒有 package.json */ }
  return null;
}

function parseArgs(args) {
  const i = args.indexOf('--');
  const head = i < 0 ? args : args.slice(0, i);
  const cmd = i < 0 ? [] : args.slice(i + 1);
  const pos = []; let mode = null;
  for (const a of head) {
    if (a === '--save' || a === '--compare') { if (mode) return { error: '--save 與 --compare 只能擇一' }; mode = a.slice(2); }
    else if (a.startsWith('--')) return { error: `不認得的參數 ${a}` };
    else pos.push(a);
  }
  if (pos.length !== 1) return { error: '要給 <編號>' };
  if (/[\\/]|\.\./.test(pos[0])) return { error: '<編號> 不能含路徑' };
  if (!mode) return { error: '要給 --save 或 --compare' };
  if (i >= 0 && !cmd.length) return { error: '-- 後面沒有指令' };
  return { id: pos[0], mode, cmd };
}

const fail = (msg) => { console.error(msg); process.exit(2); };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const show = (title, keys, max = 30) => {
  console.log(`${title} ${keys.length}${keys.length ? '：' : ''}`);
  for (const k of keys.slice(0, max)) console.log(`  - ${k}`);
  if (keys.length > max) console.log(`  …另 ${keys.length - max} 條（全部在比對結果檔）`);
};

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.error) fail(`${a.error}\n用法：node baseline-cli.js <編號> --save|--compare [-- <完整測試指令…>]`);
  let top;
  try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim(); } catch (e) { fail(`不是 git repo：${String(e.stderr || e.message).trim()}`); }
  const dir = path.join(top, 'docs', 'specs', `${a.id}_evidence`);
  const base = a.mode === 'compare' ? readJson(path.join(dir, 'baseline.json')) : null;
  const cmd = a.cmd.length ? a.cmd : (Array.isArray(base?.cmd) && base.cmd.length ? base.cmd : detectCmd(top));
  if (!cmd) fail('偵測不到完整測試指令（不是 Unity 專案、package.json 也沒有 test），請在 -- 後面給');

  const child = launch(cmd, top);
  const chunks = [];
  child.stdout.on('data', (d) => chunks.push(d));
  child.stderr.on('data', (d) => chunks.push(d));
  const done = await new Promise((resolve) => {
    child.on('error', (e) => resolve({ error: e }));
    child.on('close', (code) => resolve({ code: code === null ? 1 : code }));
  });
  if (done.error) fail(`啟動不了完整測試指令：${done.error.message}`);
  const raw = Buffer.concat(chunks).toString('utf8');
  const text = redactHome(raw, [process.env.HOME, process.env.USERPROFILE]);
  const r = parseFailures(raw, cmd);
  const log = a.mode === 'save' ? 'baseline.txt' : 'fulltest.txt';
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, log), text);
  const rel = (f) => path.relative(top, path.join(dir, f)).replace(/\\/g, '/');
  if (!r) fail(`完整測試的輸出認不得（沒有測試計數，或有失敗卻取不到測試名稱；可能是編譯失敗），不能${a.mode === 'save' ? '存成基準線' : '比對'}；輸出在 ${rel(log)}`);
  if (!r.tests) fail(`完整測試沒有執行任何測試；輸出在 ${rel(log)}`);

  const time = new Date().toISOString();
  if (a.mode === 'save') {
    let head = null;
    try { head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim(); } catch { /* 還沒有 commit */ }
    const out = { time, head, cmd, exitCode: done.code, parser: r.parser, tests: r.tests, pass: r.pass, fail: r.fail, failing: r.failing, log };
    fs.writeFileSync(path.join(dir, 'baseline.json'), `${JSON.stringify(out, null, 2)}\n`);
    console.log(`基準線：通過 ${r.pass}／失敗 ${r.fail}（存在 ${rel('baseline.json')}）`);
    return;
  }

  const cmp = compareFailures(base ? (Array.isArray(base.failing) ? base.failing : []) : null, r.failing);
  const out = {
    time, cmd, exitCode: done.code, parser: r.parser, tests: r.tests, pass: r.pass, fail: r.fail,
    baseline: base ? { time: base.time ?? null, head: base.head ?? null, tests: base.tests ?? null, fail: base.fail ?? null } : null,
    ...cmp, log,
  };
  fs.writeFileSync(path.join(dir, 'fulltest-compare.json'), `${JSON.stringify(out, null, 2)}\n`);
  console.log(`完整測試：通過 ${r.pass}／失敗 ${r.fail}${base ? `（基準線 ${base.head || '?'} 失敗 ${base.fail ?? '?'}）` : ''}`);
  if (!base) console.log('沒有基準線（開工前沒跑 --save），所有失敗都算新增失敗');
  show('新增失敗', cmp.added);
  show('既有失敗', cmp.existing);
  show('已修好', cmp.fixed);
  console.log(`比對結果：${rel('fulltest-compare.json')}`);
  process.exit(cmp.added.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

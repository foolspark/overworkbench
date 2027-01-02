// v2/core/spec/evidence-cli.js — 紅綠燈證據（T-029 R3）。
// 用法：node evidence-cli.js <編號> <S> --red|--green|--guard <理由> [--label x] -- <測試指令…>
// --guard：守護型測試（守既有行為、本來就會過，沒有紅燈）；不論成敗都寫證據（<S>_guard.txt，meta 有 kind:'guard'、reason），沒通過時結束碼非 0
// 在 git repo 根目錄以 argv 陣列執行被包指令，stdout／stderr 依到達順序合併，原樣（只換家目錄為 <HOME>）存進
// docs/specs/<編號>_evidence/<S>[_<label>]_red|green.txt（整份輸出是 JSON 時改 .json），另寫同名 .meta.json 旁檔。
// 計數解析是 PARSERS 清單（認 node --test spec 格式與 TAP；S11 要加 uloop 就在這裡 push 一個 { name, parse }）。
// 認不得計數時只看被包指令的結束碼（--green 要 0、--red 要非 0）。結束碼：0 成立；1 參數錯誤／不在 repo／紅燈被拒／階段不符／0 條測試。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

// 計數解析器：parse(text) 回 { tests, pass, fail } 或 null（認不得）。依序試，第一個認得的算數。
export const PARSERS = [
  // uloop run-tests（T-029 R12）：只在 argv 符合認定規則時生效（when），見 isUloopRunTests／uloopAnalyze
  { name: 'uloop', when: (argv) => isUloopRunTests(argv), parse: (t) => { const u = uloopAnalyze(t); return u ? { tests: u.tests, pass: u.pass, fail: u.fail } : null; } },
  { name: 'node-spec', parse: (t) => pick(t, /ℹ\s+tests\s+(\d+)/g, /ℹ\s+pass\s+(\d+)/g, /ℹ\s+fail\s+(\d+)/g) },
  { name: 'tap', parse: (t) => pick(t, /^#\s+tests\s+(\d+)/gm, /^#\s+pass\s+(\d+)/gm, /^#\s+fail\s+(\d+)/gm) },
];
function last(text, re) { let m; let v = null; while ((m = re.exec(text))) v = Number(m[1]); return v; }
function pick(text, reT, reP, reF) {
  const tests = last(text, reT); const pass = last(text, reP); const fail = last(text, reF);
  return tests === null || pass === null || fail === null ? null : { tests, pass, fail };
}
export function parseCounts(text, argv) {
  for (const p of PARSERS) { if (p.when && !p.when(argv || [])) continue; const r = p.parse(text); if (r) return r; }
  return null;
}

// ---- uloop run-tests 結果解析（T-029 R12）----
// 認定：任一 token 的檔名主幹（去路徑與副檔名、不分大小寫）含 uloop，且有 token 剛好是 run-tests
export function isUloopRunTests(argv) {
  if (!Array.isArray(argv)) return false;
  const stem = (a) => String(a).split(/[\\/]/).pop().replace(/\.[^.]*$/, '').toLowerCase();
  return argv.some((a) => stem(a).includes('uloop')) && argv.some((a) => a === 'run-tests');
}
// 依括號配對（略過字串內的括號）找出含 TestCount 或 NoTestsFound 的 JSON 物件；取不到回 null
export function findResultJson(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    let depth = 0; let inStr = false; let esc = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        const s = text.slice(i, j + 1);
        if (/"(TestCount|NoTestsFound)"/.test(s)) { try { const o = JSON.parse(s); if (o && typeof o === 'object' && ('TestCount' in o || 'NoTestsFound' in o)) return o; } catch { /* 下一個 */ } }
        break;
      }
    }
  }
  return null;
}
const rxNum = (t, k) => { const m = t.match(new RegExp(`"${k}"\\s*:\\s*(\\d+)`)); return m ? Number(m[1]) : null; };
const rxBool = (t, k) => { const m = t.match(new RegExp(`"${k}"\\s*:\\s*(true|false)`)); return m ? m[1] === 'true' : null; };
/** 回 { tests, pass, fail, hasFailures, success, noTests }（取不到的欄位是 null）；完全沒有計數欄位回 null */
export function uloopAnalyze(raw) {
  const text = String(raw).replace(/^﻿/, '').replace(/﻿/g, '');
  const o = findResultJson(text);
  const get = (k, kind) => {
    if (o && k in o) { const v = o[k]; return kind === 'num' ? (Number.isFinite(Number(v)) ? Number(v) : null) : (typeof v === 'boolean' ? v : null); }
    return kind === 'num' ? rxNum(text, k) : rxBool(text, k);
  };
  const tests = get('TestCount', 'num'); const failed = get('FailedCount', 'num'); const passed = get('PassedCount', 'num');
  const hasFailures = get('HasFailures', 'bool'); const success = get('Success', 'bool'); const noTests = get('NoTestsFound', 'bool');
  if ([tests, failed, hasFailures, success, noTests].every((v) => v === null)) return null;
  const fail = failed !== null ? failed : (hasFailures === true ? 1 : (hasFailures === false ? 0 : null));
  const pass = passed !== null ? passed : (tests !== null && fail !== null ? tests - fail : null);
  return { tests, pass, fail, hasFailures, success, noTests };
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 家目錄換 <HOME>：三種寫法（正斜線、反斜線、JSON 轉義的雙反斜線），win32 不分大小寫；空值與根目錄跳過
export function redactHome(text, homes, win = process.platform === 'win32') {
  let out = text;
  const vars = new Set();
  for (let h of homes) {
    h = String(h || '').trim();
    if (!h || /^([a-zA-Z]:)?[\\/]*$/.test(h)) continue;
    h = h.replace(/[\\/]+$/, '');
    const fwd = h.replace(/\\/g, '/');
    const bwd = h.replace(/\//g, '\\');
    vars.add(bwd.replace(/\\/g, '\\\\')); vars.add(bwd); vars.add(fwd);
  }
  const list = [...vars].sort((a, b) => b.length - a.length);
  for (const v of list) out = out.replace(new RegExp(escRe(v), win ? 'gi' : 'g'), '<HOME>');
  return out;
}

// win32：照 PATH／PATHEXT 解析指令；回傳實際檔案路徑或 null
function resolveWin(cmd, cwd, env) {
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasExt = path.extname(cmd) !== '';
  const names = hasExt ? [cmd, ...exts.map((e) => cmd + e)] : exts.map((e) => cmd + e);
  const hasSep = /[\\/]/.test(cmd);
  const dirs = hasSep ? [''] : [cwd, ...(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)];
  for (const d of dirs) {
    for (const n of names) {
      const p = path.resolve(d ? d : cwd, n);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* 下一個 */ }
    }
  }
  return null;
}
const quoteCmd = (a) => `"${String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

export function launch(argv, cwd) {
  const env = process.env;
  if (process.platform === 'win32') {
    const file = resolveWin(argv[0], cwd, env);
    if (file && /\.(cmd|bat)$/i.test(file)) {
      const line = `"${[file, ...argv.slice(1)].map(quoteCmd).join(' ')}"`;
      return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], { cwd, shell: false, windowsHide: true, windowsVerbatimArguments: true });
    }
    return spawn(file || argv[0], argv.slice(1), { cwd, shell: false, windowsHide: true });
  }
  return spawn(argv[0], argv.slice(1), { cwd, shell: false, windowsHide: true });
}

function parseArgs(args) {
  const i = args.indexOf('--');
  const head = i < 0 ? args : args.slice(0, i);
  const cmd = i < 0 ? [] : args.slice(i + 1);
  const pos = []; let phase = null; let label = null; let reason = null;
  for (let k = 0; k < head.length; k++) {
    const a = head[k];
    if (a === '--guard') {
      if (phase) return { error: '--red、--green、--guard 只能擇一' };
      phase = 'guard'; reason = String(head[++k] ?? '').trim();
      if (!reason || reason.startsWith('--')) return { error: '--guard 後面要接理由（不能是空白）' };
    }
    else if (a === '--red' || a === '--green') { if (phase) return { error: phase === 'guard' ? '--red、--green、--guard 只能擇一' : '--red 與 --green 只能擇一' }; phase = a.slice(2); }
    else if (a === '--label') { label = head[++k]; if (!label) return { error: '--label 後面要接名稱' }; }
    else if (a.startsWith('--')) return { error: `不認得的參數 ${a}` };
    else pos.push(a);
  }
  if (pos.length !== 2) return { error: '要給 <編號> 與 <S>' };
  if (!phase) return { error: '要給 --red 或 --green' };
  if (!cmd.length) return { error: '-- 後面沒有測試指令' };
  if (label !== null && /[\\/]/.test(label)) return { error: '--label 不能含路徑分隔' };
  if (/[\\/]/.test(pos[0]) || /[\\/]/.test(pos[1])) return { error: '<編號>、<S> 不能含路徑分隔' };
  return { id: pos[0], slice: pos[1], phase, label, cmd, reason };
}

const fail = (msg) => { console.error(msg); process.exit(1); };

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.error) fail(`${a.error}\n用法：node evidence-cli.js <編號> <S> --red|--green|--guard <理由> [--label x] -- <測試指令…>`);
  let top;
  try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim(); } catch (e) { fail(`不是 git repo：${String(e.stderr || e.message).trim()}`); }
  const dir = path.join(top, 'docs', 'specs', `${a.id}_evidence`);
  const stem = `${a.slice}${a.label ? `_${a.label}` : ''}`;
  const base = (phase, ext) => path.join(dir, `${stem}_${phase}${ext}`);
  const exists = (p) => fs.existsSync(p) || fs.existsSync(`${p}.meta.json`);
  if (a.phase === 'red' && (exists(base('green', '.txt')) || exists(base('green', '.json')))) {
    fail('綠燈已存在，不能重寫紅燈；要重做就先刪掉該片同名證據組');
  }

  const child = launch(a.cmd, top);
  const chunks = [];
  child.stdout.on('data', (d) => chunks.push(d));
  child.stderr.on('data', (d) => chunks.push(d));
  const done = await new Promise((resolve) => {
    child.on('error', (e) => resolve({ error: e }));
    child.on('close', (code, sig) => resolve({ code: code === null ? (sig ? 1 : 1) : code }));
  });
  if (done.error) fail(`啟動不了被包指令：${done.error.message}`);

  const raw = Buffer.concat(chunks).toString('utf8');
  const text = redactHome(raw, [process.env.HOME, process.env.USERPROFILE]);
  let ext = '.txt';
  try { JSON.parse(text.trim()); ext = '.json'; } catch { /* 不是 JSON */ }
  const uloop = isUloopRunTests(a.cmd);
  const ua = uloop ? uloopAnalyze(raw) : null;
  const counts = parseCounts(raw, a.cmd);
  // 先判定再寫旁檔：旁檔記 ok（最終判定），finish-cli 的守護型豁免只認它，不靠子指令結束碼
  const why = judge(a.phase, { uloop, ua, counts, code: done.code });

  fs.mkdirSync(dir, { recursive: true });
  const other = ext === '.txt' ? '.json' : '.txt';
  for (const p of [base(a.phase, other), `${base(a.phase, other)}.meta.json`]) { try { fs.rmSync(p, { force: true }); } catch { /* 沒有 */ } }
  const file = base(a.phase, ext);
  fs.writeFileSync(file, text);
  const meta = { phase: a.phase, time: new Date().toISOString(), exitCode: done.code, tests: counts ? counts.tests : null, pass: counts ? counts.pass : null, fail: counts ? counts.fail : null, ok: !why };
  if (a.phase === 'guard') { meta.kind = 'guard'; meta.reason = a.reason; } // 守護型：不論成敗都留證據，finish-cli 只認 kind:'guard' 且 ok:true
  fs.writeFileSync(`${file}.meta.json`, `${JSON.stringify(meta, null, 2)}\n`);

  const rel = path.relative(top, file).replace(/\\/g, '/');
  console.log(`${rel} 通過 ${counts ? counts.pass : '?'}／失敗 ${counts ? counts.fail : '?'}`);
  console.log(`JSON 填：${path.basename(file)}`);
  if (why) fail(why);
}

// 這一階段的最終判定：通過回 ''，不通過回原因
function judge(phase, { uloop, ua, counts, code }) {
  if (uloop) {
    // 紅綠只照欄位判，不靠結束碼（T-029 R12）
    if (!ua) return 'uloop run-tests 的輸出認不得（沒有 TestCount／FailedCount／HasFailures／Success／NoTestsFound 任何欄位，可能是編譯失敗），不退回只看結束碼';
    if (ua.noTests === true || ua.tests === 0) return 'uloop 沒有執行任何測試（NoTestsFound 或 TestCount 是 0）';
    const failing = ua.hasFailures === true || (ua.fail !== null && ua.fail > 0) || ua.success === false;
    if (phase === 'red') return ua.tests !== null && ua.tests > 0 && ua.fail !== null && ua.fail > 0 ? '' : '紅燈階段 uloop 要 TestCount 大於 0 且 FailedCount 大於 0';
    return failing ? (phase === 'guard' ? '守護型測試沒有通過（uloop 有失敗）' : '綠燈階段 uloop 有失敗（HasFailures／FailedCount／Success）') : '';
  }
  if (counts && counts.tests === 0) return '測試數是 0';
  if (counts) {
    const ok = phase === 'red' ? counts.fail > 0 : (counts.fail === 0 && counts.pass === counts.tests && code === 0);
    return ok ? '' : phase === 'red' ? '紅燈階段測試沒有失敗' : phase === 'guard' ? '守護型測試沒有通過' : '綠燈階段測試沒有全過';
  }
  const ok = phase === 'red' ? code !== 0 : code === 0;
  return ok ? '' : phase === 'red' ? '紅燈階段被包指令結束碼是 0（認不得計數，只看結束碼）' : phase === 'guard' ? '守護型測試沒有通過（被包指令結束碼不是 0）' : '綠燈階段被包指令結束碼不是 0（認不得計數，只看結束碼）';
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

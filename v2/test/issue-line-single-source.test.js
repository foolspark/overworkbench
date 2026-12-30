// T-037 S7：待辦解析單一來源守門——core／兩支 hook／web 判定一致、內嵌段與正本相同、原始碼不再有手寫待辦行正規式、插件快取資料夾可獨立執行
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CASES } from './issue-line-cases.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '../..');
const CLAUDE = path.join(ROOT, 'v2/plugins/handoff/claude');
const SCRIPTS = path.join(CLAUDE, 'scripts');
const HOOKS = ['issues-hint.cjs', 'handoff-guard.cjs'];
const G = await import(pathToFileURL(path.join(ROOT, 'tools/gen-hook-parser.mjs')).href);
const IL_WEB = await import(pathToFileURL(path.join(ROOT, 'v2/web/js/issue-line.js')).href);
const CORE = await import(pathToFileURL(path.join(ROOT, 'v2/core/issues.js')).href);
const read = (f) => fs.readFileSync(f, 'utf8');

// R6 的兩個轉換函式（四方共用）
const view = (line, RE) => {
  const m = RE.exec(line.replace(/\r$/, ''));
  if (!m) return { match: false };
  return { match: true, status: IL_WEB.STATUS_OF[m[1]], id: m[2].toUpperCase(), text: (m[3] ?? '').trim() };
};
const viewCore = (line) => {
  const p = CORE.parseIssueLine(line);
  if (!p) return { match: false };
  return { match: true, status: p.status, id: p.id };
};
const core4 = ({ match, status, id }) => (match ? { match, status, id } : { match });

// 取出 hook 的標記區塊，在 vm 裡執行後拿到 IL
const loadIL = (file) => {
  const block = G.extractBlock(read(path.join(SCRIPTS, file)));
  assert.ok(block, `${file} 有標記區塊`);
  return vm.runInNewContext(`${block}\nIL`);
};

test('AC6.1 core、兩支 hook、web 對同一組案例判定一致', () => {
  const ILs = HOOKS.map(loadIL);
  const lineCases = CASES.filter((c) => 'line' in c);
  const multi = CASES.filter((c) => c.lines);
  assert.ok(lineCases.length >= 20 && multi.length >= 1);
  for (const c of lineCases) {
    const parsed = viewCore(c.line);
    assert.deepEqual(parsed, c.parsed, `${c.name}：core 與錄下的 parsed`);
    const regexViews = [...ILs.map((IL) => view(c.line, IL.LINE_TAIL_RE)), view(c.line, IL_WEB.LINE_TAIL_RE)];
    for (const v of regexViews) {
      assert.deepEqual(v, c.expect, `${c.name}：regex 方等於 expect`);
      assert.deepEqual(core4(v), core4(c.expect), c.name);
    }
    // core 只比 match／status／id：CRLF 行 core 不認（parsed.match=false），其餘三欄與 regex 方相同
    if (parsed.match) assert.deepEqual(parsed, core4(regexViews[0]), `${c.name}：core 與 regex 方同名欄位`);
    const tests = [...ILs.map((IL) => IL.LINE_RE.test(c.line)), IL_WEB.LINE_RE.test(c.line)];
    assert.ok(tests.every((t) => t === tests[0]), `${c.name}：LINE_RE.test 三方相同 ${tests}`);
  }
  for (const c of multi) {
    const proj = CORE.parseIssues(c.lines.join('\n')).map((i) => ({ id: i.id, status: i.status }));
    assert.deepEqual(proj, c.issues, `${c.name}：以最後一行為準`);
    for (const line of c.lines) {
      const vs = [...ILs.map((IL) => view(line, IL.LINE_TAIL_RE)), view(line, IL_WEB.LINE_TAIL_RE)];
      assert.deepEqual(vs[0], vs[1], c.name);
      assert.deepEqual(vs[1], vs[2], c.name);
      assert.deepEqual(core4(viewCore(line)), core4(vs[0]), c.name);
    }
  }
});

test('AC6.2 內嵌段與正本一致（不計換行）、手改報錯、只有插件快取資料夾也能執行', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-t037-s7-'));
  try {
    const rendered = G.render();
    assert.ok(!rendered.includes('\r'), 'render 只用 \\n');
    for (const h of HOOKS) {
      const text = read(path.join(SCRIPTS, h));
      // (1) 真檔一致
      assert.equal(G.compareBlock(text, rendered), null, `${h} 與正本一致`);
      // (2) 區塊內手改一個字元
      const at = text.indexOf('const STATUS_CLASS') + 'const '.length;
      const hacked = text.slice(0, at) + 'X' + text.slice(at + 1);
      const err = G.compareBlock(hacked, rendered);
      assert.equal(typeof err, 'string');
      assert.ok(err.includes('node tools/gen-hook-parser.mjs'), err);
      // (3) 全檔改成 CRLF：比對不計換行；apply 連續兩次相同且仍是 CRLF
      const crlf = text.replace(/\r?\n/g, '\r\n');
      assert.equal(G.compareBlock(crlf, rendered), null);
      const a1 = G.apply(crlf, rendered), a2 = G.apply(a1, rendered);
      assert.equal(a2, a1);
      assert.ok(!/[^\r]\n/.test(a1), 'apply 後全檔仍是 CRLF');
      assert.equal(a1, crlf);
    }
    assert.equal(G.extractBlock('沒有標記'), null);
    // (4) 只把 claude/ 拷到暫存目錄（沒有 v2/web、v2/core），在有 ISSUES.md 的暫存專案跑兩支 hook
    const copy = path.join(tmp, 'plugin-cache', 'claude');
    fs.cpSync(CLAUDE, copy, { recursive: true });
    assert.ok(!fs.existsSync(path.join(tmp, 'v2')));
    const proj = path.join(tmp, 'proj'); fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, 'ISSUES.md'), '- [ ] AB-1 〔我〕〔執行〕還沒做\n- [x] AB-2 〔Claude〕〔執行〕做完了\n');
    const tp = path.join(proj, 't.jsonl'); fs.writeFileSync(tp, '');
    const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, CLAUDE_PROJECT_DIR: '' };
    const runs = {
      'issues-hint.cjs': { cwd: proj, source: 'startup' },
      'handoff-guard.cjs': { transcript_path: tp, session_id: 's7', cwd: proj, last_assistant_message: '完成。' },
    };
    for (const [h, input] of Object.entries(runs)) {
      const r = spawnSync(process.execPath, [path.join(copy, 'scripts', h)], { input: JSON.stringify(input), env, encoding: 'utf8' });
      assert.equal(r.status, 0, `${h} 結束碼：${r.stderr}`);
      for (const s of [r.stdout, r.stderr]) assert.ok(!/MODULE_NOT_FOUND|SyntaxError/.test(s), `${h}：${s}`);
      if (h === 'issues-hint.cjs') assert.ok(r.stdout.includes('未完成'), r.stdout);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---- AC6.3 副本掃描 ----
// 已知例外：語意和共用解析器不同，D7 決定不併入。pattern 必須仍出現在 file 裡，過期例外會報錯。
const EXCEPTIONS = [
  { file: 'v2/core/spec/flow/prefix.js', pattern: 'PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,11}$/', why: '票號前綴（不含編號）的檢查，不是待辦行' },
  { file: 'v2/web/js/spec-prefix-map.js', pattern: 'PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,11}$/', why: '前端票號前綴的檢查，與 prefix.js 同語意' },
  { file: 'v2/plugins/handoff/claude/scripts/issues-hint.cjs', pattern: 'PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,11}$/', why: 'hook 單檔自足，自己檢查前綴設定檔內容' },
  { file: 'v2/core/spec/flow/pipeline.js', pattern: '\\\\[.\\\\]\\\\s*${pre}-(\\\\d+)', why: '取號掃描：任意狀態字元、只認 `-` 列點、前綴固定（D7 不併入）' },
  { file: 'v2/plugins/handoff/claude/scripts/issues-hint.cjs', pattern: '\\\\[.\\\\]\\\\s*${pre}-(\\\\d+)', why: 'prefixNext 的取號掃描，語意同 pipeline.js:209（D7 不併入）' },
  { file: 'v2/plugins/handoff/claude/scripts/handoff-guard.cjs', pattern: 'function verifyBad', why: '驗證題檢查的簽名與 core verifyBad 不同（D7 不併入）' },
  { file: 'v2/core/issues.js', pattern: 'export function verifyBad', why: '驗證題檢查，簽名不同於 hook 版（D7 不併入）' },
  { file: 'v2/plugins/handoff/claude/scripts/spec-report-guard.cjs', pattern: 'function rowOf', why: '保留原樣、守門語意不同（結案證據鏈用，任意狀態字元）' },
  { file: 'v2/core/issues.js', pattern: '/^\\s*-\\s*待確認\\s*[：:]?\\s*$/', why: 'addAsk 的窄版待確認標頭（:388／:420），只認 `-` 列點，決定寫回位置（B1）' },
  { file: 'v2/web/js/ui/issues.js', pattern: "todo: { sym: '[ ]'", why: '狀態符號對照表（不是正規式）' },
];
const NEEDLES = ['[A-Za-z][A-Za-z0-9]{0,11}', '[ xX~?-]'];
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const f = path.join(dir, e.name);
  return e.isDirectory() ? walk(f) : /\.(c|m)?js$/.test(e.name) ? [f] : [];
});
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');

test('AC6.3 原始碼不得再有手寫待辦行或 ID 正規式、例外逐條附理由', () => {
  const files = [...walk(path.join(ROOT, 'v2/core')), ...walk(path.join(ROOT, 'v2/web')), ...walk(SCRIPTS)]
    .filter((f) => rel(f) !== 'v2/web/js/issue-line.js');
  const hits = [];
  for (const f of files) {
    let text = read(f).replace(/\r\n/g, '\n');
    const a = text.indexOf(G.BEGIN), b = text.indexOf(G.END);
    if (a >= 0 && b > a) text = text.slice(0, a) + text.slice(b + G.END.length); // 排除 hook 標記區塊
    for (const line of text.split('\n')) if (NEEDLES.some((n) => line.includes(n))) hits.push({ file: rel(f), line: line.trim() });
  }
  assert.ok(hits.length >= 3, '至少要掃得到 PREFIX_RE 三份，否則掃描壞了');
  const stray = hits.filter((h) => !EXCEPTIONS.some((e) => e.file === h.file && h.line.includes(e.pattern)));
  assert.deepEqual(stray, [], '有手寫待辦行／ID 正規式，請改用 v2/web/js/issue-line.js（或在 EXCEPTIONS 登記理由）');
  for (const e of EXCEPTIONS) {
    assert.ok(e.why && e.why.length > 3, `${e.file} 例外要附理由`);
    assert.ok(read(path.join(ROOT, e.file)).replace(/\r\n/g, '\n').includes(e.pattern), `過期例外：${e.file} 已找不到 ${e.pattern}`);
  }
  assert.ok(!EXCEPTIONS.some((e) => e.file === 'v2/web/md.js'), 'md.js 的任務清單渲染不是待辦行解析，不該列例外');
  assert.ok(!hits.some((h) => h.file === 'v2/web/md.js'), 'md.js 不該被掃出來');
});

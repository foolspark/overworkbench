// T-037 S2：共用待辦解析器 v2/web/js/issue-line.js（純 ESM）與 533c7cb 行為一致
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME（AC2.2 會經 core/issues.js 寫檔）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OLD_HOOK_ISSUE_RE, OLD_CORE_LINE_RE, CASES } from './issue-line-cases.js';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../web/js/issue-line.js');
const load = () => import(pathToFileURL(FILE).href);

// R6 的 view：m＝RE.exec(去掉結尾 \r 的行)
const view = (line, RE, STATUS_OF) => {
  const m = RE.exec(line.replace(/\r$/, ''));
  if (!m) return { match: false };
  return { match: true, status: STATUS_OF[m[1]], id: m[2].toUpperCase(), text: (m[3] ?? '').trim() };
};

test('AC1.1 共用待辦解析器匯出完整、兩條整行規則對應正確且為純 ESM', async () => {
  const M = await load();
  assert.deepEqual(Object.keys(M).sort(), ['STATUS_CLASS', 'STATUS_OF', 'SYMBOL_OF', 'ID_BODY', 'ID_RE', 'LINE_RE', 'LINE_TAIL_RE',
    'ASK_HEAD_RE', 'ASK_ITEM_RE', 'SUB_RE', 'VERIFY_REF_RE', 'indentOf'].sort());
  assert.equal(typeof M.ID_BODY, 'string');
  assert.equal(typeof M.STATUS_CLASS, 'string');
  for (const k of ['ID_RE', 'LINE_RE', 'LINE_TAIL_RE', 'ASK_HEAD_RE', 'ASK_ITEM_RE', 'SUB_RE', 'VERIFY_REF_RE']) assert.ok(M[k] instanceof RegExp, k);
  assert.equal(M.indentOf('\tx'), 4);
  assert.equal(M.indentOf('  x'), 2);
  assert.equal(M.LINE_RE.source, OLD_HOOK_ISSUE_RE.source);
  assert.equal(M.LINE_RE.flags, OLD_HOOK_ISSUE_RE.flags);
  assert.equal(M.LINE_TAIL_RE.source, OLD_CORE_LINE_RE.source);
  assert.equal(M.LINE_TAIL_RE.flags, OLD_CORE_LINE_RE.flags);
  assert.equal(M.ID_RE.source, '^[A-Za-z][A-Za-z0-9]{0,11}-\\d{1,4}$');
  assert.equal(M.ID_BODY, '[A-Za-z][A-Za-z0-9]{0,11}-\\d+');
  assert.equal(M.STATUS_CLASS, '[ xX~?-]');
  const src = fs.readFileSync(FILE, 'utf8');
  assert.ok(!/^\s*import[\s{(]/m.test(src), '不得有 import 語句');
  for (const w of ['document', 'window', 'process', 'require']) assert.ok(!src.includes(w), `不得出現 ${w}`);
});

test('AC1.2 共用解析器對邊界案例與 533c7cb core 行為一致', async () => {
  const { LINE_TAIL_RE, STATUS_OF } = await load();
  const lineCases = CASES.filter((c) => 'line' in c);
  assert.ok(lineCases.length >= 20);
  for (const c of lineCases) assert.deepEqual(view(c.line, LINE_TAIL_RE, STATUS_OF), c.expect, c.name);
  assert.ok(CASES.some((c) => c.lines && c.issues), '要有同 id 多行的 lines 案例');
});

// T-037 S3：core/issues.js 改引用共用解析器
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.join(HERE, '../core/issues.js');
const FIX = path.join(HERE, 'fixtures/t037');

test('AC2.1 core/issues.js 引用共用解析器且 parseIssueLine 輸出不變', async () => {
  const src = fs.readFileSync(CORE, 'utf8');
  assert.match(src, /from '\.\.\/web\/js\/issue-line\.js'/);
  for (const name of ['ID_RE', 'LINE_RE', 'ASK_HEAD_RE', 'ASK_ITEM_RE', 'SUB_RE', 'VERIFY_REF_RE']) {
    assert.ok(!new RegExp(`(?:const|let|var)\\s+${name}\\s*=`).test(src), `${name} 不得在 issues.js 再定義`);
  }
  assert.ok(!src.includes('[ xX~?-]'), '不得有狀態類別字面');
  const { parseIssueLine, ID_RE } = await import(pathToFileURL(CORE).href);
  const M = await load();
  assert.equal(ID_RE, M.ID_RE);
  for (const c of CASES.filter((x) => 'line' in x)) {
    const it = parseIssueLine(c.line.replace(/\r$/, ''));
    assert.equal(!!it, c.expect.match, c.name);
    if (it) assert.deepEqual({ status: it.status, id: it.id }, { status: c.expect.status, id: c.expect.id }, c.name);
  }
});

test('AC2.2 addAsk 依窄版待確認標頭的寫回位置不變', async () => {
  const { addAsk, setStatus } = await import(pathToFileURL(CORE).href);
  for (const v of ['dash', 'star', 'none']) for (const eol of ['lf', 'crlf']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-t037-s3-'));
    try {
      fs.writeFileSync(path.join(dir, 'ISSUES.md'), fs.readFileSync(path.join(FIX, `input-${v}-${eol}.md`)));
      await addAsk(dir, 'ab-1', { text: 'AC1.1 新題文', sub: ['- 前置：新子行'] });
      await setStatus(dir, 'ab-1', 'wait');
      const got = fs.readFileSync(path.join(dir, 'ISSUES.md'));
      assert.ok(got.equals(fs.readFileSync(path.join(FIX, `addask-${v}-${eol}.md`))), `${v}-${eol}`);
      if (eol === 'crlf') assert.ok(!/[^\r]\n/.test(got.toString('latin1')), 'CRLF 版換行仍是 CRLF');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// ---- S5：hook 內嵌產生器 ----
const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../plugins/handoff/claude/scripts');
const GEN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../tools/gen-hook-parser.mjs');
const HOOKS = ['issues-hint.cjs', 'handoff-guard.cjs'];

test('AC4.1 產生器內嵌解析器到兩支 hook 且冪等、hook 行為與匯出面不變', async () => {
  const G = await import(pathToFileURL(GEN).href);
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  for (const h of HOOKS) {
    const text = fs.readFileSync(path.join(SCRIPTS, h), 'utf8');
    assert.equal((text.match(/>>> 自動產生、勿手改/g) || []).length, 1, h);
    assert.ok(text.includes('node tools/gen-hook-parser.mjs'), h);
    assert.equal(G.compareBlock(text), null, `${h} 的內嵌區塊與正本一致`);
    assert.ok(!/\bISSUE_RE\b/.test(text), `${h} 不再有自己的 ISSUE_RE`);
    assert.ok(text.includes('IL.LINE_RE'), h);
    const mods = [...text.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
    assert.ok(mods.every((m) => ['fs', 'path', 'os', 'child_process'].includes(m)), `${h} 只用內建模組：${mods}`);
  }
  assert.deepEqual(Object.keys(req(path.join(SCRIPTS, 'handoff-guard.cjs'))), ['verifyAsks']);
  // 冪等＋換行：LF／CRLF 的目標各重產兩次，第二次不變；CRLF 目標區塊仍全是 CRLF
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-t037-s5-'));
  try {
    for (const eol of ['\n', '\r\n']) for (const h of HOOKS) {
      const f = path.join(dir, `${eol === '\n' ? 'lf' : 'crlf'}-${h}`);
      // 先統一成 LF：autocrlf=true 的 clone 讀到的是 CRLF，下面切區塊用的 -1／+1 假設換行是一個字元
      const orig = fs.readFileSync(path.join(SCRIPTS, h), 'utf8').replace(/\r\n/g, '\n');
      // 先把區塊拿掉（模擬還沒內嵌），再轉成目標換行
      const bare = orig.slice(0, orig.indexOf(G.BEGIN) - 1) + orig.slice(orig.indexOf(G.END) + G.END.length + 1);
      fs.writeFileSync(f, bare.replace(/\r?\n/g, eol));
      assert.deepEqual(G.run([f]), [f]);
      const once = fs.readFileSync(f, 'utf8');
      assert.deepEqual(G.run([f]), [], '第二次不改任何檔');
      assert.equal(fs.readFileSync(f, 'utf8'), once);
      assert.equal(G.compareBlock(once), null);
      if (eol === '\r\n') assert.ok(!/[^\r]\n/.test(once), 'CRLF 目標全程 CRLF');
      assert.equal(once.replace(/\r\n/g, '\n'), orig.replace(/\r\n/g, '\n'), '重產結果與現行 hook 相同');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AC4.2 issues-hint 的 tab 縮排子行依 tab＝4 空白跟著歸檔', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-t037-s5-'));
  try {
    const items = Array.from({ length: 20 }, (_, i) => `- [x] AC-${String(i + 1).padStart(2, '0')} 〔Claude〕〔執行〕舊${i + 1}`);
    items[4] = `  ${items[4]}\n\t- tab子行`; // 父行縮 2 空白、子行縮 1 個 tab（＝4 空白）
    fs.writeFileSync(path.join(dir, 'ISSUES.md'), ['# ISSUES', '', ...items, '- [ ] AC-21 〔我〕〔執行〕還開著', ''].join('\n'));
    const out = execFileSync(process.execPath, [path.join(SCRIPTS, 'issues-hint.cjs')], {
      input: JSON.stringify({ cwd: dir, source: 'startup' }), env: { ...process.env, CLAUDE_PROJECT_DIR: '' }, encoding: 'utf8' });
    assert.match(out, /未完成 1／共 21；新開項目從 AC-22 編起/);
    const left = fs.readFileSync(path.join(dir, 'ISSUES.md'), 'utf8');
    assert.ok(!left.includes('tab子行'), `ISSUES.md 不留孤兒子行：${left}`);
    assert.ok(fs.readFileSync(path.join(dir, 'ISSUES-archive.md'), 'utf8').includes('\t- tab子行'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

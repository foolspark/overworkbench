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

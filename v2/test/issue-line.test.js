// T-037 S2：共用待辦解析器 v2/web/js/issue-line.js（純 ESM）與 533c7cb 行為一致
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

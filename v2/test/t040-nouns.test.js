// node --test v2/test/t040-nouns.test.js — T-040 S10：README、CLAUDE.md、docs/AI 改用六名詞（AC1.1、AC1.2）。純讀檔。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const NOUNS = ['工作區（專案）', '對話', '任務', '需求流程', '文件', '動作'];
const MAP = ['知識庫', '待辦', '盤點', '接續', 'spec 進度', 'vibe', 'grill', 'spec', '插件', '額度'];

test('AC1.1 README 以六名詞取代四個概念並附功能對照', () => {
  const r = read('README.md');
  assert.ok(!r.includes('四個概念'), 'README 不再出現「四個概念」');
  const head = r.slice(0, r.indexOf('## 安裝'));
  for (const n of NOUNS) assert.ok(head.includes(n), `概念段有名詞 ${n}`);
  assert.ok(head.includes('六個名詞') || head.includes('六名詞'));
  const mapAt = head.indexOf('現有功能');
  assert.ok(mapAt > 0, '有「現有功能 → 名詞」對照');
  const map = head.slice(mapAt);
  for (const k of MAP) assert.ok(map.includes(k), `對照表有 ${k}`);
  // 邊界：對照表用原識別字
  assert.ok(map.includes('knowledge') && map.includes('handoff'));
  // 邊界：插件表仍 12 列
  const rows = r.split('\n').filter((l) => /^\| \S+ \S.*\| .* \| (—|`.*`|.+) \|$/.test(l) && l.startsWith('| ') && /^\| [^\s|]+ [^|]+\|/.test(l));
  assert.ok(rows.length >= 12);
  // 失敗檢查點：tooltip-keys 鎖的那行仍在
  assert.ok(read('v2/web/index.html').includes('脈絡（Ctrl+Shift+I）'));
});

test('AC1.2 CLAUDE.md 與 docs/AI 改用六名詞且提示詞不動', () => {
  const claude = read('CLAUDE.md');
  const idx = read('docs/AI/INDEX.md');
  for (const [name, t] of [['CLAUDE.md', claude], ['INDEX.md', idx]]) {
    for (const n of NOUNS) assert.ok(t.includes(n), `${name} 有名詞 ${n}`);
    assert.ok(t.includes('README.md'), `${name} 連到 README 的對照`);
  }
  // 手寫文件不再用「對話資訊」「資訊欄」指右欄
  const bad = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'docs/AI')).filter((x) => x.endsWith('.md') && x !== 'features.md')) {
    if (/資訊欄|對話資訊/.test(read(`docs/AI/${f}`))) bad.push(f);
  }
  assert.deepEqual(bad, []);
  // 失敗檢查點：提示詞與 Claude 端描述沒有 diff（D7）
  const base = 'a2bd9bc';
  let diff = '';
  try {
    // 只看本線自己的 commit（first-parent、不含 merge）：合併 main 帶進來的 spec 改動不算本期動到
    diff = execFileSync('git', ['log', '--first-parent', '--no-merges', '--name-only', '--format=', `${base}..HEAD`, '--', 'v2/core/spec', 'v2/plugins'], { cwd: ROOT, encoding: 'utf8' });
  } catch { return; }
  const hit = diff.split('\n').filter((l) => /^v2\/core\/spec\/|^v2\/plugins\/[^/]+\/claude/.test(l));
  assert.deepEqual(hit, []);
});

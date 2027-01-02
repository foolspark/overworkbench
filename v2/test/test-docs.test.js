// T-037 R16：npm test 用法文件要提到 --tier 與分階段執行；CLAUDE.md 安全底線 7 條逐字不變
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from '../../tools/features.mjs';
import { section, safetyErrors } from './claude-md.test.js';

const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8').replace(/\r\n/g, '\n');
const DOCS = [
  'CLAUDE.md', 'docs/AI/workflow.md', 'README.md', 'CONTRIBUTING.md',
  '.github/pull_request_template.md', 'docs/dev-flow.html', 'tools/test.mjs', 'docs/AI/selftest.md',
];

test('AC16.1 npm test 用法文件含 --tier 與分階段且安全底線不動', () => {
  for (const f of DOCS) {
    const t = read(f);
    assert.ok(t.includes('--tier'), `${f} 沒提到 --tier`);
    assert.ok(t.includes('分階段'), `${f} 沒提到分階段執行`);
  }
  for (const f of ['CLAUDE.md', 'docs/AI/workflow.md']) {
    const t = read(f);
    assert.ok(t.includes('完整 npm test'), `${f} 少了「完整 npm test」`);
    assert.ok(t.includes('push 前'), `${f} 少了「push 前」`);
  }
  const md = read('CLAUDE.md');
  const rows = (section(md, '安全底線') || '').split('\n').filter((l) => /^\d+\.\s/.test(l));
  assert.equal(rows.length, 7);
  assert.deepEqual(safetyErrors(md).errors, []);
});

test('AC16.2 文件更新後安全底線 7 條逐字不變', () => {
  const fixture = read('v2/test/fixtures/t037/safety-lines.txt').split('\n').filter((l) => /^\d+\.\s/.test(l));
  const now = (section(read('CLAUDE.md'), '安全底線') || '').split('\n').filter((l) => /^\d+\.\s/.test(l));
  assert.equal(fixture.length, 7);
  assert.deepEqual(now, fixture);
});

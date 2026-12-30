// node --test v2/test/spec-lint-base.test.js — T-039 S14（R5）：lintSpec 對基準 commit 查證 AC 引用的檔案（拋棄式 git repo）
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { lintSpec } from '../core/spec/flow/render.js';

const spec = () => ({
  title: 't', summary: '',
  requirements: [{ id: 'R1', text: 'a' }],
  acceptance: [
    { id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: 'a.js 回傳 1', test: 'AC1.1 x' },
    { id: 'AC1.2', req: 'R1', kind: '邊界', given: 'g', when: 'w', then: 'b.js 回傳 1', test: '' },
  ],
  outOfScope: [{ text: 'x', why: 'y' }],
  baseline: [],
  impactMap: [{ req: 'R1', where: '推測', contact: '', risk: '低', evidence: '' }],
  slices: [{ id: 'S1', title: 's', acs: ['AC1.1', 'AC1.2'], blockedBy: [], isolation: '' }],
  assumptions: [], commitExample: 'feat: x [T-1 AC1.1]',
});
const HEAD = 'AC 引用的檔案不在基準 commit：';
const warns = (l) => l.filter((x) => String(x.item).startsWith(HEAD));

test('AC5.2 lintSpec 對基準 commit 查證 AC 引用的檔案', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-lint-base-'));
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-lint-plain-'));
  try {
    const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
    git('init', '-q');
    fs.writeFileSync(path.join(dir, 'a.js'), 'x\n');
    git('add', '.'); git('commit', '-qm', 'init');
    const base = git('rev-parse', 'HEAD');
    const s = spec();
    const w = warns(lintSpec(s, { base, cwd: dir }));
    assert.deepEqual(w.map((x) => [x.item, x.level, x.ok]), [[`${HEAD}AC1.2 b.js`, 'warn', true]]);
    // 影響地圖標了（新）→ 不 warn
    s.impactMap[0].where = 'b.js（新）';
    assert.equal(warns(lintSpec(s, { base, cwd: dir })).length, 0);
    // 沒給 base、cwd 不存在或不是 git repo → 略過、不丟例外
    s.impactMap[0].where = '推測';
    assert.equal(warns(lintSpec(s)).length, 0);
    assert.equal(warns(lintSpec(s, { base, cwd: path.join(dir, 'nope') })).length, 0);
    assert.equal(warns(lintSpec(s, { base, cwd: plain })).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

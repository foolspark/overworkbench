// node --test v2/test/spec-lint-base.test.js — T-039 S14（R5）：lintSpec 對基準 commit 查證 AC 引用的檔案（拋棄式 git repo）
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { lintSpec, baseFiles } from '../core/spec/flow/render.js';

// 暫存 repo 的 git：不沿用使用者的簽署設定（commit.gpgsign），簽署程式不可用時才不會在 lint 之前就失敗
const gitIn = (dir) => (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();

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
    const git = gitIn(dir);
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

test('lintSpec 新檔豁免比對完整路徑、反斜線與中文路徑不截短、基準檔案清單可先非同步取得', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-lint-base2-'));
  try {
    const git = gitIn(dir);
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'src')); fs.mkdirSync(path.join(dir, '中文'));
    fs.writeFileSync(path.join(dir, 'src', 'foo.js'), 'x\n');
    fs.writeFileSync(path.join(dir, '中文', 'c.js'), 'x\n');
    git('add', '.'); git('commit', '-qm', 'init');
    const base = git('rev-parse', 'HEAD');
    const one = (then, where = '推測') => { const s = spec(); s.acceptance = [{ ...s.acceptance[0], then }]; s.slices[0].acs = ['AC1.1']; s.impactMap[0].where = where; return s; };
    const w = (s, o = { base, cwd: dir }) => warns(lintSpec(s, o)).map((x) => x.item);
    // 無關的 data.js（新）不能豁免 a.js；a.js（新）才豁免
    assert.deepEqual(w(one('a.js 回傳 1', 'data.js（新）')), [`${HEAD}AC1.1 a.js`]);
    assert.deepEqual(w(one('a.js 回傳 1', 'a.js（新）')), []);
    assert.deepEqual(w(one('src/n.js 回傳 1', 'src\\n.js（新）、其他')), []);
    // 反斜線路徑照完整路徑查（src/foo.js 在基準裡），中文目錄也不截短
    assert.deepEqual(w(one('src\\foo.js 回傳 1')), []);
    assert.deepEqual(w(one('中文/c.js 回傳 1')), []);
    assert.deepEqual(w(one('src\\bar.js 回傳 1')), [`${HEAD}AC1.1 src/bar.js`]);
    // 非同步取得基準檔案清單（一次 git），交給 lintSpec 就不再同步呼叫 git
    const files = await baseFiles(dir, base);
    assert.ok(files.has('src/foo.js') && files.has('中文/c.js'));
    assert.deepEqual(w(one('b.js 回傳 1'), { baseFiles: files }), [`${HEAD}AC1.1 b.js`]);
    assert.equal(await baseFiles(path.join(dir, 'nope'), base), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// node --test v2/test/spec-scope.test.js — T-029 S1：core/spec/toolchain/scope.js 影響地圖路徑解析，並和 Stop hook 的 scopeCreep 比對等價。
// hook 檔尾只匯出 parse、scopeCreep（沒匯出 impactPaths），所以在拋棄式 git repo 用 scopeCreep 間接比對。
import './fake-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { impactPaths, inScope, normPath, gitPaths, matchGitPath } from '../core/spec/toolchain/scope.js';
import { touchedPaths } from '../core/spec/flow/render.js';

const require = createRequire(import.meta.url);
const { scopeCreep } = require('../plugins/handoff/claude/scripts/spec-report-guard.cjs');

const ROWS = [
  'v2/core/spec/', 'src/a.js', 'src/b.js:12', 'src/c.js:3-9', 'src/d.js:3-9、20-30', '`src/e.js`', 'docs\\f.md',
  '（推測）src/guess.js', 'https://example.com/x/y', 'v2/web/', 'cfg/app.json', 'tools/x.mjs', 'tools/y.mjs',
];
const SPEC = [
  '# 假 spec', '', '## 影響地圖', '| 需求 | 碰到的地方 | 接觸面 | 風險 | 證據 |', '|---|---|---|---|---|',
  ...ROWS.map((w, i) => `| R${i} | ${w} | x | 低 | y |`), '', '## 其他', '| a | src/not-map.js | c | d |',
].join('\n');

const TEST_FILES = [
  'v2/core/spec/scope.js', 'v2/core/spec/deep/x.js', 'v2/core/specx.js', 'src/a.js', 'src/a.js.bak', 'src/b.js', 'src/c.js', 'src/d.js',
  'src/e.js', 'docs/f.md', 'src/guess.js', 'src/not-map.js', 'v2/web/js/a.js', 'v2/webx', 'cfg/app.json', 'cfg/other.json', 'tools/x.mjs', 'tools/z.mjs', 'other/q.txt',
];

let tmp;
const git = (...a) => execFileSync('git', a, { cwd: tmp, encoding: 'utf8' });
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-scope-'));
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.mkdirSync(path.join(tmp, 'docs', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'docs', 'specs', 'T-9_假.md'), SPEC);
  for (const f of TEST_FILES) {
    const p = path.join(tmp, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, f);
  }
  git('add', '-A'); git('commit', '-q', '-m', '[T-9 AC1.1] 假的一筆');
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('AC1.1 scope impactPaths 回傳全部路徑不截斷', () => {
  const ps = impactPaths(SPEC);
  assert.ok(ps.length > 8, `應超過 8 條：${ps.length}`);
  assert.ok(ps.includes('v2/core/spec/'));
  assert.ok(ps.includes('src/b.js') && !ps.some((p) => /:\d/.test(p)), 'file:line 只留路徑');
  assert.ok(ps.includes('src/d.js'));
  assert.ok(ps.includes('docs/f.md'), '反斜線換成 /');
  assert.ok(!ps.some((p) => p.includes('推測')), 'hook 排除「推測」列');
  assert.ok(!ps.includes('src/not-map.js'), '只取影響地圖段');
  assert.ok(ps.includes('https://example.com/x/y'), 'hook 不排除 URL，core 照 hook');
  assert.equal(new Set(ps).size, ps.length);
  // render.js 的 touchedPaths 照舊最多 8 條
  const spec = { impactMap: ROWS.map((w) => ({ where: w })) };
  assert.equal(touchedPaths(spec).length, 8);
});

test('AC1.2 core 影響地圖解析與 hook impactPaths 等價', () => {
  const ps = impactPaths(SPEC);
  const creep = scopeCreep(tmp, 'T-9', 'docs/specs/T-9_假.md');
  for (const f of TEST_FILES) {
    const hookOut = creep.includes(f);
    const coreOut = !f.startsWith('docs/specs/T-9_') && !inScope(f, ps);
    assert.equal(coreOut, hookOut, `${f}：core 範圍外=${coreOut}、hook=${hookOut}`);
  }
  assert.ok(creep.length > 0 && creep.length < TEST_FILES.length, '夾具要同時有範圍內與範圍外');
});

test('inScope／normPath／matchGitPath 規則', () => {
  assert.equal(inScope('a/b.js', ['a/']), true);
  assert.equal(inScope('a/b.js', ['a']), false, '不加其他例外：沒有結尾 / 的路徑只比完全相同');
  assert.equal(inScope('a/b.js', ['a/b.js']), true);
  assert.equal(normPath('.\\a\\b.js'), 'a/b.js');
  assert.equal(normPath('./a/b'), 'a/b');
  if (process.platform === 'win32') assert.equal(matchGitPath('SRC/A.js', ['src/a.js']), 'src/a.js');
  assert.equal(matchGitPath('.\\src\\a.js', ['src/a.js']), 'src/a.js');
});

test('gitPaths：中文檔名不被跳脫、status 回 R 的新舊路徑、untracked 展開到檔', () => {
  fs.mkdirSync(path.join(tmp, '新資料夾'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '新資料夾', '中文 檔.txt'), 'x');
  const st = gitPaths(tmp, ['status']);
  assert.ok(st.includes('新資料夾/中文 檔.txt'), JSON.stringify(st));
  git('mv', 'src/e.js', 'src/e2.js');
  const st2 = gitPaths(tmp, ['status']);
  assert.ok(st2.includes('src/e2.js') && st2.includes('src/e.js'), JSON.stringify(st2));
  const names = gitPaths(tmp, ['diff', '--name-only', 'HEAD', '--', 'src/*.js']);
  assert.deepEqual(names, [], '--literal-pathspecs：萬用字元不展開');
  assert.ok(gitPaths(tmp, ['ls-files']).includes('src/a.js'));
});

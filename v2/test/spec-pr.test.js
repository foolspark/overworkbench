// node --test v2/test/spec-pr.test.js — CC-141：pr-cli 收尾產 PR 標題與描述草稿（拋棄式 git repo，不碰真的 repo）。
import './fake-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'pr-cli.js');
const put = (root, rel, body) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const gitIn = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' }).trim();
const commit = (cwd, msg, rel) => { put(cwd, rel, String(Math.random())); gitIn(cwd, 'add', '-A'); gitIn(cwd, 'commit', '-q', '-m', msg); };
const run = (spec) => spawnSync(process.execPath, [CLI, spec], { encoding: 'utf8' });

let tmp;
before(() => { tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-pr-'))); });
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 拋棄式 */ } });

function scene(name, { ignore }) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  gitIn(dir, 'init', '-q', '-b', 'main');
  if (ignore) put(dir, '.gitignore', '/docs/specs/\n');
  commit(dir, 'seed', 'README.md');
  const base = gitIn(dir, 'rev-parse', '--short', 'HEAD');
  const spec = path.join(dir, 'docs', 'specs', 'T-9_假功能.md');
  put(dir, 'docs/specs/T-9_假功能.md', `# SPEC T-9 v1：假功能\n\n> 凍結：2026-01-01｜基準 commit：\`${base}\`\n`);
  commit(dir, 'feat(mp): [S1] 加 a\n\n為什麼\n\n[T-9 AC1.1]', 'src/a.js');
  commit(dir, 'chore: 別的事', 'other.txt');
  commit(dir, 'fix(mp): [S2] 修 b\n\n[T-9 AC2.1]', 'src/b.js');
  commit(dir, 'docs(ui): [S3] 文件\n\n[T-9 AC3.1]', 'README.md');
  put(dir, 'docs/specs/T-9_evidence/slices/S1.json', JSON.stringify({ acs: [{ id: 'AC1.1', verdict: 'pass', plain: '{k:npm test} 綠｜全過' }] }));
  put(dir, 'docs/specs/T-9_evidence/slices/S2.json', JSON.stringify({ acs: [{ id: 'AC2.1', verdict: 'wait', plain: '人實測' }] }));
  put(dir, 'docs/specs/T-9_evidence/slices/S3.json', JSON.stringify({ acs: [{ id: 'AC3.1', verdict: 'na', plain: '不用改' }] }));
  put(dir, 'docs/specs/T-9_evidence/fulltest-compare.json', JSON.stringify({ added: [], existing: ['x'], fixed: [] }));
  return { dir, spec };
}

test('CC-141 pr-cli 產 PR 標題與描述：標記 commit、AC 判定、完整測試、證據只留本機', () => {
  const { dir, spec } = scene('ign', { ignore: true });
  const r = run(spec);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'docs/specs/T-9_PR.md');
  const md = fs.readFileSync(path.join(dir, 'docs', 'specs', 'T-9_PR.md'), 'utf8');
  const L = md.split('\n');
  assert.match(L[0], /^<!-- .*PR 標題/);
  assert.equal(L[1], 'feat(mp): 假功能（T-9）', '有 feat 就是 feat、範圍取最多的');
  assert.ok(md.includes('- feat(mp): [S1] 加 a\n- fix(mp): [S2] 修 b\n- docs(ui): [S3] 文件\n'), md);
  assert.ok(!md.includes('別的事'), '沒帶標記的 commit 不列');
  assert.ok(md.includes('共 3 條：符合 1、不符合 0、其他 2。'), md);
  assert.ok(md.includes('| AC1.1 | ✅ 符合 | npm test 綠｜全過 |'), md);
  assert.ok(md.includes('| AC2.1 | ⏳ 待人實測 | 人實測 |'), md);
  assert.ok(md.includes('| AC3.1 | ⏭ 不適用 | 不用改 |'), '判定照切片 JSON 的 wait／na');
  assert.ok(md.includes('新增失敗 0、既有失敗 1、已修好 0'));
  assert.ok(md.includes('只留在開發者本機'));
  assert.ok(md.endsWith('標籤：enhancement\n'));
  assert.equal(gitIn(dir, 'status', '--porcelain'), '', '草稿在被忽略的資料夾裡');
});

test('CC-141 pr-cli 證據有追蹤時不寫只留本機；沒有標記 commit 時結束碼 1', () => {
  const { dir, spec } = scene('trk', { ignore: false });
  const r = run(spec);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.readFileSync(path.join(dir, 'docs', 'specs', 'T-9_PR.md'), 'utf8').includes('只留在開發者本機'));
  const other = path.join(dir, 'docs', 'specs', 'T-8_別張.md');
  put(dir, 'docs/specs/T-8_別張.md', `# SPEC T-8 v1：別張\n\n> 基準 commit：\`${gitIn(dir, 'rev-parse', '--short', 'HEAD')}\`\n`);
  const none = run(other);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /沒有帶 \[T-8 …\] 標記的 commit/);
});

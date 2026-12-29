// T-038 S3（R1）：12 包的 plugin.json、module.json、CHANGELOG.md 收進 repo 根的 features/<id>/，v2/plugins 只剩 Claude 端。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-froot-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const IDS = ['devflow', 'feedback', 'grill', 'handoff', 'knowledge', 'notes', 'quota', 'remote', 'spec', 'tabcolor', 'themes', 'vibe'];
const CLAUDE_IDS = ['devflow', 'grill', 'handoff', 'knowledge'];
const plugins = await import('../core/plugins.js');
const features = await import('../../tools/features.mjs');
const dirs = (p) => fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

test('AC1.1 features 收齊 12 包宣告且 v2/plugins 只剩 Claude 端', () => {
  const fdir = path.join(REPO, 'features');
  assert.deepEqual(dirs(fdir), [...IDS].sort(), 'features/ 底下剛好 12 個資料夾');
  for (const id of IDS) for (const f of ['plugin.json', 'module.json', 'CHANGELOG.md']) assert.ok(fs.existsSync(path.join(fdir, id, f)), `features/${id}/${f}`);
  const pdir = path.join(REPO, 'v2/plugins');
  assert.deepEqual(dirs(pdir).filter((d) => d !== '.claude-plugin'), CLAUDE_IDS, 'v2/plugins 只剩 4 個含 claude/ 的資料夾');
  assert.ok(fs.existsSync(path.join(pdir, '.claude-plugin/marketplace.json')));
  assert.ok(fs.existsSync(path.join(pdir, 'manifest-lock.json')));
  for (const id of CLAUDE_IDS) {
    assert.deepEqual(fs.readdirSync(path.join(pdir, id)), ['claude'], `${id} 只有 claude/`);
    assert.ok(fs.existsSync(path.join(pdir, id, 'claude/.claude-plugin/plugin.json')));
  }
  for (const id of IDS.filter((x) => !CLAUDE_IDS.includes(x))) assert.ok(!fs.existsSync(path.join(pdir, id)), `${id} 空資料夾已刪`);
});

test('AC1.2 搬檔後每包只被 features 根認領一次且保留歷史', () => {
  const ids = plugins.registry.list().map((m) => m.id);
  assert.deepEqual([...ids].sort(), [...IDS].sort(), 'registry.list() 剛好 12 個 id');
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(fs.existsSync(path.join(plugins.FEATURES_ROOT, id, 'plugin.json')), `${id} 的來源在 features 根`);
  assert.equal(path.relative(REPO, plugins.FEATURES_ROOT).split(path.sep).join('/'), 'features');
  const decls = features.loadDecls(REPO).filter((d) => d._kind === 'plugin');
  assert.deepEqual(decls.map((d) => d.id).sort(), [...IDS].sort());
  for (const d of decls) assert.ok(d._src.startsWith('features/'), `${d.id} 宣告來源 ${d._src}`);
  assert.deepEqual([...features.builtinPlugins(REPO)].sort(), [...IDS].sort(), 'builtinPlugins 剛好 12 個 id');
  assert.ok(!fs.existsSync(path.join(REPO, 'v2/plugins/handoff/plugin.json')));
  const log = execFileSync('git', ['log', '--follow', '--format=%H', '--', 'features/handoff/plugin.json'], { cwd: REPO, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  if (log.length) assert.ok(log.length >= 2, `git log --follow 看得到搬檔前的歷史（${log.length} 筆）`);
  else { // 搬檔還沒 commit：暫存區要把它認成 rename（commit 後 --follow 就走上面那條）
    const st = execFileSync('git', ['diff', '--cached', '-M', '--name-status', 'HEAD', '--', 'features/handoff/plugin.json', 'v2/plugins/handoff/plugin.json'], { cwd: REPO, encoding: 'utf8' });
    assert.match(st, /^R\d*\tv2\/plugins\/handoff\/plugin\.json\tfeatures\/handoff\/plugin\.json/m, '搬檔被認成 rename');
  }
});

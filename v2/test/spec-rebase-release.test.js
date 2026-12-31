// node --test v2/test/spec-rebase-release.test.js — T-027 S7（R20）：模組宣告、features.md、spec 插件版號與根目錄版號。
// 只讀 repo 裡的檔與本 repo 的 git 歷史，不起 server、不碰外部世界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, FEATURES_MD, loadDecls, syncError, testErrors, evidenceErrors } from '../../tools/features.mjs';
import { readManifests, lockErrors, LOCK_FILE, PLUGINS_DIR } from './plugin-lock.js';

const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));
const BASE = '32349c8'; // T-027 的基準 commit：spec 插件 1.6.0、根目錄 0.16.1
const NEW_TESTS = ['spec-rebase-base', 'spec-rebase-detect', 'spec-rebase-list', 'spec-rebase-only', 'spec-rebase-judge', 'spec-rebase-revise', 'spec-rebase-rerun', 'spec-rebase-release'].map((n) => `v2/test/${n}.test.js`);

test('AC20.1 module.json 與 features.md 同步', () => {
  const m = json('features/spec/module.json');
  for (const f of ['v2/core/spec/flow/rebase.js', 'v2/web/js/spec-rebase-map.js']) assert.ok(m.files.includes(f), `files 含 ${f}`);
  for (const t of NEW_TESTS) assert.ok(m.tests.includes(t), `tests 含 ${t}`);
  const decls = loadDecls();
  const spec = decls.filter((d) => d.id === 'spec');
  assert.deepEqual(testErrors(spec), [], '新測試檔都存在而且列進 npm test');
  assert.deepEqual(evidenceErrors(spec), [], '證據路徑都存在');
  assert.equal(syncError(decls, read(FEATURES_MD)), null, 'docs/AI/features.md 已重產');
  assert.ok(read(FEATURES_MD).includes('`v2/core/spec/flow/rebase.js`'));
});

test('AC20.2 spec 插件升 1.7.0', () => {
  const ms = readManifests();
  assert.ok(['1.9.0', '1.10.0'].includes(ms.spec.version), `spec 版號 ${ms.spec.version}`); // T-039 S5 升 1.9.0；依據 T-042 AC9.2 升 1.10.0，放寬成兩者皆可
  const top = read('features/spec/CHANGELOG.md').split(/^## /m).find((s) => s.startsWith('App 端')).match(/^### (\d+\.\d+\.\d+)/m)[1];
  assert.ok(['1.9.0', '1.10.0'].includes(top), `CHANGELOG App 端最上面一段是 ${top}`);
  assert.match(read('features/spec/CHANGELOG.md'), /### 1\.7\.0 /, '1.7.0 的紀錄還在');
  const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  assert.equal(lock.spec.version, ms.spec.version, 'manifest-lock 已重產');
  assert.deepEqual(lockErrors(ms, lock), []);
  assert.ok(fs.existsSync(path.join(PLUGINS_DIR, 'spec', 'plugin.json')));
});

// 版號規則（CLAUDE.md「版號與發布」）：一次 push 只升一次；未 push 的 commit 已升過 patch、後來完成 spec，就把同一個未 push 的版號改成 minor。
// 判定用 git 的事實：BASE..HEAD 之間（加上工作目錄還沒 commit 的改動）T-027 只能改一次版號，而且是 0.16.1 → 0.17.0；
// 基準不在歷史裡（淺 clone、打包後）就只驗 package.json 與 package-lock.json 一致
const gitOut = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const verAt = (rev) => { try { return JSON.parse(gitOut('show', `${rev}:package.json`)).version; } catch { return null; } };

test('AC20.3 根目錄版號升 minor 且不重複', () => {
  const pkg = json('package.json'), lock = json('package-lock.json');
  assert.equal(lock.version, pkg.version, 'package-lock.json 最上層 version');
  assert.equal(lock.packages[''].version, pkg.version, 'package-lock.json packages[""].version');
  if (verAt(BASE) === null) return; // 沒有歷史可查
  assert.equal(verAt(BASE), '0.16.1', '基準是 0.16.1');
  const commits = gitOut('log', '--reverse', '--format=%H %s', `${BASE}..HEAD`, '--', 'package.json').split('\n').filter(Boolean)
    .map((l) => ({ hash: l.slice(0, 40), subject: l.slice(41) }));
  const bumps = [];
  for (const c of commits) {
    const from = verAt(`${c.hash}^`), to = verAt(c.hash);
    if (from !== to) bumps.push({ ...c, from, to });
  }
  // 不再把工作樹未 commit 的升版算成 T-027：T-027 早已 commit，之後升版還沒 commit 時跑測試會誤報（CC-134）
  const t027 = bumps.filter((b) => b.subject.includes('[T-027'));
  assert.equal(t027.length, 1, `T-027 只升一次版：${JSON.stringify(t027)}`);
  assert.deepEqual([t027[0].from, t027[0].to], ['0.16.1', '0.17.0'], '已升過的 patch 0.16.1 改成 minor 0.17.0，不另升');
});

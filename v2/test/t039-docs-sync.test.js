// node --test v2/test/t039-docs-sync.test.js — T-039 S5：spec 模組宣告、插件升版與文件同步（AC1.5、AC1.6、AC1.7）。純讀檔與純函式，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, loadDecls, serverMounts, evidenceErrors, renderFeatures, FEATURES_MD } from '../../tools/features.mjs';
import { readManifests, lockErrors, LOCK_FILE } from './plugin-lock.js';
import { OWNERS } from './spec-subsystems.js';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const specDecl = () => JSON.parse(read('features/spec/module.json'));
const ownerPath = (name, owner) => `v2/core/spec/${owner === 'root' ? '' : owner + '/'}${name}`;

test('AC1.5 module.json 不變量與 files 改成三子系統結構', () => {
  const m = specDecl();
  // files 用新路徑涵蓋 OWNERS 的 40 支
  assert.equal(Object.keys(OWNERS).length, 40);
  const missing = Object.entries(OWNERS).map(([n, o]) => ownerPath(n, o)).filter((p) => !m.files.includes(p));
  assert.deepEqual(missing, [], 'files 涵蓋歸屬表每一支');
  // invariants：不含「待第 5 張」，描述三子系統、共用層與 CLI 入口
  const inv = m.invariants.join('\n');
  assert.ok(!inv.includes('待第 5 張'), '不再寫待第 5 張');
  for (const k of ['flow/', 'toolchain/', 'report/', '共用層', '*-cli.js']) assert.ok(inv.includes(k), `不變量提到 ${k}`);
  assert.ok(inv.includes('wshub.js 的 sameSpec'), 'sameSpec 指 wshub.js');
  assert.ok(!inv.includes('index.js 的 sameSpec'), 'sameSpec 不再指 index.js');
  // features.md 與工具輸出逐字相同、evidenceErrors 為空、mount 仍是 17
  const decls = loadDecls();
  assert.equal(read(FEATURES_MD), renderFeatures(decls), 'features.md 與工具輸出逐字相同');
  assert.deepEqual(evidenceErrors(decls), [], 'evidenceErrors 為空');
  assert.equal(serverMounts().length, 17);
  // 失敗檢查點：files 有不存在的路徑 → evidenceErrors 非空
  const bad = [{ ...specDecl(), id: 'spec', _src: 'features/spec/module.json', _kind: 'plugin', files: [...m.files, 'v2/core/spec/flow/nope.js'] }];
  assert.ok(evidenceErrors(bad).some((e) => e.includes('v2/core/spec/flow/nope.js')));
});

test('AC1.6 spec 插件升 1.9.0 並重產鎖檔', () => {
  const ms = readManifests();
  assert.equal(ms.spec.version, '1.9.0');
  const md = read('features/spec/CHANGELOG.md');
  const top = md.split(/^## /m).find((s) => s.startsWith('App 端')).match(/^### (\d+\.\d+\.\d+)([\s\S]*?)(?=^### |$(?![\s\S]))/m);
  assert.equal(top[1], '1.9.0');
  assert.ok(top[2].includes('三子系統') && top[2].includes('成本面板'), '1.9.0 寫了三子系統與成本面板');
  const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  assert.equal(lock.spec.version, '1.9.0');
  assert.deepEqual(lockErrors(ms, lock), []);
  assert.equal(JSON.parse(read('package.json')).version, '0.19.3');
  assert.equal(JSON.parse(read('v2/plugins/handoff/claude/.claude-plugin/plugin.json')).version, '1.0.18');
});

test('AC1.7 文件與檔頭註解描述三子系統位置', () => {
  for (const p of ['docs/AI/plugins.md', 'docs/AI/INDEX.md', 'docs/AI/workflow.md']) {
    const t = read(p);
    for (const d of ['core/spec/flow/', 'core/spec/toolchain/', 'core/spec/report/']) assert.ok(t.includes(d), `${p} 提到 ${d}`);
  }
  for (const p of ['features/spec/server/spec.js', 'v2/core/spec/usage-cli.js']) {
    const head = read(p).split('\n').slice(0, 8).join('\n');
    assert.ok(!head.includes('routes/spec.js'), `${p} 檔頭不再寫 routes/spec.js`);
    assert.ok(!head.includes('打包只帶 v2/**'), `${p} 檔頭不再寫打包只帶 v2/**`);
  }
  assert.ok(read('features/spec/server/spec.js').split('\n')[0].includes('features/spec/server/spec.js'));
  // 登記在 test-layers
  assert.ok(read('tools/test-layers.mjs').includes("'v2/test/t039-docs-sync.test.js'"));
});

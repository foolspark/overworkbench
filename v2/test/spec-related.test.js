// node --test v2/test/spec-related.test.js — T-029 R4：related-cli 改動檔 → 相關測試清單（core/spec/related-cli.js）。
// spec md 由 renderSpec 產生，專案是拋棄式 git repo，內容全是假的。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderSpec } from '../core/spec/flow/render.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec');
const RELATED = path.join(DIR, 'related-cli.js');
const GUARDS = path.join(DIR, 'guards-cli.js');
const ID = 'T-9';
const plan = {
  title: '假需求',
  requirements: [{ id: 'R1', text: '開關一' }],
  acceptance: [{ id: 'AC1.1', req: 'R1', kind: '正向', given: '在房間', when: '打開', then: '加入一次，B1 照舊', test: 'AC1_1_join' }],
  outOfScope: [],
  baseline: [
    { id: 'B1', text: '區網排版', where: 'Assets/UI/LanPanel.prefab:1', verify: '守護測試', guards: [{ file: 'Assets/UI/LanPanel.prefab', object: 'Canvas/LanPanel' }], baseRef: '三鈕', guardTests: ['v2/test/x.test.js'] },
    { id: 'B2', text: '別的', where: 'other.js:1', verify: '既有測試' },
  ],
  impactMap: [{ req: 'R1', where: 'src/Foo.cs:1', contact: '加入流程', risk: '中', evidence: '讀到' }],
  slices: [{ id: 'S1', title: '加入', acs: ['AC1.1'], blockedBy: [], isolation: '' }],
  assumptions: [],
  commitExample: `feat: x [${ID} AC1.1]`,
};
const run = { input: { ticketId: ID, raw: '假原文', source: {}, mode: 'auto' }, steps: { classify: { out: {} }, scan: { out: {} } }, decisions: [] };

let tmp;
const mkRepo = (name, files) => {
  const proj = path.join(tmp, name);
  const put = (rel, s) => { const f = path.join(proj, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  for (const [rel, s] of Object.entries(files)) put(rel, s);
  const git = (...a) => execFileSync('git', ['-C', proj, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  const head = git('rev-parse', '--short', 'HEAD');
  const spec = path.join(proj, 'docs', 'specs', `${ID}_假需求.md`);
  put(`docs/specs/${ID}_假需求.md`, renderSpec(run, plan, { meta: { head, version: 'v1', date: '2026-12-16' } }));
  return { proj, spec, put };
};
const cli = (script, r, ...a) => spawnSync(process.execPath, [script, r.spec, ...a], { cwd: r.proj, encoding: 'utf8', env: process.env });
const lines = (s) => s.split(/\r?\n/).filter(Boolean);

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-related-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const LAN = {
  'Assets/UI/LanPanel.prefab': 'prefab',
  'src/Foo.cs': 'public class FooView { }\n',
  'tests/LanPanelTests.cs': '// 測 LanPanel\npublic class LanPanelTests { }\n',
  'tests/FooViewTests.cs': '// 測 FooView\npublic class FooViewTests { }\n',
  'tests/Unrelated.cs': 'public class Unrelated { }\n',
};

test('AC4.1 related 用檔名與類別名找測試並併入 guardTests', () => {
  const r = mkRepo('r41', LAN);
  const o = cli(RELATED, r, '--files', 'Assets/UI/LanPanel.prefab', 'src\\Foo.cs');
  assert.equal(o.status, 0, o.stderr);
  const got = lines(o.stdout);
  assert.equal(got.length, new Set(got).size, '每個只出現一次');
  assert.deepEqual([...got].sort(), ['tests/FooViewTests.cs', 'tests/LanPanelTests.cs', 'v2/test/x.test.js']);
  // 不給 --files／--diff：等同 --diff，含未追蹤檔
  r.put('Assets/UI/LanPanel.prefab', 'changed');
  const d = cli(RELATED, r);
  assert.equal(d.status, 0, d.stderr);
  assert.ok(lines(d.stdout).includes('tests/LanPanelTests.cs') && lines(d.stdout).includes('v2/test/x.test.js'), d.stdout);
});

test('AC4.2 related --filter 輸出 uloop 類別篩選字串', () => {
  const r = mkRepo('r42', LAN);
  const o = cli(RELATED, r, '--files', 'Assets/UI/LanPanel.prefab', 'src\\Foo.cs', '--filter');
  assert.equal(o.status, 0, o.stderr);
  assert.equal(lines(o.stdout).length, 1);
  assert.deepEqual(o.stdout.trim().split('|').sort(), ['FooViewTests', 'LanPanelTests']);
  const g = cli(GUARDS, r, '--files', 'Assets/UI/LanPanel.prefab');
  assert.equal(g.status, 0, g.stderr);
  assert.deepEqual(Object.keys(JSON.parse(g.stdout)).filter((k) => ['baseline', 'hits', 'tests', 'unguarded'].includes(k)), ['baseline', 'hits', 'tests', 'unguarded']);
});

test('AC4.3 related 讀專案測試目錄、空清單、排除第三方與字面比對', () => {
  // 一：cc-slice.json 的 testDirs 只用它
  const r1 = mkRepo('r43a', { '.claude/cc-slice.json': JSON.stringify({ testDirs: ['MyTests'] }), 'src/Widget.cs': 'x', 'MyTests/WidgetT.cs': '// Widget\n', 'tests/Other.cs': '// Widget\n' });
  assert.deepEqual(lines(cli(RELATED, r1, '--files', 'src/Widget.cs').stdout), ['MyTests/WidgetT.cs']);
  // 二：找不到
  const r2 = mkRepo('r43b', { 'src/Widget.cs': 'x', 'tests/Other.cs': '// nothing\n' });
  const o2 = cli(RELATED, r2, '--files', 'src/Widget.cs');
  assert.equal(o2.status, 0); assert.equal(o2.stdout, '');
  const f2 = cli(RELATED, r2, '--files', 'src/Widget.cs', '--filter');
  assert.equal(f2.status, 0); assert.equal(f2.stdout.trim(), '');
  // 三：短主幹警告、第三方排除、字面比對（括號不當 regex）
  const r3 = mkRepo('r43c', { 'a.js': 'x', 'Assets/Button (1).prefab': 'p', 'tests/ButtonTests.cs': '// Button (1)\n', 'tests/Regex.cs': '// Button 1 其他\n', 'node_modules/pkg/Tests/ButtonTests2.cs': '// Button (1)\n' });
  const o3 = cli(RELATED, r3, '--files', 'a.js', 'Assets/Button (1).prefab');
  assert.equal(o3.status, 0, o3.stderr);
  assert.deepEqual(lines(o3.stdout), ['tests/ButtonTests.cs']);
  const warn = lines(o3.stderr);
  assert.equal(warn.length, 1); assert.match(warn[0], /a\.js/);
});

// CC-131：全域守門不靠檔名命中，每片固定帶上；cc-slice.json 的 alwaysTests 可再加
test('AC4.4 related 固定帶上公開閘門測試與 alwaysTests', () => {
  const r1 = mkRepo('r44a', { 'src/Widget.cs': 'x', 'v2/test/public-gate.test.js': '// gate\n', 'tests/Other.cs': '// nothing\n' });
  assert.deepEqual(lines(cli(RELATED, r1, '--files', 'src/Widget.cs').stdout), ['v2/test/public-gate.test.js']);
  const r2 = mkRepo('r44b', { ...LAN, 'v2/test/public-gate.test.js': '// LanPanel\n' });
  const got = lines(cli(RELATED, r2, '--files', 'Assets/UI/LanPanel.prefab').stdout);
  assert.equal(got.filter((p) => p === 'v2/test/public-gate.test.js').length, 1, '命中又固定帶時只出現一次');
  const r3 = mkRepo('r44c', { '.claude/cc-slice.json': JSON.stringify({ testDirs: ['MyTests'], alwaysTests: ['MyTests/SceneGuard.cs', 'MyTests/Missing.cs'] }), 'src/Widget.cs': 'x', 'MyTests/SceneGuard.cs': '// guard\n' });
  assert.deepEqual(lines(cli(RELATED, r3, '--files', 'src/Widget.cs').stdout), ['MyTests/SceneGuard.cs'], '不存在的 alwaysTests 不列');
});

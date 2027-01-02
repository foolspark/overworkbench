// node --test v2/test/t038-docs-sync.test.js — T-038 S16：文件同步與 ISSUES 待確認（AC12.1、AC12.3、AC15.1、AC15.2）。純讀檔與純函式，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, loadDecls, builtinPlugins, serverMounts, evidenceErrors, renderFeatures, FEATURES_MD } from '../../tools/features.mjs';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const BASE = '7855689';
const baseShow = (p) => { try { return execFileSync('git', ['-C', REPO, 'show', `${BASE}:${p}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const bottomLines = (md) => { const s = md.indexOf('\n## 安全底線\n'), e = md.indexOf('\n## ', s + 1); return md.slice(s, e).split('\n').filter((l) => /^\d+\. /.test(l)); };

test('AC12.1 模組宣告、features.md 與文件位置敘述同步', () => {
  const decls = loadDecls();
  assert.equal(read(FEATURES_MD), renderFeatures(decls), 'features.md 與工具輸出逐字相同');
  assert.deepEqual(evidenceErrors(decls), [], 'evidenceErrors 為空');
  assert.equal(builtinPlugins().length, 12);
  assert.equal(serverMounts().length, 17);
  // 宣告 files／entry.at／external.at 不再指到被搬走的檔
  const MOVED = ['feedback', 'grill', 'issues', 'handoff-full', 'knowledge', 'notes', 'quota', 'remote', 'spec'].map((n) => `v2/server/routes/${n}.js`)
    .concat(['grill-run', 'fullho', 'triage', 'visualize'].map((n) => `v2/core/${n}.js`));
  for (const d of decls) {
    const refs = [...[].concat(Array.isArray(d.files) ? d.files : []), ...(Array.isArray(d.entry) ? d.entry : []).map((e) => e && e.at), ...(Array.isArray(d.external) ? d.external : []).map((e) => e && e.at)].filter(Boolean).map((r) => String(r).replace(/:\d+(-\d+)?$/, ''));
    for (const r of refs) assert.ok(!MOVED.includes(r), `${d._src} 仍指到已搬走的 ${r}`);
    if (d._kind === 'plugin') assert.ok(d._src.startsWith('features/'), `${d.id} 的宣告在 features/ 底下`);
  }
  assert.ok(read('features/handoff/module.json').includes('共用：'), 'handoff 標共用');
  assert.ok(read('features/notes/module.json').includes('共用：'), 'notes 標共用');
  const specInv = read('features/spec/module.json');
  assert.ok(specInv.includes('三子系統'), 'spec 引擎描述三子系統');
  assert.ok(!specInv.includes('待第 5 張'), 'spec 不再標待第 5 張');
  // 文件不再寫舊位置，改寫 features/<id>/ 與「Claude 端留在 v2/plugins」
  for (const p of ['CLAUDE.md', 'README.md', 'docs/AI/plugins.md', 'docs/AI/INDEX.md', 'docs/AI/workflow.md']) {
    const t = read(p);
    assert.ok(!t.includes('v2/plugins/<id>/module.json'), `${p} 不寫 v2/plugins/<id>/module.json`);
    assert.ok(!t.includes('v2/plugins/<id>/plugin.json'), `${p} 不寫 v2/plugins/<id>/plugin.json`);
  }
  for (const p of ['CLAUDE.md', 'README.md', 'docs/AI/plugins.md', 'docs/AI/workflow.md']) assert.ok(read(p).includes('Claude 端留在'), `${p} 寫明 Claude 端留在 v2/plugins`);
  for (const p of ['CLAUDE.md', 'docs/AI/plugins.md', 'docs/AI/INDEX.md', 'docs/AI/workflow.md']) assert.ok(read(p).includes('features/<id>/'), `${p} 寫 features/<id>/`);
  // 安全底線剛好 7 條，內容與基準 commit 相同
  const cur = bottomLines(read('CLAUDE.md'));
  assert.equal(cur.length, 7);
  const base = baseShow('CLAUDE.md');
  if (base) assert.deepEqual(cur, bottomLines(base), '安全底線與 7855689 相同');
});

test('AC12.3 宣告仍指舊路徑時證據檢查會紅', () => {
  const fake = [{ id: 'fake', _src: 'features/fake/module.json', _kind: 'plugin', files: ['v2/server/routes/notes.js'], entry: [], external: [] }];
  const errs = evidenceErrors(fake);
  assert.equal(errs.length, 1);
  assert.ok(errs[0].includes('v2/server/routes/notes.js'), errs[0]);
  assert.deepEqual(evidenceErrors(loadDecls()), []);
});

const SPEC = 'docs/specs/T-038_功能收進 features、三級開關、動作 registry.md';
const ids = [...Array.from({ length: 17 }, (_, i) => i + 1), 19];
const askLines = () => {
  const md = read('ISSUES.md');
  // 本機待辦已改狀態或沒有 T-038 時回 null，由呼叫端略過（正常待辦更新不該讓測試轉紅）
  const s = md.indexOf('- [?] T-038 ');
  if (s === -1) return null;
  const rest = md.slice(s);
  const e = rest.search(/\n- \[/ ) ;
  const block = e === -1 ? rest : rest.slice(0, e + 1);
  return block.split('\n').filter((l) => /^ {4}\d+\. /.test(l));
};

test('AC15.1 不做段與 ISSUES 待確認寫齊', (t) => {
  if (!fs.existsSync(path.join(REPO, SPEC)) || !fs.existsSync(path.join(REPO, 'ISSUES.md'))) return t.skip('spec 或 ISSUES.md 只在本機（已 gitignore）');
  const spec = read(SPEC);
  const dont = spec.slice(spec.indexOf('\n## 不做什麼\n'), spec.indexOf('\n## ', spec.indexOf('\n## 不做什麼\n') + 1));
  assert.ok(/第 5 張 T-039.*O-12.*O-20/.test(dont), '不做段列第 5 張 T-039（O-12、O-20）');
  assert.ok(/第 6～8 張 T-040～T-042/.test(dont), '不做段列第 6～8 張 T-040～T-042');
  const lines = askLines();
  if (!lines) return t.skip('本機 ISSUES.md 沒有 [?] T-038 區塊（已結案或移除）');
  for (const n of ids) assert.ok(lines.some((l) => l.includes(`〔D${n}〕`)), `待確認含 D${n}`);
  assert.ok(lines.some((l) => l.includes('真 claude 重登記實測')), '待確認含真 claude 重登記實測');
  assert.ok(lines.some((l) => l.includes('D10／D17 鍵列範圍')), '待確認含 D10／D17 鍵列範圍');
});

test('AC15.2 ISSUES 待確認只收 AI 定案且不重複', (t) => {
  if (!fs.existsSync(path.join(REPO, 'ISSUES.md'))) return t.skip('ISSUES.md 只在本機（已 gitignore）');
  const lines = askLines();
  if (!lines) return t.skip('本機 ISSUES.md 沒有 [?] T-038 區塊（已結案或移除）');
  assert.ok(!lines.some((l) => l.includes('〔D18〕')), 'D18 不在待確認');
  for (const n of ids) assert.equal(lines.filter((l) => l.includes(`〔D${n}〕`)).length, 1, `D${n} 只出現一次`);
});

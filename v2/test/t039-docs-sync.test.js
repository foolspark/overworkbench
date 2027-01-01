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
  // files 用新路徑涵蓋 OWNERS 的 41 支（含 main 合併進來的 pr-cli）
  assert.equal(Object.keys(OWNERS).length, 41);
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
  // 依據 T-042（S7）：spec 文案改需求入口升 1.10.0；1.9.0 的段落仍要在 CHANGELOG，現行版號放寬成 1.9.0 或 1.10.0，鎖檔與現行版號一致
  assert.ok(['1.9.0', '1.10.0'].includes(ms.spec.version), `spec 版號 ${ms.spec.version}`);
  const md = read('features/spec/CHANGELOG.md');
  const app = md.split(/^## /m).find((s) => s.startsWith('App 端'));
  const top = app.match(/^### 1\.9\.0([\s\S]*?)(?=^### |$(?![\s\S]))/m);
  assert.ok(top, 'CHANGELOG 有 1.9.0 段');
  assert.ok(top[1].includes('三子系統') && top[1].includes('成本面板'), '1.9.0 寫了三子系統與成本面板');
  const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  assert.equal(lock.spec.version, ms.spec.version);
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

// ── T-039 S18：不做段、待確認（ISSUES.md）與回顧（AC8.1）──
const SPEC_MD = 'docs/specs/T-039_spec 拆三子系統與成本進面板.md';
const RETRO_MD = 'docs/specs/T-039_回顧.md';
const exists = (p) => fs.existsSync(path.join(REPO, p));
/** 待確認五筆的關鍵字：D21、D18、main 線 devCost 查證、收尾口徑、AC4.6 */
const ASK_KEYS = ['D21', 'D18', 'run.devCost', '口徑', 'AC4.6'];
const missingKeys = (text) => ASK_KEYS.filter((k) => !text.includes(k));
/** 取 markdown 的「## 標題」段落（到下一個 ## 為止）；title 是正規式片段 */
const section = (md, title) => { const m = md.match(new RegExp('^## ' + title + '[^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))', 'm')); return m ? m[1] : ''; };
const NOT_DO = ['#10', '#11', '#12', 'O-01～O-05', 'O-07', 'O-09', 'O-16', 'T-040～T-042', 'O-23～O-26'];

test('AC8.1 ISSUES.md、回顧與不做段列出待確認與後續歸屬', (t) => {
  // T-041 AC10.1：ISSUES.md 只在本機（已 gitignore），公開 clone／CI 缺檔改成 skip；檔案存在時斷言強度不變
  if (!exists('ISSUES.md')) return t.skip('ISSUES.md 只在本機（已 gitignore）：略過（依據 T-041 AC10.1）');
  // ISSUES.md（只放本期待確認；缺關鍵項就紅）
  const all = read('ISSUES.md');
  const rows = all.split('\n').filter((l) => /^- \[.\] /.test(l));
  // T-040 D9／D20：放寬成「T-039 條目仍在、而且都要含關鍵項」，T-040 條目可並存；其他條目仍不准（強度不降）
  assert.ok(rows.some((l) => l.includes('T-039')), 'ISSUES.md 的 T-039 條目仍在');
  // T-041 D6／AC10.1：再放寬成 T-039、T-040、T-041 三者之一（T-039 關鍵項檢查照舊，只在 T-039 條目內驗證）
  // T-042 S9／AC12.1：再放寬成也接受 T-042（依據 T-042；其他斷言不變）
  assert.ok(rows.every((l) => l.includes('T-039') || l.includes('T-040') || l.includes('T-041') || l.includes('T-042')), 'ISSUES.md 只放 T-039、T-040、T-041 與 T-042 條目');
  // 關鍵項只在 T-039 條目內驗證（T-040 條目也提到 D21 等編號，不能替 T-039 湊數）
  const s39 = all.search(/^- \[.\] T-039 /m);
  assert.ok(s39 >= 0, 'T-039 條目的起始列存在');
  const rest39 = all.slice(s39), e39 = rest39.slice(1).search(/\n- \[.\] /);
  const issues = e39 < 0 ? rest39 : rest39.slice(0, e39 + 1);
  const asks = issues.split('\n').filter((l) => /^ {4}\d+\. /.test(l));
  assert.ok(asks.length >= 5, `待確認至少五筆（目前 ${asks.length}）`);
  assert.deepEqual(missingKeys(issues), [], 'ISSUES.md 含 D21、D18、devCost 查證、口徑、AC4.6');
  assert.ok(issues.includes('假設與待確認') && issues.includes('T-039_回顧.md'), 'ISSUES.md 引用 spec 待確認段與回顧');
  // 失敗檢查點：缺 D21 → 檢查函式回報 D21
  assert.deepEqual(missingKeys(issues.replaceAll('D21', 'D__')), ['D21']);
  // main 線 devCost 的查證結果要寫出結論，不只是提到
  assert.match(issues, /run\.devCost[^\n]*(保留|不保留)/, '寫了 devCost 保留與否的查證結果');

  // 回顧（本機沒有就略過，例如 CI）
  if (exists(RETRO_MD)) {
    const ask = section(read(RETRO_MD), '[^\\n]*待確認');
    assert.deepEqual(missingKeys(ask), [], '回顧待確認段含同樣五筆');
    assert.ok(ask.includes('ISSUES.md'), '回顧待確認段引用 ISSUES.md');
  }
  // spec（本機才有）：待確認段引用 ISSUES.md；不做段每一項註明留給誰
  if (exists(SPEC_MD)) {
    const spec = read(SPEC_MD);
    assert.ok(section(spec, '假設與待確認').includes('ISSUES.md'), 'spec 待確認段引用 ISSUES.md');
    const notDo = section(spec, '不做什麼');
    for (const k of NOT_DO) {
      const line = notDo.split('\n').find((l) => l.startsWith('- ') && new RegExp(k + '(?!\\d)').test(l));
      assert.ok(line, `不做段含 ${k}`);
      assert.match(line, /留給：/, `不做段的 ${k} 註明留給誰`);
    }
  }
});

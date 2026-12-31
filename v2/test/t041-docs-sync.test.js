// node --test v2/test/t041-docs-sync.test.js — T-041 S9：README、docs/AI、sidebar 宣告、features.md 與分層登記同步（AC9.1）。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, loadDecls, renderFeatures } from '../../tools/features.mjs';
import { LAYERS } from '../../tools/test-layers.mjs';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const NEW_FILES = ['v2/web/js/home-map.js', 'v2/web/js/status-map.js', 'v2/web/js/ui/home.js', 'v2/web/js/ui/worktasks.js', 'v2/web/js/ui/tasktab.js', 'v2/web/js/ui/statuscard.js'];
const NEW_TESTS = ['home-map', 'home-ui', 'worktasks', 'task-entry', 'task-view', 'status-map', 'status-card', 't041-docs-sync'].map((n) => `v2/test/${n}.test.js`);

test('AC9.1 README 說明工作區首頁、任務視圖、狀態元件，六名詞照舊', () => {
  const r = read('README.md');
  for (const k of ['工作區首頁', '任務視圖', '狀態元件']) assert.ok(r.includes(k), `README 有 ${k}`);
  for (const n of ['工作區（專案）', '對話', '任務', '需求流程', '文件', '動作']) assert.ok(r.includes(n), `名詞 ${n}`);
  assert.ok(r.includes('脈絡（狀態／任務／文件）'), '脈絡那一行照舊');
});

test('AC9.1 sidebar.md 的 emptyRecent 位置與 INDEX.md 的說法', () => {
  const s = read('docs/AI/sidebar.md');
  assert.ok(!s.includes('emptyRecent`，`app.js`'), '失敗檢查點：不再寫 emptyRecent，app.js');
  assert.ok(s.includes('emptyRecent') && s.includes('sidebar-map.js') && s.includes('ui/home.js'));
  assert.ok(s.includes('CC-92'), '保留 CC-92');
  assert.ok(!read('docs/AI/INDEX.md').includes('資訊欄'), '失敗檢查點：INDEX.md 不寫資訊欄');
  // 手寫檔不出現「資訊欄」「對話資訊」（features.md 由工具產生，不在範圍）
  for (const f of fs.readdirSync(path.join(REPO, 'docs/AI')).filter((x) => x.endsWith('.md') && x !== 'features.md')) {
    const t = read(`docs/AI/${f}`);
    assert.ok(!t.includes('資訊欄') && !t.includes('對話資訊'), `${f} 不含資訊欄／對話資訊`);
  }
});

test('AC9.1 sidebar.module.json 登記新檔與新測試，features.md 等於工具輸出', () => {
  const m = JSON.parse(read('v2/modules/sidebar.module.json'));
  for (const f of NEW_FILES) assert.ok(m.files.includes(f), `files 含 ${f}`);
  for (const t of NEW_TESTS) assert.ok(m.tests.includes(t), `tests 含 ${t}`);
  for (const f of m.files) assert.ok(fs.existsSync(path.join(REPO, f)), `${f} 存在`);
  assert.ok(m.invariants.join('').includes('CC-92'));
  assert.equal(read('docs/AI/features.md'), renderFeatures(loadDecls()).replace(/\r\n/g, '\n'), 'features.md 與工具輸出一致');
  // 邊界：handoff 維持 1.6.0（plugin.json 描述的「資訊欄接續卡片」是留給 T-042 的已知落差）
  assert.equal(JSON.parse(read('features/handoff/plugin.json')).version, '1.6.0');
});

test('AC9.1 新測試登記在 test-layers 與 list-sets', () => {
  const sets = JSON.parse(read('v2/test/fixtures/t037/list-sets.json'));
  const flat = JSON.stringify(sets);
  for (const t of NEW_TESTS) {
    assert.ok(LAYERS[t], `${t} 登記在 test-layers`);
    assert.ok(flat.includes(`"${t}"`), `${t} 在 list-sets`);
  }
});

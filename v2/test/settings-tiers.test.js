// T-038 S12（O-15 R9）：設定 → 插件頁內建分頁改成核心／建議／選用三區。
// AC9.3：tierGroups 對空清單、未知 tier 的處理；核心區的 CORE_FEATURES 不依賴 registry。
// AC9.2：三區截圖的拍照清單（桌面 1280x800、手機 390x844）存在且量得到三區；圖本身只留本機（T-006）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeManifest } from '../../tools/shot-lib.mjs';
import { tierGroups } from '../web/js/registry-map.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SETTINGS = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/settings.js'), 'utf8');
const EMPTY = { core: [], recommended: [], optional: [] };

test('AC9.1 插件頁三區分組與舊說明移除', () => {
  const dirs = fs.readdirSync(path.join(REPO, 'features')).filter((d) => fs.existsSync(path.join(REPO, 'features', d, 'plugin.json')));
  const list = dirs.map((d) => { const m = JSON.parse(fs.readFileSync(path.join(REPO, 'features', d, 'plugin.json'), 'utf8')); return { id: m.id, tier: m.tier }; });
  assert.equal(list.length, 12);
  const g = tierGroups(list);
  assert.deepEqual([g.core.length, g.recommended.length, g.optional.length], [0, 10, 2]);
  assert.deepEqual(g.optional.map((p) => p.id).sort(), ['quota', 'remote']);
  assert.deepEqual(g.recommended.map((p) => p.id), list.filter((p) => p.tier === 'recommended').map((p) => p.id), '順序照輸入清單');
  const withCore = list.concat([{ id: 'fake-core', tier: 'core' }]);
  const g2 = tierGroups(withCore);
  assert.deepEqual(g2.core, [withCore[12]], '回的是原項目');
  // settings.js 原始碼斷言
  for (const t of ["h('h3', '核心')", '建議（', '選用（', '預設關閉', "dataset: { tier: 'core' }"]) assert.ok(SETTINGS.includes(t), t);
  assert.match(SETTINGS, /h\('details\.plug-zone', \{ dataset: \{ tier: 'optional' \} \}/, '選用區是預設收合的 details（沒有 open）');
  assert.match(SETTINGS, /h\('details\.plug-more'/, '功能清單與 Claude 端安裝列包在 details');
  assert.match(SETTINGS, /p\.tier === 'core' \}\), ' 啟用'/, '核心級開關 disabled');
  assert.match(SETTINGS, /CORE_FEATURES\.map\(/);
  assert.ok(!SETTINGS.includes('這是全新安裝：沒開過的插件預設關閉'), 'pluginBase 說明已移除');
  assert.ok(!SETTINGS.includes('從舊版升級：沒開過的插件預設啟用'));
  for (const t of ["p.id === 'remote' && peersData()", 'WIZ_TEXT.remoteToggle', 'needsAgentText(S.agents, p, S.settings)', 'const packCardEl =', "['builtin',", "['user',", "['ext',", "['discover',"]) assert.ok(SETTINGS.includes(t), t);
});

test('AC9.3 tierGroups 對空清單與未知 tier 的處理', () => {
  assert.deepEqual(tierGroups(null), EMPTY);
  assert.deepEqual(tierGroups(undefined), EMPTY);
  assert.deepEqual(tierGroups([]), EMPTY);
  const g = tierGroups([{ id: 'a', tier: 'core' }, { id: 'b', tier: 'recommended' }, { id: 'c', tier: 'optional' }, { id: 'd', tier: '???' }, { id: 'e' }]);
  assert.deepEqual(g.core.map((p) => p.id), ['a']);
  assert.deepEqual(g.recommended.map((p) => p.id), ['b']);
  assert.deepEqual(g.optional.map((p) => p.id), ['c', 'd', 'e'], '未知 tier 落在 optional');
  assert.notEqual(tierGroups([]).core, tierGroups([]).core, '每次回傳新陣列');
  // 原始碼斷言：CORE_FEATURES 的渲染不依賴 registry／tierGroups 的結果，pluginBase 說明已拿掉
  const line = SETTINGS.split('\n').find((l) => l.includes('CORE_FEATURES.map('));
  assert.ok(line, 'CORE_FEATURES 有渲染');
  assert.ok(!/tierGroups|groups\.|registry/.test(line), 'CORE_FEATURES 那一行不碰 tierGroups／registry');
  assert.ok(!/r\.base/.test(SETTINGS), '插件頁不再顯示 pluginBase 說明');
  assert.match(SETTINGS, /tierGroups\(builtin\)/);
});

test('AC9.2 插件頁三區截圖（桌面與手機）', async (t) => {
  assert.match(SETTINGS, /dataset: \{ tier: 'core' \}/);
  assert.match(SETTINGS, /dataset: \{ tier: 'recommended' \}/);
  assert.match(SETTINGS, /dataset: \{ tier: 'optional' \}/);
  const dir = path.join(REPO, 'docs/specs/T-038_evidence');
  for (const [f, size, name] of [['plugins-desktop.shot.json', '1280x800', 'plugins-desktop'], ['plugins-mobile.shot.json', '390x844', 'plugins-mobile']]) {
    await t.test(name, (st) => {
      const p = path.join(dir, f);
      if (!fs.existsSync(p)) return st.skip(`缺 ${f}：證據只留本機，CI 沒有`);
      const m = JSON.parse(fs.readFileSync(p, 'utf8'));
      assert.equal(m.size, size);
      const { plan, errors } = normalizeManifest(m, dir);
      assert.ok(plan, (errors || []).join('；'));
      const sels = JSON.stringify(m.shots.find((s) => s.name === name).expect);
      for (const z of ['core', 'recommended', 'optional']) assert.ok(sels.includes(z), `${name} 量測 ${z} 區`);
    });
  }
});

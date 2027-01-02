// T-038 S9（O-15／R7）：migrateTiers 純函式與 settings 登記 pluginsTiered。純邏輯，不起 server、不碰真資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CC_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-tiermig-'));
const { migrateTiers, LEGACY_DEFAULT_ON } = await import('../core/plugin-tier.js');
const { normalizeSettings, applySettingsPatch, writeTierMigration } = await import('../core/settings.js');

const manifests = [
  { id: 'devflow', tier: 'recommended' }, { id: 'feedback', tier: 'recommended' }, { id: 'notes', tier: 'recommended' },
  { id: 'quota', tier: 'optional' }, { id: 'remote', tier: 'optional' }, { id: 'basic', tier: 'core' },
];

test('AC7.1 migrateTiers 純函式凍結舊規則有效值且可重複執行', () => {
  assert.deepEqual([...LEGACY_DEFAULT_ON], ['feedback']);
  const run = (s) => {
    const snap = structuredClone(s);
    const a = migrateTiers(s, { manifests }), b = migrateTiers(s, { manifests });
    assert.deepEqual(a, b);
    assert.deepEqual(s, snap, '輸入不被修改');
    return a;
  };
  // (a) full：quota／remote 寫 false，其餘沒值的 true；布林原樣；非布林取代；core 與使用者包照抄
  const a = run({ pluginBase: 'full', plugins: { devflow: false, notes: 'x', basic: false, mine: true, remote: 'yes' } });
  assert.deepEqual(a, { plugins: { devflow: false, feedback: true, notes: true, quota: false, remote: false, basic: false, mine: true }, pluginsTiered: true });
  // (a2) quota 明確 true 保留
  assert.equal(run({ pluginBase: 'full', plugins: { quota: true } }).plugins.quota, true);
  // (b) minimal：只有明確 true 的是 true，feedback 也是 false
  const b = run({ pluginBase: 'minimal', plugins: { notes: true, mine: false } });
  assert.deepEqual(b, { plugins: { devflow: false, feedback: false, notes: true, quota: false, remote: false, mine: false }, pluginsTiered: true });
  // (c) 全新安裝：pluginBase null 或未設
  assert.deepEqual(run({ pluginBase: null, plugins: { devflow: false } }), { pluginsTiered: true, pluginBase: 'full' });
  assert.deepEqual(run({ plugins: { devflow: false } }), { pluginsTiered: true, pluginBase: 'full' });
  assert.deepEqual(run({}), { pluginsTiered: true, pluginBase: 'full' });
  // (d) 已遷移
  assert.equal(run({ pluginsTiered: true, pluginBase: 'full', plugins: {} }), null);
  assert.equal(run({ pluginsTiered: true }), null);
  // 沒有 import
  const src = fs.readFileSync(new URL('../core/plugin-tier.js', import.meta.url), 'utf8');
  assert.ok(!/^\s*import\s|\bimport\s*\(|\brequire\s*\(/m.test(src));
});

test('AC7.1 settings 只收布林的 pluginsTiered，HTTP 補丁不能寫', () => {
  assert.equal(normalizeSettings({ pluginsTiered: true }).pluginsTiered, true);
  assert.equal(normalizeSettings({ pluginsTiered: 'yes' }).pluginsTiered, undefined);
  const d = normalizeSettings({ pluginsTiered: true });
  applySettingsPatch(d, { pluginsTiered: false });
  assert.equal(d.pluginsTiered, true);
  const e = normalizeSettings({});
  applySettingsPatch(e, { pluginsTiered: true });
  assert.equal(e.pluginsTiered, undefined);
  assert.equal(typeof writeTierMigration, 'function');
});

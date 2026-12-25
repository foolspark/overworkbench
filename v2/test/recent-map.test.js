// T-008 R3：最近專案 chips 的前端純邏輯（web/js/recent-map.js）——排序與新表單預設專案
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chipOrder, defaultProject } from '../web/js/recent-map.js';

test('AC3.5 新表單預設帶第一個釘選的專案，沒有釘選時帶最近第一筆', () => {
  assert.equal(defaultProject({ pinnedProjects: ['C:\\P1', 'C:\\P2'], recentProjects: ['C:\\A'] }), 'C:\\P1');
  assert.equal(defaultProject({ pinnedProjects: [], recentProjects: ['C:\\A', 'C:\\B'] }), 'C:\\A'); // B11
  assert.equal(defaultProject({ pinnedProjects: [], recentProjects: [] }), '');
  assert.equal(defaultProject({ recentProjects: ['C:\\A'] }), 'C:\\A', '舊檔沒有 pinnedProjects');
  assert.equal(defaultProject(null), '');
});

test('AC3.8 chip 排序不分大小寫去重且釘選優先', () => {
  assert.deepEqual(chipOrder({ pinnedProjects: ['C:\\Proj\\X'], recentProjects: ['c:\\proj\\x\\', 'C:\\Y'] }),
    [{ dir: 'C:\\Proj\\X', pinned: true }, { dir: 'C:\\Y', pinned: false }]);
  assert.deepEqual(chipOrder({}), []);
});

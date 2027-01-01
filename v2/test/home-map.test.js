// 首頁純邏輯（web/js/home-map.js）：工作區選擇、清單拆分、進行中 spec、區塊與盤點狀態（T-041 S1）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickWorkspace, splitRecent, activeSpecs, sectionState, triageState, LIMITS } from '../web/js/home-map.js';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'js', 'home-map.js');

test('AC2.1 home-map 工作區選擇、清單拆分、進行中 spec 與盤點狀態定義', () => {
  // LIMITS
  assert.deepEqual(LIMITS, { triage: 3, spec: 3, issues: 8 });

  // pickWorkspace：依序取第一個非空字串
  const convs = [{ cwd: 'C:\\c' }];
  const recent = [{ conv: { cwd: 'C:\\r' } }];
  assert.equal(pickWorkspace({ selected: 'S', activeCwd: 'A', recent, convs }), 'S');
  assert.equal(pickWorkspace({ selected: '', activeCwd: 'A', recent, convs }), 'A');
  assert.equal(pickWorkspace({ selected: undefined, activeCwd: '', recent, convs }), 'C:\\r');
  assert.equal(pickWorkspace({ recent: [], convs }), 'C:\\c');
  assert.equal(pickWorkspace({ recent: [{ conv: {} }], convs }), 'C:\\c');
  // 邊界：四個來源全空
  assert.equal(pickWorkspace({ selected: undefined, activeCwd: '', recent: [], convs: [] }), null);
  assert.equal(pickWorkspace({}), null);
  assert.equal(pickWorkspace(), null);
  assert.equal(pickWorkspace({ selected: '', activeCwd: '', recent: [{ conv: { cwd: '' } }], convs: [{ cwd: '' }] }), null);

  // splitRecent
  const r6 = [1, 2, 3, 4, 5, 6].map((n) => ({ id: n }));
  const sp = splitRecent(r6);
  assert.equal(sp.last, r6[0]);
  assert.deepEqual(sp.rest, r6.slice(1, 5));
  assert.ok(!sp.rest.includes(sp.last));
  assert.deepEqual(splitRecent([]), { last: null, rest: [] });
  assert.deepEqual(splitRecent(undefined), { last: null, rest: [] });
  assert.deepEqual(splitRecent([r6[0]]), { last: r6[0], rest: [] });

  // activeSpecs
  const run = (id, status, issueStatus, dev, project) => ({ id, status, issueStatus, dev, project });
  const runs = [
    run('a', 'running', null, null, 'C:\\A\\b\\'),
    run('b', 'waiting', null, null, 'c:/a/b'),
    run('c', 'done', 'doing', '2026-12-01', 'C:/A/B'),
    run('d', 'done', 'wait', '2026-12-01', 'c:\\a\\b'),
    run('e', 'done', 'doing', '', 'c:/a/b'), // dev 空：不算
    run('f', 'done', 'done', 'x', 'c:/a/b'),
    run('g', 'running', null, null, 'c:/other'),
    run('h', 'failed', 'doing', 'x', 'c:/a/b'),
  ];
  assert.deepEqual(activeSpecs(runs, 'c:/a/b').map((x) => x.id), ['a', 'b', 'c']); // 上限 3、順序同輸入
  assert.deepEqual(activeSpecs(runs.slice(3), 'c:/a/b').map((x) => x.id), ['d']);
  assert.equal(activeSpecs([run('x', 'running', null, null, 'C:\\A\\b\\')], 'c:/a/b').length, 1);
  assert.deepEqual(activeSpecs(undefined, 'c:/a/b'), []);
  assert.deepEqual(activeSpecs(null, 'c:/a/b'), []);
  assert.deepEqual(activeSpecs(runs, ''), []);

  // sectionState
  assert.equal(sectionState({ loaded: false, items: [] }), 'loading');
  assert.equal(sectionState({ loaded: false, error: true }), 'loading');
  assert.equal(sectionState({ loaded: true, error: true, pending: true, items: [] }), 'hidden');
  assert.equal(sectionState({ loaded: true, pending: true, items: [] }), 'pending');
  assert.equal(sectionState({ loaded: true, items: [] }), 'empty');
  assert.equal(sectionState({ loaded: true, items: [1] }), 'ready');

  // triageState
  const at = '2026-12-01T00:00:00Z';
  assert.equal(triageState({ loaded: false }), 'loading');
  assert.equal(triageState({ loaded: true, error: true, at, status: 'done', items: [1] }), 'hidden');
  assert.equal(triageState({ loaded: true, pending: true, at: null, items: [] }), 'pending');
  assert.equal(triageState({ loaded: true, at: null, items: [] }), 'none');
  assert.equal(triageState({ loaded: true, at, status: 'done', items: [] }), 'hidden');
  assert.equal(triageState({ loaded: true, at, status: 'failed', items: [{ title: 'x' }] }), 'hidden');
  assert.equal(triageState({ loaded: true, at, status: 'done', items: [{ title: 'x' }] }), 'ready');

  // 原始碼：零 import、不碰 DOM
  const src = fs.readFileSync(file, 'utf8');
  assert.ok(!/\bimport\b/.test(src));
  assert.ok(!/\bdocument\b/.test(src));
  assert.ok(!/\bwindow\b/.test(src));
});

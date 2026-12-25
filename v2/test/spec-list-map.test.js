// Spec 側欄紀錄的純邏輯（T-004）：依專案分組、開發狀態
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projKey, groupRuns, devStatus, limitRuns, runCategory, filterRuns, countRuns } from '../web/js/spec-list-map.js';

const run = (id, project, status = 'done') => ({ id, project, status, createdAt: id });

test('AC1.1 groupRuns 依正規化 key 分組，name 取最新一筆的資料夾名', () => {
  const runs = [run('3', 'C:\\Work\\ProjA'), run('2', 'D:\\B\\ProjB'), run('1', 'c:/work/proja/')];
  const g = groupRuns(runs);
  assert.equal(g.length, 2);
  for (const x of g) assert.deepEqual(Object.keys(x).filter((k) => ['key', 'name', 'project', 'runs'].includes(k)).sort(), ['key', 'name', 'project', 'runs']);
  assert.equal(g[0].key, projKey('C:\\Work\\ProjA'));
  assert.equal(g[0].key, 'c:\\work\\proja');
  assert.equal(g[0].project, 'C:\\Work\\ProjA');
  assert.equal(g[0].name, 'ProjA');
  assert.deepEqual(g[0].runs.map((r) => r.id), ['3', '1']);
  assert.equal(g[1].name, 'ProjB');
  assert.deepEqual(g[1].runs.map((r) => r.id), ['2']);
});

test('AC1.2 projKey 不看平台一律正規化，大小寫和斜線不同仍同組', () => {
  assert.equal(projKey('C:\\X\\proj'), 'c:\\x\\proj');
  assert.equal(projKey('c:/x/proj/'), 'c:\\x\\proj');
  const g = groupRuns([run('2', 'C:\\X\\proj'), run('1', 'c:/x/proj/')]);
  assert.equal(g.length, 1);
  assert.equal(g[0].runs.length, 2);
});

test('AC1.3 groupRuns 標出有 waiting 的組', () => {
  const g = groupRuns([run('3', 'C:\\A', 'done'), run('2', 'C:\\B', 'waiting'), run('1', 'C:\\A', 'done')]);
  assert.equal(g.find((x) => x.name === 'B').waiting, true);
  assert.equal(g.find((x) => x.name === 'A').waiting, false);
});

test('AC1.5 groupRuns 空清單回傳空陣列', () => {
  assert.deepEqual(groupRuns([]), []);
});

test('AC3.3 devStatus 依 ISSUES 狀態對應五種標籤與顏色', () => {
  assert.deepEqual(['todo', 'doing', 'wait', 'done', 'cancel'].map((issueStatus) => devStatus({ status: 'done', dev: null, issueStatus })),
    [['', '待開發'], ['run', '開發中'], ['warn', '開發待確認'], ['ok', '已完成'], ['err', '已取消']]);
});

test('AC3.4 devStatus 在 [ ] 或沒有那一行時看 run.dev', () => {
  const dev = '2026-11-20T01:00:00.000Z';
  assert.deepEqual(devStatus({ status: 'done', dev, issueStatus: 'todo' }), ['run', '開發中']);
  assert.deepEqual(devStatus({ status: 'done', dev, issueStatus: null }), ['run', '開發中']);
  assert.deepEqual(devStatus({ status: 'done', dev, issueStatus: 'done' }), ['ok', '已完成']);
});

test('AC3.5 devStatus 非 done 回 null、沒有任何紀錄時是待開發', () => {
  assert.deepEqual(devStatus({ status: 'done', dev: null, issueStatus: null }), ['', '待開發']);
  for (const status of ['running', 'waiting', 'error', 'cancelled']) assert.equal(devStatus({ status, dev: null, issueStatus: 'doing' }), null, status);
});

// T-008 R1：組內「更多」，規則照對話列表 limited()（PREVIEW=3、超過 4 筆才折、目前開啟的照樣顯示）
const six = () => ['6', '5', '4', '3', '2', '1'].map((id) => run(id, 'C:\\A'));
const ids = (a) => a.map((r) => r.id);

test('AC1.1 組內超過上限只顯示最新 3 筆並回報隱藏數', () => {
  const r = limitRuns(six(), { open: false, curId: null });
  assert.deepEqual(ids(r.shown), ['6', '5', '4']);
  assert.equal(r.hidden, 3);
  assert.equal(r.toggle, '更多（3）');
});

test('AC1.2 四筆不折疊、五筆折成更多（2）', () => {
  const four = limitRuns(six().slice(0, 4), { open: false });
  assert.deepEqual(ids(four.shown), ['6', '5', '4', '3']);
  assert.equal(four.hidden, 0);
  assert.equal(four.toggle, null);
  const five = limitRuns(six().slice(0, 5), { open: false });
  assert.equal(five.shown.length, 3);
  assert.equal(five.hidden, 2);
  assert.equal(five.toggle, '更多（2）');
});

test('AC1.3 目前開啟的紀錄排在後面也照樣顯示', () => {
  const r = limitRuns(six(), { open: false, curId: '1' });
  assert.deepEqual(ids(r.shown), ['6', '5', '4', '1']);
  assert.equal(r.hidden, 2);
  assert.equal(r.toggle, '更多（2）');
  assert.deepEqual(ids(limitRuns(six(), { open: false, curId: null }).shown), ['6', '5', '4']);
});

test('AC1.4 展開顯示全部且可收回', () => {
  const o = limitRuns(six(), { open: true });
  assert.deepEqual(ids(o.shown), ['6', '5', '4', '3', '2', '1']);
  assert.equal(o.hidden, 0);
  assert.equal(o.toggle, '收合');
  const c = limitRuns(six(), { open: false });
  assert.equal(c.shown.length, 3);
  assert.equal(c.toggle, '更多（3）');
});

test('側欄篩選：狀態分類、關鍵字、各分類筆數', () => {
  const rs = [
    { id: 'a', ticketId: 'T-014', title: 'repo 公開前隱私清查', project: 'C:/W/bench', status: 'waiting' },
    { id: 'b', ticketId: 'T-013', title: '匯出報表', project: 'C:/W/bench', status: 'running' },
    { id: 'c', ticketId: 'T-012', title: '改名', project: 'C:/W/other', status: 'done' },
    { id: 'd', ticketId: 'T-011', title: '插件', project: 'C:/W/bench', status: 'done', dev: '2026-11-01' },
    { id: 'e', ticketId: 'T-010', title: '版號', project: 'C:/W/bench', status: 'done', issueStatus: 'done' },
    { id: 'f', ticketId: 'T-009', title: '取消的', project: 'C:/W/bench', status: 'cancelled' },
    { id: 'g', ticketId: 'T-008', title: '開發取消', project: 'C:/W/bench', status: 'done', issueStatus: 'cancel' },
  ];
  assert.deepEqual(rs.map(runCategory), ['active', 'active', 'todo', 'dev', 'done', 'other', 'other']);
  const ids = (o) => filterRuns(rs, o).map((r) => r.id).join('');
  assert.equal(ids({}), 'abcdefg');
  assert.equal(ids({ cat: 'active' }), 'ab', '產生中含等你回覆');
  assert.equal(ids({ cat: 'other' }), 'fg');
  assert.equal(ids({ q: 't-01' }), 'abcde', '編號不分大小寫');
  assert.equal(ids({ q: 'other' }), 'c', '比對專案資料夾');
  assert.equal(ids({ q: 'bench 匯出' }), 'b', '每個字都要中');
  assert.equal(ids({ cat: 'done', q: '匯出' }), '', '分類和關鍵字同時套用');
  assert.deepEqual(countRuns(rs), { all: 7, active: 2, todo: 1, dev: 1, done: 1, other: 2 });
});

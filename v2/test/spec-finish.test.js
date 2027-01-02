// node --test v2/test/spec-finish.test.js — T-029 R8：finish-cli 收尾機械檢查（core/spec/finish-cli.js）。
// 全在拋棄式 git repo 跑，內容全是假的；不碰真 repo。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'finish-cli.js');
const ID = 'T-9';
const EV = `docs/specs/${ID}_evidence`;
const SPEC = `docs/specs/${ID}_x.md`;

const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  [`GIT_CONFIG_KEY_${n}`]: 'commit.gpgsign', [`GIT_CONFIG_VALUE_${n}`]: 'false', GIT_CONFIG_COUNT: String(n + 1),
});

const specMd = (base, where) => `# 假需求\n\n- 凍結：2026-01-01｜基準 commit：\`${base}\`｜模式：關鍵題才停\n\n## 影響地圖\n| 需求 | 碰到的地方 | 與舊行為的接觸面 | 風險 | 證據／信心 |\n|---|---|---|---|---|\n| R1 | ${where} | x | 低 | 讀到 |\n\n## 任務切片\n- **S1** 假 → AC1.1\n`;

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-finish-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

// 拋棄式 repo：base 一筆 commit，之後寫 spec md；commit(msg, date) 可指定 commit 時間
const mk = (name, where) => {
  const proj = path.join(tmp, name);
  fs.mkdirSync(proj, { recursive: true });
  const put = (rel, s) => { const f = path.join(proj, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  const git = (env, ...a) => execFileSync('git', ['-C', proj, '-c', 'core.quotePath=false', ...a], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
  put('base.txt', 'b\n');
  git({}, 'init', '-q'); git({}, 'config', 'core.autocrlf', 'false'); git({}, 'add', '-A'); git({}, 'commit', '-q', '-m', 'base');
  const base = git({}, 'rev-parse', '--short', 'HEAD');
  put(SPEC, specMd(base, where));
  const commit = (msg, date) => {
    const env = date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {};
    git(env, 'add', '-A'); git(env, 'commit', '-q', '-m', msg);
  };
  const slice = (acs) => put(`${EV}/slices/S1.json`, JSON.stringify({ slice: 'S1', status: 'done', acs }));
  const meta = (rel, time) => put(`${EV}/${rel}.meta.json`, JSON.stringify({ phase: 'x', time }));
  const run = () => spawnSync(process.execPath, [CLI, path.join(proj, SPEC)], { cwd: proj, encoding: 'utf8', env: process.env });
  const lines = (s) => s.split(/\r?\n/).filter(Boolean);
  return { proj, put, git, commit, slice, meta, run, lines };
};

test('AC8.1 finish 紅燈早於綠燈且範圍內時通過', () => {
  const r = mk('r81', 'src/');
  r.put(`${EV}/S1_red.txt`, 'red'); r.put(`${EV}/S1_green.txt`, 'green');
  r.meta('S1_red.txt', '2026-01-01T00:00:00.000Z'); r.meta('S1_green.txt', '2026-01-01T00:05:00.000Z');
  r.slice([{ id: 'AC1.1', verdict: 'pass', mode: 'auto', evidence: 'S1_green.txt', red: 'S1_red.txt', green: 'S1_green.txt' }]);
  r.put('src/a.js', 'a\n');
  r.put(`${EV}/fulltest-compare.json`, JSON.stringify({ added: [], existing: ['t/x › 舊壞的'], fixed: [] }));
  r.commit('做 a [T-9 AC1.1]');
  const res = r.run();
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(r.lines(res.stdout), ['通過']);
});

test('AC8.2 finish 列出先後顛倒、缺綠燈與範圍外檔', () => {
  const r = mk('r82', 'src/');
  r.put(`${EV}/S1_red.txt`, 'red'); r.put(`${EV}/S1_green.txt`, 'green'); r.put(`${EV}/S1_only_red.txt`, 'r'); r.put(`${EV}/S1_ev.txt`, 'e');
  r.meta('S1_red.txt', '2026-01-01T00:10:00.000Z'); r.meta('S1_green.txt', '2026-01-01T00:05:00.000Z');
  r.slice([
    { id: 'AC1.2', verdict: 'pass', mode: 'auto', evidence: 'S1_green.txt', red: 'S1_red.txt', green: 'S1_green.txt' },
    { id: 'AC1.3', verdict: 'pass', mode: 'auto', red: 'S1_only_red.txt' },
    { id: 'AC1.4', verdict: 'pass', mode: 'manual', evidence: 'S1_ev.txt' },
  ]);
  r.put('src/z.js', 'z\n'); // 影響地圖是 src/，所以這裡把影響地圖改成別處
  r.put(SPEC, specMd(r.git({}, 'rev-parse', '--short', 'HEAD'), 'lib/'));
  r.commit('做 z [T-9 AC1.1]');
  const res = r.run();
  assert.equal(res.status, 1, res.stderr + res.stdout);
  const ls = r.lines(res.stdout);
  assert.ok(ls.includes('AC1.2：紅燈晚於綠燈'), res.stdout);
  assert.ok(ls.includes('AC1.3：缺綠燈'), res.stdout);
  assert.ok(ls.includes('src/z.js：範圍外'), res.stdout);
  assert.ok(!ls.some((l) => l.startsWith('AC1.4')), res.stdout);
  assert.ok(!ls.some((l) => l.startsWith('docs/specs/T-9_')), res.stdout);
  assert.ok(!ls.includes('通過'), res.stdout);
});

test('AC8.3 finish 退回 git 時間、同筆 commit 無法判定、meta 與中文檔名算範圍內', () => {
  const r = mk('r83', 'Assets/X.prefab, v2/core/spec/');
  r.slice([
    { id: 'AC2.1', verdict: 'pass', mode: 'auto', evidence: 'S1_a_green.txt', red: 'S1_a_red.txt', green: 'S1_a_green.txt' },
    { id: 'AC2.2', verdict: 'pass', mode: 'auto', evidence: 'S1_b_green.txt', red: 'S1_b_red.txt', green: 'S1_b_green.txt' },
  ]);
  r.put(`${EV}/S1_a_red.txt`, 'r'); r.commit('紅 [T-9 AC2.1]', '2020-01-01T00:00:00Z');
  r.put(`${EV}/S1_a_green.txt`, 'g'); r.commit('綠 [T-9 AC2.1]', '2020-01-02T00:00:00Z');
  r.put(`${EV}/S1_b_red.txt`, 'r'); r.put(`${EV}/S1_b_green.txt`, 'g');
  r.put('Assets/X.prefab', 'p\n'); r.put('Assets/X.prefab.meta', 'm\n'); r.put('v2/core/spec/說明.md', '說明\n');
  r.commit('同筆 [T-9 AC2.2]', '2020-01-03T00:00:00Z');
  const res = r.run();
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const ls = r.lines(res.stdout);
  for (const p of ['AC2.1', 'Assets/X.prefab.meta', 'v2/core/spec/說明.md']) assert.ok(!ls.some((l) => l.startsWith(p)), res.stdout);
  assert.ok(ls.includes('AC2.2：無法判定'), res.stdout);
  assert.ok(ls.includes('通過'), res.stdout);
});

// CC-120：收尾的完整測試比對（baseline-cli --compare 寫的 fulltest-compare.json）有新增失敗就不通過；沒比對列無法判定
test('CC-120 finish 完整測試比對有新增失敗時不通過，沒有比對結果列無法判定', () => {
  const r = mk('r120', 'src/');
  r.put('src/a.js', 'a\n');
  r.commit('做 a [T-9 AC1.1]');
  let res = r.run();
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.ok(r.lines(res.stdout).includes('完整測試：沒有比對基準線（baseline-cli --compare）'), res.stdout);
  r.put(`${EV}/fulltest-compare.json`, JSON.stringify({ added: ['t/b.test.js › 新壞的'], existing: [], fixed: [] }));
  res = r.run();
  assert.equal(res.status, 1, res.stderr + res.stdout);
  const ls = r.lines(res.stdout);
  assert.ok(ls.includes('完整測試：新增失敗 1 條（t/b.test.js › 新壞的）'), res.stdout);
  assert.ok(!ls.includes('通過'), res.stdout);
});

// S15：守護型測試（evidence-cli --guard）豁免紅燈，綠燈照舊
test('AC6.2 finish-cli 對通過的守護型測試豁免紅燈檢查', () => {
  const guardMeta = (r, rel, over = {}) => r.put(`${EV}/${rel}.meta.json`, JSON.stringify({ phase: 'guard', kind: 'guard', reason: '守的是既有排序', time: '2026-01-01T00:00:00.000Z', exitCode: 0, tests: 2, pass: 2, fail: 0, ok: true, ...over }));
  const build = (name, acs, setup) => {
    const r = mk(name, 'src/');
    r.put(`${EV}/S1_red.txt`, 'red'); r.put(`${EV}/S1_green.txt`, 'green'); r.put(`${EV}/S1_guard.txt`, 'guard');
    r.meta('S1_red.txt', '2026-01-01T00:00:00.000Z'); r.meta('S1_green.txt', '2026-01-01T00:05:00.000Z');
    setup?.(r);
    r.slice(acs);
    r.put(`${EV}/fulltest-compare.json`, JSON.stringify({ added: [], existing: [], fixed: [] }));
    r.put('src/a.js', 'a\n');
    r.commit('做 a [T-9 AC1.1]');
    return r;
  };
  const normal = { id: 'AC1.2', verdict: 'pass', mode: 'auto', red: 'S1_red.txt', green: 'S1_green.txt' };
  // 正向：有通過的 guard 加綠燈、沒有紅燈；其他 AC 照常
  let r = build('r621', [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', guard: 'S1_guard.txt', green: 'S1_green.txt' }, normal], (x) => guardMeta(x, 'S1_guard.txt'));
  let res = r.run();
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(r.lines(res.stdout), ['通過']);
  // 沒有 guard、也沒有紅燈：仍列入 bad
  r = build('r622', [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', green: 'S1_green.txt' }]);
  res = r.run();
  assert.equal(res.status, 1); assert.ok(r.lines(res.stdout).includes('AC1.1：缺紅燈'), res.stdout);
  // guard 記成未通過：列入 bad
  r = build('r623', [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', guard: 'S1_guard.txt', green: 'S1_green.txt' }], (x) => guardMeta(x, 'S1_guard.txt', { exitCode: 1, pass: 1, fail: 1, ok: false }));
  res = r.run();
  assert.equal(res.status, 1); assert.ok(r.lines(res.stdout).some((l) => l.startsWith('AC1.1：') && l.includes('守護型')), res.stdout);
  // 結束碼 0、失敗數 0，但 evidence-cli 最終判定不通過（例如測試數 0、uloop 認不得）：列入 bad
  r = build('r626', [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', guard: 'S1_guard.txt', green: 'S1_green.txt' }], (x) => guardMeta(x, 'S1_guard.txt', { tests: 0, pass: 0, ok: false }));
  res = r.run();
  assert.equal(res.status, 1); assert.ok(r.lines(res.stdout).some((l) => l.startsWith('AC1.1：') && l.includes('守護型')), res.stdout);
  // 舊旁檔沒有 ok 欄位（沒有最終判定）：不豁免
  r = build('r627', [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', guard: 'S1_guard.txt', green: 'S1_green.txt' }], (x) => guardMeta(x, 'S1_guard.txt', { ok: undefined, tests: null, pass: null, fail: null }));
  res = r.run();
  assert.equal(res.status, 1); assert.ok(r.lines(res.stdout).some((l) => l.startsWith('AC1.1：') && l.includes('守護型')), res.stdout);
  // 有通過的 guard 但沒有綠燈：列入 bad
  r = build('r624', [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', guard: 'S1_guard.txt' }], (x) => guardMeta(x, 'S1_guard.txt'));
  res = r.run();
  assert.equal(res.status, 1); assert.ok(r.lines(res.stdout).includes('AC1.1：缺綠燈'), res.stdout);
  // 旁檔不是 guard 類別：不豁免
  r = build('r625', [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', guard: 'S1_green.txt', green: 'S1_green.txt' }]);
  res = r.run();
  assert.equal(res.status, 1); assert.ok(r.lines(res.stdout).some((l) => l.startsWith('AC1.1：')), res.stdout);
});

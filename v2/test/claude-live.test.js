// #143：claude 的 ~/.claude/sessions/<pid>.json（無官方文件的內部檔）→ 分頁的即時狀態。
// parseLive 是純函式；createLiveWatch 注入 read／stat／watch／時鐘，不碰真的 ~/.claude。
// 同目錄的 <pid>.<hash>.key 是機密：任何情況都不可讀（守在 watch 內部，不靠注入的 read）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseLive, createLiveWatch } from '../core/agents/claude/live.js';

const FIX = fileURLToPath(new URL('./fixtures/live/', import.meta.url));
const fx = (n) => fs.readFileSync(path.join(FIX, `${n}.json`), 'utf8');
const PID = 4242;
const STARTED = 1796604369926; // fixtures 的 startedAt
const TRACK = { startedAt: STARTED - 500 }; // 工作台 spawn 的時間：比 claude 自己記的早一點

// ── parseLive ────────────────────────────────────────────────────────────────

test('parseLive：idle／busy／waiting 照原值，只挑白名單欄位', () => {
  assert.deepEqual(parseLive(fx('idle'), { pid: PID, ...TRACK }), {
    pid: PID, sessionId: '0b7c3a52-1f7e-4c51-9d0e-6a2f1e9c4d11', cwd: '/tmp/cc-live-fixture/專案 A',
    startedAt: STARTED, name: 'live-fixture-1', nameSource: 'derived', status: 'idle', raw: 'idle',
  });
  const busy = parseLive(fx('busy'), { pid: PID, ...TRACK });
  assert.equal(busy.status, 'busy');
  assert.equal(busy.name, '整理 issue');
  assert.equal(busy.nameSource, 'user');
  assert.equal(parseLive(fx('waiting'), { pid: PID, ...TRACK }).status, 'waiting');
  // 不外流的欄位（路徑、socket、版本、時間戳）
  for (const k of ['messagingSocketPath', 'version', 'updatedAt', 'statusUpdatedAt', 'procStart', 'kind']) assert.ok(!(k in busy), k);
});

test('parseLive：白名單外的 status（shell）→ status:null，raw 保留原字串', () => {
  const v = parseLive(fx('shell'), { pid: PID, ...TRACK });
  assert.equal(v.status, null);
  assert.equal(v.raw, 'shell');
  // 非字串的 status 也一樣，raw 不收非字串
  const odd = parseLive(JSON.stringify({ pid: PID, startedAt: STARTED, status: 3 }), { pid: PID, ...TRACK });
  assert.equal(odd.status, null);
  assert.equal(odd.raw, null);
  // nameSource 也只收白名單
  const ns = parseLive(JSON.stringify({ pid: PID, startedAt: STARTED, status: 'idle', name: 7, nameSource: 'robot' }), { pid: PID, ...TRACK });
  assert.equal(ns.name, null);
  assert.equal(ns.nameSource, null);
});

test('parseLive：pid 不符、缺 pid → null（不是這個行程的檔）', () => {
  assert.equal(parseLive(fx('pid-mismatch'), { pid: PID, ...TRACK }), null);
  assert.equal(parseLive(JSON.stringify({ startedAt: STARTED, status: 'idle' }), { pid: PID, ...TRACK }), null);
  assert.equal(parseLive(JSON.stringify({ pid: String(PID), startedAt: STARTED, status: 'idle' }), { pid: PID, ...TRACK }), null);
});

test('parseLive：startedAt 比追蹤的早超過 10 秒（pid 重用、殘留檔）→ null；晚於追蹤值是正常的', () => {
  assert.equal(parseLive(fx('stale'), { pid: PID, ...TRACK }), null);
  assert.ok(parseLive(fx('idle'), { pid: PID, startedAt: STARTED + 9999 }));
  assert.equal(parseLive(fx('idle'), { pid: PID, startedAt: STARTED + 10001 }), null);
  assert.ok(parseLive(fx('idle'), { pid: PID, startedAt: STARTED - 3600e3 })); // claude 晚很久才寫檔也照收
  // 追蹤時給了 startedAt、檔裡沒有可比的值 → 無法確認是同一個行程 → null
  assert.equal(parseLive(JSON.stringify({ pid: PID, status: 'idle' }), { pid: PID, ...TRACK }), null);
  // 追蹤時沒給 startedAt → 不比
  assert.ok(parseLive(JSON.stringify({ pid: PID, status: 'idle' }), { pid: PID }));
});

test('parseLive：沒給合法的追蹤 pid → null（不能拿檔裡缺 pid 的內容蒙混過關）', () => {
  assert.equal(parseLive(JSON.stringify({ status: 'idle' })), null);
  assert.equal(parseLive(JSON.stringify({ status: 'idle' }), {}), null);
  assert.equal(parseLive(JSON.stringify({ pid: 0, status: 'idle' }), { pid: 0 }), null);
});

test('parseLive：解析不了（寫到一半）→ undefined（呼叫端沿用上一次）；不是物件 → null', () => {
  assert.equal(parseLive(fx('truncated'), { pid: PID, ...TRACK }), undefined);
  assert.equal(parseLive('', { pid: PID, ...TRACK }), undefined);
  assert.equal(parseLive('null', { pid: PID, ...TRACK }), null);
  assert.equal(parseLive('[1,2]', { pid: PID, ...TRACK }), null);
  assert.equal(parseLive('"idle"', { pid: PID, ...TRACK }), null);
});

// ── createLiveWatch（注入假 fs／watch／時鐘）──────────────────────────────────

const DIR = path.join(os.tmpdir(), 'cc-live-fake-sessions');
const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });

/** 假的 sessions 目錄：files＝檔名 → 內容；記下每次 read／stat 的路徑。read 可改成手動放行（測並發）。 */
function fakeFs(files = {}) {
  const f = { files: { ...files }, reads: [], stats: [], gate: null, mtime: 1 };
  const meta = {};
  f.put = (name, text) => { f.files[name] = text; meta[name] = { mtimeMs: ++f.mtime, size: text.length }; };
  for (const [n, t] of Object.entries(files)) f.put(n, t);
  f.del = (name) => { delete f.files[name]; delete meta[name]; };
  f.read = async (p) => {
    f.reads.push(p);
    if (f.gate) await f.gate(p);
    const n = path.basename(p);
    if (f.files[n] instanceof Error) throw f.files[n];
    if (!(n in f.files)) throw enoent(p);
    return f.files[n];
  };
  f.stat = async (p) => {
    f.stats.push(p);
    const n = path.basename(p);
    if (!(n in f.files)) throw enoent(p);
    return { ...meta[n] };
  };
  return f;
}

/** 假的 fs.watch：記下監看的目錄，fire(name) 觸發；可設定成同步拋錯（目錄不存在）。 */
function fakeWatch() {
  const w = { calls: 0, throwNext: 0, live: null };
  w.watch = (dir, cb) => {
    w.calls++;
    if (w.throwNext > 0) { w.throwNext--; throw enoent(dir); }
    const em = new EventEmitter();
    em.dir = dir; em.cb = cb; em.closed = false; em.unrefd = false;
    em.unref = () => { em.unrefd = true; return em; };
    em.close = () => { em.closed = true; if (w.live === em) w.live = null; };
    w.live = em;
    return em;
  };
  w.fire = (name, ev = 'change') => w.live?.cb(ev, name);
  return w;
}

/** 假時鐘：只記一個 interval，tick() 手動跑一次。 */
function fakeTimers() {
  const t = { fn: null, ms: null, unref: false, cleared: 0 };
  t.setInterval = (fn, ms) => { t.fn = fn; t.ms = ms; return { unref() { t.unref = true; } }; };
  t.clearInterval = () => { t.fn = null; t.cleared++; };
  t.tick = () => t.fn?.();
  return t;
}

const settle = () => new Promise((r) => setImmediate(r));
async function until(cond, what) {
  const end = Date.now() + 5000; // 以時間為限：真 fs 在慢的 CI 上，轉固定圈數會等不到
  while (Date.now() < end) { if (cond()) return; await settle(); }
  assert.fail(`等不到：${what}`);
}

function setup(files = {}, opts = {}) {
  const f = fakeFs(files), w = fakeWatch(), t = fakeTimers(), changes = [];
  const lw = createLiveWatch({
    dir: DIR, read: f.read, stat: f.stat, watch: w.watch, timers: t, pollMs: 2000,
    onChange: (pid, v) => changes.push([pid, v]), ...opts,
  });
  return { f, w, t, lw, changes };
}

test('watch：track 當下就讀一次；get 回目前的值；只在真的變了才 onChange', async () => {
  const { f, w, lw, changes } = setup({ [`${PID}.json`]: fx('idle') });
  lw.start();
  lw.track(PID, TRACK);
  await until(() => lw.get(PID), 'track 後讀到 idle');
  assert.equal(lw.get(PID).status, 'idle');
  assert.equal(changes.length, 1);
  assert.equal(w.live.dir, DIR);

  // 同樣的內容只是 updatedAt 變了 → 不發
  f.put(`${PID}.json`, JSON.stringify({ ...JSON.parse(fx('idle')), updatedAt: 1796604999999 }));
  w.fire(`${PID}.json`);
  await settle(); await settle();
  assert.equal(changes.length, 1);

  f.put(`${PID}.json`, fx('busy'));
  w.fire(`${PID}.json`);
  await until(() => lw.get(PID)?.status === 'busy', 'busy');
  assert.equal(changes.length, 2);
  assert.deepEqual(changes[1], [PID, lw.get(PID)]);
  assert.ok(Object.isFrozen(lw.get(PID)));
  lw.stop();
});

test('refresh：不等 watch 事件／輪詢，當場重讀並回傳最新值（relay 寫入前用）；沒追蹤或沒 start 回 null', async () => {
  const { f, lw } = setup({ [`${PID}.json`]: fx('busy') });
  assert.equal(await lw.refresh(PID), null, '沒 start 不讀');
  lw.start();
  assert.equal(await lw.refresh(PID), null, '沒追蹤不讀');
  lw.track(PID, TRACK);
  await until(() => lw.get(PID)?.status === 'busy', 'busy');
  f.put(`${PID}.json`, fx('waiting')); // 沒有 watch 事件、也沒輪詢
  assert.equal((await lw.refresh(PID)).status, 'waiting');
  assert.equal(lw.get(PID).status, 'waiting');
  lw.stop();
});

// 較舊的讀檔 A 還沒回、refresh 開的讀檔 B 先回：不能一直 await 已完成的 B（微任務空轉，計時器與 I/O 全卡死）。
// 卡死時連本行程的計時器都跑不了，所以放子行程跑、靠 spawnSync 的逾時判定
test('refresh：較舊的讀檔還在途、最新一次先讀完時照樣返回，事件迴圈不被卡住', () => {
  const src = `
    import { createLiveWatch } from ${JSON.stringify(new URL('../core/agents/claude/live.js', import.meta.url).href)};
    const text = ${JSON.stringify(fx('waiting'))};
    let n = 0;
    const lw = createLiveWatch({
      dir: ${JSON.stringify(DIR)},
      read: async () => text,
      stat: async () => { if (n++ === 0) await new Promise((r) => setTimeout(r, 30)); return { mtimeMs: 1, size: text.length }; },
      watch: () => ({ close() {}, on() {} }),
      timers: { setInterval: () => null, clearInterval() {} },
    });
    lw.start();
    lw.track(${PID}, { startedAt: ${STARTED - 500} }); // 讀檔 A：延後 30ms
    let ticked = false;
    setTimeout(() => { ticked = true; }, 5);
    const v = await lw.refresh(${PID}); // 讀檔 B：立即
    await new Promise((r) => setTimeout(r, 50));
    process.stdout.write(JSON.stringify({ status: v?.status, ticked }));
    lw.stop();
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { encoding: 'utf8', timeout: 3000 });
  assert.equal(r.error?.code, undefined, 'refresh 卡住（子行程逾時）');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { status: 'waiting', ticked: true });
});

test('watch：沒追蹤的 pid 回 null；untrack 後 get 回 null、不再讀', async () => {
  const { f, w, lw } = setup({ [`${PID}.json`]: fx('idle'), '777.json': fx('idle') });
  lw.start();
  assert.equal(lw.get(PID), null);
  w.fire('777.json'); // 沒追蹤：不讀
  await settle();
  assert.deepEqual(f.reads, []);
  lw.track(PID, TRACK);
  await until(() => lw.get(PID), 'idle');
  lw.untrack(PID);
  assert.equal(lw.get(PID), null);
  const n = f.reads.length;
  w.fire(`${PID}.json`);
  await settle();
  assert.equal(f.reads.length, n);
  lw.stop();
});

test('watch：絕不讀 <pid>.<hash>.key——目錄裡只有 .key、watch 對它發事件、輪詢，都不碰', async () => {
  const KEY = `${PID}.9f2c4e.key`;
  const { f, w, t, lw } = setup({ [KEY]: 'NOT-A-REAL-SECRET' });
  lw.start();
  lw.track(PID, TRACK);
  w.fire(KEY);
  w.fire(`${PID}.json.key`);
  w.fire(null); // 有些平台不給檔名 → 重讀所有追蹤中的
  await t.tick();
  await settle(); await settle();
  assert.equal(lw.get(PID), null);
  const touched = [...f.reads, ...f.stats];
  assert.ok(touched.length > 0, '應該有嘗試讀 <pid>.json');
  for (const p of touched) {
    assert.equal(path.dirname(p), DIR);
    assert.match(path.basename(p), /^\d+\.json$/, p);
  }
  lw.stop();
});

test('watch：解析失敗沿用上一次的值；檔案消失 → null；其他讀檔錯誤（EBUSY）沿用', async () => {
  const { f, w, lw, changes } = setup({ [`${PID}.json`]: fx('busy') });
  lw.start();
  lw.track(PID, TRACK);
  await until(() => lw.get(PID)?.status === 'busy', 'busy');

  f.put(`${PID}.json`, fx('truncated'));
  w.fire(`${PID}.json`);
  await settle(); await settle();
  assert.equal(lw.get(PID).status, 'busy');

  f.files[`${PID}.json`] = Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
  w.fire(`${PID}.json`);
  await settle(); await settle();
  assert.equal(lw.get(PID).status, 'busy');
  assert.equal(changes.length, 1);

  f.del(`${PID}.json`);
  w.fire(`${PID}.json`, 'rename');
  await until(() => lw.get(PID) === null, '檔案消失 → null');
  assert.deepEqual(changes.at(-1), [PID, null]);
  lw.stop();
});

test('watch：pid 不符、startedAt 太舊 → null', async () => {
  const { f, w, lw } = setup({ [`${PID}.json`]: fx('pid-mismatch') });
  lw.start();
  lw.track(PID, TRACK);
  await until(() => f.reads.length, '讀過');
  await settle();
  assert.equal(lw.get(PID), null);
  f.put(`${PID}.json`, fx('stale'));
  w.fire(`${PID}.json`);
  await settle(); await settle();
  assert.equal(lw.get(PID), null);
  f.put(`${PID}.json`, fx('waiting'));
  w.fire(`${PID}.json`);
  await until(() => lw.get(PID)?.status === 'waiting', 'waiting');
  lw.stop();
});

test('watch：後發先至的讀檔不蓋掉較新的結果；untrack／stop 之後回來的結果丟掉', async () => {
  const { f, w, lw, changes } = setup({ [`${PID}.json`]: fx('idle') });
  const pending = [];
  f.gate = () => new Promise((r) => pending.push(r));
  lw.start();
  lw.track(PID, TRACK); // read #1（內容 idle）
  await until(() => pending.length === 1, 'read #1 發出');
  f.put(`${PID}.json`, fx('busy'));
  w.fire(`${PID}.json`); // read #2（內容 busy）
  await until(() => pending.length === 2, 'read #2 發出');
  // read #1 拿到的是當時的內容：模擬它讀到 idle 但晚回來
  const idleText = fx('idle');
  f.gate = null;
  pending[1](); // #2 先回來
  await until(() => lw.get(PID)?.status === 'busy', 'busy');
  f.put(`${PID}.json`, idleText); // #1 若被採用就會變回 idle
  pending[0]();
  await settle(); await settle();
  assert.equal(lw.get(PID).status, 'busy');

  // untrack 期間在途的讀檔
  f.gate = () => new Promise((r) => pending.push(r));
  w.fire(`${PID}.json`);
  await until(() => pending.length === 3, 'read #3 發出');
  lw.untrack(PID);
  pending[2]();
  await settle(); await settle();
  assert.equal(lw.get(PID), null);

  // 重新 track（pid 重用、新的 startedAt），stop 期間在途的讀檔
  lw.track(PID, { startedAt: STARTED - 100 });
  await until(() => pending.length === 4, 'read #4 發出');
  const before = changes.length;
  lw.stop();
  pending[3]();
  await settle(); await settle();
  assert.equal(lw.get(PID), null);
  assert.equal(changes.length, before);
});

test('watch：輪詢約 2 秒，stat 變了才重讀；檔案不見 → null；timer unref、stop 清掉', async () => {
  const { f, w, t, lw } = setup({ [`${PID}.json`]: fx('idle') });
  lw.start();
  assert.equal(t.ms, 2000);
  assert.ok(t.unref, 'interval 要 unref，否則行程不結束');
  assert.ok(lw && w.live?.unrefd, 'fs.watch 的 watcher 也要 unref');
  lw.track(PID, TRACK);
  await until(() => lw.get(PID), 'idle');
  const n = f.reads.length;
  await t.tick(); await settle();
  assert.equal(f.reads.length, n, 'stat 沒變不重讀');
  f.put(`${PID}.json`, fx('waiting')); // 不 fire：只有輪詢看得到
  await t.tick();
  await until(() => lw.get(PID)?.status === 'waiting', '輪詢看到 waiting');
  f.del(`${PID}.json`);
  await t.tick();
  await until(() => lw.get(PID) === null, '輪詢看到檔案消失');
  lw.stop();
  assert.equal(t.fn, null);
});

test('watch：目錄不存在（fs.watch 同步拋錯）不崩、輪詢接手並重試；watcher 的 error 不崩、之後重建', async () => {
  const { f, w, t, lw } = setup({});
  w.throwNext = 1;
  assert.doesNotThrow(() => lw.start());
  assert.equal(w.live, null);
  lw.track(PID, TRACK);
  await settle(); await settle(); // track 的那次讀完（讀到不存在）；進行中的讀檔會讓輪詢跳過這一輪
  f.put(`${PID}.json`, fx('busy'));
  await t.tick();
  await until(() => lw.get(PID)?.status === 'busy', '輪詢讀到');
  assert.ok(w.live, '下一次輪詢重試 watch');
  assert.equal(w.calls, 2);

  const old = w.live;
  assert.doesNotThrow(() => old.emit('error', Object.assign(new Error('EPERM'), { code: 'EPERM' })));
  assert.ok(old.closed, 'error 後關掉');
  await t.tick();
  assert.ok(w.live && w.live !== old, '輪詢重建 watcher');
  lw.stop();
  assert.equal(w.live, null);
});

test('watch：建立與 track 都不碰檔案，start 之前不讀不監看；不在 import 時存取', async () => {
  const { f, w, t, lw } = setup({ [`${PID}.json`]: fx('idle') });
  lw.track(PID, TRACK);
  await settle();
  assert.deepEqual([f.reads, f.stats, w.calls, t.fn], [[], [], 0, null]);
  lw.start();
  await until(() => lw.get(PID), 'start 後讀到');
  lw.start(); // 重複 start 不重複監看
  assert.equal(w.calls, 1);
  lw.stop();
  lw.stop();
});

test('watch：重新 track 同一個 pid、stop 時，原本有值就發 onChange(null)，訂閱端與 get 一致', async () => {
  const { f, w, lw, changes } = setup({ [`${PID}.json`]: fx('busy') });
  lw.start();
  lw.track(PID, TRACK);
  await until(() => lw.get(PID)?.status === 'busy', 'busy');
  // pid 重用：新的 startedAt 比舊檔晚很多 → 舊檔過期
  lw.track(PID, { startedAt: STARTED + 60_000 });
  await settle(); await settle();
  assert.equal(lw.get(PID), null);
  assert.deepEqual(changes.map(([, v]) => v?.status ?? null), ['busy', null]);

  lw.track(PID, TRACK);
  await until(() => lw.get(PID)?.status === 'busy', 'busy again');
  lw.stop();
  assert.equal(lw.get(PID), null);
  assert.deepEqual(changes.map(([, v]) => v?.status ?? null), ['busy', null, 'busy', null]);
  // 停止期間 claude /exit 刪了檔，再 start：維持 null、不重發
  f.del(`${PID}.json`);
  lw.start();
  await settle(); await settle();
  assert.equal(changes.length, 4);
  assert.ok(w.live);
  lw.stop();
});

test('watch：輪詢不會讓進行中的讀檔作廢（同 size、同 mtime 的改寫也不漏）', async () => {
  const { f, w, t, lw } = setup({ [`${PID}.json`]: fx('idle') });
  lw.start();
  lw.track(PID, TRACK);
  await until(() => lw.get(PID)?.status === 'idle', 'idle');
  // idle → busy，mtime 解析度粗：stat 看起來一樣
  const sameSize = fx('idle').replace('"status":"idle"', '"status":"busy"');
  assert.equal(sameSize.length, fx('idle').length);
  f.files[`${PID}.json`] = sameSize;
  const pending = [];
  f.gate = () => new Promise((r) => pending.push(r));
  w.fire(`${PID}.json`); // 強制讀
  await until(() => pending.length === 1, '強制讀發出');
  await t.tick(); // 輪詢剛好在這時跑
  f.gate = null;
  pending[0]();
  await until(() => lw.get(PID)?.status === 'busy', '強制讀的結果被採用');
  lw.stop();
});

test('watch：track 只收正整數 pid', () => {
  const { lw } = setup({});
  for (const bad of [0, -1, 1.5, '4242', NaN, null, undefined, '../x']) assert.throws(() => lw.track(bad, TRACK), /pid/);
});

test('watch：預設用真的 fs 讀 <dir>/<pid>.json（拋棄式目錄）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-live-'));
  fs.writeFileSync(path.join(dir, `${PID}.json`), fx('waiting'));
  fs.writeFileSync(path.join(dir, `${PID}.abcd1234.key`), 'NOT-A-REAL-SECRET');
  const t = fakeTimers();
  // 記下預設 read／stat 碰過的路徑（不改行為）：.key 一次都不能出現
  const touched = [], orig = { readFile: fs.promises.readFile, stat: fs.promises.stat };
  fs.promises.readFile = (p, ...a) => { touched.push(String(p)); return orig.readFile.call(fs.promises, p, ...a); };
  fs.promises.stat = (p, ...a) => { touched.push(String(p)); return orig.stat.call(fs.promises, p, ...a); };
  try {
    const lw = createLiveWatch({ dir, timers: t, onChange: () => {} });
    lw.start();
    lw.track(PID, TRACK);
    await until(() => { t.tick(); return lw.get(PID)?.status === 'waiting'; }, '真 fs 讀到 waiting'); // 假計時器：第一次讀檔暫時失敗時要靠輪詢重讀
    fs.writeFileSync(path.join(dir, `${PID}.abcd1234.key`), 'NOT-A-REAL-SECRET-2'); // 觸發真的 fs.watch 事件
    await t.tick();
    await new Promise((r) => setTimeout(r, 50));
    lw.stop();
  } finally { Object.assign(fs.promises, orig); }
  assert.ok(touched.length > 0);
  for (const p of touched) assert.equal(p, path.join(dir, `${PID}.json`));
  // 目錄不存在：不建立
  const none = path.join(dir, 'nope');
  const lw2 = createLiveWatch({ dir: none, timers: fakeTimers() });
  assert.doesNotThrow(() => lw2.start());
  lw2.track(PID, TRACK);
  await settle(); await settle();
  assert.equal(lw2.get(PID), null);
  assert.ok(!fs.existsSync(none));
  lw2.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('adapter：claude 的 home.sessions＝<CC_HOME>/sessions，live 成員給 parse 與 watch（預設目錄＝home.sessions）', async () => {
  process.env.CC_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-live-home-')); // 載入 registry 前換成拋棄式的家
  process.env.CC_NO_UPDATE_CHECK = '1'; process.env.CC_NO_FIRST_RUN = '1'; process.env.CC_NO_SHELL_PATH = '1';
  delete process.env.CLAUDE_CONFIG_DIR;
  const agents = await import('../core/agents/index.js');
  const P = await import('../core/paths.js');
  const c = agents.get('claude');
  assert.equal(c.home.sessions, path.join(P.CLAUDE_HOME, 'sessions'));
  assert.equal(c.live.parse, parseLive);
  assert.equal(typeof c.live.watch, 'function');
  assert.ok(Object.isFrozen(c.live));
  const f = fakeFs({ [`${PID}.json`]: fx('idle') }), w = fakeWatch();
  const lw = c.live.watch({ read: f.read, stat: f.stat, watch: w.watch, timers: fakeTimers() });
  lw.start(); lw.track(PID, TRACK);
  await until(() => lw.get(PID), 'idle');
  assert.equal(w.live.dir, c.home.sessions);
  assert.equal(path.dirname(f.reads[0]), c.home.sessions);
  lw.stop();
  for (const a of agents.list()) if (!['claude', 'codex'].includes(a.id)) assert.equal(a.live, undefined, a.id);
});

// 切換電腦後對方離線（#70）：顯示中的遠端畫面存活偵測（electron/peer-watch.js 純邏輯）＋ main.js 的接線守門
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPeerWatch, PEER_WATCH } from '../../electron/peer-watch.js';

// Windows 的 git 可能取出成 CRLF，接線比對的 regex 寫的是 \n
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const A = 'https://a.tail1234.ts.net:8443';
const B = 'https://b.tail1234.ts.net:8443';
const flush = () => new Promise((r) => setImmediate(r));

// 手動推進的計時器：advance(ms) 依序執行到期的回呼，每執行一個就讓 promise 跑完
function fakeTimers() {
  let now = 0, seq = 0;
  const q = new Map();
  return {
    timers: {
      setTimeout: (fn, ms) => { const id = ++seq; q.set(id, { fn, at: now + (ms || 0) }); return id; },
      clearTimeout: (id) => { q.delete(id); },
    },
    async advance(ms) {
      const end = now + ms;
      await flush();
      for (;;) {
        let next = null;
        for (const [id, t] of q) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        q.delete(next[0]); now = next[1].at; next[1].fn();
        await flush();
      }
      now = end;
    },
    pending: () => q.size,
  };
}

// probe 的行為由 script 決定：'ok'｜'fail'｜'hang'；記下每次呼叫
function setup(script = () => 'ok', opt = {}) {
  const ft = fakeTimers();
  const calls = [], downs = [];
  const probe = (own, signal) => {
    const how = script(own, calls.length);
    calls.push({ own, signal });
    if (how === 'ok') return Promise.resolve(true);
    if (how === 'fail') return Promise.reject(new Error('ECONNREFUSED'));
    return new Promise(() => {}); // hang：完全不理 signal
  };
  const w = createPeerWatch({ probe, onDown: (own) => downs.push(own), intervalMs: 1000, timeoutMs: 400, failLimit: 2, timers: ft.timers, ...opt });
  return { w, ft, calls, downs };
}

test('預設值：每 5 秒探一次、4 秒逾時、連續 2 次失敗才算離線', () => {
  assert.deepEqual({ ...PEER_WATCH }, { intervalMs: 5000, timeoutMs: 4000, failLimit: 2 });
  assert.ok(PEER_WATCH.timeoutMs < PEER_WATCH.intervalMs, '逾時要短於間隔，探測不會疊在一起');
});

test('連得上：切過去立刻探一次，之後每個間隔探一次，從不判離線', async () => {
  const { w, ft, calls, downs } = setup();
  w.watch(A);
  await ft.advance(0);
  assert.equal(calls.length, 1, '切過去馬上探（已建好的畫面重新顯示時，對方可能早就離線了）');
  await ft.advance(3000);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c.own === A));
  assert.deepEqual(downs, []);
  assert.equal(w.target, A);
});

test('連不上：連續失敗達上限 → onDown 一次、停止探測', async () => {
  const { w, ft, calls, downs } = setup(() => 'fail');
  w.watch(A);
  await ft.advance(0);
  assert.deepEqual(downs, [], '一次失敗不算');
  await ft.advance(1000);
  assert.deepEqual(downs, [A]);
  assert.equal(w.target, null);
  await ft.advance(5000);
  assert.equal(calls.length, 2, '判離線後不再探');
  assert.equal(ft.pending(), 0);
});

test('探測卡住（對方關機，封包石沉大海）：逾時算失敗，並中止那次請求', async () => {
  const { w, ft, calls, downs } = setup(() => 'hang');
  w.watch(A);
  await ft.advance(400);
  assert.equal(calls[0].signal.aborted, true, '逾時要 abort');
  assert.deepEqual(downs, []);
  await ft.advance(1400);
  assert.deepEqual(downs, [A]);
});

test('偶發一次失敗後又連上：失敗次數歸零，不判離線', async () => {
  const seq = ['fail', 'ok', 'fail', 'ok', 'fail'];
  const { w, ft, downs } = setup((_o, i) => seq[i] || 'ok');
  w.watch(A);
  await ft.advance(6000);
  assert.deepEqual(downs, []);
});

test('回本機（watch(null)）：進行中的探測結果作廢，不再探', async () => {
  const { w, ft, calls, downs } = setup((_o, i) => (i === 0 ? 'fail' : 'hang'));
  w.watch(A);
  await ft.advance(1000); // 第 2 次探測卡住中
  assert.equal(calls.length, 2);
  w.watch(null);
  await ft.advance(5000);
  assert.deepEqual(downs, [], '已不在那台電腦上，不能再把使用者踢回本機');
  assert.equal(calls.length, 2);
  assert.equal(ft.pending(), 0);
});

test('換到另一台：失敗次數不跨電腦累計，舊的探測結果作廢', async () => {
  const { w, ft, calls, downs } = setup((own) => (own === A ? 'fail' : 'ok'));
  w.watch(A);
  await ft.advance(0);
  w.watch(B);
  await ft.advance(3000);
  assert.deepEqual(downs, []);
  assert.equal(w.target, B);
  assert.ok(calls.slice(1).every((c) => c.own === B));
});

test('同一台重複 watch：不重設計時、不多探', async () => {
  const { w, ft, calls } = setup();
  w.watch(A);
  await ft.advance(500);
  w.watch(A);
  await ft.advance(0);
  assert.equal(calls.length, 1);
  await ft.advance(500);
  assert.equal(calls.length, 2, '照原本的節奏');
});

test('reset（系統從睡眠醒來）：失敗次數歸零、作廢進行中的探測，隔一個間隔再探', async () => {
  const { w, ft, calls, downs } = setup((_o, i) => (i < 2 ? 'fail' : 'ok'));
  w.watch(A);
  await ft.advance(0); // 失敗 1
  w.reset();
  await ft.advance(999);
  assert.equal(calls.length, 1, 'reset 後先等一個間隔（網路還沒接回來）');
  await ft.advance(1); // 失敗 1（重新計）
  assert.deepEqual(downs, []);
  await ft.advance(1000); // 成功
  assert.deepEqual(downs, []);
  w.watch(null); w.reset();
  assert.equal(ft.pending(), 0, '沒在看任何電腦時 reset 不排探測');
});

test('重新顯示藏著的畫面（recheck）：還沒探到活著前一次失敗就收；探到活著之後照常要連續失敗', async () => {
  let { w, ft, downs } = setup(() => 'hang');
  w.watch(A, { recheck: true });
  await ft.advance(400);
  assert.deepEqual(downs, [A], '藏著時可能早就關機：不要讓使用者再卡兩輪');
  const seq = ['ok', 'fail', 'ok'];
  ({ w, ft, downs } = setup((_o, i) => seq[i] || 'ok'));
  w.watch(A, { recheck: true });
  await ft.advance(3000);
  assert.deepEqual(downs, [], '確認活著後的偶發失敗不算');
  ({ w, ft, downs } = setup(() => 'fail'));
  w.watch(A);
  await ft.advance(0);
  assert.deepEqual(downs, [], '新建的畫面不套用（第一次探測跟載入搶頻寬）');
});

test('stop 拆下來單獨呼叫也有效', async () => {
  const { w, ft, calls } = setup();
  const { stop } = w;
  w.watch(A);
  await ft.advance(0);
  stop();
  await ft.advance(5000);
  assert.equal(calls.length, 1);
  assert.equal(w.target, null);
});

test('onDown 只在這個 watch 自己判定時呼叫一次；拋錯的 probe 當失敗', async () => {
  const { w, ft, downs } = setup(null, { probe: () => { throw new Error('sync'); } });
  w.watch(A);
  await ft.advance(2000);
  assert.deepEqual(downs, [A]);
});

test('main.js 接線：每個視窗一個 watch、切換與回本機都告訴它、離線收掉那層並說明、醒來 reset', () => {
  const src = read('../../electron/main.js');
  // 只在該函式本體裡找（到下一個頂層的 }），不會被檔案後面的同字串騙過
  const body = (name) => { const m = new RegExp(`\\nfunction ${name}\\([^]*?\\n}\\n`).exec(src); assert.ok(m, name); return m[0]; };
  assert.match(src, /from '\.\/peer-watch\.js'/);
  assert.match(body('showPeer'), /ctx\.watch\.watch\(own, \{ recheck \}\)/, 'showPeer 要開始看那台（已建好的畫面 recheck）');
  assert.match(body('showPeer'), /const recheck = !!p;/);
  assert.match(body('showHome'), /ctx\.watch\.watch\(null\)/, 'showHome 要停');
  assert.match(body('createWindow'), /ctx\.watch = createPeerWatch\(\{[^\n]*onDown:[^\n]*dropPeer\(ctx/, '每個視窗一個；判離線 → dropPeer（收掉那層、回本機、toast）');
  assert.match(body('createWindow'), /on\('closed'[^]*?ctx\.watch\.stop\(\)/, '視窗關掉要停');
  assert.match(src, /powerMonitor\.on\('resume'/, '睡眠醒來要 reset，免得一醒來就被踢回本機');
  assert.match(src, /REMOTE_PARTITION\)\s*\.fetch\([^\n]*credentials: 'include'/, '探測走遠端畫面同一個 session、帶裝置 cookie');
  assert.match(src, /r\.status < 502 \|\| r\.status > 504/, 'serve 還在但工作台沒了（502～504）算離線');
});

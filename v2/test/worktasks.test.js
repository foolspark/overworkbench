// ui/worktasks.js 資料層（T-041 S2）：假 api、假 bus、假 plug 的沙盒，不碰 DOM、不連伺服器。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'js', 'ui', 'worktasks.js');
const SRC = fs.readFileSync(file, 'utf8');

const dirKey = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** 把 worktasks.js 的 import 換成注入的假模組、export 去掉，放進沙盒執行 */
function load({ gates = { 'handoff.triage-btn': true, 'spec.spec-btn': true } } = {}) {
  const gets = [], emits = [], timers = [], handlers = new Map();
  const pending = []; // 每個 GET 的 { url, resolve, reject }
  const api = { get: (url) => { gets.push(url); return new Promise((resolve, reject) => pending.push({ url, resolve, reject })); } };
  const bus = {
    on: (t, fn) => { (handlers.get(t) || handlers.set(t, []).get(t)).push(fn); return () => {}; },
    emit: (t, d) => { if (t === 'worktasks') emits.push(d); },
  };
  const plug = { on: (k) => !!gates[k] };
  const mods = { '../api.js': { api, bus }, '../store.js': { plug, dirKey } };
  const body = SRC
    .replace(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';?/gm, (_m, names, from) => `const {${names}} = __m['${from}'];`)
    .replace(/^export\s+(async\s+function|function|const|let)/gm, '$1');
  const names = [...SRC.matchAll(/^export\s+(?:async\s+function|function|const|let)\s+(\w+)/gm)].map((m) => m[1]);
  const fn = new Function('__m', 'setInterval', 'setTimeout', `${body}\nreturn { ${names.join(', ')} };`);
  const rec = (n) => (...a) => { timers.push(n); return 0; };
  const w = fn(mods, rec('setInterval'), rec('setTimeout'));
  const fire = (t, d) => { for (const f of handlers.get(t) || []) f(d); };
  const answer = async (url, value) => { const p = pending.find((x) => x.url.startsWith(url) && !x.done); p.done = true; p.resolve(value); await new Promise((r) => setImmediate(r)); };
  const answerAt = async (url, value, which) => {
    const open = pending.filter((x) => x.url.startsWith(url) && !x.done);
    const p = which === 'last' ? open[open.length - 1] : open[0];
    p.done = true; p.resolve(value); await new Promise((r) => setImmediate(r));
  };
  const fail = async (url) => { const p = pending.find((x) => x.url.startsWith(url) && !x.done); p.done = true; p.reject(new Error('net')); await new Promise((r) => setImmediate(r)); };
  const count = (pre) => gets.filter((u) => u.startsWith(pre)).length;
  return { w, gets, emits, timers, gates, fire, answer, answerAt, fail, count, handlers };
}

const TRI = '/api/issues/triage?dir=';
const SPEC = '/api/spec/runs?drift=0';
const okTriage = (job = null, status = 'ok') => ({ ok: true, file: 'f.json', result: { at: '2026-12-31T00:00:00Z', ai: { status, order: ['A', 'B'] } }, compare: null, job: job ? { id: job } : null });
const okSpec = { ok: true, runs: [{ id: 'r1', project: 'C:\\Proj\\A', status: 'running' }, { id: 'r2', project: 'C:\\other', status: 'done' }] };

test('AC2.2 worktasks 狀態機：可見才抓、依目錄快取、錯誤也算 fresh、失效重抓', async () => {
  const t = load();
  const { w } = t;
  const D = 'C:\\Proj\\A';
  let visible = false;
  w.setVisibleProbe(() => visible);

  // probe false：0 次 GET
  w.ensure(D); w.ensure(D);
  assert.equal(t.gets.length, 0, 'probe 為 false 時不發 GET');
  assert.deepEqual(w.peek(D).triage.loaded, false);
  assert.deepEqual(w.peek(D).specs.loaded, false);

  // probe true：各 1 次；loading 期間再 ensure 不重打、不 emit
  visible = true;
  w.ensure(D);
  assert.equal(t.count(TRI + encodeURIComponent(D)), 1);
  assert.equal(t.count(SPEC), 1);
  assert.equal(t.emits.length, 0, 'ensure 同步 emit 0 次');
  w.ensure(D); w.ensure(D);
  assert.equal(t.gets.length, 2, 'loading 期間不重打');
  assert.equal(t.emits.length, 0);

  // 回應後寫快取、emit 各 1 次（兩個來源）；fresh 再 ensure 不重打
  await t.answer(TRI, okTriage('job-1', 'pending'));
  assert.equal(t.emits.length, 1);
  assert.deepEqual(t.emits[0], { dir: D });
  await t.answer(SPEC, okSpec);
  assert.equal(t.emits.length, 2);
  w.ensure(D); w.ensure(D); w.ensure(D);
  assert.equal(t.gets.length, 2); assert.equal(t.emits.length, 2);
  const p = w.peek(D);
  assert.equal(p.triage.loaded, true); assert.equal(p.triage.error, false);
  assert.equal(p.triage.pending, true, 'ai.status pending → pending');
  assert.equal(p.triage.status, 'pending');
  assert.equal(p.triage.at, '2026-12-31T00:00:00Z');
  assert.deepEqual(p.triage.items, ['A', 'B']);
  assert.deepEqual(p.specs.items.map((x) => x.id), ['r1'], 'spec 只留該目錄的');
  assert.deepEqual(t.timers, [], 'pending 時沒有任何計時器');

  // ws:job：id 不符且不是盤點 → 不重抓
  t.fire('ws:job', { job: { id: 'zzz', kind: 'harvest', status: 'done' } });
  assert.equal(t.gets.length, 2);
  // 盤點類但目錄不符 → 不重抓
  t.fire('ws:job', { job: { id: 'x', kind: 'triage', dir: 'C:\\nowhere', status: 'done' } });
  assert.equal(t.gets.length, 2);
  // running 的不算
  t.fire('ws:job', { job: { id: 'job-1', kind: 'triage', status: 'running' } });
  assert.equal(t.gets.length, 2);
  // pending id 相符、完成 → triage 重抓 1 次（probe 為真立刻）
  t.fire('ws:job', { job: { id: 'job-1', kind: 'triage', status: 'done' } });
  assert.equal(t.count(TRI), 2);
  assert.equal(t.count(SPEC), 1);
  assert.equal(t.emits.length, 2, '標 stale 與重抓發出時都不同步 emit');
  await t.answer(TRI, okTriage(null, 'ok'));
  assert.equal(t.emits.length, 3);
  assert.equal(w.peek(D).triage.pending, false);

  // 盤點類、目錄相符（正規化後）、沒有 pending → 重抓 1 次
  t.fire('ws:job', { job: { id: 'other-job', kind: 'triage', dir: 'c:/proj/a/', status: 'done' } });
  assert.equal(t.count(TRI), 3);
  await t.answer(TRI, okTriage());

  // ws:changed issues → 兩個來源各重抓；其他 what 不動
  t.fire('ws:changed', { what: 'conversations' });
  const before = t.gets.length;
  t.fire('ws:changed', { what: 'conversations' });
  assert.equal(t.gets.length, before, '非 issues 的 changed 不重抓');
  t.fire('ws:changed', { what: 'issues' });
  assert.equal(t.gets.length, before + 2);
  await t.answer(TRI, okTriage()); await t.answer(SPEC, okSpec);

  // invalidate(dir)
  const b2 = t.gets.length;
  w.invalidate(D);
  assert.equal(t.gets.length, b2 + 2);
  await t.answer(TRI, okTriage()); await t.answer(SPEC, okSpec);

  // probe false 時標 stale：不立刻抓，等下一次 ensure
  visible = false;
  const b3 = t.gets.length;
  w.invalidate(D);
  assert.equal(t.gets.length, b3, 'probe 為 false：stale 不立刻重抓');
  w.ensure(D);
  assert.equal(t.gets.length, b3, 'probe 為 false：ensure 也不抓');
  visible = true;
  w.ensure(D); w.ensure(D);
  assert.equal(t.gets.length, b3 + 2, 'probe 轉真後的 ensure 補抓一次');
  await t.answer(TRI, okTriage()); await t.answer(SPEC, okSpec);

  // 較晚發出的請求先回：較早的回應不改寫快取
  const e0 = t.emits.length;
  w.invalidate(D); // 兩個 GET 在途（A 輪）
  const a1 = t.gets.length;
  w.invalidate(D); // loading 中再失效 → B 輪（seq 變大）
  assert.equal(t.gets.length, a1 + 2);
  const pend = (pre) => t.gets.map((u, i) => [u, i]).filter(([u]) => u.startsWith(pre)).length;
  assert.ok(pend(TRI) >= 2);
  // 答 B（較晚發出的那筆在 pending 陣列的後面）：先答後面的
  await answerLast(t, TRI, okTriage(null, 'ok'));
  assert.equal(w.peek(D).triage.status, 'ok');
  await answerFirstUndone(t, TRI, { ok: true, file: 'old', result: { at: 'OLD', ai: { status: 'failed', order: ['OLD'] } }, job: null });
  assert.equal(w.peek(D).triage.at, '2026-12-31T00:00:00Z', '舊回應不覆蓋新回應');
  assert.notEqual(w.peek(D).triage.status, 'failed');
  assert.ok(t.emits.length >= e0 + 1);
  assert.deepEqual(t.timers, []);
});

// 測試輔助：依發出順序回覆最後一筆／第一筆還沒回的請求
const answerLast = (t, pre, value) => t.answerAt(pre, value, 'last');
const answerFirstUndone = (t, pre, value) => t.answerAt(pre, value, 'first');

test('AC2.2 閘控與失敗：spec 停用、handoff 關閉或 codex、api.get reject', async () => {
  // spec 插件停用
  let t = load({ gates: { 'handoff.triage-btn': true, 'spec.spec-btn': false } });
  t.w.setVisibleProbe(() => true);
  t.w.ensure('C:\\a'); t.w.ensure('C:\\a'); t.w.ensure('C:\\a');
  assert.equal(t.count(SPEC), 0);
  assert.equal(t.count(TRI), 1);
  assert.equal(t.w.peek('C:\\a').specs.error, true);

  // handoff 關閉（或 codex：plug.on 以作用中 agent 判斷，結果同為 false）
  t = load({ gates: { 'handoff.triage-btn': false, 'spec.spec-btn': true } });
  t.w.setVisibleProbe(() => true);
  t.w.ensure('C:\\a'); t.w.ensure('C:\\a'); t.w.ensure('C:\\a');
  assert.equal(t.count(TRI), 0);
  assert.equal(t.w.peek('C:\\a').triage.error, true);
  assert.equal(t.w.peek('C:\\a').triage.loaded, false);
  assert.ok(t.emits.length <= 1);
  // 全關：連續 ensure 3 次，emit 0
  t = load({ gates: {} });
  t.w.setVisibleProbe(() => true);
  t.w.ensure('C:\\a'); t.w.ensure('C:\\a'); t.w.ensure('C:\\a');
  assert.equal(t.gets.length, 0);
  assert.equal(t.emits.length, 0);

  // api.get reject：error=true、fresh、emit 1 次，之後 ensure 不再打也不再 emit
  t = load();
  t.w.setVisibleProbe(() => true);
  t.w.ensure('C:\\a');
  await t.fail(TRI);
  assert.equal(t.w.peek('C:\\a').triage.error, true);
  assert.equal(t.w.peek('C:\\a').triage.loaded, true);
  assert.deepEqual(t.emits, [{ dir: 'C:\\a' }]);
  const g = t.gets.length;
  t.w.ensure('C:\\a'); t.w.ensure('C:\\a'); t.w.ensure('C:\\a');
  assert.equal(t.gets.length, g);
  assert.equal(t.emits.length, 1);
  // 回應 ok:false 也算 fresh
  await t.answer(SPEC, { ok: false, error: 'x' });
  assert.equal(t.w.peek('C:\\a').specs.error, true);
  t.w.ensure('C:\\a');
  assert.equal(t.gets.length, g);
});

test('AC2.2 選中目錄與 convs 載入旗標', () => {
  const { w } = load();
  assert.equal(w.getSelected(), '');
  w.setSelected('C:\\x'); assert.equal(w.getSelected(), 'C:\\x');
  w.clearSelected(); assert.equal(w.getSelected(), '');
  assert.equal(w.convsLoaded(), false);
  w.markConvsLoaded();
  assert.equal(w.convsLoaded(), true);
  // 切換作用中分頁：清掉選中目錄
  const t = load();
  t.w.setSelected('C:\\x'); t.fire('active'); assert.equal(t.w.getSelected(), '');
  // 沒抓過的目錄
  const p = t.w.peek('C:\\never');
  assert.equal(p.triage.loaded, false); assert.equal(p.specs.loaded, false);
});

test('AC2.2 原始碼：唯讀、不引用 spec／triage 面板、監聽在模組頂層', () => {
  assert.ok(!SRC.includes('POST'), '不得出現 POST');
  assert.ok(!/api\.(post|put|del|delete)\b/i.test(SRC));
  assert.ok(!/from '\.\/(spec|triage)(\/|\.js)/.test(SRC), '不 import 需求面板或盤點面板（含子檔）');
  assert.ok(!/import\('[^']*(spec|triage)/.test(SRC));
  assert.ok(!SRC.includes("bus.on('convs'"));
  assert.ok(!/setInterval|setTimeout/.test(SRC.replace(/\/\/.*$/gm, '')), '沒有計時器');
  for (const ev of ['ws:job', 'ws:changed']) {
    const m = new RegExp(`^bus\\.on\\('${ev}'`, 'm');
    assert.match(SRC, m, `${ev} 監聽在模組頂層（行首）`);
  }
  assert.equal([...SRC.matchAll(/bus\.on\('ws:(job|changed)'/g)].length, 2, '每種各一份');
});

// panelfx.js（#105，spec #99）：桌面側欄／資訊欄開關的進出場時序。用假元素驗證
// 「開＝立刻切版面再進場、關＝退場播完才加 class」、連按不卡在中間狀態、減少動態直接切換。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setPanel, panelShown, panelState, PANEL_ANIM } from '../web/js/panelfx.js';
import { leaveDeadline, motionMs, LEAVE_SLACK_MS } from '../web/js/motion-map.js';

function fakeClassList() {
  const s = new Set();
  return { s, add: (...c) => c.forEach((x) => s.add(x)), remove: (...c) => c.forEach((x) => s.delete(x)), contains: (c) => s.has(c) };
}
function fakeEl() {
  const ls = {};
  const el = {
    inert: false, classList: fakeClassList(),
    addEventListener: (t, f) => { ls[t] = f; }, removeEventListener: (t, f) => { if (ls[t] === f) delete ls[t]; },
    fire: (t, animationName, target = el) => ls[t]?.({ target, animationName }),
    has: (c) => el.classList.contains(c),
  };
  return el;
}
const CLS = 'no-side';
function setup(hidden = false) {
  const el = fakeEl(); const body = { classList: fakeClassList() };
  if (hidden) body.classList.add(CLS);
  const log = [];
  const opts = (extra = {}) => ({ reduced: false, onLayout: () => log.push(body.classList.contains(CLS) ? 'closed' : 'open'), ...extra });
  return { el, body, log, opts, set: (show, extra) => setPanel(el, body, CLS, show, opts(extra)) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('關閉：先播退場（leaving＋inert），自己的 animationend 才加 class、才通知版面一次', () => {
  const { el, body, log, set } = setup();
  set(false);
  assert.ok(el.has('leaving') && el.inert === true);
  assert.ok(!body.classList.contains(CLS), '退場中版面不動');
  assert.equal(panelShown(el, body, CLS), false, '意圖已是關閉');
  assert.equal(panelState(el, body, CLS), 'leaving');
  el.fire('animationend', PANEL_ANIM.out, { child: 1 }); // 子元素冒泡上來的不算
  el.fire('animationend', 'drop-flash'); // 名字不對的不算
  assert.deepEqual(log, []);
  el.fire('animationend', PANEL_ANIM.out);
  assert.ok(body.classList.contains(CLS) && !el.has('leaving') && el.inert === false);
  assert.deepEqual(log, ['closed']);
  assert.equal(panelState(el, body, CLS), 'closed');
  el.fire('animationend', PANEL_ANIM.out); // 晚到的事件不再處理
  assert.deepEqual(log, ['closed']);
});

test('開啟：立刻拿掉 class、通知版面一次，內容進場（entering），animationend 後拿掉', () => {
  const { el, body, log, set } = setup(true);
  set(true);
  assert.ok(!body.classList.contains(CLS));
  assert.deepEqual(log, ['open']);
  assert.ok(el.has('entering'));
  assert.equal(panelState(el, body, CLS), 'entering');
  assert.equal(panelShown(el, body, CLS), true);
  el.fire('animationend', PANEL_ANIM.in);
  assert.ok(!el.has('entering'));
  assert.equal(panelState(el, body, CLS), 'open');
  assert.deepEqual(log, ['open']);
});

test('退場中再按（開）：取消退場，版面從頭到尾沒動、不通知版面', () => {
  const { el, body, log, set } = setup();
  set(false); set(true);
  assert.ok(!body.classList.contains(CLS) && !el.has('leaving') && el.inert === false);
  assert.ok(el.has('entering'));
  el.fire('animationend', PANEL_ANIM.out); // 已取消的退場事件不能把版面關掉
  assert.ok(!body.classList.contains(CLS));
  assert.deepEqual(log, []);
});

test('進場中再按（關）：轉成退場，進場的 animationend 不會提早結束退場', () => {
  const { el, body, log, set } = setup(true);
  set(true); set(false);
  assert.ok(!el.has('entering') && el.has('leaving'));
  el.fire('animationend', PANEL_ANIM.in);
  assert.ok(!body.classList.contains(CLS) && el.has('leaving'));
  el.fire('animationend', PANEL_ANIM.out);
  assert.ok(body.classList.contains(CLS));
  assert.deepEqual(log, ['open', 'closed']);
});

test('同方向重複呼叫無效（已開再開、退場中再關、已關再關）', () => {
  const { el, body, log, set } = setup();
  set(true); assert.ok(!el.has('entering')); assert.deepEqual(log, []);
  set(false); set(false);
  el.fire('animationend', PANEL_ANIM.out);
  set(false);
  assert.ok(body.classList.contains(CLS) && !el.has('leaving'));
  assert.deepEqual(log, ['closed']);
});

test('連按任意次：停下來後只剩最終狀態，沒有殘留 class／inert', async () => {
  const { el, body, set } = setup();
  for (let i = 0; i < 7; i++) set(i % 2 === 1); // 關開關開關開關 → 關
  assert.equal(panelShown(el, body, CLS), false);
  await sleep(leaveDeadline('slow') + 40);
  assert.ok(body.classList.contains(CLS) && !el.has('leaving') && !el.has('entering') && el.inert === false);
  for (let i = 0; i < 4; i++) set(i % 2 === 0); // 開關開關 → 關…再開一次
  set(true);
  await sleep(motionMs('slow') + LEAVE_SLACK_MS + 40);
  assert.ok(!body.classList.contains(CLS) && !el.has('leaving') && !el.has('entering') && el.inert === false);
  assert.equal(panelState(el, body, CLS), 'open');
});

test('逾時保險：animationend 沒來也會在 deadline 內完成退場與進場', async () => {
  const { el, body, log, set } = setup();
  const t0 = Date.now();
  set(false);
  await sleep(leaveDeadline('slow') + 30);
  assert.ok(body.classList.contains(CLS) && !el.has('leaving'));
  assert.ok(Date.now() - t0 >= leaveDeadline('slow') - 5);
  set(true);
  await sleep(motionMs('slow') + LEAVE_SLACK_MS + 30);
  assert.ok(!el.has('entering'));
  assert.deepEqual(log, ['closed', 'open']);
});

test('減少動態：同步切換，不加任何動畫 class', () => {
  const { el, body, log, set } = setup();
  set(false, { reduced: true });
  assert.ok(body.classList.contains(CLS) && !el.has('leaving') && el.inert === false);
  set(true, { reduced: true });
  assert.ok(!body.classList.contains(CLS) && !el.has('entering'));
  assert.deepEqual(log, ['closed', 'open']);
});

test('減少動態中途切換：進行中的退場被同步收掉', () => {
  const { el, body, log, set } = setup();
  set(false); set(true, { reduced: true });
  assert.ok(!body.classList.contains(CLS) && !el.has('leaving') && !el.has('entering') && el.inert === false);
  assert.deepEqual(log, []);
});

test('守門：app.js 的 toggleLayout 走 panelfx（方向看 panelShown），style.css 的進出場只動 transform／opacity', () => {
  const app = fs.readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8');
  const fn = app.match(/function toggleLayout\([^)]*\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.match(fn, /panelShown\(/);
  assert.match(fn, /setPanel\(/);
  assert.ok(!/classList\.toggle\(cls/.test(fn), 'toggleLayout 不直接切 class');
  const css = fs.readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  assert.match(css, /#sidebar\.entering, #inspector\.entering \{ animation: panel-in var\(--motion-slow\) var\(--motion-ease-out\); \}/);
  assert.match(css, /#sidebar\.leaving, #inspector\.leaving \{ pointer-events: none; animation: panel-out var\(--motion-slow-out\) var\(--motion-ease-in\) forwards; \}/);
  for (const k of [PANEL_ANIM.in, PANEL_ANIM.out]) {
    const m = css.match(new RegExp('@keyframes ' + k + ' \\{([^\\n]*)\\}\\s*\\n'));
    assert.ok(m, k);
    assert.ok(/opacity/.test(m[1]) && /transform: translateX\(var\(--panel-dx\)\)/.test(m[1]) && !/(width|height|margin|top|left|padding|flex)/.test(m[1]), k);
  }
  const dx = [...css.matchAll(/--panel-dx: (-?\d+)px/g)].map((m) => Math.abs(Number(m[1])));
  assert.ok(dx.length === 2 && dx.every((v) => v > 0 && v <= 12), '位移 ≤ 12px');
  // 手機抽屜與全螢幕資訊欄有自己的動畫：手機區塊把這兩個 class 的動畫關掉（逾時保險照樣收尾）
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 768px)'));
  assert.match(mobile, /#sidebar\.entering, #sidebar\.leaving, #inspector\.entering, #inspector\.leaving \{ animation: none; \}/);
});

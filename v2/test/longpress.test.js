// 觸控長按開選單（#48）：判定（時間、位移、多指、取消、與 contextmenu 去重）是純函式（web/js/longpress-map.js），在這裡測。
// 真的觸控事件、選單有沒有開、有沒有誤觸點選靠 Electron 自檢（CC_BOOT_TOUCH＋tap／hold）；iOS／Android 的系統長按行為只能真機驗。
import * as WS from './web-src.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLongPress, menuAnchor, MENU_GAP, LONG_PRESS_MS, LONG_PRESS_SLOP } from '../web/js/longpress-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8');

// 假時鐘：手動推進時間
function rig(opts = {}) {
  let now = 0, seq = 0; const q = new Map(); const fired = [];
  const lp = createLongPress({
    fire: (p) => fired.push(p), now: () => now,
    setTimeout: (fn, ms) => { q.set(++seq, { fn, at: now + ms }); return seq; },
    clearTimeout: (id) => { q.delete(id); },
    ...opts,
  });
  const tick = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...q.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      q.delete(next[0]); now = next[1].at; next[1].fn();
    }
    now = end;
  };
  return { lp, fired, tick, pending: () => q.size };
}
const finger = (id, x, y) => ({ id, type: 'touch', x, y });

test('門檻是 500ms、10px（issue #48 的規格）', () => {
  assert.equal(LONG_PRESS_MS, 500);
  assert.equal(LONG_PRESS_SLOP, 10);
});

test('按住不動滿 500ms 觸發一次，帶按下的位置；時間未到不觸發', () => {
  const { lp, fired, tick } = rig();
  assert.equal(lp.down(finger(1, 100, 40)), true);
  tick(499); assert.deepEqual(fired, []);
  tick(1); assert.deepEqual(fired, [{ x: 100, y: 40 }]);
  tick(5000); assert.equal(fired.length, 1, '按再久也只觸發一次');
});

test('時間未到就放開：不觸發，也不算處理過（點選照常）', () => {
  const { lp, fired, tick, pending } = rig();
  lp.down(finger(1, 10, 10)); tick(300);
  assert.equal(lp.up({ id: 1 }), false);
  assert.equal(pending(), 0);
  tick(1000); assert.deepEqual(fired, []);
  assert.equal(lp.handled(), false);
});

test('手指位移超過 10px（捲動、滑動）就取消；10px 以內的抖動不影響', () => {
  const a = rig();
  a.lp.down(finger(1, 100, 100)); a.tick(100);
  a.lp.move({ id: 1, x: 100, y: 111 }); a.tick(1000);
  assert.deepEqual(a.fired, [], '位移 11px');
  a.lp.move({ id: 1, x: 100, y: 100 }); a.tick(1000);
  assert.deepEqual(a.fired, [], '取消後移回原位不會復活');

  const b = rig();
  b.lp.down(finger(1, 100, 100)); b.tick(100);
  b.lp.move({ id: 1, x: 106, y: 108 }); b.tick(400);
  assert.deepEqual(b.fired, [{ x: 100, y: 100 }], '位移 10px（6,8）仍觸發，位置是按下的那一點');
});

test('多指（雙指縮放）不觸發：第二指按下就取消，放開第二指也不會復活', () => {
  const { lp, fired, tick } = rig();
  lp.down(finger(1, 50, 50)); tick(200);
  assert.equal(lp.down(finger(2, 200, 50)), false);
  lp.up({ id: 2 }); tick(1000);
  assert.deepEqual(fired, []);
});

test('pointercancel（瀏覽器接手捲動）、開始原生拖曳都取消', () => {
  const { lp, fired, tick, pending } = rig();
  lp.down(finger(1, 50, 50)); tick(200);
  lp.cancel();
  assert.equal(pending(), 0);
  tick(1000); assert.deepEqual(fired, []);
  assert.equal(lp.handled(), false);
});

test('滑鼠與觸控筆不走長按（滑鼠完全走原本的 contextmenu）', () => {
  for (const type of ['mouse', 'pen', '']) {
    const { lp, fired, tick, pending } = rig();
    assert.equal(lp.down({ id: 1, type, x: 5, y: 5 }), false, type);
    assert.equal(pending(), 0);
    tick(2000); assert.deepEqual(fired, []);
    assert.equal(lp.contextmenu(), false, '右鍵照常開選單');
  }
});

test('觸發後放開：up 回報 true、700ms 內算處理過（用來擋隨後的 click），之後恢復', () => {
  const { lp, tick } = rig();
  lp.down(finger(1, 10, 10)); tick(500);
  assert.equal(lp.handled(), true, '還按著');
  tick(2000); assert.equal(lp.handled(), true, '按著不放的期間一直算');
  assert.equal(lp.up({ id: 1 }), true);
  tick(699); assert.equal(lp.handled(), true);
  tick(2); assert.equal(lp.handled(), false);
});

test('同一次長按不開兩次選單：contextmenu 比計時器晚到（或放開後才到）→ 吞掉', () => {
  const { lp, fired, tick } = rig();
  lp.down(finger(1, 10, 10)); tick(500);
  assert.equal(lp.contextmenu(), true, '長按已經開過選單');
  lp.up({ id: 1 }); tick(100);
  assert.equal(lp.contextmenu(), true, '放開時才發 contextmenu 的瀏覽器');
  assert.equal(fired.length, 1);
});

test('同一次長按不開兩次選單：contextmenu 比計時器早到（Android Chrome）→ 放行它、計時器作廢，仍算處理過', () => {
  const { lp, fired, tick, pending } = rig();
  lp.down(finger(1, 10, 10)); tick(450);
  assert.equal(lp.contextmenu(), false, '交給原本的 contextmenu 開選單');
  assert.equal(pending(), 0);
  tick(1000); assert.deepEqual(fired, [], '計時器不再觸發');
  assert.equal(lp.handled(), true);
  assert.equal(lp.contextmenu(), true, '同一次按壓再來一次也吞掉');
  assert.equal(lp.up({ id: 1 }), true);
});

test('別的指標的 move／up 不影響這一次按壓；上一次沒收到 up（元素被重畫換掉）時，下一次按下從頭算', () => {
  const { lp, fired, tick } = rig();
  lp.down(finger(1, 10, 10)); tick(100);
  lp.move({ id: 9, x: 500, y: 500 });
  assert.equal(lp.up({ id: 9 }), false);
  tick(400); assert.equal(fired.length, 1, '別的指標不會取消');
  // 沒有 up 就直接來下一次按下
  tick(3000);
  assert.equal(lp.down(finger(2, 80, 80)), true);
  assert.equal(lp.handled(), false, '新的按壓不沿用上一次的「處理過」');
  tick(499); assert.equal(fired.length, 1);
  tick(1); assert.deepEqual(fired[1], { x: 80, y: 80 });
});

test('reset：選單開了之後沒收到放開（被瀏覽器接手）、下一次操作開始時忘掉這次按壓，不再把點選當成餘波', () => {
  const { lp, fired, tick } = rig();
  lp.down(finger(1, 10, 10)); tick(500);
  assert.equal(fired.length, 1);
  tick(5000); assert.equal(lp.handled(), true, '沒有 up／cancel 就一直算處理過');
  lp.reset();
  assert.equal(lp.handled(), false);
  assert.equal(lp.contextmenu(), false, '之後的右鍵是另一次操作');
  lp.down(finger(2, 10, 10)); tick(1000); lp.up({ id: 2 }); lp.reset();
  assert.equal(lp.handled(), false, '放開後的餘波也一併忘掉');
});

test('觸控開的選單貼在元素下緣、不開在手指底下；元素被換掉量不到時至少往下偏過手指', () => {
  assert.deepEqual(menuAnchor({ x: 50, y: 20 }, { bottom: 34, height: 30 }), { x: 50, y: 34 + MENU_GAP });
  assert.deepEqual(menuAnchor({ x: 50, y: 40 }, { bottom: 34, height: 30 }), { x: 50, y: 40 + MENU_GAP }, '手指在元素外緣以下（不會發生，但不往回蓋住手指）');
  const off = menuAnchor({ x: 50, y: 20 }, null);
  assert.ok(off.y - 20 > 24, '往下偏過手指');
  assert.deepEqual(menuAnchor({ x: 50, y: 20 }, { bottom: 0, height: 0 }), off, '已不在文件裡的元素量到全 0');
});

test('滑鼠右鍵（沒有進行中的觸控按壓）一律放行', () => {
  const { lp, tick } = rig();
  assert.equal(lp.contextmenu(), false);
  lp.down(finger(1, 10, 10)); tick(500); lp.up({ id: 1 }); tick(701);
  assert.equal(lp.contextmenu(), false, '長按結束 700ms 後的右鍵是另一次操作');
});

test('接線：分頁、專案標題、相關筆記走 onContextMenu；終端（xterm）不加長按；樣式只加在這幾種元素、只在觸控裝置', () => {
  const tabs = WS.js('js/tabs.js'), side = read('js/ui/sidebar.js'), insp = read('js/ui/inspector.js');
  assert.match(tabs, /onContextMenu\(el, \(x, y\) => tabMenu\(t, x, y\)\)/);
  assert.match(tabs, /pane\.addEventListener\('contextmenu'/, '終端的選單維持只掛 contextmenu（觸控手勢留給捲動與文字選取）');
  assert.match(side, /if \(pkey\) onContextMenu\(head,/);
  assert.match(insp, /onContextMenu\(row,/);
  // 釘選專案的長按拖曳排序在觸控上不啟動（會跟長按選單打架，而且觸控本來就拖不動）
  assert.match(side, /e\.pointerType !== 'touch' && !e\.target\.closest\('button'\)\) dragProject/);
  const css = WS.css();
  assert.ok(css.includes('body.touch .longpress { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }'));
  assert.match(read('js/longpress.js'), /el\.classList\.add\('longpress'\)/);
  assert.equal(css.split('-webkit-touch-callout').length - 1, 3, '只有特殊鍵列、鍵列設定清單的列（長按整列拖曳，#55）與長按元素關掉系統長按選單');
  assert.match(css, /\.skl-row \{[^}]*-webkit-touch-callout: none;/);
  const js = read('js/longpress.js');
  assert.ok(!/userAgent/.test(js), '不看 user agent');
  assert.match(js, /case 'touchend': case 'touchcancel': \{ const done = lp\.handled\(\); if \(done && e\.cancelable\) e\.preventDefault\(\);/, '長按後擋掉補發的 mousedown／click');
  assert.match(js, /!e\.isPrimary\) return/, '第二指不當成新的按壓');
  // 真機：touchend 擋不住時補發的 mousedown 會關掉選單——window capture 也擋 mousedown／mouseup（比 layer.js 的 document capture 早）
  assert.match(js, /const WATCH = \[[^\]]*'mousedown', 'mouseup'/);
  assert.match(js, /case 'mousedown': case 'mouseup':\s*case 'click': if \(lp\.handled\(\)/);
  assert.match(js, /menuAnchor\(p, el\.isConnected \? el\.getBoundingClientRect\(\) : null\)/, '選單貼在元素下緣開');
  assert.match(js, /case 'pointerdown': if \(active && !lp\.handled\(\)\) \{ seen = e; abort\(\); \} else \{ lp\.reset\(\); unwatch\(\); \}/);
  assert.match(tabs, /el\.draggable = !document\.body\.classList\.contains\('touch'\)/, '觸控上分頁不用原生拖曳（iOS 長按會進入系統拖曳）');
});

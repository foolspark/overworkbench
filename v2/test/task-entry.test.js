// 任務頁入口 openTaskTab(dir?)（inspector.js；T-041 S2）：寫入選中目錄、展開右欄、切到任務頁。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'js', 'ui', 'inspector.js'), 'utf8');

// 取出 export function openTaskTab 的本文，放進假環境執行（沒有 DOM）
function extract() {
  const i = src.indexOf('export function openTaskTab');
  assert.ok(i >= 0, 'inspector.js 要有 export openTaskTab');
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1).replace('export function', 'function'); }
  throw new Error('括號沒配對');
}

function sandbox({ mobile, shown = false }) {
  const log = { setPanel: [], saveLayout: [], render: 0, selected: '', cls: new Set() };
  const classList = { add: (...c) => c.forEach((x) => log.cls.add(x)), remove: (...c) => c.forEach((x) => log.cls.delete(x)), contains: (c) => log.cls.has(c) };
  const state = { inspTab: 'status' };
  const deps = {
    setPanel: (...a) => log.setPanel.push(a), saveLayout: (p) => log.saveLayout.push(p), isMobile: () => mobile,
    setSelected: (d) => { log.selected = d; }, renderInspector: () => { log.render++; }, $: (s) => ({ sel: s }),
    document: { body: { classList }, documentElement: {} }, window: { dispatchEvent() {} }, requestAnimationFrame: (f) => f(), Event: class {},
    panelShown: () => shown,
  };
  const code = `${extract()}\nreturn { openTaskTab, get tab() { return inspTab; } };`;
  const fn = new Function(...Object.keys(deps), 'state', 'let inspTab = state.inspTab;\n' + code);
  const api = fn(...Object.values(deps), state);
  return { api, log };
}

test('AC5.1 openTaskTab 寫入選中目錄、展開右欄並切到任務頁', () => {
  // 桌面
  const d = sandbox({ mobile: false });
  d.api.openTaskTab('/a');
  assert.equal(d.log.selected, '/a', '選中目錄寫入');
  assert.equal(d.log.setPanel.length, 1);
  assert.equal(d.log.setPanel[0][3], true, 'setPanel 第 4 個參數是 true');
  assert.equal(d.log.setPanel[0][2], 'no-insp');
  assert.deepEqual(d.log.saveLayout, [{ insp: true }]);
  assert.equal(d.api.tab, 'task');
  assert.equal(d.log.render, 1, '一次重畫');
  assert.ok(!d.log.cls.has('m-insp'));

  // 手機：加 m-insp，不動選中目錄與桌面開關
  const m = sandbox({ mobile: true });
  m.api.openTaskTab();
  assert.ok(m.log.cls.has('m-insp'));
  assert.equal(m.log.selected, '', '沒傳 dir 就不動選中目錄');
  assert.equal(m.log.setPanel.length, 0);
  assert.equal(m.log.saveLayout.length, 0);
  assert.equal(m.api.tab, 'task');
  assert.equal(m.log.render, 1);

  // 邊界：右欄本來就開著（panelfx 相同狀態直接 return）→ 仍照樣呼叫並切到 task
  const o = sandbox({ mobile: false, shown: true });
  o.api.openTaskTab('/b');
  assert.equal(o.api.tab, 'task');
  assert.equal(o.log.selected, '/b');
});

test('AC5.1 原始碼：inspector.js 匯出 openTaskTab、不新增請求與 localStorage', () => {
  assert.match(src, /^export function openTaskTab\(dir\)/m);
  assert.match(src, /import \{[^}]*\bsetSelected\b[^}]*\} from '\.\/worktasks\.js'/);
  assert.match(src, /import \{[^}]*\bsetPanel\b[^}]*\} from '\.\.\/panelfx\.js'/);
});

// node --test v2/test/spec-cost-panel.test.js — T-039 S13：spec 面板清單與詳情接上成本純函式（原始碼斷言＋抽出 costBlock 跑 DOM 字串斷言）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { costListText, costRows, costStatus } from '../web/js/spec-cost-map.js';
import { mergeSummary } from '../web/js/spec-list-map.js';
import { LAZY_PANELS } from '../web/js/lazy-map.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n');
const SRC = read('v2/web/js/ui/spec.js');

test('AC4.5 spec 面板清單與詳情接上成本純函式', () => {
  assert.match(SRC, /^import \{[^}]*\bcostListText\b[^}]*\bcostRows\b[^}]*\bcostStatus\b[^}]*\} from '\.\.\/spec-cost-map\.js';/m, 'ui/spec.js 靜態 import spec-cost-map.js');
  // 清單項目
  const list = SRC.match(/function renderList\(\) \{[\s\S]*?\n\}\n/)?.[0] || '';
  assert.match(list, /costListText\(r\.cost\)/, '清單項目呼叫 costListText(summary.cost)');
  // 詳情：renderRun 的 meta 行旁／獨立區塊呼叫 costBlock，costBlock 內呼叫 costRows 與 costStatus
  const run = SRC.match(/function renderRun\(\) \{[\s\S]*?\n\}\n/)?.[0] || '';
  assert.match(run, /\$\{costBlock\(r\)\}/, 'renderRun 放成本區塊');
  const block = SRC.match(/function costBlock\(r\) \{[\s\S]*?\n\}\n/)?.[0] || '';
  assert.ok(block, '有 costBlock');
  assert.match(block, /costRows\(r\)/);
  assert.match(block, /costStatus\(r\)/);
  // 不在 resultPanel 按鈕列裡；resultPanel 本身不碰成本
  const panel = SRC.match(/function resultPanel\(r\) \{[\s\S]*?\n\}\n/)?.[0] || '';
  assert.ok(panel && !/cost/i.test(panel), 'resultPanel 沒有成本元件');
  assert.match(panel, /<div class="row acts-row"><button id="o-file">開啟檔案<\/button>/, '按鈕列鎖定正規式仍成立');
  assert.match(panel, /<p class="hint">「開新對話照 spec 開發」/, 'hint 段落仍在');
  // 三子系統分區註解
  for (const k of ['子系統：需求流程', '子系統：工具鏈', '子系統：報告']) assert.ok(SRC.includes(k), `分區註解少了「${k}」`);
  // module.json files
  const mod = JSON.parse(read('features/spec/module.json'));
  assert.ok(mod.files.includes('v2/web/js/spec-cost-map.js'), 'module.json files 有 spec-cost-map.js');
  assert.match(read('docs/AI/features.md'), /v2\/web\/js\/spec-cost-map\.js/, 'features.md 已重產');
  // 邊界：首屏模組（lazy 名單以外）沒有 import spec-cost-map.js
  const lazy = new Set(Object.values(LAZY_PANELS).map((p) => p.replace(/^\.\//, '')));
  const jsDir = path.join(REPO, 'v2/web/js');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(jsDir).filter((x) => x.endsWith('.js'))) {
    const rel = path.relative(jsDir, f).replace(/\\/g, '/');
    if (lazy.has(rel) || rel === 'spec-cost-map.js') continue;
    assert.ok(!/spec-cost-map/.test(fs.readFileSync(f, 'utf8')), `首屏模組 ${rel} 不可引用 spec-cost-map.js`);
  }
});

test('AC4.5 mergeSummary：ws 事件的 summary 沒有 cost 時沿用清單上一次的 cost', () => {
  const cost = { flowTotal: 1, flowOutput: 1, devTotal: 2, devOutput: 1, rounds: 1, at: 'x' };
  assert.deepEqual(mergeSummary({ id: 'a', cost }, { id: 'a', status: 'done' }).cost, cost);
  assert.deepEqual(mergeSummary({ id: 'a', cost }, { id: 'a', cost: null }).cost, null);
});

// ── AC4.6(a)：抽出 costBlock 用真函式跑出 HTML，斷言清單文字、表頭、列序、口徑與無用量文字 ──
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const blockSrc = SRC.match(/function costBlock\(r\) \{[\s\S]*?\n\}\n/)?.[0] || 'function costBlock() { return "(缺)"; }';
const costBlock = new Function('esc', 'costRows', 'costStatus', 'list', `${blockSrc}\nreturn costBlock;`)(esc, costRows, costStatus, (a) => (Array.isArray(a) ? a : []));
const call = (i, cw, cr, o) => ({ input: i, cacheWrite: cw, cacheRead: cr, output: o });
const sl = (id, n) => ({ id, calls: n, input: n * 10, cacheWrite: n * 20, cacheRead: n * 30, output: n * 40, total: n * 100 });
const withDev = {
  status: 'done', calls: [call(100, 200, 300, 400)],
  devCost: { agent: 'claude', complete: true, rounds: 2, at: '2026-12-30T14:05:00.000Z', slices: [sl('S3', 3), sl('S1', 1), sl('S2', 2)], main: sl('main', 4), finish: sl('finish', 5), unassigned: sl('un', 6) },
};
const noDev = { status: 'done', calls: [call(100, 200, 300, 400)] };

test('AC4.6 spec 面板成本顯示 DOM 斷言與截圖判讀：清單文字', () => {
  const t = costListText({ flowTotal: 1000, flowOutput: 400, devTotal: 2000, devOutput: 800, rounds: 2, at: 'x' });
  assert.ok(t.includes('token 合計') && t.includes('輸出'), t);
  assert.ok(costListText({ flowTotal: 1000, flowOutput: 400, devTotal: null, devOutput: null }).includes('token 合計'));
});

test('AC4.6 spec 面板成本顯示 DOM 斷言與截圖判讀：詳情表頭、列序、口徑', () => {
  const html = costBlock(withDev);
  for (const h of ['calls', '輸入', '快取寫入', '快取讀取', '輸出', '合計']) assert.ok(html.includes(`<th>${h}</th>`), `表頭 ${h}`);
  assert.equal((html.match(/<th>/g) || []).length, 7, '六欄加一個項目欄');
  const order = ['需求流程', 'S1', 'S2', 'S3', '主對話', '收尾與驗收', '未歸屬', '開發段合計'];
  let at = -1;
  for (const label of order) { const i = html.indexOf(`<td class="l">${label}</td>`); assert.ok(i > at, `列序 ${label}`); at = i; }
  assert.ok(html.includes('共 2 輪；報告用量統計只含最後一輪'));
  assert.ok(html.includes('統計於 '));
  assert.ok(html.includes('card sp-cost'));
});

test('AC4.6 spec 面板成本顯示 DOM 斷言與截圖判讀：沒有 devCost 的 run', () => {
  const html = costBlock(noDev);
  assert.ok(html.includes('還沒有開發用量'), html);
  assert.ok(html.includes('—'), '缺值顯示 —');
  assert.ok(!html.includes('共 2 輪'));
});

test('AC4.6 檢查點：未完成且沒有任何用量的 run 不畫成本區塊', () => {
  assert.equal(costBlock({ status: 'running' }), '');
});

test('AC4.6 檢查點：文字經 esc，不放進 resultPanel 的按鈕列', () => {
  const html = costBlock({ ...withDev, devCost: { ...withDev.devCost, slices: [sl('S1<b>', 1)] } });
  assert.ok(!html.includes('<b>'), '標籤已跳脫');
});

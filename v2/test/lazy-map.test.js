// T-013 R9／S8：前端面板延後載入。createLazy（失敗可重試、成功只載一次）、首屏靜態相依圖不含延後載入的面板、
// applyPlugins 的 boot 旗標（清單畫出前不載執行紀錄，之後照舊）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLazy, LAZY_PANELS, runsToLoad } from '../web/js/lazy-map.js';

const JS = fileURLToPath(new URL('../web/js/', import.meta.url));
// 只沿著靜態 import（import … from '…'、import '…'、export … from '…'）走；import(…) 不算
const STATIC = /^\s*(?:import|export)\s+(?:[^'"()]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm;
function staticGraph(entry) {
  const seen = new Set(), todo = [path.join(JS, entry)];
  while (todo.length) {
    const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
    const src = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of src.matchAll(STATIC)) todo.push(path.resolve(path.dirname(f), m[1]));
  }
  return new Set([...seen].map((f) => path.relative(JS, f).split(path.sep).join('/')));
}

test('AC9.13 首屏靜態相依圖不含延後載入的面板', () => {
  assert.deepEqual(Object.values(LAZY_PANELS).sort(), ['./ui/codeql.js', './ui/feedback.js', './ui/grillrun.js', './ui/knowledge.js', './ui/settings.js', './ui/spec.js', './ui/triage.js', './ui/vibe.js']);
  const g = staticGraph('app.js');
  for (const p of Object.values(LAZY_PANELS)) assert.ok(!g.has(p.slice(2)), `${p} 不在首屏靜態相依圖裡`);
  for (const p of ['ui/sidebar.js', 'ui/inspector.js', 'tabs.js', 'ui/issues.js', 'ui/grill.js']) assert.ok(g.has(p), `${p} 仍在圖內`);
  console.log(`首屏靜態相依圖：${g.size} 個檔`);
});

test('AC9.14 延後載入失敗可重試且成功後只載一次', async () => {
  let calls = 0;
  const mod = { ok: true };
  const lz = createLazy(async () => { calls++; if (calls === 1) throw new Error('網路斷了'); return mod; });
  assert.equal(lz.peek(), undefined, '載入前 peek 是 undefined');
  await assert.rejects(lz.load(), /網路斷了/, '第一次 load reject');
  assert.equal(lz.peek(), undefined, '失敗後仍是 undefined');
  const [a, b] = await Promise.all([lz.load(), lz.load()]);
  assert.equal(a, mod); assert.equal(b, mod);
  assert.equal(calls, 2, 'loader 合計只被呼叫 2 次（同時重複的 load 共用同一個 promise）');
  assert.equal(lz.peek(), mod, '成功後 peek 回模組');
  assert.equal(await lz.load(), mod); assert.equal(calls, 2, '成功後再 load 不再呼叫 loader');
});

test('AC9.18 事後打開需求插件仍載入執行紀錄並收事件（boot 旗標）', () => {
  // boot 期間（loadConvs 完成前）：不論插件開不開都不載執行紀錄
  assert.deepEqual(runsToLoad({ booting: true, grill: true, spec: true }), []);
  // boot 完：開著的才載（補觸發那一次、之後 settings／agent 事件都走這裡）
  assert.deepEqual(runsToLoad({ booting: false, grill: true, spec: true }), ['grill', 'spec']);
  assert.deepEqual(runsToLoad({ booting: false, grill: false, spec: false }), []);
  // 啟動時 spec 是關的，事後在設定頁打開：'settings' 事件 → applyPlugins → 這次要載 spec
  assert.deepEqual(runsToLoad({ booting: false, grill: false, spec: true }), ['spec']);
  // app.js 的接線：applyPlugins 經 runsToLoad，boot 在清單載完後才解除旗標並補觸發一次
  const app = fs.readFileSync(path.join(JS, 'app.js'), 'utf8');
  assert.match(app, /runsToLoad\(\{ booting/, 'applyPlugins 用 runsToLoad 決定要不要載執行紀錄');
  const i = app.indexOf('await Promise.all([loadConvs(), loadActions(), loadIssues()]);'), j = app.indexOf('booting = false', i);
  assert.ok(i > 0 && j > i, '清單載完之後才解除 boot 旗標');
  // spec／grillrun 模組載入時會重抓最新狀態並開始收 ws 事件（頂層訂閱）
  const spec = fs.readFileSync(path.join(JS, 'ui', 'spec.js'), 'utf8'), gr = fs.readFileSync(path.join(JS, 'ui', 'grillrun.js'), 'utf8');
  assert.match(spec, /bus\.on\('ws:spec'/); assert.match(gr, /bus\.on\('ws:grill-run'/);
});

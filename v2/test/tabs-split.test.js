// T-040 S3（R8／D18）：tabs.js 拆成 tabs/ 底下的子檔，tabs.js 留作門面。
// 守：門面匯出名單＝a2bd9bc 的 22 個、T 只宣告一次（tabs/state.js）、import 只往下不循環、
// 頂層 document 監聽與 bus.on('ws:*') 在串接結果裡各只出現一次且順序照舊、被多行 regex 鎖住的相鄰程式留在門面。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as WS from './web-src.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const JS = path.join(REPO, 'v2', 'web', 'js');
const SUB = path.join(JS, 'tabs');
const rd = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const facade = () => rd(path.join(JS, 'tabs.js'));
const subFiles = () => (fs.existsSync(SUB) ? fs.readdirSync(SUB).filter((f) => f.endsWith('.js')).map((f) => path.join(SUB, f)) : []);

// a2bd9bc 的 tabs.js 匯出（排序後）
const BASE_EXPORTS = ['T', 'activate', 'activeTab', 'adoptTab', 'applyTermSettings', 'closeTab', 'cycle', 'feed', 'inject', 'isShell', 'openConversation',
  'openTerminal', 'openUploadPicker', 'pasteImages', 'pasteInto', 'renderTabs', 'shellBadge', 'startConversation', 'tabOf', 'tabOut', 'tabTitle', 'wireTabEvents'];
// a2bd9bc 的頂層 document 監聽（事件:處理函式開頭 20 字）與 bus.on 的 ws 事件，依出現順序
const BASE_DOC = ['dragend:endTabDrag);', 'drop:() => setTimeout(end', 'dragover:(e) => {', 'drop:(e) => {', 'dragend:(e) => {', 'dragend:() => { if (announce'];
const BASE_WS = ['ws:hello', 'ws:started', 'ws:replay', 'ws:out', 'ws:live', 'ws:exit', 'ws:rebind', 'ws:tsize', 'ws:term-closed', 'ws:gone', 'ws:term', 'ws:spec-dev-busy', 'ws:error'];

export function exportNames(src) {
  const out = [];
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) out.push(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) { const s = part.trim(); if (s) out.push(s.split(/\s+as\s+/).pop().trim()); }
  }
  return out.sort();
}
const staticImports = (src) => [...src.matchAll(/^[ \t]*(?:import|export)\b(?:[^'"`;]*?\bfrom)?\s*(['"])([^'"]+)\1/gm)].map((m) => m[2]);

/** graph：{ 節點: [相依節點…] }；有循環回其中一條（節點陣列），沒有回 null */
export function findCycle(graph) {
  const state = new Map(); const stack = [];
  const visit = (n) => {
    state.set(n, 1); stack.push(n);
    for (const d of graph[n] || []) {
      if (!(d in graph)) continue;
      if (state.get(d) === 1) return [...stack.slice(stack.indexOf(d)), d];
      if (!state.has(d)) { const c = visit(d); if (c) return c; }
    }
    stack.pop(); state.set(n, 2); return null;
  };
  for (const n of Object.keys(graph)) if (!state.has(n)) { const c = visit(n); if (c) return c; }
  return null;
}
function subGraph() {
  const g = {};
  for (const f of subFiles()) {
    g[f] = staticImports(rd(f)).filter((p) => p.startsWith('.')).map((p) => path.resolve(path.dirname(f), p));
  }
  return g;
}

/** 串接結果裡頂層監聽的簽名與 ws 事件；有重複或和基準不同回錯誤訊息，否則回 null */
export function listenerProblem(src) {
  const doc = [...src.replace(/\r\n/g, '\n').matchAll(/^document\.addEventListener\('([a-z]+)', ?(.{0,20})/gm)].map((m) => `${m[1]}:${m[2]}`);
  const ws = [...src.matchAll(/bus\.on\('(ws:[a-z-]+)'/g)].map((m) => m[1]);
  if (JSON.stringify(doc) !== JSON.stringify(BASE_DOC)) return `頂層 document 監聽和基準不同：${JSON.stringify(doc)}`;
  if (JSON.stringify(ws) !== JSON.stringify(BASE_WS)) return `ws 事件註冊和基準不同：${JSON.stringify(ws)}`;
  return null;
}

test('AC8.1 tabs.js 門面匯出不變、狀態單一、無循環 import', () => {
  assert.ok(fs.existsSync(path.join(SUB, 'state.js')), 'v2/web/js/tabs/state.js 存在');
  assert.deepEqual(exportNames(facade()), BASE_EXPORTS, '門面匯出名單＝a2bd9bc 的 22 個');
  // T 只在 tabs/state.js 宣告一次
  const decl = /^export\s+const\s+T\s*=|^(?:const|let|var)\s+T\s*=/gm;
  const hits = [path.join(JS, 'tabs.js'), ...subFiles()].flatMap((f) => (rd(f).match(decl) || []).map(() => path.relative(JS, f).split(path.sep).join('/')));
  assert.deepEqual(hits, ['tabs/state.js'], 'T 只宣告一次、在 tabs/state.js');
  // 子檔：不 import 門面、不 import inspector／sidebar／issues；行數都小於 954
  for (const f of subFiles()) {
    const name = path.relative(JS, f);
    const src = rd(f);
    for (const p of staticImports(src)) {
      const t = path.resolve(path.dirname(f), p);
      assert.notEqual(t, path.join(JS, 'tabs.js'), `${name} 不可 import 門面`);
      assert.ok(!/ui[\\/](inspector|sidebar|issues)\.js$/.test(t), `${name} 不可 import ${p}`);
    }
    assert.ok(!/import\(\s*['"]\.\.\/tabs\.js/.test(src), `${name} 不可動態 import 門面`);
    assert.ok(src.split('\n').length < 954, `${name} 行數 < 954`);
  }
  assert.ok(subFiles().length >= 2, 'tabs/ 底下除了 state.js 還有功能子檔');
  assert.ok(facade().split('\n').length < 954, '門面本身也比基準短');
  assert.equal(findCycle(subGraph()), null, 'tabs/ 子檔之間沒有循環 import');
  // 每個子檔都進了串接結果
  assert.deepEqual(WS.uncoveredJs('js/tabs.js'), [], 'tabs/ 子檔都由門面靜態 import');
  // 子檔都登記在模組宣告的 files
  const decls = [...fs.readdirSync(path.join(REPO, 'v2', 'modules')).filter((f) => f.endsWith('.module.json')).map((f) => path.join(REPO, 'v2', 'modules', f)),
    ...fs.readdirSync(path.join(REPO, 'features')).map((d) => path.join(REPO, 'features', d, 'module.json')).filter((f) => fs.existsSync(f))];
  const files = new Set(decls.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8')).files || []));
  for (const f of subFiles()) {
    const rel = path.relative(REPO, f).split(path.sep).join('/');
    assert.ok(files.has(rel), `${rel} 登記在模組宣告的 files`);
  }
});

test('AC8.1 檢查點：Electron／boot.json 仍以 /js/tabs.js 取 feed／T／startConversation；設定頁動態 import 仍在門面原文', () => {
  const main = rd(path.join(REPO, 'electron', 'main.js'));
  assert.ok(main.includes("import('/js/tabs.js')"), 'electron/main.js 路徑不變');
  const boot = rd(path.join(REPO, 'v2', 'test', 'tui-bytes.boot.json'));
  assert.ok(boot.includes("import('/js/tabs.js')"), 'tui-bytes.boot.json 路徑不變');
  for (const n of ['feed', 'T', 'startConversation']) assert.ok(exportNames(facade()).includes(n), `門面匯出 ${n}`);
  const f = facade();
  assert.ok(f.includes("import('./ui/settings.js')"), "門面原文仍有 import('./ui/settings.js')");
  assert.ok(WS.js('js/tabs.js').replace(/\r\n/g, '\n').startsWith(f), '串接結果以門面原文開頭');
});

test('AC8.1 檢查點：子檔 A import B、B import A → 循環斷言失敗', () => {
  assert.deepEqual(findCycle({ a: ['b'], b: ['a'] }), ['a', 'b', 'a']);
  assert.ok(findCycle({ a: ['b'], b: ['c'], c: ['a'] }));
  assert.equal(findCycle({ a: ['b', 'c'], b: ['c'], c: [] }), null, '菱形相依不算循環');
});

test('AC8.2 tabs 拆檔後監聽器只註冊一次且鎖住的相鄰程式留在門面', () => {
  const all = WS.js('js/tabs.js');
  assert.equal(listenerProblem(all), null);
  const f = facade();
  for (const sig of ['function detachTab(', 'export async function tabOut(', 'async function mergeIn(', 'export function adoptTab(', 'function wireTabMerge(', 'export function closeTab(', 'export function wireTabEvents(']) {
    assert.ok(f.includes(sig), `門面保有 ${sig}`);
  }
  assert.match(f, /bus\.on\('ws:hello', \(m\) => \{[\s\S]*?\n {2}\}\);\n {2}bus\.on\('ws-close', refreshForeign\);/, 'ws:hello 與 ws-close 相鄰在門面');
  assert.match(f, /bus\.on\('ws:started', \(m\) => \{[\s\S]*?\n {2}\}\);\n {2}bus\.on\('ws:replay', \(m\) => \{/, 'ws:started 與 ws:replay 相鄰在門面');
  assert.match(f, /const nl = newlineKey\(tabTui\(tab\)\);\n[^\n]*e\.shiftKey[^\n]*feed\(tab, nl\)/, 'Shift+Enter 兩行在門面');
  assert.match(f, /pane\.addEventListener\('paste', \(e\) => \{/, 'paste 監聽器在門面');
  assert.equal((all.match(/bus\.on\('ws-close'/g) || []).length, 1, 'ws-close 只註冊一次');
});

test('AC8.2 檢查點：注入一筆重複註冊或改順序 → 斷言會紅', () => {
  const all = WS.js('js/tabs.js');
  assert.match(listenerProblem(all + "\ndocument.addEventListener('drop', () => setTimeout(endTabDrag));\n") || '', /document 監聽/);
  assert.match(listenerProblem(all + "\n  bus.on('ws:out', (m) => {});\n") || '', /ws 事件/);
  const swapped = all.replace("bus.on('ws:started'", "bus.on('ws:TMP'").replace("bus.on('ws:replay'", "bus.on('ws:started'").replace("bus.on('ws:TMP'", "bus.on('ws:replay'");
  assert.match(listenerProblem(swapped) || '', /ws 事件/);
});

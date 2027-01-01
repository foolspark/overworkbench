// 前端使用計數接線（T-034 R8／S7）：track.js 送出點、入口唯一記錄點、id 白名單原始碼斷言、openLayer／menu 的選用 track
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME（usage.js 會載入 paths.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { USAGE_IDS } = await import('../core/usage.js');
const WEB = fileURLToPath(new URL('../web/', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');
const ALLOWED = new Set(USAGE_IDS);

// 入口所在的檔（開工時 grep 確定）：boot()、setCommands、renderEmpty、moreMenu 在 app.js；動作列在 ui/actionbar.js；menu() 定義在 ui/layer.js
const ENTRY_FILES = ['js/app.js', 'js/ui/actionbar.js', 'js/ui/layer.js'];

// ── 極簡假 DOM：只夠 layer.js 的 openLayer／menu 跑起來（不測畫面，只看送出函式有沒有被呼叫）──
class FakeNode {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.listeners = {}; this.attrs = {}; this.style = {}; this.dataset = {}; this.className = ''; this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }; }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  removeEventListener() {}
  append(...c) { this.children.push(...c); }
  replaceChildren(...c) { this.children = c; }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  remove() {}
  contains() { return false; }
  getBoundingClientRect() { return { width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 }; }
  click() { for (const f of this.listeners.click || []) f({}); }
}
const layersEl = new FakeNode('div');
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (t) => new FakeNode(t), createElementNS: (_ns, t) => new FakeNode(t), getElementById: () => null,
  querySelector: (s) => (s === '#layers' ? layersEl : null), querySelectorAll: () => [], addEventListener() {},
  body: new FakeNode('body'), documentElement: new FakeNode('html'),
};
globalThis.window = { addEventListener() {} };
globalThis.getComputedStyle = () => ({ zoom: '1' });
globalThis.innerWidth = 1000; globalThis.innerHeight = 800;

const { track, setTransport } = await import('../web/js/track.js');
const { openLayer, menu } = await import('../web/js/ui/layer.js');
const { PAGES, PAGE_IDS } = await import('../web/js/agentpage-map.js');

let sent = [];
const counting = (ids) => { sent.push(ids); return Promise.resolve({ ok: true }); };

// ── 原始碼小工具 ──
function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'vendor') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
// 從 i（開括號的位置）找對應的閉括號；略過字串與樣板字串
function matchClose(src, i) {
  const open = src[i], close = { '(': ')', '{': '}', '[': ']' }[open];
  let depth = 0;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === "'" || c === '"' || c === '`') { const q = c; k++; while (k < src.length && src[k] !== q) { if (src[k] === '\\') k++; k++; } continue; }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return k;
  }
  return -1;
}
// 從 i 開始取一段運算式，直到深度 0 遇到 , } ) 為止（給 click: 後面的 handler 用）
function exprAt(src, i) {
  let k = i;
  for (; k < src.length; k++) {
    const c = src[k];
    if (c === "'" || c === '"' || c === '`') { const q = c; k++; while (k < src.length && src[k] !== q) { if (src[k] === '\\') k++; k++; } continue; }
    if (c === '(' || c === '{' || c === '[') { k = matchClose(src, k); continue; }
    if (c === ',' || c === '}' || c === ')') break;
  }
  return src.slice(i, k);
}
// 函式本體：宣告那行起，到同縮排的第一個閉大括號行；單行箭頭函式就是那一行
function bodyFrom(src, idx) {
  const lineStart = src.lastIndexOf('\n', idx) + 1;
  const lineEnd = src.indexOf('\n', idx);
  const line = src.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
  const indent = line.match(/^\s*/)[0];
  if (!/\{\s*$/.test(line.trimEnd())) return line;
  const rest = src.slice(lineStart);
  const end = rest.search(new RegExp(`\\n${indent}\\}`));
  return end < 0 ? rest : rest.slice(0, end + indent.length + 2);
}
// 從第一個非空白字元起算：pattern 開頭的 ^\s* 在 m 旗標下會連前面的空行一起吃進去
const fnBody = (src, re) => { const m = re.exec(src); assert.ok(m, `找不到 ${re}`); return bodyFrom(src, m.index + m[0].search(/\S/)); };

const TEMPLATES = {
  // settings.js 的 draw()：頁名清單（agentpage-map.js 的 PAGES）經 PAGE_IDS 換成 id
  'settings.page.${PAGE_IDS[page]}': () => PAGES.map((p) => `settings.page.${PAGE_IDS[p]}`),
};

function collect() {
  const entry = [], layer = [], unregistered = [];
  for (const f of walk(WEB)) {
    const src = fs.readFileSync(f, 'utf8');
    const rel = path.relative(WEB, f).split(path.sep).join('/');
    // openLayer(...) 參數範圍內的 track 歸 openLayer 組
    const ranges = [];
    for (const m of src.matchAll(/\bopenLayer\(/g)) { const s = m.index + m[0].length - 1; ranges.push([s, matchClose(src, s)]); }
    const inLayer = (i) => ranges.some(([a, b]) => i > a && i < b);
    const add = (i, id) => (inLayer(i) ? layer : entry).push({ id, rel });
    for (const m of src.matchAll(/\btrack(?:\(\s*|:\s*)(['"])([^'"\n]*)\1/g)) add(m.index, m[2]);
    for (const m of src.matchAll(/\btrack(?:\(\s*|:\s*)`([^`]*)`/g)) {
      if (!m[1].includes('${')) { add(m.index, m[1]); continue; }
      const exp = TEMPLATES[m[1]];
      if (!exp) { unregistered.push(`${rel}: ${m[1]}`); continue; }
      for (const id of exp()) add(m.index, id);
    }
    // run() 的 cmd→id 對照表
    if (rel === 'js/app.js') {
      const m = /const CMD_USAGE = \{/.exec(src); assert.ok(m, 'app.js 有 CMD_USAGE');
      const s = m.index + m[0].length - 1;
      for (const v of src.slice(s, matchClose(src, s)).matchAll(/:\s*'([^']+)'/g)) entry.push({ id: v[1], rel: 'js/app.js#CMD_USAGE' });
    }
  }
  return { entry, layer, unregistered };
}

// 入口判定：呼叫 run( 就不能帶 track；直接 openXxx 就要帶 track；兩者都不是（切主題、重新整理這類動作）不在這兩類
function checkEntry(text, where) {
  const hasRun = /\brun\(/.test(text), hasTrack = /\btrack\b/.test(text), hasOpen = /\bopen[A-Z]\w*\(/.test(text);
  assert.ok(!(hasRun && hasTrack), `${where} 同時含 run( 和 track：${text.trim()}`);
  if (hasOpen && !hasRun) assert.ok(hasTrack, `${where} 直接開 openXxx 卻沒 track：${text.trim()}`);
}

// 從 app.js 切出 CMD_USAGE＋run，在假作用域裡執行（其他名稱一律給萬用替身）
function sandbox(code, given) {
  const any = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : any), apply: () => any });
  const scope = new Proxy({}, { has: () => true, get: (_t, k) => (k === Symbol.unscopables ? undefined : k in given ? given[k] : any) });
  // eslint-disable-next-line no-new-func
  return new Function('scope', `with (scope) { ${code} }`)(scope);
}

test('AC8.1 前端功能入口一次使用只計一次（含延後面板不重複計），每個 id 都在 USAGE_IDS 白名單', async () => {
  const app = read('js/app.js');
  const { entry, layer, unregistered } = collect();
  assert.deepEqual(unregistered, [], '樣板字串沒有登錄展開來源');
  assert.ok(entry.length > 0, '收集到的 track id 數量大於 0');
  for (const { id, rel } of [...entry, ...layer]) assert.ok(ALLOWED.has(id), `${rel} 的 ${id} 不在 USAGE_IDS`);
  const entryIds = new Set(entry.map((e) => e.id));
  assert.deepEqual(layer.filter((e) => entryIds.has(e.id)), [], 'openLayer 的 track id 不得和入口重複');
  for (const p of PAGES) assert.ok(PAGE_IDS[p], `頁名 ${p} 沒有 id`);

  // run()：一進入就依對照表 track；對照表涵蓋 run 的每個 cmd
  const cmdSrc = app.slice(app.indexOf('const CMD_USAGE = {'), app.indexOf('\n', app.indexOf('const CMD_USAGE = {')) + 1);
  const runIdx = app.indexOf('const run = (cmd) =>');
  assert.ok(runIdx > 0, 'app.js 有 run');
  const runSrc = app.slice(runIdx, app.indexOf('\n};', runIdx) + 3);
  assert.match(runSrc, /^const run = \(cmd\) => \{\s*track\(CMD_USAGE\[cmd\]\);/, 'run() 一進入就 track');
  const cmdMap = sandbox(`${cmdSrc}; return CMD_USAGE;`, {});
  const runKeys = [...runSrc.matchAll(/^\s+'?([a-z-]+)'?: \(\) =>/gm)].map((m) => m[1]);
  assert.ok(runKeys.length >= 10, `run 的 cmd：${runKeys}`);
  assert.deepEqual(runKeys.filter((k) => !cmdMap[k]), [], 'run 的每個 cmd 都有對照的 id');

  // 模擬 run('<cmd>') 一次：送出函式剛好一次、送的是對照的 id
  let opened = 0;
  const openKnowledge = () => { opened++; openLayer({ title: '知識庫' }); }; // 延後面板開自己的圖層，不帶 track
  const run = sandbox(`${cmdSrc}${runSrc}; return run;`, { track, openKnowledge, plug: { on: () => true } });
  setTransport(counting);
  for (const cmd of runKeys) {
    sent = [];
    run(cmd);
    assert.deepEqual(sent, [[cmdMap[cmd]]], `run('${cmd}') 送出一次 ${cmdMap[cmd]}`);
  }
  sent = []; run('no-such-cmd'); assert.deepEqual(sent, [], '對照表沒有的 cmd 不送');

  // 模擬點 #kb-btn：入口 track 一次，延後面板開圖層不再計
  const boot = fnBody(app, /^async function boot\(\)/m);
  const kbLine = boot.split('\n').find((l) => l.includes("$('#kb-btn').onclick"));
  assert.ok(kbLine, 'boot() 有 #kb-btn');
  const kbHandler = sandbox(`return (${kbLine.slice(kbLine.indexOf('=') + 1).trim().replace(/;$/, '')});`, { track, openKnowledge });
  sent = []; opened = 0;
  kbHandler();
  assert.equal(opened, 1, '#kb-btn 開了知識庫');
  assert.deepEqual(sent, [['kb.open']], '#kb-btn 開知識庫只送出一次');

  // 入口形狀：boot() 的 onclick、setCommands、renderEmpty 的按鈕、moreMenu 項目
  for (const f of ENTRY_FILES) assert.ok(fs.existsSync(path.join(WEB, f)), f);
  const clicks = boot.split('\n').filter((l) => /\.onclick = /.test(l));
  // 10 → 9：依據 T-042（S4），#vibe-btn／#spec-btn／#grill-btn 三個 onclick 收成一個 #req-btn（只開選單、不計數，選單項才 track）
  assert.ok(clicks.length >= 9, 'boot() 的 onclick');
  for (const l of clicks) checkEntry(l, 'boot() onclick');
  const cmdsStart = app.indexOf('setCommands([');
  const cmds = app.slice(cmdsStart, matchClose(app, cmdsStart + 'setCommands('.length)).split('\n').filter((l) => /\{ name: |^\s*pc\('/.test(l));
  assert.ok(cmds.length >= 15, 'setCommands 的指令');
  // 插件指令（pc(...)，T-038 S15）的 track 由 action-registry-map 的 PLUGIN_COMMANDS 提供：行內不重寫 track，registry 裡的 track id 都在白名單
  for (const l of cmds) { if (/^\s*pc\('/.test(l)) assert.ok(!/\btrack\b/.test(l), `setCommands pc 行不另寫 track：${l.trim()}`); else checkEntry(l, 'setCommands'); }
  const reg = await import('../web/js/action-registry-map.js');
  assert.equal(cmds.filter((l) => /^\s*pc\('/.test(l)).length, reg.PLUGIN_COMMANDS.length, '每個插件指令都由 registry 產生');
  for (const c of reg.PLUGIN_COMMANDS) assert.ok(c.track === null || ALLOWED.has(c.track), `registry 的 ${c.track} 不在 USAGE_IDS`);
  const empty = fnBody(app, /^function renderEmpty\(\)/m);
  const emptyClicks = [...empty.matchAll(/click: /g)].map((m) => exprAt(empty, m.index + m[0].length));
  // 5 → 4：依據 T-042（S5），tracked click 下限；需求入口（reqMenu(…,'empty')）只開選單、本身不 track，選單項才記 vibe.open／grill.open／spec.open
  const reqClicks = emptyClicks.filter((c) => /\breqMenu\(/.test(c));
  assert.equal(reqClicks.length, 1, 'renderEmpty 恰一個需求入口');
  assert.ok(!/\btrack\b/.test(reqClicks[0]), '需求入口本身不 track（track 只在選單項記）');
  assert.ok(emptyClicks.filter((c) => /\btrack\(/.test(c)).length >= 4, 'renderEmpty 的 tracked 按鈕');
  assert.ok(emptyClicks.length >= 5, 'renderEmpty 的按鈕');
  for (const c of emptyClicks) checkEntry(c, 'renderEmpty');
  // 依據 T-042（S5）：更多選單的需求項同樣只開第二層、不 track
  const moreReq = fnBody(app, /^function moreMenu\(/m).split('\n').find((l) => /\breqMenu\(/.test(l));
  assert.ok(moreReq && !/\btrack\b/.test(moreReq), '更多選單的需求項本身不 track');
  const more = fnBody(app, /^function moreMenu\(/m);
  const moreItems = more.split('\n').filter((l) => /\bfn: /.test(l));
  assert.ok(moreItems.length >= 5, 'moreMenu 項目');
  for (const l of moreItems) checkEntry(l, 'moreMenu');

  // openXxx 函式本體不含 track、不把 track 傳給 openLayer
  let opens = 0;
  for (const f of walk(WEB)) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/^\s*(?:export\s+)?(?:async\s+)?function\s+(open[A-Z]\w*)\s*\(|^\s*(?:export\s+)?const\s+(open[A-Z]\w*)\s*=/gm)) {
      if ((m[1] || m[2]) === 'openLayer') continue; // 圖層本身：選用的 opts.track 由 AC8.3 守
      opens++;
      // openSettings 裡的 draw() 換頁記頁籤（settings.page.*，下面另外斷言）是頁籤入口，不是開啟本身的計數
      const body = bodyFrom(src, m.index + m[0].search(/\S/)).replace(/track\(`settings\.page\.\$\{PAGE_IDS\[page\]\}`\)/g, '');
      assert.ok(!/\btrack\b/.test(body), `${path.relative(WEB, f)} 的 ${m[1] || m[2]} 本體含 track`);
    }
  }
  assert.ok(opens >= 10, `openXxx 函式數 ${opens}`);

  // 設定頁：draw() 在 drawn !== page 分支 track 頁名
  const settings = read('js/ui/settings.js');
  const draw = fnBody(settings, /^\s*const draw = async/m);
  assert.match(draw, /if \(drawn !== page\) \{[^}]*track\(`settings\.page\.\$\{PAGE_IDS\[page\]\}`\)/, 'draw() 換頁時 track 頁名');

  // 動作列：只呼叫 track('action')，不帶動作名稱
  const bar = read('js/ui/actionbar.js');
  const calls = [...bar.matchAll(/\btrack\(([^)]*)\)/g)].map((m) => m[1].trim());
  assert.ok(calls.length >= 1, '動作列有 track');
  assert.deepEqual([...new Set(calls)], ["'action'"], '動作列只記 action');
  setTransport(counting);
});

test('AC8.3 track 送出失敗靜默且不帶 track 的 openLayer 與 menu 不計數', async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    let calls = 0;
    setTransport(() => { calls++; return Promise.reject(new Error('網路斷了')); });
    assert.equal(track('kb.open'), undefined, '回傳 undefined');
    setTransport(() => { calls++; throw new Error('同步丟錯'); });
    assert.doesNotThrow(() => track('kb.open'));
    assert.equal(calls, 2);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(unhandled, [], '送出失敗不留 unhandled rejection');
    assert.ok(!/toast/.test(read('js/track.js')), 'track.js 不顯示 toast');

    sent = [];
    setTransport(counting);
    const L = openLayer({ title: '不帶 track' });
    assert.ok(L && L.body, 'openLayer 照常回傳圖層');
    let fired = 0;
    menu(10, 10, [{ label: '不帶 track', fn: () => { fired++; } }]);
    const m = document.body.children.at(-1);
    m.children[0].click();
    assert.equal(fired, 1, 'menu 項目照常執行');
    assert.deepEqual(sent, [], '不帶 track 的 openLayer／menu 不呼叫送出函式');

    // 帶了才記（向後相容的選用欄位）
    openLayer({ title: 'x', track: 'notes.open' });
    menu(10, 10, [{ label: 'y', fn: () => { fired++; }, track: 'git.open' }]);
    document.body.children.at(-1).children[0].click();
    assert.deepEqual(sent, [['notes.open'], ['git.open']], '帶 track 時各送一次');
    assert.equal(fired, 2);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

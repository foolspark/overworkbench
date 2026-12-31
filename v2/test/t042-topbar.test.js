// T-042 S4：頂列三顆需求鈕收成一顆 #req-btn「需求 ▾」（AC1.1、AC1.2、AC2.2、AC2.3）。
// 讀 index.html／app.js 原始碼，並把 app.js 的 applyPlugins、reqMenu、boot() 切出來放進假作用域（Proxy）跑，
// 用假 DOM 與假 menu／track／openXxx 驗證行為；失敗檢查點另用真的 layer.js menu() 與 lazy.js 的 lazyCall。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const OLD = ['vibe-btn', 'grill-btn', 'spec-btn'];
const KEEP = ['side-toggle', 'pc-btn', 'palette-btn', 'jobs', 'usage', 'model-sel', 'insp-toggle', 'settings-btn', 'more-btn'];
// 基準 43a8aac 的 index.html id 集合（30 個，寫死，CI 淺層 clone 也能跑）
const BASE_IDS = ['actionbar', 'center', 'convlist', 'empty', 'grill-btn', 'insp-toggle', 'inspector', 'issues-btn', 'jobs', 'kb-btn', 'layers', 'm-scrim', 'main', 'model-sel', 'more-btn', 'new-btn', 'palette-btn', 'pc-btn', 'pc-row', 'settings-btn', 'side-toggle', 'sidebar', 'softkeys', 'spec-btn', 'tabs', 'terms', 'toasts', 'top', 'usage', 'vibe-btn'];
const WANT_IDS = [...BASE_IDS.filter((i) => !OLD.includes(i)), 'req-btn'].sort();
// 基準的 token meta 與 CSP meta 兩行（逐字）
const BASE_TOKEN = '  <meta name="cc-token" content="__CC_TOKEN__">';
const BASE_CSP = '  <meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' https: data: blob:; connect-src \'self\' ws://127.0.0.1:* ws://localhost:*; object-src \'none\'; base-uri \'none\'">';
const idSet = (html) => [...new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))].sort();

// ── 原始碼小工具：函式本體＝宣告那行起到同縮排的第一個閉大括號行 ──
function fnSrc(src, re) {
  const m = re.exec(src);
  assert.ok(m, `找不到 ${re}`);
  const start = src.lastIndexOf('\n', m.index) + 1;
  const rest = src.slice(start);
  const end = rest.search(/\n\}/);
  return rest.slice(0, end + 2);
}
// 假作用域：given 有的用 given，其他一律給萬用替身（可呼叫、可取屬性；沒有 then，await 不會卡住）
function sandbox(code, given) {
  const any = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : any), apply: () => any });
  const scope = new Proxy({}, { has: () => true, get: (_t, k) => (k === Symbol.unscopables ? undefined : k in given ? given[k] : any), set: (_t, k, v) => { given[k] = v; return true; } });
  // eslint-disable-next-line no-new-func
  return new Function('scope', `with (scope) { ${code} }`)(scope);
}
// 假 DOM 元素：classList 會記住 class、getBoundingClientRect 回固定座標
function fakeEl(sel) {
  const cls = new Set();
  return {
    sel, title: '', onclick: null,
    classList: { toggle: (c, on) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    getBoundingClientRect: () => ({ left: 12, right: 80, top: 4, bottom: 36, width: 68, height: 32 }),
  };
}

const app = () => read('v2/web/js/app.js');
const { reqItems, reqVisible } = await import('../web/js/req-map.js');

// 切出 reqMenu，注入假 menu／track／openXxx／plug
function makeReqMenu({ bg = () => true, menu, track, openVibe, openGrillRuns, openSpec }) {
  const src = fnSrc(app(), /^function reqMenu\(/m);
  return sandbox(`${src}\nreturn reqMenu;`, { menu, track, openVibe, openGrillRuns, openSpec, plug: { bg }, reqItems });
}

test('AC1.1 頂列只剩一顆 #req-btn、舊三 id 不存在、index.html 69 行與 id 集合', () => {
  const html = read('v2/web/index.html');
  const top = html.slice(html.indexOf('<header id="top">'), html.indexOf('</header>'));
  const left = top.slice(top.indexOf('<div class="top-left">'), top.indexOf('</div>', top.indexOf('<div class="top-left">')));
  // (1) .top-left 內恰有一個 button#req-btn，title 與 aria-label 含「需求」且一致，圖示在 Lucide 清單內
  const btns = [...left.matchAll(/<button id="req-btn"[^>]*>[\s\S]*?<\/button>/g)];
  assert.equal(btns.length, 1, '.top-left 內恰一個 button#req-btn');
  const b = btns[0][0];
  const title = /title="([^"]*)"/.exec(b)?.[1], aria = /aria-label="([^"]*)"/.exec(b)?.[1];
  assert.ok(title && title.includes('需求'), `title 含「需求」：${title}`);
  assert.equal(aria, title, 'aria-label 與 title 一致');
  const icons = [...b.matchAll(/<use href="#i-([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(icons.length >= 1, '有圖示');
  const lucide = read('tools/icons.mjs');
  for (const n of icons) assert.ok(lucide.includes(`'${n}'`), `圖示 ${n} 在 tools/icons.mjs 清單內`);
  assert.ok(b.includes('需求'), '按鈕文字「需求」');
  // (2) 舊三 id 全檔不在
  for (const id of OLD) assert.ok(!html.includes(`id="${id}"`), `沒有 id="${id}"`);
  // (3) 其他頂列元件都還在
  for (const id of KEEP) assert.ok(top.includes(`id="${id}"`), `頂列仍有 #${id}`);
  // (4) 69 行
  assert.equal(html.split('\n').length - (html.endsWith('\n') ? 1 : 0), 69, 'index.html 69 行');
  // (5) id 集合＝基準 30 減舊三加 req-btn（28 個）
  assert.equal(WANT_IDS.length, 28);
  assert.deepEqual(idSet(html), WANT_IDS, 'id 集合');
  // 邊界：CSP 與 token meta 和基準逐字相同
  const lines = html.split('\n');
  assert.ok(lines.includes(BASE_TOKEN), 'token meta 不變');
  assert.ok(lines.includes(BASE_CSP), 'CSP meta 不變');
  // 失敗檢查點：多一個非 req-btn 的新 id（例如新殼容器）→ deepEqual 紅
  assert.notDeepEqual(idSet(html.replace('id="inspector"', 'id="inspector"></div><div id="shell-root"')), WANT_IDS, '多一個容器 id 偵測得到');
});

test('AC1.2 app.js 無舊三 id、boot 對 #req-btn 設單一 reqMenu(…,\'top\') onclick 且不 track、ENTRIES.topbar 為 req-btn', async () => {
  const a = app();
  // (1) 舊 id 字串不在
  for (const id of OLD) assert.ok(!a.includes(`'#${id}'`), `app.js 不含 '#${id}'`);
  // (2) 共用選單函式 reqMenu(x, y, surface)：reqItems(plug.bg, surface) → menu(x, y, items)
  const rm = fnSrc(a, /^function reqMenu\(/m);
  assert.match(rm, /^function reqMenu\(x, y, surface\) \{/);
  assert.match(rm, /reqItems\(plug\.bg, surface\)/);
  assert.match(rm, /menu\(x, y, /);
  assert.match(a, /^import \{ reqItems, reqVisible \} from '\.\/req-map\.js';$/m, 'app.js 從 req-map.js 引入');
  // (3) boot() 對 #req-btn 恰一個 onclick，只呼叫 reqMenu(x, y, 'top')、座標取自 getBoundingClientRect、不 track
  const boot = fnSrc(a, /^async function boot\(\)/m);
  const lines = boot.split('\n').filter((l) => l.includes("$('#req-btn').onclick"));
  assert.equal(lines.length, 1, '#req-btn 恰一個 onclick');
  assert.ok(!/\btrack\(/.test(lines[0]), 'onclick 不 track');
  assert.match(lines[0], /getBoundingClientRect\(\)/);
  assert.match(lines[0], /reqMenu\([^)]*, 'top'\)/);
  assert.equal((lines[0].match(/\breqMenu\(/g) || []).length, 1);
  // (4)(5) sandbox 跑 boot()：不拋 TypeError；觸發 onclick 後假 menu 恰一次、track 0 次
  const els = {};
  const $ = (sel) => (els[sel] ||= fakeEl(sel));
  const menuCalls = [], tracks = [];
  const reqMenu = makeReqMenu({ menu: (...x) => menuCalls.push(x), track: (id) => tracks.push(id), openVibe() {}, openGrillRuns() {}, openSpec() {} });
  const bootFn = sandbox(`${boot}\nreturn boot;`, {
    $, reqMenu, track: (id) => tracks.push(id), IS_MAC: false, Promise, JSON, console,
    S: { settings: {}, agents: {}, jobs: new Map() }, api: { get: () => Promise.resolve({ jobs: [] }) }, setInterval: () => 0,
    noAgent: false, WIN: { extra: true },
  });
  await assert.doesNotReject(async () => bootFn(), 'boot() 不拋錯');
  const btn = els['#req-btn'];
  assert.ok(btn && typeof btn.onclick === 'function', '#req-btn 有 onclick');
  btn.onclick({ currentTarget: btn });
  assert.equal(menuCalls.length, 1, '假 menu 恰一次');
  assert.deepEqual(menuCalls[0].slice(0, 2), [12, 40], '座標取自按鈕（左下＋4）');
  assert.deepEqual(tracks, [], '開選單不計數');
  for (const id of OLD) assert.ok(!els[`#${id}`], `boot 沒碰 #${id}`);
  // 失敗檢查點：只刪 HTML、app.js 留著舊 $() 呼叫 → 殘留斷言抓得到
  assert.ok(`${a}\n$('#vibe-btn').onclick = () => {};`.includes("'#vibe-btn'"));
  // (6) ENTRIES.topbar：三個需求類 id 換成一項 'req-btn'，其他順序不變；快照同步
  const reg = await import('../web/js/action-registry-map.js');
  assert.deepEqual(reg.entriesFor('topbar'), ['issues', 'kb-btn', 'req-btn']);
  assert.match(read('v2/web/js/action-registry-map.js'), /topbar: \['issues', 'kb-btn', 'req-btn'\], \/\/ applyPlugins[^\n]*T-042/, 'ENTRIES.topbar 註明依據 T-042');
  const t038 = JSON.parse(read('v2/test/fixtures/t038/plugin-commands.snap.json'));
  assert.deepEqual(t038.entries.topbar, ['issues', 'kb-btn', 'req-btn'], 't038 快照');
  const s1 = JSON.parse(read('v2/test/t011-entries.snap.json')), s2 = JSON.parse(read('v2/test/t011-entries.after.json'));
  assert.deepEqual(s1.topbar, ['#issues-btn', '#kb-btn', '#req-btn'], 't011-entries.snap topbar');
  assert.deepEqual(s2, s1, '兩份 t011-entries 相等');
  // 失敗檢查點：ENTRIES.topbar 寫成 'req.menu' → 和原始碼抽出來的 'req-btn' 不同
  assert.notDeepEqual(['issues', 'kb-btn', 'req.menu'], reg.entriesFor('topbar'));
});

test('AC2.2 applyPlugins 依 reqVisible(plug.bg,\'top\') 切換 #req-btn 顯示', async () => {
  const a = app();
  const ap = fnSrc(a, /^function applyPlugins\(\)/m);
  assert.ok(ap.includes("$('#req-btn').classList.toggle('hide', !reqVisible(plug.bg, 'top'));"), 'applyPlugins 用 reqVisible');
  const els = {};
  const $ = (sel) => (els[sel] ||= fakeEl(sel));
  let gates = {};
  const plug = { on: () => true, bg: (k) => !!gates[k] };
  const run = sandbox(`${ap}\nreturn applyPlugins;`, { $, plug, reqVisible, runsToLoad: () => [], booting: true, renderEmpty() {} });
  const hidden = () => els['#req-btn'].classList.contains('hide');
  const TOP = { vibe: 'vibe.vibe-btn', grill: 'grill.grill-btn', spec: 'spec.spec-btn' };
  // 全 false（等同沒有任何 runner）→ 隱藏
  gates = {}; run(); assert.equal(hidden(), true, '全關時隱藏');
  // 只有 vibe → 顯示
  gates = { [TOP.vibe]: true }; run(); assert.equal(hidden(), false, '只有 vibe 時顯示');
  // 全 true → 顯示
  gates = { [TOP.vibe]: true, [TOP.grill]: true, [TOP.spec]: true }; run(); assert.equal(hidden(), false, '全開時顯示');
  // 只有 grill 或只有 spec → 顯示
  for (const k of ['grill', 'spec']) { gates = { [TOP[k]]: true }; run(); assert.equal(hidden(), false, `只有 ${k} 時顯示`); }
  // 只開了別的表面的 key（empty／more）→ top 仍隱藏
  gates = { 'vibe.empty-vibe': true, 'spec.more-spec': true }; run(); assert.equal(hidden(), true, '別的表面的 key 不算');
  // bus 'agent'／'settings' 重跑：boot 綁的是同一個 applyPlugins
  const boot = fnSrc(a, /^async function boot\(\)/m);
  assert.match(boot, /bus\.on\('agent', \(\) => \{[^\n]*applyPlugins\(\)/, "bus 'agent' 重跑 applyPlugins");
  assert.match(boot, /bus\.on\('settings', \(\) => \{[^\n]*applyPlugins\(\)/, "bus 'settings' 重跑 applyPlugins");
  const handlers = {};
  const bus = { on: (ev, fn) => { handlers[ev] = fn; } };
  await sandbox(`${boot}\nreturn boot;`, { $, bus, applyPlugins: run, Promise, JSON, IS_MAC: false, S: { settings: {}, agents: {}, jobs: new Map() }, api: { get: () => Promise.resolve({ jobs: [] }) }, setInterval: () => 0, noAgent: false, WIN: { extra: true } })();
  gates = {}; handlers.agent(); assert.equal(hidden(), true, "bus 'agent' 後跟著 bg 隱藏");
  gates = { [TOP.spec]: true }; handlers.agent(); assert.equal(hidden(), false, "bus 'agent' 後跟著 bg 顯示");
  gates = {}; handlers.settings(); assert.equal(hidden(), true, "bus 'settings' 後跟著 bg 隱藏");
  // 舊三 id 的 toggle 已不在
  for (const id of OLD) assert.ok(!ap.includes(`'#${id}'`), `applyPlugins 不碰 #${id}`);
});

test('AC2.3 選單四項各記一次 track 再開對應面板、全自動帶 mode:auto', () => {
  const log = [];
  let items = null;
  let menuCalls = 0;
  const reqMenu = makeReqMenu({
    menu: (_x, _y, it) => { menuCalls++; items = it; },
    track: (id) => log.push(['track', id]),
    openVibe: (...a) => log.push(['openVibe', a]),
    openGrillRuns: (...a) => log.push(['openGrillRuns', a]),
    openSpec: (...a) => log.push(['openSpec', a]),
  });
  reqMenu(1, 2, 'top');
  assert.equal(menuCalls, 1);
  assert.deepEqual(log, [], '開選單時 track 0 次');
  assert.deepEqual(items.map((i) => i.label), reqItems(() => true, 'top').map((i) => i.label), '項目順序＝reqItems');
  assert.deepEqual(items.map((i) => i.label), ['快速簡報', '問答釐清', '完整規格', '規格＋全自動開發']);
  for (const it of items) assert.ok(!it.track, `${it.label} 不帶 track 欄位（避免 menu() 再記一次）`);
  const want = [['vibe.open', 'openVibe', []], ['grill.open', 'openGrillRuns', []], ['spec.open', 'openSpec', []], ['spec.open', 'openSpec', [{ mode: 'auto' }]]];
  items.forEach((it, i) => {
    log.length = 0;
    it.fn();
    assert.deepEqual(log, [['track', want[i][0]], [want[i][1], want[i][2]]], `${it.label}：track 一次且在開面板之前`);
  });
  // 閘控關閉的項目不出現（只開 grill）
  const reqMenu2 = makeReqMenu({ bg: (k) => k === 'grill.grill-btn', menu: (_x, _y, it) => { items = it; }, track() {}, openVibe() {}, openGrillRuns() {}, openSpec() {} });
  reqMenu2(0, 0, 'top');
  assert.deepEqual(items.map((i) => i.label), ['問答釐清']);
  // 邊界：track id 都在 USAGE_IDS，USAGE_IDS 仍 30 個
  return import('../core/usage.js').then(({ USAGE_IDS }) => {
    assert.equal(USAGE_IDS.length, 30);
    for (const id of ['vibe.open', 'grill.open', 'spec.open']) assert.ok(USAGE_IDS.includes(id), id);
  });
});

test('AC2.3 檢查點：lazyCall 載入失敗只 toast、選單已關、track 一次，下次再點可以重試', async () => {
  // 極簡假 DOM：只夠真的 layer.js menu() 跑
  class N {
    constructor(t) { this.tagName = String(t).toUpperCase(); this.nodes = []; this.listeners = {}; this.attrs = {}; this.style = {}; this.dataset = {}; this.className = ''; this.parent = null; const s = this; this.classList = { add: (...c) => { s.className = [...new Set([...s.className.split(' ').filter(Boolean), ...c])].join(' '); }, remove: (...c) => { s.className = s.className.split(' ').filter((x) => x && !c.includes(x)).join(' '); }, toggle() {}, contains: (x) => s.className.split(' ').includes(x) }; }
    get children() { return this.nodes.filter((n) => n instanceof N); }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    removeEventListener() {}
    append(...c) { for (const x of c) { if (x instanceof N) x.parent = this; this.nodes.push(x); } }
    replaceChildren(...c) { this.nodes = []; this.append(...c); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    remove() { if (this.parent) { this.parent.nodes = this.parent.nodes.filter((n) => n !== this); this.parent = null; } }
    contains() { return false; }
    getBoundingClientRect() { return { width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 }; }
    click() { for (const f of this.listeners.click || []) f({ target: this }); }
  }
  globalThis.Node = N;
  globalThis.document = { createElement: (t) => new N(t), createElementNS: (_n, t) => new N(t), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: new N('body'), documentElement: new N('html') };
  globalThis.window = { addEventListener() {} };
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.getComputedStyle = () => ({ zoom: '1' });
  globalThis.innerWidth = 1000; globalThis.innerHeight = 800;
  const { menu } = await import('../web/js/ui/layer.js');
  const { createLazy } = await import('../web/js/lazy-map.js');
  const menus = () => document.body.children.filter((c) => c.classList.contains('menu'));
  // lazy.js 的 lazyCall 原文，接假 panels 與假 toast
  const lazySrc = read('v2/web/js/lazy.js').split('\n').find((l) => l.startsWith('export const lazyCall = '));
  assert.ok(lazySrc, 'lazy.js 有 lazyCall');
  let fail = true; const opened = []; const toasts = []; const tracks = [];
  const panels = { spec: createLazy(async () => { if (fail) throw new Error('boom'); return { openSpec: (...a) => opened.push(a) }; }) };
  const lazyCall = sandbox(`${lazySrc.replace('export ', '')}\nreturn lazyCall;`, { panels, toast: (m, o) => toasts.push([m, o]) });
  const openSpec = (...a) => lazyCall('spec', 'openSpec', ...a);
  const reqMenu = makeReqMenu({ bg: (k) => k === 'spec.spec-btn', menu, track: (id) => tracks.push(id), openVibe() {}, openGrillRuns() {}, openSpec });
  reqMenu(0, 0, 'top');
  assert.equal(menus().length, 1, '選單開著');
  const btn = menus()[0].children.find((c) => c.tagName === 'BUTTON');
  btn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(menus().length, 0, '選單已關');
  assert.deepEqual(tracks, ['spec.open'], 'track 仍只記一次');
  assert.equal(toasts.length, 1, '只 toast 一次');
  assert.ok(toasts[0][0].startsWith('載入失敗，請再試一次'), toasts[0][0]);
  assert.deepEqual(opened, [], '沒開成面板');
  // 下次再點可以重試
  fail = false;
  reqMenu(0, 0, 'top');
  menus()[0].children.find((c) => c.tagName === 'BUTTON').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(opened, [[]], '重試後開成 openSpec()');
  assert.deepEqual(tracks, ['spec.open', 'spec.open']);
  // 邊界：選單已開時再按需求鈕 → 畫面上只有一份 .menu
  reqMenu(0, 0, 'top'); reqMenu(0, 0, 'top');
  assert.equal(menus().length, 1, '只有一份 .menu');
  // reqVisible 與 reqItems 一致（全關 → 不顯示）
  assert.equal(reqVisible(() => false, 'top'), false);
});

// ── S5：空白頁與手機「更多」收成同一個需求入口（AC5.1、AC5.2）──
// 極簡假 h：回 { sel, on, kids }（false／null 子節點丟掉、陣列攤平），withIcon 直接回文字
function fakeH(sel, attrs, ...kids) {
  if (attrs && (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.sel)) { kids.unshift(attrs); attrs = null; }
  const flat = kids.flat(Infinity).filter((k) => k != null && k !== false);
  return { sel, on: attrs?.on || {}, kids: flat };
}
const textOf = (n) => (typeof n === 'string' ? n : n.kids.map(textOf).join(''));
const ALL_ON = () => true;
// 在假作用域跑 renderEmpty：回 { row 的按鈕們, calls }；reqMenu／track 都是記錄用替身
function runEmpty({ bg = ALL_ON, on = ALL_ON } = {}) {
  const calls = { track: [], req: [] };
  let kids = null;
  const box = { replaceChildren: (...c) => { kids = c; } };
  const fn = sandbox(`${fnSrc(app(), /^function renderEmpty\(\)/m)}\nreturn renderEmpty;`, {
    $: () => box, T: { tabs: [] }, S: { app: { openTabs: [] }, byId: new Map() }, WIN: { extra: false }, h: fakeH,
    withIcon: (_i, t) => t, keyHint: (s) => s, plug: { on, bg }, noAgent: false, NO_AGENT_TEXT: 'x',
    track: (id) => calls.track.push(id), reqVisible, reqMenu: (...a) => calls.req.push(a), renderHome: () => 'HOME',
    openNewConversation() {}, openPalette() {}, openKnowledge() {},
  });
  fn();
  const row = kids.find((k) => k && k.sel === 'div.row');
  return { kids, buttons: row.kids, calls };
}
const clickEl = { getBoundingClientRect: () => ({ left: 12, right: 80, top: 4, bottom: 36 }) };

test('AC5.1 空白頁收成單一需求入口、reqMenu(…,\'empty\') 對應 ENTRIES \'req.menu\'、入口本身不 track、其他入口順序不變', async () => {
  const a = app();
  const re = fnSrc(a, /^function renderEmpty\(\)/m);
  // (5) renderEmpty 原始碼恰一個 reqMenu(…,'empty')，沒有舊兩顆
  assert.equal((re.match(/\breqMenu\([^)]*'empty'\)/g) || []).length, 1, "renderEmpty 恰一個 reqMenu(…,'empty')");
  assert.ok(!re.includes('需求簡報') && !re.includes('需求規格') && !re.includes('empty-vibe') && !re.includes('empty-spec'), '沒有舊的需求簡報、需求規格兩顆');
  // (1) 三包全開：入口依序＝新對話、搜尋、知識庫、需求；renderHome() 照舊 append 在後面
  const full = runEmpty();
  assert.deepEqual(full.buttons.map(textOf), ['新對話', '搜尋（Ctrl+K）', '知識庫', '需求']);
  assert.equal(full.kids[full.kids.length - 1], 'HOME', 'renderHome() 照舊 append 在最後');
  // (2) 點「需求」→ reqMenu(x, y, 'empty')，入口本身 track 0 次
  const req = full.buttons[3];
  req.on.click({ currentTarget: clickEl });
  assert.deepEqual(full.calls.req, [[12, 40, 'empty']]);
  assert.deepEqual(full.calls.track, [], '需求入口本身不 track');
  // 傳給 menu() 的項目 label＝reqItems(plug.bg,'empty')，含問答釐清
  let items = null;
  const real = makeReqMenu({ menu: (_x, _y, it) => { items = it; }, track() {}, openVibe() {}, openGrillRuns() {}, openSpec() {} });
  real(12, 40, 'empty');
  assert.deepEqual(items.map((i) => i.label), reqItems(ALL_ON, 'empty').map((i) => i.label));
  assert.ok(items.some((i) => i.label === '問答釐清'), '含問答釐清');
  // 邊界：三包全關 → 沒有需求入口，其他入口順序與 track 不變
  const none = runEmpty({ bg: () => false });
  assert.deepEqual(none.buttons.map(textOf), ['新對話', '搜尋（Ctrl+K）', '知識庫']);
  for (const b of none.buttons) b.on.click({ currentTarget: clickEl });
  assert.deepEqual(none.calls.track, ['tab.new', 'palette.open', 'kb.open']);
  assert.deepEqual(none.calls.req, []);
  // 邊界：只開 grill → 需求入口在、選單只有問答釐清
  const onlyGrill = (k) => k === 'grill.grill-btn';
  const g = runEmpty({ bg: onlyGrill });
  assert.equal(textOf(g.buttons[3]), '需求');
  makeReqMenu({ bg: onlyGrill, menu: (_x, _y, it) => { items = it; }, track() {}, openVibe() {}, openGrillRuns() {}, openSpec() {} })(0, 0, 'empty');
  assert.deepEqual(items.map((i) => i.label), ['問答釐清']);
  // (3)(4)(7) ENTRIES.empty 與快照；t011 兩份相等且 empty 段用 label「需求」
  const reg = await import('../web/js/action-registry-map.js');
  assert.deepEqual(reg.entriesFor('empty'), ['tab.new', 'palette.open', 'kb.open', 'req.menu', 'conv.resume']);
  assert.deepEqual(JSON.parse(read('v2/test/fixtures/t038/plugin-commands.snap.json')).entries.empty, ['tab.new', 'palette.open', 'kb.open', 'req.menu', 'conv.resume']);
  const s1 = JSON.parse(read('v2/test/t011-entries.snap.json')), s2 = JSON.parse(read('v2/test/t011-entries.after.json'));
  assert.deepEqual(s1.empty, ['新對話', '搜尋（Ctrl+K）', '知識庫', '需求']);
  assert.deepEqual(s2, s1, '兩份 t011-entries 相等');
  // 失敗檢查點：'req.menu' 排在 conv.resume 之後（位置不一致）→ 和原始碼抽出的順序不同
  assert.notDeepEqual(['tab.new', 'palette.open', 'kb.open', 'conv.resume', 'req.menu'], reg.entriesFor('empty'));
  // 失敗檢查點：入口 onclick 若呼叫 track → 原始碼斷言抓得到
  assert.ok(/\btrack\(/.test("click: (e) => { track('x'); reqMenu(1, 2, 'empty'); }"));
  assert.ok(!/\btrack\b/.test(re.slice(re.indexOf("reqVisible(plug.bg, 'empty')"), re.indexOf("'需求'") + 5)), '需求入口那段沒有 track');
  // 其他入口：USAGE_IDS 不新增，'req.menu' 不是 usage id
  const { USAGE_IDS } = await import('../core/usage.js');
  assert.equal(USAGE_IDS.length, 30);
  assert.ok(!USAGE_IDS.includes('req.menu'));
  for (const id of reg.entriesFor('empty').filter((x) => x !== 'req.menu')) assert.ok(USAGE_IDS.includes(id), id);
});

// 在假作用域跑 moreMenu：回 menu() 收到的項目與座標
function runMore({ bg = ALL_ON, on = ALL_ON } = {}) {
  const menus = [], req = [];
  const ms = { hidden: true, disabled: false, selectedOptions: [{}], value: '', children: [] };
  const fn = sandbox(`${fnSrc(app(), /^function moreMenu\(/m)}\nreturn moreMenu;`, {
    $: () => ms, peerMoreItem: () => null, plug: { on, bg }, reqVisible, menu: (...a) => menus.push(a),
    reqMenu: (...a) => req.push(a), openNewConversation() {}, openKnowledge() {}, run() {}, openFeedback() {}, track() {},
  });
  fn(fakeEl('#more-btn'));
  return { menus, req, items: menus[0][2].filter((i) => i && i !== 'sep') };
}

test('AC5.2 手機隱藏 #req-btn、更多收成一項需求二層選單 reqMenu(…,\'more\') 對應 ENTRIES \'req.menu\'', async () => {
  // (1) 手機隱藏規則（依 <link> 順序串接 CSS），第 13、14、25、29 行原文不變
  const WS = await import('./web-src.js');
  const css = WS.css();
  assert.ok(css.includes('\n  #req-btn, #model-sel { display: none; }'));
  const mobSrc = read('v2/web/css/mobile.css');
  for (const old of OLD) assert.ok(!mobSrc.includes(`#${old}`), `mobile.css 不含 #${old}`); // spec.css／settings.css 的舊選擇器留給 S6
  const mob = mobSrc.split('\n');
  assert.equal(mob[12].trim(), 'button, select { min-height: 44px; }');
  assert.equal(mob[13].trim(), 'button.icon, button.chip, .palette .it .pt, .nc-it .star { min-width: 44px; }');
  assert.equal(mob[24].trim(), '#palette-btn { flex: 1 1 44px; min-width: 44px; }');
  assert.equal(mob[28].trim(), '#palette-btn, #usage { min-height: 30px; height: 30px; padding-top: 0; padding-bottom: 0; align-self: center; }');
  // (4) moreMenu 原始碼恰一個 reqMenu(…,'more')，沒有舊兩項
  const mm = fnSrc(app(), /^function moreMenu\(/m);
  assert.equal((mm.match(/\breqMenu\([^)]*'more'\)/g) || []).length, 1, "moreMenu 恰一個 reqMenu(…,'more')");
  assert.ok(!mm.includes('more-vibe') && !mm.includes('more-spec') && !mm.includes("'需求簡報'") && !mm.includes("'需求規格'"));
  // (2) 三包全開：有一項「需求」、舊兩項不在；點下去 reqMenu(x, y, 'more') 與更多選單同位置
  const full = runMore();
  const labels = full.items.map((i) => i.label);
  assert.ok(labels.includes('需求') && !labels.includes('需求簡報') && !labels.includes('需求規格'), labels.join('｜'));
  assert.deepEqual(labels, ['新對話', '知識庫', '待辦', '需求', '回報問題／提供意見']);
  full.items.find((i) => i.label === '需求').fn();
  assert.deepEqual(full.req, [[full.menus[0][0], full.menus[0][1], 'more']], '座標與更多選單相同');
  assert.deepEqual(full.req[0].slice(0, 2), [80, 40]);
  // 第二層 label＝reqItems(plug.bg,'more')，三包全開 4 項含問答釐清
  let items = null;
  makeReqMenu({ menu: (_x, _y, it) => { items = it; }, track() {}, openVibe() {}, openGrillRuns() {}, openSpec() {} })(80, 40, 'more');
  assert.deepEqual(items.map((i) => i.label), reqItems(ALL_ON, 'more').map((i) => i.label));
  assert.equal(items.length, 4);
  assert.ok(items.some((i) => i.label === '問答釐清'));
  // 邊界：more 表面的 gate 全關 → 不出現需求項，其餘不變
  const none = runMore({ bg: () => false });
  assert.deepEqual(none.items.map((i) => i.label), ['新對話', '知識庫', '待辦', '回報問題／提供意見']);
  // (3) ENTRIES.more 與快照；(5) t011 快照沒有 more 段，兩份仍相等
  const reg = await import('../web/js/action-registry-map.js');
  assert.deepEqual(reg.entriesFor('more'), ['tab.new', 'kb.open', 'issues', 'req.menu', 'feedback.open']);
  assert.deepEqual(JSON.parse(read('v2/test/fixtures/t038/plugin-commands.snap.json')).entries.more, ['tab.new', 'kb.open', 'issues', 'req.menu', 'feedback.open']);
  assert.deepEqual(JSON.parse(read('v2/test/t011-entries.after.json')), JSON.parse(read('v2/test/t011-entries.snap.json')));
  // 失敗檢查點：有兩個 reqMenu(…,'more') 呼叫 → 「恰一個」斷言抓得到
  assert.equal((`${mm}\n reqMenu(1, 2, 'more');`.match(/\breqMenu\([^)]*'more'\)/g) || []).length, 2);
  // 更多選單的需求項本身不 track
  assert.ok(!/\btrack\b/.test(mm.split('\n').find((l) => /reqMenu\(/.test(l))), '需求項本身不 track');
});

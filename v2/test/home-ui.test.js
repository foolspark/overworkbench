// 工作區首頁畫面（web/js/ui/home.js）與空白頁接線（app.js renderEmpty、bus、可見判準；T-041 S3）。
// 沒有 DOM：home.js 與資料層的 import 換成注入的假模組、在沙盒執行；renderEmpty 從原始碼切出本體放進假作用域。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as homeMap from '../web/js/home-map.js';
import { emptyRecent } from '../web/js/sidebar-map.js';
import { entriesFor } from '../web/js/action-registry-map.js';
import { reqVisible } from '../web/js/req-map.js';
const ENTRIES = { empty: entriesFor('empty') };

const here = path.dirname(fileURLToPath(import.meta.url));
const WEBJS = path.join(here, '..', 'web', 'js');
const rd = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');
const APP = rd(WEBJS, 'app.js');
const HOME_FILE = path.join(WEBJS, 'ui', 'home.js');
const WT_SRC = rd(WEBJS, 'ui', 'worktasks.js');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const body = (name) => { const m = new RegExp(`^function ${name}\\(.*?\\n\\}\\n`, 'ms').exec(APP); assert.ok(m, name); return m[0]; };
const dirKey = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

// ── 極簡節點：只記標籤、class、子節點、click ──
class N {
  constructor(sel) { const [tag, ...rest] = sel.split(/(?=[.#])/); this.tag = tag || 'div'; this.cls = rest.filter((r) => r[0] === '.').map((r) => r.slice(1)); this.kids = []; this.on = {}; this.attrs = {}; }
  append(...c) { for (const x of c) if (x != null && x !== false) this.kids.push(x); }
  replaceChildren(...c) { this.kids = []; this.append(...c); }
  get text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text)).join(''); }
  all(pred, out = []) { for (const k of this.kids) if (k instanceof N) { if (pred(k)) out.push(k); k.all(pred, out); } return out; }
  click() { this.on.click?.({}); }
}
const h = (sel, attrs, ...kids) => {
  const n = new N(sel);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof N || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'on') Object.assign(n.on, v); else n.attrs[k] = v; }
  const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else n.kids.push(c instanceof N ? c : String(c)); };
  kids.forEach(add);
  return n;
};
const withIcon = (_name, text) => h('span.il', text);
const ago = (ms) => (ms ? `t${ms}` : '');

/** 把 ES module 的 import 換成注入的假模組、export 去掉，放進沙盒執行，回傳 export 的成員 */
function loadModule(src, mods) {
  const code = src
    .replace(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';?/gm, (_m, names, from) => `const {${names.replace(/\bas\b/g, ':')}} = __m['${from}'];`)
    .replace(/^export\s+(async\s+function|function|const|let)/gm, '$1');
  const names = [...src.matchAll(/^export\s+(?:async\s+function|function|const|let)\s+(\w+)/gm)].map((m) => m[1]);
  for (const m of src.matchAll(/^import\s+\{[^}]*\}\s+from\s+'([^']+)'/gm)) assert.ok(mods[m[1]], `沙盒少了假模組 ${m[1]}`);
  return new Function('__m', `${code}\nreturn { ${names.join(', ')} };`)(mods);
}

const D = 'C:\\Proj\\A';
const conv = (n, extra = {}) => ({ id: `c${n}`, title: `對話${n}`, project: 'A', cwd: D, state: 'recent', mtimeMs: n, handoff: { next: `下一步${n}` }, ...extra });
const okTriage = (over = {}) => ({ ok: true, file: 'f.json', result: { at: '2026-12-30T00:00:00Z', ai: { status: 'done', order: [{ title: '甲' }, { title: '乙' }, { title: '丙' }, { title: '丁' }] }, ...over }, compare: null, job: null });
const okSpecs = { ok: true, runs: [{ id: 'r1', title: '規格一', project: D, status: 'running' }, { id: 'r2', title: '別處', project: 'C:\\other', status: 'running' }] };

/**
 * 組一套首頁：真的 worktasks 資料層（假 api／bus／plug）＋ home.js ＋ 從 app.js 切出的 renderEmpty 與 bus 接線行。
 * get(url) 回 Promise；預設照 answers 回應。
 */
function world({ convs = [conv(1), conv(2), conv(3)], tabs = [], extra = false, noAgent = false, answers = {}, reject = false, loaded = true } = {}) {
  const log = { gets: [], posts: [], track: [], opened: [], task: [], ensure: 0, home: 0 };
  const handlers = new Map();
  const bus = { on: (t, fn) => { (handlers.get(t) || handlers.set(t, []).get(t)).push(fn); return () => {}; }, emit: (t, d) => { for (const f of handlers.get(t) || []) f(d); } };
  const api = {
    get: (url) => { log.gets.push(url); if (reject) return Promise.reject(new Error('net')); const k = Object.keys(answers).find((p) => url.startsWith(p)); return Promise.resolve(k ? answers[k] : { ok: false }); },
    post: (url) => { log.posts.push(url); return Promise.resolve({ ok: true }); },
  };
  const plug = { on: () => true, bg: () => true };
  const wt = loadModule(WT_SRC, { '../api.js': { api, bus }, '../store.js': { plug, dirKey } });
  wt.setVisibleProbe(() => true);
  if (loaded) wt.markConvsLoaded();
  const S = { convs, app: { openTabs: convs.map((c) => c.id) }, byId: new Map(convs.map((c) => [c.id, c])) };
  const T = { tabs };
  const track = (id) => log.track.push(id);
  const openConversation = (c) => { log.opened.push({ id: c.id, after: log.track.length }); };
  const wtFake = { ...wt, ensure: (d) => { log.ensure++; return wt.ensure(d); } };
  const home = loadModule(fs.readFileSync(HOME_FILE, 'utf8'), {
    '../util.js': { h, withIcon, ago, icon: () => h('span.icon') },
    '../store.js': { S, plug, dirKey },
    '../sidebar-map.js': { emptyRecent },
    '../home-map.js': homeMap,
    '../tabs.js': { openConversation, activeTab: () => (T.tabs.length ? T.tabs[0] : null), T },
    '../track.js': { track },
    './worktasks.js': wtFake,
    './inspector.js': { openTaskTab: (d) => log.task.push(d) },
  });
  const box = new N('div#empty');
  const deps = {
    $: (s) => (s === '#empty' ? box : null), T, S, WIN: { extra }, h, withIcon, keyHint: (s) => s, plug, noAgent, NO_AGENT_TEXT: '還沒有啟用任何 agent',
    track, openNewConversation() {}, openPalette() {}, openKnowledge() {}, openVibe() {}, openSpec() {}, openConversation, emptyRecent, ago,
    reqVisible, reqMenu() {}, // 依據 T-042（S5）：空白頁的需求入口
    renderHome: () => { log.home++; return home.renderHome(); },
  };
  const renderEmptyRaw = new Function(...Object.keys(deps), `${body('renderEmpty')}\nreturn renderEmpty;`)(...Object.values(deps));
  let renders = 0;
  const renderEmpty = () => { renders++; return renderEmptyRaw(); };
  // app.js 的接線行原樣執行：bus.on('worktasks', renderEmpty)
  const wireLine = APP.split('\n').find((l) => l.includes("bus.on('worktasks'"));
  assert.ok(wireLine, "app.js 有 bus.on('worktasks'");
  new Function('bus', 'renderEmpty', wireLine)(bus, renderEmpty);
  const homeNode = () => box.kids.find((k) => k instanceof N && k.cls.includes('home')) || null;
  const sections = () => (homeNode() ? homeNode().kids.filter((k) => k instanceof N && k.tag === 'section').map((k) => k.cls.find((c) => c.startsWith('home-') && c !== 'home-sec')) : []);
  const sec = (name) => homeNode()?.kids.find((k) => k instanceof N && k.cls.includes(name)) || null;
  return { log, bus, wt, S, T, box, renderEmpty, home, homeNode, sections, sec, get renders() { return renders; }, resetRenders() { renders = 0; } };
}
const settle = () => new Promise((r) => setImmediate(r));

test('AC1.2 renderEmpty 保留入口並由 home.js 畫四區', async () => {
  assert.ok(fs.existsSync(HOME_FILE), 'ui/home.js 存在');
  const HOME = fs.readFileSync(HOME_FILE, 'utf8');
  const re = body('renderEmpty');
  // (1) track 順序＝ENTRIES.empty
  // 依據 T-042（S5）：reqMenu(…,'empty') 在該位置記成 'req.menu'（與 action-registry.test.js 同一規則）
  const ids = [...re.matchAll(/track\('([^']+)'\)|(reqMenu\([^)]*'empty'\))/g)].map((m) => (m[2] ? 'req.menu' : m[1])).filter((x, i, a) => a.indexOf(x) === i);
  assert.deepEqual(ids, ENTRIES.empty);
  // 依據 T-042（S5）：vibe.open、spec.open 兩顆收成一個需求入口 'req.menu'（本身不 track），click 6 → 5
  assert.deepEqual(ENTRIES.empty, ['tab.new', 'palette.open', 'kb.open', 'req.menu', 'conv.resume']);
  // (2) click: 恰好 5 個
  assert.equal((re.match(/click: /g) || []).length, 5, 'renderEmpty 本體 click: 5 個');
  // (3) 不再含清單，改 append renderHome()
  assert.ok(!re.includes('div.conv') && !re.includes('recent.map'), '本體不含 emptyRecent 清單節點');
  assert.ok(re.includes('renderHome()'), '本體 append renderHome() 的回傳值');
  // (4) 兩個測試檔的 renderEmpty hash 一致且等於新本文
  const ar = rd(here, 'action-registry.test.js'), fb = rd(here, 't040-feedback-topbar.test.js');
  const now = sha(re);
  assert.ok(ar.includes(`renderEmpty: '${now}'`), `action-registry 的 renderEmpty hash 是 ${now}`);
  assert.ok(ar.includes('依據 T-041（D3 解凍）'), 'action-registry 註明依據');
  assert.ok(fb.includes(`renderEmpty: '${now}'`), 't040-feedback-topbar 同一串 hash');
  assert.ok(fb.includes('依據 T-041（D3 解凍）'), 't040-feedback-topbar 註明依據');
  assert.notEqual(now, '6a9f0f62082fc29e');
  // renderEmpty 2b30cb9bc8e7906b → a3869ea436a833e3：依據 T-042（S5），空白頁兩顆收成一個需求入口（與 action-registry、t040-feedback-topbar 同一串）
  assert.equal(now, 'a3869ea436a833e3');
  // (5) applyPlugins、moreMenu
  // applyPlugins 0647d5491c06a370 → f4d11050d9ffd2df：依據 T-042（S4），頂列三顆需求鈕收成 #req-btn（與 action-registry.test.js 同一串）
  assert.equal(sha(body('applyPlugins')), 'f4d11050d9ffd2df');
  // moreMenu 8046fa8c5f6984d1 → e9b58d105755a6eb：依據 T-042（S5），more-vibe／more-spec 收成一項需求
  assert.equal(sha(body('moreMenu')), 'e9b58d105755a6eb');
  // (8) 不 POST、不 openTriage、不 import 需求／盤點面板或子檔
  assert.ok(!HOME.includes('POST'), "home.js 不含 'POST'");
  assert.ok(!HOME.includes('openTriage'), 'home.js 不含 openTriage');
  const banned = new RegExp('(^|/)(spec|' + 'tri' + 'age)(\\.js$|/)');
  for (const m of HOME.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)) assert.ok(!banned.test(m[1]), `home.js 不 import ${m[1]}`);
  assert.ok(!/\bimport\(/.test(HOME), 'home.js 沒有動態 import');
  assert.match(HOME, /^export function renderHome\(\)/m);

  // 有資料：四區依序、清單項目點擊先 track 一次再開對話、最近對話不含接著上次
  const w = world({ answers: { '/api/issues/triage': okTriage(), '/api/spec/runs': okSpecs } });
  w.renderEmpty(); await settle(); w.renderEmpty();
  assert.deepEqual(w.sections(), ['home-last', 'home-triage', 'home-spec', 'home-recent']);
  const order = w.box.kids.map((k) => (k instanceof N ? (k.tag === 'h2' ? 'h2' : k.cls.includes('home') ? 'home' : k.cls.join('.')) : k));
  assert.deepEqual(order, ['h2', 'row', 'row', 'home'], '標題、入口列、恢復鈕、首頁');
  assert.equal(w.homeNode().tag, 'div');
  const lastItems = w.sec('home-last').all((n) => n.cls.includes('conv'));
  const restItems = w.sec('home-recent').all((n) => n.cls.includes('conv'));
  assert.equal(lastItems.length, 1);
  assert.deepEqual(restItems.map((n) => n.text.slice(0, 3)), ['對話2', '對話3'], '最近對話不含接著上次那一筆');
  assert.ok(!w.sec('home-recent').text.includes('對話1'));
  assert.match(lastItems[0].text, /A・t1・下一步1/, '專案・時間・下一步');
  assert.equal(w.sec('home-triage').all((n) => n.cls.includes('home-row')).length, 3, '盤點最多 3 列');
  assert.match(w.sec('home-triage').text, /A/, '盤點標題含目錄名');
  assert.match(w.sec('home-triage').text, /2026-12-30|t\d+/, '盤點標題含結果時間');
  assert.match(w.sec('home-spec').text, /規格一/); assert.ok(!w.sec('home-spec').text.includes('別處'));
  w.log.track.length = 0; w.log.opened.length = 0;
  restItems[0].click();
  assert.deepEqual(w.log.track, ['conv.resume'], '點清單項目 track 恰好 1 次');
  assert.deepEqual(w.log.opened, [{ id: 'c2', after: 1 }], '先 track 再開對話');
  assert.equal(w.log.posts.length, 0, '不 POST');

  // 檢查點：WIN.extra → 沒有恢復鈕，接著上次與最近對話照畫
  const ex = world({ extra: true });
  ex.renderEmpty();
  assert.ok(!ex.box.text.includes('恢復上次開著的'), 'WIN.extra 不畫恢復鈕');
  assert.ok(ex.sections().includes('home-last') && ex.sections().includes('home-recent'));

  // 檢查點：零啟用 agent → NO_AGENT_TEXT，不呼叫 renderHome
  const na = world({ noAgent: true });
  na.renderEmpty();
  assert.ok(na.box.text.includes('還沒有啟用任何 agent'));
  assert.equal(na.log.home, 0, 'noAgent 不呼叫 renderHome');
  assert.equal(na.homeNode(), null);

  // 檢查點：emptyRecent 只有 1 筆 → 接著上次 1 筆、沒有最近對話
  const one = world({ convs: [conv(1)] });
  one.renderEmpty();
  assert.ok(one.sections().includes('home-last'));
  assert.ok(!one.sections().includes('home-recent'), '最近對話 section 不產生');

  // 檢查點：沒有已存盤點結果 → 尚未盤點＋按鈕呼叫 openTaskTab(目錄)，POST 0 次
  const none = world({ answers: { '/api/issues/triage': { ok: true, file: null, result: null, compare: null, job: null }, '/api/spec/runs': { ok: true, runs: [] } } });
  none.renderEmpty(); await settle();
  assert.equal(none.wt.peek(D).triage.loaded, true); assert.equal(none.wt.peek(D).triage.at, null);
  const tri = none.sec('home-triage');
  assert.ok(tri, '盤點區出現');
  assert.ok(tri.text.includes('尚未盤點'));
  const btn = tri.all((n) => n.tag === 'button');
  assert.equal(btn.length, 1, '一顆按鈕');
  btn[0].click();
  assert.deepEqual(none.log.task, [D], '按鈕呼叫 openTaskTab(工作區目錄)');
  assert.equal(none.log.posts.length, 0);
  assert.equal(none.log.gets.filter((u) => u.startsWith('/api/issues/triage')).length, 1, '只 GET 一次');
  assert.ok(!none.sections().includes('home-spec'), 'spec 沒有進行中 → 不產生');

  // 檢查點：有結果但 items 空 → 不產生、沒有尚未盤點
  const emp = world({ answers: { '/api/issues/triage': okTriage({ ai: { status: 'done', order: [] } }) } });
  emp.renderEmpty(); await settle();
  assert.ok(!emp.sections().includes('home-triage')); assert.ok(!emp.box.text.includes('尚未盤點'));

  // 檢查點：ai.status failed → 不產生、沒有尚未盤點
  const fl = world({ answers: { '/api/issues/triage': okTriage({ ai: { status: 'failed', order: [{ title: 'x' }] } }) } });
  fl.renderEmpty(); await settle();
  assert.ok(!fl.sections().includes('home-triage')); assert.ok(!fl.box.text.includes('尚未盤點'));

  // GAP-5：伺服器實際存的成功狀態是 'ok'，與 'done' 一樣畫出盤點區
  assert.equal(homeMap.triageState({ loaded: true, at: '2026-12-01T00:00:00Z', status: 'ok', items: [{ title: 'x' }] }), 'ready');
  const okw = world({ answers: { '/api/issues/triage': okTriage({ ai: { status: 'ok', order: [{ title: '真資料' }] } }) } });
  okw.renderEmpty(); await settle(); okw.renderEmpty();
  assert.ok(okw.sections().includes('home-triage')); assert.match(okw.sec('home-triage').text, /真資料/);

  // 檢查點：有分頁 → 直接 return，renderHome 0 次、ensure 0 次
  const tb = world({ tabs: [{ id: 't1', cwd: D }] });
  tb.renderEmpty();
  assert.equal(tb.log.home, 0); assert.equal(tb.log.ensure, 0); assert.equal(tb.box.kids.length, 0);
});

test('AC1.3 首頁 boot 載入中不閃空狀態、資料到達重畫且 fetch 失敗靜默', async () => {
  const unhandled = [];
  const onU = (e) => unhandled.push(e);
  process.on('unhandledRejection', onU);
  try {
    // boot 中：convs 還沒載入、api 一律 reject
    const b = world({ loaded: false, reject: true });
    assert.equal(b.wt.convsLoaded(), false);
    b.renderEmpty(); await settle();
    assert.deepEqual(b.sections(), [], '載入中四區都不產生');
    assert.ok(!b.box.text.includes('尚未盤點'));
    // convs 載入完成
    b.wt.markConvsLoaded();
    assert.equal(b.wt.convsLoaded(), true);
    b.renderEmpty(); await settle(); await settle(); b.renderEmpty();
    assert.deepEqual(b.sections(), ['home-last', 'home-recent'], 'fetch reject：盤點與 spec 不產生，其餘照畫');
    assert.ok(!b.box.text.includes('尚未盤點'));

    // 資料到達：bus.emit('worktasks') → renderEmpty 重呼叫 1 次，盤點照快取畫出
    const g = world({ answers: { '/api/issues/triage': okTriage(), '/api/spec/runs': okSpecs } });
    g.renderEmpty(); await settle();
    const gets = g.log.gets.length;
    g.resetRenders();
    g.bus.emit('worktasks', { dir: D });
    assert.equal(g.renders, 1, 'emit 後 renderEmpty 重呼叫 1 次');
    assert.ok(g.sections().includes('home-triage'), '盤點區照快取畫出');
    assert.equal(g.log.gets.length, gets, '已快取不再 GET');
    // 斷線重連：快取保留，重畫後相同
    const before = g.box.text;
    g.bus.emit('ws-close'); g.bus.emit('ws:hello', {}); g.renderEmpty();
    assert.equal(g.box.text, before, '重連後內容相同');
    assert.equal(g.log.gets.length, gets);

    // 檢查點：spec runs {ok:false} → spec 不產生、其他照畫
    const sf = world({ answers: { '/api/issues/triage': okTriage(), '/api/spec/runs': { ok: false } } });
    sf.renderEmpty(); await settle(); sf.renderEmpty();
    assert.deepEqual(sf.sections(), ['home-last', 'home-triage', 'home-recent']);

    // 檢查點：有分頁時 emit → renderEmpty 直接 return，#empty 不變
    const tb = world({ tabs: [{ id: 't', cwd: D }] });
    tb.box.replaceChildren('原樣');
    tb.bus.emit('worktasks', { dir: D });
    assert.deepEqual(tb.box.kids, ['原樣']); assert.equal(tb.log.home, 0);

    // 全空（零對話）→ 四區都隱藏
    const z = world({ convs: [] });
    z.renderEmpty(); await settle(); z.renderEmpty();
    assert.deepEqual(z.sections(), []);
    assert.equal(z.log.gets.length, 0, '沒有工作區不發 GET');
  } finally {
    await settle();
    process.off('unhandledRejection', onU);
  }
  assert.deepEqual(unhandled, [], '沒有 unhandledRejection');

  // 原始碼：bus.on('worktasks' 恰好 1 次、不在三個凍結函式內
  assert.equal((APP.match(/bus\.on\('worktasks'/g) || []).length, 1);
  for (const n of ['renderEmpty', 'applyPlugins', 'moreMenu']) assert.ok(!body(n).includes("'worktasks'"), `${n} 本體不含 worktasks 監聽`);
  // setVisibleProbe( 全 repo（v2/web/js，不含測試）恰好 1 次，位在 app.js
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); } else if (e.name.endsWith('.js')) for (const m of fs.readFileSync(p, 'utf8').matchAll(/setVisibleProbe\(/g)) hits.push(path.relative(WEBJS, p).split(path.sep).join('/')); } };
  walk(WEBJS);
  assert.deepEqual(hits, ['app.js'], 'setVisibleProbe( 只在 app.js 呼叫一次');
  for (const n of ['renderEmpty', 'applyPlugins', 'moreMenu']) assert.ok(!body(n).includes('setVisibleProbe') && !body(n).includes('markConvsLoaded'), n);
  // 判準：沒有分頁回 true，有分頁回 taskVisible()
  const line = APP.split('\n').find((l) => l.includes('setVisibleProbe('));
  const expr = line.slice(line.indexOf('setVisibleProbe(')).replace(/;.*$/, '');
  let probe = null; let tv = false;
  const T = { tabs: [] };
  new Function('setVisibleProbe', 'T', 'taskVisible', expr)((f) => { probe = f; }, T, () => tv);
  assert.equal(probe(), true, '沒有分頁回 true');
  T.tabs.push({}); assert.equal(probe(), false, '有分頁回 taskVisible()（false）');
  tv = true; assert.equal(probe(), true, '有分頁回 taskVisible()（true）');
  // markConvsLoaded 在 boot 第一次載完 convs 之後、boot 的 renderEmpty 之前
  const boot = APP.slice(APP.indexOf('async function boot()'));
  const iLoad = boot.indexOf('await Promise.all([loadConvs()'), iMark = boot.indexOf('markConvsLoaded()'), iRender = boot.indexOf('renderEmpty();', iLoad);
  assert.ok(iLoad > 0 && iMark > iLoad && iMark < iRender, 'boot 載完 convs 後呼叫 markConvsLoaded()');
  // convs 先載入：標記後 convsLoaded() 為 true
  const pre = world({ loaded: false }); pre.wt.markConvsLoaded(); assert.equal(pre.wt.convsLoaded(), true);
  // inspector.js 唯讀 export taskVisible
  const insp = rd(WEBJS, 'ui', 'inspector.js');
  assert.match(insp, /^export const taskVisible = \(\) => /m);
});

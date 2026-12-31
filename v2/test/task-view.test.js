// 右欄任務頁精簡整合（T-041 S5）：web/js/ui/tasktab.js 的三個區塊與 inspector.js 的接線。
// 沒有 DOM：inspector.js、任務頁區塊檔與資料層原樣載入，import 換成注入的假模組（沒列到的名字一律是回 null 的假函式），在沙盒執行。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as homeMap from '../web/js/home-map.js';
import * as tabsMap from '../web/js/inspector-tabs-map.js';
import { emptyRecent } from '../web/js/sidebar-map.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(here, '..', 'web', 'js', 'ui');
const rd = (f) => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n');
const TT_FILE = path.join(UI, 'tasktab.js');
const INSP = rd('inspector.js');
const ISS = rd('issues.js');
const WT = rd('worktasks.js');
const count = (s, w) => s.split(w).length - 1;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
// 函式本文：從 `function name(` 到第一個行首的 `}`
function fnBody(src, name) {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `找不到 function ${name}`);
  return src.slice(i, src.indexOf('\n}\n', i) + 2);
}
const dirKey = (d) => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

// ── 極簡節點 ──
class N {
  constructor(sel) { const [tag, ...rest] = sel.split(/(?=[.#])/); this.tag = tag || 'div'; this.cls = rest.filter((r) => r[0] === '.').map((r) => r.slice(1)); this.kids = []; this.on = {}; this.attrs = {}; this.scrollTop = 0; this.rc = 0; }
  append(...c) { for (const x of c) if (x != null && x !== false) this.kids.push(x); }
  appendChild(x) { this.kids.push(x); return x; }
  replaceChildren(...c) { this.rc++; this.kids = []; this.append(...c); }
  get childNodes() { return this.kids; }
  get children() { return this.kids.filter((k) => k instanceof N); }
  get dataset() { return this.attrs.dataset || {}; }
  get text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text)).join(''); }
  all(pred, out = []) { for (const k of this.kids) if (k instanceof N) { if (pred(k)) out.push(k); k.all(pred, out); } return out; }
  querySelector() { return null; }
  addEventListener() {}
  setAttribute() {}
  focus() {}
  click() { this.on.click?.({ stopPropagation() {}, preventDefault() {} }); }
}
const h = (sel, attrs, ...kids) => {
  const n = new N(sel);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof N || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'on') Object.assign(n.on, v); else n.attrs[k] = v; }
  const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else n.kids.push(c instanceof N ? c : String(c)); };
  kids.forEach(add);
  return n;
};
const withIcon = (_n, text) => h('span.il', text);

const stub = (o = {}) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => null) });
/** ES module 的 import 換成注入的假模組、export 去掉；globals 會遮住同名的全域變數 */
function loadModule(src, mods, globals = {}) {
  const code = src
    .replace(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';?/gm, (_m, names, from) => `const {${names.replace(/\bas\b/g, ':')}} = __m['${from}'];`)
    .replace(/^export\s+(async\s+function|function|const|let)/gm, '$1');
  const names = [...src.matchAll(/^export\s+(?:async\s+function|function|const|let)\s+(\w+)/gm)].map((m) => m[1]);
  const all = {};
  for (const m of src.matchAll(/^import\s+\{[^}]*\}\s+from\s+'([^']+)'/gm)) all[m[1]] = mods[m[1]] || stub();
  return new Function('__m', ...Object.keys(globals), `${code}\nreturn { ${names.join(', ')} };`)(all, ...Object.values(globals));
}

const A = '/a';
const okTriage = { ok: true, result: { at: '2026-12-30T00:00:00Z', ai: { status: 'ok', order: [{ title: '甲' }, { title: '乙' }, { title: '丙' }, { title: '丁' }] } }, job: null };
const okSpecs = { ok: true, runs: [1, 2, 3, 4].map((i) => ({ id: `r${i}`, title: `規格${i}`, project: A, status: 'running' })).concat([{ id: 'x', title: '別處', project: '/z', status: 'running' }]) };
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };

/**
 * 組一套右欄：真的 worktasks（假 api／bus／plug）＋ tasktab ＋ inspector.js（其餘依賴是假模組）。
 * tab：作用中分頁（null＝沒有分頁）；off：關掉的插件前綴（'handoff'、'spec'）；shown：右欄是否展開。
 */
function world({ tab = null, conv = null, convs = [], off = [], reject = false, shown = true, issues = {} } = {}) {
  const log = { gets: [], calls: [], intervals: 0 };
  const handlers = new Map();
  const bus = { on: (t, fn) => { (handlers.get(t) || handlers.set(t, []).get(t)).push(fn); return () => {}; }, emit: (t, d) => { for (const f of handlers.get(t) || []) f(d); } };
  const api = {
    get: (url) => { log.gets.push(url); if (reject) return Promise.reject(new Error('net')); return Promise.resolve(url.startsWith('/api/issues/triage') ? okTriage : url.startsWith('/api/spec/runs') ? okSpecs : { ok: false }); },
    post: (url) => { log.calls.push('POST ' + url); return Promise.resolve({ ok: true }); },
  };
  const isOff = (k) => off.some((p) => String(k).startsWith(p + '.'));
  const plug = { on: (k) => !isOff(k) && (k.startsWith('handoff.') || k.startsWith('spec.')), fits: (k) => !isOff(k), bg: () => false, switch: () => true };
  const S = { convs, byId: new Map(conv ? [[conv.id, conv]] : []), issues: new Map(Object.entries(issues).map(([d, v]) => [dirKey(d), v])), actions: { list: [] }, settings: {} };
  const store = stub({ S, plug, dirKey, bgOk: () => false, canLifecycle: () => false, agentCan: () => false });
  const wt = loadModule(WT, { '../api.js': { api, bus }, '../store.js': store });
  const wtFake = { ...wt, ensure: (d) => { log.calls.push('ensure ' + d); return wt.ensure(d); }, invalidate: (d) => { log.calls.push('invalidate ' + d); return wt.invalidate(d); } };
  const tabs = stub({ activeTab: () => tab, tabTitle: () => 'tab', isShell: () => false });
  const util = stub({ h, withIcon, ago: (ms) => `t${ms}`, icon: () => h('span.icon'), debounce: () => () => {}, $: (s) => box[s] });
  const issuesFake = stub({
    issuesFor: (d) => (d ? S.issues.get(dirKey(d)) || null : null),
    renderHandoff: () => h('div.f-handoff', '接續'),
    renderDirIssues: (d) => h('div.f-dirIssues', `待辦・${d.project}`),
    openIssues: (d) => log.calls.push('openIssues ' + d),
  });
  const lazy = { lazyCall: (...a) => { log.calls.push('lazyCall ' + a.join(' ')); return Promise.resolve(); } };
  const handoffFull = { fullNewMenuItem: (c) => (c ? { label: '用詳細接續開新對話', fn: () => log.calls.push('fullnew ' + c.id) } : null) };
  const qc = h('div.quota-card');
  const box = { '#inspector': new N('aside#inspector'), '#usage': new N('button#usage') };
  const tt = fs.existsSync(TT_FILE) ? loadModule(fs.readFileSync(TT_FILE, 'utf8'), {
    '../util.js': util, '../store.js': store, '../tabs.js': tabs, '../lazy.js': lazy, '../sidebar-map.js': { emptyRecent }, '../home-map.js': homeMap,
    './worktasks.js': wtFake, './issues.js': issuesFake, './handoff-full.js': handoffFull,
  }) : {};
  const cls = new Set(shown ? [] : ['no-insp']);
  const document = { visibilityState: 'visible', body: { classList: { contains: (c) => cls.has(c), add: (c) => cls.add(c), remove: (c) => cls.delete(c) } }, addEventListener() {} };
  const insp = loadModule(INSP, {
    '../util.js': util, '../api.js': { api, bus }, '../store.js': store, '../tabs.js': tabs, '../lazy.js': lazy, '../mobile.js': stub({ isMobile: () => false }),
    './issues.js': issuesFake, './quota.js': { quotaCard: () => qc }, './worktasks.js': wtFake, './tasktab.js': stub(tt), '../inspector-tabs-map.js': tabsMap,
  }, { document, MutationObserver: class { observe() {} }, setInterval: () => { log.intervals++; }, requestAnimationFrame: () => {}, window: {}, navigator: {}, localStorage: { getItem: () => null, setItem() {} } });
  insp.wireInspector();
  // 同 app.js 的注入：沒有分頁一律算看得到，有分頁看 taskVisible()
  wt.setVisibleProbe(() => !tab || insp.taskVisible());
  const root = box['#inspector'];
  const panel = (k) => root.kids.find((x) => x instanceof N && x.cls.includes('insp-panel') && x.attrs.dataset?.tab === k);
  const names = (k) => panel(k).kids.map((x) => (typeof x === 'string' ? x : x.cls.find((c) => c.startsWith('f-') || (c.startsWith('tt-') && c !== 'tt-sec') || c === 'insp-empty' || c === 'quota-card' || c === 'dim') || x.cls.join('.')));
  const clickTab = (k) => root.kids.find((x) => x instanceof N && x.cls.includes('insp-tabs')).kids.find((b) => b.attrs.dataset?.tab === k).click();
  const gets = (p) => log.gets.filter((u) => u.startsWith(p)).length;
  return { log, bus, wt, tt, insp, root, panel, names, clickTab, gets, qc, cls, S };
}
const conv1 = { id: 'c1', projectCwd: A, handoff: { next: '下一步' }, state: 'recent' };
const tab1 = { id: 't1', sessionId: 'c1', cwd: A, agent: 'claude', alive: true };
const iss = (d, project) => ({ [d]: { dir: d, project, items: [], stats: { open: 0, total: 0 } } });

test('AC3.3 任務頁經 ensure 觸發抓取、只讀快取、失敗不循環、監聽只註冊一次、盤點鈕失效快取', async () => {
  assert.ok(fs.existsSync(TT_FILE), '新檔 ui/tasktab.js 存在');
  const TT = fs.readFileSync(TT_FILE, 'utf8').replace(/\r\n/g, '\n');
  // ── 原始碼：inspector.js 的請求、存檔、重繪、額度卡數量不變 ──
  assert.equal(count(INSP, 'api.get('), 5, 'inspector.js 的 api.get( 仍是 5 次');
  assert.equal(count(INSP, 'localStorage'), 5, 'localStorage 5 次');
  assert.equal(count(fnBody(INSP, 'renderInspector'), 'replaceChildren('), 1, 'renderInspector 只有一處 replaceChildren');
  assert.equal(count(INSP, 'quotaCard()'), 1, 'quotaCard() 1 次');
  const rb = fnBody(INSP, 'renderInspector');
  for (const w of ['bus.on', 'setInterval', 'setTimeout']) assert.ok(!rb.includes(w), `renderInspector 本體不含 ${w}`);
  const wb = fnBody(INSP, 'wireInspector');
  assert.equal(count(INSP, "bus.on('worktasks'"), 1, "inspector.js 只有 1 次 bus.on('worktasks'");
  assert.equal(count(wb, "bus.on('worktasks'"), 1, "wireInspector 含 bus.on('worktasks'");
  assert.match(wb.split('\n').find((l) => l.includes("bus.on('worktasks'")), /renderInspector\(\)/, 'callback 內呼叫 renderInspector');
  // put 的順序（原始碼第一次出現的位置）：handoff → dirIssues → triage → specs → taskActions
  const at = ['handoff', 'dirIssues', 'triage', 'specs', 'taskActions'].map((n) => INSP.indexOf(`put('${n}'`));
  assert.ok(at.every((x) => x > 0), `五個區塊都有 put：${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'put 順序 handoff、dirIssues、triage、specs、taskActions');
  // tasktab.js：三個 export、ensure 在前、只讀 peek、不發請求
  for (const n of ['triageBlock', 'specsBlock', 'taskActions']) assert.match(TT, new RegExp(`^export function ${n}\\(dir\\)`, 'm'), `export ${n}(dir)`);
  for (const n of ['triageBlock', 'specsBlock']) {
    const b = fnBody(TT, n);
    assert.equal(count(b, 'ensure('), 1, `${n} 本體含 1 次 ensure(`);
    assert.ok(b.indexOf('ensure(') < b.indexOf('peek(dir)'), `${n} 先 ensure 再讀 peek(dir)`);
    assert.ok(!/\bS\.|api\.|fetch\(/.test(b), `${n} 內容只從 peek(dir) 讀`);
  }
  assert.match(fnBody(TT, 'triageBlock'), /triageState\(/, 'triageBlock 依 triageState 決定內容');
  assert.ok(!TT.includes('api.get') && !TT.includes('api.') && !TT.includes('POST'), "tasktab.js 不含 api.get、'POST'");
  assert.match(TT, /import \{[^}]*\bensure\b[^}]*\bpeek\b[^}]*\} from '\.\/worktasks\.js'/);
  const banned = new RegExp('(^|/)(spec|' + 'tri' + 'age)(\\.js$|/)');
  for (const m of TT.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)) assert.ok(!banned.test(m[1]), `tasktab.js 不 import ${m[1]}`);
  // 待辦與接續卡重用 issues.js（抽出的函式）；openIssues 原文不動
  assert.match(INSP, /import \{[^}]*\brenderHandoff\b[^}]*\brenderDirIssues\b[^}]*\} from '\.\/issues\.js'/);
  assert.match(ISS, /^export function openIssueRows\(/m, 'issues.js 抽出 openIssueRows');
  assert.match(fnBody(ISS, 'renderDirIssues'), /openIssueRows\(/, 'renderDirIssues 用抽出的函式');
  const oi = ISS.slice(ISS.indexOf('export function openIssues'), ISS.indexOf('\n}\n', ISS.indexOf('export function openIssues')) + 2);
  assert.equal(sha(oi), 'ed68f75ab8fb872e', 'openIssues（含 draw 與盤點鈕）原文不變');

  // ── 沙盒：有分頁、右欄可見、在 task 頁、快取為空 → 各 1 次 GET；emit 後重畫不再加 ──
  const w = world({ tab: tab1, conv: conv1, issues: iss(A, 'a') });
  w.insp.renderInspector(); // 先畫出頁籤列，才點得到
  assert.equal(w.log.gets.length, 0, '停在狀態頁不抓');
  w.clickTab('task');
  w.insp.renderInspector();
  assert.equal(w.gets('/api/issues/triage?dir='), 1, '1 次 GET /api/issues/triage?dir=');
  assert.equal(w.gets('/api/spec/runs?drift=0'), 1, '1 次 GET /api/spec/runs?drift=0');
  await settle();
  const rc = w.root.rc;
  w.bus.emit('worktasks', { dir: A });
  assert.equal(w.root.rc, rc + 1, "bus 'worktasks' 觸發一次重畫");
  assert.equal(w.log.gets.length, 2, '重畫後 GET 次數不增加');
  assert.deepEqual(w.names('task'), ['f-handoff', 'f-dirIssues', 'tt-triage', 'tt-specs', 'tt-actions'], '任務頁依序：接續卡、待辦、盤點、spec、按鈕');
  const tri = w.panel('task').kids[2];
  assert.equal(tri.all((n) => n.cls.includes('tt-row')).length, homeMap.LIMITS.triage, '盤點最多 3 列');
  assert.equal(w.panel('task').kids[3].all((n) => n.cls.includes('tt-row')).length, homeMap.LIMITS.spec, 'spec 最多 3 筆');
  assert.match(tri.text, /・a/, '盤點標題含目錄名');
  // 盤點鈕：lazyCall 1 次再 invalidate 1 次，POST 不在這裡發
  const btns = w.panel('task').kids[4].kids;
  assert.deepEqual(btns.map((b) => b.text), ['完整清單', '盤點', '詳細接續']);
  w.log.calls.length = 0;
  btns[1].click();
  assert.deepEqual(w.log.calls.filter((c) => !c.startsWith('ensure')), [`lazyCall triage openTriage ${A}`, `invalidate ${A}`], '盤點鈕依序 lazyCall、invalidate');
  btns[0].click(); btns[2].click();
  assert.deepEqual(w.log.calls.slice(-2), [`openIssues ${A}`, 'fullnew c1'], '完整清單開 openIssues、詳細接續開原本的入口');
  // 頁籤標題沒有數量
  const tabsBar = w.root.kids.find((x) => x instanceof N && x.cls.includes('insp-tabs'));
  assert.ok(tabsBar.kids.every((b) => !/\d/.test(b.text)), '頁籤沒有數字');
  // 監聽只註冊一次：多畫幾次也一樣
  for (let i = 0; i < 3; i++) w.insp.renderInspector();
  const rc2 = w.root.rc;
  w.bus.emit('worktasks', { dir: A });
  assert.equal(w.root.rc, rc2 + 1, '監聽只有一份');
  assert.equal(w.log.intervals, 1, 'renderInspector 不新增計時器');
});

test('AC3.3 檢查點（失敗）：api.get 一律 reject → 各只打 1 次、重畫次數有限、不 put triage／specs、不拋例外', async () => {
  const w = world({ tab: tab1, conv: conv1, reject: true });
  w.insp.renderInspector(); w.clickTab('task'); w.insp.renderInspector();
  const rc = w.root.rc;
  await settle();
  assert.equal(w.gets('/api/issues/triage'), 1);
  assert.equal(w.gets('/api/spec/runs'), 1);
  assert.ok(w.root.rc - rc <= 2, `重畫次數不超過 2 次 emit（實得 ${w.root.rc - rc}）`);
  const p = w.wt.peek(A);
  assert.ok(p.triage.error && p.specs.error);
  assert.doesNotThrow(() => w.insp.renderInspector());
  assert.ok(!w.names('task').includes('tt-triage') && !w.names('task').includes('tt-specs'), '錯誤時不 put triage、specs');
  assert.equal(w.gets('/api/issues/triage') + w.gets('/api/spec/runs'), 2, '不形成 render→ensure→emit 循環');
});

test('AC3.3 檢查點（邊界）：右欄收起時 0 次 GET；展開並切到 task 頁後各 1 次', async () => {
  const w = world({ tab: tab1, conv: conv1, shown: false });
  w.insp.renderInspector(); w.clickTab('task'); w.insp.renderInspector();
  assert.equal(w.log.gets.length, 0, '收起時不抓');
  w.cls.delete('no-insp');
  w.insp.renderInspector();
  assert.equal(w.gets('/api/issues/triage'), 1);
  assert.equal(w.gets('/api/spec/runs'), 1);
  // 停在狀態頁時不抓：另一個世界，右欄展開但沒切到 task
  const s = world({ tab: tab1, conv: conv1 });
  s.insp.renderInspector();
  assert.equal(s.log.gets.length, 0, '不在 task 頁不抓');
  s.clickTab('task'); // 切到任務頁就觸發抓取（GAP：selectTab 原本不重畫）
  assert.equal(s.log.gets.length, 2, '切到任務頁各抓 1 次');
});

test('AC3.3 檢查點（邊界）：handoff 插件關閉 → 不 put handoff、dirIssues、triage；specs 只看 spec 閘控', async () => {
  const w = world({ tab: tab1, conv: conv1, issues: iss(A, 'a'), off: ['handoff'] });
  w.insp.renderInspector(); w.clickTab('task'); w.insp.renderInspector();
  await settle(); w.insp.renderInspector();
  const n = w.names('task');
  for (const x of ['f-handoff', 'f-dirIssues', 'tt-triage']) assert.ok(!n.includes(x), `不 put ${x}`);
  assert.ok(n.includes('tt-specs'), 'spec 閘控開著就 put specs');
  assert.equal(w.gets('/api/issues/triage'), 0, '盤點閘控關閉不發 GET');
  const v = world({ tab: tab1, conv: conv1, issues: iss(A, 'a'), off: ['handoff', 'spec'] });
  v.insp.renderInspector(); v.clickTab('task'); v.insp.renderInspector();
  await settle(); v.insp.renderInspector();
  assert.ok(!v.names('task').includes('tt-specs'), 'spec 閘控關閉不 put specs');
  assert.equal(v.log.gets.length, 0);
});

test('AC4.2 無對話時任務頁顯示工作區任務精簡版', async () => {
  const convs = [{ id: 'c9', cwd: A, projectCwd: A, state: 'recent' }];
  const w = world({ convs, issues: iss(A, 'a') });
  w.wt.ensure(A); await settle(); // 已快取 /a
  const before = w.log.gets.length;
  w.insp.renderInspector(); w.clickTab('task'); w.insp.renderInspector();
  assert.equal(w.log.gets.length, before, '已快取不再抓');
  const n = w.names('task');
  for (const x of ['f-dirIssues', 'tt-triage', 'tt-specs']) assert.ok(n.includes(x), `任務頁含 ${x}：${n}`);
  assert.ok(!n.includes('f-handoff'), '沒有作用中對話就沒有接續卡');
  assert.ok(!w.panel('task').text.includes('尚未開啟對話'), '不出現「尚未開啟對話」');
  assert.match(w.panel('task').text, /・a/, '標題含 /a 的目錄名');
  assert.ok(w.panel('status').kids.includes(w.qc), '額度卡仍是同一個節點，放在狀態頁');

  // 邊界：S.convs 為空且沒有選中目錄 → 照舊「尚未開啟對話」
  const e = world({});
  e.insp.renderInspector(); e.clickTab('task'); e.insp.renderInspector();
  assert.match(e.panel('task').text, /尚未開啟對話/);
  assert.equal(e.log.gets.length, 0);

  // 邊界：有選中目錄 /b → 任務頁顯示 /b
  const b = world({ convs, issues: { ...iss(A, 'a'), ...iss('/b', 'b') } });
  b.wt.setSelected('/b');
  b.insp.renderInspector(); b.clickTab('task'); b.insp.renderInspector();
  await settle(); b.insp.renderInspector();
  assert.ok(b.log.gets.some((u) => u.includes('dir=' + encodeURIComponent('/b'))), '抓的是 /b');
  assert.ok(!b.log.gets.some((u) => u.includes('dir=' + encodeURIComponent(A))), '不是 /a');
  assert.match(b.panel('task').text, /待辦・b/);
});

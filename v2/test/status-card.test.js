// T-041 S8：右欄狀態頁合併卡與快取走秒（AC6.3）、頂列 #usage 改用 status-map 摘要（AC7.1）。
// 沒有 DOM：前端檔原樣讀進來，import 換成注入的假模組，在沙盒執行；計時器是假的（只記數量）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { statusSummary } from '../web/js/status-map.js';
import { cacheState, cacheLabel } from '../web/js/cachettl-map.js';
import * as tabsMap from '../web/js/inspector-tabs-map.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(here, '..', 'web', 'js', 'ui');
const rd = (f) => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n');
const SC_FILE = path.join(UI, 'statuscard.js');
const INSP = rd('inspector.js');
const QUOTA = rd('quota.js');
const fx = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 't041', 'usage-chip.json'), 'utf8'));
const count = (s, w) => s.split(w).length - 1;
function fnBody(src, name) {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `找不到 function ${name}`);
  return src.slice(i, src.indexOf('\n}\n', i) + 2);
}

// ── 極簡節點 ──
class N {
  constructor(sel) { const [tag, ...rest] = sel.split(/(?=[.#])/); this.tag = tag || 'div'; this.cls = rest.filter((r) => r[0] === '.').map((r) => r.slice(1)); this.kids = []; this.attrs = {}; this.rc = 0; this.title = ''; this.className = ''; }
  append(...c) { for (const x of c) if (x != null && x !== false) this.kids.push(x); }
  replaceChildren(...c) { this.rc++; this.kids = []; this.append(...c); }
  get childNodes() { return this.kids; }
  get textContent() { return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
  all(pred, out = []) { for (const k of this.kids) if (k instanceof N) { if (pred(k)) out.push(k); k.all(pred, out); } return out; }
}
const h = (sel, attrs, ...kids) => {
  const n = new N(sel);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof N || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; n.attrs[k] = v; }
  const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else n.kids.push(c instanceof N ? c : String(c)); };
  kids.forEach(add);
  return n;
};
const icon = (name) => { const s = new N('svg.ic'); s.icon = name; return s; }; // 圖示沒有文字（同真的 SVG）
const withIcon = (name, text) => h('span.il', icon(name), text);
const util = { h, icon, withIcon };
const stub = (o = {}) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => null) });

function loadModule(src, mods, globals = {}) {
  const code = src
    .replace(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';?/gm, (_m, names, from) => `const {${names.replace(/\bas\b/g, ':')}} = __m['${from}'];`)
    .replace(/^export\s+(async\s+function|function|const|let)/gm, '$1');
  const names = [...src.matchAll(/^export\s+(?:async\s+function|function|const|let)\s+(\w+)/gm)].map((m) => m[1]);
  const all = {};
  for (const m of src.matchAll(/^import\s+\{[^}]*\}\s+from\s+'([^']+)'/gm)) all[m[1]] = mods[m[1]] || stub();
  return new Function('__m', ...Object.keys(globals), `${code}\nreturn { ${names.join(', ')} };`)(all, ...Object.values(globals));
}

// 假計時器：只記目前活著的 interval
function fakeTimers() {
  const live = new Map(); let id = 0;
  return {
    live,
    setInterval: (fn, ms) => { live.set(++id, { fn, ms }); return id; },
    clearInterval: (i) => { live.delete(i); },
    fire: () => { for (const { fn } of [...live.values()]) fn(); },
  };
}

// 假額度模組：真的 quota.js，假 api／document（visible 由 shown 控制）
function quotaWorld({ shown = false, agent = 'claude' } = {}) {
  const gets = [];
  const st = { shown, agent };
  let answer = null;
  const api = { get: (u) => { gets.push(u); return Promise.resolve(answer); }, post: (u) => { gets.push('POST ' + u); return Promise.resolve(answer); } };
  const bus = { on() {} };
  const document = { get visibilityState() { return 'visible'; }, body: { classList: { contains: (c) => (c === 'no-insp' ? !st.shown : false) } }, addEventListener() {} };
  const q = loadModule(QUOTA, {
    '../util.js': util, '../api.js': { api, bus }, '../store.js': { plug: { on: () => true }, curAgent: () => st.agent }, '../mobile.js': { isMobile: () => false },
    '../quota-view.js': stub({ resetText: () => '', agoText: () => '', etaText: () => '', moneyText: () => '', barClass: () => '', planLabel: () => '' }),
  }, { document, MutationObserver: class { observe() {} }, setInterval: () => 0, clearInterval() {} });
  return { q, gets, st, setAnswer: (a) => { answer = a; } };
}
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
const QUOTA_OK = { ok: true, state: 'ok', fetchedAt: 1767175200000, data: { rows: [{ label: '5 小時', percent: 41.6 }, { label: '本週', percent: 72.2 }] } };

function loadCard({ lastQuota = () => null } = {}) {
  assert.ok(fs.existsSync(SC_FILE), '新檔 ui/statuscard.js 存在');
  const SC = rd('statuscard.js');
  const timers = fakeTimers();
  const sc = loadModule(SC, {
    '../util.js': util, '../status-map.js': { statusSummary }, '../cachettl-map.js': { cacheState, cacheLabel }, './quota.js': { lastQuota },
  }, { setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  return { sc, timers, SC };
}

const NOW = Date.now();
const liveConv = { id: 'c1', agent: 'claude', apiTs: new Date(NOW - 10 * 60000).toISOString(), compact: null };
const U40 = fx.cases.find((c) => c.chip === '40%').usage;

test('AC6.3 快取走秒只在狀態頁可見時跑（v2/test/status-card.test.js）', () => {
  const { sc, timers, SC } = loadCard({ lastQuota: (a) => (a === 'claude' ? { agent: 'claude', pct: 72, at: NOW } : null) });
  assert.equal(typeof sc.statusCard, 'function', 'export statusCard');
  assert.equal(typeof sc.syncTick, 'function', 'export syncTick');
  const on = { visible: true, tab: 'status', agent: 'claude' };
  // 右欄可見＋狀態頁＋claude → 1 個
  sc.syncTick(on);
  assert.equal(timers.live.size, 1, '條件成立：1 個 interval');
  assert.equal([...timers.live.values()][0].ms, 30000, '30 秒');
  // 檢查點（邊界）：連續呼叫 5 次仍只有 1 個
  for (let i = 0; i < 5; i++) sc.syncTick(on);
  assert.equal(timers.live.size, 1, '連續呼叫後仍只有 1 個 interval');
  // 切到任務頁 → 0
  sc.syncTick({ ...on, tab: 'task' });
  assert.equal(timers.live.size, 0, '任務頁：0');
  sc.syncTick({ ...on, tab: 'doc' });
  assert.equal(timers.live.size, 0, '文件頁：0');
  // 切回狀態頁 → 1
  sc.syncTick(on);
  assert.equal(timers.live.size, 1, '切回狀態頁：1');
  // 右欄收起 → 0
  sc.syncTick({ ...on, visible: false });
  assert.equal(timers.live.size, 0, '右欄收起：0');
  sc.syncTick(on);
  assert.equal(timers.live.size, 1);
  // 頁面進背景（可見判定含 visibilityState，同 inspVisible）→ 0
  sc.syncTick({ ...on, visible: false });
  assert.equal(timers.live.size, 0, '頁面進背景：0');
  // 作用中 agent 不是 claude → 0
  for (const agent of ['codex', 'gemini', '', undefined, null]) { sc.syncTick({ ...on, agent }); assert.equal(timers.live.size, 0, `agent=${agent}：0`); }
  sc.syncTick();
  assert.equal(timers.live.size, 0, '沒帶參數不拋例外、0 個');
  // 原始碼：唯一的 setInterval 在 statuscard.js
  assert.equal(count(SC, 'setInterval('), 1, 'statuscard.js 只有一個 setInterval');

  // 合併卡：🧠 上下文、快取（推估）、額度摘要；圖示走 Lucide（brain／zap／gauge）
  const card = sc.statusCard({ agent: 'claude', usage: U40, conv: liveConv });
  assert.ok(card instanceof N, 'statusCard 回傳節點');
  const txt = card.textContent;
  assert.ok(txt.includes('上下文 40%'), txt);
  assert.match(txt, /快取剩 \d+ 分（推估）/);
  assert.ok(txt.includes('額度 72%'), txt);
  const icons = card.all((n) => n.tag === 'svg').map((n) => n.icon);
  assert.deepEqual(icons.slice(-3), ['brain', 'zap', 'gauge']);
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{23F3}]/u.test(txt), '畫面文字不放 emoji 圖示');
  assert.equal(sc.statusCard({ agent: 'claude', usage: U40, conv: liveConv }), card, '同一個節點（重繪只換內容）');
  // 走秒：interval 觸發只重畫卡片內容
  sc.syncTick(on);
  const rc = card.rc;
  timers.fire();
  assert.equal(card.rc, rc + 1, '走秒重畫卡片');
  sc.syncTick({ ...on, visible: false });
  // codex：沒有快取列、也不附 claude 的額度
  const cx = sc.statusCard({ agent: 'codex', usage: U40, conv: { id: 'x', agent: 'codex' } });
  assert.ok(cx.textContent.includes('上下文 40%') && !cx.textContent.includes('快取') && !cx.textContent.includes('額度'), cx.textContent);
  // 沒有任何列 → null（不畫空卡）
  assert.equal(sc.statusCard({ agent: 'codex', usage: null, conv: null }), null);
  assert.equal(sc.statusCard(), null);

  // ── inspector.js 接線（原始碼） ──
  const rb = fnBody(INSP, 'renderInspector');
  for (const w of ['setInterval', 'clearInterval', 'syncTick']) assert.ok(!rb.includes(w), `renderInspector 本體不含 ${w}`);
  assert.equal(count(INSP, 'quotaCard()'), 1, 'quotaCard() 仍呼叫 1 次');
  assert.equal(count(INSP, "put('quota', qc)"), 2, '額度詳細仍是同一個節點（有分頁、沒分頁各一處）');
  assert.ok(INSP.includes("put('statuscard', statusCard("), '狀態頁放合併卡');
  assert.equal(count(INSP, 'statusCard('), 1, 'statusCard 只呼叫一處');
  assert.equal(tabsMap.tabOfBlock('statuscard'), 'status', '合併卡歸屬狀態頁');
  assert.ok(INSP.includes("from './statuscard.js'"), 'inspector.js import statuscard.js');
  const wb = fnBody(INSP, 'wireInspector');
  assert.match(wb, /const onShow = \(\) => \{[^\n]*tick\(\)/, '右欄開合與 visibilitychange（onShow）呼叫 tick');
  assert.ok(wb.includes("bus.on('insp-tab', tick)"), 'wireInspector 註冊頁籤切換');
  assert.ok(wb.includes("bus.on('active'") && /bus\.on\('active', \(\) => \{[^\n]*tick\(\)/.test(wb), '換分頁（agent 可能變）也同步');
  assert.ok(fnBody(INSP, 'selectTab').includes("bus.emit('insp-tab'"), '切頁籤發 insp-tab');
  assert.match(INSP, /const tick = \(\) => syncTick\(\{ visible: inspShown\(\), tab: inspTab, agent: /, 'tick 帶可見、頁籤、agent');
  assert.equal(count(INSP, 'syncTick('), 1, 'syncTick 只在 tick 一處呼叫');
  // quota.js 的 visible() 與檔頭註解逐字不變
  const VISIBLE = "const visible = () => document.visibilityState === 'visible' && (isMobile() ? document.body.classList.contains('m-insp') : !document.body.classList.contains('no-insp'));";
  assert.ok(QUOTA.includes(VISIBLE), 'quota.js visible() 不動');
  const HEAD2 = '// 資訊欄開著時查（右欄開著、頁面在前景；切換脈絡頁籤不影響查詢時機，D10）；伺服器有快取（成功 60 秒），讀憑證失敗後只有按重新整理才再讀。';
  const HEAD3 = '// 卡片是同一個 DOM 節點：資訊欄重畫時整塊搬過去，資料回來時只換卡片內容，不必整欄重畫。';
  assert.deepEqual(QUOTA.split('\n').slice(1, 3), [HEAD2, HEAD3], 'quota.js 檔頭註解不動');
  assert.equal(count(QUOTA, "h('div.quota')"), 1, '單例節點 div.quota 保留');
});

// 從 inspector.js 切出 updateUsageChip 放進沙盒（依賴照名字注入）
function chipWorld({ tab = { agent: 'claude', sessionId: 'c1' }, conv = liveConv, lastQuota = () => null } = {}) {
  const el = new N('button#usage');
  const body = fnBody(INSP, 'updateUsageChip');
  const deps = { $: (s) => (s === '#usage' ? el : null), withIcon, activeTab: () => tab, currentConv: () => conv, statusSummary, cacheState, lastQuota, isShell: (t) => !!t?.shell };
  // inspector.js 的 tabAgentOf 原樣切出來（依賴 isShell、currentConv）
  const ta = INSP.match(/^const tabAgentOf = (.*);$/m);
  if (ta) deps.tabAgentOf = new Function('isShell', 'currentConv', `return ${ta[1]};`)(deps.isShell, deps.currentConv);
  const used = Object.keys(deps).filter((k) => new RegExp(`(?<![\\w$])${k.replace('$', '\\$')}\\(`).test(body));
  const fn = new Function(...used, `${body}\nreturn updateUsageChip;`)(...used.map((k) => deps[k]));
  return { el, fn };
}

test('AC7.1 頂列 #usage 文字不變、title 改用 status-map 摘要且不新增請求（v2/test/status-card.test.js）', async () => {
  const body = fnBody(INSP, 'updateUsageChip');
  assert.ok(body.includes('statusSummary('), 'updateUsageChip 改用 statusSummary');
  assert.ok(body.includes('lastQuota('), '額度只經 lastQuota 讀');
  assert.ok(!body.includes('api.'), 'updateUsageChip 不發請求');
  // 每筆 fixture：textContent 等於 b813bea 的輸出、等於 statusSummary().chip；title 等於 statusSummary().title
  for (const c of fx.cases) {
    const { el, fn } = chipWorld();
    assert.doesNotThrow(() => fn(c.usage), c.name);
    const s = statusSummary({ agent: 'claude', usage: c.usage, cache: cacheState(liveConv), quota: null });
    assert.equal(el.textContent, c.chip, `${c.name}：和 b813bea 逐字相同`);
    assert.equal(el.textContent, s.chip, c.name);
    assert.equal(el.title, s.title, c.name);
    assert.equal(el.all((n) => n.tag === 'svg')[0]?.icon, 'brain', '圖示照舊 brain');
  }
  // className 規則照舊（chip／warn／bad）
  const cls = (u) => { const { el, fn } = chipWorld(); fn(u); return el.className; };
  assert.equal(cls(fx.cases.find((c) => c.chip === '40%').usage), 'chip');
  assert.equal(cls(fx.cases.find((c) => c.chip === '70%').usage), 'chip warn');
  assert.equal(cls(fx.cases.find((c) => c.chip === '90%').usage), 'chip bad');
  assert.equal(cls(null), 'chip');
  // claude 快取有效 → title 含『快取剩』
  { const { el, fn } = chipWorld(); fn(U40); assert.ok(el.title.includes('快取剩'), el.title); assert.ok(!el.title.includes('額度'), '沒有額度就不附'); }

  // 檢查點（邊界）：額度從沒載入過（右欄一直收著）→ lastQuota 回 null、title 不含額度、/api/quota 0 次
  {
    const w = quotaWorld({ shown: false });
    w.setAnswer(QUOTA_OK);
    await w.q.loadQuota(); await settle();
    assert.equal(w.gets.filter((u) => u.includes('/api/quota')).length, 0, '/api/quota 請求 0 次');
    assert.equal(w.q.lastQuota('claude'), null);
    const { el, fn } = chipWorld({ lastQuota: w.q.lastQuota });
    fn(U40);
    assert.ok(!el.title.includes('額度'), el.title);
    assert.equal(w.gets.length, 0, '呼叫 lastQuota 不發請求');
  }
  // 已載入：只讀模組內最後一筆、呼叫 lastQuota 時 api.get 次數不變
  {
    const w = quotaWorld({ shown: true });
    w.setAnswer(QUOTA_OK);
    await w.q.loadQuota(); await settle();
    assert.equal(w.gets.length, 1, '右欄可見時照舊查 1 次');
    const before = w.gets.length;
    assert.deepEqual(w.q.lastQuota('claude'), { agent: 'claude', pct: 72, at: QUOTA_OK.fetchedAt });
    for (let i = 0; i < 5; i++) w.q.lastQuota('claude');
    assert.equal(w.gets.length, before, '呼叫 lastQuota 時 api.get 次數不變');
    const { el, fn } = chipWorld({ lastQuota: w.q.lastQuota });
    fn(U40);
    assert.ok(el.title.includes('額度 72%'), el.title);
    assert.equal(el.title, statusSummary({ agent: 'claude', usage: U40, cache: cacheState(liveConv), quota: w.q.lastQuota('claude') }).title);
    // 檢查點（邊界）：最後一筆是 claude、作用中是 codex → title 不含額度
    assert.equal(w.q.lastQuota('codex'), null);
    const cx = chipWorld({ tab: { agent: 'codex', sessionId: 'x' }, conv: { id: 'x', agent: 'codex' }, lastQuota: w.q.lastQuota });
    cx.fn(U40);
    assert.ok(!cx.el.title.includes('額度') && !cx.el.title.includes('快取'), cx.el.title);
    assert.equal(cx.el.textContent, '40%');
    // 失敗回應不覆蓋最後一筆的 agent 判斷
    assert.equal(w.q.lastQuota(), null, '沒帶 agent 回 null');
  }
  // 檢查點（失敗）：usage 為 null → 清空成 —、不拋例外；沒有分頁也不拋
  { const { el, fn } = chipWorld({ tab: null, conv: null }); assert.doesNotThrow(() => fn(null)); assert.equal(el.textContent, '—'); assert.equal(el.title, ''); }

  // refreshSoon 仍只打 4 個 API；inspector.js GET 5 次；#usage 的 id 與 hidden 規則由 index.html／CSS 守（softkeys、mobile-layout 另跑）
  const i = INSP.indexOf('const refreshSoon = debounce(');
  const rb = INSP.slice(i, INSP.indexOf('\n', INSP.indexOf('\n}, ', i) + 1));
  const paths = [...rb.matchAll(/api\.get\((['`])(\/api\/[^'`?$]*)/g)].map((m) => m[2]);
  assert.deepEqual(paths, ['/api/conversations/', '/api/knowledge/related', '/api/branch', '/api/git/status']);
  assert.equal(count(rb, 'api.'), 4, 'refreshSoon 不新增請求');
  assert.equal(count(INSP, 'api.get('), 5, 'inspector.js 的 GET 仍 5 次');
  assert.ok(!INSP.includes('/api/quota'), 'inspector.js 不查額度');
  const html = fs.readFileSync(path.join(here, '..', 'web', 'index.html'), 'utf8');
  assert.equal(count(html, 'id="usage"'), 1, '#usage id 保留');
  // quota.js 只新增唯讀 getter：lastQuota 不發請求、不改 res
  const lq = fnBody(QUOTA, 'lastQuota');
  for (const w of ['api.', 'res =', 'loadQuota(', 'draw(']) assert.ok(!lq.includes(w), `lastQuota 不含 ${w}`);
});

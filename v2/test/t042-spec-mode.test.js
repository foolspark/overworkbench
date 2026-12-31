// T-042 S3：openSpec(pre) 接 pre.mode（AC3.1、AC3.2）。
// 行為測試：直接載入 ui/spec.js，注入最小假 DOM（只夠 openLayer／renderNew／renderRun 跑起來）與假 fetch（記錄每次請求）。
// 畫面狀態從 .sp-main 的 innerHTML 判讀（起始表單有「輸入原始需求」、模式鈕的 sel 標記；紀錄頁有 run-head）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// ── 極簡假節點：innerHTML 純文字、querySelector 依選擇器快取（值與 onclick 可讀寫）、[data-id]／表單欄位從 innerHTML 解析 ──
const REG = new Map();
class El {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase(); this.innerHTML = ''; this.textContent = ''; this.value = ''; this.checked = false; this.disabled = false;
    this.className = ''; this.dataset = {}; this.style = {}; this.children = []; this.listeners = {}; this.scrollTop = 0; this.clientHeight = 0; this.scrollHeight = 0;
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  removeEventListener() {}
  append(...c) { this.children.push(...c); }
  appendChild(c) { this.children.push(c); return c; }
  replaceChildren(...c) { this.children = c; }
  insertAdjacentHTML() {}
  setAttribute() {} removeAttribute() {} remove() {} focus() {} blur() {} select() {}
  contains() { return false; }
  getBoundingClientRect() { return { width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 }; }
  // 真實 DOM 裡同一個元素不論從哪個祖先查都是同一個：假節點用全域登記簿（每個情境重置）
  querySelector(sel) { if (!REG.has(sel)) REG.set(sel, new El()); return REG.get(sel); }
  querySelectorAll(sel) {
    if (sel === '[data-id]') {
      return [...this.innerHTML.matchAll(/data-id="([^"]+)"/g)].map((m) => { const k = `[data-id=${m[1]}]`; const e = this.querySelector(k); e.dataset.id = m[1]; return e; });
    }
    if (sel === 'input, textarea, select') {
      return [...this.innerHTML.matchAll(/<(?:input|textarea|select)[^>]*\sid="([^"]+)"/g)].map((m) => { const e = this.querySelector('#' + m[1]); e.id = m[1]; return e; });
    }
    return [];
  }
  fire(ev) { for (const f of this.listeners[ev] || []) f({ target: this }); }
}
const layersEl = new El(), toastsEl = new El();
const meta = { content: 'tok' };
globalThis.Node = El;
globalThis.document = {
  createElement: (t) => new El(t), createElementNS: (_n, t) => new El(t), getElementById: () => null,
  querySelector: (s) => (s === '#layers' ? layersEl : s === '#toasts' ? toastsEl : s === 'meta[name="cc-token"]' ? meta : null), querySelectorAll: () => [],
  addEventListener() {}, body: new El('body'), documentElement: new El('html'), activeElement: null,
};
globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: true, addEventListener() {} }) };
globalThis.matchMedia = globalThis.window.matchMedia;
globalThis.location = { search: '', pathname: '/', hash: '', protocol: 'http:', host: 'localhost' }; globalThis.history = { state: null, replaceState() {} };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.getComputedStyle = () => ({ zoom: '1' });
globalThis.innerWidth = 1000; globalThis.innerHeight = 800;
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

// ── 假 api：記錄每次請求；GET 照路徑回資料，寫入類（POST／PUT）另外計數 ──
const calls = [];
let runsData = [];
let runDetail = null;
const SUM = (id, status) => ({ id, ticketId: id, title: `標題${id}`, createdAt: '2026-12-31T10:00:00', status, project: 'C:/p/proj', cost: null });
const RUN = (id, status) => ({
  id, status, input: { ticketId: id, project: 'C:/p/proj', mode: 'gate', model: 'opus', raw: '原文' },
  steps: new Proxy({}, { get: (_t, k) => ({ id: k, status: 'done', markdown: '# spec', log: [], out: null }) }), waiting: null,
  result: { version: 1, file: `docs/specs/${id}.md` }, metrics: { passed: true }, createdAt: '2026-12-31T10:00:00',
});
globalThis.fetch = async (url, opts = {}) => {
  const method = opts.method || 'GET';
  calls.push({ method, url });
  const ok = (o) => ({ status: 200, json: async () => ({ ok: true, ...o }) });
  if (method !== 'GET') return ok({ run: runDetail });
  if (url.startsWith('/api/spec/meta')) return ok({ steps: [], prefs: {} });
  if (url.startsWith('/api/spec/runs?') || url === '/api/spec/runs') return ok({ runs: runsData });
  if (url.startsWith('/api/spec/runs/')) return ok({ run: runDetail, gaps: 0, report: false });
  return ok({});
};
const writes = () => calls.filter((c) => c.method !== 'GET');

// tabs.js 以瀏覽器絕對路徑 import /vendor/…（node 解析不到）：註冊一個只攔 /vendor/ 的 resolve hook，換成空殼模組
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/vendor/')) return { url: 'data:text/javascript,export const Terminal=class{};export const FitAddon=class{};', shortCircuit: true };
  return next(spec, ctx);
}`));

const { closeAllLayers } = await import('../web/js/ui/layer.js');
let n = 0;
// 每個情境載入一份全新的 spec.js（模組內的 S、L 都是模組層級狀態）
async function fresh() {
  closeAllLayers();
  layersEl.children = []; calls.length = 0; store.clear(); REG.clear();
  const mod = await import(`../web/js/ui/spec.js?case=${++n}`);
  return mod;
}
// 面板根節點：openLayer 建的 layer → box → box-b → root；假節點沒有真的父子，所以改從 document.createElement 記錄
const created = [];
const origCreate = document.createElement;
document.createElement = (t) => { const e = origCreate(t); created.push(e); return e; };
const panel = () => { const roots = created.filter((e) => e.innerHTML.includes('sp-main')); return roots.at(-1); };
const main = () => panel().querySelector('.sp-main');
const list = () => panel().querySelector('.sp-list');
const isNew = () => main().innerHTML.includes('id="f-raw"');
const isRun = () => main().innerHTML.includes('run-head');
const rawIn = (s) => main().innerHTML.includes(`>${s}</textarea>`);
const selMode = () => /class="mode sel" data-mode="(\w+)"/.exec(main().innerHTML)?.[1];
const type = (raw) => { const t = main().querySelector('#f-raw'); t.value = raw; t.fire('input'); };
const clickItem = async (id) => { const li = list().querySelectorAll('[data-id]').find((e) => e.dataset.id === id); li.onclick(); await tick(); };
const toasts = () => toastsEl.children.map((t) => t.children.join('')).join(' | ');
const tick = () => new Promise((r) => setTimeout(r, 20));

// 讓面板停在某筆紀錄：先開面板、在起始表單打 draft、點清單那筆
async function openAtRun(mod, status, draft) {
  runsData = [SUM('R', status)]; runDetail = RUN('R', status);
  await mod.openSpec();
  type(draft);
  await clickItem('R');
  assert.ok(isRun(), '前置：停在紀錄頁；toast=' + toasts());
}

test('AC3.1 面板關閉時 openSpec({mode}) 顯示起始表單、保留草稿、設 mode（v2/test/t042-spec-mode.test.js）', async () => {
  const mod = await fresh();
  await openAtRun(mod, 'done', '草稿X');
  closeAllLayers(); await tick(); // formAfterClose：自己打的草稿保留；S.view 仍是紀錄 R
  calls.length = 0;
  await mod.openSpec({ mode: 'auto' });
  await tick();
  assert.ok(isNew(), '畫面是起始表單');
  assert.ok(!isRun(), '不是紀錄 R');
  assert.ok(rawIn('草稿X'), 'raw 仍是草稿X（沒走 prefill）');
  assert.equal(selMode(), 'auto');
  assert.ok(calls.some((c) => c.method === 'GET' && c.url.startsWith('/api/spec/runs')), '紀錄清單照常載入');
  assert.ok(list().innerHTML.includes('data-id="R"'), '清單有紀錄 R，可點回去');
  assert.equal(writes().length, 0);
  // 沒走 prefill：再關再開（formAfterClose 會清掉 prefill 表單）草稿仍在
  closeAllLayers(); await tick();
  await mod.openSpec({ mode: 'gate' });
  assert.ok(rawIn('草稿X') && selMode() === 'gate', '關掉再開草稿還在，表示 S.form 沒被標成 prefill');
});

test('AC3.1 邊界：帶 raw／project 照舊 prefill（S.form 換成 newForm 再加 raw／project）', async () => {
  const mod = await fresh();
  await openAtRun(mod, 'done', '草稿X');
  closeAllLayers(); await tick();
  await mod.openSpec({ raw: 'x', project: 'p' });
  await tick();
  assert.ok(isNew());
  assert.ok(rawIn('x') && !rawIn('草稿X'), 'raw 換成預填的 x');
  assert.ok(main().innerHTML.includes('value="p"'), 'project 為 p');
  assert.equal(selMode(), 'gate', 'mode 是 newForm 的預設');
  // prefill 旗標：關掉後清成 null，草稿不殘留
  closeAllLayers(); await tick();
  await mod.openSpec({ mode: 'gate' });
  assert.ok(!rawIn('x'), '預填表單關閉後不殘留');
});

test('AC3.1 邊界：pre 只帶不合法 mode 照沒帶 pre 的路徑處理（接回紀錄 R、mode 不變）', async () => {
  const mod = await fresh();
  await openAtRun(mod, 'done', '草稿X');
  closeAllLayers(); await tick();
  await mod.openSpec({ mode: 'foo' });
  await tick();
  assert.ok(isRun(), '接回上次看的紀錄 R');
  assert.ok(!isNew());
  // 回到起始表單：raw 仍是草稿X、mode 維持 gate
  panel().querySelector('.sp-newbtn').onclick(); await tick();
  assert.ok(rawIn('草稿X'));
  assert.equal(selMode(), 'gate');
});

test('AC3.1 失敗：meta 載入失敗照舊 toast 並關閉圖層', async () => {
  const mod = await fresh();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => { calls.push({ method: opts.method || 'GET', url }); return { status: 500, json: async () => ({ ok: false, error: '壞了' }) }; };
  try {
    await mod.openSpec({ mode: 'auto' });
    await tick();
  } finally { globalThis.fetch = realFetch; }
  assert.ok(toasts().includes('壞了'), '照舊 toast 錯誤訊息');
  // 圖層已關：再開一次要能重新載入（L 已清掉，不留半開的面板）
  assert.equal(writes().length, 0);
  runsData = []; calls.length = 0;
  await mod.openSpec({ mode: 'auto' });
  await tick();
  assert.ok(isNew() && selMode() === 'auto');
});

test('AC3.2 面板已開時 openSpec({mode}) 不覆蓋 raw、從結果頁切回起始表單、進行中不切畫面（v2/test/t042-spec-mode.test.js）', async () => {
  // (a) 停在起始表單、已輸入 raw
  {
    const mod = await fresh();
    runsData = []; runDetail = null;
    await mod.openSpec(); await tick();
    type('手打中');
    calls.length = 0;
    const before = main().innerHTML;
    await mod.openSpec({ mode: 'auto' }); await tick();
    assert.ok(isNew());
    assert.ok(rawIn('手打中'), '(a) raw 仍是手打中');
    assert.equal(selMode(), 'auto');
    assert.notEqual(main().innerHTML, before, '(a) 起始表單重畫（模式鈕換成 auto）');
    assert.equal(writes().length, 0);
  }
  // (b) 停在結果頁（done）、出錯的紀錄頁（error）：都切回起始表單
  for (const status of ['done', 'error']) {
    const mod = await fresh();
    await openAtRun(mod, status, '草稿Y');
    calls.length = 0;
    await mod.openSpec({ mode: 'auto' }); await tick();
    assert.ok(isNew() && !isRun(), `(b ${status}) 畫面切回起始表單`);
    assert.ok(rawIn('草稿Y'));
    assert.equal(selMode(), 'auto');
    assert.equal(writes().length, 0);
  }
  // (c) 停在進行中畫面：不切走、不清 raw，只記 mode
  {
    const mod = await fresh();
    await openAtRun(mod, 'running', '草稿Z');
    calls.length = 0;
    const before = main().innerHTML;
    await mod.openSpec({ mode: 'auto' }); await tick();
    assert.ok(isRun() && !isNew(), '(c) 畫面仍是進行中畫面');
    assert.equal(main().innerHTML, before, '(c) 畫面完全沒被動');
    assert.equal(writes().length, 0);
    // 邊界：流程結束、回到起始表單 → mode 預選 auto，raw 仍是草稿Z；也沒有自動開新對話
    panel().querySelector('.sp-newbtn').onclick(); await tick();
    assert.ok(isNew() && rawIn('草稿Z'));
    assert.equal(selMode(), 'auto');
    assert.equal(writes().length, 0, '不會自動開新對話或寫入');
  }
});

test('AC3.2 邊界：面板已開時帶 {raw, brief, project}（升級路徑）照舊 prefill', async () => {
  const mod = await fresh();
  await openAtRun(mod, 'running', '草稿Z');
  await mod.openSpec({ raw: '升級原文', brief: { goal: 'G', open: [] }, project: 'C:/q' }); await tick();
  assert.ok(isNew());
  assert.ok(rawIn('升級原文') && !rawIn('草稿Z'), 'prefill 蓋掉 S.form（和基準相同）');
  assert.ok(main().innerHTML.includes('f-unprefill'), '有 brief 欄');
  assert.equal(writes().length, 0);
});

// api.js 的 WebSocket 重連計時器等會讓行程不退出：測完強制結束
after(() => { setTimeout(() => process.exit(process.exitCode || 0), 50).unref?.(); });

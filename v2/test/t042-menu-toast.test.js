// T-042 S2（AC6.4）：menu() 加選用的 sub／dot、toast() 加選用的 fn；不傳新欄位時輸出與基準逐字相同。
// 基準常數是在加新欄位「之前」的 layer.js／util.js 錄下來的 outerHTML（極簡假 DOM 序列化）。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

// ── 極簡假 DOM（有 outerHTML 序列化、remove、事件）──
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase(); this.nodes = []; this.listeners = {}; this.attrs = {}; this.style = {}; this.dataset = {};
    this.className = ''; this.parent = null; this.disabled = false;
    const self = this;
    this.classList = {
      add: (...c) => { for (const x of c) if (!self.className.split(' ').includes(x)) self.className += (self.className ? ' ' : '') + x; },
      remove: (...c) => { self.className = self.className.split(' ').filter((x) => x && !c.includes(x)).join(' '); },
      toggle: () => {}, contains: (x) => self.className.split(' ').includes(x),
    };
  }
  get children() { return this.nodes.filter((n) => n instanceof FakeNode); }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  removeEventListener() {}
  append(...c) { for (const x of c) { if (x instanceof FakeNode) { x.parent = this; } this.nodes.push(x); } }
  replaceChildren(...c) { this.nodes = []; this.append(...c); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  remove() { if (this.parent) { this.parent.nodes = this.parent.nodes.filter((n) => n !== this); this.parent = null; } }
  contains() { return false; }
  getBoundingClientRect() { return { width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 }; }
  click() { for (const f of this.listeners.click || []) f({ target: this }); }
  find(cls) { const out = []; const w = (n) => { for (const c of n.children) { if (c.classList.contains(cls)) out.push(c); w(c); } }; w(this); return out; }
  get outerHTML() {
    const a = { ...this.attrs };
    if (this.className.trim()) a.class = this.className;
    if (this.disabled) a.disabled = '';
    const st = Object.entries(this.style).map(([k, v]) => `${kebab(k)}:${v}`).join(';');
    if (st) a.style = st;
    const at = Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
    return `<${this.tagName.toLowerCase()}${at}>${this.nodes.map((n) => (n instanceof FakeNode ? n.outerHTML : esc(n))).join('')}</${this.tagName.toLowerCase()}>`;
  }
}
const toasts = new FakeNode('div');
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (t) => new FakeNode(t), createElementNS: (_ns, t) => new FakeNode(t), getElementById: () => null,
  querySelector: (s) => (s === '#toasts' ? toasts : null), querySelectorAll: () => [], addEventListener() {},
  body: new FakeNode('body'), documentElement: new FakeNode('html'),
};
globalThis.window = { addEventListener() {} };
globalThis.matchMedia = () => ({ matches: true }); // 減少動態：leave() 同步移除
globalThis.getComputedStyle = () => ({ zoom: '1' });
globalThis.innerWidth = 1000; globalThis.innerHeight = 800;

const { menu, closeMenu } = await import('../web/js/ui/layer.js');
const { toast } = await import('../web/js/util.js');

const menus = () => document.body.children.filter((c) => c.classList.contains('menu'));
const lastMenu = () => menus().at(-1);
const noop = () => {};

// ── 基準（加新欄位前錄的）──
const BASE_MENU = '<div class="menu" style="left:10px;top:10px"><button>一般</button><button><span class="il"><svg class="ic" aria-hidden="true"><use href="#i-puzzle"></use></svg>圖示</span></button><button class=" danger">危險</button><button disabled="">停用</button><button class=" has-hint">提示<span class="mhint">離線</span></button><button class=" cur">目前</button><button class=" note" disabled="">只是說明</button><div class="mrow"><button>側鈕</button><button title="另開" aria-label="另開" class="mside"><svg class="ic" aria-hidden="true"><use href="#i-puzzle"></use></svg></button></div><hr></hr><button>最後</button></div>';
const BASE_TOAST_PLAIN = '<div class="toast ">一般訊息</div>';
const BASE_TOAST_ERR = '<div class="toast err">出錯了</div>';
const BASE_TOAST_MS = '<div class="toast ">久一點</div>';

const baseItems = () => [
  { label: '一般', fn: noop },
  { label: '圖示', icon: 'plus', fn: noop },
  { label: '危險', danger: true, fn: noop },
  { label: '停用', disabled: true, fn: noop },
  { label: '提示', hint: '離線', fn: noop },
  { label: '目前', cur: true, fn: noop },
  { label: '只是說明', note: true, disabled: true, fn: noop },
  { label: '側鈕', side: { icon: 'x', title: '另開', fn: noop }, fn: noop },
  'sep',
  null,
  { label: '最後', fn: noop },
];

test('AC6.4 menu() 副標與狀態點、toast() 可點擊，不傳時與基準一致', async (t) => {
  await t.test('menu() 不帶 sub／dot：outerHTML 與基準常數逐字相同', () => {
    menu(10, 10, baseItems());
    const html = lastMenu().outerHTML;
    if (process.env.REC) console.log('REC_MENU=' + JSON.stringify(html));
    assert.equal(html, BASE_MENU);
    assert.equal(lastMenu().find('msub').length + lastMenu().find('mdot').length, 0);
  });

  await t.test('toast() 不帶 fn：{} 、{err}、{ms} 與基準一致，沒有 click 處理、沒有 pointer-events', () => {
    toasts.replaceChildren();
    toast('一般訊息'); toast('出錯了', { err: true }); toast('久一點', { ms: 5000 });
    const [a, b, c] = toasts.children;
    if (process.env.REC) console.log('REC_TOAST=' + JSON.stringify([a.outerHTML, b.outerHTML, c.outerHTML]));
    assert.equal(a.outerHTML, BASE_TOAST_PLAIN);
    assert.equal(b.outerHTML, BASE_TOAST_ERR);
    assert.equal(c.outerHTML, BASE_TOAST_MS);
    for (const el of [a, b, c]) {
      assert.equal(el.listeners.click, undefined, '不帶 fn 沒有 click 處理');
      assert.ok(!/pointer-events/.test(el.outerHTML));
    }
    const css = fs.readFileSync(WEB + 'css/settings.css', 'utf8');
    assert.match(css, /#toasts \{[^}]*pointer-events: none/, '#toasts 容器維持 pointer-events:none');
  });

  await t.test('menu() sub 有值：label 之後多一個 span.msub，文字等於 sub', () => {
    menu(10, 10, [{ label: '需求簡報', sub: '整理成簡報', fn: noop }]);
    const b = lastMenu().children[0];
    const subs = b.find('msub');
    assert.equal(subs.length, 1);
    assert.equal(subs[0].tagName, 'SPAN');
    assert.deepEqual(subs[0].nodes, ['整理成簡報']);
    assert.ok(b.outerHTML.indexOf('需求簡報') < b.outerHTML.indexOf('msub'), 'msub 在 label 之後');
  });

  await t.test('menu() dot 為 working／ready：多一個 span.mdot working／ready', () => {
    menu(10, 10, [{ label: 'A', dot: 'working', fn: noop }, { label: 'B', dot: 'ready', fn: noop }]);
    const [a, b] = lastMenu().children;
    assert.equal(a.find('mdot').length, 1); assert.equal(a.find('mdot')[0].tagName, 'SPAN');
    assert.ok(a.find('mdot')[0].classList.contains('working'));
    assert.ok(b.find('mdot')[0].classList.contains('ready'));
    assert.match(a.outerHTML, /<span class="mdot working">/);
    assert.match(b.outerHTML, /<span class="mdot ready">/);
  });

  await t.test('邊界：dot 是 null／undefined／未知值 → 沒有 .mdot', () => {
    menu(10, 10, [{ label: 'A', dot: null, fn: noop }, { label: 'B', dot: undefined, fn: noop }, { label: 'C', fn: noop }]);
    for (const b of lastMenu().children) assert.equal(b.find('mdot').length, 0);
  });

  await t.test('sub／dot 不影響點擊：fn 照常呼叫一次', () => {
    let n = 0;
    menu(10, 10, [{ label: 'A', sub: 's', dot: 'ready', fn: () => { n++; } }]);
    lastMenu().children[0].click();
    assert.equal(n, 1);
  });

  await t.test('邊界：二層選單（項目 fn 裡再開 menu()）→ DOM 只剩一層 .menu', () => {
    menu(10, 10, [{ label: '外', fn: () => menu(20, 20, [{ label: '內', fn: noop }]) }]);
    lastMenu().children[0].click();
    assert.equal(menus().length, 1);
    assert.deepEqual(lastMenu().children[0].nodes.at(-1), '內');
    closeMenu();
  });

  await t.test('toast 帶 fn：有 click 處理、style 含 pointer-events:auto，點一次呼叫 fn 一次並移除那則', () => {
    toasts.replaceChildren();
    let n = 0;
    toast('點我開', { fn: () => { n++; } });
    toast('不能點');
    const [a, b] = toasts.children;
    assert.equal(a.listeners.click?.length, 1);
    assert.match(a.outerHTML, /style="[^"]*pointer-events:auto/);
    assert.equal(b.listeners.click, undefined);
    a.click();
    assert.equal(n, 1);
    assert.deepEqual(toasts.children, [b], '點過的那則被移除');
    a.click();
    assert.equal(n, 1, '已移除後再點不會重複呼叫');
  });

  await t.test('remote.css 有 .msub／.mdot 樣式、舊 menu 樣式仍在', () => {
    const css = fs.readFileSync(WEB + 'css/remote.css', 'utf8');
    assert.match(css, /\.menu \.msub\s*\{/);
    assert.match(css, /\.menu \.mdot\s*\{/);
    assert.match(css, /\.menu \.mdot\.working/);
    assert.match(css, /\.menu \.mdot\.ready/);
    assert.match(css, /\.menu \.mhint\s*\{/);
  });
});

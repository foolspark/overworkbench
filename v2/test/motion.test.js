// 動態規範（#96／#101）的靜態守門：motion tokens 只定義在 :root 一處、全域 reduced-motion 規則會把它們歸零、
// transition／animation 不寫死時長（例外要在同一則宣告上加註解「motion-ok：原因」）、不動畫版面屬性。
// 規範本身見 docs/AI/motion.md；這裡只驗外部看得到的契約，不驗哪個元件用了哪一檔。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS = fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8');

// 註解換成等長空白（保留換行與位置），宣告的行號才對得回原文、讀得到 motion-ok 註記
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

/** 把 CSS 拆成區塊與宣告：{ prelude, depth }、{ prop, value, ctx（外層 prelude 由外而內）, note（宣告本身到下一則宣告之前的原文，含緊跟在後的註解）, line }。
 *  不處理字串裡的 { } ;（style.css 目前沒有 content／url 帶這些字元） */
function parse(css) {
  const s = strip(css);
  const nl = []; for (let i = 0; i < s.length; i++) if (s[i] === '\n') nl.push(i);
  const lineAt = (i) => { let lo = 0, hi = nl.length; while (lo < hi) { const m = (lo + hi) >> 1; if (nl[m] < i) lo = m + 1; else hi = m; } return lo; };
  const nextDelim = (i) => { for (let j = i + 1; j < s.length; j++) if (s[j] === ';' || s[j] === '{' || s[j] === '}') return j; return s.length; };
  const blocks = [], decls = [], stack = [];
  let buf = '', start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '{') { blocks.push({ prelude: buf.trim(), depth: stack.length }); stack.push(buf.trim()); buf = ''; start = i + 1; }
    else if (ch === ';' || ch === '}') {
      const t = buf.trim();
      if (t.includes(':') && stack.length) {
        const k = t.indexOf(':');
        const from = start + buf.length - buf.trimStart().length;
        // 註記只認這則宣告自己的範圍（到下一則宣告或區塊結束之前），同一行別的宣告不會跟著被放行
        decls.push({ prop: t.slice(0, k).trim().toLowerCase(), value: t.slice(k + 1).trim(), ctx: [...stack], note: css.slice(from, ch === ';' ? nextDelim(i) : i), line: lineAt(from) + 1 });
      }
      if (ch === '}') stack.pop();
      buf = ''; start = i + 1;
    } else buf += ch;
  }
  assert.equal(stack.length, 0, '大括號沒對齊');
  return { blocks, decls };
}
const { blocks, decls } = parse(CSS);
const isRoot = (d) => d.ctx.length === 1 && d.ctx[0] === ':root';
const REDUCE = '@media (prefers-reduced-motion: reduce)';
const inReduce = (d) => d.ctx[0] === REDUCE;
const toMs = (v) => { const m = /^(\d*\.?\d+)(ms|s)$/.exec(v.trim()); return m ? Number(m[1]) * (m[2] === 's' ? 1000 : 1) : NaN; };
const rootVar = (name) => decls.find((d) => isRoot(d) && d.prop === name)?.value;

const LEVELS = ['fast', 'base', 'slow'];
const EASES = ['--motion-ease-out', '--motion-ease-in', '--motion-ease-in-out'];

test(':root 有三檔時長（高頻更短）與三條 easing [#101]', () => {
  const ms = LEVELS.map((l) => toMs(rootVar(`--motion-${l}`) || ''));
  ms.forEach((v, i) => assert.ok(v > 0, `--motion-${LEVELS[i]} 要是正的時間值（ms／s），拿到 ${rootVar(`--motion-${LEVELS[i]}`)}`));
  assert.ok(ms[0] < ms[1] && ms[1] < ms[2], `fast < base < slow：${ms.join(' / ')}`);
  assert.ok(ms[2] <= 300, 'slow 也不該超過 300ms（大面積切換的上限）');
  for (const e of EASES) assert.match(rootVar(e) || '', /^cubic-bezier\(\s*[\d.]+\s*,\s*-?[\d.]+\s*,\s*[\d.]+\s*,\s*-?[\d.]+\s*\)$/, `${e} 要是 cubic-bezier`);
});

test('退場時長由進場推出，約為進場的 60–70% [#101]', () => {
  for (const l of LEVELS) {
    const v = rootVar(`--motion-${l}-out`) || '';
    const m = new RegExp(`^calc\\(\\s*var\\(--motion-${l}\\)\\s*\\*\\s*(\\d*\\.?\\d+)\\s*\\)$`).exec(v);
    assert.ok(m, `--motion-${l}-out 要寫成 calc(var(--motion-${l}) * 比例)，減少動態時才會跟著歸零；拿到 ${v}`);
    const r = Number(m[1]);
    assert.ok(r >= 0.6 && r <= 0.7, `--motion-${l}-out 的比例 ${r} 不在 0.6–0.7`);
  }
});

test('motion tokens 只在 :root 與全域減少動態規則裡定義，主題蓋不到 [#101]', () => {
  const elsewhere = decls.filter((d) => d.prop.startsWith('--motion-') && !isRoot(d) && !(inReduce(d) && d.ctx[1] === ':root'));
  assert.deepEqual(elsewhere.map((d) => `style.css:${d.line} ${d.prop}`), [], 'motion tokens 不可在別處覆寫');
  const themes = fs.readFileSync(path.join(ROOT, 'core', 'themes.js'), 'utf8');
  assert.ok(!/--motion-/.test(themes), 'core/themes.js 的配色模板不可帶 --motion-* 變數');
});

test('全域只有一條 prefers-reduced-motion 規則，在最外層，把時長與持續型動畫歸零 [#101]', () => {
  const all = blocks.filter((b) => /prefers-reduced-motion/.test(b.prelude));
  assert.deepEqual(all.map((b) => `${b.prelude} @depth ${b.depth}`), [`${REDUCE} @depth 0`], '零星的 reduced-motion 規則要整併到全域那一條');
  const set = Object.fromEntries(decls.filter((d) => inReduce(d) && d.ctx[1] === ':root').map((d) => [d.prop, d.value]));
  // 要寫 0ms 不能寫 0：時間不收無單位的 0，calc(0 * .65) 會讓整條宣告失效、退回預設值
  for (const l of LEVELS) assert.equal(set[`--motion-${l}`], '0ms', `減少動態時 --motion-${l} 要是 0ms`);
  assert.equal(set['--motion-loop'], '0', '減少動態時持續型動畫播 0 次（停在靜態樣式）');
  // :root 那份要在這條之前，後寫的才蓋得過去
  assert.ok(CSS.indexOf(REDUCE) > CSS.indexOf('--motion-slow:'), '全域減少動態規則要寫在 :root tokens 之後');
});

// 例外：時長本身有意義、不屬於三檔的「狀態動畫」（docs/AI/motion.md 的例外清單）。宣告要加「motion-ok：原因」，而且只能是這幾種
const EXCEPTIONS = ['hold-fill', '--hold', 'drop-flash', 'spin', 'ic-spin', 'sp-spin', 'pulse'];
const MOTION_PROPS = /^(transition|animation)(-duration|-delay|-timing-function|-iteration-count)?$/;
const motionDecls = decls.filter((d) => MOTION_PROPS.test(d.prop) && !d.ctx.some((c) => c.startsWith('@keyframes')));
const TIME = /(?<![\w.-])(\d*\.?\d+)(ms|s)\b/g;
const literalTimes = (v) => [...v.matchAll(TIME)].map((m) => m[0]).filter((t) => toMs(t) !== 0); // 0s 放行：「立即」不是一檔時長（例：visibility 0s 延遲）
const LITERAL_EASE = /cubic-bezier\(|(?<![\w-])(ease|ease-in|ease-out|ease-in-out|steps)(?![\w-])/;
const marked = (d) => /motion-ok：\S/.test(d.note);
const names = (v) => v.match(/--?[a-z][\w-]*|[a-z][\w-]*/gi) || [];
const where = (d) => `style.css:${d.line}  ${d.prop}: ${d.value}`;

test('transition／animation 不寫死時長與 easing，一律引用 motion tokens（例外要標 motion-ok） [#101]', () => {
  const bad = motionDecls.filter((d) => !marked(d) && (literalTimes(d.value).length || LITERAL_EASE.test(d.value)));
  assert.deepEqual(bad.map(where), [], '改用 var(--motion-fast|base|slow[-out]) 與 var(--motion-ease-*)；真的是例外才加「/* motion-ok：原因 */」');
});

test('motion-ok 例外只能是例外清單裡的狀態動畫 [#101]', () => {
  const stray = motionDecls.filter((d) => marked(d) && !names(d.value).some((n) => EXCEPTIONS.includes(n)));
  assert.deepEqual(stray.map(where), [], `例外清單：${EXCEPTIONS.join('、')}；要加新例外先改 docs/AI/motion.md 與這份清單`);
  assert.ok(motionDecls.some(marked), '例外清單不該是空的（偵測失效？）');
});

test('持續型動畫的次數引用 --motion-loop，不寫死 infinite [#101]', () => {
  const bad = motionDecls.filter((d) => /\binfinite\b/.test(d.value));
  assert.deepEqual(bad.map(where), [], '用 var(--motion-loop)：減少動態時它是 0，動畫停在靜態樣式');
});

// 版面屬性（含會改變尺寸的字級、行高、間距、框線粗細）：動畫它們會讓版面連續重排；終端容器（#terms）尺寸一變就 fitTab() → 送 PTY size（#99 實測、#49）
const LAYOUT = /^(all|width|height|min-width|min-height|max-width|max-height|top|right|bottom|left|inset(-.*)?|margin(-.*)?|padding(-.*)?|flex(-basis|-grow|-shrink)?|grid(-.*)?|gap|row-gap|column-gap|font-size|line-height|border(-(top|right|bottom|left))?-width|zoom)$/;
const splitTop = (v) => { const out = []; let d = 0, cur = ''; for (const ch of v) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };

test('不對版面屬性（width／height／top／left／margin…）做 transition 或 animation，也不用 transition: all [#101]', () => {
  const bad = [];
  for (const d of decls) {
    if (d.prop === 'transition' && d.value !== 'none') for (const part of splitTop(d.value)) {
      const first = part.split(/\s+/)[0];
      const prop = toMs(first) >= 0 || /^var\(/.test(first) ? 'all' : first; // 只寫時間＝all
      if (LAYOUT.test(prop)) bad.push(`${where(d)}  → ${prop}`);
    }
    if (d.prop === 'transition-property') for (const p of splitTop(d.value)) if (LAYOUT.test(p)) bad.push(`${where(d)}  → ${p}`);
    if (d.ctx.some((c) => c.startsWith('@keyframes')) && LAYOUT.test(d.prop)) bad.push(`${d.ctx.find((c) => c.startsWith('@keyframes'))}  style.css:${d.line} ${d.prop}`);
  }
  assert.deepEqual(bad, [], '動畫只動 transform／opacity／顏色類屬性；版面要變就一步到位（docs/AI/motion.md）');
});

test('偵測規則本身：抓得到寫死時長與版面屬性，放過 token、0s 與 cubic-bezier 裡的逗號 [#101]', () => {
  const t = parse(`/* x */ .a { transition: color .15s; }\n.b { transition: transform var(--motion-base) var(--motion-ease-out), visibility 0s var(--motion-slow-out); }\n.c { animation: spin .8s linear var(--motion-loop); /* motion-ok：持續型 */ }\n@keyframes k { from { width: 0; } }\n.d { transition: all var(--motion-fast); }`);
  const md = t.decls.filter((d) => MOTION_PROPS.test(d.prop));
  assert.deepEqual(md.map((d) => literalTimes(d.value)), [['.15s'], [], ['.8s'], []]);
  assert.deepEqual(md.map(marked), [false, false, true, false]);
  const one = parse('.e { transition: color .2s; animation: spin .8s linear var(--motion-loop); /* motion-ok：持續型 */ }').decls;
  assert.deepEqual(one.map(marked), [false, true], '註記只放行它緊跟的那一則宣告');
  assert.ok(LAYOUT.test('font-size') && LAYOUT.test('gap') && LAYOUT.test('border-left-width'));
  assert.ok(LITERAL_EASE.test('color .1s ease') && LITERAL_EASE.test('x 1s cubic-bezier(0,0,1,1)') && !LITERAL_EASE.test('color var(--motion-fast) var(--motion-ease-out)'));
  assert.deepEqual(splitTop('transform .2s cubic-bezier(.2,.8,.2,1), opacity .1s'), ['transform .2s cubic-bezier(.2,.8,.2,1)', 'opacity .1s']);
  assert.ok(t.decls.some((d) => d.ctx[0] === '@keyframes k' && LAYOUT.test(d.prop)));
  assert.ok(LAYOUT.test('all') && LAYOUT.test('margin-left') && !LAYOUT.test('transform') && !LAYOUT.test('background-size') && !LAYOUT.test('scale'));
  assert.equal(t.decls[0].line, 1);
  assert.equal(t.decls[1].line, 2);
});

// ---- JS 動畫（#102）：element.animate() 不寫死 duration，時長一律經 motion-map.js ----
const JS_DIR = path.join(ROOT, 'web', 'js');
const jsFiles = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? jsFiles(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
/** 回傳每個 `.animate(` 呼叫的原文（到對應的右括號）與行號；不處理字串裡的括號 */
function animateCalls(src) {
  const out = [];
  for (const m of src.matchAll(/\.animate\s*\(/g)) {
    let depth = 1, i = m.index + m[0].length;
    for (; i < src.length && depth; i++) { if (src[i] === '(') depth++; else if (src[i] === ')') depth--; }
    out.push({ text: src.slice(m.index, i), line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}
const HARD_DURATION = /\bduration\s*:\s*[-\d.]|\.animate\s*\([^]*?,\s*\d/; // duration: 數字，或第二個引數直接是數字
test('前端 JS 的 .animate() 不寫死 duration 數字（改用 motion-map.js 的 animOpts／motionMs）[#102]', () => {
  const bad = [];
  for (const f of jsFiles(JS_DIR)) {
    for (const c of animateCalls(fs.readFileSync(f, 'utf8'))) if (HARD_DURATION.test(c.text)) bad.push(`${path.relative(ROOT, f)}:${c.line}`);
  }
  assert.deepEqual(bad, [], 'JS 動畫時長取自 web/js/motion-map.js（docs/AI/motion.md）');
});

test('偵測規則本身：抓得到寫死的 duration，放過 animOpts [#102]', () => {
  const hit = (s) => animateCalls(s).some((c) => HARD_DURATION.test(c.text));
  assert.ok(hit("el.animate([{a:1}], { duration: 160, easing: 'ease-out' })"));
  assert.ok(hit("el.animate(k, {easing:'x', duration:.2})"));
  assert.ok(hit('el.animate(k, 200)'));
  assert.ok(!hit("el.animate([{ transform: f(1) }, { transform: 'none' }], animOpts('base'))"));
  assert.ok(!hit('el.animate(k, { duration: motionMs("base") })'));
  assert.equal(animateCalls('a.animate(b(c), d); x.animate(y)').length, 2);
});

test('motion-map.js 的數值與 style.css 的 motion tokens 同源 [#102]', async () => {
  const m = await import('../web/js/motion-map.js');
  for (const l of LEVELS) assert.equal(m.DURATIONS[l], toMs(rootVar(`--motion-${l}`)), `${l} 時長要與 CSS 一致`);
  assert.equal(m.OUT_RATIO, Number(/calc\(\s*var\(--motion-fast\)\s*\*\s*([\d.]+)\s*\)/.exec(rootVar('--motion-fast-out'))?.[1]));
  assert.equal(m.EASINGS.out, rootVar('--motion-ease-out'));
  assert.equal(m.EASINGS.in, rootVar('--motion-ease-in'));
  assert.equal(m.EASINGS.inOut, rootVar('--motion-ease-in-out'));
});

// ---- 基礎互動手感（#103）：全域 button 的過渡、按下回饋、鍵盤焦點 ----
const rulesOf = (re) => blocks.filter((b) => b.depth === 0 && re.test(b.prelude)).map((b) => b.prelude);
test('全域 button 有引用 motion token 的 transition，涵蓋底色／框線／文字色 [#103]', () => {
  const d = decls.find((x) => x.ctx.length === 1 && x.ctx[0] === 'button' && x.prop === 'transition');
  assert.ok(d, '全域 button 規則要有 transition');
  assert.match(d.value, /var\(--motion-fast\)/, '高頻的 hover／按下用 fast');
  for (const p of ['background-color', 'border-color', 'color', 'transform']) assert.ok(d.value.includes(p), `transition 要含 ${p}`);
  assert.ok(!literalTimes(d.value).length, '不寫死時長');
});

test('全域 button 有 :active 按下回饋，只動 transform／filter、不動版面 [#103]', () => {
  const act = decls.filter((x) => x.ctx.length === 1 && /^button:not\([^)]*\):active$/.test(x.ctx[0]));
  assert.ok(act.length, '要有 button:not(…):active 規則（排除鍵列／動作列／選單項目由各自處理）');
  assert.ok(act.some((x) => x.prop === 'transform'), '按下要有 transform 回饋');
  const layout = decls.filter((x) => x.ctx.some((c) => /:active\b/.test(c)) && LAYOUT.test(x.prop));
  assert.deepEqual(layout.map(where), [], ':active 不可改版面屬性（按鈕尺寸與位置不能變，也不能觸發終端 refit）');
});

test(':focus-visible 涵蓋按鈕、分頁、清單項目、選單項目，且沿用 --accent [#103]', () => {
  const sel = rulesOf(/:focus-visible$/).join(' | ');
  for (const s of ['button', '.tab', '.conv', '.menu button', '.palette .it']) assert.ok(sel.includes(s), `:focus-visible 要涵蓋 ${s}`);
  const outlines = decls.filter((x) => x.prop === 'outline' && x.ctx.some((c) => /:focus-visible$/.test(c)));
  assert.ok(outlines.length >= 2 && outlines.every((x) => /var\(--accent\)/.test(x.value)), '焦點外框一律 var(--accent)');
});

test('分頁、側欄項目、選單項目的 hover／選取有過渡（引用 token）[#103]', () => {
  const t = decls.find((x) => x.prop === 'transition' && x.ctx.length === 1 && /(^|,\s*)\.tab(,|$)/.test(x.ctx[0]) && /\.conv/.test(x.ctx[0]) && /\.menu button/.test(x.ctx[0]));
  assert.ok(t, '要有一條同時涵蓋 .tab／.conv／.menu button 的 transition');
  assert.match(t.value, /background-color var\(--motion-fast\)/);
});

test('圖層／選單／toast 有進場與 .leaving 退場（退場用 -out 檔、pointer-events:none、只動 transform／opacity）[#104]', () => {
  const css = fs.readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  for (const sel of ['.layer.leaving', '.layer.sheet.leaving .box', '.menu.leaving', '.toast.leaving']) {
    const m = css.match(new RegExp(sel.replace(/[.]/g, '\\.') + ' \\{([^}]*)\\}'));
    assert.ok(m, sel + ' 缺');
    assert.match(m[1], /animation: [\w-]+ var\(--motion-(slow|base)-out\) var\(--motion-ease-in\) forwards/, sel);
  }
  assert.match(css, /\.layer\.leaving \{ pointer-events: none/);
  assert.match(css, /\.menu \{ animation: menu-in var\(--motion-base\)/);
  assert.match(css, /\.toast \{ animation: toast-in var\(--motion-base\)/);
  for (const k of ['layer-out', 'box-out', 'sheet-out', 'menu-in', 'menu-out', 'toast-in', 'toast-out']) {
    const m = css.match(new RegExp('@keyframes ' + k + ' \\{([^\\n]*)\\}\\s*\\n'));
    assert.ok(m, k);
    assert.ok(/^[^;]*(opacity|transform)/.test(m[1]) && !/(width|height|margin|top|left|padding)/.test(m[1]), k);
  }
});

test('分頁與清單項目有 .entering 進場與 .leaving 退場（base／base-out、pointer-events:none、只動 transform／opacity）[#106]', () => {
  const css = fs.readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  for (const [sel, name] of [['.tab.entering', 'tab-in'], ['.conv.entering', 'row-in']]) {
    const m = css.match(new RegExp(sel.replace(/[.]/g, '\\.') + ' \\{([^}]*)\\}'));
    assert.ok(m, sel + ' 缺');
    assert.match(m[1], new RegExp(`animation: ${name} var\\(--motion-base\\) var\\(--motion-ease-out\\) backwards`), sel);
  }
  for (const [sel, name] of [['.tab.leaving', 'tab-out'], ['.conv.leaving', 'row-out']]) {
    const m = css.match(new RegExp(sel.replace(/[.]/g, '\\.') + ' \\{([^}]*)\\}'));
    assert.ok(m, sel + ' 缺');
    assert.match(m[1], /pointer-events: none/, sel);
    assert.match(m[1], new RegExp(`animation: ${name} var\\(--motion-base-out\\) var\\(--motion-ease-in\\) forwards`), sel);
  }
  for (const k of ['tab-in', 'tab-out', 'row-in', 'row-out']) {
    const m = css.match(new RegExp('@keyframes ' + k + ' \\{([^\\n]*)\\}\\s*\\n'));
    assert.ok(m, k);
    assert.ok(/^[^;]*(opacity|transform)/.test(m[1]) && !/(width|height|margin|top|left|padding)/.test(m[1]), k);
  }
});

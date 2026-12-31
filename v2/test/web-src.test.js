// T-040 R11：測試共用讀檔輔助 web-src.js 的行為，與「舊測試改讀串接結果」的守門。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { css, js, jsFiles, linkHrefs, uncoveredJs, uncoveredCss, WEB } from './web-src.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const raw = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');

// 暫存的假 web 目錄（測試結束自己清掉）
function fakeWeb(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-web-src-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  }
  return dir;
}

test('AC11.1 web-src 依 link 順序與子資料夾內遞迴 import 串接並檢查覆蓋', () => {
  assert.equal(typeof css(), 'string');
  assert.equal(typeof js('js/tabs.js'), 'string');
  // 基準結構（尚未拆檔）：串接結果等於原檔；拆檔後 css 要比原檔長或等長
  if (!fs.existsSync(path.join(WEB, 'js', 'tabs'))) assert.equal(js('js/tabs.js'), raw('js/tabs.js'));
  if (!fs.existsSync(path.join(WEB, 'js', 'ui', 'spec'))) assert.equal(js('js/ui/spec.js'), raw('js/ui/spec.js'));
  if (!fs.existsSync(path.join(WEB, 'css'))) assert.equal(css(), raw('style.css'));
  // 覆蓋斷言（子資料夾不存在時自動視為通過）
  assert.deepEqual(uncoveredJs('js/tabs.js'), [], 'tabs/ 有檔沒被 tabs.js 串進來');
  assert.deepEqual(uncoveredJs('js/ui/spec.js'), [], 'ui/spec/ 有檔沒被 ui/spec.js 串進來');
  assert.deepEqual(uncoveredCss(), [], 'style.css 或 css/**/*.css 有檔不在 index.html 的 <link>');
});

test('AC11.1 子資料夾不存在 → 覆蓋斷言通過、不拋例外', (t) => {
  const web = fakeWeb(t, { 'js/tabs.js': 'export const a = 1;\n', 'index.html': '<link rel="stylesheet" href="/style.css">', 'style.css': 'a{}' });
  assert.deepEqual(uncoveredJs('js/tabs.js', { web }), []);
  assert.deepEqual(uncoveredCss({ web }), []);
});

test('AC11.1 子資料夾裡沒被 import 的 .js → 覆蓋斷言紅；被 import 的不紅', (t) => {
  const web = fakeWeb(t, {
    'index.html': '', 'js/tabs.js': "import './tabs/a.js';\n", 'js/tabs/a.js': 'export const a = 1;\n', 'js/tabs/orphan.js': 'export const o = 1;\n',
  });
  assert.deepEqual(uncoveredJs('js/tabs.js', { web }), ['js/tabs/orphan.js']);
  fs.rmSync(path.join(web, 'js/tabs/orphan.js'));
  assert.deepEqual(uncoveredJs('js/tabs.js', { web }), []);
});

test('AC11.1 css 沒進 <link> → 覆蓋斷言紅；vendor 樣式不納入', (t) => {
  const web = fakeWeb(t, {
    'index.html': '<link rel="stylesheet" href="/vendor/x/x.css">\n<link rel="stylesheet" href="/style.css">\n<link rel="icon" href="/css/ico.css">',
    'style.css': 'S;', 'css/a.css': 'A;', 'vendor/x/old.css': 'V;',
  });
  assert.deepEqual(uncoveredCss({ web }), ['css/a.css']);
  fs.writeFileSync(path.join(web, 'index.html'), '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/css/a.css">');
  assert.deepEqual(uncoveredCss({ web }), []);
  assert.equal(css({ web }), 'S;A;', '依 link 順序、直接相接');
});

test('AC11.1 遞迴：深度優先依出現順序、循環只串一次、只收子資料夾內的靜態相對 import', (t) => {
  const web = fakeWeb(t, {
    'index.html': '',
    'js/tabs.js': "import { a } from './tabs/a.js';\nimport { m } from './map.js';\nimport('./tabs/dyn.js');\nimport '/js/abs.js';\nexport * from './tabs/c.js';\n// TOP\n",
    'js/tabs/a.js': "import { b } from './b.js';\nimport '../map.js';\nexport const a = 1; // A\n",
    'js/tabs/b.js': "import './a.js';\nimport './deep/d.js';\nexport const b = 1; // B\n",
    'js/tabs/deep/d.js': 'export const d = 1; // D\n',
    'js/tabs/c.js': 'export const c = 1; // C\n',
    'js/tabs/dyn.js': 'export const dyn = 1; // DYN\n',
    'js/map.js': 'export const m = 1; // MAP\n', 'js/abs.js': '// ABS\n',
  });
  const files = jsFiles('js/tabs.js', { web }).map((f) => path.relative(web, f).split(path.sep).join('/'));
  assert.deepEqual(files, ['js/tabs.js', 'js/tabs/a.js', 'js/tabs/b.js', 'js/tabs/deep/d.js', 'js/tabs/c.js']);
  const all = js('js/tabs.js', { web });
  for (const k of ['TOP', 'A', 'B', 'D', 'C']) assert.equal(all.split(`// ${k}\n`).length, 2, `${k} 剛好一次`);
  for (const k of ['MAP', 'DYN', 'ABS']) assert.ok(!all.includes(k), `${k} 不該被串進來`);
  assert.ok(all.indexOf('// TOP') < all.indexOf('// A') && all.indexOf('// A') < all.indexOf('// B') && all.indexOf('// D') < all.indexOf('// C'));
  assert.ok(all.includes('\n// TOP\n\nimport { b }'), '檔與檔之間只多一個 \\n');
});

// ---- AC7.1（T-040 S2）：style.css 拆成 style.css＋css/*.css，index.html 依序多個 <link> ----
const localCss = () => linkHrefs().filter((h) => h.startsWith('/') && !h.startsWith('/vendor/'));
const count = (s, k) => s.split(k).length - 1;

test('AC7.1 style.css 拆多檔依 link 順序串接與原檔逐字相同', () => {
  const hrefs = localCss();
  assert.ok(hrefs.length > 1, `<link> 只有 ${hrefs.length} 個`);
  assert.equal(hrefs[0], '/style.css', '第一個 <link> 是 /style.css');
  assert.equal(hrefs.at(-1), '/css/mobile.css', '最後一個 <link> 是 /css/mobile.css');
  assert.deepEqual(uncoveredCss(), [], 'style.css 與 css/**/*.css 每個都在 <link>');
  assert.ok(fs.existsSync(path.join(WEB, 'css', 'inspector.css')) && raw('css/inspector.css').includes('.insp {'), '右欄規則在 inspector.css');
  // tokens 與唯一一條 reduced-motion 留在 /style.css，且在 tokens 之後
  const base = raw('style.css'), all = css();
  assert.ok(/:root \{\s*--motion-fast:/.test(base), '/style.css 含 :root 的 --motion-* tokens');
  assert.equal(count(base, 'prefers-reduced-motion'), 1, '/style.css 有那一條 reduced-motion');
  assert.equal(count(all, 'prefers-reduced-motion'), 1, '串接後只有一條 reduced-motion');
  assert.ok(base.indexOf('prefers-reduced-motion') > base.indexOf('--motion-slow:'), 'reduced-motion 在 tokens 之後');
  // 手機區塊整塊在最後載入的 mobile.css
  const mob = raw('css/mobile.css');
  assert.ok(all.endsWith(mob), 'mobile.css 是串接結果的最後一段');
  assert.ok(mob.includes(all.slice(all.lastIndexOf('@media'))), 'lastIndexOf(@media) 切出的手機區塊整塊在 mobile.css');
  for (const h of hrefs.slice(0, -1)) assert.ok(!raw(h.slice(1)).includes('@media (max-width: 768px), (pointer: coarse) and (max-height: 500px)'), `${h} 不該有手機區塊`);
  assert.equal(count(all, '-webkit-touch-callout'), 3, '-webkit-touch-callout 仍剛好 3 次');
  // CSP meta、token meta 逐字不變
  const html = raw('index.html');
  assert.ok(html.includes('  <meta name="cc-token" content="__CC_TOKEN__">\n') || html.includes('  <meta name="cc-token" content="__CC_TOKEN__">\r\n'));
  assert.ok(html.includes(`  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; object-src 'none'; base-uri 'none'">`));
});

test('AC7.1 漏了一個 <link> → 覆蓋斷言「每個 .css 都在 <link>」失敗', (t) => {
  const files = { 'index.html': raw('index.html').replace(/[^\n]*href="\/css\/mobile\.css"[^\n]*\n/, ''), 'style.css': raw('style.css') };
  const cssDir = path.join(WEB, 'css');
  for (const f of fs.existsSync(cssDir) ? fs.readdirSync(cssDir) : []) files[`css/${f}`] = raw(`css/${f}`);
  const web = fakeWeb(t, files);
  assert.ok(uncoveredCss({ web }).includes('css/mobile.css'), '漏掉的 mobile.css 要被抓到');
});

// ---- AC11.2 ----
// 刻意鎖 ui/spec.js 原文路徑（或對照歷史版本）的測試，不改讀串接結果；每項附理由
const EXEMPT = [
  ['web-src.test.js', '本檔就是輔助的測試，直接比對原檔'],
  ['rules.test.js', '用 REPO 相對路徑抽 devPrompt／autoDevPrompt 函式，並與歷史 commit 的原檔逐字比對'],
  ['spec-cost-panel.test.js', '以原檔路徑鎖 ui/spec.js 成本面板的整檔斷言'],
  ['spec-final-ui.test.js', '抽 ui/spec.js 原始碼來跑，路徑是測試前提'],
  ['t033-docs.test.js', '與 git 歷史版本的 ui/spec.js 原檔比對'],
  ['spec-metrics.test.js', '用 REPO 路徑抽 ui/spec.js 函式'],
  ['spec-review-tier.test.js', '用 REPO 路徑讀 ui/spec.js 的審查段'],
  ['readme-plugins.test.js', '用 repo 相對路徑把 ui/spec.js 當文件來源比對 README'],
  ['static-cache.test.js', '在暫存 web 目錄測靜態檔快取，檔名只是範例'],
  ['remote.test.js', '只是請求 /style.css 路徑，不讀原始碼'],
  ['viewer.test.js', '暫存輸出資料夾裡自建的 style.css'],
  ['test-manifest.test.js', '字串假檔內容，不讀原始碼'],
  ['spec-rebase-detect.test.js', '字串樣本，不讀原始碼'],
  ['spec-flow.test.js', '註解提到檔名，不讀原始碼'],
  ['devmark-cases.js', '輔助檔：抽 devPrompt 函式，路徑是前提'],
];
const EXEMPT_SET = new Set(EXEMPT.map(([f]) => f));
const SINGLE = /\b(readFileSync|read|src)\(.*(style\.css|js\/tabs\.js|js\/ui\/spec\.js)/;

test('AC11.2 舊測試改讀串接結果且斷言數不減', () => {
  for (const [f, why] of EXEMPT) assert.ok(why.trim(), `${f} 要寫理由`);
  const files = fs.readdirSync(HERE).filter((f) => /\.(test\.)?js$/.test(f) && f !== 'web-src.js');
  const bad = [];
  for (const f of files) {
    if (EXEMPT_SET.has(f)) continue;
    fs.readFileSync(path.join(HERE, f), 'utf8').split('\n').forEach((l, i) => { if (SINGLE.test(l)) bad.push(`${f}:${i + 1} ${l.trim().slice(0, 90)}`); });
  }
  assert.deepEqual(bad, [], '這些還在單檔讀取 style.css／js/tabs.js／js/ui/spec.js');
  for (const f of EXEMPT_SET) assert.ok(fs.existsSync(path.join(HERE, f)), `EXEMPT 過期：${f}`);
});

test('AC11.2 被改的測試 assert 數不少於基準 a2bd9bc', (t) => {
  const BASE = 'a2bd9bc';
  let names;
  try {
    execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: REPO, stdio: 'ignore' });
    names = execFileSync('git', ['diff', '--name-only', BASE, '--', 'v2/test'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter((f) => /\.test\.js$/.test(f));
  } catch { return t.skip('這個複本沒有基準 commit a2bd9bc'); }
  const count = (s) => (s.match(/\bassert(\.\w+)?\(/g) || []).length;
  for (const f of names) {
    if (f.endsWith('/web-src.test.js') || !fs.existsSync(path.join(REPO, f))) continue;
    try { execFileSync('git', ['cat-file', '-e', `${BASE}:${f}`], { cwd: REPO, stdio: 'ignore' }); } catch { continue; } // 基準沒有的新檔不比
    const before = execFileSync('git', ['show', `${BASE}:${f}`], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.ok(count(fs.readFileSync(path.join(REPO, f), 'utf8')) >= count(before), `${f} 的 assert 變少了`);
  }
});

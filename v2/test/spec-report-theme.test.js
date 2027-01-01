// node --test v2/test/spec-report-theme.test.js — 開發報告的版面範本（core/spec/report/report-theme.js＋report-theme-cli.js）。
// 守住：產生器輸出用到範本的每個 class 與 id（走樣檢查）、報告嵌的範本抽得回來、--from 只寫到 CC_REPORT_THEME_DIR 指的暫存資料夾。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractTheme, cssClasses, jsRefs, themeDrift, sampleReport, readTheme } from '../core/spec/report/report-theme.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'report-theme-cli.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-report-theme-'));
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, CC_REPORT_THEME_DIR: path.join(tmp, 'theme') } });

test('走樣檢查：範本用到的 class 與 id，示範報告都有', () => {
  const d = themeDrift({ ...readTheme(), html: sampleReport() });
  assert.deepEqual(d, { css: [], jsIds: [], jsClasses: [] });
});

test('報告頁 JS：網址 hash、搜尋字、切片名組進 innerHTML 前先跳脫（CodeQL xss-through-dom）', () => {
  const js = readTheme().js;
  const line = js.split(/\r?\n/).find((l) => l.startsWith('const esc='));
  assert.ok(line, '範本有 esc');
  const esc = new Function(`${line};return esc`)();
  assert.equal(esc(`<img src=x onerror="a('1')">&`), '&lt;img src=x onerror=&quot;a(&#39;1&#39;)&quot;&gt;&amp;');
  for (const raw of [`'+F.q+'`, `'+F.ac+'`, `'+F.slice+'</b>`, `'+F.type)`, `'+sname[sl]+'`, `'+c.dataset.slice+'）`]) assert.ok(!js.includes(raw), `沒跳脫：${raw}`);
  assert.ok(js.includes(`esc(F.q)`) && js.includes(`esc(sl+' '+sname[sl])`));
});

test('報告頁 JS：apply() 把切片名寫進麵包屑前先跳脫（含 HTML 字元的切片名不會變成標記）', () => {
  const evil = `<img src=x onerror="a(1)">`;
  const el = () => ({ classList: { toggle() {} }, style: {}, dataset: {}, innerHTML: '', textContent: '' });
  const els = { '#crumb': el(), '#none': el(), '#cnt-acs': el(), '.all': el(), '.sg[data-slice="S1"] .sl': { ...el(), title: evil } };
  const document = { documentElement: { dataset: {}, style: { setProperty() {} } }, querySelector: (q) => els[q] || null, querySelectorAll: () => [], getElementById: () => null };
  const page = new Function('document', 'localStorage', 'matchMedia', 'addEventListener', 'history', 'location',
    `${readTheme().js}
;return { F, apply };`)(document, undefined, () => ({ matches: false }), () => {}, { replaceState() {} }, { hash: '', pathname: '/' });
  page.F.slice = 'S1';
  page.apply();
  const crumb = els['#crumb'].innerHTML;
  assert.ok(!crumb.includes('<img'), `麵包屑有未跳脫的標記：${crumb}`);
  assert.ok(crumb.includes('&lt;img src=x onerror=&quot;a(1)&quot;&gt;'), crumb);
});

test('產生的報告嵌著範本，抽回來和範本檔一樣', () => {
  const html = sampleReport(), t = readTheme(), got = extractTheme(html);
  assert.equal(got.css.replace(/^\r?\n/, ''), t.css);
  assert.equal(got.js.replace(/^\r?\n/, ''), t.js);
});

test('手寫的定案稿取第一個 <style> 與第一個沒有 src 的 <script>', () => {
  const html = '<style>.a{}</style><style>.b{}</style><script src="x.js"></script><script>go()</script>';
  assert.deepEqual(extractTheme(html), { css: '.a{}', js: 'go()' });
});

test('class 與 id 的抽法：at-rule 條件、關鍵影格、宣告值、單字字串都不算', () => {
  assert.deepEqual([...cssClasses('@media (max-width:1px){.a .b{color:red}}@keyframes k{from{x:1}to{x:2}}.c:hover{w:1.5px}/* .z{} */')].sort(), ['a', 'b', 'c']);
  const r = jsRefs(`getElementById('x');$('#y .p');c.classList.add('flash');q('.dot.d-'+v)`);
  assert.deepEqual([...r.ids].sort(), ['x', 'y']);
  assert.ok(r.classes.has('dot') && r.classes.has('p') && !r.classes.has('flash'));
  const d = themeDrift({ css: '.a{}.flash{}', js: `$('#y');el.classList.add('flash')`, html: '<div class="a"></div>' });
  assert.deepEqual(d, { css: [], jsIds: ['y'], jsClasses: [] }, 'JS 執行時加的 class 不算缺，找不到的 id 要列');
});

test('report-theme-cli：--from 抽出範本並檢查、範本多了沒用到的 class 結束碼 1、用法錯結束碼 2', () => {
  const src = path.join(tmp, '定案.html');
  fs.writeFileSync(src, sampleReport());
  let r = cli('--from', src);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /已更新範本/);
  assert.match(r.stdout, /走樣檢查通過/);
  assert.equal(fs.readFileSync(path.join(tmp, 'theme', 'theme.css'), 'utf8'), readTheme().css, '只寫到暫存資料夾、內容和範本一樣');
  fs.appendFileSync(path.join(tmp, 'theme', 'theme.css'), '.zzz-new{color:red}');
  r = cli('--check');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /zzz-new/);
  assert.equal(cli().status, 2);
  assert.equal(cli('--from', path.join(tmp, '沒有.html')).status, 2);
});

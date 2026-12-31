// 測試共用讀檔輔助（T-040 R11／D19）：前端的 CSS、tabs.js、ui/spec.js 之後會拆成多檔，
// 守門測試改讀「串接結果」，拆檔前後斷言才不用逐支改。
//   css()      依 index.html 的 <link rel=stylesheet> 順序讀檔，內容直接相接
//   js(entry)  入口原文 + 依 import 出現順序深度優先附上「入口所屬子資料夾」裡的相對 import 子檔，檔與檔用 '\n' 相接
// 讀到的是原始位元組轉出的字串（不動換行），要 LF 的測試自己 replace。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

const rd = (f) => fs.readFileSync(f, 'utf8');

/** index.html 裡 <link rel=stylesheet> 的 href（依出現順序） */
export function linkHrefs({ web = WEB } = {}) {
  const html = rd(path.join(web, 'index.html'));
  const out = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) continue;
    const h = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (h) out.push(h[1]);
  }
  return out;
}

/** 依 <link> 順序讀得到的本地檔（/vendor 等不在 web 底下的略過） */
function cssFiles({ web = WEB } = {}) {
  return linkHrefs({ web })
    .map((h) => h.split(/[?#]/)[0])
    .filter((h) => h.startsWith('/'))
    .map((h) => path.join(web, ...h.slice(1).split('/')))
    .filter((f) => fs.existsSync(f));
}

export function css(opts = {}) {
  return cssFiles(opts).map(rd).join('');
}

// 靜態 import／re-export 的相對路徑（動態 import()、絕對路徑 '/js/…' 都不收）
function relImports(src) {
  const out = [];
  const re = /(?:^|[\n;])[ \t]*(?:import|export)\b(?:[^'"`;]*?\bfrom)?\s*(['"])(\.{1,2}\/[^'"]+)\1/g;
  for (const m of src.matchAll(re)) out.push(m[2]);
  return out;
}

/** 入口的串接檔清單（絕對路徑，入口在最前） */
export function jsFiles(entry, { web = WEB } = {}) {
  const top = path.join(web, ...entry.split('/'));
  const dir = top.replace(/\.js$/, '') + path.sep;
  const seen = new Set();
  const order = [];
  const visit = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    order.push(f);
    for (const rel of relImports(rd(f))) {
      const t = path.resolve(path.dirname(f), rel);
      if (t.startsWith(dir) && fs.existsSync(t) && fs.statSync(t).isFile()) visit(t);
    }
  };
  visit(top);
  return order;
}

export function js(entry, opts = {}) {
  return jsFiles(entry, opts).map(rd).join('\n');
}

function walk(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, ext));
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

/** 入口子資料夾裡沒被串進來的 .js（相對 web 的路徑）；子資料夾不存在時回空陣列 */
export function uncoveredJs(entry, { web = WEB } = {}) {
  const dir = path.join(web, ...entry.replace(/\.js$/, '').split('/'));
  const got = new Set(jsFiles(entry, { web }));
  return walk(dir, '.js').filter((f) => !got.has(f)).map((f) => path.relative(web, f).split(path.sep).join('/'));
}

/** style.css 與 css/**\/*.css 裡沒出現在 <link> 的檔（相對 web 的路徑） */
export function uncoveredCss({ web = WEB } = {}) {
  const linked = new Set(cssFiles({ web }).map((f) => path.resolve(f)));
  const all = [path.join(web, 'style.css'), ...walk(path.join(web, 'css'), '.css')].filter((f) => fs.existsSync(f));
  return all.filter((f) => !linked.has(path.resolve(f))).map((f) => path.relative(web, f).split(path.sep).join('/'));
}

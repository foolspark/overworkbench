// 介面不得再出現 emoji／單色圖示符號（一律用 icons.svg 的 SVG 圖示，見 util.js icon()），
// 以及程式引用的圖示名稱都要真的在 sprite 裡。內容（Claude 回覆、spec 檔等）不在此限：
// 真的要保留的那一行加註解「emoji-ok：原因」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAMES } from '../../tools/icons.mjs';
import { BUILTIN_ACTIONS } from '../core/actions.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const SKIP = new Set(['icons.svg', 'icons.LICENSE']);

// 彩色 emoji（含 U+1F000 起的平面、雜項符號與 dingbats、⭐、變體選擇符）＋曾當圖示用的單色符號
export const BANNED = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B06}\u{2B07}\u{2B1B}\u{2B1C}\u{FE0F}\u{2139}\u{23E9}-\u{23FA}✓✕✎✗☆★☰▶◀⏭⟳⇩⇧⬇⌕ⓘ⋯⋮▾▴]/u;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'vendor' ? [] : walk(p);
    return /\.(js|css|html)$/.test(d.name) && !SKIP.has(d.name) ? [p] : [];
  });
}
const sources = () => [...walk(WEB), ...fs.readdirSync(path.join(ROOT, '..', 'features'), { withFileTypes: true })
  .filter((d) => d.isDirectory()).map((d) => path.join(ROOT, '..', 'features', d.name, 'plugin.json')).filter((p) => fs.existsSync(p))];

test('前端、插件 manifest、內建動作沒有 emoji 或單色圖示符號（emoji-ok 註記的行除外）', () => {
  const hits = [];
  for (const f of sources()) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((ln, i) => {
      if (BANNED.test(ln) && !/emoji-ok：\S/.test(ln)) hits.push(`${path.relative(ROOT, f)}:${i + 1}  ${ln.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(hits, [], '請改用 icon()／withIcon()／iconHtml()；確定是內容才加「// emoji-ok：原因」\n' + hits.join('\n'));
});

test('偵測規則本身：抓得到 emoji 與單色符號，放過一般中文標點與箭頭', () => {
  for (const s of ['📌', '⚠', '✅', '✏️', '🧑‍🏫', '☆', '✕', '▶', '⋯', '🆔']) assert.ok(BANNED.test(s), s);
  for (const s of ['完整清單 →', '動作列＋Ctrl+K', '①', '「接續」', '…']) assert.ok(!BANNED.test(s), s);
});

test('icons.svg 與 tools/icons.mjs 的 NAMES 一致，授權檔在旁邊', () => {
  const svg = fs.readFileSync(path.join(WEB, 'icons.svg'), 'utf8');
  const ids = [...svg.matchAll(/<symbol id="i-([a-z0-9-]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids, [...new Set(NAMES)].sort());
  assert.match(svg, /Lucide v\d/);
  const lic = fs.readFileSync(path.join(WEB, 'icons.LICENSE'), 'utf8');
  assert.match(lic, /ISC License/); assert.match(lic, /Feather/);
});

test('程式引用的圖示名稱都在 sprite 裡', () => {
  const have = new Set(NAMES);
  const used = new Map();
  const add = (n, where) => { if (!used.has(n)) used.set(n, where); };
  const RE = [/:\s*\[\s*'([a-z0-9-]+)',\s*'(?:ok|warn|danger|accent|dim)',\s*'/g, /\b(?:icon|iconHtml|withIcon|withIconHtml)\(\s*'([a-z0-9-]+)'/g, /\bicon: '([a-z0-9-]+)'/g, /#i-([a-z0-9-]+)/g];
  for (const f of walk(WEB)) {
    const s = fs.readFileSync(f, 'utf8');
    for (const re of RE) for (const m of s.matchAll(re)) add(m[1], path.relative(ROOT, f));
    // 三元式選圖示（例：icon(c.pinned ? 'star-off' : 'star')、icon: c.pinned ? …）
    for (const m of s.matchAll(/(?:\b(?:icon|withIcon|iconHtml|withIconHtml)\(\s*|\bicon: )[^?\n]*?\?\s*'([a-z0-9-]+)'\s*:\s*'([a-z0-9-]+)'/g)) { add(m[1], path.relative(ROOT, f)); add(m[2], path.relative(ROOT, f)); }
  }
  for (const a of BUILTIN_ACTIONS) add(a.icon, 'core/actions.js ' + a.id);
  for (const f of sources().filter((p) => p.endsWith('plugin.json'))) add(JSON.parse(fs.readFileSync(f, 'utf8')).icon, path.relative(ROOT, f));
  const missing = [...used].filter(([n]) => !have.has(n)).map(([n, w]) => `${n}（${w}）`);
  assert.deepEqual(missing, [], '把名稱加進 tools/icons.mjs 的 NAMES 再重跑產生器');
  assert.ok(used.size > 40, `只找到 ${used.size} 個引用，比對規則可能失效`);
});

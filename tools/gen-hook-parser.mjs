#!/usr/bin/env node
// 產生器（T-037 R4）：把共用待辦解析器 v2/web/js/issue-line.js 轉成 CJS，內嵌進 Claude 端 hook 的標記區塊。
// hook 要維持單檔自足（手動安裝只複製一個檔），所以不在執行期 require 共用檔；改解析器後執行 `node tools/gen-hook-parser.mjs` 重產。
// 換行：render 先把正本正規化成 \n；寫回 hook 時區塊的換行跟著目標檔原本的換行；比對前雙方都把 \r\n 正規化成 \n。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = path.join(ROOT, 'v2/web/js/issue-line.js');
const SCRIPTS = path.join(ROOT, 'v2/plugins/handoff/claude/scripts');
export const TARGETS = ['issues-hint.cjs', 'handoff-guard.cjs'].map((f) => path.join(SCRIPTS, f));
export const REGEN_CMD = 'node tools/gen-hook-parser.mjs';
export const BEGIN = '// >>> 自動產生、勿手改：共用待辦解析器（來源 v2/web/js/issue-line.js；重產：' + REGEN_CMD + '）';
export const END = '// <<< 自動產生結束';

const lf = (s) => s.replace(/\r\n/g, '\n');

// 正本（ESM）→ 區塊文字（只用 \n，含首尾標記，不含結尾換行）
export function render(source = fs.readFileSync(SOURCE, 'utf8')) {
  const src = lf(source);
  const names = [...src.matchAll(/^export const (\w+)/gm)].map((m) => m[1]);
  if (!names.length) throw new Error('issue-line.js 沒有 export const');
  const body = src.replace(/^export const /gm, 'const ').replace(/\s+$/, '');
  return [BEGIN, 'const IL = (() => {', body, `return { ${names.join(', ')} };`, '})();', END].join('\n');
}

// 取出目標檔現有的區塊（含標記，換行正規化成 \n）；沒有回 null
export function extractBlock(text) {
  const t = lf(text), a = t.indexOf(BEGIN), b = t.indexOf(END);
  if (a < 0 || b < a) return null;
  return t.slice(a, b + END.length);
}

// 比對內嵌區塊與正本（雙方都先把 \r\n 正規化成 \n）：一致回 null，不一致回錯誤訊息字串
export function compareBlock(text, block = render()) {
  const have = extractBlock(text);
  if (have === null) return `找不到內嵌區塊，請執行 ${REGEN_CMD}`;
  if (have !== lf(block)) return `內嵌區塊與 v2/web/js/issue-line.js 不一致（不要手改區塊），請執行 ${REGEN_CMD}`;
  return null;
}

// 把區塊寫進目標檔文字（有標記就換掉，沒有就插在最後一個頂層 require 之後）；換行沿用目標檔
export const apply = (text, block = render()) => embed(text, block);

export function embed(text, block = render()) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const out = lf(block).replace(/\n/g, eol);
  const a = text.indexOf(BEGIN), b = text.indexOf(END);
  if (a >= 0 && b > a) return text.slice(0, a) + out + text.slice(b + END.length);
  const reqs = [...text.matchAll(/^const \w+ = require\('[\w:/]+'\);\r?\n/gm)];
  if (!reqs.length) throw new Error('找不到可插入的位置（頂層 require）');
  const last = reqs[reqs.length - 1], at = last.index + last[0].length;
  return text.slice(0, at) + eol + out + eol + text.slice(at);
}

export function run(targets = TARGETS, block = render()) {
  const changed = [];
  for (const f of targets) {
    const before = fs.readFileSync(f, 'utf8'), after = embed(before, block);
    if (after !== before) { fs.writeFileSync(f, after); changed.push(f); }
  }
  return changed;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const changed = run();
  console.log(changed.length ? `已更新：${changed.map((f) => path.basename(f)).join('、')}` : '兩支 hook 的內嵌區塊已是最新');
}

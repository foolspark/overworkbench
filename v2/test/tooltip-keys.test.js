// node --test v2/test/tooltip-keys.test.js — T-034 S9（R11）：頂列兩顆按鈕的快捷鍵提示和 keys.js MAP 綁定一致。
// keys.js 沒有匯出 MAP（也不能在 node import，裡面碰 window 的只有 wireKeys），所以這裡解析原始碼。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

// 取自新 main（含 CC-140 的 favicon 行）的 v2/web/index.html 總行數（B7：只改行內文字、不增減行；測試不呼叫 git）
// 62 → 72：依據 T-040 S2（D4），style.css 拆檔多 10 個 <link>；72 → 71：依據 T-040 S9（D4），頂列移除 #fb-btn
// 71 → 69：依據 T-042（S4），頂列三顆需求鈕收成一顆 #req-btn
const INDEX_HTML_LINES = 69;

const LABELS = { 'toggle-side': { id: 'side-toggle', label: '側欄' }, 'toggle-insp': { id: 'insp-toggle', label: '脈絡' } };

function parseMap(src) {
  const body = /const MAP = \[([\s\S]*?)\n\];/.exec(src);
  assert.ok(body, 'keys.js 找不到 MAP');
  return [...body[1].matchAll(/\{([^}]*)\}/g)].map((m) => {
    const o = {};
    for (const part of m[1].split(',')) {
      const kv = /^\s*(\w+)\s*:\s*(.+?)\s*$/.exec(part);
      if (!kv) continue;
      const v = kv[2];
      o[kv[1]] = v === 'true' ? true : v === 'false' ? false : v.replace(/^'|'$/g, '');
    }
    return o;
  });
}

const keyText = (m) => `${m.ctrl ? 'Ctrl+' : ''}${m.shift ? 'Shift+' : ''}${m.k.length === 1 ? m.k.toUpperCase() : m.k}`;
const titleOf = (html, id) => {
  const m = new RegExp(`<button id="${id}"[^>]*?title="([^"]*)"`).exec(html);
  return m ? m[1] : null;
};

// 預期字串由 MAP 推導；回傳不一致清單（空陣列＝一致）
function compareHints(html, map) {
  const errs = [];
  for (const [cmd, { id, label }] of Object.entries(LABELS)) {
    const m = map.find((x) => x.cmd === cmd);
    if (!m) { errs.push(`MAP 缺 ${cmd}`); continue; }
    const want = `${label}（${keyText(m)}）`;
    const got = titleOf(html, id);
    if (got !== want) errs.push(`${id}：預期「${want}」實際「${got}」`);
  }
  return errs;
}

test('AC11.1 側欄與資訊欄提示保留標籤，且和 keys.js 綁定一致', () => {
  const html = read('v2/web/index.html');
  const map = parseMap(read('v2/web/js/keys.js'));
  assert.equal(titleOf(html, 'side-toggle'), '側欄（Ctrl+Shift+B）');
  assert.equal(titleOf(html, 'insp-toggle'), '脈絡（Ctrl+Shift+I）');
  for (const id of ['side-toggle', 'insp-toggle']) {
    const t = titleOf(html, id);
    assert.ok(!t.includes('Ctrl+B）') && !t.includes('Ctrl+I）'), `${id} 仍是舊提示`);
  }
  for (const [cmd, k] of [['toggle-side', 'b'], ['toggle-insp', 'i']]) {
    const m = map.find((x) => x.cmd === cmd);
    assert.ok(m, cmd);
    assert.equal(m.k, k);
    assert.equal(m.ctrl, true);
    assert.equal(m.shift, true);
  }
  assert.deepEqual(compareHints(html, map), []);
});

test('AC11.2 提示比對由 MAP 推導、行數等於基準常數，TUI 的 Ctrl+B 不被誤改', () => {
  const html = read('v2/web/index.html');
  const keys = read('v2/web/js/keys.js');
  const map = parseMap(keys);
  assert.equal(map.length, 8);
  const fake = map.map((m) => (m.cmd === 'toggle-side' ? { ...m, k: 'x' } : m));
  const errs = compareHints(html, fake);
  assert.ok(errs.length >= 1 && errs.some((e) => e.includes('side-toggle')), '假 MAP 應被抓到');
  assert.equal(html.split('\n').length - (html.endsWith('\n') ? 1 : 0), INDEX_HTML_LINES);
  const k1 = keys.split('\n')[0];
  assert.ok(k1.includes('Ctrl+B') && !k1.includes('Ctrl+Shift+B'));
  // 用內容找那一行（README 上方段落會增減，不寫死行號）
  const r53 = read('README.md').split('\n').find((l) => l.includes('刻意避開'));
  assert.ok(r53 && r53.includes('Ctrl+B') && !r53.includes('Ctrl+Shift+B'));
});

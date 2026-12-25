// 終端「選取文字」檢視（#59）的純邏輯：buffer → 可選取的文字行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bufferText } from '../web/js/termtext-map.js';

// 假的 xterm buffer：rows＝[{ s: 這一列的完整內容（含尾端空白，等同 translateToString(false)）, w: isWrapped, hole: 最後一格是空格子 }]
// 空格子（全形字在列尾放不下、整個移到下一列）translateToString 會畫成空白，但 getChars() 是 ''；真的空白字元 getChars() 是 ' '
const fake = (rows, { type = 'normal', viewportY = 0 } = {}) => ({
  type, viewportY, length: rows.length,
  getLine: (i) => (i < 0 || i >= rows.length ? undefined : {
    isWrapped: !!rows[i].w, length: rows[i].s.length,
    translateToString: (trim) => (trim ? rows[i].s.replace(/\s+$/, '') : rows[i].s),
    getCell: (x) => (x === rows[i].s.length - 1 ? { getChars: () => (rows[i].hole ? '' : rows[i].s.at(-1)), getWidth: () => 1 }
      : x === 0 ? { getChars: () => rows[i].s[0] || '', getWidth: () => (/[\u3000-\u9fff\uff00-\uffef]/.test(rows[i].s[0] || '') ? 2 : 1) } : undefined),
  }),
});
const R = (s, w, hole) => ({ s, w, hole });

test('一般列：去掉每行尾端空白，逐行以 \\n 接起', () => {
  const r = bufferText(fake([R('hello   '), R('  world  ')]));
  assert.equal(r.text, 'hello\n  world');
  assert.equal(r.top, 0);
});

test('軟換行（isWrapped）接回同一行，接縫處不補換行也不吃空白', () => {
  const r = bufferText(fake([R('abc de'), R('f ghi', true), R('jk  ', true), R('next')]));
  assert.equal(r.text, 'abc def ghijk\nnext');
});

test('接縫處原本的空白保留（前一列結尾是空白、下一列接續）', () => {
  const r = bufferText(fake([R('foo '), R('bar', true)]));
  assert.equal(r.text, 'foo bar');
});

test('尾端空白行去掉，中間的空白行保留', () => {
  const r = bufferText(fake([R('a'), R('   '), R('b'), R('    '), R('')]));
  assert.equal(r.text, 'a\n\nb');
});

test('空緩衝與全空白：回空字串、top 0', () => {
  assert.deepEqual(bufferText(fake([])), { lines: [], text: '', top: 0 });
  assert.deepEqual(bufferText(fake([R('  '), R('')])), { lines: [], text: '', top: 0 });
  assert.deepEqual(bufferText(null), { lines: [], text: '', top: 0 });
});

test('top＝viewport 頂端那一列落在第幾個邏輯行（軟換行的續列算在它的開頭那行）', () => {
  const rows = [R('l0'), R('l1 part1'), R('part2', true), R('l2'), R('l3')];
  assert.equal(bufferText(fake(rows, { viewportY: 0 })).top, 0);
  assert.equal(bufferText(fake(rows, { viewportY: 1 })).top, 1);
  assert.equal(bufferText(fake(rows, { viewportY: 2 })).top, 1, '續列 → 它所屬的那一行');
  assert.equal(bufferText(fake(rows, { viewportY: 3 })).top, 2);
  assert.equal(bufferText(fake(rows, { viewportY: 4 })).top, 3);
});

test('top 不超過去掉尾端空白行後的最後一行', () => {
  const r = bufferText(fake([R('a'), R('b'), R(''), R('')], { viewportY: 3 }));
  assert.equal(r.text, 'a\nb');
  assert.equal(r.top, 1);
});

test('CJK 全形字原樣保留（translateToString 已把寬字元處理成一個字）', () => {
  const r = bufferText(fake([R('你好，世界  '), R('「測試」', true)]));
  assert.equal(r.text, '你好，世界  「測試」');
});

test('全形字在列尾放不下留下的空格子不算內容：接回時不多一個空白（自檢實測過）', () => {
  const r = bufferText(fake([R('測試軟 ', false, true), R('換行接回', true)]));
  assert.equal(r.text, '測試軟換行接回');
  const real = bufferText(fake([R('同一行 ', false, false), R('用來', true)]));
  assert.equal(real.text, '同一行 用來', '真的空白字元照留');
  const erased = bufferText(fake([R('foo ', false, true), R('bar', true)]));
  assert.equal(erased.text, 'foo bar', '擦掉的格子（getChars 也是空的）但下一列開頭不是寬字元：是真的間隔，要留');
});

test('lines 與 text 一致', () => {
  const r = bufferText(fake([R('a'), R('b c', true), R('d')]));
  assert.deepEqual(r.lines, ['ab c', 'd']);
  assert.equal(r.text, r.lines.join('\n'));
});

test('alternate screen：照樣取目前畫面的內容', () => {
  const r = bufferText(fake([R('TUI top'), R(''), R('status')], { type: 'alternate' }));
  assert.equal(r.text, 'TUI top\n\nstatus');
});

test('讀不到的列（getLine 回 undefined）當空列，不丟例外', () => {
  const buf = fake([R('a'), R('b')]);
  buf.length = 3;
  assert.equal(bufferText(buf).text, 'a\nb');
});

test('termtext.js：開檢視不經 feed、不送 PTY；內容用 textContent 放進 pre、不用 innerHTML', () => {
  const src = readFileSync(new URL('../web/js/termtext.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bfeed\(|\.send\(|wsSend|innerHTML/);
  assert.match(src, /textContent|h\('pre/);
});

test('手機版面：「選取文字」檢視的標題列放在底部、內容區撐頂端安全區；只在手機區塊、只限 termtext (#64)', () => {
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 768px)'));
  assert.match(mobile, /\.box\.termtext \.box-h \{ order: 2;[^}]*env\(safe-area-inset-bottom\)[^}]*border-top:/);
  assert.match(mobile, /\.box\.termtext \.box-b \{ order: 1;[^}]*env\(safe-area-inset-top\)/);
  assert.equal(css.split('.box.termtext .box-h').length - 1, 1, '桌面規則不動');
});

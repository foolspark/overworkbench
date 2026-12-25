// 桌面輸入框快速移動游標（#140）：按鍵對應、輸入框框界、點擊定位與跳頭尾的換算都是純函式（web/js/cursorjump-map.js），在這裡測。
// 列模型用字串造：每個字元一格，全形字（CJK）佔兩格（第二格寬 0、字元空字串），跟 xterm buffer 的 getCell 一樣。
// claude 畫面的假設（框線是整列的 ─、提示符號「❯ 」、續行縮排與提示符號同寬）用這裡的測試釘住；真機若不同要回來改 map。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cursorKeyFor, isRuleRow, inputBox, rowStep, colSteps, edgeTarget } from '../web/js/cursorjump-map.js';

const wide = (ch) => /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch);
const toCells = (s, cols = 40) => {
  const cells = [];
  for (const ch of s) { if (wide(ch)) cells.push({ ch, w: 2 }, { ch: '', w: 0 }); else cells.push({ ch, w: 1 }); }
  while (cells.length < cols) cells.push({ ch: ' ', w: 1 });
  return cells;
};
const screen = (lines) => { const rows = lines.map((l) => toCells(l)); return { row: (y) => rows[y] || null, rows: rows.length }; };
const RULE = '─'.repeat(40);
const key = (k, o = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });

test('cursorKeyFor：macOS 的 ⌘ 組合與 Windows 的 Ctrl+Home／End；Option／Ctrl＋方向鍵不攔（claude 本來就認）', () => {
  const mac = { mac: true }, win = { mac: false };
  assert.equal(cursorKeyFor(key('ArrowLeft', { metaKey: true }), mac), 'lineStart');
  assert.equal(cursorKeyFor(key('ArrowRight', { metaKey: true }), mac), 'lineEnd');
  assert.equal(cursorKeyFor(key('Backspace', { metaKey: true }), mac), 'killLineStart');
  assert.equal(cursorKeyFor(key('ArrowUp', { metaKey: true }), mac), 'inputStart');
  assert.equal(cursorKeyFor(key('ArrowDown', { metaKey: true }), mac), 'inputEnd');
  assert.equal(cursorKeyFor(key('ArrowLeft', { altKey: true }), mac), null, 'Option+← 交給 xterm（ESC[1;3D，claude 當跳詞）');
  assert.equal(cursorKeyFor(key('Backspace', { altKey: true }), mac), null, 'Option+Delete 交給 xterm（ESC DEL，claude 當刪詞）');
  assert.equal(cursorKeyFor(key('ArrowLeft', { metaKey: true, shiftKey: true }), mac), null, '帶 Shift 不攔');
  assert.equal(cursorKeyFor(key('ArrowLeft', { metaKey: true }), win), null, 'Windows 鍵不當 ⌘');
  assert.equal(cursorKeyFor(key('Home', { ctrlKey: true }), win), 'inputStart');
  assert.equal(cursorKeyFor(key('End', { ctrlKey: true }), win), 'inputEnd');
  assert.equal(cursorKeyFor(key('ArrowLeft', { ctrlKey: true }), win), null, 'Ctrl+← 交給 xterm（ESC[1;5D，claude 當跳詞）');
  assert.equal(cursorKeyFor(key('Home', { ctrlKey: true }), mac), null, 'macOS 的 Ctrl+Home 不攔');
  assert.equal(cursorKeyFor(key('ArrowLeft', { metaKey: true, isComposing: true }), mac), null, '組字中不攔');
});

test('isRuleRow：整列只有框線字元（含圓角），而且畫滿六成以上才算框線', () => {
  assert.equal(isRuleRow(toCells(RULE)), true);
  assert.equal(isRuleRow(toCells('╭' + '─'.repeat(30) + '╮')), true);
  assert.equal(isRuleRow(toCells('  ' + '─'.repeat(30))), true);
  assert.equal(isRuleRow(toCells('  ' + '─'.repeat(10))), false, '輸入內容裡短的 ──── 不算');
  assert.equal(isRuleRow(toCells('───')), false, '太短的不算（可能是內容裡的破折號）');
  assert.equal(isRuleRow(toCells('─'.repeat(20) + ' 標題')), false);
  assert.equal(isRuleRow(toCells('')), false, '空白列不是框線');
});

test('inputBox：游標所在的框（上下各一條框線）、內文起始欄；找不到框或游標在框外回 null', () => {
  const s = screen(['輸出一', RULE, '❯ hello world', '  第二行', RULE, '  ? for shortcuts']);
  assert.deepEqual(inputBox(s.row, s.rows, 2), { top: 2, bottom: 3, startCol: 2 });
  assert.deepEqual(inputBox(s.row, s.rows, 3), { top: 2, bottom: 3, startCol: 2 });
  assert.equal(inputBox(s.row, s.rows, 0), null, '游標在框外（上方輸出）');
  assert.equal(inputBox(s.row, s.rows, 5), null, '游標在框外（下方提示）');
  assert.equal(inputBox(s.row, s.rows, 1), null, '游標在框線上');
  const noBottom = screen([RULE, '❯ hi', '']);
  assert.equal(inputBox(noBottom.row, noBottom.rows, 1), null, '少一條框線不猜');
  const noPrompt = screen([RULE, 'Do you want to proceed?', RULE]);
  assert.equal(inputBox(noPrompt.row, noPrompt.rows, 1), null, '框裡沒有提示符號（選單、對話框）不動作');
  const boxed = screen(['╭' + '─'.repeat(36) + '╮', '│ > hi' + ' '.repeat(32) + '│', '╰' + '─'.repeat(36) + '╯']);
  assert.deepEqual(inputBox(boxed.row, boxed.rows, 1), { top: 1, bottom: 1, startCol: 4 }, '舊版的圓角框：左側框線也跳過');
  const pasted = screen([RULE, '❯ 第一行', '  ' + '─'.repeat(30), '  第三行', RULE]);
  assert.deepEqual(inputBox(pasted.row, pasted.rows, 3), { top: 1, bottom: 3, startCol: 2 }, '輸入內容裡夠長的線：下一列沒有提示符號，繼續往上找');
  const bash = screen([RULE, '! ls', RULE]);
  assert.deepEqual(inputBox(bash.row, bash.rows, 1), { top: 1, bottom: 1, startCol: 2 }, 'bash 模式的「! 」');
});

test('rowStep：一次一步，到了或再走會出框就停', () => {
  const box = { top: 2, bottom: 5, startCol: 2 };
  assert.equal(rowStep(box, 5, 2), 'up');
  assert.equal(rowStep(box, 2, 4), 'down');
  assert.equal(rowStep(box, 3, 3), null, '到了');
  assert.equal(rowStep(box, 3, 1), null, '目標在框線上');
  assert.equal(rowStep(box, 3, 6), null, '目標在框下面');
  assert.equal(rowStep(box, 1, 3), null, '游標已經不在框裡（例如 ↑ 叫出了別的畫面）');
  assert.equal(rowStep(null, 3, 3), null);
});

test('colSteps：同一列按字元數算（全形字算一下），夾在內文範圍', () => {
  const box = { top: 0, bottom: 0, startCol: 2 };
  const row = toCells('❯ ab中文cd');
  // 欄位：❯0 ␠1 a2 b3 中4,5 文6,7 c8 d9；內文尾＝10
  assert.equal(colSteps(row, 10, 2, box), -6, '從行尾到 a：d c 文 中 b a 六個字');
  assert.equal(colSteps(row, 2, 8, box), 4, 'a→c：a b 中 文');
  assert.equal(colSteps(row, 2, 6, box), 3, '點在「文」左半：a b 中');
  assert.equal(colSteps(row, 2, 5, box), 3, '點在「中」右半：過了「中」');
  assert.equal(colSteps(row, 8, 5, box), -1, '往左點在「中」右半：停在「中」後面');
  assert.equal(colSteps(row, 4, 0, box), -2, '點在提示符號上＝到內文開頭');
  assert.equal(colSteps(row, 2, 30, box), 6, '點在行尾後面的空白＝到內文尾（a b 中 文 c d）');
  assert.equal(colSteps(row, 5, 5, box), 0);
  assert.equal(colSteps(row, 13, 6, box), -3, '游標在內文尾之後的空白：從內文尾算（d c 文）');
  const right = toCells('│ > hi  │');
  assert.equal(colSteps(right, 4, 8, { top: 0, bottom: 0, startCol: 4 }), 2, '右側框線不算內文');
  const spaces = toCells('❯ a  b');
  assert.equal(colSteps(spaces, 2, 6, box), 4, '內文中間的空白也是字元');
});

test('edgeTarget：跳整段輸入的開頭／結尾＝走到框的第一／最後一列，再 Home／End（不連送 ←，空框時不會觸發 claude 的「再按一次 ←」）', () => {
  const box = { top: 2, bottom: 5, startCol: 2 };
  assert.deepEqual(edgeTarget(box, 'start'), { y: 2, then: 'home' });
  assert.deepEqual(edgeTarget(box, 'end'), { y: 5, then: 'end' });
  assert.equal(edgeTarget(null, 'start'), null);
  // 從第 4 列走到開頭：up、up，然後停在第一列不再送 ↑
  const seen = []; let y = 4;
  for (let d; (d = rowStep(box, y, box.top)); ) { seen.push(d); y += d === 'up' ? -1 : 1; }
  assert.deepEqual(seen, ['up', 'up']);
});

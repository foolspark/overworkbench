// 終端「捲到最下面」浮動按鈕（#54）：要不要顯示的判定是純函式（web/js/termscroll-map.js），在這裡測。
// 按鈕的接線（捲動／輸出／切分頁時更新、按下不搶焦點）靠 Electron 自檢（CC_BOOT_SHOT_SCRIPT）；真機的螢幕鍵盤只能真機驗。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { showScrollBottom } from '../web/js/termscroll-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8');

test('在最底部時不顯示 (#54)', () => {
  assert.equal(showScrollBottom({ type: 'normal', viewportY: 120, baseY: 120 }), false);
});

test('往上捲（viewportY < baseY）時顯示，捲回底部就不顯示 (#54)', () => {
  assert.equal(showScrollBottom({ type: 'normal', viewportY: 119, baseY: 120 }), true);
  assert.equal(showScrollBottom({ type: 'normal', viewportY: 0, baseY: 120 }), true);
});

test('alternate screen 沒有回看緩衝：一律不顯示 (#54)', () => {
  assert.equal(showScrollBottom({ type: 'alternate', viewportY: 0, baseY: 0 }), false);
  assert.equal(showScrollBottom({ type: 'alternate', viewportY: 3, baseY: 10 }), false, '就算數字看起來不在底部也不顯示');
});

test('空緩衝（還沒有任何回看）不顯示；缺值或沒有 buffer 也不顯示 (#54)', () => {
  assert.equal(showScrollBottom({ type: 'normal', viewportY: 0, baseY: 0 }), false);
  assert.equal(showScrollBottom(null), false);
  assert.equal(showScrollBottom(undefined), false);
  assert.equal(showScrollBottom({ type: 'normal' }), false);
});

test('按鈕只捲動、不送東西進 PTY，按下擋掉預設行為（不搶焦點、不叫出／收起螢幕鍵盤） (#54)', () => {
  const src = read('js/termscroll.js');
  assert.match(src, /scrollToBottom\(\)/);
  assert.doesNotMatch(src, /\bfeed\(|wsSend|\.focus\(\)/, '不經 feed、不直接送 WS、不呼叫 focus');
  assert.match(src, /'pointerdown'[^\n]*preventDefault/);
  assert.match(src, /'mousedown'[^\n]*preventDefault/);
});

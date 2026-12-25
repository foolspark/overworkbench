// 螢幕鍵盤字元被 xterm 丟掉的補送（#51）：判斷是純函式（web/js/textinput-map.js）。下面的事件順序是依 xterm 原始碼推得的情境，
// 「全形標點」那一種尚待真機紀錄（?inputlog=1）證實；「iOS 注音鍵盤打數字（keyCode 229）」那一種是真機紀錄。
// 螢幕鍵盤只能真機驗；這裡守的是「只補 xterm 會丟的那一種、其他路徑一個字都不多送」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDropGuard } from '../web/js/textinput-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

// 依序餵事件，回傳補送的文字。'data' ＝ xterm 這時候觸發了 onData；'tick' ＝ 跑完目前排著的 setTimeout(0)
// （xterm 在 229 的 keydown 排的比對計時器早於 guard 在 input 排的，所以 xterm 的 'data' 一定寫在 guard 的 'tick' 前面）
function run(events) {
  const out = [], q = [];
  const g = createDropGuard({ send: (d) => out.push(d), setTimeout: (fn) => q.push(fn) });
  for (const ev of events) {
    if (ev === 'data') g.data();
    else if (ev === 'tick') q.splice(0).forEach((fn) => fn());
    else if (ev.type === 'keydown') g.keydown(ev);
    else if (ev.type === 'keyup') g.keyup();
    else if (ev.type === 'input') g.input(ev);
  }
  q.splice(0).forEach((fn) => fn());
  return out;
}
const kd = (keyCode, key, extra = {}) => ({ type: 'keydown', keyCode, key, ...extra });
const ku = { type: 'keyup' };
const ins = (data, extra = {}) => ({ type: 'input', inputType: 'insertText', data, ...extra });

test('全形標點（推測的事件順序）：keydown 沒送出字、也沒有 keypress，insertText 要補送 (#51)', () => {
  assert.deepEqual(run([kd(0, '，'), ins('，'), ku]), ['，']);
  assert.deepEqual(run([kd(0, '。'), ins('。'), ku, kd(0, '？'), ins('？'), ku]), ['。', '？']);
});

test('xterm 自己送出的不補：半形標點與數字在 keydown 送、字母在 keypress 送 (#51)', () => {
  assert.deepEqual(run([kd(188, ','), 'data', ins(','), ku]), []);
  assert.deepEqual(run([kd(49, '1'), 'data', ins('1'), ku]), []);
  assert.deepEqual(run([kd(65, 'a'), 'data', ins('a'), ku]), [], 'keypress 送出後的 input');
});

test('組字中（isComposing）、組字類 input 一律不補 (#51)', () => {
  assert.deepEqual(run([kd(0, 'ㄅ', { isComposing: true }), ins('ㄅ'), ku]), []);
  assert.deepEqual(run([kd(229, 'Unidentified'), ins('你', { inputType: 'insertCompositionText' }), ku]), [], '組字中的 input');
  assert.deepEqual(run([kd(0, '，'), ins('你', { inputType: 'insertCompositionText' }), ku]), []);
  assert.deepEqual(run([kd(0, '，'), ins('，', { isComposing: true }), ku]), []);
  assert.deepEqual(run([kd(229, 'Unidentified'), ins('，', { isComposing: true }), ku]), []);
});

test('iOS 注音鍵盤打數字（真機紀錄）：keyCode 229、xterm 的比對計時器在 input 之前就跑完、沒送出，要在 input 之後補送 (#51)', () => {
  // 24884 keydown key="2" keyCode=229 → 24887 beforeinput → 24888 input insertText "2" → 24892 keyup，中間沒有 onData
  assert.deepEqual(run([kd(229, '2'), 'tick', ins('2'), ku]), ['2']);
  assert.deepEqual(run([kd(229, '1'), 'tick', ins('1'), 'tick', ku, kd(229, '2'), 'tick', ins('2'), ku]), ['1', '2']);
  assert.deepEqual(run([kd(0, 'Process'), 'tick', ins('3'), ku]), ['3'], 'key=Process 同 229');
  assert.deepEqual(run([kd(229, '4'), 'tick', ins('4'), ku, 'tick']), ['4'], 'keyup 早於補送的計時器也要送');
});

test('229 但 xterm 自己比對 textarea 送出了（input 早於它的計時器，例如 Android）：不補，不會多一份 (#51)', () => {
  assert.deepEqual(run([kd(229, 'Unidentified'), ins('，'), 'data', 'tick', ku]), []);
  assert.deepEqual(run([kd(229, 'Unidentified'), ins('，'), ku, 'data', 'tick']), [], 'xterm 在 keyup 之後才送也算');
});

test('沒有 keydown、或 keyup 之後才來的 insertText 是 xterm 自己會送的，不補 (#51)', () => {
  assert.deepEqual(run([ins('，')]), [], '沒有 keydown（xterm 的 _keyDownSeen 為 false）');
  assert.deepEqual(run([kd(0, '，'), ku, ins('，')]), [], 'keyup 之後（選字列、自動修正）');
});

test('同一下鍵只補一次；下一下鍵重新判斷 (#51)', () => {
  assert.deepEqual(run([kd(0, '，'), ins('，'), ins('，'), ku]), ['，']);
  assert.deepEqual(run([kd(188, ','), 'data', ins(','), ku, kd(0, '，'), ins('，'), ku]), ['，']);
});

test('沒有 data 的 input、或刪除類 input 不補 (#51)', () => {
  assert.deepEqual(run([kd(0, '，'), ins('')]), []);
  assert.deepEqual(run([kd(8, 'Backspace'), { type: 'input', inputType: 'deleteContentBackward', data: null }]), []);
});

test('tabs.js 接線：keydown 掛 pane 的 capture（早於 xterm），input 掛 textarea 的 bubble（晚於 xterm），onData 要通知 guard (#51)', () => {
  const src = fs.readFileSync(path.join(web, 'js', 'tabs.js'), 'utf8');
  assert.match(src, /term\.onData\(\(d\) => \{ guard\.data\(\); feed\(tab, d\); \}\)/);
  assert.match(src, /pane\.addEventListener\('keydown', [^\n]*guard\.keydown\(e\)[^\n]*, true\)/);
  assert.match(src, /createDropGuard\(\{ send: \(d\) => feed\(tab, d\) \}\)/, '補送一樣走 feed、不帶 fromPaste');
  assert.match(src, /ta\.addEventListener\('input', \(e\) => guard\.input\(e\)\);/, 'input 不可帶 capture');
});

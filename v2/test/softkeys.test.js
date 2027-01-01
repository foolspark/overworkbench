// 手機終端輸入（T-001 R11）：特殊鍵列的鍵→序列、長按連發、螢幕鍵盤避讓的計算、觸控位移→捲動行數都是純函式（web/js/softkeys-map.js），在這裡測。
// 畫面與真的送進 PTY 的路徑靠 Electron 自檢（CC_BOOT_TOUCH＋CC_BOOT_SHOT_SCRIPT）；螢幕鍵盤、IME 只能真機驗。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOFT_KEYS, softKeySeq, createRepeater, keyboardInset, panLines, mergeSoftKeyOrder, isDefaultSoftKeyOrder,
  normalizeSoftKeyHidden, visibleSoftKeys, toggleSoftKeyHidden, isDefaultSoftKeys } from '../web/js/softkeys-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8').replace(/\r\n/g, '\n'); // Windows 簽出是 CRLF：正規式一律對 LF

test('特殊鍵列每個鍵的序列與實體鍵盤相同 [T-001 AC11.1]', () => {
  const want = { esc: '\x1b', tab: '\t', newline: '\x1b\r', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', enter: '\r' };
  for (const [id, seq] of Object.entries(want)) assert.equal(softKeySeq(id), seq, id);
  assert.equal(softKeySeq('nope'), '', '不認得的鍵不送任何東西');
  assert.equal(softKeySeq('kbd'), '', '「鍵盤」鈕只管焦點，不送序列');
  assert.equal(softKeySeq('actions'), '', '「動作」鍵只切換動作列的顯示，不送序列 (#56)');
  assert.equal(softKeySeq('paste'), '', '貼上鍵不送 \\x16：claude 的 Ctrl+V 讀的是電腦那端的剪貼簿 (#50)');
  assert.equal(softKeySeq('ctrl-c'), '', 'Ctrl+C 已從鍵列移除 (#50)；Tab 在 #55 追加時加回來');
  assert.equal(softKeySeq('settings'), '', '齒輪鈕只開鍵列設定清單，不送序列 (#55)');
});

test('Home／End 的序列與實體鍵盤經 xterm 6 送出的相同：一般 ESC [ H／F，application cursor keys 開著時 ESC O H／F (#52)', () => {
  assert.deepEqual(['home', 'end'].map((k) => softKeySeq(k)), ['\x1b[H', '\x1b[F']);
  assert.deepEqual(['home', 'end'].map((k) => softKeySeq(k, { appCursor: true })), ['\x1bOH', '\x1bOF']);
});

test('Shift＋左方向鍵送帶修飾鍵的 CSI，application cursor keys 開著也不變', () => {
  assert.equal(softKeySeq('shift-left'), '\x1b[1;2D');
  assert.equal(softKeySeq('shift-left', { appCursor: true }), '\x1b[1;2D');
});

test('程式開了 application cursor keys 時，方向鍵跟實體鍵盤一樣改送 SS3；其他鍵不變 [T-001 AC11.1]', () => {
  const o = { appCursor: true };
  assert.deepEqual(['up', 'down', 'right', 'left'].map((k) => softKeySeq(k, o)), ['\x1bOA', '\x1bOB', '\x1bOC', '\x1bOD']);
  assert.deepEqual(['esc', 'newline', 'enter'].map((k) => softKeySeq(k, o)), ['\x1b', '\x1b\r', '\r']);
});

test('鍵列的內容與順序：鍵盤、動作、Esc、Tab、貼上、上傳、選取、上下左右、Shift＋左、Home、End、換行、齒輪、Enter；只有方向鍵長按連發 [T-001 AC11.1] (#52) (#50) (#56) (#55) (#66)', () => {
  // #56 使用者留言：鍵盤鈕預設放第一個、Enter 在最右側；新的「動作」鍵緊接在鍵盤鈕後面（兩顆都是不送序列、只管畫面的鍵）
  // #55 追加：Tab 加回來、放在 Esc 後面（#50 之前的位置）；齒輪鈕放在可排序的鍵的最後（Enter 固定在最右，排在它前面）
  assert.deepEqual(SOFT_KEYS.map((k) => k.id), ['kbd', 'actions', 'esc', 'tab', 'paste', 'upload', 'select', 'up', 'down', 'left', 'right', 'shift-left', 'home', 'end', 'newline', 'settings', 'enter']);
  assert.ok(!SOFT_KEYS.some((k) => k.id === 'shift-tab'), '#66：「模式」（Shift+Tab）移到動作 b-mode');
  assert.equal(softKeySeq('shift-tab'), '', '鍵列不再送 Shift+Tab');
  assert.deepEqual(['home', 'end'].map((id) => SOFT_KEYS.find((k) => k.id === id).label), ['Home', 'End'], 'Home／End 用文字標籤');
  assert.deepEqual(SOFT_KEYS.filter((k) => k.repeat).map((k) => k.id), ['up', 'down', 'left', 'right']);
  for (const k of SOFT_KEYS) {
    assert.ok(k.aria, k.id + ' 要有給讀屏的名稱');
    assert.ok(k.id === 'shift-left' ? k.icon && k.label : !k.icon !== !k.label, k.id + ' 圖示與文字標籤擇一；組合鍵兩者都有');
  }
  assert.deepEqual(SOFT_KEYS.filter((k) => k.icon).map((k) => k.icon), ['keyboard', 'arrow-up', 'arrow-down', 'arrow-left', 'arrow-right', 'arrow-left', 'settings']);
  assert.ok(SOFT_KEYS.every((k) => !('hold' in k)), '沒有鍵有長按的另外作用：長按 kbd 進排序模式已移除 (#55 定案)');
  const tab = SOFT_KEYS.find((k) => k.id === 'tab');
  assert.deepEqual([tab.label, tab.aria, !!tab.repeat], ['Tab', 'Tab', false], 'Tab 不連發');
  const gear = SOFT_KEYS.find((k) => k.id === 'settings');
  assert.equal(gear.aria, '調整鍵列順序與顯示', '定案寫「調整鍵列順序」；追加了顯示／隱藏，讀屏名稱一併寫出'); assert.ok(gear.keep && !gear.last, '齒輪鈕可排序、不能隱藏');
  assert.deepEqual(SOFT_KEYS.filter((k) => k.keep).map((k) => k.id), ['settings'], '只有齒輪鈕不能隱藏（沒有它就沒有入口改回來）');
  assert.ok(SOFT_KEYS.every((k) => !('hint' in k)), '標籤旁的小字說明已沒有鍵在用（render 與樣式也拿掉了）');
  const a = SOFT_KEYS.find((k) => k.id === 'actions');
  assert.equal(a.label, '動作'); assert.match(a.aria, /動作列/); assert.ok(!a.repeat, '動作鍵點一下切換，不連發');
  const p = SOFT_KEYS.find((k) => k.id === 'paste');
  assert.equal(p.label, '貼上', '不寫 Ctrl+V：不送快捷鍵、各平台都是讀這台裝置的剪貼簿'); assert.match(p.aria, /^貼上/);
  const sel = SOFT_KEYS.find((k) => k.id === 'select');
  assert.equal(sel.label, '選取'); assert.match(sel.aria, /^選取文字/); assert.ok(!sel.repeat && !sel.keep && !sel.last, '選取鍵 (#59)：點一下開檢視、可排序、可隱藏');
  assert.equal(softKeySeq('select'), '', '選取鍵不送序列 (#59)');
});

test('換行鍵送的與桌面 Shift+Enter 相同（ESC+CR，claude 換行不送出） (#50 後續)', async () => {
  assert.equal(softKeySeq('newline'), '\x1b\r');
  // T-002 #77：ESC+CR 搬進 claude 的 TuiProfile（tui.keys.newline），Shift+Enter 與鍵列都查同一個欄位
  const { TUI } = await import('../core/agents/claude/tui.js');
  assert.equal(TUI.keys.newline, '\x1b\r'); assert.equal(softKeySeq('newline', { tui: TUI }), '\x1b\r');
  // #90：分頁的 profile 一律經 store.js 的 tabTui 取（tab.tui 整個不存在時退回）
  assert.match(read('js/tabs.js'), /const nl = newlineKey\(tabTui\(tab\)\);\n[^\n]*e\.shiftKey[^\n]*feed\(tab, nl\)/, 'tabs.js 的 Shift+Enter 送 tui.keys.newline');
  assert.match(read('js/softkeys.js'), /softKeySeq\(id, \{[^}]*tui: tabTui\(t\) \}\)/, '鍵列的換行帶分頁的 tui');
});

test('貼上鍵走 tabs.js 的 pasteInto（帶 fromPaste、進去重），不經 softKeySeq／feed；在放開的處理函式裡同步呼叫 (#50)', () => {
  const js = read('js/softkeys.js');
  assert.match(js, /import \{[^}]*\bpasteInto\b[^}]*\} from '\.\/tabs\.js'/);
  assert.match(js, /if \(id === 'paste'\) return void pasteInto\(t\);/);
  const fire = js.slice(js.indexOf('const fire = (id) =>'), js.indexOf('const seq = softKeySeq('));
  assert.ok(fire.indexOf("id === 'paste'") >= 0, '貼上要在算序列之前分出去');
})

test('任何鍵的序列都不會被 feed() 當成貼上：不帶 bracketed-paste 標記 [T-001 AC11.1]', () => {
  for (const k of SOFT_KEYS) for (const appCursor of [false, true]) assert.doesNotMatch(softKeySeq(k.id, { appCursor }), /\x1b\[20[01]~/, k.id);
});

test('鍵列只經 feed() 送輸入：不直接寫 WebSocket、不帶 fromPaste；貼上去重的判準沒有被改 [T-001 AC11.1]', () => {
  const js = read('js/softkeys.js');
  assert.ok(!/wsSend/.test(js), 'softkeys.js 不可自己寫 PTY');
  const calls = js.match(/\bfeed\([^)]*\)/g) || [];
  assert.ok(calls.length >= 1, '要經 feed() 送');
  for (const c of calls) assert.equal(c.split(',').length, 2, 'feed() 只帶 (tab, 序列)，不可帶第三個參數：' + c);
  const tabs = read('js/tabs.js');
  assert.ok(tabs.includes("if (norm && (fromPaste || d !== norm)) {"), '貼上去重只比對來自剪貼簿或帶 bracketed 標記的輸入');
  assert.ok(tabs.includes("if (norm === tab.lastPaste.key && now - tab.lastPaste.at < 800) { tab.lastPaste.at = now; return; }"));
});

test('鍵列的樣式跟寬度無關（放在手機斷點區塊之前）、只在 body.touch 顯示、鍵寬至少 44px、高 30px（#53） [T-001 AC11.1]', () => {
  const css = read('style.css');
  const desk = css.slice(0, css.indexOf('@media not all and (max-width: 768px)'));
  assert.ok(desk.includes('#softkeys { display: none; }'), '預設不顯示');
  assert.match(desk, /body\.touch #softkeys:not\(\[hidden\]\) \{ display: flex;[^}]*overflow-x: auto;/);
  assert.match(desk, /#softkeys button \{[^}]*min-width: 44px; min-height: 30px;/);
  assert.ok(!css.slice(desk.length).includes('#softkeys'), '手機斷點區塊不放鍵列的規則');
  assert.match(read('js/softkeys.js'), /matchMedia\('\(pointer: coarse\)'\)/);
  assert.match(read('index.html'), /<div id="terms">.*<\/div>\s*<div id="softkeys"[^>]*hidden><\/div>\s*<div id="actionbar">/, '鍵列在終端與動作列之間');
});

// 假計時器：手動推進時間
function fakeClock() {
  let now = 0, seq = 0; const q = new Map();
  return {
    setTimeout: (fn, ms) => { q.set(++seq, { fn, at: now + ms }); return seq; },
    clearTimeout: (id) => { q.delete(id); },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...q.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; q.delete(next[0]); next[1].fn();
      }
      now = end;
    },
    pending: () => q.size,
  };
}
const rep = () => { const c = fakeClock(); const sent = []; return { c, sent, r: createRepeater({ fire: (id) => sent.push(id), setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, delay: 400, interval: 80 }) }; };

test('點一下：放開時才送一次（按下當下不送，橫向滑動鍵列才不會誤送） [T-001 AC11.1]', () => {
  const { c, sent, r } = rep();
  r.down('esc', false); assert.deepEqual(sent, []);
  c.tick(2000); assert.deepEqual(sent, [], '不連發的鍵按再久也不送');
  r.up(); assert.deepEqual(sent, ['esc']);
  r.up(); assert.deepEqual(sent, ['esc'], '重複的放開不再送');
  assert.equal(c.pending(), 0);
});

test('方向鍵長按：過了延遲開始連發，放開即停，而且放開不再多送一次 [T-001 AC11.1]', () => {
  const { c, sent, r } = rep();
  r.down('up', true);
  c.tick(399); assert.deepEqual(sent, []);
  c.tick(1); assert.equal(sent.length, 1);
  c.tick(240); assert.equal(sent.length, 4);
  r.up(); assert.equal(sent.length, 4);
  c.tick(5000); assert.equal(sent.length, 4, '放開後不可繼續送');
  assert.equal(c.pending(), 0);
});

test('方向鍵短按（沒到連發延遲）：放開送一次 [T-001 AC11.1]', () => {
  const { c, sent, r } = rep();
  r.down('down', true); c.tick(150); r.up();
  c.tick(5000); assert.deepEqual(sent, ['down']);
});

test('取消（滑出按鈕、pointercancel、失焦）：停止連發，也不送「放開」那一次 [T-001 AC11.1]', () => {
  const a = rep();
  a.r.down('enter', false); a.r.cancel(); a.r.up(); a.c.tick(5000);
  assert.deepEqual(a.sent, [], '被捲動搶走的觸控不可送出 Enter');
  const b = rep();
  b.r.down('left', true); b.c.tick(480); assert.equal(b.sent.length, 2);
  b.r.cancel(); b.c.tick(5000); b.r.up();
  assert.equal(b.sent.length, 2); assert.equal(b.c.pending(), 0);
});

test('連發中又按下另一個鍵：前一個立刻停 [T-001 AC11.1]', () => {
  const { c, sent, r } = rep();
  r.down('up', true); c.tick(400);
  r.down('esc', false); c.tick(1000); r.up();
  assert.deepEqual(sent, ['up', 'esc']);
});

test('螢幕鍵盤避讓：可視高度明顯小於版面高度＝鍵盤開著，版面縮到可視範圍並跟著 offsetTop [T-001 AC11.2]', () => {
  assert.deepEqual(keyboardInset({ layoutH: 844, vvH: 508, vvTop: 0, scale: 1 }), { open: true, height: 508, top: 0 });
  // iOS Safari 鍵盤彈出時把可視範圍往下移（頁面被往上推）
  assert.deepEqual(keyboardInset({ layoutH: 844, vvH: 508.4, vvTop: 61.6, scale: 1 }), { open: true, height: 508, top: 62 });
});

test('螢幕鍵盤避讓：鍵盤收起、網址列伸縮的小差距都算沒開；使用者正在縮放頁面時不下判斷（維持現狀） [T-001 AC11.2]', () => {
  const closed = { open: false, height: 0, top: 0 };
  assert.deepEqual(keyboardInset({ layoutH: 844, vvH: 844, vvTop: 0, scale: 1 }), closed);
  assert.deepEqual(keyboardInset({ layoutH: 844, vvH: 790, vvTop: 0, scale: 1 }), closed, '差距不到門檻（網址列、工具列）不算鍵盤');
  assert.equal(keyboardInset({ layoutH: 844, vvH: 422, vvTop: 100, scale: 2 }), null, 'pinch-zoom 時可視高度也會變小，不可當成鍵盤，也不可當成鍵盤收起');
  assert.equal(keyboardInset({ layoutH: 844, vvH: 844, vvTop: 0, scale: 1.5 }), null);
  assert.deepEqual(keyboardInset({ layoutH: 844, vvH: NaN, vvTop: 0, scale: 1 }), closed);
});

test('觸控位移→捲動行數：手指往下滑＝往回看（負的行數），不足一行的位移累積到下一次 [T-001 AC11.3]', () => {
  const s = { rem: 0 };
  assert.equal(panLines(s, 10, 17), 0);
  assert.equal(panLines(s, 10, 17), -1, '累積 20px 過了一行（17px）');
  assert.equal(s.rem, 3);
  assert.equal(panLines(s, 48, 17), -3);
  assert.equal(panLines(s, -60, 17), 3, '手指往上滑＝往新的輸出捲');
  assert.equal(panLines({ rem: 0 }, 100, 0), 0, '量不到行高時不捲');
});

test('鍵列順序合併：以 SOFT_KEYS 為準——空存檔＝預設、未知 id 丟掉、重複只留第一個、存檔沒有的鍵（新增的鍵）依預設順序接在最後 (#55)', () => {
  const ids = (ks) => ks.map((k) => k.id);
  const def = ids(SOFT_KEYS);
  for (const empty of [null, undefined, [], 'x', {}]) assert.deepEqual(ids(mergeSoftKeyOrder(empty)), def, '空存檔：' + JSON.stringify(empty));
  assert.deepEqual(ids(mergeSoftKeyOrder(['home', 'nope', 'esc'])), ['home', 'esc', ...def.filter((x) => x !== 'home' && x !== 'esc')], '未知 id 丟掉，其他鍵依預設順序接在後面');
  assert.deepEqual(ids(mergeSoftKeyOrder(['up', 'up', 'esc', 'up'])), ['up', 'esc', ...def.filter((x) => x !== 'up' && x !== 'esc')], '重複 id 只留第一個');
  assert.deepEqual(ids(mergeSoftKeyOrder([1, null, 'esc'])), ['esc', ...def.filter((x) => x !== 'esc')], '不是字串的丟掉');
  // 存檔是加新鍵之前存的：新鍵接在最後
  const keys = [{ id: 'a' }, { id: 'b' }, { id: 'new1' }, { id: 'c' }, { id: 'new2' }];
  assert.deepEqual(ids(mergeSoftKeyOrder(['c', 'a', 'b'], keys)), ['c', 'a', 'b', 'new1', 'new2']);
  assert.equal(mergeSoftKeyOrder(['c'], keys)[0], keys[3], '回傳的是鍵物件本身');
  const saved = ['b', 'a']; mergeSoftKeyOrder(saved, keys); assert.deepEqual(saved, ['b', 'a'], '不改傳入的陣列');
});

test('鍵列順序是不是預設：比的是合併後的順序——沒存、拖回原位、只剩已移除的舊鍵都算預設 (#55)', () => {
  for (const empty of [null, undefined, []]) assert.equal(isDefaultSoftKeyOrder(empty), true, '沒存：' + JSON.stringify(empty));
  assert.equal(isDefaultSoftKeyOrder(['kbd', 'actions', 'esc']), true, '存的前段跟預設一樣，其餘接回去仍是預設');
  assert.equal(isDefaultSoftKeyOrder(['ctrl-c']), true, '只剩 #50 移除的鍵：丟掉後就是預設');
  assert.equal(isDefaultSoftKeyOrder(['tab', 'ctrl-c']), false, 'Tab 加回來了（#55 追加）：排在最前就不是預設');
  assert.equal(isDefaultSoftKeyOrder(['esc']), false, 'Esc 排到最前');
  assert.equal(isDefaultSoftKeyOrder(['actions', 'kbd']), false, '前兩顆對調');
  assert.equal(isDefaultSoftKeyOrder(['kbd', 'actions', 'enter', 'esc']), true, 'Enter 固定在最後：存檔把它往前拖也算預設');
  const keys = [{ id: 'a' }, { id: 'b' }];
  assert.equal(isDefaultSoftKeyOrder(['b'], keys), false);
  assert.equal(isDefaultSoftKeyOrder(['a', 'b'], keys), true);
});

test('鍵列加了新鍵（Tab、齒輪）時，存過的順序照舊、新鍵接在最後，Enter 仍在最右 (#55)', () => {
  const ids = (ks) => ks.map((k) => k.id);
  const before56 = ['kbd', 'actions', 'esc', 'paste', 'shift-tab', 'up', 'down', 'left', 'right', 'home', 'end', 'newline', 'enter']; // #56 的預設、有人存過
  assert.deepEqual(ids(mergeSoftKeyOrder(before56)), [...before56.filter((x) => x !== 'shift-tab').slice(0, -1), 'tab', 'upload', 'select', 'shift-left', 'settings', 'enter'], '存檔裡的 shift-tab（#66 移除）丟掉');
  assert.deepEqual(ids(mergeSoftKeyOrder(['enter', 'home', 'esc'])).slice(-3), ['newline', 'settings', 'enter'], '存了一部分：其餘依預設順序接上，Enter 最後');
});

test('存過的順序與隱藏設定裡有已移除的 shift-tab（#66）：讀回不報錯、丟掉它、其他鍵的相對順序不變', () => {
  const ids = (ks) => ks.map((k) => k.id);
  const saved = ['enter', 'shift-tab', 'home', 'kbd', 'esc', 'tab', 'paste', 'select', 'actions', 'up', 'down', 'left', 'right', 'end', 'newline', 'settings'];
  assert.deepEqual(ids(mergeSoftKeyOrder(saved)), [...saved.filter((x) => x !== 'shift-tab' && x !== 'enter'), 'upload', 'shift-left', 'enter'], '存檔裡沒有的上傳鍵與 Shift＋左接在最後');
  assert.deepEqual(normalizeSoftKeyHidden(['shift-tab', 'home']), ['home']);
  assert.deepEqual(ids(visibleSoftKeys(saved, ['shift-tab'])), ids(mergeSoftKeyOrder(saved)), '只隱藏了 shift-tab＝全部顯示');
  assert.equal(isDefaultSoftKeyOrder([...ids(SOFT_KEYS).slice(0, 6), 'shift-tab', ...ids(SOFT_KEYS).slice(6)]), true, '舊預設（含 shift-tab）合併後就是新預設');
});

test('隱藏的鍵（#55 追加）：只認得 SOFT_KEYS 的 id、丟掉重複與非字串、齒輪鈕不能隱藏；回傳依 SOFT_KEYS 順序', () => {
  for (const empty of [null, undefined, [], 'esc', {}]) assert.deepEqual(normalizeSoftKeyHidden(empty), [], JSON.stringify(empty));
  assert.deepEqual(normalizeSoftKeyHidden(['home', 'nope', 'esc', 'home', 3, null, 'settings', 'ctrl-c']), ['esc', 'home'], '不認得的、重複的、齒輪鈕丟掉');
  assert.deepEqual(normalizeSoftKeyHidden(['enter', 'kbd', 'actions']), ['kbd', 'actions', 'enter'], 'kbd、動作、Enter 都可以隱藏');
  const keys = [{ id: 'a' }, { id: 'g', keep: true }, { id: 'b' }];
  assert.deepEqual(normalizeSoftKeyHidden(['b', 'g', 'a'], keys), ['a', 'b']);
});

test('鍵列只畫沒被隱藏的鍵，順序照合併後的順序 (#55 追加)', () => {
  const ids = (ks) => ks.map((k) => k.id);
  assert.deepEqual(ids(visibleSoftKeys(null, null)), ids(SOFT_KEYS));
  assert.deepEqual(ids(visibleSoftKeys(['home', 'esc'], ['esc', 'up', 'nope'])), ['home', ...ids(SOFT_KEYS).filter((x) => !['home', 'esc', 'up'].includes(x))]);
  assert.ok(!ids(visibleSoftKeys(null, ['enter'])).includes('enter'), 'Enter 隱藏時鍵列就沒有固定最右的那一顆');
  assert.ok(ids(visibleSoftKeys(null, ['settings'])).includes('settings'), '存檔裡的齒輪鈕不算隱藏（被手改過也一樣）');
});

test('切換顯示／隱藏 (#55 追加)：隱藏↔顯示，齒輪鈕不變；回傳新陣列、不改傳入的', () => {
  assert.deepEqual(toggleSoftKeyHidden(null, 'esc'), ['esc']);
  assert.deepEqual(toggleSoftKeyHidden(['esc', 'home'], 'esc'), ['home']);
  assert.deepEqual(toggleSoftKeyHidden(['home'], 'kbd'), ['kbd', 'home']);
  assert.deepEqual(toggleSoftKeyHidden(['home'], 'settings'), ['home'], '齒輪鈕不能隱藏');
  assert.deepEqual(toggleSoftKeyHidden(['home'], 'nope'), ['home']);
  const h0 = ['esc']; toggleSoftKeyHidden(h0, 'home'); assert.deepEqual(h0, ['esc']);
});

test('鍵列是不是預設 (#55 追加)：順序與顯示都要是預設（設定頁與清單的「還原預設」要不要停用）', () => {
  for (const [o, hd] of [[null, null], [[], []], [['kbd'], ['settings']], [['ctrl-c'], ['nope']]]) assert.equal(isDefaultSoftKeys(o, hd), true, JSON.stringify([o, hd]));
  assert.equal(isDefaultSoftKeys(['esc'], null), false, '順序自訂過');
  assert.equal(isDefaultSoftKeys(null, ['home']), false, '只有隱藏不同也不是預設');
});

test('鍵列上沒有排序模式（#55 定案）：長按 kbd 不做事、鍵列只有點按／連發／左右滑動；排序與顯示在齒輪鈕開的清單裡', () => {
  const js = read('js/softkeys.js'), css = read('style.css');
  for (const gone of ['sort-mode', 'sk-tools', 'sk-done', 'setSorting', 'onHold']) {
    assert.ok(!js.includes(gone), 'softkeys.js 不再有 ' + gone);
    assert.ok(!css.includes(gone), 'style.css 不再有 ' + gone);
  }
  assert.match(js, /createRepeater\(\{ fire \}\)/, '連發器只管點按與連發');
  assert.match(css, /#softkeys button \{[^}]*touch-action: pan-x;/, '鍵列上的鍵一律交給瀏覽器左右捲動');
});

test('齒輪鈕（#55 定案）：在 click 才開清單（pointerup 就開的話，觸控補發的 click 會落在蓋上來的面板上）；清單是 #58 的底部面板、不移動焦點', () => {
  const js = read('js/softkeys.js');
  const fire = js.slice(js.indexOf('const fire = (id) =>'), js.indexOf('const seq = softKeySeq('));
  assert.match(fire, /if \(id === 'settings' \|\| id === 'select' \|\| id === 'upload'\) return void \(clicked = id\);/, 'fire()（pointerup）不開圖層、不送序列，只記下這一下是完整的點按（選取鍵 #59 同一條）');
  const click = js.slice(js.indexOf("bar.addEventListener('click'"), js.indexOf("bar.addEventListener('pointermove'"));
  assert.match(click, /const id = clicked; clicked = '';\s*if \(!id \|\| !e\.target\.closest\(`button\[data-k="\$\{id\}"\]`\)\) return;/, '滑出按鈕（連發器已取消）後放開的 click 不開；只開剛點完的那一顆');
  assert.match(click, /if \(id === 'settings'\) openSoftKeySheet\(\); else if \(id === 'upload'\) openUploadPicker\(activeTab\(\)\); else openTermText\(activeTab\(\)\);/);
  assert.match(js, /cancel\(\); clicked = '';/, '每次按下先清掉');
  const sheet = js.slice(js.indexOf('function openSoftKeySheet('), js.indexOf('// 動作列的開合（#56）'));
  assert.match(sheet, /openLayer\(\{[^}]*sheet: true/, '重用 openLayer 的底部面板');
  assert.match(sheet, /L\.layer\.addEventListener\('mousedown', \(e\) => e\.preventDefault\(\)\);/, '面板上按任何東西都不搶焦點：螢幕鍵盤不收起也不跳出');
  assert.ok(!/\.focus\(\)/.test(sheet), '清單不 focus 任何東西');
  assert.match(sheet, /holdToSort\(e, r, \{[^}]*axis: 'y'/, '上下拖曳，沿用 dragsort.js');
  assert.match(sheet, /items: \(\) => \[\.\.\.list\.querySelectorAll\('\.skl-row:not\(\.fixed\)'\)\]/, 'Enter（固定在最右）不參與排序，別的鍵拖過去也不跟它換位');
  assert.match(sheet, /disabled: !!k\.keep/, '齒輪鈕的顯示切換停用');
  assert.match(read('style.css'), /\.skl-box button:disabled \{ pointer-events: none; \}/, '停用的切換鈕不吃觸控：disabled 按鈕收不到 mousedown，圖層擋不到焦點轉移（自檢實測點了焦點跑到 body）');
  assert.match(sheet, /'aria-pressed': String\(!hidden\)/);
});

test('鍵列設定只有一支存檔（#55）：清單的拖曳／顯示切換／還原與設定頁的還原共用；還原＝順序與顯示一起清掉', () => {
  const js = read('js/softkeys.js');
  assert.equal((js.match(/saveAppState\(/g) || []).length, 1, 'softkeys.js 只在 saveSoftKeys 裡呼叫 saveAppState');
  assert.match(js, /export async function resetSoftKeys\(\) \{\s*const ok = await saveSoftKeys\(\{ softkeyOrder: null, softkeyHidden: null \}\);/);
  assert.match(js, /saveSoftKeys\(\{ softkeyOrder: ids \}\)/, '拖曳落定');
  assert.match(js, /saveSoftKeys\(\{ softkeyHidden: toggleSoftKeyHidden\(S\.app\.softkeyHidden, id\) \}\)/, '顯示切換');
  assert.match(js, /visibleSoftKeys\(S\.app\.softkeyOrder, S\.app\.softkeyHidden\)/, '鍵列只畫沒被隱藏的鍵');
  const set = read('js/ui/settings.js');
  assert.match(set, /import \{[^}]*resetSoftKeys[^}]*\} from '\.\.\/softkeys\.js';/);
  assert.ok(!/softkey(Order|Hidden): null/.test(set), '設定頁不自己寫一份存檔');
  const term = set.slice(set.indexOf('function terminal('), set.indexOf('function models('));
  assert.match(term, /手機特殊鍵列/, '桌面也看得到這一列：文案寫明是手機的鍵列');
  assert.match(term, /isDefaultSoftKeys\(S\.app\.softkeyOrder, S\.app\.softkeyHidden\)/, '順序與顯示都是預設時停用');
  assert.match(term, /還原預設順序與顯示/);
});

test('動作列在手機版面不能拖曳排序（#55 定案：會跟左右滑動打架），排序到「更多」裡做；桌面照舊', () => {
  const ab = read('js/ui/actionbar.js');
  const sort = ab.slice(ab.indexOf('function sortBar('));
  assert.match(sort, /^function sortBar\(e, b\) \{\s*(\/\/[^\n]*\s*)*if \(isMobile\(\)\) return;/, '按下當下判斷版面（不是 render 時）');
  assert.match(ab, /import \{ isMobile \} from '\.\.\/mobile\.js';/);
});

test('Enter 常駐在鍵列最右側：標 last 的鍵合併後一律排在最後，存檔把它排到哪都一樣 (#56 使用者留言)', () => {
  const ids = (ks) => ks.map((k) => k.id);
  const keys = [{ id: 'a' }, { id: 'e', last: true }, { id: 'b' }];
  assert.deepEqual(ids(mergeSoftKeyOrder(null, keys)), ['a', 'b', 'e'], '預設順序裡寫在中間也排到最後');
  assert.deepEqual(ids(mergeSoftKeyOrder(['e', 'b', 'a'], keys)), ['b', 'a', 'e'], '存檔把它排到最前也排回最後');
  assert.deepEqual(SOFT_KEYS.filter((k) => k.last).map((k) => k.id), ['enter'], '只有 Enter 固定在最後');
  assert.equal(mergeSoftKeyOrder(['enter', 'esc', 'kbd']).at(-1).id, 'enter', '舊版存過把 Enter 拖走的順序也一樣');
});

test('「動作」鍵（#56）：在算序列之前分出去切換 html.acts-open，不經 feed()；按鈕的 aria-pressed 跟著開合（重畫時也照當下狀態）', () => {
  const js = read('js/softkeys.js');
  const fire = js.slice(js.indexOf('const fire = (id) =>'), js.indexOf('const seq = softKeySeq('));
  assert.match(fire, /if \(id === 'actions'\) return void setActions\(!actionsOpen\(\)\);/, '在算序列之前分出去');
  assert.match(js, /classList\.toggle\('acts-open', on\)/, '狀態只掛在 html 的 class，不動 #actionbar.hidden（那是「沒有作用中的對話」）');
  assert.ok(!/#actionbar'\)\.hidden/.test(js), 'softkeys.js 不碰 #actionbar.hidden');
  assert.match(js, /'aria-pressed': k\.id === 'actions' \? String\(actionsOpen\(\)\) : null/, '重畫鍵列時照當下狀態畫按下狀態');
  assert.ok(!/acts-open[^\n]*saveAppState|saveAppState[^\n]*acts/.test(js), '展開狀態不存伺服器');
});

test('動作列自動收起（#56）：螢幕鍵盤一開就收、切分頁、點終端、點了動作列上的某個動作', () => {
  const js = read('js/softkeys.js');
  const inset = js.slice(js.indexOf('export function applyKeyboardInset'), js.indexOf('function wireViewport'));
  assert.match(inset, /if \(k\.open\) setActions\(false\);/, '鍵盤開著時收起（鍵盤收起後回到收著的狀態，不會又冒出來）');
  assert.match(js, /bus\.on\('active', \(\) => \{ cancel\(\); setActions\(false\); \}\);/, '切分頁收起');
  assert.match(js, /\$\('#terms'\)\.addEventListener\('pointerdown', \(\) => setActions\(false\), true\);/, '點終端收起');
  assert.match(js, /bus\.on\('action-run', \(e\) => \{ if \(!e\?\.keep\) setActions\(false\); \}\);/, '執行了動作就收起：動作列的按鈕、「更多」面板裡點的都算（不看 #actionbar 的 DOM）；帶 keep 的不收（#66）');
  const pal = read('js/ui/palette.js');
  const run = pal.slice(pal.indexOf('export function runAction('), pal.indexOf('export async function openPalette'));
  assert.match(run, /inject\([^\n]*\);\s*bus\.emit\('action-run'\);/, 'runAction 送出後發 action-run');
  assert.match(run, /if \(a\.key\) \{ feed\(t, a\.key\);[^\n]*bus\.emit\('action-run', \{ keep: true \}\); return; \}/, '按鍵型動作（#66）：直接 feed 序列（不經 inject：不暫存草稿、不補 Enter），動作列不收');
  assert.ok(run.indexOf('if (a.key)') < run.indexOf('inject('), '按鍵型動作在 inject 之前分出去');
  assert.match(pal, /import \{[^}]*\bfeed\b[^}]*\} from '\.\.\/tabs\.js';/);
});

test('動作列的開合樣式（#56）：只在 body.touch 收著、鍵盤開著時連「動作」鍵一起藏；不改 #actionbar[hidden] 與桌面；Enter 釘在鍵列右緣', () => {
  const css = read('style.css');
  const desk = css.slice(0, css.indexOf('@media not all and (max-width: 768px)'));
  assert.ok(desk.includes('html:not(.acts-open) body.touch #actionbar, html.kb-open body.touch #actionbar { display: none; }'), '觸控裝置上平時收著、鍵盤開著一律不顯示；只寫「藏」的規則');
  assert.ok(desk.includes('html.kb-open #softkeys button[data-k="actions"] { display: none; }'), '鍵盤開著時「動作」鍵也藏');
  assert.ok(desk.includes('#usage[hidden], #model-sel[hidden], #actionbar[hidden] { display: none; }'), '「沒有作用中的對話」的隱藏規則不變');
  assert.ok(!/acts-open/.test(css.slice(desk.length)), '手機斷點區塊不放開合規則（跟鍵列一樣看 body.touch，不看寬度）');
  assert.match(desk, /#softkeys button\[data-k="enter"\] \{[^}]*position: sticky; right: 0;/, 'Enter 常駐在鍵列右緣');
  // 展開的動作列要在鍵列上方（DOM 順序不動，用 order）：在下方的話鍵列整排往上移，觸控 tap 之後補發的 click 會落在剛冒出來的動作按鈕上、直接執行（自檢實際遇到：點「動作」就跑了 /compact）
  assert.ok(desk.includes('body.touch #actionbar { order: 1; }') && desk.includes('body.touch #softkeys { order: 2; }'), '觸控裝置上動作列排在鍵列上方，鍵列不移位');
});

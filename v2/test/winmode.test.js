// 分頁拖出成新視窗（#67）：純邏輯（winmode-map.js）＋ main.js／preload／tabs.js 的接線守門
import * as WS from './web-src.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SESSION_RE, TERM_RE, parseWin, withoutTerm, extraQuery, legacyQuery, showTerm, tabDropOut, normalizeWinTabs, foreignTerms, cleanIds } from '../web/js/winmode-map.js';

const SID = '0b6f3c2e-7a1d-4c55-9e0f-1234567890ab';
const TID = '7d3e9a10-2b4c-4f6e-8a1b-0c2d3e4f5a6b'; // 終端 id（TermManager 的 randomUUID）
const SID_LIKE = 'rollout-2026-11-24';
// Windows 的 git 可能取出成 CRLF，接線比對的 regex 寫的是 \n
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

test('網址參數：只有 win=extra 是額外視窗，term（終端 id）要過格式檢查，Ctrl+R 前拿掉 term（#135）', () => {
  assert.deepEqual(parseWin(''), { extra: false, term: null });
  assert.deepEqual(parseWin('?term=' + TID), { extra: false, term: null }, '主視窗不認 term');
  assert.deepEqual(parseWin('?win=extra'), { extra: true, term: null });
  assert.deepEqual(parseWin('?win=extra&term=' + TID), { extra: true, term: TID });
  for (const bad of ['../x', 'a b', '<script>', '', 'abc', TID + 'x', TID.replace(/-/g, ''), 'claude-session-1']) assert.equal(parseWin('?win=extra&term=' + encodeURIComponent(bad)).term, null, bad);
  assert.equal(parseWin('?win=extra&open=' + TID).term, null, '舊的 open（對話 id）不再認');
  assert.equal(withoutTerm('?win=extra&term=' + TID), '?win=extra');
  assert.equal(withoutTerm('?term=' + TID), '');
  assert.equal(extraQuery(TID), '?win=extra&term=' + TID);
  assert.equal(extraQuery('../evil'), '?win=extra', '格式不對就只開空的額外視窗');
  assert.deepEqual(parseWin(extraQuery(TID)), { extra: true, term: TID }, '主行程組的網址前端讀得回來');
  assert.ok(TERM_RE.test(TID) && TERM_RE.test(TID.toUpperCase()));
  assert.ok(!TERM_RE.test(SID_LIKE), '不是 UUID 的 id 不收');
  // 遠端畫面那台還是舊版（頁面只送對話 id、只認 open）：主行程照舊版的網址開
  assert.equal(legacyQuery(SID), '?win=extra&open=' + SID);
  assert.equal(legacyQuery('../evil'), '?win=extra');
});

test('ws:hello 篩選：主視窗照舊全部接上（只跳過拖出去的與其他視窗的），額外視窗只接自己的', () => {
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
  const pick = (ctx) => [a, b, c].filter((t) => showTerm(t, ctx)).map((t) => t.id);
  assert.deepEqual(pick({}), ['a', 'b', 'c'], '只有一個視窗：跟現在一樣全部接上');
  assert.deepEqual(pick({ hidden: new Set(['b']) }), ['a', 'c'], '主視窗拖出去的不再接回來（Ctrl+R、斷線重連）');
  assert.deepEqual(pick({ foreign: new Set(['c']) }), ['a', 'b'], '別的視窗正開著的不接');
  assert.deepEqual(pick({ extra: true }), [], '額外視窗剛開：一個都不接（open 另外開）');
  assert.deepEqual(pick({ extra: true, mine: new Set(['b']), foreign: new Set(['b']) }), ['b'], '額外視窗只看自己的清單');
  assert.deepEqual(pick({ mine: new Set(['c']), foreign: new Set(['c']), hidden: new Set(['b']) }), ['a', 'c'], '主視窗自己也開著的（同一個對話兩個視窗都開）Ctrl+R 照接回');
  assert.equal(showTerm(null, {}), false);
});

test('拖出判定：視窗內放在分頁列外才算；dragend 只認沒人接手且放在視窗外', () => {
  const bar = { left: 300, top: 40, right: 1200, bottom: 76 };
  const view = { w: 1280, h: 820 }, win = { x: 100, y: 100, w: 1280, h: 848 };
  assert.equal(tabDropOut({ kind: 'drop', x: 600, y: 400, bar }), true, '放在終端上');
  assert.equal(tabDropOut({ kind: 'drop', x: 100, y: 400, bar }), true, '放在側欄上');
  assert.equal(tabDropOut({ kind: 'drop', x: 600, y: 60, bar }), false, '分頁列的空白處：什麼都不做');
  assert.equal(tabDropOut({ kind: 'end', x: -50, y: 300, dropEffect: 'none', view }), true, '拖到視窗外放開');
  assert.equal(tabDropOut({ kind: 'end', x: 1400, y: 300, dropEffect: 'none', view }), true);
  assert.equal(tabDropOut({ kind: 'end', x: 600, y: 400, dropEffect: 'none', view, sx: 700, sy: 528, win }), false, '視窗內按 Esc 取消');
  assert.equal(tabDropOut({ kind: 'end', x: 0, y: 0, dropEffect: 'none', view, sx: 2000, sy: 300, win }), true, 'client 座標不可靠時看 screen 座標');
  assert.equal(tabDropOut({ kind: 'end', x: -50, y: 300, dropEffect: 'move', view }), false, '有人接手（換順序、視窗內的 drop）');
  assert.equal(tabDropOut({ kind: 'end', x: NaN, y: 1, dropEffect: 'none', view }), false);
  assert.equal(tabDropOut({}), false);
});

test('額外視窗的分頁清單正規化；主行程的其他視窗終端與 id 清洗', () => {
  assert.deepEqual(normalizeWinTabs([{ id: 'a', sessionId: SID }, { id: 'a' }, { id: '' }, null, { id: 'b', sessionId: '../x' }]), [{ id: 'a', sessionId: SID }, { id: 'b', sessionId: null }]);
  assert.deepEqual(normalizeWinTabs('x'), []);
  assert.equal(normalizeWinTabs(Array.from({ length: 80 }, (_, i) => ({ id: 'i' + i }))).length, 50);
  const W1 = {}, W2 = {}, W3 = {};
  const reports = [{ who: W1, key: 'local', extra: false, ids: ['m'] }, { who: W2, key: 'local', extra: true, ids: ['x', 'y'] }, { who: W3, key: 'https://pc:8443', extra: true, ids: ['r'] }];
  assert.deepEqual(foreignTerms(reports, W1, 'local'), ['x', 'y'], '主視窗：跳過額外視窗開著的');
  assert.deepEqual(foreignTerms(reports, W2, 'local'), [], '主視窗的分頁不算別人的（額外視窗本來就只看自己的）');
  assert.deepEqual(foreignTerms(reports, W1, 'https://pc:8443'), ['r'], '遠端畫面：只看接同一台電腦的');
  assert.deepEqual(cleanIds(['a', 3, '', 'x'.repeat(81), 'b']), ['a', 'b']);
  assert.deepEqual(cleanIds('a'), []);
});

test('接線守門：拖出只關分頁不 kill、只有桌面 App 才拖得出、主行程只憑 e.sender 判斷來源、伺服器只啟動一次', () => {
  const tabs = WS.js('js/tabs.js').replace(/\r\n/g, '\n');
  const detach = /function detachTab\b[\s\S]*?\n}\n/.exec(tabs)?.[0] || '';
  assert.match(detach, /wsSend\(\{ t: 'detach', id \}\)/);
  assert.ok(!/kill/.test(detach), '拖出絕不送 kill（claude 照常在伺服器跑）');
  const out = /export async function tabOut\b[\s\S]*?\n}\n/.exec(tabs)?.[0] || '';
  assert.ok(!/t\.alive|t\.sessionId|isShell/.test(out), '#135：已結束、沒有對話 id、Terminal 分頁都能拖出（新視窗用終端 id attach，不會再起 agent）');
  assert.match(out, /await requestTabOut\(t\.id, at\)[\s\S]*detachTab\(t\.id\)/, '帶終端 id；主行程回覆成功後才關分頁');
  assert.ok(!/closeTab/.test(out));
  assert.match(tabs, /const saveOpenTabs = debounce\(\(\) => saveAppState\(\{ openTabs: T\.tabs\.map\(\(t\) => t\.sessionId\)\.filter\(Boolean\) \}\), 800\);/, '主視窗照舊存伺服器');
  const wm = read('../web/js/winmode.js');
  assert.match(wm, /export const canTabOut = \(\) => !!window\.ccWin\?\.tabOut && !document\.body\.classList\.contains\('touch'\) && !isMobile\(\);/, 'cc web（沒有 preload）、觸控、手機版面都不提供');
  const store = read('../web/js/store.js');
  assert.match(store, /if \(WIN\.extra\) \{ saveWinLayout\(next\); return Promise\.resolve\(\{ ok: true \}\); \}/, '額外視窗的版面不寫回伺服器');
  const main = read('../../electron/main.js');
  const pre = read('../../electron/preload.cjs');
  assert.equal((main.match(/await start\(\{/g) || []).length, 1, 'start() 只有一處');
  assert.ok(!/function createWindow[\s\S]*?\n}\n/.exec(main)[0].includes('start('), 'createWindow 不再啟動伺服器');
  const open = /function openTabOut\b[\s\S]*?\n}\n/.exec(main)?.[0] || '';
  assert.match(open, /const own = remoteOwn\.get\(wc\) \|\| null;/, '遠端畫面那台電腦的 origin 取自主行程自己的記錄，不信任送來的內容');
  assert.match(open, /showPeer\(ctx, own, new URL\('\/' \+ \(legacy \? legacyQuery\(legacy\) : extraQuery\(termId\)\), own\)\.href\)/);
  assert.match(open, /if \(!own\) return createWindow\(\{ extra: true, query: extraQuery\(termId\), at \}\);/, '本機畫面一律用終端 id');
  assert.match(main, /if \(!from \|\| \(!TERM_RE\.test\(id\) && !legacy\)\) return \{ ok: false \};/, '#135：只收格式正確的終端 id（或舊版遠端頁面的對話 id）');
  // 對話 id 只剩給舊版遠端頁面的退路：只在遠端畫面（remoteOwn）上收，組成舊版認得的 open 網址
  const out2 = /ipcMain\.handle\('cc:tab-out'[\s\S]*?\n  \}\);\n/.exec(main)?.[0] || '';
  assert.match(out2, /const legacy = !TERM_RE\.test\(id\) && remoteOwn\.has\(e\.sender\) && SESSION_RE\.test\(sid\) \? sid : null;/);
  assert.match(pre, /tabOut: \(m\) => ipcRenderer\.invoke\('cc:tab-out', \{ id: /, 'preload 只轉終端 id');
  assert.match(pre, /exposeInMainWorld\('ccWin'/, '本機與遠端畫面都有 ccWin');
  assert.ok(!/if \(!remoteView\) \{[^}]*ccWin/.test(pre), 'ccWin 不只給本機畫面');
});

test('insertSlot：過了分頁中線算後面；空列或沒有座標＝排最後', async () => {
  const { insertSlot } = await import('../web/js/winmode-map.js');
  const R = [{ left: 0, width: 100 }, { left: 102, width: 100 }, { left: 204, width: 100 }];
  assert.deepEqual([10, 49, 51, 151, 153, 260, 400].map((x) => insertSlot(R, x)), [0, 0, 1, 1, 2, 3, 3]);
  assert.equal(insertSlot([], 5), 0);
  assert.equal(insertSlot(R, NaN), 3);
  assert.equal(insertSlot(null, 5), 0);
});

test('createTabMerge：只給同一台工作台的別的頁接、一次拖曳只接一次、dragend 後寬限期內仍可接、與拖出互斥；只認終端 id（#135）', async () => {
  const { createTabMerge } = await import('../web/js/winmode-map.js');
  let t = 1000; const m = createTabMerge({ now: () => t, grace: 3000 });
  const A = { n: 'A' }, B = { n: 'B' }, C = { n: 'C' };
  assert.equal(m.take(B, 'local'), null, '沒有拖曳時不接');
  assert.equal(m.out(A, 'term1'), true, '沒有拖曳時拖出照舊');
  m.start(A, 'local', 'term1');
  assert.equal(m.active(A, 'local'), false, '來源自己不接');
  assert.equal(m.active(C, 'https://pc:8443'), false, '別台工作台的頁不接');
  assert.equal(m.active(B, 'local'), true);
  m.end(A); t += 2000;
  assert.deepEqual(m.take(B, 'local'), { src: A, id: 'term1', sid: null }, 'dragend 先到也還能接（drop 與 dragend 先後不定）');
  assert.equal(m.take(B, 'local'), null, '同一次拖曳只接一次');
  assert.equal(m.out(A, 'term1'), false, '已被接走：拖出不開新視窗');
  // 拖出先到：之後的 drop 不接
  m.start(A, 'local', 'term2');
  assert.equal(m.out(A, 'term2'), true);
  assert.equal(m.take(B, 'local'), null);
  // 拖出的是別的分頁：不影響這次拖曳
  m.start(A, 'local', 'term5');
  assert.equal(m.out(A, 'term6'), true);
  assert.equal(m.active(B, 'local'), true);
  // 寬限期過了不接
  m.start(A, 'local', 'term3'); m.end(A); t += 3001;
  assert.equal(m.take(B, 'local'), null);
  // 來源頁關掉：整筆作廢
  m.start(A, 'local', 'term4'); m.gone(A);
  assert.equal(m.take(B, 'local'), null);
  // 舊版頁面（遠端畫面那台沒升級）：拖曳另帶對話 id，接的一方拿得到（舊版目標用它）；舊版來源的拖出只送對話 id，也認得是同一次
  m.start(A, 'local', 'term7', 's7');
  assert.equal(m.out(A, 's7'), true);
  assert.equal(m.take(B, 'local'), null, '舊版來源先拖出：不再接');
  m.start(A, 'local', 'term8', 's8');
  assert.deepEqual(m.take(B, 'local'), { src: A, id: 'term8', sid: 's8' });
  assert.equal(m.out(A, 's8'), false);
});

test('接線守門：合併只在主行程判給目標、目標接好才叫來源關分頁（不 kill）、只關額外視窗', () => {
  const tabs = WS.js('js/tabs.js').replace(/\r\n/g, '\n');
  const merge = /async function mergeIn\b[\s\S]*?\n}\n/.exec(tabs)?.[0] || '';
  assert.match(merge, /await requestTabIn\(\)[\s\S]*adoptTab\(id\)[\s\S]*tabInDone\(!!t\)/, '主行程判給這裡才接上（用終端 id attach），接好才回報');
  // #135：拖出／合併的目標只 attach，絕不 start（不可能因為搬家起一個新的 agent）
  assert.ok(!/startConversation|t: 'start'/.test(merge), '合併不走 start');
  const adopt = /export function adoptTab\b[\s\S]*?\n}\n/.exec(tabs)?.[0] || '';
  assert.match(adopt, /wsSend\(\{ t: 'attach', id \}\)/);
  assert.ok(!/startConversation|t: 'start'/.test(adopt), 'adoptTab 不走 start');
  const hello = /bus\.on\('ws:hello'[\s\S]*?\n  \}\);\n/.exec(tabs)?.[0] || '';
  assert.match(hello, /const term = takeTerm\(\);[\s\S]*adoptTab\(term\)/, '拖出的新視窗用終端 id 接上');
  assert.ok(!/startConversation/.test(hello), '拖出的新視窗不走 start');
  assert.match(merge, /wsSend\(\{ t: 'claim', id: t\.id \}\)/);
  const wire = /function wireTabMerge\b[\s\S]*?\n}\n/.exec(tabs)?.[0] || '';
  assert.match(wire, /onTabMoved\(\(id\) => \{[\s\S]*detachTab\(id\)/, '被接走只關分頁');
  assert.ok(!/closeTab|kill/.test(wire + merge), '合併絕不 kill');
  assert.match(wire, /WIN\.extra && !T\.tabs\.length/, '只有額外視窗空了才關');
  assert.match(wire, /!canTabOut\(\)/, '條件同拖出');
  assert.match(tabs, /if \(r\.merged\) return false;/, '已被接走不跳「無法開新視窗」');
  assert.match(tabs, /!types\(e\)\.includes\(TAB_MIME\)/, '別的視窗拖來的分頁不當文字貼進終端');
  const main = read('../../electron/main.js');
  assert.match(main, /if \(!tabMerge\.out\(e\.sender, legacy \|\| id\)\) return \{ ok: false, merged: true \};/, '已被接走不開新視窗');
  assert.match(main, /ipcMain\.on\('cc:win-empty'[\s\S]*?if \(alive\(ctx\) && ctx\.extra\) ctx\.win\.close\(\);/, '只關額外視窗');
  assert.match(main, /const t = tabMerge\.take\(e\.sender, termKey\(e\.sender\)\);/, '同一台工作台只看主行程自己的記錄');
});

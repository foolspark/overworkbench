// T-038 R11（AC11.1、AC11.4）：前端純邏輯 action-registry-map 與現有 app.js 的指令表、入口順序逐項相同。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as reg from '../web/js/action-registry-map.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, '..', 'web', 'js', f), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js');
const snap = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 't038', 'plugin-commands.snap.json'), 'utf8'));

// 取函式本體：從 `function name(` 到下一個行首的 `}`
const body = (name) => { const m = new RegExp(`^function ${name}\\(.*?\\n\\}\\n`, 'ms').exec(app); assert.ok(m, name); return m[0]; };

// 頂列：applyPlugins 裡 classList.toggle('hide') 的按鈕 id；onclick 經 run() 的改記 cmd 字串
function sourceTopbar() {
  return [...body('applyPlugins').matchAll(/\$\('#([\w-]+)'\)\.classList\.toggle\('hide'/g)].map((m) => {
    const r = new RegExp(`\\$\\('#${m[1]}'\\)\\.onclick = \\(\\) => run\\('([^']+)'\\)`).exec(app);
    return r ? r[1] : m[1];
  });
}
const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i);
// 空白頁：renderEmpty 裡出現的 track id（沒有 DOM id）
// 依據 T-042（S5）：reqMenu(…, 'empty') 呼叫在該位置記成 'req.menu'（需求入口本身不 track，是選單入口標記），其他位置照抽 track id
const sourceEmpty = () => uniq([...body('renderEmpty').matchAll(/track\('([^']+)'\)|(reqMenu\([^)]*'empty'\))/g)].map((m) => (m[2] ? 'req.menu' : m[1])));
// 更多選單：moreMenu 項目的 track 欄位或 run(cmd)
// 依據 T-042（S5）：reqMenu(…, 'more') 呼叫在該位置記成 'req.menu'，其他照舊
const sourceMore = () => [...body('moreMenu').matchAll(/track: '([^']+)'|run\('([^']+)'\)|(reqMenu\([^)]*'more'\))/g)].map((m) => (m[3] ? 'req.menu' : m[1] || m[2]));

test('AC11.1 純邏輯動作 registry map 與現有指令表、入口順序逐項相同', () => {
  const src = fs.readFileSync(path.join(here, '..', 'web', 'js', 'action-registry-map.js'), 'utf8');
  assert.ok(!/^\s*import\b/m.test(src) && !/\bimport\(/.test(src), '沒有任何 import');
  assert.ok(!/\b(document|window|navigator|localStorage|location)\b/.test(src.replace(/\/\/.*$/gm, '')), '不碰 DOM 全域');

  assert.ok(Array.isArray(reg.PLUGIN_COMMANDS));
  // S15 起 app.js 的插件指令由 PLUGIN_COMMANDS 產生，來源斷言改為快照（內容仍是 7855689 時 app.js 手寫表的樣子）
  assert.deepEqual(reg.PLUGIN_COMMANDS, snap.pluginCommands, 'PLUGIN_COMMANDS 與 7855689 的插件指令逐項相同');
  for (const c of reg.PLUGIN_COMMANDS) assert.match(c.run, /^[a-z]+\.[\w-]+$/, '包.入口 字面值');

  assert.ok(Array.isArray(reg.SEQ_KEYS));
  assert.deepEqual(reg.SEQ_KEYS, ['esc', 'tab', 'up', 'down', 'left', 'right', 'home', 'end', 'newline', 'enter'].map((id) => ({ id, kind: 'key' })));
  const soft = read('softkeys-map.js');
  for (const k of reg.SEQ_KEYS) assert.ok(new RegExp(`\\{ id: '${k.id}'`).test(soft), `SOFT_KEYS 有 ${k.id}`);
  for (const d of ['up', 'down', 'left', 'right']) assert.ok(soft.includes(`id: '${d}'`));

  assert.deepEqual(reg.entriesFor('topbar'), sourceTopbar());
  assert.deepEqual(reg.entriesFor('empty'), sourceEmpty());
  assert.deepEqual(reg.entriesFor('more'), sourceMore());

  assert.deepEqual(snap.pluginCommands, reg.PLUGIN_COMMANDS, '快照：PLUGIN_COMMANDS');
  assert.deepEqual(snap.entries, { topbar: reg.entriesFor('topbar'), empty: reg.entriesFor('empty'), more: reg.entriesFor('more') }, '快照：entries');
  assert.deepEqual(snap.entries, { topbar: sourceTopbar(), empty: sourceEmpty(), more: sourceMore() }, '快照與原始碼斷言相同');
});

test('AC11.4 registry map 未知入口與純 UI 鍵不收錄', () => {
  assert.deepEqual(reg.entriesFor('unknown'), []);
  for (const bad of [undefined, null, '', 'toString', '__proto__', 5]) assert.deepEqual(reg.entriesFor(bad), []);
  const ids = reg.SEQ_KEYS.map((k) => k.id);
  for (const k of ['kbd', 'actions', 'paste', 'upload', 'select', 'settings']) assert.ok(!ids.includes(k), k);
  assert.ok(reg.PLUGIN_COMMANDS.length > 0);
  for (const c of reg.PLUGIN_COMMANDS) assert.ok(typeof c.when === 'string' && c.when.length > 0, c.name);
});

// ── AC11.2（T-038 S15）：app.js 與 softkeys-map.js 改讀 registry map ──
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
// 7855689 的 SOFT_KEYS（16 筆，順序與旗標）
const SOFT_KEYS_BASE = [
  { id: 'kbd', icon: 'keyboard', aria: '叫出或收起螢幕鍵盤' },
  { id: 'actions', label: '動作', aria: '顯示或收起動作列' },
  { id: 'esc', label: 'Esc', aria: 'Esc（中斷、取消）' },
  { id: 'tab', label: 'Tab', aria: 'Tab' },
  { id: 'paste', label: '貼上', aria: '貼上（讀這台裝置的剪貼簿）' },
  { id: 'upload', label: '上傳', aria: '上傳檔案（照片、影片或其他檔案）' },
  { id: 'select', label: '選取', aria: '選取文字（開出可圈選、複製的終端文字）' },
  { id: 'up', icon: 'arrow-up', aria: '上', repeat: true },
  { id: 'down', icon: 'arrow-down', aria: '下', repeat: true },
  { id: 'left', icon: 'arrow-left', aria: '左', repeat: true },
  { id: 'right', icon: 'arrow-right', aria: '右', repeat: true },
  { id: 'home', label: 'Home', aria: 'Home（到行首）' },
  { id: 'end', label: 'End', aria: 'End（到行尾）' },
  { id: 'newline', label: '換行', aria: '換行（不送出）' },
  { id: 'settings', icon: 'settings', aria: '調整鍵列順序與顯示', keep: true },
  { id: 'enter', label: 'Enter', aria: 'Enter（送出、確認）', last: true },
];

test('AC11.2 鍵列與 Ctrl+K 改讀 registry map，SOFT_KEYS、track 與閘控不變', async () => {
  // softkeys-map.js：唯一 import 是 action-registry-map.js，檔頭改寫、SOFT_KEYS 仍是匯出常數
  const soft = read('softkeys-map.js');
  assert.deepEqual([...soft.matchAll(/^\s*import\b[^\n]*$/gm)].map((m) => m[0].trim()), ["import { KEY_SEQ, CURSOR_FINAL } from './action-registry-map.js';"], '唯一的 import');
  assert.ok(!/\bimport\(/.test(soft), '沒有動態 import');
  assert.match(soft.split('\n').slice(0, 3).join('\n'), /只 import 純 \*-map\.js/, '檔頭改寫成「只 import 純 *-map.js」');
  assert.ok(!/不 import 其他模組/.test(soft), '舊檔頭敘述已拿掉');
  assert.match(soft, /^export const SOFT_KEYS = \[/m, 'SOFT_KEYS 仍是匯出的常數');
  assert.ok(!/^const (SEQ|CURSOR) = \{/m.test(soft), '序列表不再手寫在 softkeys-map.js');

  const sk = await import('../web/js/softkeys-map.js');
  assert.deepEqual(sk.SOFT_KEYS, SOFT_KEYS_BASE, 'SOFT_KEYS 與 7855689 逐筆相同');
  assert.equal(sk.SOFT_KEYS.length, 16);

  // softKeySeq 對序列鍵：tui=null、claude、codex 三種情況（含 appCursor）輸出不變
  const claude = { keys: { newline: '\x1b\r' } }, codex = { keys: { newline: '\n' } };
  const base = { esc: '\x1b', tab: '\t', enter: '\r' };
  const cur = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' };
  for (const tui of [null, claude, codex, undefined]) for (const appCursor of [false, true]) {
    const o = { appCursor, tui };
    for (const id of Object.keys(base)) assert.equal(sk.softKeySeq(id, o), base[id], `${id}`);
    for (const id of Object.keys(cur)) assert.equal(sk.softKeySeq(id, o), (appCursor ? '\x1bO' : '\x1b[') + cur[id], `${id} appCursor=${appCursor}`);
    const nl = tui === undefined ? '\x1b\r' : (tui && tui.keys.newline) || '';
    assert.equal(sk.softKeySeq('newline', o), nl, `newline tui=${JSON.stringify(tui)}`);
  }
  for (const id of ['kbd', 'actions', 'paste', 'upload', 'select', 'settings', 'nope']) assert.equal(sk.softKeySeq(id), '', id);
  // registry 提供的表與 SEQ_KEYS 的鍵一致
  assert.deepEqual(Object.keys(reg.KEY_SEQ).concat(Object.keys(reg.CURSOR_FINAL)).sort(), reg.SEQ_KEYS.map((k) => k.id).sort());

  // 舊的 softkeyOrder／softkeyHidden 存檔合併結果不變
  const merged = sk.mergeSoftKeyOrder(['enter', 'esc', 'shift-tab', 'zzz', 'up']).map((k) => k.id);
  assert.deepEqual(merged.slice(0, 3), ['esc', 'up', 'kbd']);
  assert.equal(merged.at(-1), 'enter');
  assert.deepEqual(sk.normalizeSoftKeyHidden(['esc', 'settings', 'nope', 'esc']), ['esc']);

  // app.js：插件指令由 registry map 產生，順序、when 閘控與 track 沿用
  assert.match(app, /^import \{ PLUGIN_COMMANDS \} from '\.\/action-registry-map\.js';$/m);
  const seg = /setCommands\(\[\n([\s\S]*?)\n\]\);/.exec(app)[1].split('\n');
  const pcKeys = seg.map((l) => /^\s*pc\('([^']+)'/.exec(l)).filter(Boolean).map((m) => m[1]);
  assert.deepEqual(pcKeys, reg.PLUGIN_COMMANDS.map((c) => c.run), 'setCommands 的插件指令順序＝registry 順序');
  for (const c of reg.PLUGIN_COMMANDS) assert.ok(!seg.some((l) => l.includes(`name: '${c.name}'`)), `${c.name} 不再手寫`);
  assert.ok(seg.filter((l) => /^\s*(\{ name: |pc\()/.test(l)).length >= 15, 'setCommands 至少 15 行');
  assert.ok(!seg.some((l) => /^\s*pc\(/.test(l) && /\btrack\(/.test(l)), '插件指令的 track 由 registry 提供，不在行內重寫');
  assert.match(app, /const CMD_USAGE = \{ palette: 'palette\.open'/, 'CMD_USAGE 不動');
  assert.match(app, /^const run = \(cmd\) => \{ track\(CMD_USAGE\[cmd\]\);/m, 'run() 仍是唯一記錄點');

  // 不准動的三個函式與 keys.js MAP、index.html（applyPlugins 4686d972b3dee318 → 0647d5491c06a370：依據 T-040 S9（D3），頂列移除 #fb-btn）
  // renderEmpty 6a9f0f62082fc29e → 2b30cb9bc8e7906b：依據 T-041（D3 解凍），「接著上次的進度」清單搬到 ui/home.js、改 append renderHome()
  // applyPlugins 0647d5491c06a370 → f4d11050d9ffd2df：依據 T-042（S4），三行舊需求鈕 toggle 換成一行 #req-btn 依 reqVisible(plug.bg, 'top')
  // renderEmpty 2b30cb9bc8e7906b → a3869ea436a833e3、moreMenu 8046fa8c5f6984d1 → e9b58d105755a6eb：依據 T-042（S5），空白頁兩顆與更多的 more-vibe／more-spec 收成一個需求入口（reqMenu(…,'empty'|'more')）
  const hash = { applyPlugins: 'f4d11050d9ffd2df', renderEmpty: 'a3869ea436a833e3', moreMenu: 'e9b58d105755a6eb' };
  for (const [n, h] of Object.entries(hash)) assert.equal(sha(body(n)), h, `${n} 沒被改動`);
  const keys = read('keys.js');
  assert.equal(/const MAP = \[\n([\s\S]*?)\n\];/.exec(keys)[1].split('\n').filter((l) => /^\s*\{ k: '/.test(l)).length, 8, 'keys.js MAP 8 筆字面量');
  // index.html 行數 62 → 72：依據 T-040 S2（D4），樣式拆檔多 10 個 <link>；72 → 71：依據 T-040 S9（D4），頂列移除 #fb-btn
  // 71 → 69：依據 T-042（S4），頂列三顆需求鈕（#vibe-btn／#grill-btn／#spec-btn）收成一顆 #req-btn
  assert.equal(fs.readFileSync(path.join(here, '..', 'web', 'index.html'), 'utf8').split('\n').length - 1, 69,'index.html 行數不變');
});

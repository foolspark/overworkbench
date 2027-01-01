// 資訊欄的 session 名稱（#147）：何時顯示、顯示什麼、自動命名附註是純邏輯（web/js/livename-map.js），在這裡測。
// 接上分頁的 live（#146）後的實際畫面與點擊複製靠 Electron 自檢／真機。
import * as WS from './web-src.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveNameView, LIVE_NAME_COPIED } from '../web/js/livename-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8');
const tab = (o = {}) => ({ alive: true, live: { status: 'idle', raw: 'idle', name: 'proj-3', nameSource: 'user' }, ...o });

test('活著且有名稱才顯示，文字就是 name', () => {
  const v = liveNameView(tab());
  assert.equal(v.name, 'proj-3');
  assert.match(v.title, /session 名稱：proj-3/);
  assert.match(v.title, /點一下複製/);
});

test('沒在跑、沒有 live、沒有 name、空白 name 都不顯示', () => {
  assert.equal(liveNameView(tab({ alive: false })), null);
  assert.equal(liveNameView(tab({ live: undefined })), null);
  assert.equal(liveNameView(tab({ live: null })), null);
  assert.equal(liveNameView(tab({ live: { status: 'idle', name: null } })), null);
  assert.equal(liveNameView(tab({ live: { status: 'idle', name: '  ' } })), null);
  assert.equal(liveNameView(null), null);
  assert.equal(liveNameView(undefined), null);
});

test('不再有「自動命名」附註：derived／user／null 的視圖一樣', () => {
  for (const nameSource of ['derived', 'user', null]) {
    const v = liveNameView(tab({ live: { name: 'x', nameSource } }));
    assert.deepEqual(Object.keys(v).sort(), ['name', 'title']);
    assert.doesNotMatch(v.title, /自動命名/);
  }
});

test('名稱變更 → 視圖跟著變（/rename 後重畫用）', () => {
  const t = tab();
  assert.equal(liveNameView(t).name, 'proj-3');
  t.live = { ...t.live, name: 'handoff-A', nameSource: 'user' };
  assert.equal(liveNameView(t).name, 'handoff-A');
});

test('toast 文字固定', () => assert.equal(LIVE_NAME_COPIED, '已複製 session 名稱'));

test('inspector 接線：SESSION 分類依序 模型→名稱→ID、無複製圖示、設定可關、手機區塊有 44px 規則', () => {
  const src = read('js/ui/inspector.js');
  assert.match(src, /\[model && h\('div\.kv', model\), liveNameLine\(t\), sessionLine\(t\)\]/); // 順序：模型、名稱、ID
  assert.match(src, /h\('h3', 'SESSION'\)/);
  assert.match(src, /which === 'session' \? sessionSection\(t, c\)/); // sessionInfo:false 時 idSectionOf 回 null（shellpid.test.js）
  const line = (n) => src.slice(src.indexOf(`function ${n}(`), src.indexOf('\n}\n', src.indexOf(`function ${n}(`)));
  assert.doesNotMatch(line('liveNameLine') + line('sessionLine'), /icon\('copy'\)|自動命名/);
  assert.match(src, /function liveNameLine\(t\)[\s\S]*liveNameView\(t\)[\s\S]*div\.kv\.sid\.link/);
  assert.match(src, /navigator\.clipboard\.writeText\(name\)/);
  const css = WS.css();
  assert.match(css.slice(css.lastIndexOf('@media')), /\.insp \.kv\.link \{ min-height: 44px; display: flex; align-items: center; \}/);
});

test('app.js 接線：名稱變了才重畫資訊欄（/rename 後更新）', () => {
  const src = read('js/app.js');
  assert.match(src, /import \{ liveNameView \} from '\.\/livename-map\.js'/);
  assert.match(src, /function syncLiveUi\(\)[\s\S]*liveNameView\(t\)\?\.name[\s\S]*nm !== liveNameShown\) renderInspector\(\)/);
});

test('app.js 接線：開關 sessionInfo 後馬上重畫資訊欄', () => {
  assert.match(read('js/app.js'), /\(S\.settings\.sessionInfo !== false\) !== sessShown\) \{ sessShown = !sessShown; renderInspector\(\); \}/);
});

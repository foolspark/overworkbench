// T-038 R11（AC11.1、AC11.4）：前端純邏輯 action-registry-map 與現有 app.js 的指令表、入口順序逐項相同。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as reg from '../web/js/action-registry-map.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, '..', 'web', 'js', f), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js');
const snap = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 't038', 'plugin-commands.snap.json'), 'utf8'));

// 取函式本體：從 `function name(` 到下一個行首的 `}`
const body = (name) => { const m = new RegExp(`^function ${name}\\(.*?\\n\\}\\n`, 'ms').exec(app); assert.ok(m, name); return m[0]; };

// 從 app.js 的 setCommands 抓出有 when 的（插件）指令
function sourcePluginCommands() {
  const cmdUsage = Object.fromEntries([...(/const CMD_USAGE = \{([^}]*)\}/.exec(app)[1]).matchAll(/'?([\w-]+)'?: '([^']+)'/g)].map((m) => [m[1], m[2]]));
  const seg = /setCommands\(\[\n([\s\S]*?)\n\]\);/.exec(app)[1];
  const out = [];
  for (const line of seg.split('\n')) {
    const w = /when: \(\) => plug\.(?:on|bg)\('([^']+)'\)/.exec(line);
    if (!w) continue;
    const name = /name: '([^']+)'/.exec(line)[1];
    const viaRun = /run: \(\) => run\('([^']+)'\)/.exec(line);
    const direct = /track\('([^']+)'\)/.exec(line);
    out.push({ name, run: w[1], track: viaRun ? cmdUsage[viaRun[1]] : direct ? direct[1] : null, when: w[1] });
  }
  return out;
}

// 頂列：applyPlugins 裡 classList.toggle('hide') 的按鈕 id；onclick 經 run() 的改記 cmd 字串
function sourceTopbar() {
  return [...body('applyPlugins').matchAll(/\$\('#([\w-]+)'\)\.classList\.toggle\('hide'/g)].map((m) => {
    const r = new RegExp(`\\$\\('#${m[1]}'\\)\\.onclick = \\(\\) => run\\('([^']+)'\\)`).exec(app);
    return r ? r[1] : m[1];
  });
}
const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i);
// 空白頁：renderEmpty 裡出現的 track id（沒有 DOM id）
const sourceEmpty = () => uniq([...body('renderEmpty').matchAll(/track\('([^']+)'\)/g)].map((m) => m[1]));
// 更多選單：moreMenu 項目的 track 欄位或 run(cmd)
const sourceMore = () => [...body('moreMenu').matchAll(/track: '([^']+)'|run\('([^']+)'\)/g)].map((m) => m[1] || m[2]);

test('AC11.1 純邏輯動作 registry map 與現有指令表、入口順序逐項相同', () => {
  const src = fs.readFileSync(path.join(here, '..', 'web', 'js', 'action-registry-map.js'), 'utf8');
  assert.ok(!/^\s*import\b/m.test(src) && !/\bimport\(/.test(src), '沒有任何 import');
  assert.ok(!/\b(document|window|navigator|localStorage|location)\b/.test(src.replace(/\/\/.*$/gm, '')), '不碰 DOM 全域');

  assert.ok(Array.isArray(reg.PLUGIN_COMMANDS));
  assert.deepEqual(reg.PLUGIN_COMMANDS, sourcePluginCommands(), 'PLUGIN_COMMANDS 與 app.js setCommands 的插件指令逐項相同');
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

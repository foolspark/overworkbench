// node --test v2/test/spec-ui-split.test.js — T-040 S4（R9、D1）：ui/spec.js 依三子系統（flow／toolchain／report）
// 把沒被原文斷言的純渲染輔助搬到 v2/web/js/ui/spec/，入口仍是延後載入的 ui/spec.js；子檔只能由 ui/spec.js 引用、
// 不進首屏靜態相依圖、不提 spec-cost-map。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAZY_PANELS } from '../web/js/lazy-map.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const JS = path.join(REPO, 'v2', 'web', 'js');
const SUB = path.join(JS, 'ui', 'spec');
const rd = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const rel = (f) => path.relative(JS, f).split(path.sep).join('/');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// 只沿著靜態 import／export … from 走（和 lazy-map.test.js 同一個判準）；over 可以把某檔換成指定原始碼（失敗情境用）
const STATIC = /^\s*(?:import|export)\s+(?:[^'"()]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm;
function staticGraph(entry, over = {}) {
  const seen = new Set(), todo = [path.join(JS, entry)];
  while (todo.length) {
    const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
    const k = rel(f);
    const src = (k in over ? over[k] : rd(f)).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of src.matchAll(STATIC)) todo.push(path.resolve(path.dirname(f), m[1]));
  }
  return new Set([...seen].map(rel));
}
const subInGraph = (g) => [...g].filter((p) => p.startsWith('ui/spec/'));

test('AC9.1 ui/spec.js 依三子系統拆子檔且守住延後載入邊界', () => {
  // 子資料夾存在、有 .js，檔名以 flow／toolchain／report 開頭，三個子系統都有
  assert.ok(fs.existsSync(SUB), 'v2/web/js/ui/spec/ 存在');
  const subs = walk(SUB);
  assert.ok(subs.length > 0, 'ui/spec/ 底下有 .js');
  for (const f of subs) assert.match(path.basename(f), /^(flow|toolchain|report)/, `${rel(f)} 檔名以 flow／toolchain／report 開頭`);
  for (const p of ['flow', 'toolchain', 'report']) assert.ok(subs.some((f) => path.basename(f).startsWith(p)), `有 ${p} 開頭的子檔`);

  const spec = rd(path.join(JS, 'ui', 'spec.js'));
  // spec-cost-map 的 import 仍在 ui/spec.js（頂層 import 敘述）
  assert.match(spec, /^import \{[^}]*\} from '\.\.\/spec-cost-map\.js';/m, 'ui/spec.js 仍靜態 import ../spec-cost-map.js');
  // ws:spec 只在 ui/spec.js 訂閱一次；被原文斷言的函式、步驟表都留在本檔
  assert.equal(spec.split("bus.on('ws:spec'").length - 1, 1, "ui/spec.js 只有一處 bus.on('ws:spec')");
  for (const re of [/^function devPrompt\(/m, /^function autoDevPrompt\(/m, /^const OUT = \{/m, /^const STEP_ST = /m, /^function resultPanel\(/m,
    /^function costBlock\(/m, /^const MODE_DESC = \{/m, /^function renderNew\(/m, /^function newForm\(/m]) assert.match(spec, re, `ui/spec.js 仍有 ${re}`);
  assert.ok(!spec.includes('不拆檔'), 'ui/spec.js 已刪「不拆檔」註解');

  // 子檔：不提 spec-cost-map、不訂閱 ws、不在載入時註冊監聽
  for (const f of subs) {
    const s = rd(f);
    assert.ok(!s.includes('spec-cost-map'), `${rel(f)} 不含 spec-cost-map`);
    assert.ok(!/\bbus\.on\(|addEventListener\(/.test(s), `${rel(f)} 不自己註冊監聽`);
  }

  // 子檔只被 ui/spec.js 引用（全 web/js 掃靜態 import）
  const users = new Map();
  for (const f of walk(JS)) {
    for (const m of rd(f).matchAll(STATIC)) {
      const t = path.resolve(path.dirname(f), m[1]);
      if (t.startsWith(SUB + path.sep)) users.set(rel(t), [...(users.get(rel(t)) || []), rel(f)]);
    }
  }
  for (const f of subs) assert.deepEqual(users.get(rel(f)), ['ui/spec.js'], `${rel(f)} 只被 ui/spec.js 引用`);

  // 首屏相依圖（app.js 起遞迴）不含任何子檔；LAZY_PANELS 仍 7 項、spec 指向 ./ui/spec.js
  assert.deepEqual(subInGraph(staticGraph('app.js')), [], '首屏靜態相依圖不含 ui/spec/ 子檔');
  assert.equal(Object.keys(LAZY_PANELS).length, 7, 'LAZY_PANELS 仍是 7 項');
  assert.equal(LAZY_PANELS.spec, './ui/spec.js');

  // 模組宣告登記子檔；rename.test.js 的 SCOPE 掃到子檔；plugin.json 版號不動
  const mod = JSON.parse(rd(path.join(REPO, 'features', 'spec', 'module.json')));
  for (const f of subs) assert.ok(mod.files.includes(path.relative(REPO, f).split(path.sep).join('/')), `${rel(f)} 登記在 features/spec/module.json files`);
  assert.ok(mod.tests.includes('v2/test/spec-ui-split.test.js'), '本測試登記在 spec 模組 tests');
  const rename = rd(path.join(REPO, 'v2', 'test', 'rename.test.js'));
  for (const f of subs) assert.ok(rename.includes(`'web/js/${rel(f)}'`), `${rel(f)} 在 rename.test.js 的 SCOPE`);
  assert.ok(['1.9.0', '1.10.0'].includes(JSON.parse(rd(path.join(REPO, 'features', 'spec', 'plugin.json'))).version), 'spec plugin.json 版號為 1.9.0 或 1.10.0（依據 T-042 AC9.2）');
});

test('AC9.1 檢查點（失敗）：app.js 或 inspector.js 靜態 import ui/spec/ 子檔時首屏邊界斷言會紅', () => {
  const subs = walk(SUB).map(rel);
  assert.ok(subs.length > 0);
  const line = `import * as X from './${subs[0].slice(3)}';\n`; // 相對 ui/ 的路徑
  const viaInspector = staticGraph('app.js', { 'ui/inspector.js': line + rd(path.join(JS, 'ui', 'inspector.js')) });
  assert.deepEqual(subInGraph(viaInspector), [subs[0]], 'inspector.js 靜態 import 子檔 → 首屏圖含子檔');
  const viaApp = staticGraph('app.js', { 'app.js': `import * as X from './${subs[0]}';\n` + rd(path.join(JS, 'app.js')) });
  assert.deepEqual(subInGraph(viaApp), [subs[0]], 'app.js 靜態 import 子檔 → 首屏圖含子檔');
  assert.throws(() => assert.deepEqual(subInGraph(viaApp), []), '同一條首屏邊界斷言在這情境會紅');
});

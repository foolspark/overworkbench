// 任務頁入口 openTaskTab(dir?)（inspector.js；T-041 S2）：寫入選中目錄、展開右欄、切到任務頁。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'js', 'ui', 'inspector.js'), 'utf8');

// 取出 export function openTaskTab 的本文，放進假環境執行（沒有 DOM）
function extract() {
  const i = src.indexOf('export function openTaskTab');
  assert.ok(i >= 0, 'inspector.js 要有 export openTaskTab');
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1).replace('export function', 'function'); }
  throw new Error('括號沒配對');
}

function sandbox({ mobile, shown = false }) {
  const log = { setPanel: [], saveLayout: [], render: 0, selected: '', cls: new Set() };
  const classList = { add: (...c) => c.forEach((x) => log.cls.add(x)), remove: (...c) => c.forEach((x) => log.cls.delete(x)), contains: (c) => log.cls.has(c) };
  const state = { inspTab: 'status' };
  const deps = {
    setPanel: (...a) => log.setPanel.push(a), saveLayout: (p) => log.saveLayout.push(p), isMobile: () => mobile,
    setSelected: (d) => { log.selected = d; }, renderInspector: () => { log.render++; }, $: (s) => ({ sel: s }),
    document: { body: { classList }, documentElement: {} }, window: { dispatchEvent() {} }, requestAnimationFrame: (f) => f(), Event: class {},
    panelShown: () => shown,
  };
  const code = `${extract()}\nreturn { openTaskTab, get tab() { return inspTab; } };`;
  const fn = new Function(...Object.keys(deps), 'state', 'let inspTab = state.inspTab;\n' + code);
  const api = fn(...Object.values(deps), state);
  return { api, log };
}

test('AC5.1 openTaskTab 寫入選中目錄、展開右欄並切到任務頁', () => {
  // 桌面
  const d = sandbox({ mobile: false });
  d.api.openTaskTab('/a');
  assert.equal(d.log.selected, '/a', '選中目錄寫入');
  assert.equal(d.log.setPanel.length, 1);
  assert.equal(d.log.setPanel[0][3], true, 'setPanel 第 4 個參數是 true');
  assert.equal(d.log.setPanel[0][2], 'no-insp');
  assert.deepEqual(d.log.saveLayout, [{ insp: true }]);
  assert.equal(d.api.tab, 'task');
  assert.equal(d.log.render, 1, '一次重畫');
  assert.ok(!d.log.cls.has('m-insp'));

  // 手機：加 m-insp，不動選中目錄與桌面開關
  const m = sandbox({ mobile: true });
  m.api.openTaskTab();
  assert.ok(m.log.cls.has('m-insp'));
  assert.equal(m.log.selected, '', '沒傳 dir 就不動選中目錄');
  assert.equal(m.log.setPanel.length, 0);
  assert.equal(m.log.saveLayout.length, 0);
  assert.equal(m.api.tab, 'task');
  assert.equal(m.log.render, 1);

  // 邊界：右欄本來就開著（panelfx 相同狀態直接 return）→ 仍照樣呼叫並切到 task
  const o = sandbox({ mobile: false, shown: true });
  o.api.openTaskTab('/b');
  assert.equal(o.api.tab, 'task');
  assert.equal(o.log.selected, '/b');
});

test('AC5.1 原始碼：inspector.js 匯出 openTaskTab、不新增請求與 localStorage', () => {
  assert.match(src, /^export function openTaskTab\(dir\)/m);
  assert.match(src, /import \{[^}]*\bsetSelected\b[^}]*\} from '\.\/worktasks\.js'/);
  assert.match(src, /import \{[^}]*\bsetPanel\b[^}]*\} from '\.\.\/panelfx\.js'/);
});

// ---- T-041 S6：待辦與盤點入口改導向 openTaskTab ----
const web = (...p) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', ...p), 'utf8');

function runSandbox({ on = true, conv = { projectCwd: '/proj' }, tab = { cwd: '/tabcwd' }, boom = false } = {}) {
  const app = web('js', 'app.js');
  const i = app.indexOf('const run = (cmd) =>');
  assert.ok(i > 0, 'app.js 有 run');
  const code = app.slice(i, app.indexOf('\n};', i) + 3);
  const calls = { track: [], open: [], gate: [] };
  const deps = {
    track: (id) => calls.track.push(id), CMD_USAGE: { issues: 'handoff.open' },
    plug: { on: (k) => { calls.gate.push(k); return on; } },
    openTaskTab: (d) => { calls.open.push(d); if (boom) throw new Error('boom'); },
    openIssues: () => { throw new Error('不得直接呼叫 openIssues'); },
    currentConv: () => conv, activeTab: () => tab,
  };
  const any = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : any), apply: () => any });
  const scope = new Proxy({}, { has: () => true, get: (_t, k) => (k === Symbol.unscopables ? undefined : k in deps ? deps[k] : any) });
  const run = new Function('scope', `with (scope) { ${code}; return run; }`)(scope);
  return { run, calls };
}

test('AC5.2 run(issues) 先 track 一次，閘控為真才呼叫 openTaskTab(projectCwd ?? cwd)', () => {
  const a = runSandbox();
  a.run('issues');
  assert.deepEqual(a.calls.track, ['handoff.open']);
  assert.deepEqual(a.calls.open, ['/proj']);
  assert.ok(a.calls.gate.includes('handoff.issues'));
  const b = runSandbox({ conv: null });
  b.run('issues');
  assert.deepEqual(b.calls.open, ['/tabcwd'], '沒有 projectCwd 就用分頁 cwd');
  // 邊界：閘控為假 → track 1 次、openTaskTab 0 次
  const c = runSandbox({ on: false });
  c.run('issues');
  assert.equal(c.calls.track.length, 1);
  assert.equal(c.calls.open.length, 0);
  // 失敗：openTaskTab 拋例外 → track 已記錄 1 次，例外照原樣往外丟
  const d = runSandbox({ boom: true });
  assert.throws(() => d.run('issues'), /boom/);
  assert.deepEqual(d.calls.track, ['handoff.open']);
});

test('AC5.2 更多選單待辦與命令 issues 都經過 run(issues)，原始碼不再直接開圖層', () => {
  const app = web('js', 'app.js');
  assert.match(app, /issues: \(\) => plug\.on\('handoff\.issues'\) && openTaskTab\(currentConv\(\)\?\.projectCwd \|\| activeTab\(\)\?\.cwd\)/);
  assert.match(app, /import \{[^}]*\bopenTaskTab\b[^}]*\} from '\.\/ui\/inspector\.js'/);
  assert.doesNotMatch(app, /\bopenIssues\b/, 'app.js 不再用 openIssues');
  const n = [...app.matchAll(/run\('issues'\)/g)].length;
  assert.ok(n >= 3, `#issues-btn、更多選單、命令都走 run('issues')（${n}）`);
});

test('AC5.2 側欄三處改呼叫 openTaskTab(cwd)，閘控與 cacheTag 保留', () => {
  const sb = web('js', 'ui', 'sidebar.js');
  assert.match(sb, /import \{[^}]*\bopenTaskTab\b[^}]*\} from '\.\/inspector\.js'/);
  assert.match(sb, /myBadge\(issuesFor\(cwd\), \{ onClick: \(e\) => \{ e\.stopPropagation\(\); openTaskTab\(cwd\); \} \}\)/);
  assert.match(sb, /plug\.on\('handoff\.triage-btn', 'claude'\) && h\('button\.icon\.gact'[^\n]*openTaskTab\(cwd\)[^\n]*icon\('scan-search'\)/);
  assert.match(sb, /plug\.on\('handoff\.triage-menu', 'claude'\) && cwd && \{[^}]*openTaskTab\(cwd\)/);
  assert.doesNotMatch(sb, /openIssues\(|lazyCall\('triage'/, '側欄不再直接開待辦或盤點圖層');
  assert.match(sb, /import \{ cacheState, cacheLabel \}/);
  assert.match(sb, /cacheTag/);
});

test('AC5.2 切換作用中分頁清除選中目錄（worktasks 聽 active）', () => {
  const wt = web('js', 'ui', 'worktasks.js');
  assert.match(wt, /bus\.on\('active', \(\) => clearSelected\(\)\)/);
  assert.equal((wt.match(/bus\.on\('active'/g) || []).length, 1, '只聽一次');
  // 假 bus 跑 getSelected／setSelected／clearSelected 與訂閱那一行
  const pick = (re) => wt.match(re)[0];
  const code = [pick(/^let selected = '';$/m), pick(/^export const getSelected.*$/m), pick(/^export const setSelected.*$/m), pick(/^export const clearSelected.*$/m), pick(/^bus\.on\('active'.*$/m)].join('\n').replaceAll('export const', 'const');
  const handlers = {};
  const m = new Function('bus', `${code}\nreturn { getSelected, setSelected };`)({ on: (n, f) => { handlers[n] = f; } });
  m.setSelected('/a');
  assert.equal(m.getSelected(), '/a');
  handlers.active();
  assert.ok(!m.getSelected(), '切換分頁後選中目錄清空');
});

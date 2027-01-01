// node --test v2/test/req-map.test.js — T-042 S1：「需求」選單四項、閘控組合與狀態彙整（純邏輯 req-map.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reqItems, reqVisible, reqStatus } from '../web/js/req-map.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const strip = (items) => items.map(({ sub, ...rest }) => rest);

const ITEM = {
  vibe: { k: 'vibe', label: '快速簡報', open: 'openVibe', track: 'vibe.open' },
  grill: { k: 'grill', label: '問答釐清', open: 'openGrillRuns', track: 'grill.open' },
  spec: { k: 'spec', label: '完整規格', open: 'openSpec', track: 'spec.open' },
  auto: { k: 'auto', label: '規格＋全自動開發', open: 'openSpec', pre: { mode: 'auto' }, track: 'spec.open' },
};
const GATES = {
  top: { vibe: 'vibe.vibe-btn', grill: 'grill.grill-btn', spec: 'spec.spec-btn', auto: 'spec.spec-btn' },
  empty: { vibe: 'vibe.empty-vibe', grill: 'grill.grill-btn', spec: 'spec.empty-spec', auto: 'spec.empty-spec' },
  more: { vibe: 'vibe.more-vibe', grill: 'grill.grill-btn', spec: 'spec.more-spec', auto: 'spec.more-spec' },
};
const expectItems = (surface, keys) => keys.map((k) => ({ ...ITEM[k], gate: GATES[surface][k] }));
const bgOf = (open) => (g) => open.includes(g);

test('AC2.1 reqItems 四項順序、top 8 種閘控組合、empty／more 表面閘控 key', () => {
  for (let m = 0; m < 8; m++) {
    const v = !!(m & 1), g = !!(m & 2), s = !!(m & 4);
    const open = [v && 'vibe.vibe-btn', g && 'grill.grill-btn', s && 'spec.spec-btn'].filter(Boolean);
    const keys = [v && 'vibe', g && 'grill', s && 'spec', s && 'auto'].filter(Boolean);
    const got = reqItems(bgOf(open));
    assert.deepEqual(strip(got), expectItems('top', keys), `組合 ${m}`);
    assert.equal(reqVisible(bgOf(open)), got.length > 0);
    for (const it of got) assert.ok(typeof it.sub === 'string' && it.sub.length > 0, `${it.k} 有 sub`);
    for (const it of got) assert.equal('pre' in it, it.k === 'auto', `${it.k} pre 欄位`);
  }
  // 預設 surface='top'；全關
  assert.deepEqual(reqItems(() => false), []);
  assert.equal(reqVisible(() => false), false);
  for (const surface of ['empty', 'more']) {
    const all = reqItems(() => true, surface);
    assert.deepEqual(strip(all), expectItems(surface, ['vibe', 'grill', 'spec', 'auto']), surface);
    assert.deepEqual(all.map((i) => i.gate), Object.values(GATES[surface]));
    assert.equal(reqVisible(() => true, surface), true);
    assert.equal(reqVisible(() => false, surface), false);
  }
});

test('AC2.1 檢查點：邊界（單開 grill、spec 關、只關 empty-vibe）', () => {
  const onlyGrill = reqItems(bgOf(['grill.grill-btn']));
  assert.deepEqual(onlyGrill.map((i) => i.k), ['grill']);
  assert.equal(reqVisible(bgOf(['grill.grill-btn'])), true);
  const noSpec = reqItems((g) => g !== 'spec.spec-btn');
  assert.deepEqual(noSpec.map((i) => i.k), ['vibe', 'grill']);
  const bg = (g) => g !== 'vibe.empty-vibe';
  assert.ok(!reqItems(bg, 'empty').some((i) => i.k === 'vibe'));
  assert.ok(reqItems(bg, 'top').some((i) => i.k === 'vibe'));
});

test('AC2.1 檢查點：req-map.js 是純邏輯，不 import、不碰 document／window', () => {
  const src = fs.readFileSync(path.join(ROOT, 'v2/web/js/req-map.js'), 'utf8');
  assert.ok(!/\bimport\b/.test(src), '不可 import');
  assert.ok(!/\bdocument\b/.test(src), '不可碰 document');
  assert.ok(!/\bwindow\b/.test(src), '不可碰 window');
});

test('AC4.1 選單副標說明一次問完、rename STEP_USES 收錄、對話版不動', () => {
  const items = reqItems(() => true);
  assert.equal(items.length, 4, '選單沒有單獨的「一次問完」項');
  assert.ok(!items.some((i) => i.label.includes('一次問完')));
  const by = Object.fromEntries(items.map((i) => [i.k, i]));
  assert.ok(by.grill.sub.includes('一次問完（面板版）'));
  assert.ok(by.spec.sub.includes('含一次問完'));
  for (const it of items) assert.ok(!it.sub.includes('需求 → Spec'), `${it.k} 副標`);
  // rename.test.js 掃到 req-map.js，且 STEP_USES 收了兩個新字樣
  const rn = fs.readFileSync(path.join(ROOT, 'v2/test/rename.test.js'), 'utf8');
  assert.ok(rn.includes("'web/js/req-map.js'"), 'SCOPE 含 req-map.js');
  assert.ok(/T-042/.test(rn), 'STEP_USES 註明依據 T-042');
  const m = rn.match(/const STEP_USES = \[([\s\S]*?)\];/);
  const res = [...m[1].matchAll(/\/((?:\\\/|[^/\n])+)\//g)].map((x) => new RegExp(x[1]));
  for (const s of [by.grill.sub, by.spec.sub]) assert.ok(res.some((re) => re.test(s)), `STEP_USES 收錄：${s}`);
  // 對話版檔案和基準比沒有 diff
  const BASE = '43a8aac';
  let baseOk = true;
  try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: ROOT, stdio: 'ignore' }); } catch { baseOk = false; }
  if (baseOk) {
    const FILES = ['v2/web/js/ui/grill.js', 'v2/web/js/tabs.js', 'v2/server/wshub.js', 'v2/server/watchhub.js'];
    // 本線自己的 commit（first-parent、不含 merge；合併 main 帶進來的改動不算）＋還沒 commit 的改動
    const git = (args) => execFileSync('git', [...args, '--', ...FILES], { cwd: ROOT, encoding: 'utf8' }).trim();
    const diff = [git(['log', '--first-parent', '--no-merges', '--name-only', '--format=', `${BASE}..HEAD`]), git(['diff', '--name-only', 'HEAD'])].filter(Boolean).join('\n');
    assert.equal(diff, '', '對話版檔案不可有 diff');
  }
});

const ON = () => true;
const dark = { vibe: null, grill: null, spec: null, auto: null };

test('AC6.1 reqStatus 彙整：已關插件過濾、booting 全暗、各項狀態點', () => {
  const W = { working: true, ready: false }, R = { working: false, ready: true }, N = { working: false, ready: false };
  // booting 全暗
  assert.deepEqual(reqStatus({ vibe: W, grill: R, spec: W }, ON, true), { working: false, ready: false, dots: dark });
  // 全閒
  assert.deepEqual(reqStatus({ vibe: N, grill: N, spec: N }, ON, false), { working: false, ready: false, dots: dark });
  // 各自
  assert.deepEqual(reqStatus({ vibe: W }, ON, false), { working: true, ready: false, dots: { ...dark, vibe: 'working' } });
  assert.deepEqual(reqStatus({ grill: R }, ON, false), { working: false, ready: true, dots: { ...dark, grill: 'ready' } });
  assert.deepEqual(reqStatus({ spec: W }, ON, false), { working: true, ready: false, dots: { ...dark, spec: 'working', auto: 'working' } });
  assert.deepEqual(reqStatus({ vibe: W, grill: R, spec: R }, ON, false), { working: true, ready: true, dots: { vibe: 'working', grill: 'ready', spec: 'ready', auto: 'ready' } });
  // 同一個 kind working 與 ready 都 true → ready
  assert.equal(reqStatus({ spec: { working: true, ready: true } }, ON, false).dots.spec, 'ready');
  // 沒有幽靈紅點：grill 插件已關
  const noGrill = reqStatus({ grill: R, vibe: W }, (g) => g !== 'grill.grill-btn', false);
  assert.deepEqual(noGrill, { working: true, ready: false, dots: { ...dark, vibe: 'working' } });
  // spec 關 → auto 也是 null
  const noSpec = reqStatus({ spec: R }, (g) => g !== 'spec.spec-btn', false);
  assert.deepEqual(noSpec, { working: false, ready: false, dots: dark });
  // byKind 缺 kind、或整個沒給：不拋錯
  assert.deepEqual(reqStatus({}, ON, false), { working: false, ready: false, dots: dark });
  assert.doesNotThrow(() => reqStatus(undefined, ON, false));
  // dots.auto 恆等於 dots.spec
  for (const st of [N, W, R, { working: true, ready: true }]) {
    const r = reqStatus({ spec: st }, ON, false);
    assert.equal(r.dots.auto, r.dots.spec);
  }
});

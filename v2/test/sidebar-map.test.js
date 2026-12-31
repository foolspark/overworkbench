// T-028 R10／R11、CC-92：側欄第二行與空白頁「接著上次的進度」的純邏輯特性測試（鎖現行輸出）
import * as WS from './web-src.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sideMetaParts, emptyRecent, waitChip, hasOpenIssue } from '../web/js/sidebar-map.js';

const ago = () => '3 分鐘前';
const noSep = (parts) => parts.filter((p) => p.kind !== 'sep');
const kinds = (parts) => noSep(parts).map((p) => p.kind);

test('CC-92 側欄第二行只放狀態訊號：時間・誰在等・本輪未更新・快取，不含下一步文字與最後一句話', () => {
  // ① 有 next、沒有 step、未歸檔：沒有 chip，也不出現下一步文字
  const a = sideMetaParts({ project: 'P', state: 'recent', activeAt: 1, handoff: { next: '下一步 X' }, preview: '最後一句' }, '快取剩 3 分', { ago, openIssue: true });
  assert.deepEqual(kinds(a), ['proj', 'time', 'cache']);
  assert.equal(a.map((p) => p.text).join(''), 'P・3 分鐘前快取剩 3 分');
  assert.deepEqual(kinds(sideMetaParts({ project: 'P', state: 'recent', handoff: { next: 'x' } }, '快取剩 3 分', { showProject: false, ago })), ['time', 'cache']);
  // ② 沒有 handoff、有 preview：不再顯示最後一句話
  assert.deepEqual(kinds(sideMetaParts({ state: 'recent', preview: '最後一句', mtimeMs: 1 }, null, { ago, openIssue: true })), ['time']);
  // ③ 已歸檔：沒有 cache
  const c = sideMetaParts({ project: 'P', state: 'archived', handoff: { next: 'x' } }, '快取剩 3 分', { ago, openIssue: true });
  assert.ok(!c.some((p) => p.kind === 'cache'));
  // ④ 負責人是 Claude → chip 緊接時間、快取排最後（側欄窄時只截快取）；下一步文字不出現
  const d = sideMetaParts({ state: 'recent', handoff: { next: '舊', step: { owner: 'claude', text: '回覆選項' } } }, '快取剩 3 分', { ago, openIssue: true });
  assert.deepEqual(kinds(d), ['time', 'wait', 'cache']);
  assert.deepEqual(d.find((p) => p.kind === 'wait'), { kind: 'wait', text: '等 Claude', cls: 'o-claude' });
  assert.ok(!d.some((p) => /回覆選項|舊/.test(p.text)));
  // 負責人是我：要回覆＝待回覆、開新對話＝可收尾，其餘不出 chip
  assert.equal(sideMetaParts({ state: 'recent', handoff: { next: 'x', step: { owner: 'me', text: 'x', ask: true } } }, null, { ago, openIssue: true }).find((p) => p.kind === 'wait').text, '待回覆');
  assert.deepEqual(kinds(sideMetaParts({ state: 'recent', handoff: { next: 'x', step: { owner: 'me', text: '自己 push' } } }, '快取剩 3 分', { ago, openIssue: true })), ['time', 'cache']);
  // ⑤ 本輪未更新警示接在 chip 之後、快取之前
  const e = sideMetaParts({ state: 'recent', handoff: { next: 'x', missedAt: '2026-12-15T01:00:00Z', step: { owner: 'claude', text: 'y' } } }, '快取剩 3 分', { ago, openIssue: true });
  assert.deepEqual(kinds(e), ['time', 'wait', 'missed', 'cache']);
  assert.equal(e.find((p) => p.kind === 'missed').text, '本輪未更新');
  // 不再有分隔符
  assert.ok(!e.some((p) => p.kind === 'sep'));
});

test('CC-92 狀態 chip：等 Claude／等外部照標；我＝待回覆或可收尾，其餘與未指定不標', () => {
  assert.deepEqual(waitChip({ owner: 'claude' }), { text: '等 Claude', cls: 'o-claude' });
  assert.deepEqual(waitChip({ owner: 'ext', ownerName: '設計' }), { text: '等外部：設計', cls: 'o-ext' });
  assert.deepEqual(waitChip({ owner: 'ext' }), { text: '等外部', cls: 'o-ext' });
  assert.deepEqual(waitChip({ owner: 'me', ask: true, text: '要把 VR 這段補進文件嗎？' }), { text: '待回覆', cls: 'ask' });
  assert.deepEqual(waitChip({ owner: 'me', text: '開新對話處理 CC-92（待辦清單按「交給 Claude」）' }), { text: '可收尾', cls: 'wrap' });
  assert.deepEqual(waitChip({ owner: 'me', ask: true, text: '開新對話前先回答：要嗎？' }), { text: '待回覆', cls: 'ask' }, '要回覆優先');
  assert.equal(waitChip({ owner: 'me', text: '自己 push 這幾筆 commit' }), null);
  assert.equal(waitChip({ owner: 'other', text: '開新對話' }), null);
  assert.equal(waitChip({ text: 'x' }), null);
  assert.equal(waitChip(null), null);
});

test('CC-92 只有對話動過的 issue 還有未結案的才出狀態 chip，其他都不標', () => {
  const items = [{ id: 'CC-1', status: 'done' }, { id: 'CC-2', status: 'wait' }, { id: 'CC-3', status: 'cancel' }, { id: 'CC-4', status: 'todo' }, { id: 'CC-5', status: 'doing' }];
  assert.equal(hasOpenIssue(['CC-2'], items), true);
  assert.equal(hasOpenIssue(['CC-1', 'CC-4'], items), true);
  assert.equal(hasOpenIssue(['CC-5'], items), true);
  assert.equal(hasOpenIssue(['CC-1', 'CC-3'], items), false, '全部結案');
  assert.equal(hasOpenIssue(['CC-9'], items), false, '清單裡找不到');
  assert.equal(hasOpenIssue([], items), false);
  assert.equal(hasOpenIssue(undefined, null), false);
  const conv = (step) => ({ state: 'recent', handoff: { next: 'x', step } });
  const chip = (step, openIssue) => sideMetaParts(conv(step), null, { ago, openIssue }).find((p) => p.kind === 'wait')?.text ?? null;
  for (const step of [{ owner: 'me', ask: true, text: '要嗎？' }, { owner: 'me', text: '開新對話處理 CC-1' }, { owner: 'claude' }, { owner: 'ext' }]) assert.equal(chip(step, false), null);
  assert.equal(chip({ owner: 'me', ask: true, text: '要嗎？' }, true), '待回覆');
  assert.equal(chip({ owner: 'me', ask: true }, undefined), null, '預設不標');
  // 本輪未更新是另一件事，不受 issue 狀態影響
  assert.ok(sideMetaParts({ state: 'recent', handoff: { next: 'x', missedAt: 't' } }, null, { ago }).some((p) => p.kind === 'missed'));
});

const mk = (i, next) => ({ id: 'c' + i, title: 'T' + i, project: 'P' + i, state: 'recent', activeAt: i, handoff: next === null ? null : { next: next ?? '下一步' + i } });

test('AC11.3 空白頁接著上次的進度：最多 5 筆、順序不變、仍顯示專案・時間・下一步', () => {
  const long = '很長的下一步'.repeat(20);
  const convs = [mk(1), mk(2, long), mk(3), mk(4), mk(5), mk(6), mk(7)];
  const r = emptyRecent(convs, ago);
  assert.deepEqual(r.map((x) => x.conv.id), ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.equal(r[1].next, long);
  assert.equal(r[0].project, 'P1');
  assert.equal(r[0].time, '3 分鐘前');
});

test('AC11.2 空白頁接著上次的進度：有接續的對話不足 5 筆時只列實際筆數', () => {
  const convs = [mk(1), mk(2, null), mk(3), mk(4, null), mk(5), mk(6, null), mk(7, null)];
  const r = emptyRecent(convs, ago);
  assert.deepEqual(r.map((x) => x.conv.id), ['c1', 'c3', 'c5']);
  assert.deepEqual(r.map((x) => x.next), ['下一步1', '下一步3', '下一步5']);
  // 已歸檔的不列
  assert.equal(emptyRecent([{ ...mk(1), state: 'archived' }], ago).length, 0);
});

// T-028 S7b：畫面接線（畫面本身由 docs/specs/T-028_evidence/S7b-shots.json 的截圖驗）
import fs from 'node:fs';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('AC10.2 側欄整列 title 只把 handoff.raw 那段換成 handoffTip，其餘組成不變；分頁 title 不變', () => {
  const src = read('../web/js/ui/sidebar.js');
  assert.match(src, /import \{ handoffTip \} from '\.\.\/handoff-map\.js';/);
  assert.match(src, /title: \[c\.title, c\.projectCwd, when, handoffTip\(c\.handoff, new Date\(\)\), blocked && resumeBlockedText\(S\.agents, c\)\]\.filter\(Boolean\)\.join\('\\n'\)/);
  assert.doesNotMatch(src, /c\.handoff\?\.raw/);
  assert.match(WS.js('js/tabs.js'), /接續：/);
});

test('CC-92 側欄第二行渲染 wait／missed、不渲染 span.next；空白頁仍是 span.next 且只截它', () => {
  const src = read('../web/js/ui/sidebar.js');
  assert.match(src, /h\('span\.ichip\.wait'/);
  assert.match(src, /h\('span\.missed'/);
  assert.doesNotMatch(src, /span\.next/);
  // 空白頁清單在 T-041 S3 從 app.js 的 renderEmpty 搬到 ui/home.js（依據 T-041（D3 解凍））
  assert.match(read('../web/js/ui/home.js'), /h\('span\.next', r\.next\)/);
  const css = WS.css();
  assert.match(css, /\.conv \.m \{[^}]*display: flex/);
  assert.match(css, /\.conv \.m \.cache \{[^}]*min-width: 0[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.conv \.m \.missed \{[^}]*flex: none[^}]*color: var\(--warn\)/);
  assert.match(css, /\.ichip \{[^}]*flex: 0 0 auto/);
  assert.match(css, /\.conv \.m \.next \{[^}]*min-width: 0[^}]*text-overflow: ellipsis/);
});

// T-031 S9：盤點面板 UI 與兩處入口（原始碼斷言；畫面本身由 docs/specs/T-031_evidence/S9-shots.json 的截圖驗）
import * as WS from './web-src.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { noFile } from './history-skip.js';
import { NAMES } from '../../tools/icons.mjs';
import { LAZY_PANELS } from '../web/js/lazy-map.js';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const EMOJI = /\p{Extended_Pictographic}/u;

test('AC1.1 盤點兩處入口宣告在 handoff manifest 並以 plug.on 判斷、經 lazy 載入', () => {
  const m = JSON.parse(read('../../features/handoff/plugin.json'));
  for (const id of ['issues-btn', 'more-issues', 'more-fullnew', 'triage-btn', 'triage-menu']) assert.ok(m.contributes.menu.includes(id), id);
  const iss = read('../web/js/ui/issues.js');
  const draw = iss.slice(iss.indexOf('function draw()'), iss.indexOf('\n  }\n', iss.indexOf('function draw()')));
  assert.match(draw, /plug\.on\('handoff\.triage-btn', 'claude'\) && h\('button'/);
  assert.match(draw, /lazyCall\('triage', 'openTriage'/);
  const sb = read('../web/js/ui/sidebar.js');
  // T-041 D10：盤點入口改導向右欄任務頁（openTaskTab），盤點圖層仍由任務頁的按鈕開啟
  assert.match(sb, /plug\.on\('handoff\.triage-menu', 'claude'\) && cwd && \{[^}]*openTaskTab\(cwd\)/);
  // CC-113：專案標題列的常駐圖示（滑過才出現，與「＋」同一排），跟待辦標題列共用 triage-btn 開關
  assert.match(sb, /plug\.on\('handoff\.triage-btn', 'claude'\) && h\('button\.icon\.gact'[^\n]*e\.stopPropagation\(\); openTaskTab\(cwd\)[^\n]*icon\('scan-search'\)/);
  assert.match(sb, /label: '在這裡開 Terminal'/);
  assert.match(sb, /'取消釘選專案' : '釘選專案（排到最上面）'/);
  assert.match(sb, /label: `全部歸檔（/);
  assert.equal(LAZY_PANELS.triage, './ui/triage.js');
  for (const [f, s] of [['issues', iss], ['sidebar', sb], ['lazy', read('../web/js/lazy.js')]]) assert.doesNotMatch(s, /from '\.\/(ui\/)?triage\.js'|import\('\.\/(ui\/)?triage\.js'\)/, `${f} 沒有直接載入 ui/triage.js`);
});

test('AC14.2 原型：兩處入口開同一面板、五區版面、AI 等待自動更新與失敗重試', () => {
  const src = read('../web/js/ui/triage.js');
  assert.match(src, /export function openTriage\(dir\)/);
  assert.match(src, /openLayer\(/);
  // 五區順序：時間戳＋重新盤點 → 對話表 → 建議順序 → 不一致 → 與上次比較
  const order = ['tri-head', 'tri-convs', 'tri-order', 'tri-mis', 'tri-cmp'].map((k) => src.indexOf(`'div.${k}'`));
  assert.ok(order.every((i) => i > 0), `五區都在：${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, '五區由上到下');
  assert.match(src, /'重新盤點'/);
  assert.match(src, /'重試 AI'/);
  assert.match(src, /rowsOf\(/);
  assert.match(src, /api\.post\('\/api\/issues\/triage\/retry'/);
  assert.match(src, /bus\.on\('ws:job'/); // 有 jobs 廣播就訂閱
  assert.match(src, /setTimeout\([^)]*3000\)/); // 沒有就每 3 秒輪詢
  assert.match(src, /compare && /); // compare 為 null 不顯示
  assert.doesNotMatch(src, EMOJI);
  for (const m of src.matchAll(/(?:icon|withIcon)\('([a-z0-9-]+)'/g)) assert.ok(NAMES.includes(m[1]), `圖示 ${m[1]} 在 NAMES`);
  const css = WS.css();
  assert.match(css, /\.tri-head \{/);
});

test('AC15.3 原型：開著分頁的合成一個確認框並標狀態、交給 Claude 修正沿用 sendToDir', () => {
  const src = read('../web/js/ui/triage.js');
  const iss = read('../web/js/ui/issues.js');
  // 批次歸檔：掛在對話區，走 runArchiveBatch，打現有歸檔 API，歸檔後重抓側欄清單
  const convs = src.slice(src.indexOf("'div.tri-convs'"), src.indexOf("'div.tri-order'"));
  assert.match(convs, /archiveBtn|歸檔勾選的對話/);
  assert.match(src, /runArchiveBatch\(/);
  assert.match(src, /api\.post\(`\/api\/conversations\/\$\{id\}\/\$\{op\}`/);
  assert.match(src, /runChecked\('archive'\)/);
  assert.match(src, /loadConvs\(true\)/);
  // 確認框：一個 ask，列名稱＋狀態＋勾選框，busy 有醒目提示
  assert.equal((src.match(/ask\(/g) || []).length, 1, '只有一個確認框');
  assert.match(src, /confirmOpen/);
  assert.match(src, /tri-busy/);
  assert.match(src, /停掉仍在跑的 claude/);
  assert.match(src, /type: 'checkbox'/);
  // 結果：成功、跳過、失敗
  assert.match(src, /成功 \$\{[^}]+\}[^`]*跳過 \$\{[^}]+\}[^`]*失敗 \$\{/);
  // 交給 Claude 修正：fixPrompt 為 null 不畫；同一支 sendToDir
  assert.match(src, /fixPrompt\(m\)/);
  assert.match(src, /sendToDir\(/);
  assert.match(src, /交給 Claude 修正/);
  assert.match(iss, /export async function sendToDir\(/);
  assert.match(iss, /return sendToDir\(dir, it, draft, `交給 Claude：\$\{it\.id\}`\)/); // handToClaude 不變
  assert.doesNotMatch(src, EMOJI);
  for (const m of src.matchAll(/(?:icon|withIcon)\('([a-z0-9-]+)'/g)) assert.ok(NAMES.includes(m[1]), `圖示 ${m[1]} 在 NAMES`);
});

test('CC-112 刪除勾選的對話：同歸檔流程、打刪除 API（回收區）、先確認、成功列拿掉', () => {
  const src = read('../web/js/ui/triage.js');
  const convs = src.slice(src.indexOf("'div.tri-convs'"), src.indexOf("'div.tri-order'"));
  assert.match(convs, /runChecked\('delete'\)[^\n]*'刪除勾選的對話'/);
  assert.match(src, /const VERB = \{ archive: '歸檔', delete: '刪除' \}/);
  // 刪除前照側欄規則確認（設定 confirmDelete），說明送進回收區
  assert.match(src, /op === 'delete' && S\.settings\.confirmDelete && !\(await confirmBox\([^\n]*deleteHint\(S\.platform\)/);
  assert.match(read('../web/js/ui/sidebar.js'), /export function deleteHint\(platform\)/);
  // 開著分頁的確認框與結果列表共用歸檔的那一份
  assert.match(src, /confirmOpen: \(open\) => confirmOpen\(open, op\)/);
  assert.match(src, /for \(const id of out\.ok\) \{ st\.checked\.delete\(id\); st\.gone\.add\(id\); \}/);
  // 伺服器的刪除路由只呼叫 conv.remove（送進系統回收區）
  assert.match(read('../server/routes/conversations.js'), /delete: conv\.remove/);
});

test('AC1.1 建議順序表格與舊結果退路原型截圖（S5-gen.mjs → S5-order.png、S5-legacy.png）', { skip: noFile('docs/specs/T-032_evidence/S5-gen.mjs') }, async () => {
  const ev = '../../docs/specs/T-032_evidence/';
  const gen = read(ev + 'S5-gen.mjs');
  for (const k of ['S5-order', 'S5-legacy', 'S5-prep.mjs']) assert.ok(gen.includes(k), k);
  const prep = read(ev + 'S5-prep.mjs');
  for (const k of ['DEMO-09 多語譯名', 'DEMO-12 上架前補三項', "inferred: true", '先做這個']) assert.ok(prep.includes(k), k);
  // 工具只輸出 jpg；兩張證據圖都要在，且 ≤ 2 MB
  for (const n of ['S5-order', 'S5-legacy']) {
    const st = fs.statSync(new URL(ev + n + '.jpg', import.meta.url));
    assert.ok(st.size > 1000 && st.size <= 2 * 1024 * 1024, `${n} 大小 ${st.size}`);
  }
});

test('AC1.2 建議順序區改用 tri-tbl 表格並呼叫 orderRows／orderCells', () => {
  const src = read('../web/js/ui/triage.js');
  const seg = src.slice(src.indexOf("'div.tri-order'"), src.indexOf("'div.tri-mis'"));
  assert.ok(seg.includes('table.tri-tbl'));
  for (const t of ['順序', '編號', '項目', '目前狀態', '下一步', '擋住關係']) assert.ok(seg.includes(`'${t}'`), t);
  assert.match(seg, /orderRows\(/);
  assert.match(seg, /orderTr\(/);
  assert.match(src, /function orderTr\([^)]*\) \{\s+const c = orderCells\(row\)/);
  assert.ok(!seg.includes("h('ol'"));
  const idx = ['tri-head', 'tri-convs', 'tri-order', 'tri-mis', 'tri-cmp'].map((k) => src.indexOf(k));
  assert.ok(idx.every((i) => i > 0));
  assert.deepEqual([...idx].sort((a, b) => a - b), idx);
});

test('AC7.1 驗收路線表格與舊結果提示原型截圖（S6-gen.mjs → S6-route.png、S6-legacy.png）', { skip: noFile('docs/specs/T-032_evidence/S6-gen.mjs') }, async () => {
  const ev = '../../docs/specs/T-032_evidence/';
  const gen = read(ev + 'S6-gen.mjs');
  for (const k of ['S6-route', 'S6-legacy', 'S6-prep.mjs']) assert.ok(gen.includes(k), k);
  const prep = read(ev + 'S6-prep.mjs');
  for (const k of ['重開 App 觸發功能', '跑一張 spec', 'DEMO-07', "action: '其他'"]) assert.ok(prep.includes(k), k);
  // 工具只輸出 jpg；兩張證據圖都要在，且 ≤ 2 MB
  for (const n of ['S6-route', 'S6-legacy']) {
    const st = fs.statSync(new URL(ev + n + '.jpg', import.meta.url));
    assert.ok(st.size > 1000 && st.size <= 2 * 1024 * 1024, `${n} 大小 ${st.size}`);
  }
});

test('驗收路線併進建議順序：每列驗收子列、交給 Claude 按鈕被擋住時 disabled、不再有驗收路線區', () => {
  const src = read('../web/js/ui/triage.js');
  assert.ok(!src.includes("'div.tri-route'") && !src.includes('routeCells('), '驗收路線區已移除');
  assert.ok(src.includes("h('h4', '建議順序與驗收方案')"));
  const fn = src.slice(src.indexOf('function orderTr('), src.indexOf('const conv2title'));
  assert.match(fn, /blockOf\(row, order, open\)/);
  assert.match(fn, /handPrompt\(row\.item\)/);
  assert.match(fn, /accOf\(row\.item\)/);
  assert.match(fn, /disabled: b\.blocked, title: b\.blocked \? b\.why/);
  assert.match(fn, /sendToDir\(dir, \{ id: row\.item\.issueIds\[0\] \}, fix, /);
  assert.match(fn, /h\('tr\.tri-acc'/);
  assert.match(fn, /'交給 Claude'/);
  assert.match(fn, /if \(!acc\) return \[main\]/); // 舊結果沒有驗收方案就不出子列
  assert.equal(src.split('ask(').length - 1, 1, '全檔 ask( 仍只有一個');
  const css = WS.css();
  assert.ok(css.includes('.tri-convs, .tri-order, .tri-mis, .tri-cmp {'));
  assert.ok(css.includes('.tri-tbl tr.tri-acc td {'));
});

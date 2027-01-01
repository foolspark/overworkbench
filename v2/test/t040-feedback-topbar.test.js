// 頂列移除 #fb-btn（T-040 S9，R6）：ENTRIES、hash、行數常數、at 行號同批同步；feedback 升 1.2.0；回報入口剩三個（D16）。純讀檔，不起 server。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as WS from './web-src.js';
import * as reg from '../web/js/action-registry-map.js';
import { readManifests, manifestHash } from './plugin-lock.js';
import { loadDecls } from '../../tools/features.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const json = (rel) => JSON.parse(read(rel));
const BASE = 'a2bd9bc';
const baseHas = () => { try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: ROOT, stdio: 'ignore' }); return true; } catch { return false; } };
const atBase = (rel) => execFileSync('git', ['show', `${BASE}:${rel}`], { cwd: ROOT, encoding: 'utf8' }).replace(/\r\n/g, '\n');

test('AC6.1 頂列移除 fb-btn 並同步 ENTRIES、hash、行數與 at 行號', () => {
  const html = read('v2/web/index.html');
  const app = read('v2/web/js/app.js');
  assert.ok(!html.includes('id="fb-btn"'), 'index.html 不含 id="fb-btn"');
  // 失敗檢查點：只刪 HTML、沒刪 app.js 兩行 → 開機會拋 TypeError
  assert.ok(!app.includes("'#fb-btn'"), "app.js 不含 '#fb-btn'");
  assert.ok(!reg.entriesFor('topbar').includes('fb-btn'), 'ENTRIES.topbar 不含 fb-btn');
  assert.deepEqual(json('v2/test/fixtures/t038/plugin-commands.snap.json').entries.topbar, reg.entriesFor('topbar'), 't038 快照同步');
  for (const f of ['v2/test/t011-entries.snap.json', 'v2/test/t011-entries.after.json']) assert.ok(!json(f).topbar.includes('#fb-btn'), `${f} 拿掉 #fb-btn`);
  // 行數常數＝S2 值 72 減 1，兩支測試註明依據；71 → 69：依據 T-042（S4），頂列三顆需求鈕收成一顆 #req-btn
  assert.equal(html.split('\n').length - 1, 69);
  for (const f of ['v2/test/action-registry.test.js', 'v2/test/tooltip-keys.test.js']) {
    const t = read(f);
    assert.ok(t.includes('依據 T-040 S9'), `${f} 註明依據 T-040 S9`);
    assert.ok(/\b71\b/.test(t), `${f} 行數常數 71`);
  }
  const ar = read('v2/test/action-registry.test.js');
  assert.ok(!ar.includes("applyPlugins: '4686d972b3dee318'"), 'applyPlugins hash 已更新');
  // keys.js MAP 不變（D3）；renderEmpty hash 6a9f0f62082fc29e → 2b30cb9bc8e7906b：依據 T-041（D3 解凍），與 action-registry.test.js 同一串
  // 2b30cb9bc8e7906b → a3869ea436a833e3：依據 T-042（S5），空白頁兩顆收成一個需求入口；與 action-registry、home-ui 同一串
  assert.ok(ar.includes("renderEmpty: 'a3869ea436a833e3'"), 'renderEmpty hash 與 action-registry 一致');
  assert.ok(ar.includes("'keys.js MAP 8 筆字面量'"));
  // 邊界：vibe／grill／spec 三顆仍在 → 依據 T-042（S4）反轉：三顆不在、需求鈕在
  for (const b of ['vibe-btn', 'grill-btn', 'spec-btn']) assert.ok(!html.includes(`id="${b}"`), b);
  assert.ok(html.includes('id="req-btn"'), 'req-btn');
  // at 行號：指向 index.html 的入口，第 N 行都含該 id；原 fb-btn 那一行（41）之後的比基準少 1
  const lines = html.split('\n');
  const decls = loadDecls();
  const ats = decls.flatMap((d) => (d.entry || []).filter((e) => /^v2\/web\/index\.html:\d+$/.test(e.at || '')).map((e) => ({ d, e })));
  assert.ok(ats.length >= 8);
  for (const { d, e } of ats) {
    const id = (e.what.match(/#([\w-]+)/) || e.what.match(/\b([a-z]+(?:-[a-z]+)*-btn|convlist|inspector)\b/))[1];
    assert.ok(lines[Number(e.at.split(':')[1]) - 1].includes(`id="${id}"`), `${d.id}：${e.at} 含 id="${id}"`);
  }
  // 邊界：feedback 入口改指設定 → 關於，不再指 index.html
  const fb = decls.find((d) => d.id === 'feedback');
  assert.ok(!fb.entry.some((e) => /index\.html/.test(e.at || '')), 'feedback 不再指 index.html');
  const about = fb.entry.find((e) => /settings\.js:\d+$/.test(e.at || ''));
  assert.ok(about && /關於/.test(about.what), 'feedback 入口指設定 → 關於');
  assert.ok(read('v2/web/js/ui/settings.js').split('\n')[Number(about.at.split(':')[1]) - 1].includes("plug.on('feedback.about-feedback')"));
});

test('AC6.2 feedback 插件升 1.2.0 並重算鎖檔', (t) => {
  const m = json('features/feedback/plugin.json');
  assert.equal(m.version, '1.2.0');
  assert.ok(!JSON.stringify(m.contributes).includes('fb-btn'), 'contributes 不含 fb-btn');
  assert.ok(m.contributes.menu.includes('more-feedback') && m.contributes.settings.includes('about-feedback'));
  assert.ok(m.contributes.command.includes('feedback'), 'Ctrl+K 指令仍宣告');
  assert.ok(!m.features.join('').includes('頂列'), 'features 文案不再提頂列');
  assert.match(read('features/feedback/CHANGELOG.md'), /## App 端\n\n### 1\.2\.0 — /, 'CHANGELOG 最新一段是 1.2.0');
  const lock = json('v2/plugins/manifest-lock.json');
  assert.deepEqual(lock.feedback, { version: '1.2.0', hash: manifestHash(m) }, '鎖檔 hash＝manifestHash');
  // t011 基準快照：feedback 的 contributes.menu 只剩 more-feedback
  const snap = read('v2/test/t011-baseline.snap.json');
  assert.ok(!snap.includes('"fb-btn"'), 't011-baseline 已重錄');
  // 邊界：其他插件版號與基準相同，package.json 仍 0.19.3
  assert.equal(json('package.json').version, '0.19.3');
  if (!baseHas()) { t.diagnostic(`沒有基準 ${BASE}，略過版號比對`); return; }
  // 依據 T-042（S7，D17）：vibe、grill、spec 的 features 文案改成「需求」入口而升版，版號須大於基準且鎖檔 hash 相符；其餘 8 包版號不變
  const BUMP = ['feedback', 'vibe', 'grill', 'spec'];
  const gt = (a, b) => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  for (const [id, mm] of Object.entries(readManifests())) {
    if (id === 'feedback') continue;
    const bv = JSON.parse(atBase(`features/${id}/plugin.json`)).version;
    if (BUMP.includes(id)) {
      assert.ok(gt(mm.version, bv), `${id} 版號大於基準 ${bv}`);
      assert.deepEqual(lock[id], { version: mm.version, hash: manifestHash(mm) }, `${id} 鎖檔 hash 相符`);
    } else assert.equal(mm.version, bv, `${id} 版號不變`);
  }
});

test('AC6.3 意見回報保留三個入口且提示改指設定關於', () => {
  const app = read('v2/web/js/app.js');
  assert.ok(read('v2/web/js/ui/settings.js').includes("plug.on('feedback.about-feedback')"), '設定 → 關於');
  assert.ok(app.includes("pc('feedback.feedback', () => openFeedback())"), 'Ctrl+K');
  assert.ok(app.includes("plug.on('feedback.more-feedback') && { icon: 'bug', label: '回報問題／提供意見', fn: () => openFeedback(), track: 'feedback.open' }"), '手機更多');
  // 依據 T-042（S5）：更多選單的 more-vibe／more-spec 兩項收成一項「需求」（reqMenu(…,'more')）
  assert.ok(!app.includes("plug.bg('vibe.more-vibe')") && !app.includes("plug.bg('spec.more-spec')"), '更多選單沒有舊兩項');
  assert.ok(app.includes("reqVisible(plug.bg, 'more') && { icon: 'sparkles', label: '需求'"), '更多選單有一項需求');
  const fb = read('v2/web/js/ui/feedback.js');
  assert.ok(!fb.includes('頂列'), 'feedback.js 提示不含「頂列」');
  assert.ok(fb.includes('設定 → 關於'), '提示改指設定 → 關於');
  const css = WS.css();
  assert.ok(!css.includes('#fb-btn'), '串接後的 CSS 不含 #fb-btn');
  // 邊界：手機頂列隱藏規則的其他選擇器不變；依據 T-042（S5）：#vibe-btn, #spec-btn 換成 #req-btn
  assert.ok(css.includes('\n  #req-btn, #model-sel { display: none; }'), '手機隱藏規則：#req-btn、#model-sel');});

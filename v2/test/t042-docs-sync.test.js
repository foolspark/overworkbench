// node --test v2/test/t042-docs-sync.test.js — T-042 S7：三包 features 文案升版（AC9.2）、README／docs／註解描述需求入口（AC9.3）。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { manifestHash } from './plugin-lock.js';
import { PLUGIN_COMMANDS } from '../web/js/action-registry-map.js';
import { LAYERS } from '../../tools/test-layers.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const json = (rel) => JSON.parse(read(rel));
const NEW = { vibe: '1.2.0', grill: '1.3.0', spec: '1.10.0' };
// 基準（派工當下）的 contributes.menu，T-042 不動
const MENU = { vibe: ['vibe-btn', 'empty-vibe', 'more-vibe'], grill: ['grill-btn', 'vibe-to-grill'], spec: ['spec-btn', 'empty-spec', 'more-spec', 'vibe-to-spec', 'grill-to-spec'] };
const OTHERS = { devflow: '1.1.0', feedback: '1.2.0', handoff: '1.6.0', knowledge: '1.1.0', notes: '1.3.0', quota: '0.3.0', remote: '0.2.0', tabcolor: '1.1.0', themes: '1.1.0' };

test('AC9.2 三包 features 文案改需求入口並升版、鎖檔與 CHANGELOG 一致', () => {
  const lock = json('v2/plugins/manifest-lock.json');
  for (const [id, v] of Object.entries(NEW)) {
    const m = json(`features/${id}/plugin.json`);
    assert.equal(m.version, v, `${id} 版號`);
    const f = m.features.join('\n');
    assert.ok(!/頂列[^\n]*按鈕|頂列問號/.test(f), `${id} features 不再寫頂列按鈕／頂列問號`);
    assert.ok(f.includes('「需求」'), `${id} features 描述「需求」入口`);
    assert.deepEqual(m.contributes.menu, MENU[id], `${id} contributes.menu 不變`);
    assert.deepEqual(lock[id], { version: v, hash: manifestHash(m) }, `${id} 鎖檔`);
    assert.match(read(`features/${id}/CHANGELOG.md`), new RegExp(`## App 端\\n\\n### ${v.replace(/\./g, '\\.')} — `), `${id} CHANGELOG 最上段`);
  }
  assert.equal(json('package.json').version, '0.19.3', 'package.json 版號不變');
  // 邊界：其他 9 包版號與基準相同
  for (const [id, v] of Object.entries(OTHERS)) assert.equal(json(`features/${id}/plugin.json`).version, v, `${id} 版號不變`);
});

test('AC9.3 README 插件表改「需求 ▾」選單與四個深度，保留關鍵字並分開寫兩種全自動', () => {
  const r = read('README.md');
  const sec = r.slice(r.indexOf('### 插件'), r.indexOf('### 遠端存取'));
  assert.ok(sec.includes('需求 ▾'), '插件表提到「需求 ▾」選單');
  for (const d of ['快速簡報', '問答釐清', '完整規格', '規格＋全自動開發']) assert.ok(sec.includes(d), `四個深度之一：${d}`);
  for (const k of ['需求問答', '需求規格', '全自動開發', '報告']) assert.ok(sec.includes(k), `保留關鍵字 ${k}`);
  assert.ok(sec.includes('mode=auto') && sec.includes('「全自動開發 →」'), '分開寫 mode=auto 與結果頁「全自動開發 →」');
  assert.ok(!/頂列(需求簡報|Spec|問號)/.test(sec), '不再寫三顆獨立頂列鈕');
  const line = r.split('\n').find((l) => l.includes('~/.claude/cc-client/spec/'));
  assert.ok(line.includes('需求規格') && !line.includes('需求 → Spec'), ':136 改成「需求規格」');
});

test('AC9.3 plugins.md、brief.md、mobile.css 註解、action-registry-map 檔頭描述需求入口', () => {
  assert.ok(!read('docs/AI/plugins.md').includes('頂列問號'), 'plugins.md 不含「頂列問號」');
  const brief = read('docs/AI/brief.md').split('\n')[2];
  assert.ok(brief.includes('「需求」'), 'brief.md 寫明入口收進「需求」');
  const css = read('v2/web/css/mobile.css');
  assert.ok(css.includes('需求、模型收進「更多」'), 'mobile.css 註解寫需求、模型收進「更多」');
  assert.ok(!css.includes('需求／回報／模型收進'), 'mobile.css 註解不再寫回報');
  assert.match(css, /#req-btn, #model-sel \{ display: none; \}/, '實際規則隱藏 req-btn 與 model-sel');
  const head = read('v2/web/js/action-registry-map.js').split('\n').slice(0, 5).join('\n');
  assert.ok(!head.includes('本期仍各自手寫'), '檔頭不再寫本期仍各自手寫');
  assert.ok(head.includes('req-map'), '檔頭寫需求入口由 req-map 產生');
});

// T-042 S8：自檢入口改點需求鈕（electron 自檢、boot-probe、selftest.md 不在 npm test 內，這裡只做原始碼斷言；實跑證據見 docs/specs/T-042_evidence/S8_shot/）
test('AC7.1 自檢與 boot-probe 改點需求鈕、依 label 部分選深度項', () => {
  const OLD = /#vibe-btn|#grill-btn|#spec-btn/;
  const main = read('electron/main.js');
  const probe = read('v2/test/boot-probe.js');
  const doc = read('docs/AI/selftest.md');
  for (const [n, s] of [['electron/main.js', main], ['boot-probe.js', probe], ['selftest.md', doc]]) {
    assert.ok(!OLD.test(s), `${n} 不再含舊三個 id`);
    assert.ok(s.includes('#req-btn'), `${n} 點 #req-btn`);
    assert.ok(s.includes('.msub') && s.includes('.mdot'), `${n} 取 label 部分時扣掉 .msub、.mdot`);
    assert.ok(!/\.menu[^\n]*\.textContent\s*===\s*['"`]/.test(s), `${n} 不用整列 textContent 等於 label`);
  }
  const shotLine = main.split('\n').find((l) => l.includes("shot('vibe'"));
  assert.ok(shotLine && shotLine.includes('快速簡報'), 'main.js 自檢選「快速簡報」');
  assert.ok(probe.includes('完整規格') && doc.includes('完整規格'), 'boot-probe 與 selftest.md 選「完整規格」');
  assert.ok(probe.includes('找不到需求鈕') && probe.includes('找不到完整規格項'), 'boot-probe 缺元素時印出明確訊息');
  assert.ok(!/out\.specBtn\s*=\s*!!sb/.test(probe), '不再用按鈕存在與否靜默略過 spec 驗證');
  // 缺元素 → 非 0 結束：main.js 讀 probe.fatal 後 app.exit(1)
  assert.ok(/probe\.fatal/.test(main) && /app\.exit\(1\)/.test(main), 'main.js 遇 probe.fatal 以非 0 結束');
});

// ---- T-042 S9：守門（AC7.2、AC8.1、AC10.1、AC10.2、AC12.1）。純讀檔與 git show，不起 server ----
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const gitShow = (rev, rel) => { try { return execFileSync('git', ['show', `${rev}:${rel}`], { cwd: ROOT, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const walk = (d, exts) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => { const p = `${d}/${e.name}`; return e.isDirectory() ? walk(p, exts) : exts.some((x) => e.name.endsWith(x)) ? [p] : []; });
const OLD_SEL = [/#(vibe|grill|spec)-btn/, /id="(vibe|grill|spec)-btn"/];
const oldSelHits = (text) => OLD_SEL.some((re) => re.test(text));

test('AC7.2 舊三選取器零殘留、各深度入口不斷、Ctrl+K 三條與 MAP 8 筆不變', () => {
  // 掃描範圍：v2/web（js、css、html）、electron/main.js、boot-probe.js、docs/AI/*.md、README.md（features/*/CHANGELOG.md 與 docs/specs 不掃）
  const files = [...walk('v2/web', ['.js', '.css', '.html']), 'electron/main.js', 'v2/test/boot-probe.js', ...walk('docs/AI', ['.md']), 'README.md'];
  assert.ok(files.length > 30, '掃描範圍有檔');
  assert.deepEqual(files.filter((f) => oldSelHits(read(f))), [], '沒有檔含 #vibe-btn／#grill-btn／#spec-btn 或 id="…-btn"');
  // 失敗檢查點：CSS 留著 #grill-btn.ready 要被抓到；'vibe.vibe-btn' 這類閘控 key 不算
  assert.ok(oldSelHits('#grill-btn.ready { x: 1 }') && oldSelHits('<button id="spec-btn">') && !oldSelHits("plug.on('vibe.vibe-btn')") && !oldSelHits("'spec.spec-btn'"));
  // 各深度各有需求選單與 Ctrl+K 兩種呼叫點
  const app = read('v2/web/js/app.js');
  const reqMenu = app.slice(app.indexOf('function reqMenu('), app.indexOf('// 需求鈕的狀態'));
  assert.ok(reqMenu.length > 100 && reqMenu.includes('open[it.open]'), '需求選單經 open[it.open] 呼叫');
  const reqMap = read('v2/web/js/req-map.js');
  for (const fn of ['openVibe', 'openGrillRuns', 'openSpec']) {
    assert.ok(reqMap.includes(`open: '${fn}'`), `${fn} 有需求選單項`);
    assert.ok(reqMenu.includes(fn), `${fn} 在 reqMenu 的 open 表`);
    assert.match(app, new RegExp(`pc\\('[a-z]+\\.[a-z]+', \\(\\) => ${fn}\\(\\)\\)`), `${fn} 有 Ctrl+K 呼叫點`);
  }
  // Ctrl+K 三條指令（名稱、run、track、順序）不變；整份 PLUGIN_COMMANDS 與 t038 快照相同
  assert.deepEqual(PLUGIN_COMMANDS.filter((c) => /^(vibe|spec|grill)\./.test(c.run)).map((c) => [c.name.split('（')[0], c.run, c.track]),
    [['需求簡報', 'vibe.vibe', 'vibe.open'], ['需求規格', 'spec.spec', 'spec.open'], ['需求問答', 'grill.grill', 'grill.open']]);
  assert.deepEqual(PLUGIN_COMMANDS, json('v2/test/fixtures/t038/plugin-commands.snap.json').pluginCommands, 'PLUGIN_COMMANDS 與 t038 快照相同');
  // keys.js MAP 仍是 8 筆
  const keys = read('v2/web/js/keys.js');
  assert.equal(/const MAP = \[\n([\s\S]*?)\n\];/.exec(keys)[1].split('\n').filter((l) => /^\s*\{ k: '/.test(l)).length, 8, 'keys.js MAP 8 筆');
});

// 基準 a2bd9bc 的 index.html id 集合（寫死，含 fb-btn 與舊三顆）；T-042 後＝減去 fb、vibe、grill、spec，再加 req-btn
const BASE_A2 = ['actionbar', 'center', 'convlist', 'empty', 'fb-btn', 'grill-btn', 'insp-toggle', 'inspector', 'issues-btn', 'jobs', 'kb-btn', 'layers', 'm-scrim', 'main', 'model-sel', 'more-btn', 'new-btn', 'palette-btn', 'pc-btn', 'pc-row', 'settings-btn', 'side-toggle', 'sidebar', 'softkeys', 'spec-btn', 'tabs', 'terms', 'toasts', 'top', 'usage', 'vibe-btn'];
const idsOf = (html) => [...new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))].sort();
// 從 settings.js 原始碼取 normalizeSettings 回傳物件的頂層鍵（含 ...(typeof s.xxx 的條件鍵）
const settingKeys = (src) => {
  const body = src.slice(src.indexOf('export function normalizeSettings'));
  const ret = body.slice(body.indexOf('return {'), body.indexOf('\n  };'));
  return [...new Set([...ret.matchAll(/^    (\w+):/gm)].map((m) => m[1]).concat([...ret.matchAll(/typeof s\.(\w+)/g)].map((m) => m[1])))].sort();
};
const sectionOf = (md, title) => { const m = md.match(new RegExp('^## ' + title + '[^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))', 'm')); return m ? m[1] : ''; };
const SPEC_REL = () => (exists('docs/specs') ? fs.readdirSync(path.join(ROOT, 'docs/specs')).filter((f) => /^T-042_.*\.md$/.test(f) && !/_(回顧|PR|報告|最終報告)\.md$/.test(f)) : []);
const noDoSection = (md) => sectionOf(md, '不做什麼');
const noShellOk = (sec) => ['移除舊殼', '切換開關', '不適用'].every((k) => sec.includes(k));

test('AC8.1 不做段寫明移除舊殼與開關不適用、無新殼 id、settings 預設無新增鍵', (t) => {
  // 判斷式自測（失敗檢查點）：缺「不適用」要被抓到
  assert.ok(noShellOk('移除舊殼、切換開關 — 不適用') && !noShellOk('移除舊殼、切換開關'));
  const f = SPEC_REL();
  if (f.length) assert.ok(noShellOk(noDoSection(read(`docs/specs/${f[0]}`))), 'spec 不做段含「移除舊殼」「切換開關」「不適用」');
  else t.diagnostic('docs/specs 只在本機：略過不做段斷言（id 集合與設定鍵照跑）');
  // index.html id 集合＝a2bd9bc 減 fb、vibe、grill、spec 再加 req-btn
  const want = [...BASE_A2.filter((i) => !['fb-btn', 'vibe-btn', 'grill-btn', 'spec-btn'].includes(i)), 'req-btn'].sort();
  assert.deepEqual(idsOf(read('v2/web/index.html')), want, 'id 集合沒有其他新增的容器 id');
  const base = gitShow('a2bd9bc', 'v2/web/index.html');
  if (base) assert.deepEqual(idsOf(base), [...BASE_A2].sort(), '寫死的基準 id 與 a2bd9bc 一致');
  // settings 預設鍵：與 43a8aac 比，新增鍵數是 0（比對鍵集合，不用子字串）；基準已有的 shell 相關鍵不算新增
  const cur = settingKeys(read('v2/core/settings.js'));
  assert.ok(cur.length > 20 && cur.includes('theme'), '解析得到鍵');
  const baseSrc = gitShow('43a8aac', 'v2/core/settings.js');
  if (baseSrc) assert.deepEqual(cur.filter((k) => !settingKeys(baseSrc).includes(k)), [], 'settings 預設新增鍵數 0');
  else assert.ok(!cur.some((k) => /shell|shell/i.test(k) && !/termFont/.test(k)), '無基準 commit：至少沒有 shell 切換鍵');
  // 失敗檢查點：多一個鍵要被抓到
  assert.deepEqual([...cur, 'newShell'].filter((k) => !cur.includes(k)), ['newShell']);
});

// 依據 T-042 重錄或放寬的測試檔，必須有「T-042」註記
const RERECORDED = ['action-registry', 'tooltip-keys', 't040-feedback-topbar', 't040-docs-sync', 't041-docs-sync', 'rename', 'features-map', 'upgrade', 'home-ui', 'tier', 'spec-review-gate'];
test('AC10.1 重錄測試皆註明依據 T-042 且原本的斷言種類還在', () => {
  for (const n of RERECORDED) assert.ok(/T-042/.test(read(`v2/test/${n}.test.js`)), `${n} 含 T-042 註記`);
  const reg = read('v2/test/action-registry.test.js');
  assert.ok(/sha\(body\(n\)\)/.test(reg) && /applyPlugins/.test(reg) && /renderEmpty/.test(reg) && /moreMenu/.test(reg), 'action-registry 三個 hash 鎖還在');
  assert.ok(/index\.html[^\n]*\b69\b|\b69\b[^\n]*index\.html/.test(reg + read('v2/test/tooltip-keys.test.js') + read('v2/test/t040-feedback-topbar.test.js')), '行數斷言還在（69）');
  assert.ok(/deepEqual\(\[\.\.\.new Set\(\[\.\.\.html\.matchAll/.test(read('v2/test/t041-docs-sync.test.js')), 't041 id 集合 deepEqual 還在');
  assert.ok(/\b8\b[^\n]*MAP|MAP[^\n]*\b8\b/.test(reg) && /MAP/.test(read('v2/test/tooltip-keys.test.js')), 'MAP 8 筆斷言還在');
  // t011-entries 兩份必須相等（失敗檢查點：重錄蓋過不相等 → registry.test.js 紅）
  assert.equal(read('v2/test/t011-entries.snap.json'), read('v2/test/t011-entries.after.json'), 't011-entries 兩份相等');
});

// ---- AC10.2：新測試登記 ----
const T042_TESTS = ['req-map', 't042-menu-toast', 't042-spec-mode', 't042-topbar', 't042-docs-sync', 'bench-t042'].map((n) => `v2/test/${n}.test.js`);
test('AC10.2 T-042 新測試登記分層、list-sets 與 module.json 的 tests 欄', () => {
  const sets = JSON.parse(read('v2/test/fixtures/t037/list-sets.json'));
  const tests = walk('features', ['module.json']).concat(walk('v2/modules', ['.module.json'])).flatMap((f) => json(f).tests || []);
  for (const t of T042_TESTS.filter((x) => exists(x))) { // bench-t042 由收尾切片建立，檔在才檢查
    assert.ok(LAYERS[t], `${t} 登記在 LAYERS`);
    assert.ok(sets.none.includes(t), `${t} 在 list-sets 的 none`);
    assert.ok(tests.includes(t), `${t} 列在某個 module.json 的 tests`);
  }
  // 本檔會呼叫 git（execFile），依分層判準登記 integration；沒起 server 的一律不登記成 e2e
  assert.equal(LAYERS['v2/test/t042-docs-sync.test.js'].tier, 'integration');
  for (const t of T042_TESTS.filter((x) => exists(x))) assert.notEqual(LAYERS[t].tier, 'e2e', `${t} 不登記成 e2e`);
  // 失敗檢查點：沒登記的檔查不到
  assert.equal(LAYERS['v2/test/no-such-t042.test.js'], undefined);
});

// ---- AC12.1：ISSUES.md T-042 待確認條目 ----
const D_REQ = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18];
const C_SET = new Set([1, 2, 5, 6]);
/** 取 ISSUES.md 的 T-042 條目（到下一個頂層「- [」為止）；沒有回 '' */
const entry42 = (all) => { const s = all.search(/^- \[.\] T-042 /m); if (s < 0) return ''; const rest = all.slice(s), e = rest.slice(1).search(/\n- \[.\] /); return e < 0 ? rest : rest.slice(0, e + 1); };
/** 回傳問題清單（空陣列＝全過） */
const issueProblems = (all) => {
  const e = entry42(all), out = [];
  if (!e) return ['沒有 T-042 條目'];
  const asks = e.split('\n').filter((l) => /^ {4}\d+\. /.test(l));
  const ds = asks.map((l) => /^ {4}\d+\. D(\d+) /.exec(l)).filter(Boolean);
  const seen = {};
  for (const m of ds) seen[m[1]] = (seen[m[1]] || 0) + 1;
  for (const [d, n] of Object.entries(seen)) if (n > 1) out.push(`D${d} 出現 ${n} 次`);
  for (const d of D_REQ) {
    const l = asks.find((x) => new RegExp(`^ {4}\\d+\\. D${d} `).test(x));
    if (!l) { out.push(`缺 D${d}`); continue; }
    if (!/（A[^）]*）→ 推薦 [A-Z]/.test(l) && !/（A[^）]*\/[^）]*）→ 推薦 [A-Z]/.test(l.replace(/／/g, '/'))) out.push(`D${d} 格式不是「…？（A…／B…）→ 推薦 X」`);
    const want = C_SET.has(d) ? 'C' : 'A';
    const got = /→ 推薦 ([A-Z])/.exec(l)?.[1];
    if (got !== want) out.push(`D${d} 推薦 ${got} 應為 ${want}`);
  }
  if (!asks.some((l) => /手機/.test(l) && /toast/i.test(l) && /頂列/.test(l))) out.push('缺手機 toast 指向頂列的落差');
  return out;
};
test('AC12.1 ISSUES.md T-042 待確認條目唯一、齊全且推薦字母符合定案', (t) => {
  // 判斷式自測（不依賴 ISSUES.md，CI 也跑）
  const mk = (lines) => `- [ ] T-042 x\n  - 待確認：\n${lines.join('\n')}\n`;
  const ok = D_REQ.map((d, i) => `    ${i + 1}. D${d} 題？（A 甲／B 乙／C 丙）→ 推薦 ${C_SET.has(d) ? 'C' : 'A'}`).concat('    99. 手機落差：toast 文案指向頂列，手機沒有');
  assert.deepEqual(issueProblems(mk(ok)), [], '判斷式自測：完整條目通過');
  assert.ok(issueProblems(mk(ok.map((l) => l.replace(/D1 題？（A 甲／B 乙／C 丙）→ 推薦 C/, 'D1 題？（A 甲／B 乙／C 丙）→ 推薦 A')))).some((p) => p.includes('D1 推薦 A')), '失敗檢查點：D1 寫 A 要紅');
  assert.ok(issueProblems(mk([...ok, '    98. D3 重複？（A 甲／B 乙）→ 推薦 A'])).some((p) => p.includes('D3 出現 2')), '失敗檢查點：D 編號重複要紅');
  assert.ok(issueProblems(mk(ok.slice(1))).some((p) => p.includes('缺 D1')), '缺 D1 要紅');
  assert.ok(issueProblems(mk(ok.slice(0, -1))).some((p) => p.includes('手機')), '缺手機落差要紅');
  // 公開 clone／CI 缺檔 skip
  if (!exists('ISSUES.md')) return t.skip('ISSUES.md 只在本機（已 gitignore）：略過');
  assert.deepEqual(issueProblems(read('ISSUES.md')), [], 'ISSUES.md 的 T-042 條目');
  // docs/research 不被追蹤
  const tracked = execFileSync('git', ['ls-files', 'docs/research', 'ISSUES.md'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  assert.equal(tracked.trim(), '', 'docs/research 與 ISSUES.md 不進版控');
});

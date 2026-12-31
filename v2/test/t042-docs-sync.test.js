// node --test v2/test/t042-docs-sync.test.js — T-042 S7：三包 features 文案升版（AC9.2）、README／docs／註解描述需求入口（AC9.3）。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestHash } from './plugin-lock.js';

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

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

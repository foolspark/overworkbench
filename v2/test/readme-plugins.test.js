// node --test v2/test/readme-plugins.test.js — T-034 S10（R12）：README 插件表對齊 plugin.json 與 spec 五步。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STEPS } from '../core/spec/flow/pipeline.js';
import { FEATURES_ROOT } from '../core/plugin-roots.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const plugins = fs.readdirSync(FEATURES_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(FEATURES_ROOT, d.name, 'plugin.json')))
  .map((d) => JSON.parse(fs.readFileSync(path.join(FEATURES_ROOT, d.name, 'plugin.json'), 'utf8')));
const tableRows = () => {
  const src = read('README.md');
  const sec = src.slice(src.indexOf('### 插件'), src.indexOf('### 遠端存取'));
  return sec.split('\n').filter((l) => /^\| /.test(l) && !/^\| (插件|---)/.test(l));
};

test('AC12.1 README 插件表補 grill 且 spec 流程對齊五步', () => {
  assert.equal(plugins.length, 12);
  const rows = tableRows();
  assert.equal(rows.length, 12, '插件表剛好 12 列');
  const rowOf = (p) => rows.find((r) => r.split('|')[1].includes(p.name));
  for (const p of plugins) assert.ok(rowOf(p), `插件表缺「${p.name}」`);
  assert.ok(rowOf(plugins.find((p) => p.id === 'grill')).includes('需求問答'));
  const spec = rowOf(plugins.find((p) => p.id === 'spec'));
  let at = -1;
  for (const s of STEPS) {
    const i = spec.indexOf(s.label, at + 1);
    assert.ok(i > at, `spec 列依序含「${s.label}」`);
    at = i;
  }
  assert.ok(spec.includes('全自動開發'), 'spec 列提到全自動開發');
  assert.ok(spec.includes('報告'), 'spec 列提到報告');
});

test('AC12.2 舊流程名稱與七步字樣清除且 spec.js 流程句不動', () => {
  const spec = tableRows().find((r) => r.includes('需求規格'));
  for (const w of ['初步確認', '草案提問', '定案審查']) assert.ok(!spec.includes(w), w);
  assert.ok(!read('docs/AI/INDEX.md').includes('七步'));
  assert.ok(read('v2/web/js/ui/spec.js').includes('分類 → 詳細掃描（只讀現在的程式碼與歷史）→ 一次問完（依答案追問到沒有問題）→ 草案與審查（不問人，出一份文件給你看）→ 寫出規格到目標專案的 <code>docs/specs/</code>'));
});

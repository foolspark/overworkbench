// node --test v2/test/t033-docs.test.js — T-033 S6：表單提示與文件同步（AC11.1、AC11.2）。純讀檔，不起 server。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { noCommit } from './history-skip.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const OLD = '每一步都用這個';
const NEW1 = '事實查核、補掃、how／why 用這個模型';
const NEW2 = '影響分析固定用 Sonnet 從 4 個角度掃描（選 Haiku 試跑時除外）';
const values = (src) => [...(src.match(/^const MODELS = \[(.*)\];$/m)?.[1] || '').matchAll(/\['([^']+)',/g)].map((m) => m[1]);

test('AC11.1 文件、假 claude 說明與表單提示同步角度、合併與模型規則', () => {
  const doc = read('docs/AI/plugins.md');
  const line33 = doc.split('\n').find((l) => l.includes('提示詞開頭的「［步驟 N／名稱］」'));
  assert.ok(line33, '找得到開頭清單那一行');
  assert.ok(line33.includes('［步驟 2／影響分析・合併］'));
  assert.ok(!line33.includes('「［步驟 2／影響分析］」'), '不再把舊開頭列為執行時的開頭');
  for (const a of ['入口與呼叫者', '狀態與資料來源', '生命週期與例外路徑', '測試與既有約定']) assert.ok(line33.includes(a), a);
  assert.match(doc, /sonnet(＋| )?(effort )?high/i);
  assert.ok(doc.includes('haiku') && doc.includes('SCAN_ANGLE_MODEL'));
  const fake = read('v2/test/spec-fake-claude.js').split('\n').slice(0, 40).join('\n');
  for (const k of ['FAKE_FAIL_ANGLE', 'FAKE_FAIL_MERGE', 'FAKE_MERGE_OUT', 'FAKE_DELAY_KEY']) assert.ok(fake.includes(k), k);
  const ui = read('v2/web/js/ui/spec.js');
  assert.ok(ui.includes(NEW1) && ui.includes(NEW2));
  assert.ok(ui.includes('第 8 項的檢查固定用便宜的 Haiku'));
});

test('AC11.2 表單舊句移除、新句只出現一次、模型選項與版號不變', { skip: noCommit('483e6b3', '70ea2f0') }, () => {
  const ui = read('v2/web/js/ui/spec.js');
  assert.ok(!ui.includes(OLD));
  assert.equal(ui.split(NEW2).length - 1, 1);
  const base = execFileSync('git', ['-C', ROOT, 'show', '483e6b3:v2/web/js/ui/spec.js'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.deepEqual(values(ui), values(base));
  assert.ok(values(ui).length >= 4);
  // 版號讀 AC11.2 那一筆（70ea2f0）而非工作樹：之後正常升版不算違反（CC-134）
  const at = (p) => JSON.parse(execFileSync('git', ['-C', ROOT, 'show', '70ea2f0:' + p], { encoding: 'utf8' }));
  // 用那一筆當時的路徑：70ea2f0（T-033）早於 T-038 把 manifest 搬進 features/ 根（b7f3034），當時在 v2/plugins/spec/
  assert.equal(at('v2/plugins/spec/plugin.json').version, '1.7.0');
  assert.equal(at('package.json').version, '0.19.0');
});

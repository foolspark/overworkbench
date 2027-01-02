// node --test v2/test/t033-angles.test.js — T-033 S2：角度提示詞、合併提示詞與合併 schema
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scanPrompt, mergeScanPrompt, SCAN_ANGLES } from '../core/spec/flow/prompts.js';
import * as S from '../core/spec/flow/schemas.js';
import { baseRun, baseCtx } from './t033-angles.fixture.js';

const BASE = fs.readFileSync(fileURLToPath(new URL('./fixtures/t033-scan-prompt-483e6b3.txt', import.meta.url)), 'utf8');
const NAMES = ['入口與呼叫者', '狀態與資料來源', '生命週期與例外路徑', '測試與既有約定'];

test('AC1.1 scanPrompt 帶角度時開頭含角度名並在格式前插入聚焦段落', () => {
  assert.deepEqual(SCAN_ANGLES.map((a) => a.name), NAMES);
  const tail = BASE.slice(BASE.indexOf('\n\n輸出：只回傳一個符合'));
  const head = '［步驟 2／影響分析］';
  for (const a of SCAN_ANGLES) {
    const p = scanPrompt(baseRun(), baseCtx, S.SCAN, a);
    assert.equal(p.split('\n')[0].startsWith(`［步驟 2／影響分析・${a.name}］`), true);
    const seg = `\n\n本次聚焦角度：${a.name}\n${a.focus}`;
    assert.ok(p.indexOf(seg) > 0 && p.indexOf(seg) < p.indexOf('輸出：只回傳一個符合'), '聚焦段落在格式前');
    assert.equal(head + p.slice(`［步驟 2／影響分析・${a.name}］`.length).replace(seg, ''), BASE);
    assert.ok(p.endsWith(tail));
  }
});

test('AC1.2 scanPrompt 不帶角度時輸出和基準逐字相同', () => {
  const p = scanPrompt(baseRun(), baseCtx, S.SCAN);
  assert.equal(p, BASE);
  assert.ok(p.startsWith('［步驟 2／影響分析］'));
});

test('AC5.4 合併 schema 項目必填 singleAngle，合併提示詞含去重與 id 不重複規則', () => {
  const M = S.SCAN_MERGE;
  assert.deepEqual(Object.keys(M.properties), Object.keys(S.SCAN.properties));
  assert.deepEqual(M.required, S.SCAN.required);
  for (const k of ['impacts', 'facts']) {
    const it = M.properties[k].items;
    assert.ok(it.required.includes('singleAngle'));
    assert.equal(it.properties.singleAngle.type, 'boolean');
    assert.ok(!S.SCAN.properties[k].items.required.includes('singleAngle'), 'SCAN 不變');
  }
  assert.ok(!('singleAngle' in S.GAPSCAN.properties.facts.items.properties));
  assert.deepEqual(Object.keys(S.GAPSCAN.properties), ['facts', 'impacts']);
  const results = [0, 1, 2].map((i) => ({ angle: NAMES[i], out: { impacts: [{ req: 'R1', where: `a.js:${i}` }], facts: [], questions: [] } }));
  const p = mergeScanPrompt(baseRun(), results, M);
  assert.ok(p.startsWith('［步驟 2／影響分析・合併］'));
  for (const r of results) assert.ok(p.includes(`角度：${r.angle}\n${JSON.stringify(r.out)}`));
  for (const k of ['同一件事合成一條並保留最具體的 file:line', 'question 文字不重複、每題最多一個 recommended', 'question id 不可重複', '只有一個角度看到時 singleAngle 為 true']) assert.ok(p.includes(k), k);
  assert.ok(p.includes(JSON.stringify(M)));
});

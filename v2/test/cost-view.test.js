// 背景工作的用量（#124，T-002 AC10.4 後半；面板改顯示 token 量）：codex／gemini runner 回 cost:null＝不知道費用，gemini 不回 tokens＝不知道 token 量。
// 累加（core/spec/cost.js）要分得出「0」與「不知道」；顯示（web/js/cost-view.js）不知道就是「—」，沒有 tokens 的舊紀錄不顯示。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCost, addTokens } from '../core/spec/cost.js';
import { specCostText, grillCostText, fmtTokens } from '../web/js/cost-view.js';
import { tokensOf } from '../core/agents/claude/runner.js';

test('addCost：數字照加；null／undefined／NaN 記成 costUnknown、不加成 0 也不變 NaN；只在遇到未知時才寫旗標', () => {
  const a = { cost: 0 };
  addCost(a, 0.01); addCost(a, 0.02);
  assert.ok(Math.abs(a.cost - 0.03) < 1e-9);
  assert.equal('costUnknown' in a, false, '全是數字時不多一個欄位（claude 的紀錄逐字不變）');

  for (const bad of [null, undefined, NaN, '0.1']) {
    const b = { cost: 0.5 };
    addCost(b, bad);
    assert.equal(b.cost, 0.5, `${String(bad)}：已知的部分照留`);
    assert.equal(b.costUnknown, true);
    addCost(b, 0.25);
    assert.equal(b.cost, 0.75); assert.equal(b.costUnknown, true, '未知之後再來數字仍是未知');
  }
  const c = {}; addCost(c, null);
  assert.equal(c.cost, 0, '舊紀錄沒有 cost 欄位也不會變 NaN'); assert.equal(c.costUnknown, true);
});

test('addTokens：{in,out} 照加；null／缺欄位記成 tokensUnknown、已知的部分照留', () => {
  const a = {};
  addTokens(a, { in: 100, out: 5 }); addTokens(a, { in: 50, out: 1 });
  assert.deepEqual(a.tokens, { in: 150, out: 6 }); assert.equal('tokensUnknown' in a, false);
  for (const bad of [null, undefined, {}, { in: 1 }, { in: NaN, out: 1 }]) {
    const b = { tokens: { in: 10, out: 2 } };
    addTokens(b, bad);
    assert.deepEqual(b.tokens, { in: 10, out: 2 }, JSON.stringify(bad)); assert.equal(b.tokensUnknown, true);
  }
});

test('tokensOf：claude 的 usage 輸入含快取讀寫；沒有 usage＝null', () => {
  assert.deepEqual(tokensOf({ input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 }), { in: 6, out: 4 });
  assert.deepEqual(tokensOf({ output_tokens: 4 }), { in: 0, out: 4 });
  assert.equal(tokensOf(undefined), null);
});

test('fmtTokens：千以上 K、百萬以上 M', () => {
  assert.equal(fmtTokens(999), '999'); assert.equal(fmtTokens(1234), '1.2K'); assert.equal(fmtTokens(2345678), '2.3M');
});

test('specCostText／grillCostText：顯示 token 量；未知＝「token —」；沒有 tokens 的舊紀錄（只有 cost）不顯示', () => {
  const r = { cost: 1.5, tokens: { in: 1234567, out: 45678 } };
  assert.equal(specCostText(r), '｜token 輸入 1.2M／輸出 45.7K');
  assert.equal(grillCostText(r), 'token 輸入 1.2M／輸出 45.7K');
  assert.equal(specCostText({ tokens: { in: 5, out: 1 }, tokensUnknown: true }), '｜token —', '有任何一步不知道就不顯示部分加總');
  assert.equal(grillCostText({ tokensUnknown: true }), 'token —');
  for (const old of [{ cost: 0.5 }, {}, { cost: 0, tokens: { in: 0, out: 0 } }]) { assert.equal(specCostText(old), '', JSON.stringify(old)); assert.equal(grillCostText(old), ''); }
});

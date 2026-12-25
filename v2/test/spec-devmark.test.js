// T-009 S1：devmark 從 spec 開發指示的 prefill 開頭認出模式（dev／auto）與編號。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { positiveCases, negativeCases } from './devmark-cases.js';

const devmark = () => import('../core/spec/devmark.js');

test('AC1.4 devmark 從兩種開發指示認出模式與編號（含空白與絕對路徑）', async () => {
  const { parse } = await devmark();
  const cases = positiveCases();
  assert.equal(cases.length, 2 * 4 * 3 * 2);
  for (const c of cases) assert.deepEqual(parse(c.text), c.want, c.name);
  // 只認最前面的「開發 <id>：」：後文出現另一種開頭也不影響
  const [dev] = cases;
  assert.deepEqual(parse(dev.text + '請照 a.md 全自動開發 X-1：'), dev.want);
});

test('AC1.5 devmark 對不符合的 prefill 回 null', async () => {
  const { parse } = await devmark();
  for (const c of negativeCases()) assert.equal(parse(c.text), null, c.name);
});

// 用量額度卡片的顯示文字（#57）：重置時間用「這個瀏覽器」的本機時區、N 分鐘前、預估用完、金額。純邏輯，不碰 DOM。
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'Asia/Taipei'; // 本機時區＝UTC+8（測試固定下來；實際跟著瀏覽器）
const qv = await import('../web/js/quota-view.js');
const NOW = Date.parse('2026-11-14T04:00:00Z'); // 台北 11/14（六）12:00

test('resetText：本機時區；今天只寫時間、明天寫「明天」、其他寫月/日（週幾）', () => {
  assert.equal(qv.resetText('2026-11-14T07:30:00Z', NOW), '今天 15:30 重置');
  assert.equal(qv.resetText('2026-11-14T16:05:00Z', NOW), '明天 00:05 重置');
  assert.equal(qv.resetText('2026-11-18T03:00:00Z', NOW), '11/18（三）11:00 重置');
  assert.equal(qv.resetText(null, NOW), '');
  assert.equal(qv.resetText('garbage', NOW), '');
});

test('agoText：剛剛／N 分鐘前／N 小時前／N 天前', () => {
  assert.equal(qv.agoText(NOW - 20e3, NOW), '剛剛');
  assert.equal(qv.agoText(NOW - 5 * 60e3, NOW), '5 分鐘前');
  assert.equal(qv.agoText(NOW - 3 * 3600e3, NOW), '3 小時前');
  assert.equal(qv.agoText(NOW - 2 * 86400e3, NOW), '2 天前');
  assert.equal(qv.agoText(null, NOW), '');
});

test('etaText：照目前速度約何時用完（同一套本機時區）；沒有預估就空字串', () => {
  assert.equal(qv.etaText(Date.parse('2026-11-14T09:00:00Z'), NOW), '照目前速度，約今天 17:00 用完');
  assert.equal(qv.etaText(Date.parse('2026-11-16T01:00:00Z'), NOW), '照目前速度，約 11/16（一）09:00 用完');
  assert.equal(qv.etaText(null, NOW), '');
});

test('moneyText：有上限寫「已用 / 上限」，沒上限只寫已用；幣別符號', () => {
  assert.equal(qv.moneyText({ used: 12.34, limit: 50, currency: 'USD' }), '$12.34 / $50.00');
  assert.equal(qv.moneyText({ used: 2.5, limit: null, currency: 'USD' }), '已用 $2.50');
  assert.equal(qv.moneyText({ used: 3, limit: 10, currency: 'EUR' }), 'EUR 3.00 / EUR 10.00');
});

test('barClass：照伺服器的 severity 上色，沒有 severity 時才自己依百分比判', () => {
  assert.equal(qv.barClass({ severity: 'critical', percent: 10 }), 'bad');
  assert.equal(qv.barClass({ severity: 'warning', percent: 10 }), 'warn');
  assert.equal(qv.barClass({ severity: 'normal', percent: 95 }), '');
  assert.equal(qv.barClass({ severity: null, percent: 90 }), 'bad');
  assert.equal(qv.barClass({ severity: null, percent: 70 }), 'warn');
  assert.equal(qv.barClass({ percent: 10 }), '');
});

test('planLabel：subscriptionType 轉成標籤（不認得的照原字串）', () => {
  assert.equal(qv.planLabel('max'), 'Max');
  assert.equal(qv.planLabel('pro'), 'Pro');
  assert.equal(qv.planLabel('team'), 'Team');
  assert.equal(qv.planLabel('enterprise'), 'Enterprise');
  assert.equal(qv.planLabel('weird_tier'), 'weird_tier');
  assert.equal(qv.planLabel(null), '');
});

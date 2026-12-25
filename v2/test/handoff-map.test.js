// 接續卡片選項按鈕的顯示文字（T-002）：超過 20 字只顯示前 20 字＋...
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optLabel, fmtHoTime, handoffTip } from '../web/js/handoff-map.js';

test('AC5.1 optLabel：超過 20 字的選項顯示前 20 字加 ...', () => {
  assert.equal(optLabel('是，我暫時在 main 處理別的事，晚點叫你'), '是，我暫時在 main 處理別的事，晚點...');
  assert.equal(optLabel('不是，幫我切回線上分支，還原進度並補上修正'), '不是，幫我切回線上分支，還原進度並補上修...');
});

test('AC5.2 optLabel：剛好 20 字不截斷、21 字才截斷', () => {
  const s20 = '一'.repeat(20), s21 = '一'.repeat(21);
  assert.equal(optLabel(s20), s20);
  assert.equal(optLabel('會'), '會');
  assert.equal(optLabel(s21), s20 + '...');
});

const NOW = new Date(2026, 11, 14, 15, 0);
const at = (...a) => new Date(...a).toISOString();

test('AC9.3 fmtHoTime 今天顯示 HH:MM、其他日子 M/D HH:MM', () => {
  assert.equal(fmtHoTime(at(2026, 11, 14, 9, 5), NOW), '09:05');
  assert.equal(fmtHoTime(at(2026, 11, 3, 9, 5), NOW), '12/3 09:05');
});

test('AC9.4 fmtHoTime 跨午夜邊界與無效值', () => {
  assert.equal(fmtHoTime(at(2026, 11, 14, 0, 0), NOW), '00:00');
  assert.equal(fmtHoTime(at(2026, 11, 13, 23, 59), NOW), '12/13 23:59');
  assert.equal(fmtHoTime(null, NOW), '');
  assert.equal(fmtHoTime('abc', NOW), '');
});

test('handoffTip：有 updatedAt 加一行寫入時間、無則原樣、null 回空字串', () => {
  const raw = '📌 接續\n- 目前狀態：甲';
  assert.equal(handoffTip({ raw, updatedAt: at(2026, 11, 14, 9, 5) }, NOW), '接續寫入：09:05\n' + raw);
  assert.equal(handoffTip({ raw, updatedAt: null }, NOW), raw);
  assert.equal(handoffTip(null, NOW), '');
  assert.equal(handoffTip({ updatedAt: at(2026, 11, 14, 9, 5) }, NOW), '');
});

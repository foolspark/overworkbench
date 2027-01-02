// node --test v2/test/spec-metrics.test.js — T-019 S3：需求規格的流程指標（純函式＋畫面原始碼）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMetrics, summarizeMetrics, metricsText, summaryText } from '../web/js/spec-metrics-map.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const d = (q, basis, assumed = false) => ({ id: 'D', q, basis, assumed });

test('AC4.1 單筆指標算得對', () => {
  const run = {
    decisions: [d('GOAL', '另外指定'), d('O1', '照建議'), d('Q1', '照建議'), d('Q2', '沒回就照預設'), d('Q3', 'AI 建議', true), d('ADJ-1', '改選')],
    steps: { plan: { out: { escapes: [{}, {}] } }, spec: { rounds: [{ pass: false }, { pass: true }], passed: true } },
  };
  assert.deepEqual(runMetrics(run), { follow: 0.75, assumed: 1, escapes: 2, rounds: 2, passed: true });
  assert.equal(metricsText(runMetrics(run)), '照建議 75%｜未確認 1 題｜漏問 2 件｜第 5 步審查 2 輪（通過）');
});

test('AC4.2 舊紀錄缺欄位時指標回 null', () => {
  assert.deepEqual(runMetrics({ decisions: [], steps: { plan: {}, spec: { revised: true } } }), { follow: null, assumed: 0, escapes: 0, rounds: null, passed: null });
  assert.doesNotThrow(() => runMetrics({ steps: {} }));
  assert.equal(metricsText(runMetrics({ steps: {} })), '照建議 —｜未確認 0 題｜漏問 0 件｜第 5 步審查 —');
});

test('AC4.3 詳細頁與清單上方顯示指標', () => {
  // 12 筆：11 筆已完成；createdAt 越大越新
  const runs = Array.from({ length: 12 }, (_, i) => ({ createdAt: `2026-12-${String(i + 1).padStart(2, '0')}`, status: i === 11 ? 'running' : 'done',
    metrics: { follow: i < 1 ? 0 : 1, assumed: 0, escapes: i < 1 ? 9 : 1, rounds: i < 1 ? null : 2, passed: i < 2 ? false : true } }));
  const s = summarizeMetrics(runs);
  assert.equal(s.n, 10, '只算最新 10 筆已完成的（第 12 筆還在跑、第 1 筆最舊被擠掉）');
  assert.deepEqual([s.follow, s.escapes, s.rounds, s.passRate], [1, 1, 2, 0.9]);
  assert.equal(summaryText(s), '最近 10 筆：照建議 100%｜平均漏問 1 件｜平均審查 2 輪｜通過 90%');
  assert.equal(summaryText(summarizeMetrics([])), '');
  const src = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8');
  assert.ok(src.includes('summaryText(summarizeMetrics(S.runs))'), '清單上方一行');
  assert.ok(src.includes('metricsText(runMetrics(r))'), '詳細頁顯示這筆的指標');
  const route = fs.readFileSync(path.join(REPO, 'features/spec/server/spec.js'), 'utf8');
  assert.match(route, /metrics: runMetrics\(r\)/, 'runs 摘要帶每筆指標');
});

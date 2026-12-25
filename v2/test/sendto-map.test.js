// CC-77：「交給 Claude」與「依接續繼續」要送進哪個對話（純邏輯，v2/web/js/sendto-map.js）
// 規則：目前對話上下文超過門檻（10 萬 tokens）或 issue 不在該對話的 issueIds → 預設開新對話；小對話且同一張 issue → 目前對話。
// 用量未知或壓縮後還沒更新（pending）視為不大。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BIG_CTX, isBigCtx, pickTarget, newConvTask, pickResume, resumePrefill } from '../web/js/sendto-map.js';

test('門檻是 10 萬 tokens；超過才算大，未知／pending 視為不大', () => {
  assert.equal(BIG_CTX, 100000);
  assert.equal(isBigCtx({ tokens: 100001 }), true);
  assert.equal(isBigCtx({ tokens: 100000 }), false);
  assert.equal(isBigCtx({ tokens: 5000 }), false);
  assert.equal(isBigCtx({ tokens: null, compacted: true, pending: true }), false);
  assert.equal(isBigCtx(null), false);
  assert.equal(isBigCtx(undefined), false);
  assert.equal(isBigCtx({ ok: false }), false);
  assert.equal(isBigCtx({ tokens: 50 }, 10), true, '門檻可指定');
});

test('pickTarget：同目錄沒有開著的對話 → 開新對話、不用問', () => {
  assert.deepEqual(pickTarget({ hasTab: false, usage: { tokens: 10 }, issueId: 'CC-1', convIssueIds: ['CC-1'] }), { target: 'new', reason: 'none' });
});

test('pickTarget：小對話且同一張 issue → 目前對話', () => {
  assert.deepEqual(pickTarget({ hasTab: true, usage: { tokens: 20000 }, issueId: 'CC-77', convIssueIds: ['CC-70', 'CC-77'] }), { target: 'current', reason: 'same' });
  assert.deepEqual(pickTarget({ hasTab: true, usage: { tokens: null, pending: true }, issueId: 'cc-77', convIssueIds: ['CC-77'] }), { target: 'current', reason: 'same' }, '大小寫不影響；pending 視為不大');
});

test('pickTarget：上下文超過門檻 → 預設開新對話（大的理由優先）', () => {
  assert.deepEqual(pickTarget({ hasTab: true, usage: { tokens: 150000 }, issueId: 'CC-77', convIssueIds: ['CC-77'] }), { target: 'new', reason: 'big' });
  assert.deepEqual(pickTarget({ hasTab: true, usage: { tokens: 150000 }, issueId: 'CC-9', convIssueIds: [] }), { target: 'new', reason: 'big' });
});

test('pickTarget：issue 不在該對話的 issueIds（另一件工作）→ 預設開新對話', () => {
  assert.deepEqual(pickTarget({ hasTab: true, usage: { tokens: 3000 }, issueId: 'CC-9', convIssueIds: ['CC-77'] }), { target: 'new', reason: 'other' });
  assert.deepEqual(pickTarget({ hasTab: true, usage: null, issueId: 'CC-9' }), { target: 'new', reason: 'other' }, '對話沒有接續（沒有 issueIds）也算另一件');
});

test('pickTarget：沒有 issue（單純送文字）只看大小', () => {
  assert.deepEqual(pickTarget({ hasTab: true, usage: { tokens: 3000 } }), { target: 'current', reason: 'same' });
  assert.deepEqual(pickTarget({ hasTab: true, usage: { tokens: 300000 } }), { target: 'new', reason: 'big' });
});

test('newConvTask：接續下一步寫「開新對話處理」→ 抽出要貼進新對話的文字', () => {
  assert.equal(newConvTask('〔我〕開新對話處理 ABC-07（待辦清單按「交給 Claude」，或貼：處理 ABC-07：修好登入閃退）'), '處理 ABC-07：修好登入閃退');
  assert.equal(newConvTask('〔我〕開新對話處理 CC-12：調整側欄寬度'), '處理 CC-12：調整側欄寬度');
  assert.equal(newConvTask('〔我〕開新對話處理 CC-12'), '處理 CC-12');
  assert.equal(newConvTask('〔Claude〕接著修測試'), null);
  assert.equal(newConvTask(''), null);
  assert.equal(newConvTask(null), null);
});

test('pickResume：下一步是另一件工作 → 開新對話並帶抽出的文字；上下文大 → 開新對話；否則目前對話', () => {
  const other = { raw: '〔我〕開新對話處理 CC-12（待辦清單按「交給 Claude」，或貼：處理 CC-12：調整側欄寬度）' };
  assert.deepEqual(pickResume({ usage: { tokens: 1000 }, step: other }), { target: 'new', reason: 'other', text: '處理 CC-12：調整側欄寬度' });
  assert.deepEqual(pickResume({ usage: { tokens: 200000 }, step: other }), { target: 'new', reason: 'other', text: '處理 CC-12：調整側欄寬度' }, '另一件工作優先於大小（新對話文字要用抽出的）');
  assert.deepEqual(pickResume({ usage: { tokens: 200000 }, step: { raw: '〔Claude〕接著修測試' } }), { target: 'new', reason: 'big' });
  assert.deepEqual(pickResume({ usage: { tokens: 2000 }, step: { raw: '〔Claude〕接著修測試' } }), { target: 'current', reason: 'same' });
  assert.deepEqual(pickResume({ usage: { tokens: null, pending: true }, step: null }), { target: 'current', reason: 'same' });
});

test('AC12.1 依接續繼續的預填改用「目前：」並壓成一行，其餘沿用現行字串', () => {
  const s = resumePrefill({ done: '第一行\n  第二行' }, '跑測試');
  assert.equal(s, '接手前一個對話的工作。目前：第一行 第二行。下一步：跑測試。先用一句話確認進度再動手。');
  assert.ok(!s.includes('\n'));
  assert.ok(!s.includes('目前狀態'));
  assert.equal(resumePrefill({ done: ' 甲 \r\n\n 乙 ' }, 'x'), '接手前一個對話的工作。目前：甲 乙。下一步：x。先用一句話確認進度再動手。');
});

test('AC12.2 沒有「目前」時省略該段，pickResume 判斷不變', () => {
  const want = '接手前一個對話的工作。下一步：跑測試。先用一句話確認進度再動手。';
  assert.equal(resumePrefill({ done: '' }, '跑測試'), want);
  assert.equal(resumePrefill({ done: null }, '跑測試'), want);
  assert.equal(resumePrefill(null, '跑測試'), want);
  assert.equal(resumePrefill({ done: ' \n ' }, '跑測試'), want);
  assert.deepEqual(pickResume({ usage: { tokens: 2000 }, step: { raw: '〔Claude〕接著修測試' } }), { target: 'current', reason: 'same' });
});

// node --test v2/test/spec-gapsync.test.js — T-018：從 ISSUES.md 那一行找出已回覆、但 spec 還沒寫回的規格缺口（純函式）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIssues } from '../core/issues.js';
import { gapReplies, allAnswered } from '../core/spec/flow/gapsync.js';

const item = (asks) => parseIssues(`# I\n- [?] T-9 〔Claude〕〔執行〕x｜優先：中｜下一步：y｜spec：docs/specs/T-9_x.md\n  - 待確認：\n${asks.map((a, i) => `    ${i + 1}. ${a}`).join('\n')}\n`)[0];

test('AC2.1 找出已回覆但還沒寫回的缺口', () => {
  const it = item(['GAP-1〔切片 S1〕缺什麼（A 甲方案／B 乙方案）預設：A → B', 'GAP-2〔切片 S2〕另一個（A 一／B 二）→ A']);
  assert.deepEqual(gapReplies(it, []), [
    { gap: 'GAP-1', question: 'GAP-1〔切片 S1〕缺什麼', choice: 'B', text: '乙方案' },
    { gap: 'GAP-2', question: 'GAP-2〔切片 S2〕另一個', choice: 'A', text: '一' },
  ]);
});

test('AC2.2 沒回覆、已寫回或不是缺口的題不算', () => {
  const it = item([
    'GAP-1〔切片 S1〕已寫回（A 甲／B 乙）→ B',
    'GAP-2〔切片 S2〕還沒回（A 甲／B 乙）預設：A',
    'GAP-3〔切片 S3〕自動套用（A 甲／B 乙）預設：A｜理由：r｜已自動套用',
    'AC1.1 驗證題（符合／不符合／沒測到）→ 符合',
  ]);
  assert.deepEqual(gapReplies(it, [{ id: 'D5', q: 'GAP-1' }]), []);
  assert.deepEqual(gapReplies(null, []), []);
});

test('全自動已套用推薦的缺口題算已處理：其餘題都回覆時 allAnswered 成立，但不當成人的回覆寫回 spec', () => {
  const it = item(['GAP-1〔切片 S1〕先套用（A 甲／B 乙）預設：A｜理由：一句話｜已自動套用', 'GAP-2〔切片 S2〕人回了（A 甲／B 乙）→ B']);
  assert.equal(allAnswered(it), true);
  assert.deepEqual(gapReplies(it, []).map((g) => g.gap), ['GAP-2']);
  assert.equal(allAnswered(item(['GAP-1〔切片 S1〕還沒回（A 甲／B 乙）預設：A'])), false);
});

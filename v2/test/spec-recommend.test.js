// node --test v2/test/spec-recommend.test.js — CC-117：建議選項照優劣挑、附理由、沒有就說沒有，並回流使用者過去沒照建議的取捨
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as B from '../core/brief.js';
import { conflictQuestions } from '../core/spec/flow/pipeline.js';
import { HOWWHY } from '../core/spec/flow/schemas.js';
import { createStore } from '../core/spec/store.js';
import { recallOf } from '../core/spec/flow/recall.js';
import { followupPrompt, howWhyPrompt } from '../core/spec/flow/prompts.js';
import { recLine, qCard } from '../web/js/ui/qcard.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-rec-'));
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const opt = (key, recommended = false) => ({ key, text: `選項${key}`, recommended });
const q = (options, extra = {}) => ({ id: 'Q1', question: '要哪個？', reversible: false, blocks: ['R1'], options, ...extra });

test('沒標建議時不再硬把 A 當建議；標了多個只留第一個；理由照存', () => {
  const [a, b] = B.normalizeQuestions([q([opt('A'), opt('B')]), q([opt('A'), opt('B', true), opt('C', true)], { recommendWhy: ' 便宜 ' })], { step: 'ask', prefix: 'Q' });
  assert.deepEqual(a.options.map((o) => o.recommended), [false, false]);
  assert.deepEqual(b.options.map((o) => o.recommended), [false, true, false]);
  assert.equal(b.recommendWhy, '便宜');
  assert.ok(B.QUESTION.required.includes('recommendWhy'));
});

test('沒有建議時的決策依據照實寫，不算照建議', () => {
  const none = q([opt('A'), opt('B')]);
  assert.equal(B.decide(none, { choice: 'B' }, { by: '我' }).basis, '自選（沒有建議）');
  const auto = B.decide(none, undefined, { by: '我', auto: true });
  assert.deepEqual([auto.choice, auto.basis, auto.assumed], ['A', 'AI 代選（沒有建議）', true]);
  const has = q([opt('A'), opt('B', true)]);
  assert.equal(B.decide(has, { choice: 'B' }, { by: '我' }).basis, '照建議');
  assert.equal(B.decide(has, { choice: 'A' }, { by: '我' }).basis, '改選');
  assert.equal(B.decide(has, undefined, { by: '我' }).basis, 'AI 建議');
});

test('衝突題的建議由 AI 的 recommend 決定，沒給或選了不存在的融合就不標', () => {
  const base = { decision: '舊', source: 'T-001 D3', req: 'R3', change: '改', after: '新' };
  const recs = (c) => conflictQuestions([c])[0].options.map((o) => o.recommended);
  assert.deepEqual(recs({ ...base, merge: '融合做法', recommend: 'merge', recommendWhy: '舊理由還成立' }), [false, false, true]);
  assert.deepEqual(recs({ ...base, recommend: 'keep' }), [false, true]);
  assert.deepEqual(recs({ ...base, recommend: 'after' }), [true, false]);
  assert.deepEqual(recs({ ...base }), [false, false], '舊紀錄沒有 recommend');
  assert.deepEqual(recs({ ...base, recommend: 'merge' }), [false, false], '沒有融合選項卻選 merge');
  assert.equal(conflictQuestions([{ ...base, recommend: 'keep', recommendWhy: '理由' }])[0].recommendWhy, '理由');
  const c = HOWWHY.properties.conflicts.items.properties;
  assert.deepEqual(c.recommend.enum, ['after', 'keep', 'merge', 'none']);
  assert.ok(c.recommendWhy);
});

test('題卡顯示建議理由；沒有建議時寫「AI 沒有建議」；舊題沒有理由不多一行', () => {
  assert.equal(recLine(q([opt('A', true), opt('B')], { recommendWhy: '風險低' })), '<br>建議理由：風險低');
  assert.equal(recLine(q([opt('A'), opt('B')], { recommendWhy: '沒有建議：兩個差不多' })), '<br>AI 沒有建議：兩個差不多');
  assert.equal(recLine(q([opt('A'), opt('B')])), '<br>AI 沒有建議');
  assert.equal(recLine(q([opt('A', true), opt('B')])), '');
  assert.ok(qCard(q([opt('A'), opt('B')]), { answers: {} }).includes('AI 沒有建議'));
});

test('同專案最近沒照建議的作答回流到追問與 how／why 提示詞；別的專案與 AI 代答不算；沒有紀錄提示詞不變', () => {
  const store = createStore(path.join(tmp, 'data'));
  const mk = (id, project, createdAt, decisions) => store.saveRun({ id, createdAt, input: { project }, questions: [{ id: 'Q1', options: [opt('A', true), opt('B')] }], decisions });
  mk('r1', 'C:\\proj', '2026-12-01', [{ q: 'Q1', question: '舊題', text: '選項B', by: '我', basis: '改選' }]);
  mk('r2', 'C:/proj/', '2026-12-02', [
    { q: 'Q1', question: '照建議的題', text: '選項A', by: '我', basis: '照建議' },
    { q: 'Q1', question: 'AI 帶過的題', text: '選項A', by: 'AI', basis: 'AI 建議' },
    { q: 'Q1', question: '新題', text: '自己寫的答案', by: '我', basis: '另外指定' },
  ]);
  mk('r3', 'C:\\other', '2026-12-03', [{ q: 'Q1', question: '別專案', text: '選項B', by: '我', basis: '改選' }]);
  const ov = store.recentOverrides('c:\\PROJ', 10);
  assert.deepEqual(ov, [{ question: '新題', recommended: '選項A', chose: '自己寫的答案' }, { question: '舊題', recommended: '選項A', chose: '選項B' }]);
  assert.equal(store.recentOverrides('C:\\proj', 1).length, 1);

  const run = { input: { raw: 'x', project: 'C:\\proj' }, steps: { classify: { out: { requirements: [] } }, scan: { out: {} } }, questions: [], decisions: [], notes: [] };
  const recall = recallOf(store, 'C:\\proj');
  const fp = followupPrompt(run, {}, { recall });
  assert.match(fp, /使用者過去的取捨傾向（/);
  assert.match(fp, /- 新題｜AI 建議：選項A｜使用者選：自己寫的答案/);
  assert.match(howWhyPrompt(run, '', {}, { recall }), /使用者過去的取捨傾向（/);
  const empty = { advice: '', escapes: [], overrides: [] };
  assert.doesNotMatch(followupPrompt(run, {}, { recall: empty }), /使用者過去的取捨傾向（/);
  assert.equal(howWhyPrompt(run, '', {}, { recall: empty }), howWhyPrompt(run, '', {}));
});

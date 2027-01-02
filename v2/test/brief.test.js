// node --test v2/test/brief.test.js — T-007：三段需求流程共用的 brief 結構、題目 schema 與作答邏輯（core/brief.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../core/brief.js';
import { SCAN } from '../core/spec/flow/schemas.js';
import * as pipeline from '../core/spec/flow/pipeline.js';
import * as render from '../core/spec/flow/render.js';
import * as grillRun from '../../features/grill/lib/grill-run.js';

test('AC5.1 brief schema 與題目同形', () => {
  const { BRIEF, QUESTION, BRIEF_ROUND } = B;
  for (const k of ['schemaVersion', 'goal', 'background', 'do', 'dont', 'ac', 'proof', 'open']) assert.ok(BRIEF.required.includes(k), `BRIEF.required 缺 ${k}`);
  assert.deepEqual(SCAN.properties.questions.items, QUESTION);
  const item = BRIEF.properties.open.items;
  for (const [k, v] of Object.entries(QUESTION.properties)) assert.deepEqual(item.properties[k], v, `open item 的 ${k} 和 QUESTION 不同`);
  assert.deepEqual(item.properties.resolveBy.enum, ['lookup', 'human']);
  for (const k of ['ref', 'from', 'decision']) assert.ok(item.properties[k], `open item 缺 ${k}`);
  for (const k of ['done', 'questions', 'brief']) assert.ok(BRIEF_ROUND.required.includes(k), `BRIEF_ROUND.required 缺 ${k}`);
  assert.deepEqual(BRIEF_ROUND.properties.questions.items, QUESTION);
});

test('AC5.2 版本不符拒絕、缺欄補預設', () => {
  assert.throws(() => B.normalizeBrief({ schemaVersion: 2, goal: 'g' }), /brief 版本 2 不支援/);
  const b = B.normalizeBrief({ schemaVersion: 1, goal: 'g', background: 'bg', dont: ['x'], ac: [], proof: ['p'] });
  assert.deepEqual(b.do, []);
  assert.deepEqual(b.open, []);
  assert.equal(b.schemaVersion, 1);
  assert.equal(b.goal, 'g');
  assert.deepEqual(b.dont, ['x']);
});

test('AC5.3 kind 與 resolveBy 不互相覆蓋', () => {
  const [q] = B.normalizeQuestions([{ kind: '判斷', resolveBy: 'human', question: 'q', blocks: [], reversible: true, options: [{ key: 'A', text: 'a' }, { key: 'B', text: 'b' }], default: 'a' }], { step: 'ask', prefix: 'Q' });
  assert.equal(q.kind, '判斷');
  assert.equal(q.resolveBy, 'human');
  assert.equal(q.id, 'Q1');
});

test('AC6.5 spec 與面板版共用同一套作答邏輯', () => {
  assert.equal(typeof B.decide, 'function');
  assert.equal(pipeline.decide, B.decide);
  assert.equal(pipeline.normalizeQuestions, B.normalizeQuestions);
  assert.equal(pipeline.renumber, B.renumber);
  assert.equal(render.mustAnswer, B.mustAnswer);
  assert.equal(grillRun.decide, B.decide);
  assert.equal(grillRun.normalizeQuestions, B.normalizeQuestions);
});

test('decide：沒回時 default 只寫選項代號（"A"）也要換成該選項的文字，不能只留一個字母', () => {
  const q = { id: 'Q1', question: '格式？', reversible: true, blocks: [], options: [{ key: 'A', text: 'UTF-8 CSV', recommended: true }, { key: 'B', text: 'JSON', recommended: false }] };
  const at = (def) => B.decide({ ...q, default: def }, undefined, { by: '預設', auto: false, date: '12-02' });
  assert.deepEqual([at('B').choice, at('B').text], ['B', 'JSON']);
  assert.deepEqual([at('A').choice, at('A').text], ['A', 'UTF-8 CSV']);
  assert.deepEqual([at('JSON').choice, at('JSON').text], ['B', 'JSON'], '寫選項文字照舊');
  assert.deepEqual([at('').choice, at('').text], ['A', 'UTF-8 CSV'], '沒寫 default 照建議');
  assert.deepEqual([at('用 JSON，另附說明').choice, at('用 JSON，另附說明').text], ['', '用 JSON，另附說明'], '自由文字照原文、不對到選項代號');
});

// node --test v2/test/t033-merge.test.js — T-033 S3：normalizeMerged、concatScans、單一角度排序與查核後移出
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeMerged, concatScans, orderSingleAngle, stripSingleAngle, applyFactChecks } from '../core/spec/flow/pipeline.js';
import { factCheckPrompt } from '../core/spec/flow/prompts.js';
import * as S from '../core/spec/flow/schemas.js';
import { baseRun, baseScanOut, withFlag } from './t033-angles.fixture.js';

const FC_BASE = fs.readFileSync(fileURLToPath(new URL('./fixtures/t033-factcheck-prompt-483e6b3.txt', import.meta.url)), 'utf8');
const ARR_KEYS = ['impacts', 'tests', 'structure', 'projectSync', 'testability', 'recentChanges', 'facts', 'docsMismatch', 'questions', 'paths'];
const q = (id, question, opts = []) => ({ id, question, background: '', options: opts });

test('AC5.2 合併項目缺 singleAngle 或值不是 true 時當成 false，questions id 唯一化且 recommended 收斂', () => {
  const raw = {
    impacts: [{ where: 'a.js:1', finding: 'x', singleAngle: true }, { where: 'b.js:1', finding: 'y' }, { where: 'c.js:1', finding: 'z', singleAngle: 'true' }],
    questions: [
      q('Q1', '甲', [{ key: 'A', text: 'a', recommended: true }, { key: 'B', text: 'b', recommended: true }]),
      q('Q1', '乙', [{ key: 'A', text: 'a', recommended: false }, { key: 'B', text: 'b', recommended: true }]),
    ],
  };
  const copy = JSON.parse(JSON.stringify(raw));
  const out = normalizeMerged(raw);
  assert.deepEqual(raw, copy, '輸入不被改動');
  assert.deepEqual(out.impacts.map((x) => x.singleAngle), [true, false, false]);
  for (const k of ARR_KEYS) assert.ok(Array.isArray(out[k]), k);
  assert.deepEqual(out.facts, []); assert.deepEqual(out.paths, []);
  assert.deepEqual(out.questions.map((x) => x.id), ['Q1', 'Q2']);
  assert.deepEqual(out.questions[0].options.map((o) => o.recommended), [true, false]);
  assert.deepEqual(out.questions[1].options.map((o) => o.recommended), [false, true]);
  assert.equal(normalizeMerged(undefined).questions.length, 0);
});

test('AC6.1 單一角度項目在查核前排到前面並標記，查核後移到 scan.out.singleAngle', () => {
  const merged = normalizeMerged(withFlag(baseScanOut(), { facts: [2], impacts: [1] }));
  const ordered = orderSingleAngle(merged);
  assert.notEqual(ordered, merged);
  assert.deepEqual(ordered.facts.map((f) => f.q), ['設定在哪？', '誰呼叫 a？', '有快取嗎？']);
  assert.deepEqual(ordered.impacts.map((f) => f.where), ['d.js:2', 'a.js:1']);
  const run = baseRun(); run.steps.scan.out = ordered;
  const p = factCheckPrompt(run, S.FACTCHECK);
  assert.ok(p.includes('單一角度的項目優先驗'));
  assert.ok(!p.includes('singleAngle'));
  const lines = p.split('\n').filter((l) => l.startsWith('［單一角度］'));
  assert.equal(lines.length, 2, '恰好 2 行以標記開頭的項目');
  for (const l of lines) assert.match(l, /［單一角度］/);
  const kept = applyFactChecks(ordered, [{ target: 'fact', index: 0, claim: 'c', verdict: '錯', correct: '更正F', evidence: 'e.js:1' }, { target: 'impact', index: 0, claim: 'c', verdict: '錯', correct: '更正I', evidence: '' }]);
  assert.equal(kept.length, 2);
  assert.equal(ordered.facts[0].answer, '更正F'); assert.equal(ordered.impacts[0].finding, '更正I');
  const r = stripSingleAngle(ordered);
  for (const x of [...r.out.facts, ...r.out.impacts]) assert.ok(!('singleAngle' in x));
  assert.deepEqual(r.singleAngle, { facts: [0], impacts: [0] });
  assert.ok('singleAngle' in ordered.facts[0], '輸入不被改動');
});

test('AC6.2 沒有單一角度項目時查核提示詞和基準相同、不含 singleAngle，且 singleAngle 為空', () => {
  const merged = withFlag(baseScanOut(), {});
  const ordered = orderSingleAngle(merged);
  assert.deepEqual(ordered, merged);
  const run = baseRun(); run.steps.scan.out = ordered;
  const p = factCheckPrompt(run, S.FACTCHECK);
  assert.equal(p, FC_BASE);
  assert.ok(!p.includes('singleAngle') && !p.includes('［單一角度］'));
  assert.deepEqual(stripSingleAngle(ordered).singleAngle, { facts: [], impacts: [] });
  const r2 = baseRun(); r2.steps.scan.out = baseScanOut();
  assert.equal(factCheckPrompt(r2, S.FACTCHECK), FC_BASE, '完全沒有欄位也相同');
});

test('AC8.1 程式串接備援照角度順序串接、依規則去重保留第一筆、questions id 唯一', () => {
  const opt = (r) => [{ key: 'A', text: 'a', recommended: r }, { key: 'B', text: 'b', recommended: r }];
  const A = {
    impacts: [{ where: ' a.js:1 ', finding: 'x', tag: 'A' }],
    facts: [{ q: 'fa', answer: '1', evidence: 'e' }],
    questions: [q('Q1', '同一題', opt(true)), q('Q3', 'A 的 Q3', [])],
    docsMismatch: [{ doc: 'd1', mismatch: 'm1' }, { doc: 'd2', mismatch: 'm2' }],
    paths: ['a.js'], reversible: { answer: '能', why: 'A' }, size: 'S',
  };
  const B = {
    impacts: [{ where: 'a.js:1', finding: 'x ', tag: 'B' }, { where: 'b.js:2', finding: 'y' }],
    facts: [{ q: 'fb', answer: '2', evidence: 'e' }],
    questions: [q('Q1', ' 同一題 ', opt(true)), q('Q3', 'B 的 Q3', opt(true))],
    docsMismatch: [{ doc: 'd1', mismatch: 'm1' }, { doc: 'd2', mismatch: 'm2x' }],
    paths: ['b.js'], reversible: { answer: '不能', why: 'B' }, size: 'L',
  };
  const out = normalizeMerged(concatScans([A, B]));
  assert.equal(out.impacts.length, 2);
  assert.equal(out.impacts[0].tag, 'A');
  assert.deepEqual(out.questions.map((x) => x.question), ['同一題', 'A 的 Q3', 'B 的 Q3']);
  assert.equal(out.questions.length, 3, '文字相同只留 A；id 相同文字不同的各留');
  assert.equal(new Set(out.questions.map((x) => x.id)).size, 3);
  for (const x of out.questions) assert.ok(x.options.filter((o) => o.recommended).length <= 1);
  assert.equal(out.docsMismatch.length, 3);
  assert.deepEqual(out.facts.map((f) => f.q), ['fa', 'fb']);
  assert.deepEqual(out.paths, ['a.js', 'b.js']);
  assert.deepEqual(out.reversible, A.reversible); assert.equal(out.size, 'S');
  for (const x of [...out.impacts, ...out.facts]) assert.equal(x.singleAngle, false);
});

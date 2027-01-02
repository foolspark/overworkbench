// node --test v2/test/spec-falsify.test.js — AC 的失敗情況（falsify）與 spec 開頭的「人讀重點」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintSpec, renderSpec, renderOutline, stripDigest } from '../core/spec/flow/render.js';
import { CHECKLIST, FALSIFY, detailPrompt, reviewPrompt, polishPrompt } from '../core/spec/flow/prompts.js';
import * as S from '../core/spec/flow/schemas.js';
import { parseSpec, modelHint } from '../core/spec/toolchain/card.js';

const ac = (id, req, kind, extra = {}) => ({ id, req, kind, given: 'g', when: 'w', then: `then ${id}`, test: `${id} x`, ...extra });
const spec = (withFalsify = true) => {
  const f = (id) => (withFalsify ? { falsify: `${id} 開工時測試是紅的：回傳舊值` } : {});
  return {
    title: 't', summary: '',
    requirements: [{ id: 'R1', text: 'a' }, { id: 'R2', text: 'b' }],
    acceptance: [ac('AC1.1', 'R1', '正向', f('AC1.1')), ac('AC1.2', 'R1', '邊界', f('AC1.2')), ac('AC2.1', 'R2', '正向', f('AC2.1')), ac('AC2.2', 'R2', '失敗', f('AC2.2'))],
    outOfScope: [{ text: '不改匯出格式', why: '另開 ticket' }],
    baseline: [{ id: 'B1', text: 'old', where: 'src/a.ts:1', verify: 'test' }],
    impactMap: [{ req: 'R1', where: 'src/a.ts:12', contact: '舊流程', risk: '中', evidence: '' }],
    slices: [{ id: 'S1', title: '純邏輯', acs: ['AC1.1', 'AC1.2'], blockedBy: [], isolation: '' }, { id: 'S2', title: '接上路由', acs: ['AC2.1', 'AC2.2'], blockedBy: ['S1'], isolation: '' }],
    assumptions: [{ text: '量不大', confidence: '待查證' }], commitExample: 'feat: x [T-1 AC1.1]',
  };
};
const run = () => ({
  input: { ticketId: 'T-1', raw: 'x', mode: 'gate', model: 'opus', source: {} },
  steps: { classify: { out: { title: 't', restate: '重述', goalRestated: '做完後匯出不再逾時', requirements: [] } }, scan: { out: { size: 'M' } }, plan: { out: { title: 't' } } },
  decisions: [{ id: 'D1', q: 'Q1', question: '問', text: '答', by: 'AI', date: '12-29', basis: '照建議', assumed: true }],
});
const FALSIFY_ITEM = '每條驗收條件都寫得出失敗情況';
const item = (l) => l.find((x) => x.item === FALSIFY_ITEM);

// ── 失敗情況 ──
test('schema：AC 必填 falsify（細分、舊草案、修訂共用同一份）', () => {
  for (const sc of [S.PLAN, S.PATCH]) {
    const items = sc.properties.acceptance.items;
    assert.ok(items.properties.falsify, 'falsify 欄位');
    assert.ok(items.required.includes('falsify'), '必填');
  }
});

test('提示詞：細分帶失敗情況規則，補細節會補含糊的失敗情況，第 5 步審查清單有這一項', () => {
  assert.ok(FALSIFY.includes('開工前就已經成立') && FALSIFY.includes('要靠別的切片的工作才成立') && FALSIFY.includes('只把需求重講一遍'));
  assert.ok(detailPrompt(run(), {}).includes(FALSIFY));
  assert.ok(polishPrompt(run(), spec(), {}).includes('失敗情況（falsify）寫得含糊'));
  const c = CHECKLIST.find((x) => x.startsWith('失敗情況：'));
  assert.ok(c && c.includes('？'), '是判斷問句');
  assert.ok(reviewPrompt(run(), '# SPEC', {}, { title: '［步驟 5／自我審查］', notes: 'spec' }).includes(c));
});

test('lint：舊 spec 的 AC 沒有 falsify 欄位時不加這一項（輸出和以前相同）', () => {
  const l = lintSpec(spec(false));
  assert.equal(item(l), undefined);
});

test('lint：每條都寫了失敗情況就通過', () => {
  assert.equal(item(lintSpec(spec())).ok, true);
});

test('lint：失敗情況空白或只重抄 Then 都算沒寫，列出 AC 編號', () => {
  const s = spec();
  s.acceptance[1].falsify = '  ';
  s.acceptance[3].falsify = s.acceptance[3].then;
  const it = item(lintSpec(s));
  assert.equal(it.ok, false);
  assert.match(it.note, /AC1\.2/);
  assert.match(it.note, /AC2\.2/);
  assert.doesNotMatch(it.note, /AC1\.1/);
});

test('render：失敗情況印在 AC 底下、測試之前，派工卡的 AC 全文帶得到', () => {
  const md = renderSpec(run(), spec(), { meta: { version: 'v1', date: '2026-12-29' } });
  const block = md.split('## 驗收條件\n')[1].split('\n## ')[0].split('\n');
  const i = block.findIndex((l) => l.startsWith('- **AC1.1**'));
  assert.equal(block[i + 1], '  - 失敗情況：AC1.1 開工時測試是紅的：回傳舊值');
  assert.equal(block[i + 2], '  - 測試：`AC1.1 x`');
  const p = parseSpec(md);
  assert.ok(p.acceptance.find((a) => a.id === 'AC1.1').text.includes('失敗情況：AC1.1'));
});

test('render：舊 spec 沒有失敗情況就不印這一行', () => {
  const md = renderSpec(run(), spec(false), { meta: { version: 'v1', date: '2026-12-29' } });
  assert.ok(!md.includes('失敗情況：'));
});

test('模型建議：失敗情況裡提到畫面字眼不影響純邏輯切片派 sonnet', () => {
  const s = spec();
  s.acceptance[0].falsify = '畫面上的按鈕沒有變化代表沒做到';
  const p = parseSpec(renderSpec(run(), s, { meta: { version: 'v1', date: '2026-12-29' } }));
  assert.equal(modelHint(p, 'S1').model, 'sonnet');
});

// ── 人讀重點 ──
const digest = (md) => md.split('## 人讀重點\n')[1].split('\n## ')[0].split('\n').filter(Boolean);

test('人讀重點：在收件之前，列目標、規模、不做什麼、切片與擋住關係、還沒確認的事', () => {
  const md = renderSpec(run(), spec(), { meta: { version: 'v1', date: '2026-12-29' } });
  assert.ok(md.indexOf('## 人讀重點') < md.indexOf('## 收件'));
  const d = digest(md);
  assert.match(d[0], /^> 人審先讀這段/);
  assert.ok(d.includes('- 目標：做完後匯出不再逾時'));
  assert.ok(d.includes('- 規模：需求 2 條、驗收條件 4 條、不做 1 項、切片 2 片'));
  assert.ok(d.includes('  - 不改匯出格式'), '不做什麼只列項目，理由留在正文');
  assert.ok(!d.some((l) => l.includes('另開 ticket')));
  assert.ok(d.includes('  - S1 純邏輯（AC 2 條；擋：無）'));
  assert.ok(d.includes('  - S2 接上路由（AC 2 條；擋：S1）'));
  assert.ok(d.includes('- 還沒確認：1 題照 AI 建議帶過、1 條假設信心低或待查證，見「假設與待確認」'));
});

test('人讀重點：沒有目標重述時用一句話重述；沒有不做什麼、沒有待確認時照實寫', () => {
  const r = run();
  delete r.steps.classify.out.goalRestated;
  r.decisions = [];
  const s = spec();
  s.outOfScope = [];
  s.assumptions = [];
  const d = digest(renderSpec(r, s, { meta: { version: 'v1', date: '2026-12-29' } }));
  assert.ok(d.includes('- 目標：重述'));
  assert.ok(d.includes('- 不做什麼：（無）'));
  assert.ok(!d.some((l) => l.startsWith('- 還沒確認')));
});

// 人拍板的地方是第 4 步大綱，所以大綱也帶；送 AI 審查與調整出題前拿掉
const outline = () => ({ title: 't', summary: '', requirements: [{ id: 'R1', text: 'a' }], outOfScope: [{ text: '不改匯出格式', why: '另開 ticket' }], impact: [], risks: [], baseline: [], slices: [{ id: 'S1', title: '純邏輯' }, { id: 'S2', title: '接上路由' }], assumptions: [{ text: '量不大', confidence: '低' }], acEstimate: 12, escapes: [] });

test('人讀重點（大綱）：在目標之前，規模帶 AC 估計數，切片只列標題，不重複目標', () => {
  const md = renderOutline(run(), outline(), { meta: {} });
  assert.ok(md.indexOf('## 人讀重點') < md.indexOf('## 目標'));
  const d = digest(md);
  assert.ok(d.includes('- 規模：需求 1 條、驗收條件約 12 條（估計）、不做 1 項、切片 2 片'));
  assert.ok(d.includes('  - 不改匯出格式'));
  assert.ok(d.includes('  - S1 純邏輯') && d.includes('  - S2 接上路由'));
  assert.ok(!d.some((l) => l.startsWith('- 目標')), '目標緊接在下一段');
  assert.ok(d.includes('- 還沒確認：1 題照 AI 建議帶過、1 條假設信心低或待查證，見「假設」'));
});

test('stripDigest：拿掉人讀重點整段、其他段落原樣；沒有這段或不是字串時原樣回傳', () => {
  const md = renderOutline(run(), outline(), { meta: {} });
  const s = stripDigest(md);
  assert.ok(!s.includes('## 人讀重點') && !s.includes('人審先讀這段'));
  assert.equal(s, md.replace(md.slice(md.indexOf('\n## 人讀重點\n'), md.indexOf('\n## 目標\n')), ''));
  assert.equal(stripDigest(s), s);
  assert.equal(stripDigest(undefined), undefined);
});

test('人讀重點：送審草稿不帶（審查讀正文），派工卡解析的切片與不做什麼照舊', () => {
  assert.ok(!renderSpec(run(), spec(), { forReview: true }).includes('## 人讀重點'));
  const p = parseSpec(renderSpec(run(), spec(), { meta: { version: 'v1', date: '2026-12-29' } }));
  assert.deepEqual(p.slices.map((x) => [x.id, x.acs, x.blockedBy]), [['S1', ['AC1.1', 'AC1.2'], []], ['S2', ['AC2.1', 'AC2.2'], ['S1']]]);
  assert.deepEqual(p.outOfScope, ['- 不改匯出格式 — 理由：另開 ticket']);
});

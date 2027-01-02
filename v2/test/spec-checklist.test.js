// node --test v2/test/spec-checklist.test.js — 審查清單（T-007 S4 改成判斷方法；T-015 R5 判準改到需求層級，併進第 4 步的自我審查）
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKLIST, reviewPrompt, patchPrompt } from '../core/spec/flow/prompts.js';
import { renderSpec, lintSpec, baselineLines } from '../core/spec/flow/render.js';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-chk-')); });
after(() => { delete process.env.FAKE_FIX; fs.rmSync(tmp, { recursive: true, force: true }); });

test('AC4.1 審查清單是需求層級的判斷問句（T-015 R5）', () => {
  assert.ok(CHECKLIST.length >= 7);
  for (const [i, t] of CHECKLIST.entries()) assert.ok(/？/.test(t), `第 ${i + 1} 條不是判斷問句：${t}`);
  assert.ok(CHECKLIST[0].includes('需求方拿到的結果'), '判準在需求層級');
  assert.ok(CHECKLIST.some((x) => x.startsWith('規模：') && x.includes('只做一層') && !x.includes('40 條')), '審查只判切片分層，AC 條數交給程式檢查');
  const p = reviewPrompt({ input: {} }, '# SPEC', {});
  assert.ok(p.startsWith('［步驟 4／自我審查］'), '併進第 4 步');
  for (const t of CHECKLIST) assert.ok(p.includes(t), '提示詞列出每一條');
  for (const k of ['不問人', 'escapes', '不能回頭、會改變需求方拿到的結果、決策紀錄沒有答案']) assert.ok(p.includes(k), k);
});

// T-016 D7：定稿不再印「附錄：定案審查原文」，審查原文留在執行紀錄 steps.spec.review
test('AC4.2 新清單進到第 5 步審查的執行紀錄', async () => {
  const project = path.join(tmp, 'proj');
  fs.mkdirSync(project, { recursive: true });
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '0';
  process.env.FAKE_FIX = '1'; // 第 4 步大綱審查回一個修正 → 修訂
  const store = createStore(path.join(tmp, 'data'));
  const engine = createEngine({ store, runClaude });
  const run = engine.start({ raw: 'x', source: {}, project, ticketId: 'T-1', mode: 'auto', model: 'haiku', owner: '' });
  let r;
  for (let i = 0; i < 600; i++) { r = store.loadRun(run.id); if (r.status !== 'running' && !engine.active.has(run.id)) break; await new Promise((s) => setTimeout(s, 30)); }
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.steps.spec.review.checklist.map((c) => c.item), CHECKLIST, '第 5 步審查回新清單文字，條數等於 CHECKLIST.length');
  assert.ok(!fs.readFileSync(r.result.file, 'utf8').includes('附錄：定案審查原文'), '定稿不印審查原文');
});

test('AC4.3 舊清單照存的顯示', () => {
  const OLD = ['每條驗收條件都能用是／否判定，而且有正向和邊界兩種案例（S 規模或原型先行可以只有正向）', '「不做什麼」寫了，而且每條有理由'];
  const fx = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'spec-run-old.json'), 'utf8'));
  // T-016：附錄拿掉，沒過的清單項在定案審查段照存的文字列 ❌
  const review = { ...fx.steps.review.out, checklist: OLD.map((item) => ({ item, pass: false, note: '' })) };
  const md = renderSpec(fx, fx.steps.spec.out, { review, meta: { version: 'v1', date: '2026-11-24' } });
  for (const t of OLD) assert.ok(md.includes(`- ❌ ${t}｜未通過`), '照存的舊文字');
  for (const t of CHECKLIST) assert.ok(!md.includes(t), '不會換成新清單');
});

// 第 5 步審查來回不過的回歸：AI 審查管 AC 上限、程式檢查管正向＋邊界，修訂每輪只看到一邊，就在 40／41 條之間來回
const scaled = (n, perSlice = 8) => {
  const acceptance = [], requirements = [];
  for (let r = 1; acceptance.length < n; r++) {
    requirements.push({ id: `R${r}` });
    for (const kind of ['正向', '邊界']) if (acceptance.length < n) acceptance.push({ id: `AC${r}.${kind === '正向' ? 1 : 2}`, req: `R${r}`, kind });
  }
  const slices = [];
  for (let i = 0; i < acceptance.length; i += perSlice) slices.push({ id: `S${slices.length + 1}`, acs: acceptance.slice(i, i + perSlice).map((a) => a.id) });
  return { requirements, acceptance, slices, outOfScope: [{ what: 'x', why: 'y' }] };
};
const scaleItem = (l) => l.find((x) => x.item.startsWith('AC 總數參考值'));
// 新格式：每條需求一條正向 AC，邊界寫成檢查點
const checked = (nReq) => {
  const requirements = [], acceptance = [];
  for (let r = 1; r <= nReq; r++) {
    requirements.push({ id: `R${r}` });
    acceptance.push({ id: `AC${r}.1`, req: `R${r}`, kind: '正向', checks: [{ kind: '邊界', text: '空清單 → 顯示提示' }] });
  }
  const slices = [];
  for (let i = 0; i < acceptance.length; i += 8) slices.push({ id: `S${slices.length + 1}`, acs: acceptance.slice(i, i + 8).map((a) => a.id) });
  return { requirements, acceptance, slices, outOfScope: [{ what: 'x', why: 'y' }] };
};

test('AC 總數只提示不擋：超過參考值列 ⚠ 但算通過，全做的決策不影響；切片超過 8 條仍擋', () => {
  assert.equal(scaleItem(lintSpec(scaled(40), { size: 'L' })), undefined, '沒超過不多一列（舊 lint 輸出不變）');
  const over = scaleItem(lintSpec(scaled(42), { size: 'L' }));
  assert.equal(over.ok, true); assert.equal(over.warn, true); assert.match(over.note, /42 條，超過參考值 2 條（只提示，不擋）/);
  const split = [{ id: 'D1', question: '規模超過上限，要不要拆？', text: '拆：必要版 R1～R10' }];
  assert.equal(scaleItem(lintSpec(scaled(42), { size: 'L', decisions: split })).ok, true, '決策怎麼選都不擋');
  const fat = lintSpec(scaled(10, 10), { size: 'M' }).find((x) => x.item === '每個切片最多 8 條 AC');
  assert.equal(fat.ok, false); assert.match(fat.note, /S1（10 條）/);
});

test('邊界／失敗寫成 AC 底下的檢查點就算數，舊格式另開成 AC 的照樣算；空白檢查點不算', () => {
  const both = (spec) => lintSpec(spec, { size: 'M' }).find((x) => x.item === '每條需求都有正向和邊界（或失敗）案例');
  assert.equal(both(checked(3)).ok, true, '檢查點算邊界');
  assert.equal(both(scaled(6)).ok, true, '舊格式另開 AC 照樣算');
  const blank = checked(2); blank.acceptance[1].checks = [{ kind: '失敗', text: ' ' }];
  const r = both(blank); assert.equal(r.ok, false); assert.match(r.note, /缺：R2/);
  const none = checked(1); delete none.acceptance[0].checks;
  assert.equal(both(none).ok, false, '沒有 checks 欄位也沒有邊界 AC 就缺');
});

test('檢查點印在 AC 底下、失敗情況之前；schema 的 AC 種類只剩正向與原型確認', async () => {
  const { PLAN } = await import('../core/spec/flow/schemas.js');
  const ac = PLAN.properties.acceptance.items;
  assert.deepEqual(ac.properties.kind.enum, ['正向', '原型確認']);
  assert.deepEqual(ac.properties.checks.items.properties.kind.enum, ['邊界', '失敗']);
  assert.ok(ac.required.includes('checks'));
  const fx = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'spec-run-old.json'), 'utf8'));
  const spec = { ...fx.steps.spec.out, acceptance: [{ id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: 't', falsify: 'f', test: 'AC1.1 x', checks: [{ kind: '失敗', text: '逾時 → 顯示重試' }, { kind: '邊界', text: '' }] }] };
  const md = renderSpec(fx, spec, { meta: { version: 'v1', date: '2026-11-24' } });
  const i = md.indexOf('- **AC1.1**（正向）'), c = md.indexOf('  - 檢查點（失敗）：逾時 → 顯示重試'), f = md.indexOf('  - 失敗情況：f');
  assert.ok(i > 0 && c > i && f > c, JSON.stringify([i, c, f]));
  assert.ok(!md.includes('檢查點（邊界）：'), '空白檢查點不印');
});

test('第 5 步修訂每一輪都帶正向＋邊界檢查點硬限制，不論這輪沒過哪一條；永遠不帶 AC 總數', () => {
  const run = { input: {}, decisions: [], steps: {} };
  for (const lint of [[{ ok: false, item: '每條需求都有正向和邊界（或失敗）案例', note: '缺：R11' }], [], lintSpec(scaled(42), { size: 'L' })]) {
    const p = patchPrompt(run, scaled(42), { fixes: [] }, lint, {}, { size: 'L' });
    assert.ok(!/40 條|上限 \d+ 條|AC 總數|參考值/.test(p), '不出現總數');
    assert.ok(p.includes('寫在那條需求的 AC 的 checks 裡，不要另開 AC'), '帶正向＋邊界檢查點');
    assert.ok(p.includes('每個切片最多 8 條 AC'), '帶每片上限');
  }
});

test('CC-100 細分、補細節、草案提示詞不出現 AC 總數上限數字，每片 8 條仍保留；AC 規則要求邊界寫成檢查點', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const run = { input: { raw: 'x', source: {}, ticketId: 'T-1' }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'L' } }, plan: { out: {} } }, decisions: [] };
  const limit = /10 條|25 條|40 條|規模上限|AC 總數/;
  for (const [name, p] of [['detail', P.detailPrompt(run, {}, {})], ['plan', P.planPrompt(run, {})], ['polish', P.polishPrompt(run, scaled(40), {})]]) {
    assert.ok(!limit.test(p), `${name} 不帶總數上限`);
  }
  assert.match(P.detailPrompt(run, {}, {}), /每個切片最多 8 條 AC/);
  for (const p of [P.detailPrompt(run, {}, {}), P.planPrompt(run, {})]) assert.ok(p.includes('邊界與失敗情境寫成那條 AC 的檢查點'), '邊界寫成檢查點');
});

test('CC-100 有大綱估的條數時細分拿它當參考、不寫上限數字；修訂不再拿它壓條數', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const { OUTLINE } = await import('../core/spec/flow/schemas.js');
  assert.equal(OUTLINE.properties.acEstimate.type, 'integer', '大綱要估 AC 條數');
  const op = P.outlinePrompt({ input: { raw: 'x', source: {}, ticketId: 'T-1' }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'L' } } }, decisions: [] }, {});
  assert.ok(op.includes('acEstimate：估第 5 步要寫幾條 AC') && op.includes('不算條數'), '估條數時檢查點不算');
  const run = { input: { raw: 'x', source: {}, ticketId: 'T-1' }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'L' } }, plan: { out: { acEstimate: 32 } } }, decisions: [] };
  const limit = /40 條|規模上限|AC 總數/;
  const d = P.detailPrompt(run, {}, {});
  assert.ok(d.includes('大綱估這份約 32 條 AC'), '細分帶估的條數');
  assert.ok(!limit.test(d), '細分仍不帶上限');
  assert.ok(P.detailPrompt(run, {}, { outline: { acEstimate: 20 } }).includes('約 20 條'), '補充過的大綱優先');
  const draft = scaled(77);
  const p = patchPrompt(run, draft, { fixes: [] }, lintSpec(draft, { size: 'L' }), {}, { size: 'L' });
  assert.ok(!p.includes('往約 32 條收') && !p.includes('32 條') && !limit.test(p), '修訂不帶目標條數');
});

// ── CC-102：第 2 步四類必查事實（既有測試連帶、結構事實、專案管線連帶、測試可行性）──
const mustRun = (scan = {}) => ({ input: { raw: 'x', source: {}, ticketId: 'T-1', mode: 'gate' }, notes: [], steps: { classify: { out: { requirements: [{ id: 'R1', text: 'r' }] } }, scan: { out: { size: 'M', ...scan } }, plan: { out: {} } }, decisions: [] });
const MUST = {
  tests: [{ where: 'Tests/SceneGuard.cs', covers: '場景守護', guards: '整份 Match.unity diff（Tests/SceneGuard.cs:40）', breaksWhen: 'R1 改暫停頁就紅' }],
  structure: [{ where: 'UI/Pause.prefab:12', fact: '區網與線上共用同一組按鈕、Explicit 導覽', limits: '不能只改線上' }],
  projectSync: [{ trigger: '新增字串 key', files: 'Loc/zh.csv、Loc/en.csv', tool: 'tools/sort-loc 會重排整檔', evidence: 'Tests/LocCount.cs:8' }],
  testability: [{ req: 'R1', layer: 'EditMode', precedent: '無先例', how: '改原始碼斷言' }],
};

test('CC-102 掃描 schema 與提示詞要求四類必查事實，專案沒有才回空陣列', async () => {
  const { SCAN, FACTCHECK } = await import('../core/spec/flow/schemas.js');
  const P = await import('../core/spec/flow/prompts.js');
  for (const k of ['structure', 'projectSync', 'testability']) assert.ok(SCAN.required.includes(k), k);
  assert.deepEqual(SCAN.properties.tests.items.required, ['where', 'covers', 'guards', 'breaksWhen']);
  for (const t of ['test', 'structure', 'sync', 'testability']) assert.ok(FACTCHECK.properties.checks.items.properties.target.enum.includes(t), t);
  const p = P.scanPrompt(mustRun(), { gitLog: '', head: 'abc', recall: [] }, {});
  for (const k of ['四類必查事實（專案有這類東西才查', 'grep 測試目錄', '讀到斷言那一行', '比對整份場景或整份檔案', '目標元件掛在哪個物件', '和誰共用', '導覽或排版模式', '引用方向', '專案管線連帶（projectSync）', '要跑哪個工具', '無先例']) assert.ok(p.includes(k), k);
});

test('CC-102 事實查核把四類每一筆列入必驗；掃描沒有時提示詞不變', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const p = P.factCheckPrompt(mustRun({ facts: [], impacts: [], questions: [], ...MUST }), {});
  for (const k of ['既有測試連帶（target＝test）', '結構事實（target＝structure）', '專案管線連帶（target＝sync）', '測試可行性（target＝testability）', '每一筆都要驗', 'Tests/SceneGuard.cs', 'Explicit 導覽']) assert.ok(p.includes(k), k);
  const bare = P.factCheckPrompt(mustRun({ facts: [{ q: 'q', answer: 'a', evidence: 'e' }] }), {});
  assert.ok(!bare.includes('target＝test') && !bare.includes('每一筆都要驗'));
});

test('CC-102 事實查核的更正套回四類欄位', async () => {
  const { applyFactChecks } = await import('../core/spec/flow/pipeline.js');
  const out = JSON.parse(JSON.stringify(MUST));
  const kept = applyFactChecks(out, [
    { target: 'test', index: 0, claim: 'c', verdict: '錯', correct: '只比對列數', evidence: 'x:1' },
    { target: 'structure', index: 0, claim: 'c', verdict: '不確定', correct: 'Manager 掛在設定頁根', evidence: '' },
    { target: 'sync', index: 0, claim: 'c', verdict: '錯', correct: '只有 Loc/zh.csv', evidence: '' },
    { target: 'testability', index: 0, claim: 'c', verdict: '錯', correct: 'Tests/Host.cs:3 有先例', evidence: '' },
    { target: 'test', index: 5, claim: 'c', verdict: '錯', correct: 'x', evidence: '' },
  ]);
  assert.equal(kept.length, 4, '超出範圍的丟掉');
  assert.equal(out.tests[0].guards, '只比對列數');
  assert.equal(out.structure[0].fact, 'Manager 掛在設定頁根');
  assert.equal(out.projectSync[0].files, '只有 Loc/zh.csv');
  assert.equal(out.testability[0].precedent, 'Tests/Host.cs:3 有先例');
});

test('CC-102 草案與細分帶四類事實與用法；spec 本文輸出結構事實、管線連帶、測試可行性', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const run = mustRun(MUST);
  for (const [name, p] of [['plan', P.planPrompt(run, {})], ['detail', P.detailPrompt(run, {}, {})], ['outline', P.outlinePrompt(run, {})]]) {
    for (const k of ['"structure"', '"projectSync"', '"testability"', '"breaksWhen"']) assert.ok(p.includes(k), `${name} ${k}`);
  }
  for (const p of [P.planPrompt(run, {}), P.detailPrompt(run, {}, {})]) assert.ok(p.includes('排進最早會讓它紅的那一片'));
  assert.ok(!P.planPrompt(mustRun(), {}).includes('"structure"'), '掃描沒有時不帶空欄位');
  const md = renderSpec(run, scaled(3), { meta: { version: 'v1' } });
  for (const k of ['## 結構事實', '區網與線上共用同一組按鈕、Explicit 導覽｜限制：不能只改線上', '## 專案管線連帶', '工具：tools/sort-loc 會重排整檔', '## 測試可行性', 'R1 EditMode：無先例｜測法：改原始碼斷言', '｜守：整份 Match.unity diff', '｜會紅：R1 改暫停頁就紅']) assert.ok(md.includes(k), k);
  assert.ok(md.indexOf('## 結構事實') < md.indexOf('## 相關測試') && md.indexOf('## 相關測試') < md.indexOf('## 變更紀錄'));
});

test('單行化：大量空白不會讓正規式回溯到平方時間（CodeQL polynomial-redos），輸出照舊', () => {
  assert.equal(baselineLines({ id: 'B1', text: ' a \r\n\n  b\t\n c ' })[0], '- **B1** a b c');
  assert.equal(baselineLines({ id: 'B1', text: 'a  b' })[0], '- **B1** a  b', '行內空白不動');
  const t0 = performance.now();
  baselineLines({ id: 'B1', text: ' '.repeat(100000) + 'x' });
  assert.ok(performance.now() - t0 < 500, `花了 ${Math.round(performance.now() - t0)}ms`);
});

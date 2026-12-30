// node --test v2/test/spec-checklist.test.js — 審查清單（T-007 S4 改成判斷方法；T-015 R5 判準改到需求層級，併進第 4 步的自我審查）
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKLIST, reviewPrompt, patchPrompt } from '../core/spec/flow/prompts.js';
import { renderSpec, lintSpec } from '../core/spec/flow/render.js';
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
const scaleItem = (l) => l.find((x) => x.item.startsWith('AC 總數在規模上限內'));

test('規模閘門由程式檢查：超過上限才列出、決策選了全做放行、切片超過 8 條也擋', () => {
  assert.equal(scaleItem(lintSpec(scaled(40), { size: 'L' })), undefined, '沒超標不多一列（舊 lint 輸出不變）');
  const over = scaleItem(lintSpec(scaled(42), { size: 'L' }));
  assert.equal(over.ok, false); assert.match(over.note, /42 條，超過 2 條/);
  const all = [{ id: 'D1', question: '規模超過上限，要不要拆？', text: '全做' }];
  assert.equal(scaleItem(lintSpec(scaled(42), { size: 'L', decisions: all })).ok, true, '全做放行');
  const split = [{ id: 'D1', question: '規模超過上限，要不要拆？', text: '拆：必要版 R1～R10' }];
  assert.equal(scaleItem(lintSpec(scaled(42), { size: 'L', decisions: split })).ok, false, '選了拆不放行');
  const fat = lintSpec(scaled(10, 10), { size: 'M' }).find((x) => x.item === '每個切片最多 8 條 AC');
  assert.equal(fat.ok, false); assert.match(fat.note, /S1（10 條）/);
});

test('第 5 步修訂每一輪都帶正向＋邊界硬限制，不論這輪沒過哪一條；沒超標不帶 AC 總數上限', () => {
  const run = { input: {}, decisions: [], steps: {} };
  for (const lint of [[{ ok: false, item: '每條需求都有正向和邊界（或失敗）案例', note: '缺：R11' }], []]) {
    const p = patchPrompt(run, scaled(40), { fixes: [] }, lint, {}, { size: 'L' });
    assert.ok(!/40 條|上限 \d+ 條|AC 總數/.test(p), '沒超標不出現總數上限');
    assert.ok(p.includes('邊界情境不要併進正向 AC'), '帶正向＋邊界');
    assert.ok(p.includes('同一次修訂裡先合併其他需求內重複驗同一件事的 AC'), '新增 AC 先合併重複的');
  }
});

test('CC-100 程式檢查判超過上限時，修訂才帶入「超過 N 條，請合併重複的 AC」', () => {
  const run = { input: {}, decisions: [], steps: {} };
  const draft = scaled(42), lint = lintSpec(draft, { size: 'L' });
  const p = patchPrompt(run, draft, { fixes: [] }, lint, {}, { size: 'L' });
  assert.ok(p.includes('AC 草案現在 42 條，超過 L 規模上限 40 條'), '帶目前條數與上限');
  assert.ok(p.includes('合併重複驗同一件事的 AC'), '要它合併重複的');
  assert.ok(p.includes('邊界情境不要併進正向 AC'), '同時守住正向＋邊界');
  const all = [{ id: 'D1', question: '規模超過上限，要不要拆？', text: '全做' }];
  const ok = patchPrompt(run, draft, { fixes: [] }, lintSpec(draft, { size: 'L', decisions: all }), {}, { size: 'L' });
  assert.ok(!ok.includes('超過 L 規模上限'), '決策選了全做時不帶');
});

test('CC-100 細分、補細節、草案提示詞不出現 AC 總數上限數字，每片 8 條仍保留', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const run = { input: { raw: 'x', source: {}, ticketId: 'T-1' }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'L' } }, plan: { out: {} } }, decisions: [] };
  const limit = /10 條|25 條|40 條|規模上限|AC 總數/;
  for (const [name, p] of [['detail', P.detailPrompt(run, {}, {})], ['plan', P.planPrompt(run, {})], ['polish', P.polishPrompt(run, scaled(40), {})]]) {
    assert.ok(!limit.test(p), `${name} 不帶總數上限`);
  }
  assert.match(P.detailPrompt(run, {}, {}), /每個切片最多 8 條 AC/);
});

test('CC-100 有大綱估的條數時，細分與超標修訂拿它當目標、不寫上限數字；舊 run 沒有照舊', async () => {
  const P = await import('../core/spec/flow/prompts.js');
  const { OUTLINE } = await import('../core/spec/flow/schemas.js');
  assert.equal(OUTLINE.properties.acEstimate.type, 'integer', '大綱要估 AC 條數');
  assert.ok(P.outlinePrompt({ input: { raw: 'x', source: {}, ticketId: 'T-1' }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'L' } } }, decisions: [] }, {}).includes('acEstimate：估第 5 步要寫幾條 AC'));
  const run = { input: { raw: 'x', source: {}, ticketId: 'T-1' }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'L' } }, plan: { out: { acEstimate: 32 } } }, decisions: [] };
  const limit = /40 條|規模上限|AC 總數/;
  const d = P.detailPrompt(run, {}, {});
  assert.ok(d.includes('大綱估這份約 32 條 AC'), '細分帶估的條數');
  assert.ok(!limit.test(d), '細分仍不帶上限');
  assert.ok(P.detailPrompt(run, {}, { outline: { acEstimate: 20 } }).includes('約 20 條'), '補充過的大綱優先');
  const draft = scaled(77), lint = lintSpec(draft, { size: 'L' });
  const p = patchPrompt(run, draft, { fixes: [] }, lint, {}, { size: 'L' });
  assert.ok(p.includes('AC 草案現在 77 條，程式檢查判定太多；大綱估這份約 32 條'), '超標修訂帶目標條數');
  assert.ok(p.includes('往約 32 條收') && !limit.test(p), '不寫上限數字');
  const fine = patchPrompt(run, scaled(40), { fixes: [] }, lintSpec(scaled(40), { size: 'L' }), {}, { size: 'L' });
  assert.ok(!fine.includes('32 條'), '沒超標不帶總數');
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

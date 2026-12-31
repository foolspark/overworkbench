// node --test v2/test/spec-flow.test.js — T-015：需求規格流程改回個人版。
// 五步（分類 → 詳細掃描 → 一次問完 → 草案與審查 → 寫出規格）；一次問完追問到沒有問題；過了第 3 步不再問人，漏問記成流程缺陷。
// 真的 spawn 假 claude（spec-fake-claude.js），在拋棄式 git 專案跑。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStore, UPGRADED } from '../core/spec/store.js';
import { createEngine, newRun, STEPS, DEFAULT_ASK_ROUNDS, roundPass, MAX_SPEC_REVIEWS, spentMs, stripAnsi } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { followupPrompt, envBlock, MAX_GAP_SCANS, SCAN_ANGLES } from '../core/spec/flow/prompts.js';
import { pathHistory, gitInfo } from '../core/spec/git.js';
import * as S from '../core/spec/flow/schemas.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project, store, engine, argsLog, promptLog;
const ENV_KEYS = ['FAKE_FAIL', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_STALE_VER', 'FAKE_FOLLOWUP', 'FAKE_FOLLOWUP_MUST', 'FAKE_FOLLOWUP_DUP', 'FAKE_FOLLOWUP_NODONE', 'FAKE_CONFLICT', 'FAKE_FIX', 'FAKE_ESCAPE', 'FAKE_FIX5', 'FAKE_LOW5', 'FAKE_VERIFY5', 'FAKE_FACTFIX', 'FAKE_GAP3', 'FAKE_GAP4', 'FAKE_FAIL_GAP', 'FAKE_MAXTURNS'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, o); };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-flow-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 1;\n');
  git(project, 'init', '-q'); git(project, 'add', '.'); git(project, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 2;\n');
  git(project, 'commit', '-qam', 'a 改成 2：配合匯出');
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 3;\n');
  git(project, 'commit', '-qam', 'a 改成 3');
  fs.mkdirSync(path.join(project, 'docs', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(project, 'docs', 'specs', 'T-001_匯出.md'), '# SPEC T-001\n影響 src/a.js\n## 決策紀錄\n- **D3** Q2 匯出方式 → A 一律即時下載｜企劃｜11-01｜照建議\n');
  git(project, 'add', '.'); git(project, 'commit', '-qm', 'T-001 spec');
  argsLog = path.join(tmp, 'args.log'); promptLog = path.join(tmp, 'prompt.log');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  process.env.FAKE_ARGS_LOG = argsLog;
  process.env.FAKE_PROMPT_LOG = promptLog;
  store = createStore(path.join(tmp, 'data'));
  engine = createEngine({ store, runClaude });
});
after(() => { setEnv(); delete process.env.FAKE_ARGS_LOG; delete process.env.FAKE_PROMPT_LOG; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

async function settle(id, ms = 20000) {
  const t0 = Date.now();
  for (;;) {
    const r = store.loadRun(id);
    // CC-54：關鍵題才停在一次問完結束前的確認停，這裡的測試不管那一站，直接確認
    if (r && r.status === 'waiting' && r.waiting?.confirm && !engine.active.has(id)) { engine.answer(id, {}); continue; }
    if (r && r.status !== 'running' && !engine.active.has(id)) return r;
    if (Date.now() - t0 > ms) throw new Error('等太久：' + JSON.stringify({ status: r?.status, waiting: r?.waiting, error: r?.error }));
    await new Promise((res) => setTimeout(res, 20));
  }
}
const input = (mode, ticketId, extra = {}) => ({ raw: '匯出報表很慢，有時候還會失敗。\n我們想一次匯出整年的資料。', source: {}, project, ticketId, mode, model: 'haiku', owner: '測試者', ...extra });
const readLog = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.name !== '邊界審查') : []); // CC-66：邊界審查和第 1 輪自我審查平行跑、先後不定，順序比對略過它（行為由 spec-review-gate 驗）
const calls = () => readLog(argsLog).map((c) => `${c.step}／${c.name}`);
const clearLogs = () => { fs.writeFileSync(argsLog, ''); fs.writeFileSync(promptLog, ''); };
const ALL = { Q1: { choice: 'A' }, Q2: { choice: 'B' } };

// ── S1：步驟表、schema ─────────────────────────────────────
test('AC1.1 步驟表只剩五步、名稱都是中文', () => {
  assert.deepEqual(STEPS.map((s) => s.id), ['classify', 'scan', 'ask', 'plan', 'spec']);
  assert.deepEqual(STEPS.map((s) => s.label), ['分類', '詳細掃描', '一次問完', '草案與審查', '寫出規格']);
  assert.ok(STEPS.every((s) => !/[A-Za-z]/.test(s.label)), '沒有英文名稱');
  const r = newRun({ newId: () => 'x' }, input('gate', 'T-1'));
  assert.deepEqual(Object.keys(r.steps), ['classify', 'scan', 'ask', 'plan', 'spec']);
});

test('AC5.4 schema 不再出題', () => {
  assert.ok(!('questions' in S.PLAN.properties), 'PLAN 沒有 questions');
  assert.ok('fixes' in S.REVIEW.properties && 'escapes' in S.REVIEW.properties, 'REVIEW 有 fixes、escapes');
  assert.ok(!('gaps' in S.REVIEW.properties), 'REVIEW 沒有 gaps');
});

// ── S2：詳細掃描的 how／why ──────────────────────────────────
test('AC1.2 詳細掃描三次呼叫（影響分析、事實查核、how／why），how／why 拿到路徑歷史與舊決策', async () => {
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-501')).id);
  assert.equal(r.status, 'done', r.error);
  const scans = readLog(promptLog).filter((c) => c.step === '2');
  // T-033：影響分析＝4 個角度（平行，spawn 順序不一定）→ 合併；之後事實查核、how／why
  assert.deepEqual(scans.slice(0, 4).map((c) => c.name).sort(), SCAN_ANGLES.map((a) => `影響分析・${a.name}`).sort());
  assert.deepEqual(scans.slice(4).map((c) => c.name), ['影響分析・合併', '事實查核', 'how／why']);
  const p = scans[6].prompt;
  assert.ok(p.includes('引入：') && p.includes('init'), '引入 src/a.js 的 commit');
  for (const m of ['a 改成 2：配合匯出', 'a 改成 3']) assert.ok(p.includes(m), `改動訊息全文：${m}`);
  assert.ok(p.includes('- **D3** Q2 匯出方式 → A 一律即時下載'), '舊 spec 的 D 決策');
  assert.deepEqual(r.steps.scan.out.how.map((h) => h.area), ['匯出']);
});

test('AC1.3 歷史太長時截斷', async () => {
  const h = (await pathHistory(project, ['src/a.js'], { maxChars: 50 }));
  assert.ok(h.length <= 50 + 20 && h.endsWith('…（已截斷）'), h);
  assert.ok(!(await pathHistory(project, ['src/a.js'])).includes('已截斷'));
});

test('AC1.4 和舊決策衝突的地方一定要問', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_CONFLICT: '1' });
  const id = engine.start(input('gate', 'T-502')).id;
  let r = await settle(id);
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['questions', 'ask']);
  const q = r.questions.find((x) => r.waiting.qids.includes(x.id));
  assert.match(q.question, /舊決策衝突（docs\/specs\/T-001_匯出\.md D3），要照哪一版/);
  assert.deepEqual(q.diff, { before: '匯出一律即時下載', after: '匯出單月即時下載，整年改成背景處理後通知', source: 'docs/specs/T-001_匯出.md D3', req: 'R3' }, '題卡上下對照舊決策與新設計');
  assert.deepEqual(q.options.map((o) => o.key), ['A', 'B', 'C'], '有融合做法時多一個 C');
  assert.equal(q.options[2].text, '融合：單月維持即時下載，只有整年匯出走背景處理');
  assert.equal(q.reversible, false, '一律必答');
  assert.throws(() => engine.answer(id, {}), /還有 1 題/);
  engine.answer(id, { answers: { [q.id]: { choice: 'A' } } });
  r = await settle(id);
  engine.cont(id, {});
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(md.includes('## 和舊決策的衝突') && md.includes('「匯出一律即時下載」'));
});

test('衝突題選舊、選新、選融合都能送出，決策記下選的那一版', async () => {
  for (const [choice, text] of [['A', '照這次的需求改，舊決策作廢'], ['B', '保留舊決策，這次的需求配合調整'], ['C', '融合：單月維持即時下載，只有整年匯出走背景處理']]) {
    setEnv({ FAKE_EASY: '1', FAKE_CONFLICT: '1' });
    const id = engine.start(input('gate', `T-59${choice.charCodeAt(0) - 65}`)).id;
    let r = await settle(id);
    const q = r.questions.find((x) => r.waiting.qids.includes(x.id));
    engine.answer(id, { answers: { [q.id]: { choice } } });
    r = await settle(id);
    const d = r.decisions.find((x) => x.q === q.id);
    assert.deepEqual([d.choice, d.text, d.basis], [choice, text, choice === 'C' ? '照建議' : '改選'], choice); // CC-117：建議由 AI 挑（假 claude 回 merge）
    assert.notEqual(r.waiting?.kind, 'questions', `${choice} 送出後流程往下走`);
  }
});

test('舊紀錄的衝突沒有 after／merge：照舊寫成一句、只有兩個選項、不帶 diff', async () => {
  const { conflictQuestions } = await import('../core/spec/flow/pipeline.js');
  const [q] = conflictQuestions([{ decision: '匯出一律即時下載', source: 'T-001 D3', req: 'R3', change: '整年改背景' }]);
  assert.match(q.question, /舊決策衝突：「匯出一律即時下載」（T-001 D3）。整年改背景——/);
  assert.equal(q.diff, undefined);
  assert.equal(q.options.length, 2);
});

test('AC1.5 why 沒來源只標 ⚠，推論不設上限只顯示條數（T-007 AC1.6）', async () => {
  setEnv({ FAKE_EASY: '1' });
  const r = await settle(engine.start(input('auto', 'T-503')).id);
  const it = r.steps.spec.lint.find((x) => x.item === 'why 紀錄每條都有來源');
  assert.ok(it && it.ok && it.warn, '缺 source 只是 ⚠');
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /推論 \d+ 條／共 3 條/);
});

// ── S2b：一次問完 ───────────────────────────────────────────
test('AC2.1 追問到 done 才進草案與審查', async () => {
  setEnv({ FAKE_FOLLOWUP: '1' }); clearLogs();
  const id = engine.start(input('step', 'T-512')).id;
  let r = await settle(id);
  for (let i = 0; i < 5 && !(r.waiting?.kind === 'questions'); i++) { engine.cont(id, {}); r = await settle(id); }
  assert.deepEqual([r.waiting.step, r.waiting.round, r.waiting.qids], ['ask', 1, ['Q1', 'Q2', 'Q3']]);
  engine.answer(id, { answers: ALL });
  r = await settle(id);
  assert.deepEqual([r.waiting.step, r.waiting.round, r.waiting.qids], ['ask', 2, ['Q4']], '第 2 輪：追問的新題接著編號');
  assert.equal(r.questions.find((q) => q.id === 'Q4').round, 2);
  engine.answer(id, {});
  r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'ask' }, '追問回 done 後一次問完結束');
  assert.equal(r.steps.ask.out.rounds, 2);
  assert.equal(readLog(promptLog).filter((c) => c.step === '3' && c.name === '追問').length, 2, '追問兩次：一次出題、一次回 done');
  assert.ok(!r.askEndedEarly);
});

test('AC2.2 追問重複的題丟掉', async () => {
  setEnv({ FAKE_FOLLOWUP: '1', FAKE_FOLLOWUP_DUP: '1' });
  const id = engine.start(input('step', 'T-513')).id;
  let r = await settle(id);
  for (let i = 0; i < 5 && !(r.waiting?.kind === 'questions'); i++) { engine.cont(id, {}); r = await settle(id); }
  engine.answer(id, { answers: ALL });
  r = await settle(id);
  assert.deepEqual(r.waiting.qids, ['Q4'], '和 Q1 同文字（前後多空白）的題不再出');
  assert.equal(r.questions.length, 4);
});

test('AC2.3 done 但有題時照題目問', async () => {
  const s = createStore(path.join(tmp, 'data-done'));
  const q = { id: 'Q1', kind: '判斷', askWho: '自己', question: '還有一題？', background: '', blocks: ['R1'], reversible: false, options: [{ key: 'A', text: '甲', recommended: true }, { key: 'B', text: '乙' }], cost: '', default: '' };
  let n = 0;
  const fake = async (o) => {
    const base = await runClaude(o);
    if (o.prompt.startsWith('［步驟 3／追問］')) { n++; return { ...base, data: n === 1 ? { questions: [q], done: true, why: '矛盾' } : { questions: [], done: true, why: '完' } }; }
    return base;
  };
  setEnv({ FAKE_EASY: '1' });
  const e = createEngine({ store: s, runClaude: fake });
  const id = e.start(input('gate', 'T-514')).id;
  let r;
  for (let i = 0; i < 1000; i++) { r = s.loadRun(id); if (r.status !== 'running' && !e.active.has(id)) break; await new Promise((res) => setTimeout(res, 20)); }
  assert.deepEqual([r.waiting?.kind, r.waiting?.round], ['questions', 2], JSON.stringify(r.waiting));
  assert.equal(r.questions.find((x) => x.question === '還有一題？')?.id, 'Q2');
});

test('AC2.4 提前結束提問', async () => {
  setEnv({ FAKE_FOLLOWUP: '5', FAKE_FOLLOWUP_MUST: '1' }); clearLogs();
  const id = engine.start(input('gate', 'T-515')).id;
  let r = await settle(id);
  engine.answer(id, { answers: ALL });
  r = await settle(id);
  assert.deepEqual([r.waiting.round, r.waiting.qids], [2, ['Q4']]);
  const before = readLog(promptLog).filter((c) => c.name === '追問').length;
  engine.answer(id, { endAsk: true });
  r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  assert.equal(r.askEndedEarly, true);
  const d = r.decisions.find((x) => x.q === 'Q4');
  assert.deepEqual([d.choice, d.by, d.basis, d.assumed], ['A', 'AI', 'AI 建議', true], 'CC-54：沒答的必答題照建議帶過，記成 AI、標未確認');
  assert.equal(readLog(promptLog).filter((c) => c.name === '追問').length, before, '不再追問');
  assert.match(r.steps.plan.markdown, /一次問完提前結束/);
});

test('AC2.5 追問提示詞帶完整決策與三類常漏事項', () => {
  const run = {
    input: { raw: 'x', source: {}, ticketId: 'T-1' }, notes: [], git: { isRepo: true, branch: 'main', head: 'abc', changes: [' M src/a.js'] },
    steps: { classify: { out: { requirements: [] } }, scan: { out: {} }, ask: {} },
    questions: [{ id: 'Q1', question: '格式？' }],
    decisions: [{ id: 'D1', q: 'Q1', question: '格式？', choice: 'A', text: 'UTF-8 CSV', by: '我', basis: '照建議' }],
  };
  const p = followupPrompt(run, {});
  assert.ok(p.startsWith('［步驟 3／追問］'));
  assert.ok(p.includes('"answer": "UTF-8 CSV"'), '決策帶選項文字');
  assert.ok(p.includes('- Q1 格式？'), '問過的題');
  for (const k of ['先在心裡把 spec 草案寫一遍', '只問需求層級的事', '開發環境前提', '範圍與清單', '現有例外', '規模取捨', '必要版（這次做）＋加強版（另開 ticket）', ' M src/a.js']) assert.ok(p.includes(k), k);
});

test('AC2.6 追問到上限停一次，可再追問或結束', async () => {
  setEnv({ FAKE_FOLLOWUP_NODONE: '1' });
  const id = engine.start(input('gate', 'T-516', { maxAskRounds: 2 })).id;
  let r = await settle(id);
  engine.answer(id, { answers: ALL });
  r = await settle(id);
  assert.deepEqual([r.waiting.round, r.waiting.atLimit, r.waiting.limit], [2, true, 2], '第 2 輪只有可以回頭的題也停');
  engine.answer(id, { more: true });
  r = await settle(id);
  assert.equal(r.askLimit, 4);
  assert.deepEqual([r.waiting.round, r.waiting.atLimit], [4, true], '再追問 2 輪後再停');
  engine.answer(id, {});
  r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  assert.equal(r.askEndedEarly, true); assert.equal(r.askLimitHit, true);
});

test('AC2.7 全自動到上限不停、文件註明', async () => {
  setEnv({ FAKE_FOLLOWUP_NODONE: '1' });
  const r = await settle(engine.start(input('auto', 'T-517', { maxAskRounds: 2 })).id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.askLimitHit, true);
  assert.equal(r.steps.ask.out.rounds, 2);
  assert.match(r.steps.plan.markdown, /追問到上限 2 輪仍未問完/);
});

test('AC3.1 每步確認：有題就停、預設先選好', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('step', 'T-521')).id;
  let r = await settle(id);
  for (let i = 0; i < 5 && !(r.waiting?.kind === 'questions'); i++) { engine.cont(id, {}); r = await settle(id); }
  assert.deepEqual(r.waiting.qids, ['Q1'], '可以回頭的題也停');
  engine.answer(id, {});
  r = await settle(id);
  assert.equal(r.decisions.find((d) => d.q === 'Q1').basis, '沒回就照預設');
});

test('AC3.2 關鍵題才停：只停不能回頭的題', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FOLLOWUP: '2' });
  // 第 1 輪（掃描）只有可以回頭的題 → 不停；追問第 1 次出可以回頭的題 → 不停；用 hook 讓追問第 2 次的題變必答
  const s = createStore(path.join(tmp, 'data-gate'));
  let n = 0;
  const e = createEngine({ store: s, runClaude: async (o) => { const x = await runClaude(o); if (o.prompt.startsWith('［步驟 3／追問］') && ++n === 2) { x.data.questions[0].blocks = ['R3']; x.data.questions[0].reversible = false; x.data.questions.push({ ...x.data.questions[0], question: '可以回頭的另一題', blocks: [], reversible: true, default: '附下載連結' }); } return x; } });
  const id = e.start(input('gate', 'T-522')).id;
  let r;
  for (let i = 0; i < 1000; i++) { r = s.loadRun(id); if (r.status !== 'running' && !e.active.has(id)) break; await new Promise((res) => setTimeout(res, 20)); }
  assert.equal(r.waiting?.round, 3, JSON.stringify(r.waiting));
  assert.deepEqual(r.waiting.qids, ['Q3'], '只列不能回頭的題');
  assert.deepEqual(r.decisions.map((d) => [d.q, d.basis]), [['Q1', '沒回就照預設'], ['Q2', '沒回就照預設'], ['Q4', '沒回就照預設']], '可以回頭的題照預設');
});

test('AC3.3 全自動不停，不能回頭的題標未確認', async () => {
  setEnv({});
  const r = await settle(engine.start(input('auto', 'T-523')).id);
  assert.equal(r.status, 'done', r.error);
  const q2 = r.decisions.find((d) => d.q === 'Q2');
  assert.deepEqual([q2.by, q2.assumed], ['AI', true]);
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /Q2 .*⚠ 未確認/); // emoji-ok：斷言 spec 檔的實際標記
});

test('AC4.1 提示詞帶分支與未 commit 檔案', async () => {
  const many = Array.from({ length: 60 }, (_, i) => `?? f${i}.txt`);
  const b = envBlock({ git: { isRepo: true, branch: 'feat/x', head: 'abc', changes: many } });
  assert.ok(b.includes('分支 feat/x') && b.includes('未 commit（含未追蹤）的檔案 60 個'));
  assert.ok(b.includes('?? f49.txt') && !b.includes('?? f50.txt') && b.includes('共 60 個，只列前 50 個'));
  fs.writeFileSync(path.join(project, 'untracked.txt'), 'x');
  try { assert.ok((await gitInfo(project)).changes.includes('?? untracked.txt')); } finally { fs.rmSync(path.join(project, 'untracked.txt')); }
});

// ── S3：草案與審查、寫出規格 ─────────────────────────────────
test('AC5.1 第 4 步草案、審查、修訂一步跑完', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FIX: '1' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-531')).id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(calls().filter((c) => c.startsWith('4')), ['4／大綱', '4／自我審查', '4／修訂']);
  assert.ok(!r.questions.some((q) => q.step !== 'ask'), '第 4 步沒有出題');
  assert.equal(r.steps.plan.revised, true);
});

test('AC5.2 審查全過不修訂', async () => {
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-532')).id);
  assert.deepEqual(calls().filter((c) => c.startsWith('4')), ['4／大綱', '4／自我審查']);
  assert.equal(r.steps.plan.revised, false);
});

test('AC5.3 漏問退回第 3 步補問，答完接回第 4 步照答案修訂並記數', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_ESCAPE: '1' });
  const id = engine.start(input('gate', 'T-533')).id;
  let r = await settle(id);
  assert.equal(r.waiting?.kind, 'questions', JSON.stringify(r.waiting));
  assert.deepEqual([r.waiting.step, r.waiting.backfill, r.steps.plan.status], ['ask', 'plan', 'pending']);
  const q = r.questions.find((x) => x.id === r.waiting.qids[0]);
  assert.match(q.question, /漏問第 1 件/);
  assert.equal(q.reversible, false, '補問題是必答');
  assert.throws(() => engine.answer(id, {}), /要你決定/);
  clearLogs();
  engine.answer(id, { answers: { [q.id]: { choice: 'other', text: '保留 90 天' } } });
  r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  assert.ok(r.decisions.some((d) => d.q === q.id && d.text === '保留 90 天' && d.by === '我'));
  assert.ok(!calls().some((c) => c.startsWith('3')), '補問答完不再追問');
  const revise = readLog(promptLog).filter((c) => /［步驟 4／修訂］/.test(c.prompt));
  assert.ok(revise.length && revise[0].prompt.includes('保留 90 天'), '修訂帶著補問的答案');
  assert.equal(r.steps.plan.out.escapes.length, 1, '補問過的漏問照樣記成流程缺陷');
  assert.match(r.steps.plan.markdown, /## 流程缺陷[\s\S]*第 1～3 步漏問了 1 件/);
});

test('AC5.5 第 5 步的低信心假設退回第 3 步補問，答完照答案修訂後通過', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_LOW5: '1' });
  const id = engine.start(input('gate', 'T-535')).id;
  let r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  engine.cont(id, {});
  r = await settle(id);
  assert.equal(r.waiting?.kind, 'questions', JSON.stringify(r.waiting));
  assert.deepEqual([r.waiting.backfill, r.steps.spec.status], ['spec', 'pending']);
  const q = r.questions.find((x) => x.id === r.waiting.qids[0]);
  assert.match(q.question, /保存天數/);
  engine.answer(id, { answers: { [q.id]: { choice: 'other', text: '保存 90 天' } } });
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.steps.spec.passed, true);
  assert.equal(r.steps.spec.rounds.length, 2, '補問前一輪＋照答案修訂後一輪');
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.ok(md.includes('匯出檔案保存 90 天'), '照補問的答案寫進 spec');
});

test('AC5.6 auto 不補問：低信心假設照舊停在第 5 步上限', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_LOW5: '1' });
  const r = await settle(engine.start(input('auto', 'T-536')).id);
  assert.deepEqual(r.waiting, { kind: 'review', step: 'spec' });
  assert.ok(!r.questions.some((q) => /保存天數/.test(q.question)), 'auto 沒有補問題');
});

test('AC5.6b auto 停在上限後選再修訂：人在場，退回第 3 步補問低信心假設，答完照答案定案', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_LOW5: '1' });
  const id = engine.start(input('auto', 'T-538')).id;
  let r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'review', step: 'spec' });
  engine.reviewChoice(id, { choice: 'again' });
  r = await settle(id);
  assert.equal(r.waiting?.kind, 'questions', JSON.stringify(r.waiting));
  assert.equal(r.waiting.backfill, 'spec');
  const q = r.questions.find((x) => x.id === r.waiting.qids[0]);
  assert.match(q.question, /保存天數/);
  engine.answer(id, { answers: { [q.id]: { choice: 'other', text: '保存 90 天' } } });
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.steps.spec.passed, true);
  assert.ok(fs.readFileSync(r.result.file, 'utf8').includes('匯出檔案保存 90 天'), '照補問的答案寫進 spec');
});

test('AC5.7 第 5 步「待查證」的推測不補問、不擋定案，spec 標「開工時查證」', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_VERIFY5: '1' });
  const id = engine.start(input('gate', 'T-537')).id;
  let r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  engine.cont(id, {});
  r = await settle(id);
  assert.equal(r.status, 'done', JSON.stringify(r.waiting) + r.error);
  assert.equal(r.steps.spec.passed, true);
  assert.ok(!r.steps.ask.backfill && !r.backfills, '待查證不退回第 3 步');
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.match(md, /enqueue\(\)[^\n]*（開工時查證）/);
  assert.match(md, /開工時先讀檔查證的推測：1 條/);
});

test('AC2.8 第 2 步事實查核：錯的說法取代原文（題目連選項），問人與 how／why 都用更正後的版本', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FACTFIX: '1' }); clearLogs();
  const r = await settle(engine.start(input('gate', 'T-527')).id);
  const s = r.steps.scan.out;
  assert.equal(s.facts[0].answer, '匯出功能在 src/report/exportV2.ts 的 runExport()');
  assert.match(s.facts[0].evidence, /exportV2\.ts:8/);
  assert.match(s.questions[0].background, /同時支援 csv 與 xlsx/);
  assert.deepEqual(s.questions[0].options, [{ key: 'A', text: '維持兩種格式', recommended: true }]);
  assert.equal(s.factChecks.length, 2, 'index 超出範圍的查核丟掉');
  const logs = readLog(promptLog);
  const fc = logs.find((c) => c.step === '2' && c.name === '事實查核');
  assert.ok(fc && /否定的事實/.test(fc.prompt), '查核提示詞要求搜遍否定的事實');
  const hw = logs.find((c) => c.step === '2' && c.name === 'how／why');
  assert.ok(hw.prompt.includes('runExport()'), 'how／why 拿到更正後的事實');
  const scan = logs.find((c) => c.step === '2' && c.name === `影響分析・${SCAN_ANGLES[0].name}`);
  assert.ok(/搜遍所有可能的寫法/.test(scan.prompt), '掃描提示詞有否定事實的規則');
  assert.ok(r.steps.scan.log.some((l) => /更正 2 條/.test(l.text || '')));
});

test('AC6.1 第 4 步停一次給人看文件', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('step', 'T-541')).id;
  let r = await settle(id);
  for (let i = 0; i < 8 && !(r.waiting?.kind === 'continue' && r.waiting.step === 'plan'); i++) { if (r.waiting.kind === 'questions') engine.answer(id, {}); else engine.cont(id, {}); r = await settle(id); }
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  engine.cont(id, {});
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(fs.existsSync(r.result.file));
});

test('AC6.2 帶補充重跑以草案為底修訂', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('gate', 'T-542')).id;
  let r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  clearLogs();
  engine.rerun(id, { step: 'plan', note: 'AC 改成三條' });
  r = await settle(id);
  assert.deepEqual(calls(), ['4／修訂', '4／自我審查'], '不重寫草案');
  assert.ok(readLog(promptLog)[0].prompt.includes('AC 改成三條'));
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
});

test('外部 CLI 的終端色碼不進 log', () => {
  assert.equal(stripAnsi('結束碼 55：\x1b[31mGemini CLI is not trusted\x1b[0m 中文'), '結束碼 55：Gemini CLI is not trusted 中文');
  assert.equal(stripAnsi('\x1b]0;title\x07正常'), '正常');
});

test('重跑與調整時步驟計時累加，不歸零', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('auto', 'T-544')).id;
  let r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  const before = spentMs(r.steps.plan);
  assert.ok(before > 0);
  engine.rerun(id, { step: 'plan' });
  r = await settle(id);
  assert.ok(r.steps.plan.spentMs >= before, '上一次的時間併進 spentMs');
  assert.ok(spentMs(r.steps.plan) > r.steps.plan.spentMs, '總時間＝累加＋這一次');
  const spec = spentMs(r.steps.spec);
  engine.adjust(id, { text: '匯出改成非同步' });
  r = await settle(id);
  assert.ok(r.steps.spec.spentMs >= spec, '調整後第 5 步也接著累加');
});

test('AC6.3 全自動第 4 步不停', async () => {
  setEnv({ FAKE_EASY: '1' });
  const r = await settle(engine.start(input('auto', 'T-543')).id);
  assert.equal(r.status, 'done', r.error);
});

// T-016 D1：第 5 步改成一定呼叫 AI 細分，T-015 的「lint 全過不呼叫 AI」作廢；改驗第 5 步只有細分與審查迴圈
test('AC7.1 第 5 步只呼叫細分與自我審查（T-016 起取代「lint 全過不呼叫 AI」）', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('gate', 'T-551')).id;
  await settle(id);
  clearLogs();
  engine.cont(id, {});
  const r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(calls(), ['5／細分', '5／補細節', '5／自我審查']);
});

test('AC8.1 漏問寫進 spec 與累計紀錄', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_ESCAPE: '2' });
  const file = path.join(store.dataDir, 'escapes.jsonl');
  const before = readLog(file).length;
  const r = await settle(engine.start(input('auto', 'T-561')).id);
  assert.equal(r.status, 'done', r.error);
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.match(md, /流程缺陷：漏問 2 件/);
  for (const k of ['漏問第 1 件', '漏問第 2 件']) assert.ok(md.includes(k), k);
  const rows = readLog(file).slice(before);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].runId, rows[0].ticket, rows[0].shouldBeAsked], [r.id, 'T-561', '步驟 3 追問／商業規則']);
});

// ── S4：調整 ─────────────────────────────────────────────────
test('AC10.1 調整也追問到 done', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('auto', 'T-571')).id;
  const r0 = await settle(id);
  assert.equal(r0.status, 'done', r0.error);
  setEnv({ FAKE_EASY: '1', FAKE_FOLLOWUP: '1' }); clearLogs();
  engine.adjust(id, { text: '把 AC2.1 的時間改成 60 秒' });
  const r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.result.version, 'v1.1');
  assert.deepEqual(calls().filter((c) => c.startsWith('3')), ['3／依調整出題', '3／追問', '3／追問']);
  assert.ok(r.questions.some((q) => q.adj === 1 && /^ADJ-\d/.test(q.id) && /追問第 1 題/.test(q.question)), '追問出的題照調整的編號');
});

// ── S1：舊紀錄 ────────────────────────────────────────────────
test('AC11.1 舊 run 停在審查時升級成從草案與審查繼續', async () => {
  setEnv({ FAKE_EASY: '1' });
  const r0 = await settle(engine.start(input('auto', 'T-581')).id);
  const old = JSON.parse(JSON.stringify(r0));
  Object.assign(old, { id: 'zz-old-review', status: 'waiting', waiting: { kind: 'questions', step: 'review' }, reviewRound: 1, result: null });
  old.steps.planAsk = { status: 'done', log: [] };
  old.steps.review = { status: 'waiting', log: [], out: { checklist: [], gaps: [{ slice: 'S1', ac: 'AC1.1', missing: '通知要寄給誰？', kind: '判斷', suggestion: '寄給本人' }], fixes: [], canStart: false } };
  old.steps.spec = { status: 'pending', log: [] };
  old.steps.plan.out = JSON.parse(JSON.stringify(r0.steps.spec.out)); // 七步舊紀錄的草案是完整 PLAN（T-016 起新 run 的 plan.out 是大綱）
  old.questions.push({ id: 'GAP-1', step: 'review', question: '答過的缺口' }, { id: 'GAP-2', step: 'review', question: '沒答的缺口' }, { id: 'GAP-3', step: 'review', question: '沒答的缺口 2' });
  old.decisions.push({ id: `D${old.decisions.length + 1}`, q: 'GAP-1', question: '答過的缺口', choice: 'A', text: '寄給本人', by: '我', basis: '照建議' });
  store.saveRun(old);
  const up = store.loadRun('zz-old-review');
  assert.deepEqual(Object.keys(up.steps), ['classify', 'scan', 'ask', 'plan', 'spec']);
  assert.equal(up.status, 'error'); assert.equal(up.error, UPGRADED);
  assert.equal(UPGRADED, '流程已更新，按重試從「草案與審查」繼續');
  assert.ok(up.decisions.some((d) => d.q === 'GAP-1'), '答過的缺口決策保留');
  assert.deepEqual(up.questions.filter((q) => q.step === 'review').map((q) => q.id), ['GAP-1'], '沒答的題丟掉');
  assert.equal(up.steps.plan.reviseBase.review.fixes[0].problem, '通知要寄給誰？', '舊審查的缺口交給修訂');
  clearLogs();
  engine.rerun('zz-old-review', {});
  const r = await settle('zz-old-review');
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(calls(), ['4／修訂', '4／自我審查', '5／自我審查'], '以既有草案為底修訂，不重寫；舊格式完整草案在第 5 步略過細分（T-016 D11）');
});

test('AC11.2 已完成的舊 run 照常顯示', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'spec-run-old.json'), 'utf8'));
  const dir = path.join(store.dataDir, 'runs', fx.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(fx));
  const r = store.loadRun(fx.id);
  assert.equal(r.status, fx.status);
  assert.equal(r.steps.spec.markdown, fx.steps.spec.markdown, '寫出的 spec 不動');
  assert.ok(!r.steps.review && !r.steps.planAsk, '舊的兩步拿掉');
  assert.equal(DEFAULT_ASK_ROUNDS, 8);
});

// ── T-016 S1：第 4 步改出企劃大綱 ─────────────────────────────────
test('AC1.1 第 4 步只產出企劃大綱，草案文件不含 AC 與開發固定段落', async () => {
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  const r = await settle(engine.start(input('gate', 'T-601')).id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  const o = r.steps.plan.out;
  for (const k of ['requirements', 'outOfScope', 'slices']) assert.ok(Array.isArray(o[k]) && o[k].length, k);
  assert.ok(!('acceptance' in o), '大綱沒有 acceptance');
  for (const s of o.slices) assert.deepEqual(Object.keys(s).sort(), ['id', 'title'], '切片只有 id 和 title');
  for (const k of ['Given', '追溯鏈', '開工前檢查']) assert.ok(!r.steps.plan.markdown.includes(k), `草案文件不含 ${k}`);
  const p4 = readLog(promptLog).filter((c) => c.step === '4');
  assert.ok(p4[0].prompt.startsWith('［步驟 4／大綱］'), p4[0].prompt.slice(0, 20));
  // 人讀重點給人拍板大綱用，送第 4 步自我審查的文件拿掉
  assert.ok(r.steps.plan.markdown.includes('## 人讀重點'), '大綱帶人讀重點');
  const rv = p4.find((c) => c.prompt.startsWith('［步驟 4／自我審查］'));
  assert.ok(rv && rv.prompt.includes('## 目標') && !rv.prompt.includes('## 人讀重點'), '自我審查不帶人讀重點');
});

test('AC1.2 大綱審查一次、有問題最多修訂一次', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FIX: '1' }); clearLogs();
  let r = await settle(engine.start(input('gate', 'T-602')).id);
  assert.deepEqual(calls().filter((c) => c.startsWith('4')), ['4／大綱', '4／自我審查', '4／修訂'], '修訂後不再審');
  assert.equal(r.steps.plan.revised, true);
  assert.ok(!('acceptance' in r.steps.plan.out), '修訂後仍是大綱');
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  r = await settle(engine.start(input('gate', 'T-603')).id);
  assert.deepEqual(calls().filter((c) => c.startsWith('4')), ['4／大綱', '4／自我審查']);
  assert.equal(r.steps.plan.revised, false);
});

test('AC5.2 帶補充重跑第 4 步以目前大綱為底修訂再審', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('gate', 'T-604')).id;
  let r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  clearLogs();
  engine.rerun(id, { step: 'plan', note: '切片改成兩個' });
  r = await settle(id);
  assert.deepEqual(calls(), ['4／修訂', '4／自我審查']);
  const rev = readLog(promptLog)[0].prompt, args = readLog(argsLog)[0].args.join(' ');
  assert.ok(rev.includes('切片改成兩個'), '補充進修訂提示詞');
  assert.ok(!rev.includes('acceptance'), '修訂的底是大綱 JSON、schema 不含 acceptance');
  assert.ok(!args.includes('"acceptance"'), '給的 schema 不含 "acceptance"');
  assert.ok(!('acceptance' in r.steps.plan.out));
});

// ── T-016 S2：第 5 步細分加審查迴圈 ───────────────────────────────
const gateAtPlan = async (ticket) => {
  const id = engine.start(input('gate', ticket)).id;
  const r = await settle(id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  return id;
};
const step5 = () => calls().filter((c) => c.startsWith('5'));
const specFiles = () => fs.readdirSync(path.join(project, 'docs', 'specs')).sort();

test('AC1.4 大綱審查的漏問照舊寫進定稿與 escapes.jsonl', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_ESCAPE: '2' });
  const file = path.join(store.dataDir, 'escapes.jsonl');
  const before = readLog(file).length;
  const r = await settle(engine.start(input('auto', 'T-611')).id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.steps.plan.out.escapes.length, 2);
  assert.equal(r.steps.spec.rounds.length, 1);
  assert.equal(r.steps.spec.passed, true, '漏問不算不過');
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /流程缺陷：漏問 2 件/);
  assert.equal(readLog(file).length - before, 2);
});

test('AC2.1 第 5 步依大綱與決策細分出完整 AC 與切片', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-612');
  const o = store.loadRun(id).steps.plan.out;
  clearLogs();
  engine.cont(id, {});
  const r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  const p = readLog(promptLog).filter((c) => c.step === '5')[0].prompt;
  assert.ok(p.startsWith('［步驟 5／細分］'), p.slice(0, 20));
  for (const x of [...o.requirements.map((q) => q.text), ...o.slices.map((q) => q.title), ...r.decisions.map((d) => `"id": "${d.id}"`)]) assert.ok(p.includes(x), x);
  for (const a of r.steps.spec.out.acceptance) for (const k of ['given', 'when', 'then', 'test']) assert.ok(a[k], `${a.id}.${k}`);
  for (const sl of r.steps.spec.out.slices) assert.ok(Array.isArray(sl.acs), sl.id);
  const md = fs.readFileSync(r.result.file, 'utf8');
  for (const a of r.steps.spec.out.acceptance) assert.ok(md.includes(`**${a.id}**`), a.id);
});

test('AC2.2 細分呼叫失敗時第 5 步報錯不寫檔', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-613');
  const before = JSON.stringify(store.loadRun(id).steps.plan.out), files = specFiles();
  setEnv({ FAKE_EASY: '1', FAKE_FAIL: '5' });
  engine.cont(id, {});
  const r = await settle(id);
  assert.equal(r.status, 'error');
  assert.equal(r.steps.spec.status, 'error');
  assert.deepEqual(specFiles(), files, '沒有新寫出的檔');
  assert.equal(JSON.stringify(r.steps.plan.out), before, '大綱不動');
});

test('AC3.1 第 5 步一輪就過不修訂', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-614');
  clearLogs();
  engine.cont(id, {});
  const r = await settle(id);
  assert.deepEqual(step5(), ['5／細分', '5／補細節', '5／自我審查']);
  assert.equal(r.steps.spec.rounds.length, 1);
  assert.equal(r.steps.spec.passed, true);
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /\*\*結論：可以只靠這份 spec 開工。\*\*/);
});

test('AC3.2 修訂後一定複審，以最後一次審查為準', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-615');
  setEnv({ FAKE_EASY: '1', FAKE_FIX5: '1' }); clearLogs();
  engine.cont(id, {});
  const r = await settle(id);
  assert.deepEqual(step5(), ['5／細分', '5／補細節', '5／自我審查', '5／修訂', '5／自我審查']);
  const rs = r.steps.spec.rounds;
  assert.deepEqual(rs.map((x) => x.pass), [false, true]);
  assert.deepEqual(r.steps.spec.review, rs[1].review);
  assert.match(fs.readFileSync(r.result.file, 'utf8'), /\*\*結論：可以只靠這份 spec 開工。\*\*/);
});

// T-024 R5：到上限沒過改成停在第 5 步等人選；選「照樣寫檔」後才寫檔並標未通過
test('AC3.3 到 3 輪上限仍未過停下，選照樣寫檔後標未通過', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-616');
  setEnv({ FAKE_EASY: '1', FAKE_FIX5: 'always' }); clearLogs();
  engine.cont(id, {});
  let r = await settle(id);
  const c = step5();
  assert.equal(MAX_SPEC_REVIEWS, 3);
  assert.equal(c.filter((x) => x === '5／自我審查').length, 3);
  assert.equal(c.filter((x) => x === '5／修訂').length, 2);
  assert.equal(c[c.length - 1], '5／自我審查', '最後一支是審查');
  assert.deepEqual({ status: r.status, kind: r.waiting?.kind }, { status: 'waiting', kind: 'review' });
  engine.reviewChoice(id, { choice: 'write' });
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(fs.existsSync(r.result.file));
  assert.equal(r.steps.spec.passed, false);
  assert.ok(!('revised' in r.steps.spec), '沒有 revised 欄位');
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.match(md, /還不能只靠這份 spec 開工/);
  const fix = r.steps.spec.review.fixes[0];
  assert.ok(md.includes(`- ❌ 〔${fix.target}〕${fix.problem}`), '以 ❌ 列出最後一次審查的 fix');
  assert.ok(!md.includes('已修訂'));
});

test('AC3.6 一輪是否通過不看 warn 與漏問', () => {
  const review = { checklist: [{ item: 'a', pass: true }], fixes: [], escapes: [{ missing: 'x' }, { missing: 'y' }] };
  const lint = [{ ok: true, warn: true, item: 'w' }, { ok: true, warn: false, item: 'o' }];
  assert.equal(roundPass(review, lint), true);
  assert.equal(roundPass(review, [lint[0], { ok: false, warn: false, item: 'o' }]), false);
  assert.equal(roundPass({ ...review, canStart: false }, lint), true, 'T-024 R3：canStart 只顯示、不擋');
});

// T-024 R5：到上限沒過改成停下（waiting.kind 'review'）；第 4 步之後到那之前都不停
test('AC4.1 第 5 步跑完不停直接寫檔，到上限沒過才停下', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FIX5: 'always' });
  const id = engine.start(input('step', 'T-617')).id;
  let r = await settle(id);
  for (let i = 0; i < 8 && !(r.waiting?.kind === 'continue' && r.waiting.step === 'plan'); i++) { if (r.waiting.kind === 'questions') engine.answer(id, {}); else engine.cont(id, {}); r = await settle(id); }
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  engine.cont(id, {});
  const seen = [];
  while (engine.active.has(id) || store.loadRun(id).status === 'running') { seen.push(store.loadRun(id).waiting); await new Promise((res) => setTimeout(res, 15)); }
  r = store.loadRun(id);
  assert.ok(seen.length > 0 && seen.every((w) => w === null), '到上限之前 waiting 一直是 null');
  assert.equal(r.waiting?.kind, 'review', r.error);
  engine.reviewChoice(id, { choice: 'write' });
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.ok(fs.existsSync(r.result.file));
  // gate 同樣只在第 4 步停一次（審查會過的情況）
  setEnv({ FAKE_EASY: '1' });
  const g = await gateAtPlan('T-618');
  engine.cont(g, {});
  const rg = await settle(g);
  assert.equal(rg.status, 'done', rg.error);
});

test('AC4.2 審查迴圈的輪與輪之間不停', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FIX5: '1' });
  const id = engine.start(input('step', 'T-619')).id;
  let r = await settle(id);
  for (let i = 0; i < 8 && !(r.waiting?.kind === 'continue' && r.waiting.step === 'plan'); i++) { if (r.waiting.kind === 'questions') engine.answer(id, {}); else engine.cont(id, {}); r = await settle(id); }
  clearLogs();
  engine.cont(id, {});
  // 第 1 輪審查完、修訂開始時（假 claude 收到「［步驟 5／修訂］」）讀 run
  let mid;
  for (let i = 0; i < 4000 && !mid; i++) {
    if (calls().includes('5／修訂')) mid = store.loadRun(id);
    else await new Promise((res) => setTimeout(res, 5));
  }
  assert.ok(mid, '有走到修訂');
  assert.equal(mid.waiting, null);
  assert.notEqual(mid.status, 'waiting');
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
});

test('AC5.1 草案停下的補充按繼續後帶進第 5 步細分', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-620');
  clearLogs();
  engine.cont(id, { note: '改用 OUTLINE_NOTE_X' });
  const r = await settle(id);
  const ps = readLog(promptLog).filter((c) => c.step === '5');
  for (const name of ['細分', '自我審查']) {
    const p = ps.find((c) => c.name === name).prompt;
    assert.match(p, /使用者補充（優先於你的推論）：\n(- .*\n)*- 改用 OUTLINE_NOTE_X/, name);
  }
  assert.ok(!('withNote' in r.steps.spec));
});

// ── T-016 S3：定稿渲染 ───────────────────────────────────────────
test('AC6.1 定稿不出定案審查原文附錄，原文留在執行紀錄', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-631');
  setEnv({ FAKE_EASY: '1', FAKE_FIX5: '1' });
  engine.cont(id, {});
  const r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.steps.spec.rounds.length, 2, '修訂過一次');
  const md = fs.readFileSync(r.result.file, 'utf8');
  for (const k of ['附錄：定案審查原文', '審查原文見附錄']) assert.ok(!md.includes(k), k);
  for (const x of r.steps.spec.rounds) {
    for (const k of ['n', 'lint', 'review', 'pass']) assert.ok(k in x, `rounds[].${k}`);
    for (const k of ['checklist', 'fixes', 'escapes', 'canStart']) assert.ok(k in x.review, `rounds[].review.${k}`);
  }
  assert.deepEqual(r.steps.spec.review, r.steps.spec.rounds.at(-1).review);
});

// ── T-016 S4：舊紀錄與調整相容 ─────────────────────────────────────
const loadFixture = (id) => {
  const fx = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'spec-run-old.json'), 'utf8'));
  fx.id = id;
  fx.input.project = project;
  fx.result.file = path.join(project, 'docs', 'specs', `${id}_舊.md`);
  fs.writeFileSync(fx.result.file, fx.steps.spec.markdown);
  return fx;
};
const saveRaw = (run) => { const dir = path.join(store.dataDir, 'runs', run.id); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(run)); };
// T-015 格式：停在草案與審查（plan continue），plan.out 是完整 PLAN
const t015AtPlan = async (ticket) => {
  const id = await gateAtPlan(ticket);
  const run = store.loadRun(id);
  run.steps.plan.out = JSON.parse(JSON.stringify(loadFixture('zz-src').steps.plan.out));
  delete run.steps.plan.out.escapes;
  store.saveRun(run);
  return id;
};
// 結果面板的 spec 卡片（照 spec-final-ui.test.js 的作法抽 web/js/ui/spec.js 的原始碼來跑）
const specCard = () => {
  const src = fs.readFileSync(path.join(HERE, '..', 'web', 'js', 'ui', 'spec.js'), 'utf8').replace(/\r\n/g, '\n');
  const body = src.slice(src.indexOf('  spec: (r, st) =>') + '  spec: '.length, src.indexOf('\n};\n', src.indexOf('  spec: (r, st) =>')));
  const stubs = 'const esc = (s) => String(s ?? ""); const list = (a) => (Array.isArray(a) ? a : []); const lintList = (l) => list(l).map((x) => x.item).join("|"); const iconHtml = () => ""; const mark = (ok) => (ok ? "ok" : "x"); const ul = (a) => a.join("|"); const table = (h, rows) => rows.map((r) => r.join(",")).join("|");';
  return new Function(`${stubs} const MAX_SPEC_REVIEWS = 3; return (${body.replace(/,\s*$/, '')});`)();
};

test('AC8.1 七步舊紀錄重跑後略過細分直接審查寫檔', async () => {
  setEnv({ FAKE_EASY: '1' });
  const fx = loadFixture('zz-old7-rerun');
  // 七步舊紀錄停在定案審查（還沒完成）：讀取時升級成「從草案與審查繼續」，reviseBase 是完整 PLAN
  Object.assign(fx, { status: 'waiting', waiting: { kind: 'questions', step: 'review' }, result: null });
  fx.steps.review.status = 'waiting'; fx.steps.spec = { status: 'pending', log: [] };
  saveRaw(fx);
  const up = store.loadRun(fx.id);
  assert.ok(Array.isArray(up.steps.plan.reviseBase.draft.acceptance), '升級後的底是完整 PLAN');
  clearLogs();
  engine.rerun(fx.id, { step: 'plan' });
  let r = await settle(fx.id);
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' }, '舊紀錄是關鍵題才停：第 4 步停一次（B2）');
  engine.cont(fx.id, {});
  r = await settle(fx.id);
  assert.equal(r.status, 'done', r.error);
  const c = readLog(argsLog);
  assert.deepEqual(c.filter((x) => x.step === '4').map((x) => x.name), ['修訂', '自我審查'], '先修訂再審（B12）');
  assert.ok(c.find((x) => x.step === '4' && x.name === '修訂').args.join(' ').includes('"acceptance"'), '4／修訂收到完整 PLAN 的 schema');
  assert.ok(Array.isArray(r.steps.plan.out.acceptance), '修訂結果仍有 acceptance');
  const s5 = c.filter((x) => x.step === '5').map((x) => x.name);
  assert.ok(!s5.includes('細分') && s5[0] === '自我審查', JSON.stringify(s5));
  assert.ok(fs.existsSync(r.result.file));
});

test('AC8.2 T-015 舊草案按繼續當成已細分只跑審查迴圈', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await t015AtPlan('T-641');
  clearLogs();
  engine.cont(id, {});
  const r = await settle(id);
  assert.deepEqual(step5(), ['5／自我審查'], '不呼叫細分，第一支是自我審查');
  assert.equal(r.status, 'done', r.error);
  assert.ok(fs.existsSync(r.result.file));
});

test('AC8.3 已完成舊紀錄照舊打開', async () => {
  setEnv({ FAKE_EASY: '1' });
  // 七步舊紀錄
  const fx = loadFixture('zz-old7-done');
  saveRaw(fx);
  const a = store.loadRun(fx.id);
  assert.equal(a.steps.spec.markdown, fx.steps.spec.markdown);
  assert.deepEqual(a.result, fx.result);
  // T-015 格式：已完成、steps.spec 有 revised、沒有 rounds／passed
  const t = store.loadRun((await settle(engine.start(input('auto', 'T-642')).id)).id);
  delete t.steps.spec.rounds; delete t.steps.spec.passed; delete t.steps.spec.review; t.steps.spec.revised = true;
  t.id = 'zz-t015-done'; saveRaw(t);
  const b = store.loadRun(t.id);
  assert.equal(b.steps.spec.markdown, t.steps.spec.markdown);
  assert.deepEqual(b.result, t.result);
  const card = specCard();
  for (const run of [a, b]) assert.doesNotThrow(() => card(run, run.steps.spec), run.id);
});

test('AC8.4 調整走新分工並照舊升版備份', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = engine.start(input('auto', 'T-643')).id;
  const r0 = await settle(id);
  assert.equal(r0.status, 'done', r0.error);
  const acIds = r0.steps.spec.out.acceptance.map((a) => a.id);
  const trash = path.join(store.dataDir, 'trash');
  const before = fs.existsSync(trash) ? fs.readdirSync(trash).length : 0;
  clearLogs();
  engine.adjust(id, { text: '把 AC2.1 的時間改成 60 秒' });
  const r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual([...new Set(readLog(argsLog).map((c) => c.step))], ['3', '4', '5'], '只重跑 ask、plan、spec');
  assert.ok(!('acceptance' in r.steps.plan.out), '第 4 步產出大綱');
  const det = readLog(promptLog).find((c) => c.step === '5' && c.name === '細分').prompt;
  for (const ac of acIds) assert.ok(det.includes(`"id": "${ac}"`), `細分提示詞含原定稿的 ${ac}`);
  assert.equal(r.result.version, 'v1.1');
  assert.equal(r.result.file, r0.result.file, '覆寫原檔');
  assert.equal(fs.readdirSync(trash).length - before, 1, '舊檔備份進 trash');
  // 舊格式 run（七步舊紀錄已完成，base.steps.spec.out 是完整 spec）調整也能跑完
  const fx = loadFixture('zz-old7-adjust');
  saveRaw(fx);
  engine.adjust(fx.id, { text: '把 AC2.1 的時間改成 60 秒' });
  let o = await settle(fx.id);
  // 舊紀錄是關鍵題才停：調整題有必答題就停、第 4 步停一次
  for (let i = 0; i < 6 && o.status === 'waiting'; i++) {
    if (o.waiting.kind === 'questions') engine.answer(fx.id, { endAsk: true }); else engine.cont(fx.id, {});
    o = await settle(fx.id);
  }
  assert.equal(o.status, 'done', o.error);
  assert.equal(o.result.version, 'v1.1');
});

test('AC8.6 舊草案帶補充按繼續時補充進入審查迴圈', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await t015AtPlan('T-644');
  setEnv({ FAKE_EASY: '1', FAKE_FIX5: '1' }); clearLogs();
  engine.cont(id, { note: '改用 OLD_NOTE_Y' });
  const r = await settle(id);
  const ps = readLog(promptLog).filter((c) => c.step === '5');
  assert.ok(!ps.some((c) => c.name === '細分'), '不呼叫細分');
  assert.equal(ps[0].name, '自我審查');
  const block = /使用者補充（優先於你的推論）：\n(- .*\n)*- 改用 OLD_NOTE_Y/;
  assert.match(ps[0].prompt, block);
  for (const c of ps.filter((x) => x.name === '修訂')) assert.match(c.prompt, block, '5／修訂也帶補充');
  assert.ok(ps.some((c) => c.name === '修訂'), '這次有走到修訂');
  assert.equal(r.status, 'done', r.error);
});

test('AC5.3 沒有補充時細分不出空的補充區塊', async () => {
  setEnv({ FAKE_EASY: '1' });
  const id = await gateAtPlan('T-621');
  clearLogs();
  engine.cont(id, {});
  const r = await settle(id);
  const p = readLog(promptLog).find((c) => c.step === '5' && c.name === '細分').prompt;
  assert.ok(!p.includes('使用者補充'));
  assert.equal(r.status, 'done', r.error);
  assert.ok(fs.existsSync(r.result.file));
});

// ── CC-94：第 3、4 步不讀檔，缺事實退回第 2 步補掃 ─────────────────
const toolsOf = (c) => c.args[c.args.indexOf('--tools') + 1];
const gapPrompts = (name) => readLog(promptLog).filter((c) => `${c.step}／${c.name}` === name).map((c) => c.prompt);

test('CC-94 AC1 schema：第 3、4 步的回傳多 factGaps，修訂與第 5 步沒有', () => {
  for (const [n, sc] of Object.entries({ FOLLOWUP: S.FOLLOWUP, ADJUST: S.ADJUST, EXTRA_ASK: S.EXTRA_ASK, OUTLINE4: S.OUTLINE4, REVIEW4: S.REVIEW4 })) {
    assert.ok(sc.required.includes('factGaps'), n);
    assert.deepEqual(Object.keys(sc.properties.factGaps.items.properties), ['q', 'why'], n);
  }
  for (const [n, sc] of Object.entries({ OUTLINE: S.OUTLINE, REVIEW: S.REVIEW, REVIEW5: S.REVIEW5, PLAN: S.PLAN })) assert.ok(!('factGaps' in sc.properties), n);
  assert.deepEqual(Object.keys(S.GAPSCAN.properties), ['facts', 'impacts']);
});

test('CC-94 AC2 第 3、4 步的呼叫都不給工具，只有第 2 步唯讀', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_FIX: '1' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-941')).id);
  assert.equal(r.status, 'done', r.error);
  const a = readLog(argsLog);
  const s34 = a.filter((c) => c.step === '3' || c.step === '4');
  assert.deepEqual([...new Set(s34.map((c) => `${c.step}／${c.name}`))].sort(), ['3／追問', '4／修訂', '4／大綱', '4／自我審查'].sort());
  for (const c of s34) assert.equal(toolsOf(c), '', `${c.step}／${c.name}`);
  for (const c of a.filter((x) => x.step === '2' && x.name !== '影響分析・合併')) assert.equal(toolsOf(c), 'Read,Glob,Grep', `${c.step}／${c.name}`); // T-033：合併不給工具
  assert.equal(toolsOf(a.find((x) => x.name === '影響分析・合併')), '', '合併不給工具');
  for (const p of readLog(promptLog).filter((c) => c.step === '3' || c.step === '4').map((c) => c.prompt)) {
    assert.ok(!/只能讀|讀檔查證|自己讀檔查|你可以讀程式碼/.test(p), '第 3、4 步的提示詞不叫 AI 讀檔');
  }
  for (const n of ['3／追問', '4／大綱', '4／自我審查', '4／修訂']) assert.ok(gapPrompts(n)[0].includes('讀不到'), `${n} 寫明讀不到檔`);
  for (const n of ['3／追問', '4／大綱', '4／自我審查']) assert.ok(gapPrompts(n)[0].includes('factGaps'), `${n} 要求缺事實列 factGaps`);
  assert.ok(gapPrompts('4／自我審查')[0].includes('第 2 步的掃描結果'), '大綱審查帶掃描結果');
});

test('CC-94 AC3 追問缺事實退回第 2 步補掃，補完接回第 3 步、同一題不重掃', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_GAP3: '1' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-942')).id);
  assert.equal(r.status, 'done', r.error);
  const c = calls();
  const i = c.indexOf('2／補掃');
  assert.ok(i > 0, c.join(' → '));
  assert.equal(c.filter((x) => x === '2／補掃').length, 1, '同一題只補掃一次');
  assert.deepEqual([c[i - 1], c[i + 1]], ['3／追問', '3／追問'], '補掃前後都是追問：接回第 3 步');
  assert.ok(!c.slice(i + 1).some((x) => x === '1／分類' || x.startsWith('2／影響分析') || ['2／事實查核', '2／how／why'].includes(x)), '補掃不重跑整份掃描');
  assert.ok(r.steps.scan.out.facts.some((f) => f.answer === '補掃答案：匯出用的是哪個查詢函式？'), '補到的事實併進掃描結果');
  assert.deepEqual(r.steps.scan.out.gapScans.map((g) => [g.from, g.facts]), [['ask', 1]]);
  const fu = gapPrompts('3／追問');
  assert.ok(!fu[0].includes('補掃答案') && fu[1].includes('補掃答案'), '補掃後的追問看得到新事實');
  assert.ok(fu[1].includes('已經補掃過的事實題') && fu[1].includes('匯出用的是哪個查詢函式？'));
  assert.ok(gapPrompts('2／補掃')[0].includes('匯出用的是哪個查詢函式？'), '補掃只帶缺的那幾題');
  assert.equal(r.gapScans, 1);
  assert.equal(r.askRound, 1, '被補掃打斷的那一輪不算');
  assert.equal(r.steps.scan.status, 'done');
});

test('CC-94 AC4 補掃達上限後不再退回，提示詞改要求標待查證', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_GAP3: 'new' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-943')).id);
  assert.equal(r.status, 'done', r.error);
  const c = calls();
  assert.equal(c.filter((x) => x === '2／補掃').length, MAX_GAP_SCANS, c.join(' → '));
  assert.equal(c.filter((x) => x === '3／追問').length, MAX_GAP_SCANS + 1);
  assert.equal(r.gapScans, MAX_GAP_SCANS);
  const fu = gapPrompts('3／追問');
  assert.ok(fu.at(-1).includes('補掃次數已用完'), '用完後要求標待查證');
  assert.ok(!fu[0].includes('補掃次數已用完'));
  for (const n of ['4／大綱', '4／自我審查']) assert.ok(gapPrompts(n)[0].includes('補掃次數已用完'), `${n} 也知道用完了`);
});

test('CC-94 AC5 大綱缺事實：補掃完重寫大綱', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_GAP4: 'outline' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-944')).id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(calls().filter((x) => x.startsWith('4') || x === '2／補掃'), ['4／大綱', '2／補掃', '4／大綱', '4／自我審查']);
  const o = gapPrompts('4／大綱');
  assert.ok(!o[0].includes('補掃答案') && o[1].includes('補掃答案'), '重寫的大綱看得到新事實');
  assert.ok(!('factGaps' in r.steps.plan.out), '大綱不留 factGaps');
  assert.deepEqual(r.steps.scan.out.gapScans.map((g) => g.from), ['plan']);
});

test('CC-94 AC6 大綱審查缺事實：補掃完照新事實修訂、再審一次', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_GAP4: 'review' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-945')).id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(calls().filter((x) => x.startsWith('4') || x === '2／補掃'), ['4／大綱', '4／自我審查', '2／補掃', '4／修訂', '4／自我審查']);
  assert.ok(gapPrompts('4／修訂')[0].includes('補掃答案'), '修訂帶補到的事實');
  assert.ok(gapPrompts('4／自我審查')[1].includes('補掃答案'), '再審看得到補到的事實');
  assert.ok(r.steps.plan.log.some((l) => /照補掃的事實修訂/.test(l.text)));
  assert.ok(!('factGaps' in r.steps.plan.review), '審查紀錄不留 factGaps');
  assert.equal(r.steps.plan.reviseBase, undefined);
});

test('CC-94 AC7 每步確認：補掃做完不停「繼續」，直接接回原步驟', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_GAP3: '1' });
  const id = engine.start(input('step', 'T-946')).id;
  const waits = [];
  let r;
  for (let i = 0; i < 30; i++) {
    r = await settle(id);
    if (r.status !== 'waiting') break;
    waits.push(`${r.waiting.kind}/${r.waiting.step}`);
    if (r.waiting.kind === 'continue') engine.cont(id, {});
    else engine.answer(id, {});
  }
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.gapScans, 1);
  assert.equal(waits.filter((w) => w === 'continue/scan').length, 1, waits.join(' → '));
});

test('CC-94 AC8 補掃失敗後重試只重跑補掃，不清掉整份掃描', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_GAP3: '1', FAKE_FAIL_GAP: '1' });
  const id = engine.start(input('auto', 'T-947')).id;
  let r = await settle(id);
  assert.equal(r.status, 'error');
  assert.equal(r.steps.scan.status, 'error');
  assert.ok(r.steps.scan.gaps && r.steps.scan.out.impacts.length, '缺口與原本的掃描結果都還在');
  setEnv({ FAKE_EASY: '1', FAKE_GAP3: '1' }); clearLogs();
  engine.rerun(id, {});
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  const c = calls();
  assert.equal(c[0], '2／補掃', c.join(' → '));
  assert.ok(!c.some((x) => x.startsWith('2／影響分析')), '不重跑整份掃描（包含 4 個角度與合併）');
  assert.ok(r.steps.scan.out.facts.some((f) => /^補掃答案/.test(f.answer)));
});

// ── CC-119：事實查核、補掃照表單的模型、不設回合上限（T-033：影響分析改 4 角度＋合併，固定 sonnet effort high，見 t033-scan.test.js）──
const flag = (c, f) => { const i = c.args.indexOf(f); return i < 0 ? null : c.args[i + 1]; };
test('CC-119 預設模型時事實查核、補掃都不降級、不設回合上限；影響分析的角度與合併固定 sonnet high、一樣不設上限', async () => {
  setEnv({ FAKE_EASY: '1', FAKE_GAP3: '1' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-1061', { model: 'default' })).id);
  assert.equal(r.status, 'done', r.error);
  const log = readLog(argsLog), by = (n) => log.filter((c) => c.name === n);
  for (const n of ['補掃', '事實查核']) {
    assert.ok(by(n).length, n);
    for (const c of by(n)) assert.deepEqual([flag(c, '--model'), flag(c, '--max-turns')], [null, null], `${n}不降級、不設上限`);
  }
  const scans = log.filter((c) => c.step === '2' && c.name.startsWith('影響分析・'));
  assert.equal(scans.length, 5, '4 個角度加合併');
  for (const c of scans) assert.deepEqual([flag(c, '--model'), flag(c, '--effort'), flag(c, '--max-turns')], ['sonnet', 'high', null], c.name);
  assert.ok(!readLog(promptLog).some((c) => c.prompt.includes('回合有上限')), '提示詞不給回合預算');
});

test('CC-106 使用者選了 haiku 時事實查核照用 haiku', async () => {
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  const r = await settle(engine.start(input('auto', 'T-1062')).id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(readLog(argsLog).filter((c) => c.name === '事實查核').map((c) => flag(c, '--model')), ['haiku']);
});


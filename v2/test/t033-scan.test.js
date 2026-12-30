// node --test v2/test/t033-scan.test.js — T-033 S4：影響分析主路徑改 4 角度平行掃描再合併。
// 真的 spawn 假 claude（spec-fake-claude.js），在拋棄式 git 專案跑。AC2.1、AC3.1、AC3.2、AC5.1（AC2.2 的 codex／gemini 在各自的 runner 測試檔）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine, normalizeMerged, concatScans, orderSingleAngle, stripSingleAngle } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { SCAN_ANGLES } from '../core/spec/flow/prompts.js';
import * as S from '../core/spec/flow/schemas.js';
import { callsOf, CALL_COLS } from '../core/spec/report/measure.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, project, store, engine, argsLog, promptLog;
const ENV_KEYS = ['FAKE_FAIL', 'FAKE_EASY', 'FAKE_FAIL_ANGLE', 'FAKE_FAIL_MERGE', 'FAKE_MERGE_OUT', 'FAKE_GAP3'];
const setEnv = (o = {}) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, o); };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
const ANGLE_KINDS = SCAN_ANGLES.map((a) => `2／影響分析・${a.name}`);
const MERGE_KIND = '2／影響分析・合併';

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-t033scan-'));
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 1;\n');
  git(project, 'init', '-q'); git(project, 'add', '.'); git(project, 'commit', '-qm', 'init');
  argsLog = path.join(tmp, 'args.log'); promptLog = path.join(tmp, 'prompt.log');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  process.env.FAKE_ARGS_LOG = argsLog;
  process.env.FAKE_PROMPT_LOG = promptLog;
  store = createStore(path.join(tmp, 'data'));
  engine = createEngine({ store, runClaude });
});
after(() => { setEnv(); delete process.env.FAKE_ARGS_LOG; delete process.env.FAKE_PROMPT_LOG; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

async function settle(id, ms = 30000) {
  const t0 = Date.now();
  for (;;) {
    const r = store.loadRun(id);
    if (r && r.status === 'waiting' && r.waiting?.confirm && !engine.active.has(id)) { engine.answer(id, {}); continue; }
    if (r && r.status !== 'running' && !engine.active.has(id)) return r;
    if (Date.now() - t0 > ms) throw new Error('等太久：' + JSON.stringify({ status: r?.status, waiting: r?.waiting, error: r?.error }));
    await new Promise((res) => setTimeout(res, 20));
  }
}
const input = (ticketId, extra = {}) => ({ raw: '匯出報表很慢，有時候還會失敗。\n我們想一次匯出整年的資料。', source: {}, project, ticketId, mode: 'auto', model: 'opus', owner: '測試者', ...extra });
const readLog = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.name !== '邊界審查') : []);
const clearLogs = () => { fs.writeFileSync(argsLog, ''); fs.writeFileSync(promptLog, ''); };
const flag = (c, f) => { const i = c.args.indexOf(f); return i < 0 ? null : c.args[i + 1]; };
const kindOf = (c) => `${c.step}／${c.name}`;
const step2 = () => readLog(argsLog).filter((c) => c.step === '2');

test('AC2.1 影響分析不論深度都跑 4 角度唯讀掃描再合併', async () => {
  for (const review of ['simple', 'detail']) {
    setEnv({ FAKE_EASY: '1' }); clearLogs();
    const r = await settle(engine.start(input(`T-33${review === 'simple' ? 1 : 2}`, { model: 'opus', review })).id);
    assert.equal(r.status, 'done', r.error);
    const a = step2();
    const kinds = a.map(kindOf);
    for (const k of ANGLE_KINDS) assert.equal(kinds.filter((x) => x === k).length, 1, `${review} ${k}`);
    assert.equal(kinds.filter((x) => x === MERGE_KIND).length, 1, `${review} 合併`);
    for (const c of a.filter((x) => ANGLE_KINDS.includes(kindOf(x)))) assert.equal(flag(c, '--tools'), 'Read,Glob,Grep', `${review} ${c.name}`);
    assert.equal(flag(a.find((c) => kindOf(c) === MERGE_KIND), '--tools'), '', '合併不給工具');
    assert.ok(!readLog(promptLog).some((c) => c.prompt.startsWith('［步驟 2／影響分析］')), '不再有不分角度的影響分析');
    assert.equal(kinds.filter((x) => x === '2／事實查核').length, 1);
    assert.equal(kinds.filter((x) => x === '2／how／why').length, 1);
    const mi = kinds.indexOf(MERGE_KIND);
    assert.ok(kinds.indexOf('2／事實查核') > mi && kinds.indexOf('2／how／why') > mi, '事實查核與 how／why 排在合併之後');
    assert.ok(ANGLE_KINDS.every((k) => kinds.indexOf(k) < mi), '4 個角度都在合併之前');
  }
});

test('AC3.1 預設時角度與合併固定 sonnet effort high 不設回合上限並各記一筆量測', async () => {
  for (const model of ['opus', 'default']) {
    setEnv({ FAKE_EASY: '1' }); clearLogs();
    const r = await settle(engine.start(input(`T-33${model === 'opus' ? 3 : 4}`, { model })).id);
    assert.equal(r.status, 'done', r.error);
    const log = readLog(argsLog);
    for (const c of log.filter((x) => x.step === '2' && [...ANGLE_KINDS, MERGE_KIND].includes(kindOf(x)))) {
      assert.deepEqual([flag(c, '--model'), flag(c, '--effort'), flag(c, '--max-turns')], ['sonnet', 'high', null], `${model} ${c.name}`);
    }
    for (const c of log.filter((x) => !(x.step === '2' && [...ANGLE_KINDS, MERGE_KIND].includes(kindOf(x))))) {
      assert.equal(flag(c, '--effort'), null, `${model} ${kindOf(c)} 不帶 effort`);
      assert.equal(flag(c, '--max-turns'), null, `${model} ${kindOf(c)} 不設回合上限`);
    }
    for (const n of ['事實查核', '補掃']) for (const c of log.filter((x) => x.name === n)) assert.equal(flag(c, '--model'), model === 'default' ? null : model, `${model} ${n} 照表單`);
    const s2 = r.calls.filter((c) => c.step === 'scan' && [...ANGLE_KINDS, MERGE_KIND].includes(c.kind));
    assert.equal(s2.length, 5);
    assert.equal(s2.at(-1).kind, MERGE_KIND, '合併最後');
    assert.deepEqual(s2.slice(0, 4).map((c) => c.kind).sort(), [...ANGLE_KINDS].sort()); // 4 個角度平行，完成順序不一定
    for (const c of s2) assert.deepEqual([c.model, c.effort], ['sonnet', 'high'], c.kind);
    for (const c of r.calls.filter((x) => !s2.includes(x))) assert.equal(c.effort, 'default', c.kind);
    assert.ok(CALL_COLS.includes('effort'));
    assert.equal(callsOf(r).filter((c) => c.kind === '2／補掃').length, 0);
  }
});

test('AC3.2 表單選 haiku 時角度照表單且不帶 effort、合併仍是 sonnet high', async () => {
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  const r = await settle(engine.start(input('T-335', { model: 'haiku' })).id);
  assert.equal(r.status, 'done', r.error);
  const log = readLog(argsLog);
  for (const c of log.filter((x) => ANGLE_KINDS.includes(kindOf(x)))) assert.deepEqual([flag(c, '--model'), flag(c, '--effort')], ['haiku', null], c.name);
  const m = log.find((x) => kindOf(x) === MERGE_KIND);
  assert.deepEqual([flag(m, '--model'), flag(m, '--effort')], ['sonnet', 'high']);
  assert.equal(flag(log.find((x) => x.name === '事實查核'), '--model'), 'haiku');
  const ang = r.calls.filter((c) => ANGLE_KINDS.includes(c.kind));
  assert.equal(ang.length, 4);
  for (const c of ang) assert.deepEqual([c.model, c.effort], ['haiku', 'default'], c.kind);
  const mc = r.calls.find((c) => c.kind === MERGE_KIND);
  assert.deepEqual([mc.model, mc.effort], ['sonnet', 'high']);
  for (const c of r.calls.filter((x) => !ANGLE_KINDS.includes(x.kind) && x.kind !== MERGE_KIND)) assert.equal(c.effort, 'default', c.kind);
});

test('AC5.1 兩個以上角度成功時呼叫合併並以合併結果寫成同樣鍵的 scan.out', async () => {
  const mergeOut = path.join(tmp, 'merge-out.json');
  fs.writeFileSync(mergeOut, JSON.stringify({
    impacts: [
      { req: 'R1', area: '模組', where: 'src/merged/only.ts:7', finding: '合併後的影響甲', contact: '', risk: '中', confidence: '高', singleAngle: true },
      { req: 'R2', area: '資料', where: 'src/merged/two.ts:9', finding: '合併後的影響乙', contact: '', risk: '低', confidence: '高', singleAngle: false },
    ],
    tests: [], structure: [], projectSync: [], testability: [], recentChanges: [],
    facts: [
      { q: '合併事實一？', answer: '只有一個角度看到的答案', evidence: 'src/merged/only.ts:7', singleAngle: true },
      { q: '合併事實二？', answer: '兩個角度都看到的答案', evidence: 'src/merged/two.ts:9', singleAngle: false },
    ],
    docsMismatch: [],
    questions: [{ id: 'M1', kind: '判斷', askWho: '企劃', question: '合併出來的題目？', background: '合併', blocks: [], reversible: true, options: [{ key: 'A', text: '甲', recommended: true }, { key: 'B', text: '乙', recommended: false }], cost: '無', default: '甲' }],
    reversible: { answer: '能', why: '合併' }, needsDecision: { answer: false, why: '合併' }, clarity: '清楚', costOfError: '便宜', size: 'S', sizeWhy: '合併後規模', paths: ['src/merged/only.ts'],
  }));
  setEnv({ FAKE_EASY: '1', FAKE_MERGE_OUT: mergeOut }); clearLogs();
  const r = await settle(engine.start(input('T-336', { model: 'opus' })).id);
  assert.equal(r.status, 'done', r.error);
  const mp = readLog(promptLog).filter((c) => c.prompt.startsWith('［步驟 2／影響分析・合併］'));
  assert.equal(mp.length, 1);
  assert.equal((mp[0].prompt.match(/^角度：.+$/gm) || []).length, 4, '4 行角度');
  const o = r.steps.scan.out;
  assert.deepEqual(o.impacts.map((x) => x.finding), ['合併後的影響甲', '合併後的影響乙']);
  assert.deepEqual(o.facts.map((x) => x.q), ['合併事實一？', '合併事實二？']);
  assert.deepEqual(o.questions.map((q) => q.question), ['合併出來的題目？']);
  assert.ok(o.questions.every((q) => q.id), '題目有 id');
  for (const x of [...o.impacts, ...o.facts]) assert.ok(!('singleAngle' in x), '項目上不留 singleAngle');
  assert.deepEqual(o.singleAngle, { facts: [0], impacts: [0] }, '事實查核與排序後 singleAngle 項目的位置');
  const keys = Object.keys(o).sort();
  // 483e6b3 的 scan.out 鍵集合：SCAN 的所有鍵＋事實查核（factChecks）＋how／why 那一組；現在多一個 singleAngle
  const BASE = [...Object.keys(S.SCAN.properties), 'factChecks', 'how', 'howItWorks', 'whyRecord', 'whyUnknown', 'conflicts'];
  assert.deepEqual(keys, [...BASE, 'singleAngle'].sort(), '鍵集合只多 singleAngle');
  assert.ok(keys.includes('singleAngle'));
  const specFile = fs.readdirSync(path.join(project, 'docs', 'specs')).filter((f) => f.startsWith('T-336'))[0];
  const text = fs.readFileSync(path.join(project, 'docs', 'specs', specFile), 'utf8');
  assert.ok(!text.includes('singleAngle') && !text.includes('［單一角度］'), 'spec 文件不含標記');
});


// ── 失敗路徑（R5、R7、R8、B5、B12）──
const angleOf = (prompt) => SCAN_ANGLES.find((a) => prompt.startsWith(`［步驟 2／影響分析・${a.name}］`));
const isMergeP = (prompt) => prompt.startsWith('［步驟 2／影響分析・合併］');
const infos = (r) => (r.steps.scan.log || []).filter((l) => l.kind === 'info').map((l) => l.text);
const waitRun = async (eng, id) => { for (;;) { const r = store.loadRun(id); if (r.status !== 'running' && !eng.active.has(id)) return r; await new Promise((s) => setTimeout(s, 20)); } };
// 取消用：輪詢提示詞紀錄，等指定的呼叫出現
const waitPrompt = async (pred, ms = 20000) => { const t0 = Date.now(); while (!readLog(promptLog).some(pred)) { if (Date.now() - t0 > ms) throw new Error('等不到提示詞'); await new Promise((s) => setTimeout(s, 20)); } };
const mergePrompts = () => readLog(promptLog).filter((c) => c.prompt.startsWith('［步驟 2／影響分析・合併］'));

test('AC5.3 只有一個角度成功時跳過合併直接正規化並記 info', async () => {
  const keep = '入口與呼叫者';
  let data = null;
  const eng2 = createEngine({ store, runClaude: async (o) => { const x = await runClaude(o); if (o.prompt.startsWith(`［步驟 2／影響分析・${keep}］`)) data = JSON.parse(JSON.stringify(x.data)); return x; } });
  setEnv({ FAKE_EASY: '1', FAKE_FAIL_ANGLE: SCAN_ANGLES.map((a) => a.name).filter((n) => n !== keep).join(',') }); clearLogs();
  const r = await waitRun(eng2, eng2.start(input('T-351')).id);
  assert.equal(r.steps.scan.status, 'done', r.error);
  assert.ok(!readLog(argsLog).some((c) => kindOf(c) === MERGE_KIND), '沒有合併呼叫');
  const exp = stripSingleAngle(orderSingleAngle(normalizeMerged(data))).out;
  assert.deepEqual(r.steps.scan.out.impacts, exp.impacts);
  assert.deepEqual(r.steps.scan.out.singleAngle, { facts: [], impacts: [] });
  assert.ok(infos(r).includes(`只有 1 個角度成功（${keep}），跳過合併`));
});

test('AC7.1 單一角度失敗時其他角度照常合併並記 info', async () => {
  const bad = '生命週期與例外路徑';
  setEnv({ FAKE_EASY: '1', FAKE_FAIL_ANGLE: bad }); clearLogs();
  const r = await settle(engine.start(input('T-352')).id);
  assert.equal(r.steps.scan.status, 'done', r.error);
  const mp = mergePrompts();
  assert.equal(mp.length, 1);
  assert.equal((mp[0].prompt.match(/^角度：.+$/gm) || []).length, 3);
  assert.ok(!mp[0].prompt.includes(`角度：${bad}`));
  assert.ok(infos(r).some((t) => t.startsWith(`影響分析角度「${bad}」失敗：`)));
  assert.ok(r.calls.find((c) => c.kind === `2／影響分析・${bad}`).error != null);
});

test('AC7.2 全部角度失敗時丟出原始錯誤不寫 scan.out 且可重試', async () => {
  setEnv({ FAKE_FAIL: '2', FAKE_EASY: '1' }); clearLogs();
  const id = engine.start(input('T-353')).id;
  let r = await settle(id);
  assert.equal(r.steps.scan.status, 'error');
  assert.match(r.steps.scan.error, /claude auth login/);
  assert.equal(r.steps.scan.out, undefined);
  assert.equal(mergePrompts().length, 0, '沒有合併呼叫');
  setEnv({ FAKE_EASY: '1' });
  engine.rerun(id, {});
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.steps.scan.status, 'done');
});

test('AC7.3 角度掃描或合併中取消時照樣中止不寫 scan.out', async () => {
  for (const [key, pred] of [
    ['2・入口與呼叫者', (c) => c.prompt.startsWith('［步驟 2／影響分析・入口與呼叫者］')],
    ['2・合併', (c) => c.prompt.startsWith('［步驟 2／影響分析・合併］')],
  ]) {
    setEnv({ FAKE_EASY: '1' }); process.env.FAKE_DELAY_KEY = key; clearLogs();
    const id = engine.start(input(`T-354${key === '2・合併' ? 'b' : 'a'}`)).id;
    await waitPrompt(pred);
    engine.cancel(id);
    const r = await settle(id);
    delete process.env.FAKE_DELAY_KEY;
    assert.notEqual(r.steps.scan.status, 'done', key);
    assert.equal(r.steps.scan.out, undefined, key);
    if (key === '2・合併') {
      assert.ok(!infos(r).some((t) => t.includes('改用程式串接')), '取消不走串接');
      assert.ok(!readLog(promptLog).some((c) => c.name === '事實查核'), '沒有事實查核');
    }
  }
});

test('AC8.2 合併失敗或逾時時改用程式串接並記 info 不讓整步失敗', async () => {
  const outs = {};
  const rec = (inject) => createEngine({ store, runClaude: async (o) => {
    const a = angleOf(o.prompt);
    if (inject && isMergeP(o.prompt)) throw Object.assign(new Error('逾時'), { code: 'ABORTED' }); // 外部 signal 沒有 abort
    const x = await runClaude(o);
    if (a) outs[a.name] = JSON.parse(JSON.stringify(x.data));
    return x;
  } });
  // (a) 假 claude 合併失敗
  setEnv({ FAKE_EASY: '1', FAKE_FAIL_MERGE: '1' }); clearLogs();
  const ea = rec(false);
  let r = await waitRun(ea, ea.start(input('T-355')).id);
  assert.equal(r.steps.scan.status, 'done', r.error);
  assert.deepEqual(r.steps.scan.out.singleAngle, { facts: [], impacts: [] });
  assert.ok(infos(r).some((t) => t.startsWith('合併失敗，改用程式串接：')));
  const c = readLog(argsLog).map(kindOf);
  assert.equal(c.filter((k) => k === '2／事實查核').length, 1);
  assert.equal(c.filter((k) => k === '2／how／why').length, 1);
  const exp = stripSingleAngle(orderSingleAngle(normalizeMerged(concatScans(SCAN_ANGLES.map((a) => outs[a.name]))))).out;
  for (const k of ['impacts', 'facts', 'questions']) assert.deepEqual(r.steps.scan.out[k], exp[k], k);
  const ids = r.steps.scan.out.questions.map((q) => q.id);
  assert.equal(new Set(ids).size, ids.length, 'question id 唯一');
  // (b) 合併逾時（ABORTED 但外部 signal 沒 abort）
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  const eb = rec(true);
  r = await waitRun(eb, eb.start(input('T-356')).id);
  assert.equal(r.steps.scan.status, 'done', r.error);
  assert.deepEqual(r.steps.scan.out.singleAngle, { facts: [], impacts: [] });
  assert.ok(infos(r).some((t) => t.startsWith('合併失敗，改用程式串接：')));
  const c2 = readLog(argsLog).map(kindOf);
  assert.equal(c2.filter((k) => k === '2／事實查核').length, 1);
  assert.equal(c2.filter((k) => k === '2／how／why').length, 1);
});

test('AC7.4 四個角度都成功時不記失敗 info 且全部送進合併', async () => {
  setEnv({ FAKE_EASY: '1' }); clearLogs();
  const r = await settle(engine.start(input('T-357')).id);
  assert.equal(r.steps.scan.status, 'done', r.error);
  assert.ok(!infos(r).some((t) => t.startsWith('影響分析角度「')));
  const mp = mergePrompts();
  assert.equal(mp.length, 1);
  assert.equal((mp[0].prompt.match(/^角度：.+$/gm) || []).length, 4);
  for (const k of ANGLE_KINDS) assert.equal(r.calls.find((c) => c.kind === k).error ?? null, null, k);
});

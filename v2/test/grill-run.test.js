// 一次問完（面板版）引擎：出題 → 作答 → 下一輪 → 收尾；紀錄 md、移除進 trash（假 runClaude、拋棄式資料夾）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGrill, buildPrompt } from '../../features/grill/lib/grill-run.js';
import { createStore } from '../core/spec/store.js';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-grillrun-'));
// 舊格式紀錄（T-007 之前建立的，沒有 format）：存一筆空的再重試＝從第 1 輪開始出題，走舊的 SCHEMA／buildPrompt
const legacyStart = (store, g, o) => {
  const run = { id: store.newId(), createdAt: new Date().toISOString(), ...o, status: 'error', rounds: [], summary: null, log: [], error: '（舊紀錄）', cost: 0 };
  store.saveRun(run); g.retry(run.id);
  return run;
};
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(fn(), '等不到狀態'); };

test('兩輪問答後收尾：題號跨輪連續、答案進下一輪提示詞、md 紀錄、移除搬進 trash', async () => {
  const prompts = [];
  const replies = [
    { done: false, questions: [{ title: '開關放哪', body: '設定頁或頂列', options: ['A 設定頁', 'B 頂列'], rec: 'A', why: '少用' }, { title: '預設', body: '', options: ['A 跟系統', 'B 自訂'], rec: 'A 跟系統', why: '' }], summary: { text: '', decisions: [], open: [] } },
    { done: false, questions: [{ title: 'Q3 要動畫嗎', body: '切換時', options: ['A 要', 'B 不要'], rec: 'B 不要', why: '簡單' }], summary: { text: '', decisions: [], open: [] } },
    { done: true, questions: [], summary: { text: '放設定頁、跟系統', decisions: [{ q: 'Q1', decision: '設定頁' }], open: ['動畫'] } },
  ];
  const runClaude = async ({ prompt, tools }) => { prompts.push({ prompt, tools }); return { data: replies.shift(), cost: 0.01 }; };
  const store = createStore(DIR);
  const g = createGrill({ store, runClaude });

  // T-007 GAP-25（已自動套用 A）：新紀錄一律 format:'brief'；這個測試守的是舊紀錄的流程，改成先存一筆舊格式（沒有 format）的紀錄再接著出題，斷言不變
  let run = legacyStart(store, g, { topic: '深色模式', project: '', model: 'haiku' });
  await until(() => store.loadRun(run.id).status === 'waiting');
  run = store.loadRun(run.id);
  assert.equal(prompts[0].tools, 'none', '沒給專案不給工具');
  assert.deepEqual(run.rounds[0].questions.map((q) => q.id), ['Q1', 'Q2']);
  assert.equal(run.rounds[0].questions[0].rec, 'A 設定頁', '推薦代號對到選項');

  g.answer(run.id, { Q1: { v: 'A 設定頁', how: 'rec' }, Q2: { v: '', how: 'skip' } });
  await until(() => store.loadRun(run.id).status === 'waiting' && store.loadRun(run.id).rounds.length === 2);
  assert.match(prompts[1].prompt, /Q1 開關放哪[\s\S]*回答：A 設定頁（採推薦）[\s\S]*Q2 預設[\s\S]*回答：（略過，先不決定）/);
  assert.match(prompts[1].prompt, /題號從 Q3 開始/);
  assert.match(prompts[1].prompt, /題目內容：設定頁或頂列/, '題目內文要帶進下一輪，代號回答才對得上');
  assert.equal(store.loadRun(run.id).rounds[1].questions[0].id, 'Q3');
  assert.equal(store.loadRun(run.id).rounds[1].questions[0].title, '要動畫嗎', 'AI 自己加的題號拿掉');
  assert.throws(() => g.answer('nope', {}), /找不到/);

  g.finish(run.id);
  await until(() => store.loadRun(run.id).status === 'done');
  run = store.loadRun(run.id);
  assert.match(prompts[2].prompt, /現在收尾/);
  assert.deepEqual(run.rounds[1].answers, {}, '收尾時這一輪剩下的當略過');
  assert.equal(run.summary.decisions[0].decision, '設定頁');
  assert.ok(Math.abs(run.cost - 0.03) < 1e-9);

  const md = fs.readFileSync(g.mdFile(run), 'utf8');
  assert.match(md, /^# 一次問完：深色模式/);
  assert.match(md, /## 定案[\s\S]*\*\*Q1\*\*：設定頁[\s\S]*還沒決定：\n- 動畫/);
  assert.match(md, /### Q3 要動畫嗎[\s\S]*\*\*回答：（略過，先不決定）\*\*/);

  const dest = g.remove(run.id);
  assert.ok(fs.existsSync(path.join(dest, 'record.md')), '移除＝整個資料夾搬進 trash');
  assert.equal(store.loadRun(run.id), null);
});

test('出錯可重試、執行中不能移除；recover 把中斷的標成出錯；有專案才給唯讀工具', async () => {
  let fail = true, release;
  const runClaude = async ({ tools }) => {
    assert.equal(tools, 'readonly');
    if (fail) { fail = false; throw new Error('boom'); }
    await new Promise((r) => { release = r; });
    return { data: { done: true, questions: [], summary: { text: 'ok', decisions: [], open: [] } } };
  };
  const store = createStore(DIR);
  const g = createGrill({ store, runClaude });
  const run = g.start({ topic: 't', project: DIR });
  await until(() => store.loadRun(run.id).status === 'error');
  assert.equal(store.loadRun(run.id).error, 'boom');
  g.retry(run.id);
  await until(() => !!release);
  assert.throws(() => g.remove(run.id), /先停止/);
  assert.ok(buildPrompt(store.loadRun(run.id)).includes(`專案目錄：${DIR}`));
  release();
  await until(() => store.loadRun(run.id).status === 'done');

  const r2 = store.loadRun(run.id); r2.status = 'running'; store.saveRun(r2);
  createGrill({ store, runClaude }).recover();
  assert.equal(store.loadRun(run.id).status, 'error');
});

test('#124：runner 回 cost:null（codex／gemini）時紀錄分得出「費用未知」，cost 不變 NaN；claude 的數字照舊、不多欄位', async () => {
  const replies = [{ cost: 0.01, turns: 2 }, { cost: null, turns: 1 }];
  const data = { done: false, questions: [{ title: '要嗎', body: '', options: ['A 要', 'B 不要'], rec: 'A 要', why: '' }], summary: { text: '', decisions: [], open: [] } };
  const runClaude = async () => ({ data, ...replies.shift() });
  const store = createStore(DIR);
  const g = createGrill({ store, runClaude });
  const run = g.start({ topic: '費用', project: '' });
  await until(() => store.loadRun(run.id).status === 'waiting');
  let r = store.loadRun(run.id);
  assert.equal(r.cost, 0.01); assert.equal('costUnknown' in r, false, '全是數字：不寫旗標');
  g.answer(run.id, { Q1: { v: 'A 要', how: 'rec' } });
  await until(() => store.loadRun(run.id).status === 'waiting' && store.loadRun(run.id).rounds.length === 2);
  r = store.loadRun(run.id);
  assert.equal(r.costUnknown, true, '有一輪不知道費用');
  assert.equal(r.cost, 0.01, '已知的部分照留、null 不加成 NaN');
});

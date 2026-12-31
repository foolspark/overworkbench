// node --test v2/test/spec-pipeline-adjust.test.js — 端到端：真的 spawn 假 claude（spec-fake-claude.js），在拋棄式 git 專案跑完整流程。共用設定在 spec-pipeline-setup.js。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, assert, fs, os, path, createStore, createEngine, suggestTicketId, ymd, runClaude, SCAN_ANGLES, tmp, project, store, engine, argsLog, promptLog, setClaudeHook, setEnv, until, input, readLog, settle, finish, doneRun, changelog, TEXT, adjustDone, rejects } from './spec-pipeline-setup.js';
import { stripDigest } from '../core/spec/flow/render.js';

// ── 調整已完成的 spec（T-003）之一

test('B4 特性：沒調整過的 run，第 3 步只呼叫追問、不呼叫依調整出題', async () => {
  fs.writeFileSync(argsLog, '');
  await doneRun({ ticketId: 'T-201' });
  const s3 = readLog(argsLog).filter((c) => c.step === '3');
  assert.ok(s3.length >= 1 && s3.every((c) => c.name === '追問'), JSON.stringify(s3.map((c) => c.name)));
});

test('AC1.3 未完成的 run 不能調整', async () => {
  setEnv({ FAKE_EASY: '1' });
  const running = engine.start(input('gate', { ticketId: 'T-202' }));
  rejects(() => engine.adjust(running.id, { text: '改一下' }), 409, /^只有已完成的 spec 才能調整$/);
  await until(running.id, (x) => x.status !== 'running');
  setEnv();
  const waiting = await until(engine.start(input('gate', { ticketId: 'T-203' })).id, (x) => x.status !== 'running');
  assert.equal(waiting.status, 'waiting');
  setEnv({ FAKE_FAIL: '2' });
  const error = await until(engine.start(input('gate', { ticketId: 'T-204' })).id, (x) => x.status !== 'running');
  assert.equal(error.status, 'error');
  setEnv();
  const c = await until(engine.start(input('gate', { ticketId: 'T-205' })).id, (x) => x.status !== 'running');
  const cancelled = engine.cancel(c.id);
  assert.equal(cancelled.status, 'cancelled');
  for (const r of [waiting, error, cancelled]) {
    const before = JSON.stringify(store.loadRun(r.id));
    rejects(() => engine.adjust(r.id, { text: '改一下' }), 409, /^只有已完成的 spec 才能調整$/);
    assert.equal(JSON.stringify(store.loadRun(r.id)), before);
  }
  assert.equal(store.loadRun(running.id).adjusting, undefined);
});

test('AC1.4 調整內容空白或過長時拒絕', async () => {
  const r = await doneRun({ ticketId: 'T-206' });
  const before = JSON.stringify(store.loadRun(r.id));
  for (const text of ['', '   \n ', 'x'.repeat(2001)]) {
    rejects(() => engine.adjust(r.id, { text }), 400, /./);
    assert.equal(JSON.stringify(store.loadRun(r.id)), before);
  }
});

test('AC2.1 調整時第三步呼叫 AI 依原 spec 出 ADJ 題', async () => {
  const r0 = await doneRun({ ticketId: 'T-207' });
  fs.writeFileSync(argsLog, ''); fs.writeFileSync(promptLog, '');
  engine.adjust(r0.id, { text: '把 AC2.1 的時間改成 60 秒' });
  const r = await until(r0.id, (x) => x.status !== 'running');
  assert.deepEqual(r.waiting, { kind: 'questions', step: 'ask', qids: ['ADJ-1'], round: 1 });
  const call = readLog(argsLog).filter((c) => c.step === '3');
  assert.equal(call.length, 1);
  assert.equal(call[0].args[call[0].args.indexOf('--tools') + 1], '', 'CC-94：依調整出題不給工具');
  const p = readLog(promptLog).find((c) => c.step === '3').prompt;
  assert.ok(p.startsWith('［步驟 3／依調整出題］'));
  assert.ok(p.includes(stripDigest(r0.steps.spec.markdown).trim()), '提示詞要有原 spec 的 Markdown');
  assert.ok(r0.steps.spec.markdown.includes('## 人讀重點') && !p.includes('## 人讀重點'), '人讀重點只給人看，不送進調整提示詞');
  assert.ok(p.includes('把 AC2.1 的時間改成 60 秒'));
  const adj = r.questions.filter((q) => q.id.startsWith('ADJ-'));
  assert.deepEqual(adj.map((q) => [q.id, q.step, q.adj]), [['ADJ-1', 'ask', 1], ['ADJ-2', 'ask', 1]]);
  assert.ok(r.steps.ask.out.message);
  assert.equal(r.steps.ask.out.total, 2);
  assert.equal(r.steps.ask.out.must, 1);
  assert.deepEqual(r.questions.filter((q) => !q.id.startsWith('ADJ-')), r0.questions);
  assert.deepEqual(r.decisions.slice(0, r0.decisions.length), r0.decisions);
  assert.deepEqual(r.decisions.slice(r0.decisions.length).map((d) => [d.q, d.basis]), [['ADJ-2', '沒回就照預設']], '可以回頭的題照預設先記');
});

test('AC2.3 調整沒有要問的題時直接修訂（gate、auto）', async () => {
  for (const mode of ['gate', 'auto']) {
    setEnv({ FAKE_EASY: '1' });
    const r0 = await finish(engine.start(input(mode, { ticketId: 'T-208' })).id);
    assert.equal(r0.status, 'done', r0.error);
    setEnv({ FAKE_EASY: '1', FAKE_ADJ_NONE: '1' });
    fs.writeFileSync(argsLog, '');
    engine.adjust(r0.id, { text: '把 AC2.1 的時間改成 60 秒' });
    const r = await finish(r0.id);
    assert.equal(r.status, 'done', `${mode}：${r.error}`);
    assert.equal(r.steps.ask.out.total, 0);
    assert.deepEqual(readLog(argsLog).map((c) => `${c.step}／${c.name}`), ['3／依調整出題', '3／追問', '4／依調整修訂', '4／自我審查', '5／細分', '5／補細節', '5／自我審查'], mode);
    assert.equal(changelog(fs.readFileSync(r.result.file, 'utf8')).pop(), `- v1.1 ${ymd()} 調整：${'把 AC2.1 的時間改成 60 秒'}（無新決策）`);
  }
});

test('AC2.2 調整題停下等人並以原 spec 為底修訂', async () => {
  for (const [mode, qids] of [['gate', ['ADJ-1']], ['step', ['ADJ-1', 'ADJ-2']]]) {
    const r0 = await doneRun({ ticketId: 'T-210' }, undefined, mode);
    const k = r0.decisions.length;
    fs.writeFileSync(promptLog, '');
    engine.adjust(r0.id, { text: TEXT });
    let r = await settle(r0.id);
    assert.deepEqual(r.waiting, { kind: 'questions', step: 'ask', qids, round: 1 }, mode);
    rejects(() => engine.answer(r0.id, { answers: {} }), 400, /^還有 1 題要你決定：ADJ-1$/);
    engine.answer(r0.id, { answers: { 'ADJ-1': { choice: 'B' } } });
    r = await finish(r0.id);
    assert.deepEqual(r.decisions.slice(0, k), r0.decisions, mode);
    assert.deepEqual(r.decisions.slice(k).map((d) => [d.id, d.q, d.choice]), [[`D${k + 1}`, 'ADJ-1', 'B'], [`D${k + 2}`, 'ADJ-2', 'A']], mode);
    const p = readLog(promptLog).find((c) => c.step === '4').prompt;
    assert.ok(p.startsWith('［步驟 4／依調整修訂］'), mode);
    assert.ok(p.includes(JSON.stringify(r0.steps.spec.out, null, 1)), `${mode}：提示詞要有原 spec 的 JSON`);
    assert.ok(p.includes(TEXT), mode);
  }
  // 全自動不停：必答題照建議、標未確認
  const r0 = await doneRun({ ticketId: 'T-210' }, undefined, 'auto');
  engine.adjust(r0.id, { text: TEXT });
  const r = await settle(r0.id);
  assert.equal(r.status, 'done', r.error);
  const d = r.decisions.find((x) => x.q === 'ADJ-1');
  assert.deepEqual([d.choice, d.by, d.assumed], ['A', 'AI', true]);
});

test('AC2.4 第二次調整的題目接著編號且只問新題', async () => {
  const r0 = await doneRun({ ticketId: 'T-211' });
  let r = await adjustDone(r0.id, '第一次調整');
  assert.equal(r.status, 'done', r.error);
  setClaudeHook(async (o) => { const x = await runClaude(o); if (o.prompt.startsWith('［步驟 3／依調整出題］')) x.data.questions = x.data.questions.slice(0, 1); return x; });
  try { engine.adjust(r0.id, { text: '第二次調整' }); r = await settle(r0.id); } finally { setClaudeHook(null); }
  assert.deepEqual(r.waiting, { kind: 'questions', step: 'ask', qids: ['ADJ-3'], round: 1 });
  assert.deepEqual(r.questions.filter((q) => q.adj === 2).map((q) => [q.id, q.step]), [['ADJ-3', 'ask']]);
  assert.equal(r.steps.ask.out.total, 1);
  rejects(() => engine.answer(r0.id, { answers: { 'ADJ-1': { choice: 'A' }, 'ADJ-2': { choice: 'A' } } }), 400, /^還有 1 題要你決定：ADJ-3$/);
  engine.answer(r0.id, { answers: { 'ADJ-3': { choice: 'B' } } });
  r = await finish(r0.id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.decisions.map((d) => d.q), ['Q1', 'ADJ-1', 'ADJ-2', 'ADJ-3']);
});

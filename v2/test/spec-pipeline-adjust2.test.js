// node --test v2/test/spec-pipeline-adjust2.test.js — 端到端：真的 spawn 假 claude（spec-fake-claude.js），在拋棄式 git 專案跑完整流程。共用設定在 spec-pipeline-setup.js。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, assert, fs, os, path, createStore, createEngine, suggestTicketId, ymd, runClaude, SCAN_ANGLES, tmp, project, store, engine, argsLog, promptLog, setClaudeHook, setEnv, until, input, readLog, settle, finish, doneRun, changelog, TEXT, adjustDone, rejects } from './spec-pipeline-setup.js';

// ── 調整已完成的 spec（T-003）之二

test('AC1.5 可以連續調整第二次並升到 v1.2', async () => {
  const r0 = await doneRun({ ticketId: 'T-212' });
  setEnv({ FAKE_EASY: '1', FAKE_ADJ_NONE: '1' });
  let r = await adjustDone(r0.id, '第一次調整');
  assert.equal(r.result.version, 'v1.1');
  r = await adjustDone(r0.id, '第二次調整');
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.adjustments.length, 2);
  assert.equal(r.result.version, 'v1.2');
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.match(md.split('\n')[0], /^# SPEC T-212 v1\.2：/);
  assert.deepEqual(changelog(md).map((l) => l.split(' ')[1]), ['v1', 'v1.1', 'v1.2']);
});

test('AC3.1 調整後覆寫原檔升版並寫變更紀錄', async () => {
  const r0 = await doneRun({ ticketId: 'T-214' });
  const d0 = r0.result.date, k = r0.decisions.length;
  const specs = () => fs.readdirSync(path.dirname(r0.result.file)).filter((n) => n.startsWith('T-214')).sort();
  const files = specs();
  const r = await adjustDone(r0.id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.result.file, r0.result.file);
  assert.deepEqual(specs(), files, '沒有產生 -2 檔');
  const md = fs.readFileSync(r.result.file, 'utf8');
  assert.match(md.split('\n')[0], /^# SPEC T-214 v1\.1：/);
  const ids = r.decisions.slice(k).map((d) => d.id);
  assert.deepEqual(ids, ['D2', 'D3']);
  assert.deepEqual(changelog(md), [`- v1 ${d0} 初版（需求規格；模式：關鍵題才停；模型：haiku）`, `- v1.1 ${ymd()} 調整：${TEXT}（新決策 D2–D3）`]);
  assert.equal(r.result.version, 'v1.1');
  assert.deepEqual(r.versions[0], { version: 'v1', date: d0 });
  assert.deepEqual(r.adjustments[0].decisions, ids);
  assert.equal(r.adjusting, null);
});

test('AC3.3 覆寫前備份舊版到 trash', async () => {
  const r0 = await doneRun({ ticketId: 'T-215' });
  fs.appendFileSync(r0.result.file, '\n手動加的一行\n');
  const edited = fs.readFileSync(r0.result.file, 'utf8');
  setEnv({ FAKE_EASY: '1', FAKE_ADJ_NONE: '1' });
  const r = await adjustDone(r0.id);
  assert.equal(r.status, 'done', r.error);
  const trash = path.join(store.dataDir, 'trash');
  const baks = fs.readdirSync(trash).filter((n) => new RegExp(`^${r0.id}-v1-\\d+\\.md$`).test(n));
  assert.equal(baks.length, 1);
  assert.equal(fs.readFileSync(path.join(trash, baks[0]), 'utf8'), edited);
  const logs = r.steps.spec.log.map((l) => l.text);
  assert.ok(logs.includes(`舊版已備份到 ${path.join(trash, baks[0])}`), logs.join('\n'));
  assert.ok(logs.includes('檔案在產出後被手動改過'));
});

test('AC3.7 原檔不在時照樣寫回並略過備份', async () => {
  const proj = path.join(tmp, 'proj-nofile'); // 英文名：Node 25 在 Windows 的 rmSync(recursive) 遇到中文路徑會靜默失敗
  fs.mkdirSync(proj, { recursive: true });
  const r0 = await doneRun({ ticketId: 'T-216', project: proj });
  fs.rmSync(path.join(proj, 'docs'), { recursive: true, force: true });
  setEnv({ FAKE_EASY: '1', FAKE_ADJ_NONE: '1' });
  const r = await adjustDone(r0.id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.result.file, r0.result.file);
  assert.ok(fs.existsSync(r.result.file));
  const trash = path.join(store.dataDir, 'trash');
  assert.ok(!(fs.existsSync(trash) && fs.readdirSync(trash).some((n) => n.startsWith(r0.id))));
  assert.ok(r.steps.spec.log.some((l) => l.text === '原檔不存在，略過備份'));
  assert.equal(r.result.version, 'v1.1');
});

test('B10 特性：沒調整過的 run 等你時取消變 cancelled，出錯時取消不動', async () => {
  setEnv();
  const w = await settle(engine.start(input('gate', { ticketId: 'T-217' })).id);
  assert.equal(w.status, 'waiting');
  const c = engine.cancel(w.id);
  assert.equal(c.status, 'cancelled');
  assert.equal(c.steps.ask.status, 'cancelled');
  setEnv({ FAKE_FAIL: '2' });
  const e = await settle(engine.start(input('gate', { ticketId: 'T-218' })).id);
  assert.equal(e.status, 'error');
  const before = JSON.stringify(store.loadRun(e.id));
  assert.equal(engine.cancel(e.id).status, 'error');
  assert.equal(JSON.stringify(store.loadRun(e.id)), before);
});

test('AC2.6 調整中出錯重試不會清掉決策', async () => {
  const r0 = await doneRun({ ticketId: 'T-219' });
  const k = r0.decisions.length;
  setEnv({ FAKE_EASY: '1', FAKE_FAIL: '4' });
  let r = await adjustDone(r0.id);
  assert.equal(r.status, 'error');
  assert.equal(r.steps.plan.status, 'error');
  const adjDecisions = r.decisions.slice(k);
  assert.deepEqual(adjDecisions.map((d) => d.q), ['ADJ-1', 'ADJ-2']);
  for (const step of ['classify', 'scan']) rejects(() => engine.rerun(r0.id, { step }), 409, /./);
  setEnv({ FAKE_EASY: '1' });
  fs.writeFileSync(argsLog, '');
  const re = engine.rerun(r0.id, {});
  assert.deepEqual(re.decisions, [...r0.decisions, ...adjDecisions]);
  assert.equal(re.adjusting.n, 1);
  assert.equal(re.steps.ask.status, 'done');
  r = await finish(r0.id);
  assert.equal(r.status, 'done', r.error);
  // T-016 D15：調整也走新分工——第 4 步出大綱、第 5 步細分後審查
  assert.deepEqual(readLog(argsLog).map((c) => `${c.step}／${c.name}`), ['4／依調整修訂', '4／自我審查', '5／細分', '5／補細節', '5／自我審查']);
  assert.deepEqual(r.decisions, [...r0.decisions, ...adjDecisions]);
  assert.equal(r.result.version, 'v1.1');
});

test('AC3.5 調整中取消還原回調整前的已完成狀態', async () => {
  const same = (r, r0, label) => {
    assert.equal(r.status, 'done', label);
    for (const s of ['ask', 'plan', 'spec']) assert.deepEqual(r.steps[s], r0.steps[s], `${label}：steps.${s}`);
    for (const f of ['questions', 'decisions', 'reply', 'askRound', 'result', 'adjustments', 'versions']) assert.deepEqual(r[f], r0[f], `${label}：${f}`);
    assert.ok(!r.questions.some((q) => q.adj), label);
    assert.equal(r.adjusting, null, label);
    assert.equal(fs.readFileSync(r.result.file, 'utf8'), r0.steps.spec.markdown, `${label}：spec 檔沒被改`);
  };
  // 第 3 步等你回答
  let r0 = await doneRun({ ticketId: 'T-220' });
  engine.adjust(r0.id, { text: TEXT });
  assert.equal((await settle(r0.id)).waiting.step, 'ask');
  same(engine.cancel(r0.id), r0, '等你');
  same(store.loadRun(r0.id), r0, '等你（存檔）');
  // 第 4 步出錯
  r0 = await doneRun({ ticketId: 'T-221' });
  setEnv({ FAKE_EASY: '1', FAKE_ADJ_NONE: '1', FAKE_FAIL: '4' });
  engine.adjust(r0.id, { text: TEXT });
  const e = await settle(r0.id);
  assert.equal(e.status, 'error'); assert.equal(e.steps.plan.status, 'error');
  same(engine.cancel(r0.id), r0, '出錯');
  // 第 4 步執行中：API 回傳當下可能還是 running，要等到 done
  r0 = await doneRun({ ticketId: 'T-222' });
  setEnv({ FAKE_EASY: '1', FAKE_ADJ_NONE: '1', FAKE_DELAY: '1500' }); // 放慢，取消時第 4 步一定還在跑
  engine.adjust(r0.id, { text: TEXT });
  for (let t = Date.now(); store.loadRun(r0.id).steps.plan.status !== 'running'; ) { assert.ok(Date.now() - t < 15000, '等不到第 4 步'); await new Promise((res) => setTimeout(res, 10)); }
  const c = engine.cancel(r0.id);
  assert.equal(c.steps.plan.status, 'running', '取消時第 4 步還在跑');
  try { same(await until(r0.id, (x) => x.status === 'done'), r0, '執行中'); } finally { process.env.FAKE_DELAY = '30'; }
});

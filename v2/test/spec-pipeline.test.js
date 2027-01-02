// node --test v2/test/spec-pipeline.test.js — 端到端：真的 spawn 假 claude（spec-fake-claude.js），在拋棄式 git 專案跑完整流程。共用設定在 spec-pipeline-setup.js。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { fileURLToPath } from 'node:url';
import { test, assert, fs, os, path, createStore, createEngine, suggestTicketId, ymd, runClaude, SCAN_ANGLES, tmp, project, store, engine, argsLog, promptLog, setClaudeHook, setEnv, until, input, readLog, settle, finish, doneRun, changelog, TEXT, adjustDone, rejects } from './spec-pipeline-setup.js';

test('關鍵題才停：一次問完只停必答題，草案與審查停一次給人看，繼續後寫出 spec', async () => {
  setEnv();
  const run = engine.start(input('gate'));
  let r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.status, 'waiting');
  assert.deepEqual(r.waiting, { kind: 'questions', step: 'ask', qids: ['Q1', 'Q2'], round: 1 }, '可以回頭的 Q3 照預設、不列進停下的題');
  assert.match(r.steps.ask.out.message, /要你決定，回覆後才動工/);
  assert.match(r.steps.ask.out.message, /沒回就照這樣/);
  assert.throws(() => engine.answer(run.id, { answers: { Q1: { choice: 'A' } } }), /還有 1 題/);
  engine.answer(run.id, { answers: { Q1: { choice: 'A' }, Q2: { choice: 'B' } }, by: '企劃', reply: '整年走背景處理就好' });
  r = await until(run.id, (x) => x.status !== 'running');
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' }, '草案與審查停一次給人看文件（T-015 D17）');
  engine.cont(run.id, {});
  r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.decisions.map((d) => [d.id, d.q, d.choice, d.by, d.basis]), [
    ['D1', 'Q1', 'A', '企劃', '照建議'], ['D2', 'Q2', 'B', '企劃', '照建議'], ['D3', 'Q3', 'A', '預設', '沒回就照預設'],
  ]);
  assert.ok(fs.existsSync(r.result.file));
  assert.equal(fs.realpathSync(path.dirname(r.result.file)), fs.realpathSync(path.join(project, 'docs', 'specs')));
  const md = fs.readFileSync(r.result.file, 'utf8');
  for (const s of ['# SPEC T-101 v1', '## 驗收條件', '## 不做什麼', '## 舊行為基準線', '## 任務切片', '## 決策紀錄', '## 追溯鏈（Trace）', '## 規格缺口回報', '`[T-101 AC2.1]`', '> 我們想一次匯出整年的資料。', '整年走背景處理就好']) assert.ok(md.includes(s), `spec 缺：${s}`);
  assert.match(md, /基準 commit：`[0-9a-f]{7,}`/);
  assert.equal(r.steps.spec.passed, true);
});

// T-015：審查缺口的多輪來回拿掉了；多輪追問、草案與審查、漏問紀錄的測試在 spec-flow.test.js

test('關鍵題才停：全部可回頭時，一次問完結束前仍停一次給人確認目標與預設（CC-54），再停在草案與審查', async () => {
  setEnv({ FAKE_EASY: '1' });
  const run = engine.start(input('gate', { ticketId: 'T-104' }));
  let r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.waiting?.kind, 'questions');
  assert.equal(r.waiting.confirm, true, '確認停：沒有必答題也要停一次');
  assert.deepEqual(r.waiting.qids, r.questions.filter((q) => q.step === 'ask').map((q) => q.id), '列出全部題目與預設');
  engine.answer(run.id, {});
  r = await until(run.id, (x) => x.status !== 'running');
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' }, '確認後不再追問，直接到草案');
  engine.cont(run.id, {});
  r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.decisions[0].basis, '沒回就照預設');
});

// T-016 D5：CC-53 的 withNote 拿掉，補充直接帶進第 5 步的細分（AC5.1 另有測試）
test('關鍵題才停：草案停下時帶補充按繼續，第 5 步細分照補充（CC-53 → T-016）', async () => {
  setEnv({ FAKE_EASY: '1' });
  fs.writeFileSync(promptLog, '');
  const run = engine.start(input('gate', { ticketId: 'T-108' }));
  let r = await until(run.id, (x) => x.status !== 'running');
  if (r.waiting?.confirm) { engine.answer(run.id, {}); r = await until(run.id, (x) => x.status !== 'running'); }
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'plan' });
  engine.cont(run.id, { note: 'AC 要涵蓋 0 筆資料的情況' });
  r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.status, 'done', r.error);
  const det = readLog(promptLog).filter((c) => c.step === '5' && c.name === '細分');
  assert.equal(det.length, 1, '第 5 步一定細分');
  assert.ok(det[0].prompt.includes('AC 要涵蓋 0 筆資料的情況'), '細分提示要帶補充');
  assert.ok(!('withNote' in r.steps.spec), '沒有 withNote 旗標');
});

test('每步確認：每一步都停，補充會帶給之後的步驟，可重跑', async () => {
  setEnv({ FAKE_EASY: '1' });
  fs.writeFileSync(argsLog, ''); fs.writeFileSync(promptLog, '');
  const run = engine.start(input('step', { ticketId: 'T-105' }));
  const stops = [];
  let r = await until(run.id, (x) => x.status !== 'running');
  // 分類後停：帶補充重跑一次
  assert.deepEqual(r.waiting, { kind: 'continue', step: 'classify' });
  engine.rerun(run.id, { step: 'classify', note: '只是內部工具' });
  r = await until(run.id, (x) => x.status !== 'running');
  // 再帶一次補充重跑：前一次的補充不能被蓋掉
  engine.rerun(run.id, { step: 'classify', note: '只給 Windows 用' });
  r = await until(run.id, (x) => x.status !== 'running');
  assert.deepEqual(r.steps.classify.rerunNotes, ['只是內部工具', '只給 Windows 用']);
  const third = readLog(promptLog).filter((c) => c.step === '1')[2].prompt;
  for (const n of ['只是內部工具', '只給 Windows 用']) assert.ok(third.includes(n), n);
  for (let i = 0; i < 10 && r.status === 'waiting'; i++) {
    stops.push(`${r.waiting.kind}:${r.waiting.step}`);
    if (r.waiting.kind === 'continue') engine.cont(run.id, { note: i === 0 ? '不要動舊 API' : '' });
    else engine.answer(run.id, {});
    r = await until(run.id, (x) => x.status !== 'running');
  }
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(stops, ['continue:classify', 'continue:scan', 'questions:ask', 'continue:ask', 'continue:plan']);
  assert.deepEqual(r.notes, ['不要動舊 API']);
  const calls = fs.readFileSync(argsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.name !== '邊界審查');
  // 掃描：影響分析 4 個角度平行（T-033，spawn 順序不一定，比對整組）→ 合併 → 事實查核 → how／why；追問一次（回 done）、大綱與自我審查；審查全過不修訂；寫出規格細分、補細節後自我審查一輪就過（T-016、T-024）
  const seq = calls.map((c) => `${c.step}${c.name ? '／' + c.name : ''}`);
  assert.deepEqual([...seq.slice(3, 7)].sort(), SCAN_ANGLES.map((a) => `2／影響分析・${a.name}`).sort(), '4 個角度');
  assert.deepEqual([...seq.slice(0, 3), ...seq.slice(7)], ['1／分類', '1／分類', '1／分類', '2／影響分析・合併', '2／事實查核', '2／how／why', '3／追問', '4／大綱', '4／自我審查', '5／細分', '5／補細節', '5／自我審查']);
  const scan = calls.find((c) => c.step === '2').args;
  assert.equal(scan[scan.indexOf('--tools') + 1], 'Read,Glob,Grep');
  for (const f of ['--restricted', '--no-session-persistence', '--strict-mcp-config', '--json-schema']) assert.ok(scan.includes(f), f);
  assert.equal(scan[scan.indexOf('--model') + 1], 'haiku');
  const cls = calls.find((c) => c.step === '1').args;
  assert.equal(cls[cls.indexOf('--tools') + 1], '');
  assert.equal(fs.realpathSync(calls[2].cwd), fs.realpathSync(project));
});

test('出錯：停在那一步，重試只重跑那一步之後', async () => {
  setEnv({ FAKE_FAIL: '2', FAKE_EASY: '1' });
  const run = engine.start(input('gate', { ticketId: 'T-106' }));
  let r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.status, 'error');
  assert.equal(r.steps.scan.status, 'error');
  assert.match(r.steps.scan.error, /claude auth login/);
  assert.equal(r.steps.classify.status, 'done');
  setEnv({ FAKE_EASY: '1' });
  engine.rerun(run.id, {});
  r = await finish(run.id);
  assert.equal(r.status, 'done', r.error);
});

test('同名 spec 不覆寫，改用 -2', async () => {
  setEnv({ FAKE_EASY: '1' });
  const a = await until(engine.start(input('auto', { ticketId: 'T-107' })).id, (x) => x.status !== 'running');
  const b = await until(engine.start(input('auto', { ticketId: 'T-107' })).id, (x) => x.status !== 'running');
  assert.notEqual(a.result.file, b.result.file);
  assert.match(b.result.file, /-2\.md$/);
});

test('伺服器重啟：執行到一半的標成錯誤', () => {
  const run = { ...store.loadRun(store.listRuns()[0].id), id: 'zz-recover', status: 'running' };
  run.steps.plan = { status: 'running', log: [] };
  store.saveRun(run);
  engine.recover();
  const r = store.loadRun('zz-recover');
  assert.equal(r.status, 'error');
  assert.match(r.steps.plan.error, /重新啟動/);
});

test('建議編號：ISSUES.md 已有的 T- 待辦也要跳過，不撞號', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-id-'));
  fs.mkdirSync(path.join(dir, 'docs', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'specs', 'T-001_舊.md'), 'x');
  assert.equal(suggestTicketId(dir), 'T-002');
  fs.writeFileSync(path.join(dir, 'ISSUES.md'), '# ISSUES\n- [x] T-002 〔我〕〔bug〕無關的 bug｜優先：高\n- [ ] CC-9 〔我〕〔執行〕別的前綴\n');
  assert.equal(suggestTicketId(dir), 'T-003');
  fs.rmSync(dir, { recursive: true, force: true });
});
// 注入的 runner 直接回結果（不 spawn），只跑到分類那一步就停（step 模式）
async function classifyOnly(reply, ticketId) {
  const s = createStore(path.join(tmp, 'data-cost'));
  const out = { title: '匯出報表', kind: 'bug', sizeGuess: 'M', requirements: [{ text: '匯出不失敗' }] };
  const e = createEngine({ store: s, runClaude: async () => ({ data: structuredClone(out), ...reply }) });
  const run = e.start(input('step', { ticketId }));
  let r;
  for (let i = 0; i < 300; i++) { r = s.loadRun(run.id); if (r.status !== 'running' && !e.active.has(run.id)) break; await new Promise((res) => setTimeout(res, 10)); }
  assert.equal(r.status, 'waiting', JSON.stringify({ status: r.status, error: r.error }));
  assert.equal(r.waiting.step, 'classify');
  return r;
}

test('#124：runner 回 cost:null, turns:1 時，分類跑完後紀錄分得出「費用未知」、turns 是數字', async () => {
  const r = await classifyOnly({ cost: null, turns: 1 }, 'T-124');
  assert.equal(r.costUnknown, true, '整筆：費用未知');
  assert.equal(r.steps.classify.costUnknown, true, '這一步：費用未知');
  assert.equal(r.cost, 0, 'null 不加成 NaN');
  assert.equal(r.steps.classify.turns, 1);

  const n = await classifyOnly({ cost: null }, 'T-125');
  assert.equal(n.steps.classify.turns, 0, '沒回 turns 也不變 NaN');
});

test('#124：claude（數字 cost）照舊相加，紀錄不多 costUnknown 欄位', async () => {
  const r = await classifyOnly({ cost: 0.0123, turns: 3 }, 'T-126');
  assert.equal(r.cost, 0.0123); assert.equal(r.steps.classify.cost, 0.0123); assert.equal(r.steps.classify.turns, 3);
  assert.equal('costUnknown' in r, false);
  assert.equal('costUnknown' in r.steps.classify, false);
});

// ── T-007 S2：掃描的 how／why ─────────────────────────────
test('AC1.1 掃描輸出 how／why 並在影響地圖前渲染兩段（T-015：how 逐區塊）', async () => {
  setEnv({ FAKE_EASY: '1' });
  const run = engine.start(input('auto', { ticketId: 'T-701' }));
  const r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.status, 'done', r.error);
  const o = r.steps.scan.out;
  assert.deepEqual(o.how.map((h) => h.area), ['匯出']);
  assert.equal(o.whyRecord.length, 3);
  assert.ok(Array.isArray(o.whyUnknown));
  assert.ok(o.whyRecord.every((w) => w.trace && 'verified' in w.trace), '每條都由程式補查 trace');
  const md = fs.readFileSync(r.result.file, 'utf8');
  const how = md.indexOf('## 現在怎麼運作'), why = md.indexOf('## 為什麼長這樣'), map = md.indexOf('## 影響地圖');
  assert.ok(how > 0 && why > how && map > why, `段落順序：${how} ${why} ${map}`);
});

test('AC2.3 缺 source 警告不觸發修訂', async () => {
  setEnv({ FAKE_EASY: '1' });
  const run = engine.start(input('auto', { ticketId: 'T-702' }));
  const r = await until(run.id, (x) => x.status !== 'running');
  assert.equal(r.status, 'done', r.error);
  const it = r.steps.spec.lint.find((x) => x.item === 'why 紀錄每條都有來源');
  assert.ok(it && it.warn === true && it.ok === true, '最終檢查有缺 source 的 ⚠');
  assert.ok(r.steps.plan.lint.some((x) => x.item === 'why 紀錄每條都有來源'), 'plan 的檢查也有傳 scan');
  assert.deepEqual([r.steps.spec.rounds.length, r.steps.spec.passed], [1, true], 'T-016：⚠ 不算不過，第 5 步一輪就過');
  assert.ok(r.steps.spec.log.some((l) => l.text === '第 1 輪通過'));
  assert.ok(r.steps.plan.log.some((l) => l.text === '審查全部通過，不需修訂'));
});

// ── T-039 AC3.6：引擎所有存檔路徑保留磁碟上的 devCost（usage-cli 在引擎之外寫它）──
const DEV = { at: '2026-12-02T00:00:00.000Z', rounds: 2, sessions: ['a', 'b'], agent: 'claude', complete: true, slices: [{ id: 'S1', calls: 3, input: 1, cacheWrite: 2, cacheRead: 3, output: 4, total: 10 }], main: { calls: 1 }, finish: { calls: 2 }, unassigned: { calls: 0 } };
const runJson = (id) => path.join(store.dataDir, 'runs', id, 'run.json');
const onDisk = (id) => JSON.parse(fs.readFileSync(runJson(id), 'utf8'));
const putDev = (id, dev = DEV) => { const r = onDisk(id); r.devCost = dev; fs.writeFileSync(runJson(id), JSON.stringify(r, null, 1)); };
// 引擎手上拿到的是沒有 devCost 的舊 run：讀檔時拿掉它，模擬「記憶體 run 在 usage-cli 寫入前就讀進來」
const stripped = () => {
  const strip = (r) => { if (r) delete r.devCost; return r; };
  const s = Object.create(store);
  s.loadRun = (id) => strip(store.loadRun(id));
  s.listRuns = () => store.listRuns().map(strip);
  return s;
};

test('AC3.6 mergeDevCost：磁碟有 devCost 就設到 run 並回傳同一個物件；沒有或讀不到原樣回傳；不寫檔', () => {
  const r = { id: 'mdc-1', steps: {}, status: 'done' };
  store.saveRun({ ...r });
  putDev('mdc-1');
  const before = fs.readFileSync(runJson('mdc-1'), 'utf8');
  assert.equal(store.mergeDevCost(r), r);
  assert.deepEqual(r.devCost, DEV);
  assert.equal(fs.readFileSync(runJson('mdc-1'), 'utf8'), before, '不寫檔');
  const plain = { id: 'mdc-2', steps: {} };
  store.saveRun({ ...plain });
  const snap = JSON.stringify(plain);
  assert.equal(store.mergeDevCost(plain), plain);
  assert.equal(JSON.stringify(plain), snap, '磁碟沒有 devCost：不動');
  const none = { id: 'mdc-nofile', steps: {} };
  assert.equal(store.mergeDevCost(none), none);
  assert.ok(!('devCost' in none), '讀檔失敗：不動');
  const bad = { id: '../x' };
  assert.equal(store.mergeDevCost(bad), bad);
});

test('AC3.6 drive：每一步和 finally 的存檔都保留磁碟上的 devCost；沒有 devCost 的 run 存檔不多出 devCost 鍵', async () => {
  setEnv({ FAKE_EASY: '1' });
  let injected = false;
  setClaudeHook((o) => {
    if (!injected) { injected = true; for (const r of store.listRuns()) if (r.input?.ticketId === 'T-801') putDev(r.id); }
    return runClaude(o);
  });
  try {
    const run = engine.start(input('auto', { ticketId: 'T-801' }));
    const r = await until(run.id, (x) => x.status === 'done' || x.status === 'error');
    assert.equal(r.status, 'done', r.error);
    assert.deepStrictEqual(onDisk(run.id).devCost, DEV);
  } finally { setClaudeHook(null); }
  const r2 = await doneRun({ ticketId: 'T-802' });
  assert.ok(!('devCost' in onDisk(r2.id)), '沒有 devCost 的 run 存檔後仍沒有這個鍵');
});

test('AC3.6 引擎所有存檔路徑保留磁碟上的 devCost（recover、取消、只換基準）：手上的 run 沒有 devCost，存檔後磁碟上的 devCost 仍在', async () => {
  const s = stripped();
  const events = [];
  const eng = createEngine({ store: s, runClaude, emit: (e) => events.push(e) });
  // 取消（等待中）
  setEnv({});
  const w = engine.start(input('gate', { ticketId: 'T-803' }));
  await until(w.id, (x) => x.status === 'waiting');
  putDev(w.id);
  eng.cancel(w.id);
  assert.equal(onDisk(w.id).status, 'cancelled');
  assert.deepStrictEqual(onDisk(w.id).devCost, DEV, '取消');
  // recover：running 的殘留紀錄
  store.saveRun({ ...onDisk(w.id), status: 'running', error: null });
  putDev(w.id);
  eng.recover();
  assert.equal(onDisk(w.id).status, 'error');
  assert.deepStrictEqual(onDisk(w.id).devCost, DEV, 'recover');
  // 只換基準（judgeRun 之後的存檔走同一個 push 出口）：done 的 run
  const d = await doneRun({ ticketId: 'T-804' });
  putDev(d.id);
  events.length = 0;
  eng.rebaseOnly(d.id, { base: d.result.head, head: 'f'.repeat(40) });
  assert.equal(onDisk(d.id).result.head, 'f'.repeat(40));
  assert.deepStrictEqual(onDisk(d.id).devCost, DEV, '只換基準');
  assert.deepEqual(events.filter((e) => e.type === 'run').map((e) => [e.type, !!e.noSync]), [['run', true]], 'WS 推播次數與 noSync 照舊');
});

test('AC3.6 原始碼斷言：pipeline 只有 save() 包裝直接呼叫 store.saveRun，且先呼叫 mergeDevCost；usage-cli 不呼叫 mergeDevCost；路由存檔點都先保留', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const p = src('v2/core/spec/flow/pipeline.js');
  assert.equal((p.match(/store\.saveRun\(/g) || []).length, 1, 'pipeline 只剩 save() 包裝一處');
  assert.match(p, /store\.mergeDevCost\?\.\(run\);\s*store\.saveRun\(run\);/);
  assert.ok(!/mergeDevCost/.test(src('v2/core/spec/usage-cli.js').replace(/\/\/.*$/gm, '')), 'usage-cli 寫 devCost 時不呼叫 mergeDevCost');
  const sv = src('features/spec/server/spec.js');
  assert.equal((sv.match(/store\.saveRun\(run\)/g) || []).length, (sv.match(/store\.mergeDevCost\(run\); store\.saveRun\(run\)/g) || []).length, '路由每個整份存檔點都先 mergeDevCost');
});

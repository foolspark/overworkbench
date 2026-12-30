// node --test v2/test/spec-api.test.js — 需求 → Spec 插件的 API：拋棄式 CC_HOME 真的起 v2 server，用假 claude 從輸入需求跑到 spec
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-spec-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
const PROJ = path.join(HOME, 'work', 'proj');
let srv, get, post, ws, events = [];

before(async () => {
  fs.mkdirSync(path.join(PROJ, 'docs', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'docs', 'specs', 'T-007_舊的.md'), '# old');
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { spec: true, handoff: true } }));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '20';
  process.env.FAKE_EASY = '1';
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  get = (p) => fetch(base + p, { headers: H }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  post = (p, b = {}) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${srv.token}`);
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'spec') events.push(m.ev); };
  await new Promise((r) => { ws.onopen = r; });
});
after(() => { try { ws?.close(); } catch { /* */ } srv?.shutdown(); delete process.env.FAKE_EASY; try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* Windows 偶爾還鎖著 */ } });

test('專案檢查：建議下一個編號、擋相對路徑與不存在的資料夾', async () => {
  const ok = await get('/api/spec/project?dir=' + encodeURIComponent(PROJ));
  assert.equal(ok.ok, true);
  assert.equal(ok.info.ticketId, 'T-008');
  assert.deepEqual(ok.info.specs, ['T-007_舊的.md']);
  assert.equal((await get('/api/spec/project?dir=relative')).status, 400);
  assert.equal((await get('/api/spec/project?dir=' + encodeURIComponent(path.join(HOME, 'nope')))).status, 400);
});

test('開始：驗證輸入', async () => {
  assert.match((await post('/api/spec/runs', { raw: ' ', project: PROJ })).error, /原始需求/);
  assert.match((await post('/api/spec/runs', { raw: 'x', project: PROJ, ticketId: '../x' })).error, /編號/);
});

test('輸入需求 → 自動跑完 → 拿到 spec，WS 有推進度；移除連 spec 檔一起搬進 trash', async () => {
  const start = await post('/api/spec/runs', { raw: '匯出報表很慢', project: PROJ, mode: 'gate', model: 'haiku', source: { who: '企劃' } });
  assert.equal(start.ok, true, start.error);
  assert.equal(start.run.input.ticketId, 'T-008');
  const run = await settle(start.run.id);
  // 最後一次 save 的推送：CI 較慢，固定等 100ms 會漏，改成等到為止（上限 3 秒）
  for (let i = 0; i < 100 && !events.some((e) => e.type === 'run' && e.run.status === 'done'); i++) await new Promise((r) => setTimeout(r, 30));
  assert.equal(run.status, 'done', run.error);
  assert.ok(run.result.file.endsWith(path.join('docs', 'specs', 'T-008_匯出報表整年資料與逾時.md')));
  assert.ok(events.some((e) => e.type === 'log' && /讀 src[\\/]report[\\/]export\.ts/.test(e.line.text)), '有工具進度');
  assert.ok(events.some((e) => e.type === 'run' && e.run.status === 'done'));
  assert.equal((await get('/api/spec/runs')).runs[0].id, run.id);
  assert.equal((await get('/api/spec/meta')).prefs.recentProjects[0], fs.realpathSync(PROJ));
  assert.equal((await post(`/api/spec/runs/${run.id}/answer`)).status, 409);
  // 紀錄存在 cc-client/spec/
  assert.ok(fs.existsSync(path.join(HOME, 'cc-client', 'spec', 'runs', run.id, 'run.json')));
  // 第二期：目標專案 ISSUES.md 多一行 ticket，連到 spec 檔；待辦清單看得到 AC 進度（不是 git 專案＝0 筆 commit）
  for (let i = 0; i < 50 && !(await get('/api/spec/runs/' + run.id)).run.result.issue; i++) await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual((await get('/api/spec/runs/' + run.id)).run.result.issue.created, true);
  const line = fs.readFileSync(path.join(PROJ, 'ISSUES.md'), 'utf8').split('\n').find((l) => l.includes('T-008'));
  assert.match(line, /^- \[ \] T-008 〔Claude〕〔執行〕.+｜spec：docs\/specs\/T-008_匯出報表整年資料與逾時\.md$/);
  const d = (await get('/api/issues')).dirs.find((x) => x.dir.toLowerCase() === fs.realpathSync(PROJ).toLowerCase());
  const tk = d.items.find((x) => x.id === 'T-008');
  assert.ok(tk.ac.total > 0); assert.equal(tk.ac.done, 0);

  const file = run.result.file;
  assert.equal((await post(`/api/spec/runs/${run.id}/remove`, { withFile: true })).ok, true);
  assert.equal((await get(`/api/spec/runs/${run.id}`)).status, 404);
  assert.ok(!fs.existsSync(file));
  const trash = path.join(HOME, 'cc-client', 'spec', 'trash');
  const dir = fs.readdirSync(trash).find((n) => n.startsWith(run.id));
  assert.ok(fs.existsSync(path.join(trash, dir, 'run.json')) && fs.existsSync(path.join(trash, dir, path.basename(file))));
  assert.equal((await get('/api/spec/project?dir=' + encodeURIComponent(PROJ))).info.ticketId, 'T-009'); // spec 檔刪了，但 ISSUES.md 還有 T-008 那一行，不重用
  assert.equal((await post(`/api/spec/runs/${run.id}/remove`)).status, 404);
});

test('AC1.6／AC1.4／AC1.2／AC1.3：調整已完成的 spec', async () => {
  // ISSUES.md 放大，讓 logTicket 的讀寫拉長到看得到「還在寫」的那段時間
  const proj = path.join(HOME, 'work', 'proj-adj');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), '# ISSUES\n' + `${'無關的筆記 '.repeat(2000)}\n`.repeat(500));
  const start = await post('/api/spec/runs', { raw: '匯出報表很慢', project: proj, mode: 'gate', model: 'haiku' });
  assert.equal(start.ok, true, start.error);
  const id = start.run.id, text = '把 AC2.1 的時間改成 60 秒';
  // AC1.6：一收到 done 的推送就送調整，這時 logTicket 還在寫 ISSUES.md
  const early = await new Promise((resolve) => {
    const prev = ws.onmessage;
    ws.onmessage = (e) => {
      prev(e);
      const m = JSON.parse(e.data);
      // T-015：關鍵題才停會在「草案與審查」停一次，按繼續（重複推送時多按的那次回 409，不影響）
      if (m.t === 'spec' && m.ev.type === 'run' && m.ev.run.id === id && m.ev.run.waiting?.confirm) post(`/api/spec/runs/${id}/answer`, {}); // CC-54 確認停
      if (m.t === 'spec' && m.ev.type === 'run' && m.ev.run.id === id && m.ev.run.waiting?.kind === 'continue') post(`/api/spec/runs/${id}/continue`, {});
      if (m.t === 'spec' && m.ev.type === 'run' && m.ev.run.id === id && m.ev.run.status === 'done' && !m.ev.run.result?.issue) {
        ws.onmessage = prev;
        post(`/api/spec/runs/${id}/adjust`, { text }).then(resolve);
      }
    };
  });
  assert.equal(early.status, 409);
  assert.equal(early.error, '還在寫 ISSUES.md，稍後再試');
  let r0;
  for (let i = 0; i < 300; i++) { r0 = (await get('/api/spec/runs/' + id)).run; if (r0.result?.issue) break; await new Promise((res) => setTimeout(res, 30)); }
  assert.ok(r0.result.issue?.id, '等到 ISSUES.md 寫完');
  assert.equal(r0.adjusting, undefined);
  // AC1.4：空白、過長回 400，不改 run；未知動作照舊 404
  for (const t of ['', '   ', 'x'.repeat(2001)]) assert.equal((await post(`/api/spec/runs/${id}/adjust`, { text: t })).status, 400);
  assert.deepEqual((await get('/api/spec/runs/' + id)).run, r0);
  const nope = await post(`/api/spec/runs/${id}/nope`);
  assert.equal(nope.status, 404); assert.equal(nope.error, '沒有這個動作');
  // AC1.2：送出調整，保留分類、掃描與原決策
  const k = r0.decisions.length;
  assert.ok(k > 0 && r0.result.file);
  const res = await post(`/api/spec/runs/${id}/adjust`, { text });
  assert.equal(res.status, 200, res.error);
  for (const r of [res.run, (await get('/api/spec/runs/' + id)).run]) {
    assert.equal(r.adjusting.n, 1);
    assert.equal(r.adjusting.text, text);
    assert.ok(r.adjusting.base.result.issue.id);
    assert.deepEqual(r.steps.classify.out, r0.steps.classify.out);
    assert.deepEqual(r.steps.scan.out, r0.steps.scan.out);
    assert.deepEqual(r.decisions.slice(0, k), r0.decisions);
    for (const s of ['ask', 'plan', 'spec']) assert.ok(['pending', 'running'].includes(r.steps[s].status), s);
  }
  assert.equal(res.run.status, 'running');
  // AC1.3：調整中（不是 done）再送一次 → 409
  const again = await post(`/api/spec/runs/${id}/adjust`, { text });
  assert.equal(again.status, 409); assert.equal(again.error, '只有已完成的 spec 才能調整');
  // AC3.4：調整跑完後不另寫一行、result.issue 的編號還留著（T-018 起：那一行多「｜版本：v1.n」，其餘不變）
  const issuesFile = path.join(proj, 'ISSUES.md'), issues0 = fs.readFileSync(issuesFile, 'utf8');
  let r;
  r = await settle(id);
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['questions', 'ask']);
  assert.equal((await post(`/api/spec/runs/${id}/answer`, { answers: { 'ADJ-1': { choice: 'A' } } })).status, 200);
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.result.version, 'v1.1');
  let iss;
  for (let i = 0; i < 100; i++) { iss = (await get('/api/spec/runs/' + id)).run.result.issue; if (iss.version) break; await new Promise((res) => setTimeout(res, 30)); }
  assert.equal(iss.id, r0.result.issue.id);
  const strip = (t) => t.replace(/｜版本：v[\d.]+/, '');
  assert.equal(strip(fs.readFileSync(issuesFile, 'utf8')), issues0, 'ISSUES.md 除了版本欄和調整前一樣（ADJ-1 有回答，沒有新的未確認題）');
});

// ── T-018 S1：調整後同步待辦那一行 ─────────────────────────────
let syncRun;
const issueLine = (proj, id) => { const L = fs.readFileSync(path.join(proj, 'ISSUES.md'), 'utf8').split(/\r?\n/); const i = L.findIndex((l) => l.includes(` ${id} `)); let j = i + 1; while (j < L.length && /^\s+\S/.test(L[j])) j++; return { line: L[i], block: L.slice(i + 1, j) }; };
const waitIssue = async (id, version) => { let r; for (let i = 0; i < 200; i++) { r = (await get('/api/spec/runs/' + id)).run; if (r.result?.issue && (!version || r.result.issue.version === version)) return r; await new Promise((res) => setTimeout(res, 30)); } return r; };
const adjustTo = async (id, text, answer) => {
  assert.equal((await post(`/api/spec/runs/${id}/adjust`, { text })).status, 200);
  let r = await settle(id);
  if (r.waiting?.kind === 'questions') { await post(`/api/spec/runs/${id}/answer`, answer); r = await settle(id); }
  assert.equal(r.status, 'done', r.error);
  return r;
};

test('AC1.1 調整後待辦那一行同步版本與新的待確認', async () => {
  const proj = newProj('t018-sync');
  const s = await post('/api/spec/runs', { raw: '匯出報表很慢', project: proj, mode: 'gate', model: 'haiku' });
  syncRun = { id: s.run.id, proj, ticket: s.run.input.ticketId };
  await settle(syncRun.id);
  await waitIssue(syncRun.id);
  const before = issueLine(proj, syncRun.ticket);
  // 調整題 ADJ-1 是必答題：按「結束提問」帶過 → 記成 AI、未確認
  const r = await adjustTo(syncRun.id, '把 AC2.1 的時間改成 60 秒', { endAsk: true });
  const assumed = r.decisions.filter((d) => d.assumed && d.q.startsWith('ADJ-'));
  assert.equal(assumed.length, 1);
  await waitIssue(syncRun.id, 'v1.1');
  const after = issueLine(proj, syncRun.ticket);
  assert.match(after.line, /｜版本：v1\.1/);
  assert.equal(after.line.replace('｜版本：v1.1', ''), before.line, '其他欄位不變');
  assert.equal(after.block.length, before.block.length + (before.block.length ? 1 : 2), '待確認多一題');
  assert.ok(after.block.at(-1).includes(assumed[0].question), after.block.at(-1));
});

test('AC1.2 再調整只更新版本欄、沒有新題就不動待確認', async () => {
  const before = issueLine(syncRun.proj, syncRun.ticket);
  process.env.FAKE_ADJ_NONE = '1';
  try { await adjustTo(syncRun.id, '把 AC2.1 的時間改成 90 秒', {}); } finally { delete process.env.FAKE_ADJ_NONE; }
  await waitIssue(syncRun.id, 'v1.2');
  const after = issueLine(syncRun.proj, syncRun.ticket);
  assert.equal((after.line.match(/｜版本：/g) || []).length, 1);
  assert.match(after.line, /｜版本：v1\.2/);
  assert.deepEqual(after.block, before.block);
});

// ── T-018 S2：把待辦裡的缺口回覆寫回 spec ─────────────────────────
// 跑完一筆 run，把 ISSUES.md 那一行改成 [?]、底下放待確認（模擬開發對話回報的缺口與人的回覆）
const gapRun = async (name, asks) => {
  const proj = newProj(name);
  const s = await post('/api/spec/runs', { raw: '匯出報表很慢', project: proj, mode: 'gate', model: 'haiku' });
  await settle(s.run.id);
  const r = await waitIssue(s.run.id);
  const f = path.join(proj, 'ISSUES.md'), L = fs.readFileSync(f, 'utf8').split('\n');
  const i = L.findIndex((l) => l.includes(` ${r.input.ticketId} `));
  L[i] = L[i].replace('- [ ]', '- [?]');
  L.splice(i + 1, 0, '  - 待確認：', ...asks.map((a, k) => `    ${k + 1}. ${a}`));
  fs.writeFileSync(f, L.join('\n'));
  return { id: s.run.id, proj, ticket: r.input.ticketId, file: r.result.file, run: r };
};
const GAPS = ['GAP-1〔切片 S1〕通知寄給誰？（A 本人／B 主管）預設：A｜理由：r｜已自動套用 → B', 'GAP-2〔切片 S3〕檔案保留多久？（A 30 天／B 90 天）→ A'];

test('AC3.1 把待辦的缺口回覆寫回 spec 並升版', async () => {
  const g = await gapRun('t018-wb', GAPS);
  const k = g.run.decisions.length;
  const trash = path.join(HOME, 'cc-client', 'spec', 'trash'), t0 = fs.existsSync(trash) ? fs.readdirSync(trash).length : 0;
  const argsLog = path.join(HOME, 'wb-args.log');
  process.env.FAKE_ARGS_LOG = argsLog;
  let res;
  try { res = await post(`/api/spec/runs/${g.id}/writeback`); } finally { delete process.env.FAKE_ARGS_LOG; }
  assert.equal(res.status, 200, res.error);
  const r = (await get('/api/spec/runs/' + g.id)).run;
  assert.deepEqual(r.decisions.slice(k).map((d) => [d.q, d.choice, d.by, d.basis]), [['GAP-1', 'B', '我', '待辦回覆'], ['GAP-2', 'A', '我', '待辦回覆']]);
  assert.equal(r.result.version, 'v1.1');
  const md = fs.readFileSync(g.file, 'utf8');
  assert.match(md, /^# SPEC .+ v1\.1：/);
  assert.match(md, /- v1\.1 \S+ 調整：寫回待辦回覆：GAP-1、GAP-2/);
  assert.ok(md.includes('GAP-1') && md.includes('主管'), '決策紀錄有寫回的答案');
  assert.equal(fs.readdirSync(trash).length - t0, 1, '舊檔備份進 trash');
  assert.ok(!fs.existsSync(argsLog), '沒有呼叫 runClaude');
});

test('AC3.2 不能寫回時拒絕且不動檔案', async () => {
  const none = await gapRun('t018-none', ['GAP-1〔切片 S1〕還沒回（A 甲／B 乙）預設：A']);
  const md0 = fs.readFileSync(none.file, 'utf8');
  const r1 = await post(`/api/spec/runs/${none.id}/writeback`);
  assert.equal(r1.status, 400); assert.equal(r1.error, '沒有新的缺口回覆');
  assert.equal(fs.readFileSync(none.file, 'utf8'), md0);
  // 執行中：送出後馬上寫回
  const s = await post('/api/spec/runs', { raw: '匯出報表很慢', project: newProj('t018-busy'), mode: 'gate', model: 'haiku' });
  const r2 = await post(`/api/spec/runs/${s.run.id}/writeback`);
  assert.equal(r2.status, 409);
  await settle(s.run.id);
});

test('AC4.1 待確認都回覆後狀態改回待辦', async () => {
  const g = await gapRun('t018-st1', GAPS);
  assert.equal((await post(`/api/spec/runs/${g.id}/writeback`)).status, 200);
  const line = fs.readFileSync(path.join(g.proj, 'ISSUES.md'), 'utf8').split('\n').find((l) => l.includes(` ${g.ticket} `));
  assert.match(line, /^- \[ \] /);
});

test('AC4.2 還有沒回覆的題時狀態不動', async () => {
  const g = await gapRun('t018-st2', [...GAPS, 'AC1.1 匯出不逾時（符合／不符合／沒測到）']);
  assert.equal((await post(`/api/spec/runs/${g.id}/writeback`)).status, 200);
  const line = fs.readFileSync(path.join(g.proj, 'ISSUES.md'), 'utf8').split('\n').find((l) => l.includes(` ${g.ticket} `));
  assert.match(line, /^- \[\?\] /);
});

test('AC1.3 待辦插件關著或沒有那一行時調整照常完成', async () => {
  // 沒有那一行：把 ISSUES.md 那一行拿掉再調整
  const f = path.join(syncRun.proj, 'ISSUES.md');
  fs.writeFileSync(f, '# ISSUES\n');
  let r = await adjustTo(syncRun.id, '改成 100 秒', { endAsk: true });
  r = await waitIssue(syncRun.id, 'v1.3');
  assert.match(r.result.issue.skipped || '', /沒有/);
  assert.equal(fs.readFileSync(f, 'utf8'), '# ISSUES\n', '沒有那一行時不新建');
  // 插件關著
  assert.equal((await post('/api/settings', { plugins: { spec: true, handoff: false } })).ok, true);
  try {
    r = await adjustTo(syncRun.id, '改成 110 秒', { endAsk: true });
    r = await waitIssue(syncRun.id, 'v1.4');
    assert.match(r.result.issue.skipped || '', /插件/);
    assert.equal(fs.readFileSync(f, 'utf8'), '# ISSUES\n');
  } finally { await post('/api/settings', { plugins: { spec: true, handoff: true } }); }
});

// ── T-004 S2：防重號 ──
const RUNS = path.join(HOME, 'cc-client', 'spec', 'runs');
let fakeN = 0;
// 直接寫一筆 run.json（不經引擎、不跑假 claude），模擬還在跑／在等回答、還沒寫出 spec 檔的 run
const fakeRun = (project, ticketId, status = 'waiting') => {
  const id = `202611200000-fake${String(++fakeN).padStart(2, '0')}`;
  fs.mkdirSync(path.join(RUNS, id), { recursive: true });
  fs.writeFileSync(path.join(RUNS, id, 'run.json'), JSON.stringify({ id, createdAt: new Date(Date.UTC(2026, 0, 1, 0, fakeN)).toISOString(), status, waiting: status === 'waiting' ? { kind: 'questions', step: 'ask' } : null,
    input: { raw: 'x', project, ticketId, mode: 'gate' }, steps: {}, questions: [], decisions: [], result: null }));
  return id;
};
const newProj = (name, files = {}) => {
  const dir = path.join(HOME, 'work', name);
  fs.mkdirSync(path.join(dir, 'docs', 'specs'), { recursive: true });
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), c);
  return fs.realpathSync(dir);
};
const runCount = () => fs.readdirSync(RUNS).length;
// 跑到停下為止；T-015：關鍵題才停會在「草案與審查」停一次給人看文件，這裡的測試不管那一站，自動按繼續
const settle = async (id) => {
  let r;
  for (let i = 0; i < 1000; i++) {
    r = (await get('/api/spec/runs/' + id)).run;
    if (r.status === 'waiting' && r.waiting?.confirm) { await post(`/api/spec/runs/${id}/answer`, {}); continue; } // CC-54 確認停
    if (r.status === 'waiting' && r.waiting?.kind === 'continue' && r.waiting.step === 'plan' && r.input.mode === 'gate') { await post(`/api/spec/runs/${id}/continue`, {}); continue; }
    if (r.status !== 'running') break;
    await new Promise((res) => setTimeout(res, 30));
  }
  return r;
};

test('AC2.1 建議編號跳過同專案進行中 run 已佔用的號', async () => {
  const dir = newProj('dup-1', { 'docs/specs/T-001_x.md': '# x' });
  fakeRun(dir, 'T-002', 'waiting');
  fakeRun(newProj('dup-1-other'), 'T-009', 'waiting'); // 別的專案的 run 不佔號
  assert.equal((await get('/api/spec/project?dir=' + encodeURIComponent(dir))).info.ticketId, 'T-003');
});

test('AC2.2 已移除的 run 不佔建議編號', async () => {
  const dir = newProj('dup-2', { 'docs/specs/T-004_x.md': '# x' });
  const id = fakeRun(dir, 'T-005', 'done');
  assert.equal((await get('/api/spec/project?dir=' + encodeURIComponent(dir))).info.ticketId, 'T-006'); // 還沒移除時佔號
  assert.equal((await post(`/api/spec/runs/${id}/remove`)).ok, true);
  assert.equal((await get('/api/spec/project?dir=' + encodeURIComponent(dir))).info.ticketId, 'T-005');
});

test('AC2.3 送出時同專案 run 撞號回 409 並帶 next', async () => {
  const dir = newProj('dup-3');
  fakeRun(dir.replace(/\\/g, '/').toUpperCase() + '/', 'T-010', 'error'); // 只差大小寫、斜線、結尾斜線也算同專案；任何 status 都算
  const n0 = runCount();
  const r = await post('/api/spec/runs', { raw: 'x', project: dir, ticketId: 't-010' });
  assert.equal(r.status, 409);
  assert.equal(r.ok, false);
  assert.equal(r.next, 'T-011');
  assert.match(r.error, /T-010/); assert.match(r.error, /T-011/);
  assert.equal(runCount(), n0, 'store 沒有新增 run');
  // B14：其他錯誤照舊只有 { ok:false, error }
  const bad = await post('/api/spec/runs', { raw: 'x', project: dir, ticketId: '../x' });
  assert.equal(bad.status, 400); assert.ok(!('next' in bad));
});

test('AC2.4 送出時撞到既有 spec 檔或已連 spec 的待辦回 409', async () => {
  const a = newProj('dup-4a', { 'docs/specs/T-011_舊.md': '# old' });
  const ra = await post('/api/spec/runs', { raw: 'x', project: a, ticketId: 'T-011' });
  assert.equal(ra.status, 409); assert.equal(ra.next, 'T-012'); assert.match(ra.error, /T-012/);
  const b = newProj('dup-4b', { 'ISSUES.md': '# ISSUES\n- [ ] T-011 〔Claude〕〔執行〕舊的｜優先：中｜spec：docs/specs/T-011_舊.md\n' });
  const rb = await post('/api/spec/runs', { raw: 'x', project: b, ticketId: 'T-011' });
  assert.equal(rb.status, 409); assert.equal(rb.next, 'T-012'); assert.match(rb.error, /T-012/);
});

test('AC2.5 沒連 spec 的既有待辦編號仍可拿來跑 spec', async () => {
  const dir = newProj('dup-5', { 'ISSUES.md': '# ISSUES\n- [ ] T-020 〔Claude〕〔執行〕既有待辦｜優先：中\n' });
  const r = await post('/api/spec/runs', { raw: '匯出報表很慢', project: dir, ticketId: 'T-020' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.run.input.ticketId, 'T-020');
  await settle(r.run.id);
});

test('AC2.6 同專案可並行，第二筆自動拿下一號', async () => {
  const dir = newProj('dup-6');
  const a = await post('/api/spec/runs', { raw: '匯出報表很慢', project: dir });
  assert.equal(a.ok, true, a.error);
  assert.equal(a.run.status, 'running');
  const b = await post('/api/spec/runs', { raw: '匯出報表很慢', project: dir });
  assert.equal(b.ok, true, b.error);
  assert.equal(a.run.input.ticketId, 'T-001');
  assert.equal(b.run.input.ticketId, 'T-002');
  const [ra, rb] = await Promise.all([settle(a.run.id), settle(b.run.id)]);
  assert.equal(ra.status, 'done', ra.error); assert.equal(rb.status, 'done', rb.error);
});

// ── T-004 S5：開發狀態 ──
const runJson = (id) => JSON.parse(fs.readFileSync(path.join(RUNS, id, 'run.json'), 'utf8'));

test('AC3.1 dev 動作記下開發時間且重複呼叫不覆寫', async () => {
  const id = fakeRun(newProj('dev-1'), 'T-001', 'done');
  const r = await post(`/api/spec/runs/${id}/dev`);
  assert.equal(r.ok, true, r.error);
  const at = runJson(id).dev.at;
  assert.ok(!Number.isNaN(Date.parse(at)) && at === new Date(at).toISOString());
  await new Promise((res) => setTimeout(res, 20));
  assert.equal((await post(`/api/spec/runs/${id}/dev`)).ok, true);
  assert.equal(runJson(id).dev.at, at);
});

test('AC3.2 非 done 或執行中的 run 不能標開發', async () => {
  const dir = newProj('dev-2');
  for (const st of ['running', 'waiting']) {
    const id = fakeRun(dir, `T-01${st.length}`, st);
    assert.equal((await post(`/api/spec/runs/${id}/dev`)).status, 409, st);
    assert.equal(runJson(id).dev, undefined);
  }
  const live = await post('/api/spec/runs', { raw: '匯出報表很慢', project: dir }); // 剛啟動、在 engine.active 裡
  assert.equal((await post(`/api/spec/runs/${live.run.id}/dev`)).status, 409);
  const r = await settle(live.run.id);
  assert.equal(r.dev, undefined);
});

test('開啟報告：spec 同資料夾還沒有 <編號>_報告.html 時回 404 並說明', async () => {
  const dir = newProj('open-report');
  const id = fakeRun(dir, 'T-031', 'done');
  const spec = path.join(dir, 'docs', 'specs', 'T-031_x.md');
  fs.writeFileSync(spec, '# x');
  const j = runJson(id); j.result = { file: spec }; fs.writeFileSync(path.join(RUNS, id, 'run.json'), JSON.stringify(j));
  const r = await post(`/api/spec/runs/${id}/open`, { what: 'report' });
  assert.equal(r.status, 404);
  assert.match(r.error, /還沒有報告/);
  assert.equal((await get('/api/spec/runs/' + id)).report, false);
  fs.writeFileSync(path.join(dir, 'docs', 'specs', 'T-031_報告.html'), '<html></html>');
  assert.equal((await get('/api/spec/runs/' + id)).report, true);
});

test('AC3.6 runs 摘要帶出 ISSUES 狀態與 dev', async () => {
  const dir = newProj('dev-6', { 'ISSUES.md': '# ISSUES\n- [~] T-008 〔Claude〕〔執行〕開發中的｜優先：中\n- [x] T-009 〔Claude〕〔執行〕做完的｜優先：中\n' });
  const a = fakeRun(dir, 'T-008', 'done'), b = fakeRun(dir, 't-009', 'done'), c = fakeRun(dir, 'T-010', 'done');
  assert.equal((await post(`/api/spec/runs/${c}/dev`)).ok, true);
  const runs = (await get('/api/spec/runs')).runs;
  const of = (id) => runs.find((x) => x.id === id);
  assert.equal(of(a).issueStatus, 'doing'); assert.equal(of(a).dev, null);
  assert.equal(of(b).issueStatus, 'done');
  assert.equal(of(c).issueStatus, null); assert.equal(of(c).dev, runJson(c).dev.at);
});

test('AC3.8 調整取消或完成後 run.dev 保留', async () => {
  const start = await post('/api/spec/runs', { raw: '匯出報表很慢', project: newProj('dev-8'), mode: 'gate', model: 'haiku' });
  const id = start.run.id;
  let r = await settle(id);
  for (let i = 0; i < 100 && !r.result?.issue; i++) { await new Promise((res) => setTimeout(res, 30)); r = (await get('/api/spec/runs/' + id)).run; }
  assert.equal(r.status, 'done', r.error);
  assert.equal((await post(`/api/spec/runs/${id}/dev`)).ok, true);
  const dev = runJson(id).dev;
  // 調整後在等回答時取消 → 還原成 done
  assert.equal((await post(`/api/spec/runs/${id}/adjust`, { text: '把 AC2.1 的時間改成 60 秒' })).status, 200);
  r = await settle(id);
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['questions', 'ask']);
  assert.equal((await post(`/api/spec/runs/${id}/cancel`)).ok, true);
  r = await settle(id);
  assert.equal(r.status, 'done'); assert.equal(r.adjusting, null);
  assert.deepEqual(r.dev, dev);
  // 再調整一次並跑完
  assert.equal((await post(`/api/spec/runs/${id}/adjust`, { text: '把 AC2.1 的時間改成 60 秒' })).status, 200);
  r = await settle(id);
  assert.equal((await post(`/api/spec/runs/${id}/answer`, { answers: { 'ADJ-1': { choice: 'A' } } })).status, 200);
  r = await settle(id);
  assert.equal(r.status, 'done', r.error); assert.equal(r.result.version, 'v1.1');
  assert.deepEqual(r.dev, dev);
});

test('插件關閉時 API 一律回未啟用', async () => {
  const se = path.join(HOME, 'cc-client', 'v2-settings.json');
  assert.equal((await post('/api/settings', { plugins: { spec: false, handoff: true } })).ok, true);
  const r = await get('/api/spec/runs');
  assert.equal(r.ok, false); assert.equal(r.off, true);
  assert.equal((await post('/api/settings', { plugins: { spec: true, handoff: true } })).ok, true);
  assert.equal((await get('/api/spec/runs')).ok, true);
  assert.ok(fs.existsSync(se));
});

// ── T-007 S2：舊紀錄相容 ─────────────────────────────────
test('AC11.1 舊 spec 紀錄能開啟與重跑', async () => {
  const { renderSpec, lintSpec } = await import('../core/spec/flow/render.js');
  const fx = fs.readFileSync(path.join(HERE, 'fixtures', 'spec-run-old.json'), 'utf8');
  const old = JSON.parse(fx.split('__PROJ__').join(JSON.stringify(PROJ).slice(1, -1)));
  for (const k of ['goalRestated']) assert.ok(!(k in old.steps.classify.out));
  for (const k of ['howItWorks', 'whyRecord', 'whyUnknown']) assert.ok(!(k in old.steps.scan.out));
  assert.ok(!('brief' in old.input) && !('goal' in old));
  fs.mkdirSync(path.join(HOME, 'cc-client', 'spec', 'runs', old.id), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'spec', 'runs', old.id, 'run.json'), JSON.stringify(old));
  const got = await get('/api/spec/runs/' + old.id);
  assert.equal(got.ok, true);
  const lint = lintSpec(old.steps.spec.out, { size: 'M', decisions: old.decisions, scan: old.steps.scan.out });
  assert.ok(!lint.some((x) => x.item === 'why 紀錄每條都有來源'), '沒有 why 檢查項');
  const md = renderSpec(old, old.steps.spec.out, { lint, meta: { version: 'v1', date: '2026-11-24' } });
  assert.ok(!md.includes('## 現在怎麼運作') && !md.includes('## 為什麼長這樣'));
  const { howWhyHtml } = await import('../web/js/spec-howwhy.js');
  assert.equal(howWhyHtml(old.steps.scan.out, String), '', '前端卡片整段不顯示');
  const re = await post(`/api/spec/runs/${old.id}/rerun`, { step: 'plan' });
  assert.equal(re.ok, true, re.error);
  const run = await settle(old.id);
  assert.equal(run.status, 'done', run.error);
  assert.ok(!run.steps.spec.lint.some((x) => x.item === 'why 紀錄每條都有來源'));
});

// ── T-007 S3：更正目標（已完成的 run 走調整升版） ─────────────
test('AC3.4 已完成的 run 更正目標走調整升版', async () => {
  const proj = path.join(HOME, 'work', 'proj-goal');
  fs.mkdirSync(proj, { recursive: true });
  const start = await post('/api/spec/runs', { raw: '匯出報表很慢', project: proj, mode: 'gate', model: 'haiku' });
  assert.equal(start.ok, true, start.error);
  const id = start.run.id;
  let r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  for (let i = 0; i < 100 && !(r = (await get('/api/spec/runs/' + id)).run).result.issue; i++) await new Promise((res) => setTimeout(res, 30));
  const rows = (t) => t.split('\n').filter((l) => /^- \[.\] /.test(l)).length;
  const issues = fs.readFileSync(path.join(proj, 'ISSUES.md'), 'utf8');
  const base = r.decisions, file = r.result.file;
  assert.equal(r.result.version, 'v1');
  const g = await post(`/api/spec/runs/${id}/goal`, { text: 'Y' });
  assert.equal(g.ok, true, g.error);
  assert.equal(g.run.adjusting.text, '更正目標：Y');
  assert.equal(g.run.adjusting.goal, 'Y');
  r = await settle(id);
  assert.deepEqual([r.waiting.kind, r.waiting.step], ['questions', 'ask'], '照常跑 adjustAsk');
  assert.ok(r.questions.some((q) => /^ADJ-/.test(q.id)));
  assert.equal((await post(`/api/spec/runs/${id}/answer`, { answers: { 'ADJ-1': { choice: 'A' } } })).ok, true);
  r = await settle(id);
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.result.version, 'v1.1');
  assert.equal(r.result.file, file, '覆寫原檔');
  assert.match(fs.readFileSync(file, 'utf8'), /^# SPEC \S+ v1\.1：/);
  assert.ok(fs.readdirSync(path.join(HOME, 'cc-client', 'spec', 'trash')).some((n) => n.startsWith(`${id}-v1-`)), '舊檔備份到 trash');
  assert.deepEqual(r.decisions.slice(0, base.length), base);
  assert.equal(r.decisions[base.length].q, 'GOAL', 'GOAL 排在 base 之後');
  assert.equal(r.goal.text, 'Y');
  await new Promise((res) => setTimeout(res, 200));
  assert.equal(rows(fs.readFileSync(path.join(proj, 'ISSUES.md'), 'utf8')), rows(issues), 'ISSUES.md 不新增行');
  // AC3.5：route 也擋空白（400）
  assert.equal((await post(`/api/spec/runs/${id}/goal`, { text: ' ' })).status, 400);
});

// ── T-007 S7：從 brief 起跑 ─────────────────────────────────
const opt = (k, t, rec = false) => ({ key: k, text: t, recommended: rec });
const bItem = (ref, question, decision) => ({ id: ref.split(':')[1], kind: '判斷', askWho: '自己', question, background: '', blocks: [], reversible: true, options: [opt('A', '甲', true), opt('B', '乙')], cost: '', default: '', resolveBy: 'human', ref, from: '', decision });
const BRIEF3 = { schemaVersion: 1, goal: '匯出整年', background: '', do: [], dont: [], ac: [], proof: [], open: [
  bItem('grill:Q1', '要不要寄信？', { choice: 'A', text: '甲', by: '我', basis: '照建議', date: '11-20' }),
  bItem('grill:Q2', '要不要壓縮？', null),
  bItem('grill:Q3', '檔名帶日期嗎？', { choice: '', text: '帶到日', by: '企劃', basis: '另外指定', date: '11-20' }),
] };

test('AC9.1 brief 已決定題成為前置決策', async () => {
  const proj = path.join(HOME, 'work', 'proj-brief');
  fs.mkdirSync(proj, { recursive: true });
  const start = await post('/api/spec/runs', { raw: '匯出報表很慢', project: proj, mode: 'auto', model: 'haiku', brief: BRIEF3 });
  assert.equal(start.ok, true, start.error);
  assert.equal(start.run.input.brief.schemaVersion, 1, 'input.brief 驗證後存下');
  const r = await settle(start.run.id);
  assert.equal(r.status, 'done', r.error);
  assert.deepEqual(r.decisions.slice(0, 2).map((d) => [d.id, d.q, d.choice, d.text, d.by]), [['D1', 'grill:Q1', 'A', '甲', '我'], ['D2', 'grill:Q3', '', '帶到日', '企劃']]);
  assert.match(r.decisions[2].id, /^D3$/, 'spec 自己的題從 D3 接著編');
});

test('AC9.5 brief 無效時拒絕起跑', async () => {
  const proj = path.join(HOME, 'work', 'proj-badbrief');
  fs.mkdirSync(proj, { recursive: true });
  const before = (await get('/api/spec/project?dir=' + encodeURIComponent(proj))).info.ticketId;
  const n0 = (await get('/api/spec/runs')).runs.length;
  for (const brief of [{ ...BRIEF3, schemaVersion: 2 }, 'not-an-object', [1, 2]]) {
    const r = await post('/api/spec/runs', { raw: '匯出報表很慢', project: proj, brief });
    assert.equal(r.status, 400, JSON.stringify(brief));
    assert.match(r.error, /brief/);
  }
  assert.equal((await get('/api/spec/runs')).runs.length, n0, '不建立紀錄');
  assert.equal((await get('/api/spec/project?dir=' + encodeURIComponent(proj))).info.ticketId, before, '不佔編號');
});

// ── T-008 R2／R3：最近專案的移除與釘選（POST /api/spec/prefs/recent）、送出回應帶 prefs ──
// 路徑用本機格式（CI 的 macOS 也跑）；Given 直接寫 prefs.json 布置（store.prefs() 每次都重讀檔）
const PREFS = path.join(HOME, 'cc-client', 'spec', 'prefs.json');
const putPrefs = (p) => fs.writeFileSync(PREFS, JSON.stringify(p, null, 1));
const readPrefs = () => JSON.parse(fs.readFileSync(PREFS, 'utf8'));
const DP = (s) => path.resolve('/', 't008', s);
const recent = (b) => post('/api/spec/prefs/recent', b);

test('T-008 AC2.1 移除最近專案後清單少一筆且其他偏好保留', async () => {
  const [A, B, C] = ['A', 'B', 'C'].map(DP);
  putPrefs({ recentProjects: [A, B, C], mode: 'auto', model: 'haiku', owner: '示範' });
  const r = await recent({ dir: B, action: 'remove' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.prefs.recentProjects, [A, C]);
  assert.deepEqual(readPrefs().recentProjects, [A, C]);
  for (const k of ['mode', 'model', 'owner']) assert.equal(readPrefs()[k], { mode: 'auto', model: 'haiku', owner: '示範' }[k]);
});

test('T-008 AC2.4 移除未知專案或不合法動作回 400 且不改 prefs', async () => {
  const [A, Z] = ['A', 'Z'].map(DP);
  putPrefs({ recentProjects: [A], pinnedProjects: [] });
  const before = fs.readFileSync(PREFS, 'utf8');
  for (const b of [{ dir: Z, action: 'remove' }, { dir: A, action: 'foo' }, { action: 'remove' }]) {
    const r = await recent(b);
    assert.equal(r.status, 400, JSON.stringify(b)); assert.equal(r.ok, false);
  }
  assert.equal(fs.readFileSync(PREFS, 'utf8'), before);
});

test('T-008 AC2.5 移除已釘選的專案會從兩個清單一起拿掉且不回到最近清單', async () => {
  const [A, P, X, Y] = ['A', 'P', 'Proj/X', 'Y'].map(DP);
  putPrefs({ recentProjects: [A], pinnedProjects: [P] });
  await recent({ dir: P, action: 'remove' });
  assert.deepEqual(readPrefs().pinnedProjects, []); assert.deepEqual(readPrefs().recentProjects, [A]);
  // 舊檔：同一個專案只差大小寫與結尾分隔符號，同時在兩個清單（Windows 上就是 'C:\Proj\X' 與 'c:\proj\x\'）
  putPrefs({ recentProjects: [X.toLowerCase() + path.sep, Y], pinnedProjects: [X] });
  const r = await recent({ dir: X, action: 'remove' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(readPrefs().pinnedProjects, []); assert.deepEqual(readPrefs().recentProjects, [Y]);
});

test('T-008 AC3.1 釘選後移到釘選清單並排在最前', async () => {
  const { chipOrder } = await import('../web/js/recent-map.js');
  const [A, B, C] = ['A', 'B', 'C'].map(DP);
  putPrefs({ recentProjects: [A, B, C], mode: 'gate' }); // 舊檔：沒有 pinnedProjects
  const r = await recent({ dir: B, action: 'pin' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.prefs.pinnedProjects, [B]); assert.deepEqual(r.prefs.recentProjects, [A, C]);
  assert.deepEqual(readPrefs().pinnedProjects, [B]);
  assert.deepEqual(chipOrder(r.prefs), [{ dir: B, pinned: true }, { dir: A, pinned: false }, { dir: C, pinned: false }]);
});

test('T-008 AC3.2 釘選專案不被 8 筆上限擠掉且送出時不重複加入', async () => {
  const Rs = Array.from({ length: 8 }, (_, i) => newProj(`t008-r${i + 1}`));
  const [P1, P2, N] = ['t008-p1', 't008-p2', 't008-n'].map((n) => newProj(n));
  putPrefs({ recentProjects: Rs, pinnedProjects: [P1, P2] });
  const a = await post('/api/spec/runs', { raw: '匯出報表很慢', project: N });
  assert.equal(a.ok, true, a.error);
  assert.deepEqual(readPrefs().recentProjects, [N, ...Rs.slice(0, 7)]);
  assert.deepEqual(readPrefs().pinnedProjects, [P1, P2]);
  const b = await post('/api/spec/runs', { raw: '匯出報表很慢', project: P2 });
  assert.equal(b.ok, true, b.error);
  assert.deepEqual(readPrefs().recentProjects, [N, ...Rs.slice(0, 7)]);
  assert.deepEqual(readPrefs().pinnedProjects, [P1, P2]);
  await settle(a.run.id); await settle(b.run.id);
});

test('T-008 AC3.3 釘選不在清單的路徑回 400 且不進白名單', async () => {
  const [A, Z] = ['A', 'Z'].map(DP);
  putPrefs({ recentProjects: [A], pinnedProjects: [] });
  const before = fs.readFileSync(PREFS, 'utf8');
  const r = await recent({ dir: Z, action: 'pin' });
  assert.equal(r.status, 400); assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(PREFS, 'utf8'), before);
  const { knownDirsOf } = await import('../server/routes/known-dirs.js');
  const map = await knownDirsOf({ convs: async () => [], terms: { list: () => [] } }).knownDirs();
  assert.ok(!map.has(path.resolve(Z).toLowerCase()));
  assert.ok(map.has(path.resolve(A).toLowerCase()));
});

test('T-008 AC3.4 取消釘選放回最近清單最前面並維持 8 筆上限', async () => {
  const AH = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(DP), P = DP('P');
  putPrefs({ recentProjects: AH, pinnedProjects: [P] });
  const r = await recent({ dir: P, action: 'unpin' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(readPrefs().pinnedProjects, []);
  assert.deepEqual(readPrefs().recentProjects, [P, ...AH.slice(0, 7)]);
});

test('T-008 AC3.7 送出 run 的回應帶 prefs', async () => {
  const P = newProj('t008-pin'), A = newProj('t008-a');
  putPrefs({ recentProjects: [A], pinnedProjects: [P] });
  const r = await post('/api/spec/runs', { raw: '匯出報表很慢', project: A });
  assert.equal(r.ok, true, r.error);
  assert.ok(r.run && r.prefs);
  assert.deepEqual(r.prefs, readPrefs());
  assert.deepEqual(r.prefs.pinnedProjects, [P]); assert.deepEqual(r.prefs.recentProjects, [A]);
  await settle(r.run.id);
});

// ── CC-49：專案編號前綴（POST /api/spec/prefix、projectInfo 帶 prefix、撞號 next 用同前綴、新舊前綴並存）──
const PFX = (dir) => path.join(dir, 'docs', 'specs', '.ticket-prefix');

test('CC-49 AC2.4 有前綴時撞號回 409 的 next 用同一個前綴', async () => {
  const dir = newProj('cc49-24', { 'docs/specs/.ticket-prefix': 'WB\n', 'docs/specs/WB-001_x.md': '# x' });
  const r = await post('/api/spec/runs', { raw: 'x', project: dir, ticketId: 'WB-001' });
  assert.equal(r.status, 409);
  assert.equal(r.next, 'WB-002');
});

test('CC-49 AC3.1 設定前綴後專案資訊帶前綴並改建議編號', async () => {
  const dir = path.join(HOME, 'work', 'cc49-31');
  fs.mkdirSync(dir, { recursive: true }); // 沒有 docs/specs/：設定時一併建立
  const r = await post('/api/spec/prefix', { dir, prefix: 'wb' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.prefix, 'WB');
  assert.equal(fs.readFileSync(PFX(dir), 'utf8'), 'WB\n');
  const info = (await get('/api/spec/project?dir=' + encodeURIComponent(dir))).info;
  assert.equal(info.prefix, 'WB');
  assert.match(info.ticketId, /^WB-/);
  assert.ok(!info.specs.includes('.ticket-prefix'), 'B6：specs 只列 .md');
});

test('CC-49 AC3.2 前綴格式不合或資料夾不對回 400 且不寫檔', async () => {
  const dir = newProj('cc49-32');
  for (const b of [{ dir, prefix: '1AB' }, { dir, prefix: 'A-B' }, { dir: 'relative', prefix: 'WB' }, { dir: path.join(HOME, 'work', 'cc49-nope'), prefix: 'WB' }]) {
    const r = await post('/api/spec/prefix', b);
    assert.equal(r.status, 400, JSON.stringify(b)); assert.equal(r.ok, false);
  }
  assert.ok(!fs.existsSync(PFX(dir)));
  assert.ok(!fs.existsSync(path.join(HOME, 'work', 'cc49-nope')));
});

test('CC-49 AC3.3 清空前綴就回到 T-', async () => {
  const dir = newProj('cc49-33', { 'docs/specs/.ticket-prefix': 'WB\n' });
  const r = await post('/api/spec/prefix', { dir, prefix: '' });
  assert.equal(r.ok, true, r.error); assert.equal(r.prefix, null);
  assert.ok(fs.existsSync(PFX(dir)), '不刪檔'); assert.equal(fs.readFileSync(PFX(dir), 'utf8'), '');
  const info = (await get('/api/spec/project?dir=' + encodeURIComponent(dir))).info;
  assert.equal(info.prefix, null);
  assert.match(info.ticketId, /^T-/);
});

test('CC-49 AC5.1 新舊前綴並存時兩邊都照常解析與算 AC 進度', async () => {
  const { execFileSync } = await import('node:child_process');
  const spec = (id) => `# ${id}\n\n| 需求 | 驗收條件 | commit 標記 |\n|---|---|---|\n| R1 | AC1.1 | \`[${id} AC1.1]\` |\n| R1 | AC1.2 | \`[${id} AC1.2]\` |\n`;
  const dir = newProj('cc49-51', {
    'docs/specs/.ticket-prefix': 'WB\n',
    'docs/specs/T-003_舊.md': spec('T-003'), 'docs/specs/WB-001_新.md': spec('WB-001'),
    'ISSUES.md': '# ISSUES\n- [ ] T-003 〔Claude〕〔執行〕舊的｜優先：中｜spec：docs/specs/T-003_舊.md\n- [ ] WB-001 〔Claude〕〔執行〕新的｜優先：中｜spec：docs/specs/WB-001_新.md\n',
  });
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'ignore' });
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'init');
  git('commit', '-q', '--allow-empty', '-m', 'feat: 舊的 [T-003 AC1.1]');
  git('commit', '-q', '--allow-empty', '-m', 'feat: 新的 [WB-001 AC1.1]');
  fs.writeFileSync(path.join(HOME, 'cc-client', 'spec', 'prefs.json'), JSON.stringify({ recentProjects: [dir] })); // 讓它進已知專案
  const d = (await get('/api/issues')).dirs.find((x) => x.dir.toLowerCase() === dir.toLowerCase());
  assert.ok(d, '專案在待辦清單裡');
  for (const id of ['T-003', 'WB-001']) {
    const it = d.items.find((x) => x.id === id);
    assert.ok(it, id + ' 解析得到');
    assert.equal(it.ac.total, 2, id); assert.equal(it.ac.done, 1, id);
  }
});

// ── T-015 R2b、R9：追問輪數上限取代審查輪數上限 ─────────────────
test('T-015 AC9.1 舊的審查輪數參數被忽略', async () => {
  if (fs.existsSync(PREFS)) { const before = JSON.parse(fs.readFileSync(PREFS, 'utf8')); delete before.maxReviewRounds; fs.writeFileSync(PREFS, JSON.stringify(before)); }
  const r = await post('/api/spec/runs', { raw: '匯出報表很慢', project: newProj('ask-r1'), maxReviewRounds: 10 });
  assert.equal(r.ok, true, r.error);
  assert.ok(!('maxReviewRounds' in r.run.input));
  assert.ok(!('maxReviewRounds' in r.prefs), 'prefs 不寫這個鍵');
  await settle(r.run.id);
});

test('T-015 AC9.2 追問輪數上限的範圍與預設', async () => {
  const ok = await post('/api/spec/runs', { raw: '匯出報表很慢', project: newProj('ask-r2'), maxAskRounds: 3 });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.run.input.maxAskRounds, 3); assert.equal(ok.prefs.maxAskRounds, 3);
  await settle(ok.run.id);
  for (const bad of [0, 31, 'x', 2.5]) {
    const r = await post('/api/spec/runs', { raw: '匯出報表很慢', project: newProj(`ask-bad-${String(bad).replace('.', '_')}`), maxAskRounds: bad });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.run.input.maxAskRounds, 8, `${bad} 用預設 8`);
    assert.equal(r.prefs.maxAskRounds, 3, `${bad} 不寫 prefs（保留上次的 3）`);
    await settle(r.run.id);
  }
});

test('AC3.3 單筆 run 的回應帶待辦裡還沒寫回的缺口數', async () => {
  const g = await gapRun('t018-count', GAPS);
  assert.equal((await get('/api/spec/runs/' + g.id)).gaps, 2);
  assert.equal((await post(`/api/spec/runs/${g.id}/writeback`)).status, 200);
  assert.equal((await get('/api/spec/runs/' + g.id)).gaps, 0);
});

// ── T-014 S5：路由驗證、run.input.cross、prefs.crossAgent ───────────────
// 第二家一律指向假指令（不碰真的 gemini／codex CLI）；建完 run 馬上取消，只驗送出時的驗證與紀錄
const crossEnv = async (on) => {
  process.env.CC_GEMINI_BIN = path.join(HERE, 'fake-gemini.cjs'); process.env.CC_CODEX_BIN = path.join(HERE, 'fake-codex.cjs');
  process.env.GEMINI_CLI_HOME = path.join(HOME, 'gemini-home'); process.env.CODEX_HOME = path.join(HOME, 'codex-home');
  const agents = Object.fromEntries(['claude', 'gemini', 'codex'].map((a) => [a, { enabled: on.includes(a) }]));
  assert.equal((await post('/api/settings', { agents, backgroundAgent: 'claude' })).ok, true);
};
const startCancel = async (body) => { const s = await post('/api/spec/runs', body); if (s.run) await post(`/api/spec/runs/${s.run.id}/cancel`); return s; };

test('AC2.1 沒勾交叉審查時 run 不帶 cross', async () => {
  await crossEnv(['claude', 'gemini']);
  try {
    const proj = newProj('t014-cross');
    const a = await startCancel({ raw: 'x', project: proj, mode: 'gate', model: 'haiku' });
    assert.equal(a.ok, true, a.error);
    assert.ok(!('cross' in a.run.input));
    const b = await startCancel({ raw: 'x', project: proj, mode: 'gate', model: 'haiku', cross: { agent: 'gemini' } });
    assert.equal(b.ok, true, b.error);
    assert.equal(b.run.input.cross.agent, 'gemini');
    assert.equal(b.run.input.cross.primary, 'claude', '主 AI 以送出當下的背景 agent 為準');
  } finally { await crossEnv(['claude']); }
});

test('AC2.3 記住上次選的第二家，不在候選時帶第一家', async () => {
  await crossEnv(['claude', 'gemini', 'codex']);
  try {
    const proj = newProj('t014-pref');
    await startCancel({ raw: 'x', project: proj, mode: 'gate', model: 'haiku', cross: { agent: 'codex' } });
    assert.equal((await get('/api/spec/meta')).prefs.crossAgent, 'codex');
    await startCancel({ raw: 'x', project: proj, mode: 'gate', model: 'haiku' });
    assert.equal((await get('/api/spec/meta')).prefs.crossAgent, 'codex', '沒勾時 prefs 不動');
    const { defaultCrossAgent } = await import('../web/js/agents-map.js');
    assert.equal(defaultCrossAgent({ crossAgent: 'codex' }, ['gemini', 'codex']), 'codex');
    assert.equal(defaultCrossAgent({ crossAgent: 'codex' }, ['gemini']), 'gemini');
  } finally { await crossEnv(['claude']); }
});

test('AC4.3 第二審查者不合法時 400 且不佔編號', async () => {
  await crossEnv(['claude', 'gemini']);
  try {
    const proj = newProj('t014-bad');
    const prefs0 = (await get('/api/spec/meta')).prefs, runs0 = runCount();
    for (const agent of ['claude', 'codex', 'x/../y']) {
      const r = await post('/api/spec/runs', { raw: 'x', project: proj, mode: 'gate', model: 'haiku', cross: { agent } });
      assert.equal(r.status, 400, `${agent}：${r.error}`);
    }
    assert.equal(runCount(), runs0, 'runs 沒有新增');
    assert.ok(!fs.existsSync(path.join(proj, 'ISSUES.md')));
    assert.deepEqual((await get('/api/spec/meta')).prefs, prefs0, 'prefs 不變');
  } finally { await crossEnv(['claude']); }
});

const NEW_CLIS = ['preflightCli', 'evidenceCli', 'relatedCli', 'askCli', 'commitCli', 'finishCli', 'guardsCli', 'verifyCli', 'baselineCli'];

test('AC9.1 meta 回傳新工具絕對路徑且舊 key 不變', async () => {
  const m = await get('/api/spec/meta');
  for (const k of NEW_CLIS) {
    assert.equal(typeof m[k], 'string', k);
    assert.ok(!m[k].includes('\\'), k + ' 不含反斜線');
    assert.ok(path.isAbsolute(m[k]), k + ' 是絕對路徑');
    assert.ok(fs.existsSync(m[k]), k + ' 實際存在');
  }
  for (const k of ['usageCli', 'reportCli', 'cardCli']) assert.equal(typeof m[k], 'string', k);
  assert.ok('sliceAgent' in m && m.prefs && m.steps, '舊 key 照舊');
});

test('AC9.2 meta 新工具路徑和 cardCli 同一基準資料夾', async () => {
  const cwd0 = process.cwd(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-cwd-'));
  try {
    process.chdir(tmp);
    const m = await get('/api/spec/meta');
    const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
    for (const k of NEW_CLIS) {
      assert.equal(dirOf(m[k]), dirOf(m.cardCli), k);
      assert.ok(!m[k].includes('\\'), k);
    }
  } finally { process.chdir(cwd0); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } }
});

test('AC11.2 meta 的 shotUnityCli 與既有 key 不變', async () => {
  const m = await get('/api/spec/meta');
  const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
  assert.equal(typeof m.shotUnityCli, 'string');
  assert.ok(!m.shotUnityCli.includes('\\') && path.isAbsolute(m.shotUnityCli) && fs.existsSync(m.shotUnityCli));
  assert.equal(dirOf(m.shotUnityCli), dirOf(m.cardCli));
  assert.equal(m.shotUnityCli.split('/').pop(), 'shot-unity-cli.js');
  for (const k of ['usageCli', 'reportCli', 'cardCli', ...NEW_CLIS]) assert.equal(typeof m[k], 'string', k);
  assert.ok('sliceAgent' in m && m.prefs && m.steps);
});

// T-038 S5（R2、B9）：spec 路由搬家後 meta 的 CLI 路徑不變，路徑改由 core/spec 的 cliPath 組
test('AC2.3 spec 路由搬家後 meta 的 13 個 CLI 絕對路徑不變', async () => {
  const REPO = path.resolve(HERE, '..', '..');
  const NAMES = { usageCli: 'usage', reportCli: 'report', cardCli: 'card', preflightCli: 'preflight', evidenceCli: 'evidence', relatedCli: 'related', askCli: 'ask', commitCli: 'commit', finishCli: 'finish', guardsCli: 'guards', shotUnityCli: 'shot-unity', verifyCli: 'verify', baselineCli: 'baseline' };
  const m = await get('/api/spec/meta');
  for (const [k, n] of Object.entries(NAMES)) {
    const want = path.resolve(REPO, 'v2/core/spec', `${n}-cli.js`).split(path.sep).join('/');
    assert.equal(m[k], want, k);
    assert.ok(fs.existsSync(m[k]), k + ' 實際存在');
  }
  const { cliPath } = await import('../core/spec/cli-path.js');
  assert.equal(cliPath('shot-unity'), m.shotUnityCli);
  const home = path.join(REPO, 'features/spec/server/spec.js');
  const src = fs.readFileSync(fs.existsSync(home) ? home : path.join(REPO, 'v2/server/routes/spec.js'), 'utf8');
  assert.ok(!/new URL\(\s*'(\.\.\/)+core\/spec\//.test(src), '路由原始碼不再用 new URL 拼 CLI');
});

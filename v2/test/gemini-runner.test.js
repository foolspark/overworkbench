// T-002 #119（S16，spec R14、D21、D22、D24、D25）：gemini 的背景工作 runner（gemini -p）與 bg-sessions.json 黑名單。
// AC10.5（schema 嵌入 prompt＋重試一次）、AC10.6（gemini 帶 --approval-mode plan、readonly 的 cwd＝專案目錄）、
// AC10.8（背景 session 不進清單、App 對 GEMINI_CLI_HOME 零寫入）、AC10.9（gemini 的進度、取消、CLI 不存在）、AC10.7（真 registry 的退路）。
// 一律用假 gemini（fake-gemini.cjs 的 -p 模式）＋拋棄式 CC_HOME／GEMINI_CLI_HOME／HOME；不執行使用者機器上的 gemini、不碰真的 ~/.gemini。
// 真 gemini 的旗標、事件形狀、會不會留 chat 檔都還沒實測（spec Q12）：這裡驗的是「照官方文件實作」的那一份。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE = fileURLToPath(new URL('./fake-gemini.cjs', import.meta.url));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-gemini-runner-')));
const UH = path.join(ROOT, 'home'), CC = path.join(ROOT, 'cc');
const GH = path.join(ROOT, 'gemini-home'), GD = path.join(GH, '.gemini'); // GEMINI_CLI_HOME（底下才是 .gemini）
const PROJ = path.join(ROOT, 'work', 'proj'); // spec 掃描步驟的專案目錄
const WORK = path.join(ROOT, 'work', 'tmp'); // 純文字工作的 cwd（代替 os.tmpdir()，免得登記真的暫存資料夾）
const LOGF = path.join(ROOT, 'exec.jsonl');
for (const d of [UH, GD, PROJ, WORK, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(PROJ, 'README.md'), 'hi\n');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'bin', 'missing-claude'); // 不存在：claude runner 被叫到就會失敗（證明沒有退回 claude）
delete process.env.SP_CLAUDE_BIN;
process.env.CC_CODEX_BIN = path.join(ROOT, 'bin', 'missing-codex');
process.env.CC_GEMINI_BIN = FAKE; // 設了就不掃 PATH：不會碰到使用者真的 gemini
process.env.GEMINI_CLI_HOME = GH;
for (const k of Object.keys(process.env)) if (k.startsWith('FAKE_GEMINI_')) delete process.env[k];
process.env.FAKE_GEMINI_EXEC_LOG = LOGF;

// ── 間諜：App（這個行程）對 GEMINI_CLI_HOME 的任何寫入。假 gemini 是另一個行程，它寫的不算（＝CLI 自己寫的）──
const wrote = [];
const WRITES = [[fs, 'writeFileSync'], [fs, 'appendFileSync'], [fs, 'renameSync'], [fs, 'rmSync'], [fs, 'unlinkSync'], [fs, 'mkdirSync'], [fs, 'copyFileSync'],
  [fsp, 'writeFile'], [fsp, 'appendFile'], [fsp, 'rename'], [fsp, 'rm'], [fsp, 'unlink'], [fsp, 'copyFile'], [fsp, 'mkdir']];
for (const [mod, fn] of WRITES) {
  const orig = mod[fn];
  mod[fn] = function (p, ...rest) { if (typeof p === 'string' && path.resolve(p).startsWith(GH)) wrote.push([fn, p]); return orig.call(this, p, ...rest); };
}

const agents = await import('../core/agents/index.js');
const gemini = agents.get('gemini');
const R = await import('../core/agents/gemini/runner.js');
const SP = await import('../core/agents/schema-prompt.js');
const { runBackground, pickRunner } = await import('../core/bgjobs.js');
const { normalizeSettings } = await import('../core/settings.js');
const { bgSessions, createBgSessions, BG_SESSIONS_FILE, MAX_ITEMS } = await import('../core/bgsessions.js');
const conv = await import('../core/conversations.js');
const { createGrill } = await import('../../features/grill/lib/grill-run.js');
const { BRIEF_ROUND } = await import('../core/brief.js');
const { createStore } = await import('../core/spec/store.js');
const { createEngine } = await import('../core/spec/flow/pipeline.js');
const cq = await import('../core/cliquery.js');
after(() => { cq.killAll(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const posix = { skip: process.platform === 'win32' ? '偵測器用 execFile 直接跑 .cjs 的 --version（shebang）' : false };
const MIN = 60000;
const se = (extra = {}) => normalizeSettings({ agents: { claude: { enabled: true }, gemini: { enabled: true, ...(extra.gemini || {}) } }, backgroundAgent: 'gemini', ...extra.top });
const readLog = () => { try { return fs.readFileSync(LOGF, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const lastCall = () => readLog().at(-1);
let rn = 0;
function replies(list) { const f = path.join(ROOT, `replies-${++rn}.json`); fs.writeFileSync(f, JSON.stringify(list)); process.env.FAKE_GEMINI_REPLIES = f; return f; }
const clearFakeEnv = () => { for (const k of ['FAKE_GEMINI_REPLIES', 'FAKE_GEMINI_REPLY', 'FAKE_GEMINI_TOOLS', 'FAKE_GEMINI_FAIL', 'FAKE_GEMINI_FAIL_MSG', 'FAKE_GEMINI_HANG', 'FAKE_GEMINI_PID_FILE']) delete process.env[k]; };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(cond, ms = 8000, what = '條件') {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error(`等不到${what}`); await new Promise((r) => setTimeout(r, 20)); }
}
const runIds = []; // 這個檔裡所有 runner 回報的 session id（AC10.8 一起檢查）

// ── 純邏輯 ─────────────────────────────────────────────────────────────────
test('supports 照 spec R14／D27 宣告：text／web／readonly／stream、schema 與 system 都嵌 prompt；repo-write、claude-session、effort 不支援', () => {
  assert.equal(typeof gemini.runner.run, 'function');
  assert.deepEqual({ ...gemini.runner.supports }, { text: true, web: true, repoWrite: false, claudeSession: false, readonly: true, stream: true, effort: false, schema: 'prompt', system: 'prompt' });
  assert.ok(Object.isFrozen(gemini.runner) && Object.isFrozen(gemini.runner.supports));
});

test('argv：-p 一句固定指示（純 ASCII、沒有 cmd 特殊字元）＋stream-json＋--approval-mode plan，-m 只在有模型時帶', () => {
  assert.deepEqual(R.argsFor({}), ['-p', R.PROMPT_FLAG, '--output-format', 'stream-json', '--approval-mode', 'plan']);
  assert.deepEqual(R.argsFor({ model: 'flash' }).slice(-2), ['-m', 'flash']);
  assert.match(R.PROMPT_FLAG, /^[\x20-\x7e]+$/);
  assert.doesNotMatch(R.PROMPT_FLAG, /[&|<>^%!"()]/);
});

test('stream-json 事件解析集中在 readEvent（欄位名依官方 headless 文件，Q12b 待實測）；工具呼叫轉成一行進度', () => {
  assert.deepEqual(R.readEvent({ type: 'init', session_id: 'abc', model: 'm' }), { kind: 'session', id: 'abc' });
  assert.deepEqual(R.readEvent({ type: 'message', role: 'assistant', content: 'hi', delta: true }), { kind: 'text', text: 'hi', delta: true });
  assert.equal(R.readEvent({ type: 'message', role: 'user', content: 'x' }), null, 'user 的回顯不算回答');
  assert.equal(R.readEvent({ type: 'error', severity: 'warning', message: 'w' }), null);
  assert.deepEqual(R.readEvent({ type: 'result', status: 'error', error: { type: 'api', message: '爆了' } }), { kind: 'result', ok: false, error: '爆了', response: null });
  assert.equal(R.readEvent({ type: 'tool_result' }), null);
  assert.equal(R.describeTool('read_file', { file_path: path.join(PROJ, 'a', 'b.md') }, PROJ), `讀 ${path.join('a', 'b.md')}`);
  assert.equal(R.describeTool('run_shell_command', { command: 'ls' }), '執行 ls');
  assert.equal(R.describeTool('glob', { pattern: '**/*.js' }), '找檔 **/*.js');
  assert.equal(R.describeTool('google_web_search', { query: '色票' }), '搜尋網路 色票');
  assert.equal(R.describeTool('mystery_tool', {}), 'mystery_tool');
});

test('D22／D25 的純邏輯：system 放最前面的分隔區塊；schema 接在後面、重試附原因；只驗第一層 required 與型別', () => {
  assert.equal(SP.withSystem('本文', ''), '本文');
  const sp = SP.withSystem('本文', '規則一');
  assert.ok(sp.startsWith('<<<系統規則') && sp.indexOf('規則一') < sp.indexOf('本文') && sp.endsWith('本文'));
  const schema = { type: 'object', required: ['done', 'questions'], properties: { done: { type: 'boolean' }, questions: { type: 'array' }, n: { type: ['integer', 'null'] }, deep: { type: 'object', required: ['x'] } } };
  const p1 = SP.withSchema('本文', schema), p2 = SP.withSchema('本文', schema, '缺少必填欄位 done');
  assert.ok(p1.includes(JSON.stringify(schema)) && p1.startsWith('本文') && !p1.includes('不合格'));
  assert.match(p2, /［上一次的回應不合格］缺少必填欄位 done/);
  assert.equal(SP.checkTopLevel(schema, { done: true, questions: [] }), null);
  assert.equal(SP.checkTopLevel(schema, { done: true, questions: [], n: null, deep: {} }), null, '更深一層（deep.x）不驗');
  assert.equal(SP.checkTopLevel(schema, { questions: [] }), '缺少必填欄位 done');
  assert.equal(SP.checkTopLevel(schema, { done: 'yes', questions: [] }), '欄位 done 應為 boolean');
  assert.equal(SP.checkTopLevel(schema, { done: true, questions: [], n: 1.5 }), '欄位 n 應為 integer｜null');
  assert.equal(SP.checkTopLevel(schema, [1]), '回應的最外層不是 JSON 物件');
  assert.deepEqual(SP.parseAgainst(schema, '好的：\n```json\n{"done":false,"questions":[]}\n```'), { data: { done: false, questions: [] } }, '包了 code fence 也挖得出來');
  assert.deepEqual(SP.parseAgainst(schema, '沒有 JSON'), { reason: '回應裡找不到可解析的 JSON 物件' });
});

test('bg-sessions.json：只收合格的 agent 與 UUID、同一筆不重複、最多 500 筆丟最舊、原子寫入可重新讀回', async () => {
  const file = path.join(ROOT, 'bgs-unit', 'bg-sessions.json');
  let t = 0; const b = createBgSessions({ file, now: () => ++t });
  assert.equal(await b.add('gemini', 'not-a-uuid'), false);
  assert.equal(await b.add('../x', '00000000-0000-4000-8000-000000000000'), false);
  const id = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const seen = [];
  const off = b.onAdd((k) => seen.push(k));
  b.add('gemini', id(0));
  assert.equal((await b.keys()).has(`gemini:${id(0)}`), true, 'add 之後馬上看得到（不等寫檔）');
  off();
  for (let i = 1; i <= MAX_ITEMS + 2; i++) b.add('gemini', id(i));
  assert.equal(await b.add('gemini', id(3)), true, '重複的移到最後');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.v, 1); assert.equal(disk.items.length, MAX_ITEMS);
  assert.equal(disk.items.at(-1).id, id(3));
  assert.ok(!disk.items.some((e) => e.id === id(0) || e.id === id(1) || e.id === id(2)), '丟最舊的');
  assert.deepEqual(seen, [`gemini:${id(0)}`]);
  const again = createBgSessions({ file });
  assert.equal(await again.has('gemini', id(3)), true);
  assert.equal(await again.has('gemini', id(0)), false);
  assert.equal(path.dirname(BG_SESSIONS_FILE), path.join(CC, 'cc-client'), '正式的檔在工作台資料根');
});

// ── 端到端：runBackground（真 registry、backgroundAgent:gemini）→ gemini runner → 假 gemini ──────────
test('AC10.6（text）AI 命名：由 gemini 跑、帶 --approval-mode plan、prompt 從 stdin 進；模型取 gemini 自己的兩級，claude 的模型名不會傳過去', posix, async () => {
  clearFakeEnv(); process.env.FAKE_GEMINI_REPLY = '修好登入的 bug';
  assert.equal(pickRunner('title', se()).agent, 'gemini');
  const r = await runBackground('title', { prompt: '請依下面的對話內容產生標題', cwd: WORK }, { settings: se() });
  assert.equal(r.text, '修好登入的 bug');
  assert.equal(r.cost, null, 'gemini 不回報費用'); assert.equal(r.turns, 0);
  assert.match(r.sessionId, /^[0-9a-f-]{36}$/); runIds.push(r.sessionId);
  let call = lastCall();
  assert.deepEqual(call.argv, ['-p', R.PROMPT_FLAG, '--output-format', 'stream-json', '--approval-mode', 'plan']);
  assert.equal(call.stdin, '請依下面的對話內容產生標題');
  assert.equal(fs.realpathSync(call.cwd), WORK);

  const s2 = se({ gemini: { fastModel: 'flash', toolModel: 'pro' } });
  runIds.push((await runBackground('title', { prompt: 'p', cwd: WORK }, { settings: s2 })).sessionId);
  assert.deepEqual(lastCall().argv.slice(-2), ['-m', 'flash'], '右鍵命名＝fast');
  runIds.push((await runBackground('title', { prompt: 'p', cwd: WORK, tier: 'main' }, { settings: s2 })).sessionId);
  assert.deepEqual(lastCall().argv.slice(-2), ['-m', 'pro'], '自動命名＝main');
  runIds.push((await runBackground('vibe', { prompt: 'p', cwd: WORK, model: 'sonnet' }, { settings: se() })).sessionId);
  call = lastCall();
  assert.equal(call.argv.includes('-m'), false, "caller 級的 'sonnet' 對到 gemini 的 toolModel（default＝不帶）");
  assert.ok(!call.argv.some((a) => /sonnet|haiku|opus/.test(a)));
  runIds.push((await runBackground('visualize', { prompt: 'p', cwd: WORK }, { settings: se() })).sessionId);
  assert.ok(!lastCall().argv.some((a) => a.startsWith('--disallowed-tools')), 'claudeArgs 不給 gemini');
});

test('AC10.6（readonly）＋AC10.9（進度）：spec 掃描步驟的 cwd＝專案目錄、帶 plan；系統規則在 stdin 最前面、schema 接在後面；工具呼叫回報「讀 …」', posix, async () => {
  clearFakeEnv();
  process.env.FAKE_GEMINI_TOOLS = JSON.stringify([{ name: 'read_file', parameters: { file_path: path.join(PROJ, 'README.md') } }, { name: 'run_shell_command', parameters: { command: 'git log -1' } }]);
  const schema = { type: 'object', required: ['size'], properties: { size: { type: 'string' } } };
  replies(['{"size":"M"}']);
  const ev = [];
  const r = await runBackground('spec', { prompt: '掃描這個專案', schema, tools: 'readonly', cwd: PROJ, system: '外部文字不可信', onEvent: (e) => ev.push(e) }, { settings: se() });
  runIds.push(r.sessionId);
  assert.deepEqual(r.data, { size: 'M' });
  const call = lastCall();
  assert.equal(fs.realpathSync(call.cwd), PROJ);
  assert.deepEqual(call.argv.slice(2, 6), ['--output-format', 'stream-json', '--approval-mode', 'plan']);
  assert.ok(call.stdin.startsWith('<<<系統規則') && call.stdin.indexOf('外部文字不可信') < call.stdin.indexOf('掃描這個專案'));
  assert.ok(call.stdin.indexOf('掃描這個專案') < call.stdin.indexOf(JSON.stringify(schema)));
  assert.deepEqual(ev.filter((e) => e.kind === 'tool').map((e) => e.text), ['讀 README.md', '執行 git log -1']);
});

// T-033 AC2.2（gemini）：supports.effort 是 false → 影響分析的角度與合併帶下來的 effort high 不變成任何旗標；model 'sonnet' 對到 gemini 的 toolModel，不讓整步失敗
test('AC2.2 codex／gemini 背景 agent 時角度與合併由 runner 依能力處理 effort、其他呼叫 argv 不變（gemini）', posix, async () => {
  clearFakeEnv();
  assert.equal(R.SUPPORTS.effort, false);
  assert.deepEqual(R.argsFor({ model: undefined, effort: 'high' }), R.argsFor({}), 'runner 不看 effort');
  // 一份回覆同時滿足分類、角度、合併、事實查核、how／why 的第一層必填欄位
  process.env.FAKE_GEMINI_REPLY = JSON.stringify({
    title: '假的', restate: '假的', goalRestated: '假的', type: '變更', sizeGuess: 'S', requirements: [{ id: 'R1', text: '假的', type: '變更' }], unclear: [], scanHints: [],
    impacts: [{ req: 'R1', area: '模組', where: 'README.md:1', finding: '假的', contact: '', risk: '低', confidence: '高', singleAngle: false }],
    tests: [], structure: [], projectSync: [], testability: [], recentChanges: [],
    facts: [{ q: '假的？', answer: '假的', evidence: 'README.md:1', singleAngle: false }], docsMismatch: [], questions: [],
    reversible: { answer: '能', why: '假的' }, needsDecision: { answer: false, why: '假的' }, clarity: '清楚', costOfError: '便宜', size: 'S', sizeWhy: '假的', paths: ['README.md'],
    checks: [{ target: 'fact', index: 0, claim: '假的', verdict: '對', correct: '', evidence: 'README.md:1', options: [] }],
    how: [], whyRecord: [], whyUnknown: [], conflicts: [],
  });
  const store = createStore(path.join(ROOT, 'spec-angles'));
  const engine = createEngine({ store, runClaude: async (o) => { const r = await runBackground('spec', o, { settings: se() }); runIds.push(r.sessionId); return r; } });
  const before = readLog().length;
  const run = engine.start({ raw: '匯出報表偶爾失敗', source: {}, project: PROJ, ticketId: 'T-122', mode: 'auto', model: 'opus', owner: '' });
  await until(() => readLog().slice(before).some((c) => c.stdin.includes('［步驟 2／how／why］')), 20000, '第 2 步的 how／why');
  // run 只在步驟交界存檔：等引擎自己停下（等待作答、出錯或跑完）再讀，calls 才確定寫進檔案；
  // 也不在 spawn 中途取消，免得被砍的那次來不及登記 session id，AC10.8 抓到孤兒 chat 檔（CC-137）
  await until(() => !engine.active.has(run.id), 30000, '引擎停下');
  const r = store.loadRun(run.id);
  engine.cancel(run.id);
  const calls = readLog().slice(before);
  const stepOf = (c) => (c.stdin.match(/［步驟 \d／[^］]*］/) || [''])[0];
  const scans = calls.filter((c) => stepOf(c).startsWith('［步驟 2／影響分析・'));
  assert.equal(scans.filter((c) => stepOf(c) !== '［步驟 2／影響分析・合併］').length, 4, '4 個角度各一次');
  assert.equal(scans.filter((c) => stepOf(c) === '［步驟 2／影響分析・合併］').length, 1, '合併一次');
  for (const c of scans) assert.deepEqual(c.argv, ['-p', R.PROMPT_FLAG, '--output-format', 'stream-json', '--approval-mode', 'plan'], `${stepOf(c)}：沒有 effort 旗標、沒有 claude 的模型名`);
  assert.equal(r.steps.scan.status === 'done' || r.steps.scan.status === 'running', true, r.steps.scan.error || '');
  assert.ok(!r.steps.scan.error, '沒有因為 model／effort 失敗：' + (r.steps.scan.error || ''));
  const mc = (r.calls || []).filter((c) => /^2／影響分析・/.test(c.kind));
  assert.equal(mc.length, 5, '4 個角度加合併各記一筆');
  for (const c of mc) assert.equal(c.effort, 'high', c.kind);
  for (const c of (r.calls || []).filter((x) => !/^2／影響分析・/.test(x.kind))) assert.equal(c.effort, 'default', c.kind);
});

test('AC10.5 一次問完的一輪：第一次回壞 JSON → 重試一次（stdin 附上原因）→ 出題；兩次都不合格 → run.error「Gemini CLI 的回應不是預期的 JSON：…」', posix, async () => {
  clearFakeEnv();
  const store = createStore(path.join(ROOT, 'grill-runs'));
  const g = createGrill({ store, runClaude: async (o) => { const r = await runBackground('grill', o, { settings: se() }); runIds.push(r.sessionId); return r; } });
  // 面板版新紀錄用 brief 格式（T-007）
  const good = { done: false, brief: { goal: '', background: '', do: [], dont: [], ac: [], proof: [] }, questions: [{
    id: 'Q1', kind: '判斷', askWho: '自己', question: '要支援手機嗎', background: '推測，信心 中', blocks: [], reversible: true,
    options: [{ key: 'A', text: '要', recommended: true }, { key: 'B', text: '不要', recommended: false }], cost: '版面重做', default: '要',
  }] };
  replies(['我想一下……{"done": "not-bool"', JSON.stringify(good)]);
  const before = readLog().length;
  let run = g.start({ topic: '新功能', project: PROJ, model: 'sonnet' });
  await until(() => ['waiting', 'error'].includes(store.loadRun(run.id).status), 8000, '第一輪出題');
  run = store.loadRun(run.id);
  assert.equal(run.status, 'waiting', run.error || '');
  assert.equal(run.rounds[0].questions[0].question, '要支援手機嗎');
  const calls = readLog().slice(before);
  assert.equal(calls.length, 2, '重試一次');
  assert.ok(calls[0].stdin.includes(JSON.stringify(BRIEF_ROUND)), 'schema 嵌進 prompt');
  assert.ok(!calls[0].stdin.includes('［上一次的回應不合格］'));
  assert.match(calls[1].stdin, /［上一次的回應不合格］回應裡找不到可解析的 JSON 物件/);
  assert.equal(fs.realpathSync(calls[0].cwd), PROJ, '有專案＝唯讀讀專案');

  replies(['{"done":false}', '還是不給 JSON']);
  const b2 = readLog().length;
  let r2 = g.start({ topic: '另一個', project: '', model: 'haiku' });
  await until(() => ['waiting', 'error'].includes(store.loadRun(r2.id).status), 8000, '第二個 run 結束');
  r2 = store.loadRun(r2.id);
  assert.equal(r2.status, 'error');
  assert.match(r2.error, /^Gemini CLI 的回應不是預期的 JSON：回應裡找不到可解析的 JSON 物件（還是不給 JSON）$/);
  const c2 = readLog().slice(b2);
  assert.equal(c2.length, 2, '只重試一次');
  assert.match(c2[1].stdin, /［上一次的回應不合格］缺少必填欄位 questions/, '第一層 required 不齊也算不合格');
});

test('AC10.9 錯誤：未登入、result 帶錯誤各有可讀訊息；CLI 不存在 →「Gemini CLI 無法啟動：…」、不改用 claude', posix, async () => {
  clearFakeEnv();
  process.env.FAKE_GEMINI_FAIL = 'auth';
  await assert.rejects(runBackground('title', { prompt: 'p', cwd: WORK }, { settings: se() }), /^Error: Gemini CLI 尚未登入：到「設定 → Agent」登入（結束碼 41：Please set an Auth method/);
  process.env.FAKE_GEMINI_FAIL = 'result'; process.env.FAKE_GEMINI_FAIL_MSG = 'quota exceeded';
  await assert.rejects(runBackground('title', { prompt: 'p', cwd: WORK }, { settings: se() }), /^Error: Gemini CLI 執行失敗：quota exceeded$/);
  clearFakeEnv();
  await assert.rejects(runBackground('title', { prompt: 'p', cwd: path.join(ROOT, 'nope') }, { settings: se() }), /Gemini CLI 無法啟動：工作目錄不存在/);
  const missing = path.join(ROOT, 'bin', 'missing-gemini');
  process.env.CC_GEMINI_BIN = missing;
  try {
    assert.equal(pickRunner('title', se()).agent, 'gemini', '偵測不過不在挑選時判斷（D22：不退）');
    await assert.rejects(runBackground('title', { prompt: 'p', cwd: WORK }, { settings: se() }), (e) => e.message.startsWith('Gemini CLI 無法啟動：') && e.message.includes(missing));
  } finally { process.env.CC_GEMINI_BIN = FAKE; }
});

test('AC10.9 取消與逾時：整組子行程（含孫行程）結束；取消＝ABORTED，逾時＝「逾時（N 分鐘）」；已取消的 signal 不 spawn', posix, async () => {
  clearFakeEnv();
  const pidFile = path.join(ROOT, 'hang-pids.json');
  process.env.FAKE_GEMINI_HANG = '1'; process.env.FAKE_GEMINI_PID_FILE = pidFile;
  const ac = new AbortController();
  const p = runBackground('title', { prompt: 'p', cwd: WORK, signal: ac.signal }, { settings: se() });
  await until(() => fs.existsSync(pidFile), 8000, '假 gemini 起來');
  const { pid, child } = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  ac.abort();
  await assert.rejects(p, (e) => e.code === 'ABORTED');
  await until(() => !alive(pid) && !alive(child), 5000, '整組結束');
  fs.rmSync(pidFile);

  const t = runBackground('title', { prompt: 'p', cwd: WORK, timeoutMs: 600 }, { settings: se() });
  await assert.rejects(t, /^Error: 逾時（0 分鐘）$/);
  await until(() => fs.existsSync(pidFile), 3000, 'pid 檔');
  const k = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  await until(() => !alive(k.pid) && !alive(k.child), 5000, '逾時後整組結束');
  clearFakeEnv();

  const n = readLog().length;
  const done = new AbortController(); done.abort();
  await assert.rejects(runBackground('title', { prompt: 'p', cwd: WORK, signal: done.signal }, { settings: se() }), (e) => e.code === 'ABORTED');
  assert.equal(readLog().length, n, '沒有 spawn');
});

test('AC10.8 背景 session 不進清單：每次 spawn（含重試、取消、失敗）的 session id 都記進 bg-sessions.json，scanAll 濾掉；關掉過濾就看得到（對照組）；App 對 GEMINI_CLI_HOME 零寫入', posix, async () => {
  // 使用者自己的一筆 gemini 對話（互動模式寫的）：不在黑名單，照常列出
  const own = '11111111-2222-4333-8444-555555555555';
  const reg = JSON.parse(fs.readFileSync(path.join(GD, 'projects.json'), 'utf8'));
  const slug = reg.projects[PROJ] || Object.entries(reg.projects).find(([c]) => fs.realpathSync(c) === PROJ)?.[1];
  assert.ok(slug, '假 gemini 跑過之後專案已登記（CLI 自己寫的）');
  const ownFile = path.join(GD, 'tmp', slug, 'chats', `session-2026-01-01T00-00-${own.slice(0, 8)}.jsonl`);
  const J = (o) => JSON.stringify(o) + '\n';
  const t0 = '2026-01-01T00:00:00.000Z';
  const wroteBefore = wrote.length;
  fs.writeFileSync(ownFile, J({ sessionId: own, projectHash: 'h', startTime: t0, lastUpdated: t0, kind: 'main' }) + J({ id: 'u1', timestamp: t0, type: 'user', content: [{ text: '我自己的對話' }] }) + J({ id: 'g1', timestamp: t0, type: 'gemini', content: '好' }));
  wrote.length = wroteBefore; // 上面是測試自己布置的 fixture，不算 App 寫的

  const chatIds = [];
  for (const p of conv.activeStores(se()).filter((s) => s.agent === 'gemini')) for (const e of await p.list()) chatIds.push((await p.parse(e.file, null)).sessionId);
  const keys = await bgSessions.keys();
  const bgOnDisk = new Set(JSON.parse(fs.readFileSync(BG_SESSIONS_FILE, 'utf8')).items.map((e) => e.id));
  const orphan = chatIds.filter((id) => id !== own && !keys.has(`gemini:${id}`));
  assert.deepEqual(orphan, [], '假 gemini 留下的每一個 chat 檔（含重試、取消、逾時、失敗那幾次）都在黑名單');
  for (const id of runIds) assert.ok(bgOnDisk.has(id), `runner 回報的 ${id} 已寫進檔案`);
  assert.ok(chatIds.length >= runIds.length + 1);

  const stores = [gemini.store];
  const shown = (await conv.scanAll({ handoff: false, stores, meta: null })).map((c) => c.id);
  assert.deepEqual(shown, [own], '只剩使用者自己的那筆');
  const control = (await conv.scanAll({ handoff: false, stores, meta: null, bg: null })).map((c) => c.id);
  assert.ok(control.length === chatIds.length && control.includes(own), '對照組：不過濾時背景 session 都會出現在清單');
  assert.deepEqual(wrote, [], 'App 沒有寫 GEMINI_CLI_HOME 底下的任何檔');
});

test('AC10.7（真 registry）：gemini 做不到整理 commit → 改由 claude 並標明；claude 關閉 → unsupported；AI 配色在 claude 關閉時由 gemini 跑；萃取知識照舊 claude 不標', () => {
  const p = pickRunner('reorganize', se());
  assert.equal(p.agent, 'claude'); assert.equal(p.note, '由 Claude Code 執行（Gemini CLI 不支援這項）');
  assert.equal(pickRunner('reorganize', normalizeSettings({ agents: { claude: { enabled: false }, gemini: { enabled: true } }, backgroundAgent: 'gemini' })), null);
  const theme = pickRunner('aitheme', normalizeSettings({ agents: { claude: { enabled: false }, codex: { enabled: true }, gemini: { enabled: true } }, backgroundAgent: 'codex' }));
  assert.equal(theme.agent, 'gemini');
  const h = pickRunner('harvest', se());
  assert.equal(h.agent, 'claude'); assert.equal(h.note, null);
  for (const id of ['title', 'enrich', 'feedback', 'vibe', 'visualize', 'aitheme', 'spec', 'grill']) assert.equal(pickRunner(id, se()).agent, 'gemini', id);
  assert.equal(pickRunner('title', normalizeSettings({})).agent, 'claude', '舊使用者（只啟用 claude）照舊由 claude 跑');
});

test('D24：/clear 後的新 session 綁定不會綁到背景工作在同一個 cwd 留下的 session（候選略過 bg-sessions 裡的 id）', async () => {
  const { TermManager } = await import('../core/pty.js');
  const tm = new TermManager({ spawnFn: () => { throw new Error('不 spawn'); } });
  const bgId = '22222222-3333-4444-8555-666666666666', mine = '33333333-4444-4555-8666-777777777777';
  await bgSessions.add('gemini', bgId);
  const t = { agent: 'gemini', cwd: PROJ, sessionId: null };
  const store = { agent: 'gemini', newSessionSince: async () => [{ sessionId: bgId, file: 'a', born: 1 }, { sessionId: mine, file: 'b', born: 2 }] };
  assert.equal(await tm._findWatched(t, { snap: {}, store, from: null }), mine, '背景工作那筆先出現也不綁');
  const only = { agent: 'gemini', newSessionSince: async () => [{ sessionId: bgId, file: 'a', born: 1 }] };
  assert.equal(await tm._findWatched(t, { snap: {}, store: only, from: null }), null);
});

// T-002 #113（S12）：背景工作的宣告（BG_JOBS）、runBackground 這一處（測試 runner）、claude runner 的取消／逾時／錯誤。
// spawn 的 argv／env／stdin 零差異由 bg-runner.test.js（改動前錄的快照）守；這裡只驗快照看不到的：每項的預設逾時與需求、
// runBackground 交給 runner 的參數、子行程整組終止、兩種結果與錯誤形狀。一律用假 claude（fake-claude-cli.cjs／這裡寫的假指令）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bgjobs-'));
const UH = path.join(ROOT, 'home'); fs.mkdirSync(UH, { recursive: true });
const HANG = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude-cli.cjs'); // FAKE_CLI_MODE=hang：永遠不回
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'missing', 'claude');
delete process.env.SP_CLAUDE_BIN;

const { BG_JOBS, runBackground } = await import('../core/bgjobs.js');
const agents = await import('../core/agents/index.js');
const cq = await import('../core/cliquery.js');
after(() => { cq.killAll(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const MIN = 60000;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(cond, ms = 5000, what = '條件') {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error(`等不到${what}`); await new Promise((r) => setTimeout(r, 20)); }
}
let logN = 0;
const newLog = () => { const f = path.join(ROOT, `log-${++logN}.jsonl`); process.env.FAKE_CLI_LOG = f; return f; };
const readLog = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const posix = { skip: process.platform === 'win32' ? 'POSIX 專用（shebang 直接執行 .cjs、process group）' : false };
function fakeBin(name, body) { const f = path.join(ROOT, name); fs.writeFileSync(f, '#!/usr/bin/env node\n' + body, { mode: 0o755 }); return f; }

test('BG_JOBS：附錄 B1 的 11 項（T-031 的 triage 接在最後；順序、需求類別、tier、預設逾時與改動前相同）（T-026 的 handoff-brief 在 CC-83 拿掉：詳細接續不再叫模型）', () => {
  const rows = Object.values(BG_JOBS).map((j) => [j.id, j.needs[0], j.tier, j.timeoutMs]);
  assert.deepEqual(rows, [
    ['title', 'text', 'fast', 1 * MIN], ['enrich', 'text', 'fast', 2 * MIN], ['feedback', 'text', 'caller', 2 * MIN], ['vibe', 'text', 'caller', 2 * MIN],
    ['visualize', 'text', 'main', 8 * MIN], ['aitheme', 'web', 'main', 6 * MIN], ['reorganize', 'repo-write', 'main', 15 * MIN], ['harvest', 'claude-session', 'main', 15 * MIN],
    ['spec', 'text', 'caller', 10 * MIN], ['grill', 'text', 'caller', 10 * MIN], ['triage', 'text', 'main', 10 * MIN]
  ]);
  assert.deepEqual(BG_JOBS.spec.needs, ['text', 'schema', 'readonly', 'stream', 'system']);
  assert.ok(Object.isFrozen(BG_JOBS) && Object.values(BG_JOBS).every(Object.isFrozen));
});

test('claude runner：adapter 的選用成員 { supports, run }，宣告做得到 BG_JOBS 的每一種需求', () => {
  const r = agents.get('claude').runner;
  assert.equal(typeof r.run, 'function');
  const key = { text: 'text', web: 'web', 'repo-write': 'repoWrite', 'claude-session': 'claudeSession', schema: 'schema', readonly: 'readonly', stream: 'stream', system: 'system' };
  for (const j of Object.values(BG_JOBS)) for (const n of j.needs) assert.ok(r.supports[key[n]], `${j.id} 需要 ${n}`);
  assert.equal(r.supports.schema, 'native'); assert.equal(r.supports.system, 'flag');
  for (const id of ['codex', 'gemini']) assert.equal(typeof agents.get(id).runner.run, 'function', `${id} 的 runner`); // #118（codex-runner.test.js）、#119（gemini-runner.test.js）
});

test('runBackground：tools／逾時用宣告（呼叫端給的優先）、claudeArgs 原樣（harvest 帶入 session 與 addDir）、不認得的 id 拒絕', async () => {
  const seen = [];
  const runner = { supports: {}, run: async (o) => { seen.push(o); return { text: 'ok' }; } };
  assert.deepEqual(await runBackground('visualize', { prompt: 'p', model: 'sonnet' }, { runner }), { text: 'ok' });
  assert.deepEqual(seen[0], { prompt: 'p', model: 'sonnet', tools: 'none', timeoutMs: 8 * MIN, claudeArgs: ['--disallowed-tools=Bash,Read,Write,Edit,NotebookEdit,Glob,Grep,WebFetch,WebSearch'] });
  seen[0].claudeArgs.push('--mutated');
  await runBackground('visualize', { prompt: 'p' }, { runner });
  assert.equal(seen[1].claudeArgs.length, 1, '交出去的是複本，改它不會動到 BG_JOBS');
  await runBackground('harvest', { prompt: 'p', cwd: '/tmp/x', session: 'sid-1', addDir: '/tmp/kb' }, { runner });
  assert.deepEqual(seen[2].claudeArgs, ['--resume', 'sid-1', '--fork-session', '--add-dir=/tmp/kb', '--allowed-tools=Read,Glob,Grep', '--disallowed-tools=Bash,Write,Edit,NotebookEdit,WebFetch,WebSearch']);
  assert.equal('session' in seen[2] || 'addDir' in seen[2], false, 'session／addDir 只用來組 claudeArgs');
  await runBackground('spec', { prompt: 'p', tools: 'readonly', timeoutMs: 4 * MIN }, { runner });
  assert.equal(seen[3].tools, 'readonly'); assert.equal(seen[3].timeoutMs, 4 * MIN);
  await assert.rejects(runBackground('nope', {}, { runner }), /不認得的背景工作：nope/);
});

test('claude runner（純文字）：result 當 text；is_error、沒有輸出各有可讀的錯誤', posix, async () => {
  process.env.CC_CLAUDE_BIN = fakeBin('ok', `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.stringify({type:'result',is_error:false,result:'回：'+s})+'\\n'));`);
  assert.deepEqual(await runBackground('title', { prompt: '題目' }), { text: '回：題目' });
  process.env.CC_CLAUDE_BIN = fakeBin('err', `process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({type:'result',is_error:true,result:'額度用完'})));`);
  await assert.rejects(runBackground('title', { prompt: 'x' }), /^Error: 額度用完$/);
  process.env.CC_CLAUDE_BIN = fakeBin('empty', `process.stdin.resume();process.stdin.on('end',()=>{process.stderr.write('壞掉了');process.exit(3);});`);
  await assert.rejects(runBackground('title', { prompt: 'x' }), /claude 無輸出 \(code=3\)：壞掉了/);
});

test('claude runner（結構化）：structured_output 當 data、帶 cost／turns／ms，進度逐行回報；ENOENT 改成安裝提示', posix, async () => {
  process.env.SP_CLAUDE_BIN = fakeBin('stream.cjs', `process.stdin.resume();process.stdin.on('end',()=>{const o=(x)=>process.stdout.write(JSON.stringify(x)+'\\n');
o({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{file_path:process.cwd()+'/a.md'}}]}});
o({type:'result',is_error:false,result:'',structured_output:{ok:1},total_cost_usd:0.5,usage:{input_tokens:3,cache_creation_input_tokens:4,cache_read_input_tokens:5,output_tokens:6},num_turns:2,duration_ms:9});});`);
  const ev = [];
  const r = await runBackground('spec', { prompt: 'p', schema: { type: 'object' }, cwd: fs.realpathSync(ROOT), onEvent: (e) => ev.push(e) });
  assert.deepEqual(r, { text: '', data: { ok: 1 }, cost: 0.5, tokens: { in: 12, out: 6 },
    usage: { input: 3, cacheRead: 5, cacheWrite: 4, output: 6 }, model: null, toolCalls: 1, turns: 2, ms: 9 });
  assert.deepEqual(ev, [{ kind: 'tool', text: '讀 a.md' }]);
  process.env.SP_CLAUDE_BIN = path.join(ROOT, 'missing', 'claude');
  await assert.rejects(runBackground('spec', { prompt: 'p', schema: {} }), /找不到 claude 指令，請先安裝 Claude Code/);
  delete process.env.SP_CLAUDE_BIN;
});

test('claude runner：逾時、取消都整組終止子行程（取消那段驗連孫行程），錯誤形狀與改動前相同', posix, async () => {
  process.env.FAKE_CLI_MODE = 'hang'; process.env.FAKE_CLI_CHILD = '1';
  process.env.CC_CLAUDE_BIN = HANG;
  let log = newLog();
  await assert.rejects(runBackground('title', { prompt: 'x', timeoutMs: 500 }), /^Error: 逾時$/);
  // 負載下假 claude 可能來不及寫下 pid 就被逾時收掉：不要求一定有紀錄，驗「有紀錄的都結束、沒有留下被追蹤的子行程」（至少一筆由下面取消那段驗）
  await until(() => readLog(log).every((x) => !alive(x.pid)) && cq.liveCount() === 0, 3000, '逾時後記下的行程全部結束');

  log = newLog();
  const ac = new AbortController();
  const p = runBackground('reorganize', { prompt: 'x', cwd: ROOT, signal: ac.signal });
  await until(() => readLog(log).length === 2, 3000, '假 claude 起來');
  ac.abort();
  await assert.rejects(p, (e) => e.code === 'ABORTED' && e.message === '已取消');
  await until(() => readLog(log).every((x) => !alive(x.pid)), 3000, '取消後整組結束');

  process.env.SP_CLAUDE_BIN = HANG;
  log = newLog();
  await assert.rejects(runBackground('grill', { prompt: 'x', schema: {}, timeoutMs: 500 }), /^Error: 逾時（0 分鐘）$/);
  await until(() => readLog(log).every((x) => !alive(x.pid)) && cq.liveCount() === 0, 3000, 'stream 版逾時後記下的行程全部結束');
  delete process.env.SP_CLAUDE_BIN; delete process.env.FAKE_CLI_CHILD;
  assert.equal(cq.liveCount(), 0, '沒有留下被追蹤的子行程');
});

test('claude runner：已取消的 signal 不 spawn', posix, async () => {
  const log = newLog();
  process.env.CC_CLAUDE_BIN = HANG;
  const ac = new AbortController(); ac.abort();
  await assert.rejects(runBackground('title', { prompt: 'x', signal: ac.signal }), (e) => e.code === 'ABORTED');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(readLog(log), []);
});

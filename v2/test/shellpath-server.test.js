// #97：第一次開分頁時補 PATH 不擋伺服器。真的 server＋假 PTY，login shell 人為延遲 2 秒（SHELL＝先 sleep 再 exec /bin/sh 的腳本），
// 拋棄式 HOME 的 ~/.profile 把一個只有假 claude 的資料夾加進 PATH（模擬 Finder 啟動：起始 PATH 只有系統目錄、沒設 CC_CLAUDE_BIN）。
// 補 PATH 的狀態是行程內共用的，所以獨立一個測試檔；CC_NO_SHELL_PATH 那一題另開子行程。
// #109：server 不再有「哪些路由會跑 claude」的清單，背景 claude -p 自己等 PATH——在 before() 裡 PATH 還在補時就觸發一個 AI 命名 job，第二題驗它跑的那支。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { WebSocket } from 'ws';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-shellpath-')));
const UH = path.join(ROOT, 'home');
const LOGIN_BIN = path.join(ROOT, 'loginbin');   // 只有 login shell 的 PATH 才有
const FAKE_CLAUDE = path.join(LOGIN_BIN, 'claude');
const MARKER = path.join(ROOT, 'shell-ran');
const RUNLOG = path.join(ROOT, 'claude-ran'); // 假 claude 被執行時記下 $0 與 $PATH
const SLOW_SH = path.join(ROOT, 'slow-sh');
const DELAY_S = 2;
fs.mkdirSync(UH, { recursive: true });
fs.mkdirSync(LOGIN_BIN, { recursive: true });
// 假 PTY 不會執行它；背景 claude -p（runClaude）會：記下自己是哪支、看到的 PATH，回一個 claude -p 的 JSON 結果
fs.writeFileSync(FAKE_CLAUDE, `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n%s\\n' "$0" "$PATH" >> "${RUNLOG}"\nprintf '{"type":"result","result":"假標題"}'\n`, { mode: 0o755 });
fs.writeFileSync(SLOW_SH, `#!/bin/sh\necho ran >> "${MARKER}"\nsleep ${DELAY_S}\nexec /bin/sh "$@"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(UH, '.profile'), `PATH="${LOGIN_BIN}:$PATH"; export PATH\n`);
const SYS_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
process.env.HOME = UH; process.env.USERPROFILE = UH;
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.PATH = `${path.dirname(process.execPath)}:${SYS_PATH}`; // node 自己要找得到（假 claude 不在這裡）
process.env.SHELL = SLOW_SH;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
delete process.env.CC_CLAUDE_BIN; delete process.env.CC_NO_SHELL_PATH; delete process.env.ENV; delete process.env.BASH_ENV;

const SID = '97979797-0000-4000-8000-000000000001';
const SID_JOB = '10910910-0000-4000-8000-000000000002'; // AI 命名 job 用的另一筆（命名會寫回存檔，不碰第一題那筆）
{ // 一筆可接續的對話：等 PATH 的期間兩個前端同時開它
  const dir = path.join(process.env.CC_HOME, 'projects', ROOT.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID, cwd: ROOT, timestamp: '2026-11-20T00:00:00Z', message: { role: 'user', content: '測試' } }) + '\n');
  fs.writeFileSync(path.join(dir, SID_JOB + '.jsonl'), JSON.stringify({ type: 'user', sessionId: SID_JOB, cwd: ROOT, timestamp: '2026-11-20T00:00:00Z', message: { role: 'user', content: '幫我命名這筆對話' } }) + '\n');
}
const skip = process.platform === 'win32' ? 'Windows 不補 PATH' : false;
let srv, port, claudeBin, shellPathSettled;
let jobAsk = null; // before() 裡觸發的 AI 命名：{ settledBefore, res, settledAfter }
const api = (method, url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'x-cc-token': srv.token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json());
const spawned = [];
const fakePty = (bin, args, opts) => { spawned.push(bin); return { cols: opts.cols, rows: opts.rows, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; };
const opened = new Set();
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  opened.add(ws);
  const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); for (const w of [...waiters]) if (w.fn(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
  return {
    ws, send: (m) => ws.send(JSON.stringify(m)),
    next: (fn, ms = 10000) => new Promise((resolve, reject) => { waiters.push({ fn, resolve }); setTimeout(() => reject(new Error('等不到訊息')), ms).unref(); }),
    ready: new Promise((r) => ws.once('open', r)),
  };
}

before(async () => {
  if (skip) return;
  ({ claudeBin } = await import('../core/agents/claude/launch.js'));
  ({ shellPathSettled } = await import('../core/shellpath.js'));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port;
  // PATH 還在補（login shell 慢 2 秒）時就觸發背景 claude -p：路由馬上回 jobId，不再在進路由前等 PATH
  const settledBefore = shellPathSettled();
  const res = await api('POST', `/api/conversations/${SID_JOB}/autotitle`);
  jobAsk = { settledBefore, res, settledAfter: shellPathSettled() };
});
after(async () => { for (const ws of opened) { try { ws.terminate(); } catch { /* */ } } await srv?.shutdown(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('login shell 慢 2 秒：第一次開分頁等 PATH 補好才 spawn，期間事件迴圈與另一條 WS 都不卡（> 100ms）', { skip }, async () => {
  const early = claudeBin(); // PATH 還沒補好：找到的不是 login shell PATH 上的那支，而且不能被快取
  assert.notEqual(early, FAKE_CLAUDE);
  const h = monitorEventLoopDelay({ resolution: 10 }); h.enable();
  const A = client(), B = client(), C = client(), D = client();
  await Promise.all([A.ready, B.ready, C.ready, D.ready]);
  const t0 = Date.now();
  A.send({ t: 'start', ref: 1, cwd: ROOT, cols: 80, rows: 24 });
  const startedP = A.next((m) => m.t === 'started' || m.t === 'error');
  // 同一筆對話在等 PATH 的期間被開兩次（兩個視窗、重連）：只能起一個
  const sameP = Promise.all([C, D].map((x) => x.next((m) => m.t === 'started' || m.t === 'error')));
  C.send({ t: 'start', ref: 2, sessionId: SID, cols: 80, rows: 24 });
  D.send({ t: 'start', ref: 3, sessionId: SID, cols: 80, rows: 24 });
  // 等的期間另一條 WS 一直來回：attach 不存在的終端，伺服器馬上回 gone
  let maxRtt = 0, rounds = 0, done = false;
  startedP.finally(() => { done = true; });
  while (!done) {
    const s = Date.now();
    const gone = B.next((m) => m.t === 'gone' && m.id === 'nope-' + rounds, 5000);
    B.send({ t: 'attach', id: 'nope-' + rounds });
    await gone;
    maxRtt = Math.max(maxRtt, Date.now() - s); rounds++;
    await new Promise((r) => setTimeout(r, 20));
  }
  const st = await startedP;
  h.disable();
  const waited = Date.now() - t0, maxLagMs = h.max / 1e6;
  assert.equal(st.t, 'started', JSON.stringify(st));
  assert.ok(fs.existsSync(MARKER), 'login shell 真的跑了');
  assert.ok(waited >= DELAY_S * 1000 - 300, `start 有等 PATH 補好（等了 ${waited}ms）`);
  const [sc, sd] = await sameP;
  assert.equal(sc.t, 'started', JSON.stringify(sc)); assert.equal(sd.t, 'started', JSON.stringify(sd));
  assert.equal(sc.term.id, sd.term.id, '同一筆對話接上同一個終端');
  assert.deepEqual(spawned, [FAKE_CLAUDE, FAKE_CLAUDE], '新對話一個＋那筆對話一個；spawn 的都是 login shell PATH 上的 claude（早先沒補好時的結果沒被快取）');
  assert.ok(rounds >= 10, `另一條 WS 來回了 ${rounds} 次`);
  assert.ok(maxRtt < 100, `另一條 WS 最慢一次來回 ${maxRtt}ms`);
  assert.ok(maxLagMs < 100, `事件迴圈最大延遲 ${maxLagMs.toFixed(1)}ms`);
  assert.equal(claudeBin(), FAKE_CLAUDE);
  assert.equal(fs.readFileSync(MARKER, 'utf8').trim().split('\n').length, 1, 'login shell 只跑一次');
  console.log(`# waited=${waited}ms rounds=${rounds} maxRtt=${maxRtt}ms maxLag=${maxLagMs.toFixed(1)}ms`);
});

test('#109：PATH 還在補時觸發的背景 claude -p（AI 命名）自己等 PATH，跑的是 login shell PATH 上的 claude', { skip }, async () => {
  assert.equal(jobAsk.settledBefore, false, '觸發時 PATH 還沒補好');
  assert.equal(jobAsk.res.ok, true, JSON.stringify(jobAsk.res));
  assert.equal(jobAsk.settledAfter, false, '路由回 jobId 時 PATH 還沒補好（沒有在進路由前先等）');
  const id = jobAsk.res.job.id;
  let job;
  for (const until = Date.now() + 15000; Date.now() < until;) {
    job = (await api('GET', '/api/jobs')).jobs.find((j) => j.id === id);
    if (job && job.status !== 'running') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(job?.status, 'done', JSON.stringify(job));
  assert.equal(job.result.title, '假標題');
  const [bin, seenPath] = fs.readFileSync(RUNLOG, 'utf8').trim().split('\n');
  assert.equal(bin, FAKE_CLAUDE, 'spawn 的是 login shell PATH 上的那支');
  assert.ok(seenPath.split(':').includes(LOGIN_BIN), `子行程的 PATH 也是補好之後的：${seenPath}`);
});

test('CC_NO_SHELL_PATH=1：完全不跑 login shell（子行程驗）', { skip }, () => {
  const marker = path.join(ROOT, 'no-shell-ran');
  const sh = path.join(ROOT, 'mark-sh');
  fs.writeFileSync(sh, `#!/bin/sh\necho ran >> "${marker}"\nexec /bin/sh "$@"\n`, { mode: 0o755 });
  const mod = new URL('../core/shellpath.js', import.meta.url).href;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(mod)}); await m.ensureShellPath(); process.stdout.write(String(m.shellPathSettled()) + ' ' + process.env.PATH);`],
    { env: { ...process.env, SHELL: sh, CC_NO_SHELL_PATH: '1', PATH: SYS_PATH }, encoding: 'utf8' });
  assert.equal(fs.existsSync(marker), false);
  assert.ok(out.startsWith('true ' + SYS_PATH + ':' + path.join(UH, '.local', 'bin')), out);
});

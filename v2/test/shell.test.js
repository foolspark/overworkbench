// 乾淨的 Terminal 分頁（docs/AI/terminal.md）：要 spawn 什麼、TermManager.startShell、WS start { kind:'shell' }
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-shell-'));
process.env.CC_HOME = HOME;
process.env.CC_CLAUDE_BIN = path.join(HOME, 'bin', 'claude');
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';

const { shellLaunch } = await import('../core/shell.js');
const { TermManager, termInfo } = await import('../core/pty.js');

test('shellLaunch：macOS／Linux 用 $SHELL 的 login shell，沒有就退回系統預設；Windows 用 PowerShell', () => {
  assert.deepEqual([shellLaunch({ platform: 'darwin', env: { SHELL: '/opt/homebrew/bin/fish' } })].map((r) => [r.bin, r.args]), [['/opt/homebrew/bin/fish', ['-l']]]);
  assert.equal(shellLaunch({ platform: 'darwin', env: {} }).bin, '/bin/zsh');
  assert.equal(shellLaunch({ platform: 'linux', env: {} }).bin, '/bin/bash');
  assert.equal(shellLaunch({ platform: 'linux', env: { SHELL: 'zsh' } }).bin, '/bin/bash', '不是絕對路徑的 SHELL 不採用');
  const w = shellLaunch({ platform: 'win32', env: { SHELL: '/usr/bin/bash' } });
  assert.deepEqual([w.bin, w.args], ['powershell.exe', ['-NoLogo']]);
});

test('shellLaunch：去掉上層 claude session 的身分變數（在 Terminal 裡跑 claude 才會寫 jsonl），其他照留', () => {
  const { env } = shellLaunch({ platform: 'darwin', env: { SHELL: '/bin/zsh', PATH: '/usr/bin', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', FOO: 'bar' } });
  assert.equal(env.PATH, '/usr/bin'); assert.equal(env.FOO, 'bar');
  assert.equal(env.CLAUDECODE, undefined); assert.equal(env.CLAUDE_CODE_CHILD_SESSION, undefined);
  assert.equal(env.TERM, 'xterm-256color');
});

test('startShell：不綁 agent 與存檔、termInfo 帶 kind:shell；不存在的 cwd 退回家目錄；不追行（/clear 不觸發重綁）', () => {
  const calls = []; const events = [];
  const exits = [];
  const fake = (bin, args, opts) => { calls.push({ bin, args, opts }); return { onData() {}, onExit(cb) { exits.push(cb); }, write() {}, resize() {}, kill() {} }; };
  const tm = new TermManager({ spawnFn: fake, onEvent: (t, ev) => events.push(ev) });
  const t = tm.startShell({ cwd: HOME, cols: 90, rows: 20 }, () => ({ bin: '/bin/zsh', args: ['-l'], env: { A: '1' } }));
  assert.deepEqual([calls[0].bin, calls[0].args, calls[0].opts.cwd, calls[0].opts.cols, calls[0].opts.env], ['/bin/zsh', ['-l'], HOME, 90, { A: '1' }]);
  const info = termInfo(t);
  assert.equal(info.kind, 'shell'); assert.equal(info.sessionId, null); assert.equal(info.agent, null); assert.equal(info.tui, null); assert.equal(info.title, 'Terminal');
  assert.equal(tm.bySession(null), null);
  tm.write(t.id, '/clear\r');
  assert.equal(t.clearedFrom, null); assert.equal(t.lineBuf, '', '沒有追行');
  const gone = tm.startShell({ cwd: path.join(HOME, 'nope') }, () => ({ bin: 'sh', args: [], env: {} }));
  assert.equal(gone.cwd, os.homedir());
  assert.match(gone.screen.snapshot(), /工作目錄不存在/);
  exits[0]({ exitCode: 3 });
  assert.equal(t.alive, false); assert.deepEqual(events.at(-1), { t: 'exit', code: 3 });
  tm.killAll();
});

test('一般 agent 終端的 termInfo 不多出 kind 欄位', () => {
  const tm = new TermManager({ spawnFn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  const t = tm.start({ cwd: HOME });
  assert.equal(Object.hasOwn(termInfo(t), 'kind'), false);
  tm.killAll();
});

test('termInfo 的 pid 只有 Terminal 帶（資訊欄的 PID 分類）；agent 終端就算 PTY 有 pid 也不帶，欄位清單不變', () => {
  let n = 5000;
  const tm = new TermManager({ spawnFn: () => ({ pid: ++n, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  const sh = tm.startShell({ cwd: HOME }, () => ({ bin: 'sh', args: [], env: {} }));
  assert.equal(termInfo(sh).pid, 5001);
  const ag = tm.start({ cwd: HOME });
  assert.equal(ag.pid, 5002, 'agent 終端照舊記 pid（即時狀態用）');
  assert.equal(Object.hasOwn(termInfo(ag), 'pid'), false);
  assert.deepEqual(Object.keys(termInfo(ag)), ['id', 'sessionId', 'cwd', 'title', 'model', 'startedAt', 'alive', 'exitCode', 'agent', 'tui']);
  for (const pid of [undefined, 0, -3, 1.5]) { // 沒有 pid 或不合法：不帶
    const x = new TermManager({ spawnFn: () => ({ pid, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) }).startShell({ cwd: HOME }, () => ({ bin: 'sh', args: [], env: {} }));
    assert.equal(Object.hasOwn(termInfo(x), 'pid'), false, `pid=${pid}`);
  }
  tm.killAll();
});

test('動作「開 Terminal」：App 型動作，任何 agent（含沒有 TuiProfile 的 Terminal 分頁）都看得到，不解析成要送進 PTY 的文字', async () => {
  const { resolveAction, actionsFor } = await import('../web/js/tui-map.js');
  const { APP_ACTIONS } = await import('../core/actions.js');
  const a = APP_ACTIONS.find((x) => x.id === 'b-terminal');
  assert.equal(a.app, 'terminal'); assert.equal(a.text, undefined);
  assert.deepEqual(resolveAction(a, null), { app: 'terminal' });
  assert.deepEqual(actionsFor([a], null).map((x) => x.id), ['b-terminal']);
  // Terminal 分頁只給 App 型動作（文字動作會被打進 shell）：palette.js 的 visibleActions／runAction 用 shellActions
  const { shellActions } = await import('../web/js/tui-map.js');
  assert.deepEqual(shellActions([a, { id: 'x', text: 'hi' }, { id: 'k', key: 'cycleMode' }]).map((x) => x.id), ['b-terminal']);
});

test('applyNewPins：已存過釘選的 agent 補在最後、每個 id 只補一次；拿掉之後不再補回', async () => {
  const { applyNewPins } = await import('../core/migrate.js');
  const s = { pinsByAgent: { claude: ['b-mode', 'b-clear'], codex: ['x-mode', 'b-terminal'] }, pinsAdded: [] };
  assert.equal(applyNewPins(s, ['b-terminal']), true);
  assert.deepEqual(s.pinsByAgent, { claude: ['b-mode', 'b-clear', 'b-terminal'], codex: ['x-mode', 'b-terminal'] }, '已經有的不重複');
  assert.deepEqual(s.pinsAdded, ['b-terminal']);
  s.pinsByAgent.claude = ['b-mode']; // 使用者自己拿掉
  assert.equal(applyNewPins(s, ['b-terminal']), false);
  assert.deepEqual(s.pinsByAgent.claude, ['b-mode']);
  const fresh = { pinsByAgent: {}, pinsAdded: [] }; // 沒存過釘選：用 defaultPins，這裡只記旗標
  applyNewPins(fresh, ['b-terminal']);
  assert.deepEqual(fresh, { pinsByAgent: {}, pinsAdded: ['b-terminal'] });
});

test('applyNewPins：釘選已滿（30 個）的 agent 不補也不記旗標，騰出位置後下次再補', async () => {
  const { applyNewPins } = await import('../core/migrate.js');
  const full = Array.from({ length: 30 }, (_, i) => `a${i}`);
  const s = { pinsByAgent: { claude: [...full], codex: ['x-mode'] }, pinsAdded: ['b-terminal'] };
  applyNewPins(s, ['b-terminal', 'b-relay']);
  assert.deepEqual(s.pinsByAgent.claude, full, '滿了不擠進第 31 個（存檔正規化會截掉）');
  assert.deepEqual(s.pinsByAgent.codex, ['x-mode', 'b-relay']);
  assert.deepEqual(s.pinsAdded, ['b-terminal'], '有 agent 沒補進去就不記已補');
  s.pinsByAgent.claude.pop();
  assert.equal(applyNewPins(s, ['b-terminal', 'b-relay']), true);
  assert.equal(s.pinsByAgent.claude.at(-1), 'b-relay');
  assert.deepEqual(s.pinsByAgent.codex, ['x-mode', 'b-relay'], '已經補過的不重複');
  assert.deepEqual(s.pinsAdded, ['b-terminal', 'b-relay']);
});

// ── 伺服器：WS start { kind:'shell' } ──
let srv, port;
const spawned = [];
let nextPid = 81000;
const fakePty = (bin, args, opts) => { const p = { pid: ++nextPid, bin, args, opts, onData() {}, onExit(fn) { p.exit = fn; }, write() {}, resize() {}, kill() {} }; spawned.push(p); return p; };
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: fakePty });
  port = new URL(srv.url).port;
});
after(async () => { await srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`);
  const got = [];
  ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
  const until = (fn, ms = 2000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => { const m = got.find(fn); if (m) return resolve(m); if (Date.now() - t0 > ms) return reject(new Error('等不到訊息：' + JSON.stringify(got.slice(-4)))); setTimeout(tick, 10); };
    tick();
  });
  return { ws, got, until, send: (m) => ws.send(JSON.stringify(m)), ready: new Promise((r) => ws.once('open', r)) };
}

test('WS start kind:shell：開 shell 而不是 agent，每次都開新的，cwd 照給的', async () => {
  const c = client(); await c.ready;
  const dir = fs.mkdtempSync(path.join(HOME, 'proj-'));
  c.send({ t: 'start', ref: 1, kind: 'shell', cwd: dir, cols: 80, rows: 24 });
  const a = await c.until((m) => m.t === 'started' && m.ref === 1);
  assert.equal(a.term.kind, 'shell'); assert.equal(a.term.cwd, dir); assert.equal(a.term.agent, null);
  assert.equal(spawned.at(-1).bin, shellLaunch().bin, 'spawn 的是 shell，不是 claude');
  assert.equal(spawned.at(-1).opts.cwd, dir);
  c.send({ t: 'start', ref: 2, kind: 'shell', cwd: 'home', cols: 80, rows: 24 });
  const b = await c.until((m) => m.t === 'started' && m.ref === 2);
  assert.notEqual(b.term.id, a.term.id, '不會接回同一個');
  assert.equal(b.term.cwd, os.homedir());
  c.send({ t: 'in', id: a.term.id, d: 'ls\r' }); // 輸入照常進 PTY
  c.ws.close();
});

test('WS：Terminal 的 termInfo 帶 PTY 的 pid（started、hello）；結束後廣播的 term 是 alive:false（前端據此不畫 PID）', async () => {
  const c = client(); await c.ready;
  c.send({ t: 'start', ref: 3, kind: 'shell', cwd: 'home', cols: 80, rows: 24 });
  const a = await c.until((m) => m.t === 'started' && m.ref === 3);
  const p = spawned.at(-1);
  assert.equal(a.term.pid, p.pid);
  const d = client(); await d.ready;
  const hello = await d.until((m) => m.t === 'hello');
  assert.equal(hello.terms.find((x) => x.id === a.term.id).pid, p.pid, '重連靠 hello 帶回');
  p.exit({ exitCode: 0 });
  const t = await c.until((m) => m.t === 'term' && m.term.id === a.term.id && m.term.alive === false);
  assert.equal(t.term.kind, 'shell');
  c.ws.close(); d.ws.close();
});

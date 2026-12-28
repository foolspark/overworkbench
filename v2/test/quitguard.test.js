// 關閉 App 前確認（#68）：決策純邏輯、TermManager.busy()、設定預設值、electron/main.js 的接線守門；
// 結束時等 PTY 結束（#69）：TermManager.killAllAndWait() 與 shutdown({ waitPty }) 的接線
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CC_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-quit-'));
// TermManager 開的 claude 會掛 statusline relay（讀 ~/.claude/settings.json）：家目錄指到拋棄式目錄
process.env.HOME = process.env.USERPROFILE = process.env.CC_HOME; delete process.env.CLAUDE_CONFIG_DIR;
const { shouldConfirmQuit, relaunchRunning, pidAlive, quitDialog, BUSY_WITHIN_MS } = await import('../core/quitguard.js');
const { TermManager } = await import('../core/pty.js');
const { normalizeSettings } = await import('../core/settings.js');

const busy1 = [{ id: 't1', sessionId: 's1', title: '修 bug', cwd: '/x/proj' }];

test('shouldConfirmQuit：只有進行中才問；不再提醒、relaunch、自檢都不問', () => {
  assert.equal(shouldConfirmQuit({ busy: busy1, settings: { confirmQuitBusy: true } }), true);
  assert.equal(shouldConfirmQuit({ busy: busy1, settings: {} }), true, '沒設過＝預設要問');
  assert.equal(shouldConfirmQuit({ busy: busy1 }), true, '設定還沒載入也寧可問');
  assert.equal(shouldConfirmQuit({ busy: [], settings: { confirmQuitBusy: true } }), false, '沒有進行中的（含只有閒置終端）不問');
  assert.equal(shouldConfirmQuit({ busy: busy1, settings: { confirmQuitBusy: false } }), false, '勾過不再提醒');
  assert.equal(shouldConfirmQuit({ busy: busy1, settings: {}, relaunchLock: true }), false, 'relaunch 進行中');
  assert.equal(shouldConfirmQuit({ busy: busy1, settings: {}, bootTest: true }), false, 'CC_BOOT_TEST');
  assert.equal(shouldConfirmQuit(), false);
});

test('relaunchRunning：鎖檔的 pid 活著才算；沒檔、內容壞、pid 死了都不算', () => {
  const alive = new Set([4242]);
  const deps = (txt) => ({ read: () => { if (txt == null) throw Object.assign(new Error('x'), { code: 'ENOENT' }); return txt; }, alive: (p) => alive.has(p) });
  assert.equal(relaunchRunning('/l', deps('4242\n')), true);
  assert.equal(relaunchRunning('/l', deps('9999')), false, 'pid 已死（殘留的鎖）');
  assert.equal(relaunchRunning('/l', deps(null)), false, '沒有鎖檔');
  assert.equal(relaunchRunning('/l', deps('abc')), false);
  assert.equal(relaunchRunning('/l', deps('0')), false);
  assert.equal(relaunchRunning('/l', { read: () => '1', alive: () => { throw new Error('boom'); } }), false);
  // 真的檔與真的 pid
  const f = path.join(process.env.CC_HOME, 'relaunch.lock');
  fs.writeFileSync(f, String(process.pid)); assert.equal(relaunchRunning(f), true);
  assert.equal(pidAlive(process.pid), true);
});

test('quitDialog：列出對話、兩個按鈕（取消是預設）、不再提醒勾選；macOS 關最後一個視窗不說中斷', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: 't' + i, title: i === 0 ? '' : '對話' + i, cwd: '/a/b/專案X' }));
  const q = quitDialog(many, { kind: 'quit' });
  assert.deepEqual([q.defaultId, q.cancelId, q.buttons.length], [1, 1, 2]);
  assert.equal(q.checkboxLabel, '不再提醒');
  assert.match(q.message, /10 個對話/);
  assert.match(q.detail, /・專案X/, '沒標題退回資料夾名');
  assert.match(q.detail, /另外 2 個/);
  assert.match(q.detail, /中斷/);
  const c = quitDialog(busy1, { kind: 'close-last' });
  assert.match(c.detail, /・修 bug/);
  assert.match(c.detail, /繼續執行/);
  assert.doesNotMatch(c.message, /中斷/);
  assert.match(c.buttons[0], /視窗/);
});

test('TermManager.busy()：最近有 PTY 輸出且還活著才算；[cc] 提示不算', () => {
  const ptys = [];
  const fake = () => { const p = { data: null, exit: null, onData(f) { p.data = f; }, onExit(f) { p.exit = f; }, write() {}, resize() {}, kill() {} }; ptys.push(p); return p; };
  const tm = new TermManager({ spawnFn: fake });
  const a = tm.start({ cwd: path.join(process.env.CC_HOME, '不存在') }); // 會印 [cc] 提示（經 _out）
  const b = tm.start({ cwd: process.env.CC_HOME, title: 'B' });
  assert.deepEqual(tm.busy(), [], '剛開、還沒有 claude 輸出（[cc] 提示不算）');
  ptys[1].data('spinner');
  const now = Date.now();
  const got = tm.busy({ now });
  assert.deepEqual(got.map((t) => t.id), [b.id]);
  assert.equal(got[0].sessionId, b.sessionId); assert.equal(got[0].title, 'B'); assert.ok(got[0].lastOutAt);
  assert.deepEqual(tm.busy({ now: now + BUSY_WITHIN_MS + 1 }), [], '停下超過 within＝閒置');
  assert.equal(tm.busy({ within: 10000, now: now + 5000 }).length, 1);
  ptys[1].exit({ exitCode: 0 });
  assert.deepEqual(tm.busy({ now }), [], '已結束的不算');
  ptys[0].data('x'); assert.deepEqual(tm.busy().map((t) => t.id), [a.id]);
  tm.killAll(); assert.deepEqual(tm.busy(), []);
});

test('設定 confirmQuitBusy：預設開、只收布林', () => {
  assert.equal(normalizeSettings({}).confirmQuitBusy, true);
  assert.equal(normalizeSettings({ confirmQuitBusy: false }).confirmQuitBusy, false);
  assert.equal(normalizeSettings({ confirmQuitBusy: 'no' }).confirmQuitBusy, true);
});

test('接線守門：main.js 的 before-quit／close 照規則接上，設定頁有開關', () => {
  const main = fs.readFileSync(new URL('../../electron/main.js', import.meta.url), 'utf8');
  const bq = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf('function finishQuit'));
  assert.ok(bq.indexOf('e.preventDefault()') < bq.indexOf('if (asking) return'), '對話框開著時再 ⌘Q 也要先擋下');
  assert.match(bq, /if \(!busy\.length\) return finishQuit\(\)/, '沒有要問的照原本流程');
  const close = main.slice(main.indexOf("win.on('close'"), main.indexOf("win.on('closed'"));
  assert.match(close, /wins\.size > 1/, '只有最後一個視窗才問');
  assert.ok(close.indexOf('if (!busy.length) return;') < close.lastIndexOf('e.preventDefault()'), '沒有要問的不碰 close 事件');
  assert.match(close, /if \(!isMac\) \{ quitOk = true; app\.quit\(\); return; \}/, 'macOS 關最後一個視窗的確認不帶到之後的 ⌘Q');
  assert.match(main, /quitBootSkip = !!process\.env\.CC_BOOT_TEST/);
  const ui = fs.readFileSync(new URL('../web/js/ui/settings.js', import.meta.url), 'utf8');
  assert.match(ui, /save\(\{ confirmQuitBusy: v \}\)/);
  const srv = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(srv, /busyTerms, titled[,}\s]/);
  assert.match(srv, /const killTerm = \(id\) => \{ terms\.kill\(id\); broadcast\(\{ t: 'term-closed', id \}\); \};/, '關額外視窗結束分頁與 WS kill 同一條路（#135）');
  assert.match(close, /if \(wins\.size > 1\) \{ if \(ctx\.extra\) closeExtra\(ctx, e\); return; \}/, '還有別的視窗：只處理額外視窗');
});

// 結束 App 時等 PTY 真的結束（#69）：node-pty 的 native exit 回呼若在 Electron 收掉 Node 環境後才進來會丟 Napi::Error → SIGABRT
const fakePtys = () => {
  const ptys = [];
  const spawnFn = () => {
    const p = { kills: [], exitFn: null, onData() {}, onExit(f) { p.exitFn = f; }, write() {}, resize() {}, kill(sig) { p.kills.push(sig || 'SIGHUP'); }, exit(code = 0) { p.exitFn({ exitCode: code }); } };
    ptys.push(p); return p;
  };
  return { ptys, spawnFn };
};

test('killAllAndWait：kill 之後等每個 PTY 的 onExit 才 resolve', async () => {
  const { ptys, spawnFn } = fakePtys();
  const tm = new TermManager({ spawnFn });
  tm.start({ cwd: process.env.CC_HOME }); tm.start({ cwd: process.env.CC_HOME });
  let done = null;
  const p = tm.killAllAndWait({ timeout: 5000, forceTimeout: 5000 }).then((r) => { done = r; });
  assert.equal(tm.list().length, 0, '終端立刻從清單移除（與 killAll 相同）');
  assert.deepEqual(ptys.map((x) => x.kills), [['SIGHUP'], ['SIGHUP']]);
  await new Promise((r) => setTimeout(r, 20)); assert.equal(done, null, '還有 PTY 沒結束就不 resolve');
  ptys[0].exit(); await new Promise((r) => setTimeout(r, 20)); assert.equal(done, null);
  ptys[1].exit(); await p;
  assert.deepEqual(done, { pending: 0 });
});

test('killAllAndWait：逾時沒結束的升級 SIGKILL，再逾時也一定 resolve（不卡住結束）', async () => {
  const { ptys, spawnFn } = fakePtys();
  const tm = new TermManager({ spawnFn });
  tm.start({ cwd: process.env.CC_HOME }); tm.start({ cwd: process.env.CC_HOME });
  ptys[0].kill = (sig) => { ptys[0].kills.push(sig || 'SIGHUP'); setTimeout(() => ptys[0].exit(), 1); }; // 照常結束
  // ptys[1] 不理 SIGHUP、也不理 SIGKILL
  const t0 = Date.now();
  const r = await tm.killAllAndWait({ timeout: 50, forceTimeout: 50 });
  assert.deepEqual(r, { pending: 1 });
  assert.ok(Date.now() - t0 < 1000, '有上限時間');
  assert.deepEqual(ptys[0].kills, ['SIGHUP'], '已結束的不再補 SIGKILL');
  // Windows 不支援 signal，pty.js 刻意不補 SIGKILL
  assert.deepEqual(ptys[1].kills, process.platform === 'win32' ? ['SIGHUP'] : ['SIGHUP', 'SIGKILL']);
});

test('killAllAndWait：SIGKILL 拋錯（Windows 不支援 signal）也照樣收尾；沒有終端時立刻 resolve', async () => {
  const { ptys, spawnFn } = fakePtys();
  const tm = new TermManager({ spawnFn });
  assert.deepEqual(await tm.killAllAndWait({ timeout: 10, forceTimeout: 10 }), { pending: 0 });
  tm.start({ cwd: process.env.CC_HOME });
  ptys[0].kill = (sig) => { if (sig) throw new Error('Signals not supported on windows.'); };
  assert.deepEqual(await tm.killAllAndWait({ timeout: 10, forceTimeout: 10 }), { pending: 1 });
  // 已經結束的終端（alive=false）不用等
  tm.start({ cwd: process.env.CC_HOME }); ptys[1].exit();
  assert.deepEqual(await tm.killAllAndWait({ timeout: 5000, forceTimeout: 5000 }), { pending: 0 });
});

test('接線守門（#69）：Electron 結束時 shutdown 要等 PTY；cc web 照舊', () => {
  const main = fs.readFileSync(new URL('../../electron/main.js', import.meta.url), 'utf8');
  const fq = main.slice(main.indexOf('function finishQuit'), main.indexOf("app.on('window-all-closed'"));
  assert.match(fq, /Promise\.race\(\[Promise\.allSettled\(\[server\.shutdown\(\{ waitPty: true \}\)\]\), new Promise\(\(r\) => setTimeout\(r, 12000\)\)\]\)/, '等 PTY，且既有的 12 秒上限還在');
  const cli = fs.readFileSync(new URL('../../bin/cc.js', import.meta.url), 'utf8');
  assert.doesNotMatch(cli, /waitPty/);
  const srv = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(srv, /waitPty \? terms\.killAllAndWait\(\) : terms\.killAll\(\)/);
  // T-035 R9：主機模式 release 只放手；exit 掛鉤在主機模式不送任何東西
  assert.match(srv, /release && hostClient \? /);
  assert.match(srv, /process\.once\('exit', \(\) => \{ if \(!hostClient\) terms\.killAll\(\); \}\)/);
});

// 關掉額外視窗（#135 的 review）：沒有對話紀錄的分頁（Terminal、還沒綁定的 codex）關了就找不回來，跟著視窗結束；還在執行的先問
test('bareTerms：只挑這個視窗的、沒有對話 id 的終端，分成還在執行與已結束；有對話 id 的不碰', async () => {
  const { bareTerms } = await import('../core/quitguard.js');
  const terms = [
    { id: 'a', sessionId: null, alive: true, kind: 'shell', cwd: '/w/p' },
    { id: 'b', sessionId: 's1', alive: true },
    { id: 'c', sessionId: null, alive: false, kind: 'shell' },
    { id: 'd', sessionId: null, alive: true, agent: 'codex' }, // 別的視窗的
  ];
  const r = bareTerms(['a', 'b', 'c', 'x'], terms);
  assert.deepEqual(r.alive.map((t) => t.id), ['a']);
  assert.deepEqual(r.dead.map((t) => t.id), ['c']);
  assert.deepEqual(bareTerms([], terms), { alive: [], dead: [] });
  assert.deepEqual(bareTerms(null, terms), { alive: [], dead: [] });
});

test('closeWindowDialog：說明會結束哪些分頁、取消是預設、沒有「不再提醒」', async () => {
  const { closeWindowDialog } = await import('../core/quitguard.js');
  const d = closeWindowDialog([{ id: 'a', kind: 'shell', title: 'Terminal', cwd: '/w/proj' }, { id: 'b', agent: 'codex', title: '新對話', cwd: '/w/q' }]);
  assert.deepEqual(d.buttons, ['關閉並結束', '取消']);
  assert.equal(d.defaultId, 1); assert.equal(d.cancelId, 1);
  assert.match(d.message, /2 個/);
  assert.match(d.detail, /Terminal · proj/); assert.match(d.detail, /新對話/);
  assert.equal('checkboxLabel' in d, false);
});

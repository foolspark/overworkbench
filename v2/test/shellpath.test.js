// #97：補 GUI app 的 PATH 改成非同步（core/shellpath.js 的 createShellPath）。
// 單元：注入假的 login shell 執行器，驗合併順序、逾時上限、CC_NO_SHELL_PATH、只跑一次。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createShellPath } from '../core/shellpath.js';

const H = '/home/user';
const FIXED = [path.join(H, '.local', 'bin'), path.join(H, '.claude', 'local'), path.join(H, '.bun', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
const BASE = '/usr/bin:/bin:/usr/sbin:/sbin';
const mk = (o = {}) => {
  const env = { PATH: BASE, SHELL: '/bin/zsh', ...(o.env || {}) };
  const calls = [];
  const logs = [];
  const sp = createShellPath({ env, platform: 'darwin', homedir: () => H, log: (m) => logs.push(m), timeoutMs: o.timeoutMs ?? 5000,
    run: o.run || ((sh, args) => { calls.push([sh, args]); return Promise.resolve(o.out ?? ''); }) });
  return { env, calls, logs, sp };
};

test('login shell 的 PATH 接在原 PATH 後、固定清單最後，順序與舊的同步版相同', async () => {
  const { env, sp, calls } = mk({ out: 'rc 印的雜訊\n__CCPATH__/nvm/bin:/opt/homebrew/bin:/usr/bin__CCPATH__' });
  await sp.ensure();
  assert.equal(env.PATH, [BASE, '/nvm/bin', '/opt/homebrew/bin', ...FIXED.filter((d) => d !== '/opt/homebrew/bin')].join(':'));
  assert.deepEqual(calls, [['/bin/zsh', ['-ilc', 'printf "__CCPATH__%s__CCPATH__" "$PATH"']]]);
  assert.equal(sp.settled(), true);
});

test('還沒回來時已先補固定清單（不擋呼叫端），回來後重排成正確順序', async () => {
  let done;
  const { env, sp } = mk({ run: () => new Promise((r) => { done = r; }) });
  const p = sp.ensure();
  assert.equal(sp.settled(), false);
  assert.equal(env.PATH, [BASE, ...FIXED].join(':'));
  done('__CCPATH__/nvm/bin:/opt/homebrew/bin__CCPATH__');
  await p;
  assert.equal(env.PATH, [BASE, '/nvm/bin', '/opt/homebrew/bin', ...FIXED.filter((d) => d !== '/opt/homebrew/bin')].join(':'));
});

test('只跑一次：重複呼叫拿同一個 promise', async () => {
  const { sp, calls } = mk({ out: '' });
  const a = sp.ensure(), b = sp.ensure();
  assert.equal(a, b);
  await a; await sp.ensure();
  assert.equal(calls.length, 1);
});

test('CC_NO_SHELL_PATH=1：不跑 login shell，只補固定清單，立即完成', async () => {
  const { env, sp, calls } = mk({ env: { CC_NO_SHELL_PATH: '1' } });
  const p = sp.ensure();
  assert.equal(sp.settled(), true);
  await p;
  assert.equal(calls.length, 0);
  assert.equal(env.PATH, [BASE, ...FIXED].join(':'));
});

test('login shell 卡住：等到上限就用現有 PATH 繼續並記 log；之後才回來照樣補上（順序同正常情況）', async () => {
  let done;
  const { env, sp, logs } = mk({ timeoutMs: 30, run: () => new Promise((r) => { done = r; }) });
  const t0 = Date.now();
  await sp.ensure();
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(sp.settled(), false, '放棄等待不算定案：同步呼叫端還不能快取');
  assert.equal(env.PATH, [BASE, ...FIXED].join(':'));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /逾時/);
  done('__CCPATH__/nvm/bin__CCPATH__');
  await new Promise((r) => setImmediate(r));
  assert.equal(env.PATH, [BASE, '/nvm/bin', ...FIXED].join(':'));
  assert.equal(sp.settled(), true);
});

test('login shell 失敗（例外、沒有標記）：只補固定清單，不拋錯，算定案', async () => {
  const { env, sp } = mk({ run: () => Promise.reject(new Error('ENOENT')) });
  await sp.ensure();
  assert.equal(env.PATH, [BASE, ...FIXED].join(':'));
  assert.equal(sp.settled(), true);
});

test('Windows：什麼都不做', async () => {
  const env = { PATH: 'C:\\x' };
  let ran = false;
  const sp = createShellPath({ env, platform: 'win32', homedir: () => H, run: () => { ran = true; return Promise.resolve(''); } });
  await sp.ensure();
  assert.equal(sp.settled(), true);
  assert.equal(env.PATH, 'C:\\x');
  assert.equal(ran, false);
});

// ── 預設執行器（真的行程）──
const unix = process.platform === 'win32' ? 'Windows 不補 PATH' : false;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const tmpScript = async (body) => {
  const fs = await import('node:fs'), os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-shellpath-run-'));
  const f = path.join(dir, 'sh');
  fs.writeFileSync(f, `#!/bin/sh\n${body.replaceAll('$DIR', dir)}\n`, { mode: 0o755 });
  return { f, dir, read: (n) => { try { return fs.readFileSync(path.join(dir, n), 'utf8').trim(); } catch { return ''; } }, rm: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
const waitFor = async (fn, ms = 3000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 20)); } return true; };

test('login shell 忽略 SIGTERM、rc 的子行程佔著 stdout：上限到了整組收掉、不留行程', { skip: unix }, async () => {
  const s = await tmpScript("trap '' TERM\nsleep 30 &\necho $! > $DIR/child\nsleep 30");
  const env = { PATH: BASE, SHELL: s.f };
  const sp = createShellPath({ env, platform: process.platform, homedir: () => H, timeoutMs: 100, killMs: 1500, log: () => {} });
  await sp.ensure();
  assert.equal(sp.settled(), false);
  assert.ok(await waitFor(() => sp.settled(), 8000), 'killMs 後定案');
  const pid = Number(s.read('child'));
  assert.ok(pid > 0);
  assert.ok(await waitFor(() => !alive(pid), 5000), '子行程也被收掉');
  assert.equal(env.PATH, [BASE, ...FIXED].join(':'));
  s.rm();
});

test('shell 印完就結束、背景子行程留著 stdout：不等子行程，照樣補上 PATH', { skip: unix }, async () => {
  const s = await tmpScript("printf '__CCPATH__/from/login__CCPATH__'\nsleep 30 &\necho $! > $DIR/child");
  const env = { PATH: BASE, SHELL: s.f };
  const sp = createShellPath({ env, platform: process.platform, homedir: () => H, log: () => {} });
  const t0 = Date.now();
  await sp.ensure();
  assert.ok(Date.now() - t0 < 2000, `等了 ${Date.now() - t0}ms`);
  assert.equal(sp.settled(), true);
  assert.equal(env.PATH, [BASE, '/from/login', ...FIXED].join(':'));
  const pid = Number(s.read('child'));
  if (pid > 0) try { process.kill(pid, 'SIGKILL'); } catch { /* */ }
  s.rm();
});

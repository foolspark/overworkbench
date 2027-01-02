// T-035 S17：主機接進 start()。拋棄式 CC_HOME、假 PTY（CC_PTYHOST_PTY_MODULE）；CC_PTY_HOST=1 的案例一定在 finally 收掉主機。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-ptywire-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_PTYHOST_PTY_MODULE = fileURLToPath(new URL('./ptyhost-fake-pty.mjs', import.meta.url));
const { start } = await import('../server/index.js');
const { resolvePtyMode, startPtyHost } = await import('../ptyhost/client.js');
const { PTYHOST_DIR } = await import('../core/paths.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
const jsons = () => { try { return fs.readdirSync(PTYHOST_DIR).filter((f) => f.endsWith('.json')); } catch { return []; } };
const KEYS = ['migrate', 'pins', 'settings', 'firstRun', 'pty', 'listen', 'remote', 'total'];

test('AC19.2 CC_PTY_HOST 解析在兩種預設下都正確', () => {
  assert.deepEqual(resolvePtyMode(undefined, 'inproc'), { mode: 'inproc', reason: 'default' });
  assert.deepEqual(resolvePtyMode('1', 'inproc'), { mode: 'host', reason: 'env' });
  assert.deepEqual(resolvePtyMode('0', 'inproc'), { mode: 'inproc', reason: 'env' });
  assert.deepEqual(resolvePtyMode('true', 'inproc'), { mode: 'inproc', reason: 'default' });
  assert.deepEqual(resolvePtyMode(undefined, 'host'), { mode: 'host', reason: 'default' });
  assert.deepEqual(resolvePtyMode('0', 'host'), { mode: 'inproc', reason: 'env' });
});

test('AC5.2 start 依 CC_PTY_HOST 與 ptySpawn 選路且主機和 migrate 並行', async () => {
  const servers = [];
  const run = async (env, opts) => {
    process.env.CC_PTY_HOST = env;
    const srv = await start({ port: 0, ...opts });
    servers.push(srv);
    return srv;
  };
  try {
    // 1) CC_PTY_HOST=0：走行程內 loadPty，與 migrate 並行
    let ptyStart = 0, migrateEnd = 0;
    const t0 = performance.now();
    const a = await run('0', {
      loadPty: async () => { ptyStart = performance.now(); await sleep(200); return fakePty; },
      migrate: async () => { await sleep(200); migrateEnd = performance.now(); },
    });
    assert.equal(a.hasPty, true);
    assert.deepEqual(Object.keys(a.bootTimings).sort(), [...KEYS].sort());
    assert.ok(ptyStart > t0 && ptyStart < migrateEnd, 'loadPty 起點早於 migrate 終點');
    assert.deepEqual(jsons(), [], 'CC_PTY_HOST=0 沒有主機連線檔');
    // 2) 注入 ptySpawn：即使 CC_PTY_HOST=1 也不起主機
    const b = await run('1', { ptySpawn: fakePty });
    assert.equal(b.hasPty, true);
    assert.equal(Object.keys(b.bootTimings).length, 8);
    assert.deepEqual(jsons(), [], '注入 ptySpawn 時沒有主機連線檔');
    // 3) CC_PTY_HOST=1：起主機（假 PTY），與 migrate 並行
    let hostStart = 0, hostMigrateEnd = 0;
    const c = await run('1', {
      ptyHost: async (o) => { hostStart = performance.now(); return startPtyHost(o); },
      migrate: async () => { await sleep(200); hostMigrateEnd = performance.now(); },
    });
    assert.equal(c.hasPty, true, '主機模式 terms.available');
    assert.equal(Object.keys(c.bootTimings).length, 8);
    assert.ok(hostStart > 0 && hostStart < hostMigrateEnd, '連主機的起點早於 migrate 終點');
    assert.equal(jsons().length, 1, 'CC_PTY_HOST=1 恰好 1 份連線檔');
  } finally {
    try {
      for (const s of servers) await s.shutdown({ waitPty: true }).catch(() => {});
      for (let i = 0; i < 60 && jsons().length; i++) await sleep(100);
      // 刪測試目錄之前斷言：刪了之後 jsons() 會把不存在當空陣列，蓋掉主機收尾的回歸
      assert.deepEqual(jsons(), [], '收尾後主機已結束、連線檔已清掉');
    } finally {
      delete process.env.CC_PTY_HOST;
      try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ }
    }
  }
});

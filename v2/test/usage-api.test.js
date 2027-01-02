// 使用計數 API（T-034 R7）：/api/usage 掛在 mountMisc、token 之後、遠端一律 403；shutdown 與 /api/shutdown 先 flush（吞錯、2 秒上限）。
// 拋棄式 CC_HOME＋假 tailscale；不設 CC_BOOT_TEST（那會讓 usage 變 no-op）。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

delete process.env.CC_BOOT_TEST;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-usage-api-'));
process.env.CC_HOME = HOME; // 拋棄式 CC_HOME（覆蓋 fake-env 給的那個，路徑好認）
process.on('exit', () => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* 拋棄式 */ } });
const DNS = 'my-mac.tail1234.ts.net', LOGIN = 'owner@example.com', HOST = DNS + ':8443';
const STATUS = JSON.stringify({ BackendState: 'Running', Self: { DNSName: DNS + '.', UserID: 42, OS: 'macOS', Online: true }, User: { 42: { LoginName: LOGIN } }, Peer: {} });
fs.writeFileSync(path.join(HOME, 'tailscale-status.json'), STATUS);
process.env.FAKE_TS_DIR = HOME;
process.env.CC_TAILSCALE_BIN = fileURLToPath(new URL('./fake-tailscale.cjs', import.meta.url));

const P = await import('../core/paths.js');
const remote = await import('../core/remote.js');
const { start } = await import('../server/index.js');
const USAGE_FILE = path.join(P.DATA_DIR, 'usage.json');
const SETTINGS = path.join(P.DATA_DIR, 'v2-settings.json');
fs.mkdirSync(P.DATA_DIR, { recursive: true });
fs.writeFileSync(SETTINGS, JSON.stringify({ theme: 'dark', plugins: { remote: true } })); // 在第一次 start 之前寫好（設定在記憶體為準）：讓遠端入口開著，才能測遠端 403
const SRC = (f) => fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');

const fakePty = () => { let out = () => {}; return { onData(cb) { out = cb; }, onExit() {}, write(d) { out('echo:' + d); }, resize() {}, kill() {} }; };
const live = [];
const boot = async (opts = {}) => { const s = await start({ port: 0, ptySpawn: fakePty, remote: { serveTimeout: 700, peerProbe: async () => true }, ...opts }); live.push(s); return s; };
after(async () => { for (const s of live) await Promise.race([s.shutdown(), new Promise((r) => setTimeout(r, 4000))]); });

function req(port, p, headers = {}, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers, agent: false }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject); r.end(body);
  });
}
const portOf = (s) => Number(new URL(s.url).port);
const api = (s, method, body) => req(portOf(s), '/api/usage', { 'x-cc-token': s.token, 'content-type': 'application/json' }, method, body === undefined ? undefined : JSON.stringify(body));
const J = (r) => JSON.parse(r.body);

test('AC7.1 /api/usage 寫入查看清除走 mountMisc', async () => {
  for (const f of [USAGE_FILE, USAGE_FILE + '.bak']) fs.rmSync(f, { force: true });
  const s = await boot();
  assert.equal((await api(s, 'POST', { ids: ['spec.open', 'kb.open'] })).status, 204);
  const g = await api(s, 'GET');
  assert.equal(g.status, 200);
  const j = J(g);
  assert.equal(j.v, 1);
  assert.equal(j.counts['spec.open'].count, 1);
  assert.equal(j.counts['kb.open'].count, 1);
  assert.equal((await api(s, 'DELETE')).status, 204);
  assert.deepEqual(J(await api(s, 'GET')), { v: 1, counts: {} });
  await s.shutdown();
});

test('AC7.3 /api/usage 無 token 或遠端一律 403，只收白名單，單次與總量都有上限', async () => {
  fs.mkdirSync(P.DATA_DIR, { recursive: true });
  fs.writeFileSync(USAGE_FILE, JSON.stringify({ v: 1, counts: { 'spec.open': { count: 1000000000, last: '2026-12-20' } } }));
  const s = await boot();
  await s.remote.settled();
  const COOKIE_VAL = 'usage-api-device-cookie-0123456789';
  await remote.devices.update((d) => { d.devices.push({ id: 'dev-u', hash: remote.hashCookie(COOKIE_VAL), name: '測試裝置', createdAt: Date.now(), lastUsedAt: 0 }); });
  const L = portOf(s), R = s.remote.port;
  assert.equal(typeof R, 'number');
  const json = { 'content-type': 'application/json' };
  const body = JSON.stringify({ ids: ['spec.open'] });
  // (1) 本機沒帶 token
  for (const m of ['POST', 'GET', 'DELETE']) assert.equal((await req(L, '/api/usage', json, m, m === 'POST' ? body : undefined)).status, 403, 'no token ' + m);
  // (2) 已配對遠端裝置（帶正確 token）
  const PAIRED = { host: HOST, 'tailscale-user-login': LOGIN, cookie: `${remote.COOKIE}=${COOKIE_VAL}`, 'x-cc-token': s.token, ...json };
  assert.equal((await req(R, '/api/plugins', PAIRED)).status, 200, '對照：已配對遠端可打一般核心 API');
  for (const m of ['POST', 'GET', 'DELETE']) assert.equal((await req(R, '/api/usage', PAIRED, m, m === 'POST' ? body : undefined)).status, 403, 'remote ' + m);
  // (3) 本機帶 token
  assert.equal((await api(s, 'POST', { ids: ['spec.open', 'x.fake'] })).status, 204);
  assert.equal((await api(s, 'POST', { ids: Array(51).fill('kb.open') })).status, 400);
  assert.equal((await api(s, 'POST', { ids: 'spec.open' })).status, 400);
  assert.equal((await api(s, 'POST', {})).status, 400);
  assert.equal((await api(s, 'POST', { ids: ['spec.open', 5] })).status, 400);
  const j = J(await api(s, 'GET'));
  assert.ok(!('x.fake' in j.counts) && !('kb.open' in j.counts), JSON.stringify(j));
  assert.equal(j.counts['spec.open'].count, 1000000000);
  await s.shutdown();
});

const never = () => new Promise(() => {});
const mkFake = (flush) => { const f = { stopped: 0, flushed: 0, add: () => 0, snapshot: async () => ({ v: 1, counts: {} }), clear: async () => {}, stop() { f.stopped++; }, flush() { f.flushed++; return flush(); } }; return f; };

test('AC7.4 shutdown 與 /api/shutdown 先 flush，flush 失敗也不會卡住', async () => {
  // 案例一：預設 usage，POST 過計數、還沒 flush
  for (const f of [USAGE_FILE, USAGE_FILE + '.bak']) fs.rmSync(f, { force: true });
  const s1 = await boot();
  assert.equal((await api(s1, 'POST', { ids: ['spec.open', 'spec.open'] })).status, 204);
  const a = s1.shutdown(), b = s1.shutdown();
  assert.equal(a, b, '兩次呼叫回同一個 Promise');
  await a;
  assert.equal(JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')).counts['spec.open'].count, 2);

  // 案例二：flush 拋錯
  const f2 = mkFake(async () => { throw new Error('boom'); });
  const s2 = await boot({ usage: f2 });
  const a2 = s2.shutdown();
  assert.equal(a2, s2.shutdown());
  await a2;
  assert.ok(f2.stopped >= 1 && f2.flushed >= 1);

  // 案例三：flush 永遠不 resolve
  const f3 = mkFake(never);
  const s3 = await boot({ usage: f3 });
  const t0 = Date.now();
  const a3 = s3.shutdown();
  assert.equal(a3, s3.shutdown());
  await a3;
  assert.ok(Date.now() - t0 < 3000, `耗時 ${Date.now() - t0}ms`);
  assert.ok(f3.stopped >= 1, 'stop 有被呼叫');

  // 原始碼：位置與接線
  const idx = SRC('../server/index.js');
  assert.match(idx, /opts\.usage|usage\s*=\s*createUsage|\busage\b[^\n]*createUsage\(/);
  const sd = idx.slice(idx.indexOf('const shutdown = '));
  const iFlush = sd.indexOf('flushWithTimeout(usage'), iWatch = sd.indexOf('storeWatch.close()'), iClose = sd.indexOf('server.close()');
  assert.ok(iWatch > 0 && iFlush > iWatch && iClose > iFlush, `順序 watch ${iWatch} flush ${iFlush} close ${iClose}`);
  assert.ok(sd.indexOf('usage.stop()') > 0 && sd.indexOf('usage.stop()') < sd.indexOf('killCliQueries'), 'usage.stop 在停排程那一步');
  const misc = SRC('../server/routes/misc.js');
  const sh = misc.slice(misc.indexOf("'/api/shutdown'"));
  const iF = sh.indexOf('await flushWithTimeout(usage'), iE = sh.indexOf('process.exit');
  assert.ok(iF > 0 && iE > iF, '/api/shutdown 在 process.exit 之前 await flush');
});

test('AC14.1 misc 宣告納入使用計數且 features.md 同步', async () => {
  const F = await import('../../tools/features.mjs');
  const decls = F.loadDecls();
  const misc = decls.find((d) => d.id === 'misc');
  assert.ok(misc.files.includes('v2/core/usage.js'));
  assert.ok(misc.data.some((x) => x.includes('cc-client/usage.json')));
  assert.ok(misc.tests.includes('v2/test/usage.test.js') && misc.tests.includes('v2/test/usage-api.test.js'));
  assert.ok(misc.invariants.some((x) => x.includes('只存本機、不外送') && x.includes('/api/usage')));
  const md = fs.readFileSync(path.join(F.REPO, F.FEATURES_MD), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(F.renderFeatures(decls), md, 'features.md 與重產結果逐字相同');
  assert.equal(F.syncError(decls, md), null);
  assert.equal(F.serverMounts().length, 17, 'mount* 是 17 組（T-036 S9 帳號路由合併成 mountAccount）');
});

// T-038 S11（O-15／R8）：POST /api/plugins/toggle 與 POST /api/settings 兩條寫入路徑都擋住核心級（使用者不能關）。
// 正式 12 包沒有核心級：用 plugins.useRoot() 注入假 manifest 根（含一包 tier=core），路由用記錄用的假 app 掛上，直接叫 handler；
// 拋棄式 CC_HOME，不碰真的 claude、不起真的 server。
import './fake-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-corelock-'));
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude');
fs.mkdirSync(path.join(process.env.CC_HOME, 'cc-client'), { recursive: true });

const plugins = await import('../core/plugins.js');
const { settings } = await import('../core/settings.js');
const pluginsRoute = (await import('../server/routes/plugins.js')).default;
const miscRoute = (await import('../server/routes/misc.js')).default;

const FAKE = path.join(ROOT, 'features');
const mk = (id, extra = {}) => {
  fs.mkdirSync(path.join(FAKE, id), { recursive: true });
  fs.writeFileSync(path.join(FAKE, id, 'plugin.json'), JSON.stringify({ id, name: id, icon: 'puzzle', version: '1.0.0', desc: '', features: [], agents: ['claude'], contributes: {}, ...extra }));
};
mk('corex', { tier: 'core' }); mk('notes', { tier: 'recommended' }); mk('remote', { tier: 'optional' }); mk('quota', { tier: 'optional' });

const routes = new Map();
const calls = { broadcast: [], quotaReset: 0, remoteSync: 0, syncHome: 0 };
const app = {};
for (const m of ['get', 'post', 'put', 'delete', 'patch', 'all']) app[m] = (p, ...hs) => { routes.set(m.toUpperCase() + ' ' + p, hs[hs.length - 1]); };
app.use = () => {};
let remoteReq = false;
const ctx = {
  jobs: { start: () => 'job' }, broadcast: (m) => calls.broadcast.push(m), isRemote: () => remoteReq,
  remote: { sync: () => { calls.remoteSync++; } }, quota: { reset: () => { calls.quotaReset++; } },
  storeWatch: { syncHome: async () => { calls.syncHome++; }, sync: async () => {} }, convChanged: () => {}, updateSchedule: { sync() {} },
  convs: {}, terms: {}, ptyInfo: () => ({}), appRoot: ROOT, usage: {}, pickDir: async () => null,
};

async function call(key, body, remote = false) {
  remoteReq = remote;
  const h = routes.get(key); assert.ok(h, key);
  const out = { status: 200, body: undefined };
  const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; }, end() { return res; }, setHeader() {}, on() {} };
  await h({ body, query: {}, headers: {}, on() {} }, res);
  return out;
}
const reset = () => { calls.broadcast = []; calls.quotaReset = 0; calls.remoteSync = 0; calls.syncHome = 0; };

before(async () => {
  plugins.useRoot(FAKE);
  pluginsRoute(app, ctx); miscRoute(app, ctx);
  await settings.update((d) => { d.plugins = { remote: true, quota: true }; });
});
after(() => { plugins.useRoot(null); });

test('AC8.1 兩條寫入路徑都不能關閉核心級，原有 403 保留', async () => {
  assert.equal(plugins.registry.get('corex').tier, 'core', '前提：注入的假核心包');
  reset();
  const t = await call('POST /api/plugins/toggle', { id: 'corex', on: false });
  assert.equal(t.status, 400);
  assert.deepEqual(t.body, { error: 'core-locked' });
  assert.equal((await settings.get()).plugins.corex, undefined, 'toggle 沒寫入核心鍵');
  assert.deepEqual(calls.broadcast, [], '沒有廣播 changed/plugins');
  // settings：核心鍵被剔除，notes:false 照常寫入
  const s = await call('POST /api/settings', { plugins: { corex: false, notes: false } });
  assert.equal(s.body.ok, true);
  assert.equal(s.body.settings.plugins.notes, false);
  assert.ok(!('corex' in s.body.settings.plugins), '回應的 plugins 沒有 corex');
  assert.ok(!('corex' in (await settings.get()).plugins), '設定檔也沒有');
  // 遠端：toggle 仍 403，settings 仍被擋（上面整包換掉了 plugins，先還原 remote／quota 為開）
  await settings.update((d) => { d.plugins = { remote: true, quota: true }; });
  for (const id of ['remote', 'quota']) {
    const rt = await call('POST /api/plugins/toggle', { id, on: false }, true);
    assert.equal(rt.status, 403, 'toggle ' + id);
    const rs = await call('POST /api/settings', { plugins: { remote: id === 'remote' ? false : true, quota: id === 'quota' ? false : true } }, true);
    assert.equal(rs.status, 403, 'settings ' + id);
  }
  assert.equal((await settings.get()).plugins.remote, true); assert.equal((await settings.get()).plugins.quota, true);
});

test('AC8.3 一般包的兩條開關寫入路徑與副作用照舊', async () => {
  await settings.update((d) => { d.plugins = { remote: true, quota: false }; });
  reset();
  const t = await call('POST /api/plugins/toggle', { id: 'notes', on: false });
  assert.equal(t.status, 200);
  assert.equal(t.body.ok, true);
  assert.equal((await settings.get()).plugins.notes, false);
  assert.deepEqual(calls.broadcast, [{ t: 'changed', what: 'plugins' }]);
  assert.equal(calls.quotaReset, 1, 'quota.reset 照舊（額度關著）');
  assert.equal(calls.syncHome, 1, 'syncHome 照舊');
  reset();
  const s = await call('POST /api/settings', { plugins: { notes: true } });
  assert.equal(s.body.ok, true);
  assert.equal((await settings.get()).plugins.notes, true);
  assert.equal(calls.remoteSync, 1, 'remote.sync 照舊');
  assert.equal(calls.syncHome, 1);
  // 開 remote 的 toggle 仍會呼叫 remote.sync（本機）
  reset();
  await call('POST /api/plugins/toggle', { id: 'remote', on: true });
  assert.equal(calls.remoteSync, 1);
});

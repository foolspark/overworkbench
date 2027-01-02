// T-038 S10（O-15／R7）：伺服器啟動時接上升級遷移（ensureTiers）、全新安裝判定、寫入失敗退路、pluginsTiered 只能內部寫。
// paths.js 在 import 時就定死 CC_HOME：每次啟動在子行程起真的 server（假 PTY），每組一個拋棄式 CC_HOME，同一個 CC_HOME 重啟用同一資料夾。
import './fake-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVER = pathToFileURL(fileURLToPath(new URL('../server/index.js', import.meta.url))).href;
const PLUGINS = pathToFileURL(fileURLToPath(new URL('../core/plugins.js', import.meta.url))).href;
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-tierserver-')));

const CHILD = `
const { start } = await import(${JSON.stringify(SERVER)});
const P = await import(${JSON.stringify(PLUGINS)});
const fail = process.env.T_FAIL === '1';
const srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }), testHooks: fail ? { failTierWrite: true } : undefined });
const H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
const base = srv.url.replace(/\\/$/, '');
const get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
const out = {};
if (process.env.T_POST) out.post = await fetch(base + '/api/settings', { method: 'POST', headers: H, body: process.env.T_POST }).then((r) => r.json());
const se = (await get('/api/settings')).settings;
out.settings = { pluginBase: se.pluginBase, pluginsTiered: se.pluginsTiered, plugins: se.plugins };
out.sw = Object.fromEntries(P.list().map((m) => [m.id, P.registry.switch(se, m.id)]));
out.ensure = fail ? null : await P.ensureTiers(); // 注入失敗那次不再補做（補做是下一次啟動的事）
await srv.shutdown({ waitPty: true });
process.stdout.write('RESULT ' + JSON.stringify(out) + '\\n');
process.exit(0);
`;

const FILE = (cc) => path.join(cc, 'cc-client', 'v2-settings.json');
let seq = 0;
const newHome = (settings) => {
  const dir = path.join(ROOT, 'case' + ++seq), cc = path.join(dir, 'cc'), home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(path.join(cc, 'cc-client'), { recursive: true });
  if (settings) fs.writeFileSync(FILE(cc), JSON.stringify(settings));
  return { dir, cc, home };
};
function boot(h, { fail = false, post = '' } = {}) {
  const env = { ...process.env, CC_HOME: h.cc, HOME: h.home, USERPROFILE: h.home, CC_NO_UPDATE_CHECK: '1', CC_NO_SHELL_PATH: '1', CC_NO_FIRST_RUN: '1', T_FAIL: fail ? '1' : '', T_POST: post };
  delete env.CLAUDE_CONFIG_DIR;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], { env, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `子行程沒有結果：${r.status}\n${r.stdout}\n${r.stderr}`);
  const file = fs.existsSync(FILE(h.cc)) ? JSON.parse(fs.readFileSync(FILE(h.cc), 'utf8')) : null;
  return { ...JSON.parse(line.slice(7)), file };
}

// 7855689 的規則（遷移前的有效開關）：id → tier（真的 manifest）
const TIER = JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', `const P = await import(${JSON.stringify(PLUGINS)}); process.stdout.write(JSON.stringify(P.list().map((m) => [m.id, m.tier])));`], { encoding: 'utf8', env: { ...process.env, CC_NO_UPDATE_CHECK: '1' } }).stdout);
const LEGACY_ON = ['feedback'];
const oldRule = (se) => Object.fromEntries(TIER.filter(([, t]) => t !== 'core').map(([id, t]) => [id,
  t === 'optional' ? se.plugins?.[id] === true
    : typeof se.plugins?.[id] === 'boolean' ? se.plugins[id]
      : se.pluginBase === 'full' || ((se.pluginBase ?? null) === null && LEGACY_ON.includes(id))]));
const recommended = TIER.filter(([, t]) => t === 'recommended').map(([id]) => id);
const FULL = { version: 1, pluginBase: 'full', plugins: { devflow: false, quota: true } };
const MINI = { version: 1, pluginBase: 'minimal', plugins: { knowledge: true, notes: 'x', remote: true } };

test('AC7.2 既有設定升級後開關不變、全新安裝建議級全開，重啟不變', () => {
  assert.equal(recommended.length, 10, '10 個 recommended 包');
  for (const s of [FULL, MINI]) {
    const h = newHome(s);
    const expect = oldRule(s);
    const a = boot(h);
    for (const [id, on] of Object.entries(expect)) assert.equal(a.sw[id], on, `${s.pluginBase} 第一次 ${id}`);
    assert.equal(a.file.pluginsTiered, true);
    assert.equal(a.file.pluginBase, s.pluginBase);
    assert.deepEqual(a.ensure, { migrated: false });
    const plugins1 = JSON.stringify(a.file.plugins);
    const b = boot(h);
    assert.deepEqual(b.sw, a.sw, '重啟後 on 值不變');
    assert.equal(JSON.stringify(b.file.plugins), plugins1, '沒有再改寫 plugins');
    assert.deepEqual(b.ensure, { migrated: false });
  }
  const h = newHome(null);
  fs.rmSync(path.join(h.cc, 'cc-client'), { recursive: true, force: true });
  const a = boot(h);
  assert.equal(a.file.pluginsTiered, true); assert.equal(a.file.pluginBase, 'full');
  for (const id of recommended) assert.equal(a.sw[id], true, `全新安裝 ${id} 開`);
  assert.equal(a.sw.quota, false); assert.equal(a.sw.remote, false);
  const b = boot(h);
  assert.deepEqual(b.sw, a.sw);
  assert.deepEqual(b.ensure, { migrated: false });
});

test('AC7.4 遷移寫入失敗時行為不變，下次補做，中途寫設定也不誤判', () => {
  // 既有安裝：失敗 → 和舊規則相同、沒寫 pluginsTiered；解除注入再啟動 → 補做，結果與 AC7.2 的既有組相同
  for (const s of [FULL, MINI]) {
    const h = newHome(s);
    const a = boot(h, { fail: true });
    assert.equal(a.file.pluginsTiered, undefined);
    assert.equal(a.settings.pluginsTiered, undefined);
    for (const [id, on] of Object.entries(oldRule(s))) assert.equal(a.sw[id], on, `${s.pluginBase} 失敗時 ${id}`);
    const b = boot(h);
    assert.equal(b.file.pluginsTiered, true);
    for (const [id, on] of Object.entries(oldRule(s))) assert.equal(b.sw[id], on, `${s.pluginBase} 補做後 ${id}`);
  }
  // 全新安裝：失敗 → pluginBase null、只有 feedback（LEGACY_DEFAULT_ON）開
  const h = newHome(null);
  fs.rmSync(path.join(h.cc, 'cc-client'), { recursive: true, force: true });
  const a = boot(h, { fail: true });
  assert.equal(a.settings.pluginBase, null); assert.equal(a.settings.pluginsTiered, undefined);
  for (const id of Object.keys(a.sw)) assert.equal(a.sw[id], id === 'feedback', `全新失敗 ${id}`);
  const b = boot(h);
  assert.equal(b.file.pluginBase, 'full'); assert.equal(b.file.pluginsTiered, true);
  for (const id of recommended) assert.equal(b.sw[id], true);
  assert.equal(b.sw.quota, false); assert.equal(b.sw.remote, false);
  // 全新安裝失敗後、中途寫了無關設定（設定檔因此被建立）再重啟：仍判為全新，10 個 recommended 都開，沒被凍結成關
  const h2 = newHome(null);
  fs.rmSync(path.join(h2.cc, 'cc-client'), { recursive: true, force: true });
  const c = boot(h2, { fail: true, post: JSON.stringify({ theme: 'light' }) });
  assert.ok(c.file && c.file.theme === 'light'); assert.equal(c.file.pluginsTiered, undefined);
  const d = boot(h2);
  assert.equal(d.file.pluginBase, 'full'); assert.equal(d.file.pluginsTiered, true);
  for (const id of recommended) assert.equal(d.sw[id], true, `中途寫設定 ${id}`);
  assert.equal(d.sw.quota, false); assert.equal(d.sw.remote, false);
});

test('AC7.5 HTTP 忽略 pluginsTiered、內部寫入可寫且 normalize 保留', async () => {
  const h = newHome({ ...FULL, pluginsTiered: true });
  const a = boot(h, { post: JSON.stringify({ pluginsTiered: false, someFutureKey: 1 }) });
  assert.equal(a.settings.pluginsTiered, true);
  assert.equal(a.file.pluginsTiered, true);
  assert.equal(Object.hasOwn(a.file, 'someFutureKey'), false);
  // 內部寫入：從 false 的設定開始
  process.env.CC_HOME = path.join(ROOT, 'inproc');
  fs.mkdirSync(path.join(process.env.CC_HOME, 'cc-client'), { recursive: true });
  const { settings, writeTierMigration, normalizeSettings, applySettingsPatch } = await import('../core/settings.js');
  await settings.update((d) => { d.pluginsTiered = false; });
  assert.equal((await settings.get()).pluginsTiered, false);
  await writeTierMigration({ pluginsTiered: true });
  assert.equal((await settings.get()).pluginsTiered, true);
  assert.equal(normalizeSettings({ pluginsTiered: true }).pluginsTiered, true);
  assert.equal(normalizeSettings({ pluginsTiered: 1 }).pluginsTiered, undefined);
  const d = normalizeSettings({ pluginsTiered: true, plugins: { a: true }, pluginBase: 'full' });
  applySettingsPatch(d, { pluginsTiered: false, plugins: { b: false }, pluginBase: 'minimal' });
  assert.equal(d.pluginsTiered, true); assert.deepEqual(d.plugins, { b: false }); assert.equal(d.pluginBase, 'minimal');
});

test('收尾：清掉拋棄式資料夾', () => { fs.rmSync(ROOT, { recursive: true, force: true }); });

// node --test v2/test/grill-prefs-api.test.js — 需求問答（grill 面板版）的最近專案：送出時的 recentProjects（B8 特性測試）、
// 移除與釘選（T-008 POST /api/grill/prefs/recent）。拋棄式 CC_HOME 真的起 v2 server，Given 直接寫 CC_HOME/cc-client/grill/prefs.json 布置。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-grillprefs-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_HOME = HOME;
const GPREFS = path.join(HOME, 'cc-client', 'grill', 'prefs.json');
const SPREFS = path.join(HOME, 'cc-client', 'spec', 'prefs.json');
let srv, post;

const proj = (name) => { const d = path.join(HOME, 'work', name); fs.mkdirSync(d, { recursive: true }); return fs.realpathSync(d); };
const put = (f, p) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(p, null, 1)); };
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

before(async () => {
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { grill: true, spec: true } }));
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '20';
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  post = (p, b = {}) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
});
after(async () => { await new Promise((r) => setTimeout(r, 300)); srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* Windows 偶爾還鎖著 */ } });

test('B8 送出時：帶專案放最前、去重、最多 8 筆並寫入 model；沒帶專案 recentProjects 不變', async () => {
  const Rs = Array.from({ length: 8 }, (_, i) => proj(`b8-r${i + 1}`)), N = proj('b8-n');
  put(GPREFS, { recentProjects: Rs, model: 'opus' });
  const a = await post('/api/grill/runs', { topic: '深色模式', project: N, model: 'haiku' });
  assert.equal(a.ok, true, a.error);
  assert.deepEqual(read(GPREFS).recentProjects, [N, ...Rs.slice(0, 7)]);
  assert.equal(read(GPREFS).model, 'haiku');
  const b = await post('/api/grill/runs', { topic: '深色模式', project: Rs[3], model: 'sonnet' });
  assert.equal(b.ok, true, b.error);
  assert.deepEqual(read(GPREFS).recentProjects, [Rs[3], N, ...Rs.slice(0, 3), ...Rs.slice(4, 7)]);
  const c = await post('/api/grill/runs', { topic: '深色模式', model: 'opus' });
  assert.equal(c.ok, true, c.error);
  assert.deepEqual(read(GPREFS).recentProjects, [Rs[3], N, ...Rs.slice(0, 3), ...Rs.slice(4, 7)]);
  assert.equal(read(GPREFS).model, 'opus');
});

test('AC2.3 需求問答移除最近專案只影響自己的 prefs', async () => {
  const A = proj('g23-a'), B = proj('g23-b');
  put(GPREFS, { recentProjects: [A, B], model: 'm' });
  put(SPREFS, { recentProjects: [A], mode: 'gate' });
  const spec0 = fs.readFileSync(SPREFS, 'utf8');
  const r = await post('/api/grill/prefs/recent', { dir: A, action: 'remove' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(read(GPREFS).recentProjects, [B]);
  assert.equal(read(GPREFS).model, 'm');
  assert.equal(fs.readFileSync(SPREFS, 'utf8'), spec0, 'spec 的 prefs.json 完全沒變');
});

test('AC3.10 需求問答端點支援釘選、拒絕未知路徑且送出時跳過已釘選', async () => {
  const A = proj('g310-a'), B = proj('g310-b'), Z = proj('g310-z');
  put(GPREFS, { recentProjects: [A, B], pinnedProjects: [] });
  const p1 = await post('/api/grill/prefs/recent', { dir: B, action: 'pin' });
  assert.equal(p1.ok, true, p1.error);
  assert.deepEqual(read(GPREFS).pinnedProjects, [B]); assert.deepEqual(read(GPREFS).recentProjects, [A]);
  const before = fs.readFileSync(GPREFS, 'utf8');
  const p2 = await post('/api/grill/prefs/recent', { dir: Z, action: 'pin' });
  assert.equal(p2.status, 400); assert.equal(p2.ok, false);
  assert.equal(fs.readFileSync(GPREFS, 'utf8'), before, 'pin Z 不改 prefs');
  const run = await post('/api/grill/runs', { topic: '深色模式', project: B, model: 'haiku' });
  assert.equal(run.ok, true, run.error);
  assert.deepEqual(read(GPREFS).recentProjects, [A], '送出已釘選的專案不加進最近清單');
  assert.ok(run.prefs, 'POST /api/grill/runs 的回應帶 prefs');
  assert.deepEqual(run.prefs, read(GPREFS));
  const p3 = await post('/api/grill/prefs/recent', { dir: B, action: 'unpin' });
  assert.equal(p3.ok, true, p3.error);
  assert.deepEqual(read(GPREFS).pinnedProjects, []); assert.deepEqual(read(GPREFS).recentProjects, [B, A]);
});

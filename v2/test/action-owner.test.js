// T-038 S13（R10）：後端插件動作的歸屬改讀 features/<id>/plugin.json 的 contributes.actions，/api/actions 零差異。
// 拋棄式 CC_HOME；不碰真的 claude。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-aowner-'));
const CCH = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const IDS = ['devflow', 'feedback', 'grill', 'handoff', 'knowledge', 'notes', 'quota', 'remote', 'spec', 'tabcolor', 'themes', 'vibe'];

const plugins = await import('../core/plugins.js');
const { registry } = plugins;
const { APP_ACTIONS } = await import('../core/actions.js');

let srv, base, H;
before(async () => {
  fs.mkdirSync(path.join(CCH, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(CCH, 'cc-client', 'v2-settings.json'), JSON.stringify({ pluginBase: 'full', plugins: Object.fromEntries(IDS.map((i) => [i, false])), agents: { claude: { enabled: true } } }));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, ''); H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
});
after(async () => { await srv?.shutdown(); plugins.useRoot(null); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });
const getJ = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
const post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());

test('AC10.1 動作歸屬改讀 contributes.actions、/api/actions 零差異且隨開關出現', async () => {
  // 原始碼斷言：APP_ACTIONS 8 筆（原 7 筆＋main #18 的 b-relay）、id 與順序不變、沒有 plugin 欄位；actions.js 原始碼沒有 plugin: 字面值
  assert.deepEqual(APP_ACTIONS.map((a) => a.id), ['b-resume-handoff', 'b-wrap', 'b-review', 'b-test', 'b-explain', 'b-kb-extract', 'b-terminal', 'b-relay']);
  assert.ok(APP_ACTIONS.every((a) => !Object.hasOwn(a, 'plugin')), 'APP_ACTIONS 沒有 plugin 欄位');
  const src = fs.readFileSync(path.join(HERE, '../core/actions.js'), 'utf8');
  assert.ok(!/\bplugin:\s*'/.test(src), 'actions.js 不再寫死歸屬');
  assert.ok(!/from '\.\/actions\.js'/.test(fs.readFileSync(path.join(HERE, '../core/plugins.js'), 'utf8')), 'plugins.js 不 import actions.js（避免循環）');
  // 歸屬由 registry 依 contributes.actions 推導
  const owners = Object.fromEntries(APP_ACTIONS.map((a) => [a.id, registry.actionOwner(a.id)]));
  assert.deepEqual(owners, { 'b-resume-handoff': 'handoff', 'b-wrap': 'devflow', 'b-review': 'devflow', 'b-test': 'devflow', 'b-explain': null, 'b-kb-extract': 'knowledge', 'b-terminal': null, 'b-relay': null });
  // 全部關閉
  const off = await getJ('/api/actions');
  const ids = off.list.map((a) => a.id);
  for (const id of ['b-resume-handoff', 'b-wrap', 'b-review', 'b-test', 'b-kb-extract']) assert.ok(!ids.includes(id), `${id} 關閉時不列`);
  assert.ok(ids.includes('b-explain') && ids.includes('b-terminal'));
  // 只開 devflow：多出 b-wrap、b-review、b-test，位置在 b-explain 之前，輸出欄位保留 plugin
  await post('/api/settings', { plugins: { ...Object.fromEntries(IDS.map((i) => [i, false])), devflow: true } });
  const on = await getJ('/api/actions');
  const onIds = on.list.map((a) => a.id);
  const i = onIds.indexOf('b-wrap');
  assert.deepEqual(onIds.slice(i, i + 4), ['b-wrap', 'b-review', 'b-test', 'b-explain']);
  assert.equal(on.list.find((a) => a.id === 'b-wrap').plugin, 'devflow');
  assert.deepEqual(on.list.find((a) => a.id === 'b-review').agents, ['claude']);
  assert.deepEqual(onIds.filter((x) => !['b-wrap', 'b-review', 'b-test'].includes(x)), ids);
});

test('AC10.3 動作歸屬重複或不存在時報錯', () => {
  assert.deepEqual(registry.actionOwnerErrors(), [], '正式 12 包沒有錯誤');
  const fake = fs.mkdtempSync(path.join(ROOT, 'fake-features-'));
  const mk = (id, actions) => {
    fs.mkdirSync(path.join(fake, id));
    fs.writeFileSync(path.join(fake, id, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', contributes: { actions } }));
  };
  mk('aaa', ['b-wrap']); mk('bbb', ['b-wrap']); mk('ccc', ['b-nope']); mk('ddd', ['b-test']);
  try {
    plugins.useRoot(fake);
    const errs = registry.actionOwnerErrors();
    assert.ok(Array.isArray(errs));
    assert.equal(errs.length, 2);
    assert.ok(errs.some((e) => e.includes('b-wrap') && e.includes('duplicate')), errs.join('\n'));
    assert.ok(errs.some((e) => e.includes('b-nope') && e.includes('unknown')), errs.join('\n'));
  } finally { plugins.useRoot(null); }
  assert.deepEqual(registry.actionOwnerErrors(), []);
});

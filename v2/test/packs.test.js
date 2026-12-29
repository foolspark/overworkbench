// T-011 B 段：使用者插件包（core/packs.js）——格式驗證、預覽、安裝、移除、Git 來源、marketplace overworkbench-user。
// 一律在拋棄式 CC_HOME；claude 經 plugins.useFakeCli、git 與回收區經注入的假實作，記下每次呼叫，不碰真的世界。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-packs-'));
const CCH = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude');
// AC13.1：跑之前記下真的 ~/.claude/cc-client 底下 packs／cache 的內容，跑完比對沒有新增
const REAL = path.join(os.homedir(), '.claude', 'cc-client');
const realList = () => Object.fromEntries(['packs', 'cache'].map((d) => [d, fs.existsSync(path.join(REAL, d)) ? fs.readdirSync(path.join(REAL, d)).sort() : null]));
const REAL_BEFORE = realList();

const packs = await import('../core/packs.js');
const plugins = await import('../core/plugins.js');

// 造一個包資料夾（預設＝範例包的形狀：2 個文字動作、1 套配色、1 個 skill、1 條 hook）
export function makePack(dir, { id = 'sample-pack', manifest = {}, actions, themes, claude = true, claudeName, hooks, files = {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id, name: '範例包', version: '1.0.0', desc: '測試用', ...manifest }, null, 2));
  fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify(actions ?? [
    { id: 'hello', name: '打招呼', text: '請用一句話跟我打招呼。', group: '範例' },
    { id: 'todo', name: '列待辦', text: '請列出 <目錄> 的待辦。', group: '範例' },
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'themes.json'), JSON.stringify(themes ?? [{ id: 'sunset', name: '夕陽', base: 'dark', c: { bg: '#201010', accent: '#ff8844' } }], null, 2));
  if (claude) {
    const c = path.join(dir, 'claude');
    fs.mkdirSync(path.join(c, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(c, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: claudeName ?? id, version: '1.0.0', description: '範例' }));
    fs.mkdirSync(path.join(c, 'skills', 'say-hi'), { recursive: true });
    fs.writeFileSync(path.join(c, 'skills', 'say-hi', 'SKILL.md'), '---\nname: say-hi\ndescription: 打招呼\n---\n打招呼。\n');
    fs.mkdirSync(path.join(c, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(c, 'hooks', 'hooks.json'), JSON.stringify({ hooks: hooks ?? { SessionStart: [{ hooks: [{ type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js' }] }] } }));
    fs.writeFileSync(path.join(c, 'hooks', 'x.js'), 'console.log("hi")\n'); // claude/ 底下的腳本是 Claude Code 的 hook，不算 App 端程式
  }
  for (const [f, s] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); }
  return dir;
}
let n = 0;
const fresh = (opts) => makePack(path.join(ROOT, 'src', `p${++n}`), opts);
const BUILTIN = ['devflow', 'feedback', 'grill', 'handoff', 'knowledge', 'notes', 'quota', 'remote', 'spec', 'tabcolor', 'themes', 'vibe'];

after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('AC4.1 合法包驗證通過且 id 自動加前綴', async () => {
  const r = await packs.validatePack(fresh());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const p = r.pack;
  assert.equal(p.id, 'sample-pack');
  assert.deepEqual(p.actions.map((a) => a.id), ['sample-pack-hello', 'sample-pack-todo']);
  assert.ok(p.actions.every((a) => a.plugin === 'sample-pack'), '動作屬於這包（跟著包的開關）');
  assert.deepEqual(p.themes.map((t) => t.id), ['pack-sample-pack-sunset']);
  assert.match(p.themes[0].id, packs.PACK_THEME_RE);
  assert.ok(!/^custom-/.test(p.themes[0].id), '不走 custom- 的命名空間');
  assert.deepEqual(p.skills, ['say-hi']);
  assert.deepEqual(p.hooks, [{ event: 'SessionStart', matcher: '', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js' }]);
  assert.equal(p.claude, true);
});

test('AC4.2 帶程式、路由或 explicit 的包被拒絕並說明原因', async () => {
  const cases = [
    [{ manifest: { api: ['^/api/x'] } }, 'api'],
    [{ manifest: { contributes: { api: ['^/api/x'] } } }, 'api'],
    [{ manifest: { routes: ['^/x'] } }, 'routes'],
    [{ manifest: { contributes: { routes: ['^/x'] } } }, 'routes'],
    [{ manifest: { contributes: { inspector: ['panel'] } } }, 'inspector'],
    [{ manifest: { inspector: 'panel.html' } }, 'inspector'],
    [{ manifest: { main: 'index.js' } }, 'main'],
    [{ manifest: { explicit: true } }, 'explicit'],
    [{ files: { 'index.js': 'alert(1)' } }, 'index.js'],
    [{ files: { 'lib/app.mjs': 'export {}' } }, 'app.mjs'],
  ];
  for (const [opts, word] of cases) {
    const r = await packs.validatePack(fresh(opts));
    assert.equal(r.ok, false, `${word} 應該被拒`);
    assert.ok(r.errors.some((e) => e.includes(word)), `${word}：${r.errors.join('；')}`);
  }
  // 安裝也拒絕，packs/ 底下沒有寫入任何東西
  const before = fs.existsSync(packs.PACKS_DIR) ? fs.readdirSync(packs.PACKS_DIR) : [];
  await assert.rejects(packs.installPack(fresh({ manifest: { explicit: true } }), { confirm: true }), /explicit/);
  assert.deepEqual(fs.existsSync(packs.PACKS_DIR) ? fs.readdirSync(packs.PACKS_DIR) : [], before);
});

test('AC4.3 配色缺漏變數用 base 補齊', async () => {
  const r = await packs.validatePack(fresh({ themes: [{ id: 'five', name: '五色', base: 'light', c: { bg: '#ffffff', fg: '#111111', accent: '#0055ff', line: '#cccccc', dim: 'not-a-color' } }] }));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const t = r.pack.themes[0], { THEME_VARS, themeByKey } = await import('../core/themes.js');
  assert.equal(Object.keys(t.c).length, 20);
  assert.deepEqual(Object.keys(t.c).sort(), THEME_VARS.map(([k]) => k).sort());
  assert.equal(t.c.bg, '#ffffff'); assert.equal(t.c.accent, '#0055ff');
  assert.equal(t.c.dim, themeByKey('light').c.dim, '格式錯的用 base 補');
  assert.equal(t.c.panel, themeByKey('light').c.panel, '缺的用 base 補');
});

test('AC4.4 包 id 撞名或格式錯誤時拒絕安裝', async () => {
  for (const id of BUILTIN.slice(0, 1).concat(['knowledge'])) {
    const r = await packs.validatePack(fresh({ id, claudeName: id }));
    assert.equal(r.ok, false); assert.ok(r.errors.some((e) => /撞名/.test(e) && e.includes(id)), r.errors.join('；'));
  }
  const dup = await packs.validatePack(fresh({ id: 'mine', claudeName: 'mine' }), { installedIds: ['mine'] });
  assert.equal(dup.ok, false); assert.ok(dup.errors.some((e) => /撞名/.test(e) && /已安裝/.test(e)), dup.errors.join('；'));
  for (const id of ['Bad', '9x', 'a'.repeat(32), 'has space', '']) {
    const r = await packs.validatePack(fresh({ id, claudeName: id }));
    assert.equal(r.ok, false, id); assert.ok(r.errors.some((e) => /格式/.test(e)), `${id}：${r.errors.join('；')}`);
  }
});

test('AC4.5 Claude 端名稱不等於包 id 時拒絕安裝', async () => {
  const dir = fresh({ claudeName: 'other' });
  const r = await packs.validatePack(dir);
  assert.equal(r.ok, false); assert.ok(r.errors.some((e) => e.includes('other') && /必須等於包 id/.test(e)), r.errors.join('；'));
  const calls = [];
  plugins.useFakeCli((args) => { calls.push(args); return { code: 0, out: '[]' }; });
  try {
    await assert.rejects(packs.installPack(dir, { confirm: true }), /必須等於包 id/);
    assert.equal(calls.length, 0, '假 claude 沒收到任何呼叫');
    assert.ok(!fs.existsSync(path.join(packs.PACKS_DIR, 'sample-pack')), 'packs/ 沒寫入');
  } finally { plugins.useFakeCli(null); }
});


// ── S6：本機資料夾安裝、移除、overworkbench-user marketplace、registry reload ──
const { fakeClaude, miniApp } = await import('./t011-helpers.js');
const { settings } = await import('../core/settings.js');
const MK = () => path.join(packs.PACKS_DIR, '.claude-plugin', 'marketplace.json');
const mkNames = () => (fs.existsSync(MK()) ? JSON.parse(fs.readFileSync(MK(), 'utf8')).plugins.map((p) => p.name) : []);
const LIST = ['plugin', 'marketplace', 'list', '--json'];
const listReply = (entries) => ({ when: LIST, reply: { out: entries } });
const ok = { code: 0, out: { ok: true } };
const gone = (p) => fs.renameSync(p, path.join(ROOT, 'recycled-' + path.basename(p) + '-' + Date.now()));
const removeAll = async () => { for (const id of packs.installedIds()) await packs.removePack(id, { recycle: async (p) => gone(p) }); };

test('AC5.1 從本機資料夾安裝到 cc-client/packs 並登記 marketplace', async () => {
  await removeAll();
  const fc = fakeClaude([listReply([])]);
  plugins.useFakeCli(fc);
  try {
    const src = fresh();
    const pv = await packs.previewPack(src);
    const r = await packs.confirmInstall(pv.previewId);
    assert.equal(r.id, 'sample-pack');
    const dest = path.join(CCH, 'cc-client', 'packs', 'sample-pack');
    assert.ok(fs.existsSync(path.join(dest, 'plugin.json')) && fs.existsSync(path.join(dest, 'claude', 'skills', 'say-hi', 'SKILL.md')), '整包複製到 packs/<id>/');
    assert.deepEqual(mkNames(), ['sample-pack'], 'marketplace.json 列出 name＝包 id');
    const mk = JSON.parse(fs.readFileSync(MK(), 'utf8'));
    assert.equal(mk.name, 'overworkbench-user'); assert.equal(mk.plugins[0].source, './sample-pack/claude');
    const seq = fc.seq();
    assert.equal(seq.length, 3, seq.join('\n'));
    assert.match(seq[0], /^plugin marketplace list --json$/);
    assert.ok(seq[1].startsWith(`plugin marketplace add ${packs.PACKS_DIR}`), seq[1]);
    assert.match(seq[2], /^plugin install sample-pack@overworkbench-user --scope user/);
    assert.equal((await settings.get()).plugins['sample-pack'], true, '安裝後預設開（D1）');
  } finally { plugins.useFakeCli(null); }
});

test('AC5.8 marketplace 已登記時改跑 update 不重複 add', async () => {
  // 已裝 sample-pack；marketplace list 回 overworkbench-user，登記路徑＝packs 路徑
  const fc = fakeClaude([listReply([{ name: 'overworkbench', path: plugins.MARKETPLACE_ROOT }, { name: 'overworkbench-user', path: packs.PACKS_DIR }])]);
  plugins.useFakeCli(fc);
  try {
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'second', claudeName: 'second' }))).previewId);
    const seq = fc.seq();
    assert.deepEqual(seq.map((x) => x.split(' --json')[0]), ['plugin marketplace list', 'plugin marketplace update overworkbench-user', 'plugin install second@overworkbench-user --scope user'], seq.join('\n'));
    assert.ok(!seq.some((x) => / add /.test(x)), '沒有 marketplace add');
    assert.deepEqual(mkNames().sort(), ['sample-pack', 'second']);
  } finally { plugins.useFakeCli(null); }
  // 登記路徑不同：先 remove 再 add（overworkbench 的登記不受影響，B18）
  const fc2 = fakeClaude([listReply([{ name: 'overworkbench', path: plugins.MARKETPLACE_ROOT }, { name: 'overworkbench-user', path: path.join(ROOT, 'elsewhere') }])]);
  plugins.useFakeCli(fc2);
  try {
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'third', claudeName: 'third' }))).previewId);
    const seq = fc2.seq().map((x) => x.split(' --json')[0]);
    assert.deepEqual(seq, ['plugin marketplace list', 'plugin marketplace remove overworkbench-user', `plugin marketplace add ${packs.PACKS_DIR}`, 'plugin install third@overworkbench-user --scope user'], seq.join('\n'));
    assert.ok(!seq.some((x) => x === 'plugin marketplace remove overworkbench'), '不動 overworkbench');
  } finally { plugins.useFakeCli(null); }
});

test('舊機器登記的是 cc-workbench-user：安裝、移除、開關都沿用舊名，不重新登記', async () => {
  const fc = fakeClaude([listReply([{ name: 'cc-workbench', path: plugins.MARKETPLACE_ROOT }, { name: 'cc-workbench-user', path: packs.PACKS_DIR }]), { when: (a) => a[1] === 'enable' || a[1] === 'disable', reply: ok }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'legacy', claudeName: 'legacy' }))).previewId);
    assert.deepEqual(fc.seq().map((x) => x.split(' --json')[0]), ['plugin marketplace list', 'plugin marketplace update cc-workbench-user', 'plugin install legacy@cc-workbench-user --scope user']);
    assert.equal(JSON.parse(fs.readFileSync(MK(), 'utf8')).name, 'overworkbench-user', '檔案寫新名；已登記的名稱不受影響（claude 2.1.294 實測）');
    fc.calls.length = 0;
    assert.equal((await togglePack(app, 'legacy', false)).ok, true);
    assert.ok(fc.seq().includes('plugin disable legacy@cc-workbench-user --scope user --json'), fc.seq().join('\n'));
    fc.calls.length = 0;
    await packs.removePack('legacy', { recycle: async (p) => gone(p) });
    assert.deepEqual(fc.seq(), ['plugin marketplace list --json', 'plugin uninstall legacy@cc-workbench-user --scope user --json']);
  } finally { plugins.useFakeCli(null); await app.close(); }
});

test('AC5.7 沒有 claude/ 的包不呼叫 claude 也不進 marketplace', async () => {
  const fc = fakeClaude([listReply([])]);
  plugins.useFakeCli(fc);
  try {
    const before = mkNames();
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'plain', claude: false }))).previewId);
    assert.ok(fs.existsSync(path.join(packs.PACKS_DIR, 'plain', 'plugin.json')));
    assert.equal(fc.calls.length, 0, '假 claude 沒收到任何呼叫');
    assert.deepEqual(mkNames(), before, 'marketplace.json 不列這個包');
    // 動作和配色照樣出現（包開著）
    const { allActions } = await import('../core/actions.js');
    assert.ok((await allActions('claude')).list.some((a) => a.id === 'plain-hello'), '動作出現');
    assert.ok(packs.packThemes(await settings.get()).some((t) => t.id === 'pack-plain-sunset'), '配色出現');
  } finally { plugins.useFakeCli(null); }
});

test('AC1.3 registry reload 後清單與 apiGate 規則跟著更新', async () => {
  const { registry } = plugins;
  const se = { pluginBase: 'full', plugins: { knowledge: false, plain: true }, agents: { claude: { enabled: true } } };
  const gate = plugins.apiGate(async () => se);
  const call = (url) => new Promise((resolve) => gate({ originalUrl: url, get: () => undefined }, { json: (b) => resolve(b) }, () => resolve('next')));
  const builtin = async () => [await call('/api/knowledge/x'), await call('/api/git/status'), await call('/api/vibe')];
  const g0 = await builtin();
  assert.ok(registry.list().some((m) => m.id === 'plain' && m.user), '已裝的包在清單裡');
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    assert.ok((await app.get('/api/plugins/registry')).list.some((m) => m.id === 'plain'));
    await packs.removePack('plain', { recycle: async (p) => gone(p) });
    assert.ok(!registry.list().some((m) => m.id === 'plain'), '移除後立即不在清單（removePack 會 reload）');
    assert.ok(!(await app.get('/api/plugins/registry')).list.some((m) => m.id === 'plain'));
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'plain', claude: false }))).previewId);
    assert.ok((await app.get('/api/plugins/registry')).list.some((m) => m.id === 'plain'), '安裝後立即出現，不必重啟');
    assert.deepEqual(await builtin(), g0, '內建 12 包的閘控結果不變');
  } finally { await app.close(); }
});

test('AC5.4 移除包走系統回收區並重新產生 marketplace', async () => {
  const fc = fakeClaude([{ when: ['plugin', 'uninstall'], reply: ok }]);
  plugins.useFakeCli(fc);
  const recycled = [];
  const rmCalls = [];
  const origRm = fs.rmSync, origRmP = fs.promises.rm;
  fs.rmSync = (...a) => { rmCalls.push(a[0]); return origRm(...a); };
  fs.promises.rm = (...a) => { rmCalls.push(a[0]); return origRmP(...a); };
  try {
    const dir = path.join(packs.PACKS_DIR, 'sample-pack');
    assert.ok(fs.existsSync(dir) && mkNames().includes('sample-pack'));
    await packs.removePack('sample-pack', { recycle: async (p) => { recycled.push(p); gone(p); } });
    assert.deepEqual(fc.seq(), ['plugin marketplace list --json', 'plugin uninstall sample-pack@overworkbench-user --scope user --json'], '先查實際登記名（查不到就用新名）再 uninstall');
    assert.deepEqual(recycled, [dir], '回收區收到 packs/<id> 的完整路徑');
    assert.ok(!mkNames().includes('sample-pack'), 'marketplace.json 不再列出');
    assert.ok(!('sample-pack' in (await settings.get()).plugins), 'settings.plugins 不再有這個鍵');
    assert.deepEqual(rmCalls, [], '沒有呼叫 fs.rm／rmSync');
  } finally { fs.rmSync = origRm; fs.promises.rm = origRmP; plugins.useFakeCli(null); }
});

test('AC5.5 回收區不支援時移除失敗且資料夾保留', async () => {
  const fc = fakeClaude([]);
  plugins.useFakeCli(fc);
  try {
    const dir = path.join(packs.PACKS_DIR, 'second');
    const { RECYCLE_UNSUPPORTED } = await import('../core/conversations.js');
    await assert.rejects(packs.removePack('second', { platform: 'linux' }), (e) => e.message === RECYCLE_UNSUPPORTED);
    assert.ok(fs.existsSync(path.join(dir, 'plugin.json')), 'packs/<id>/ 仍在');
    assert.equal(fc.calls.length, 0, '先判平台：沒有先去 uninstall Claude 端');
  } finally { plugins.useFakeCli(null); }
});

test('AC5.6 遠端裝置不能安裝更新移除使用者包', async () => {
  const fc = fakeClaude([]);
  plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  const before = fs.readdirSync(packs.PACKS_DIR).sort();
  try {
    const src = fresh({ id: 'remotepack', claudeName: 'remotepack' });
    for (const [p, b] of [['/api/plugins/packs/preview', { source: src }], ['/api/plugins/packs/install', { previewId: 'x' }], ['/api/plugins/packs/update', { id: 'second' }], ['/api/plugins/packs/update-confirm', { previewId: 'x' }], ['/api/plugins/packs/remove', { id: 'second' }]]) {
      const r = await app.post(p, b, { remote: true });
      assert.equal(r.status, 403, p); assert.equal(r.ok, false, p);
    }
    assert.deepEqual(fs.readdirSync(packs.PACKS_DIR).sort(), before, '沒有寫檔');
    assert.equal(fc.calls.length, 0, '沒有呼叫 claude');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC6.2 取消確認時不安裝', async () => {
  const fc = fakeClaude([listReply([])]);
  plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  const before = fs.readdirSync(packs.PACKS_DIR).sort();
  try {
    const pv = await app.post('/api/plugins/packs/preview', { source: fresh({ id: 'cancelme', claudeName: 'cancelme' }) });
    assert.equal(pv.ok, true, pv.error); assert.ok(pv.previewId);
    assert.equal(pv.preview.hooks.length, 1);
    const c = await app.post('/api/plugins/packs/cancel', { previewId: pv.previewId });
    assert.equal(c.ok, true);
    assert.deepEqual(fs.readdirSync(packs.PACKS_DIR).sort(), before, 'packs/ 沒有新檔');
    assert.ok(!fc.seq().some((x) => x.includes('install')), '假 claude 沒收到 install');
    const late = await app.post('/api/plugins/packs/install', { previewId: pv.previewId });
    assert.equal(late.ok, false, '取消後同一個預覽不能再安裝');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC7.3 使用者包不重複出現在其他插件清單', async () => {
  const fc = fakeClaude([{ when: ['plugin', 'list', '--json'], reply: { out: [
    { id: 'second@overworkbench-user', version: '1.0.0', scope: 'user', enabled: true },
    { id: 'cc-handoff@overworkbench', version: '1.0.7', scope: 'user', enabled: true },
    { id: 'postman@claude-plugins-official', version: '1.0.0', scope: 'user', enabled: true },
  ] } }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    const r = await app.get('/api/plugins/external');
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.list.map((x) => x.id), ['postman@claude-plugins-official'], '沒有 @overworkbench-user 或 @overworkbench');
    assert.throws(() => plugins.externalArgs({ id: 'second@overworkbench-user', scope: 'user' }, 'disable'), /使用者包.*卡片/);
  } finally { await app.close(); plugins.useFakeCli(null); }
});

// ── S7：Git 來源安裝與更新（git 經 packs.useFakeGit 注入；遠端 repo 用一個資料夾模擬，clone／pull 就是把它的內容抄過去）──
const REMOTE = path.join(ROOT, 'remote-repo');
let remoteRev = 1;
function fakeGit({ fail = null } = {}) {
  const calls = [];
  const fn = async (args, { cwd, timeout } = {}) => {
    calls.push({ args: [...args], cwd, timeout });
    if (fail && args[0] === fail.cmd) return fail.reply;
    if (args[0] === 'clone') {
      const dest = args[args.length - 1];
      fs.cpSync(REMOTE, dest, { recursive: true });
      fs.mkdirSync(path.join(dest, '.git'), { recursive: true }); fs.writeFileSync(path.join(dest, '.git', 'HEAD'), 'rev' + remoteRev);
      return { ok: true, out: '', err: '' };
    }
    if (args[0] === 'pull') {
      for (const f of fs.readdirSync(REMOTE)) fs.cpSync(path.join(REMOTE, f), path.join(cwd, f), { recursive: true, force: true });
      fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), 'rev' + remoteRev);
      return { ok: true, out: '', err: '' };
    }
    if (args[0] === 'rev-parse') return { ok: true, out: fs.readFileSync(path.join(cwd, '.git', 'HEAD'), 'utf8'), err: '' };
    return { ok: false, out: '', err: '未知 git 指令' };
  };
  fn.calls = calls;
  return fn;
}

test('AC5.2 從 Git 網址安裝走長任務並帶 branch', async () => {
  fs.rmSync(REMOTE, { recursive: true, force: true });
  makePack(REMOTE, { id: 'gitpack', claudeName: 'gitpack' });
  const fg = fakeGit(), fc = fakeClaude([listReply([])]);
  packs.useFakeGit(fg); plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    const r = await app.post('/api/plugins/packs/preview', { source: 'https://example.test/pack.git', branch: 'v1' });
    assert.equal(r.ok, true, r.error); assert.ok(r.job, 'Git 來源走 jobs 長任務');
    const j = await app.waitJob(r.job.id);
    assert.equal(j.status, 'done', j.error);
    const clone = fg.calls.find((c) => c.args[0] === 'clone');
    assert.ok(clone.args.includes('https://example.test/pack.git') && clone.args.includes('v1'), clone.args.join(' '));
    assert.ok(clone.args.indexOf('--branch') >= 0 && clone.args[clone.args.indexOf('--branch') + 1] === 'v1');
    assert.ok(clone.timeout > 0, '帶逾時');
    assert.ok(path.resolve(clone.args.at(-1)).startsWith(path.join(packs.PACKS_DIR, '.staging')), 'clone 到暫存資料夾');
    assert.ok(!fs.existsSync(path.join(packs.PACKS_DIR, 'gitpack')), '預覽階段還沒進 packs/<id>');
    assert.deepEqual(j.result.preview.hooks.map((h) => h.command), ['node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js']);
    const ins = await app.post('/api/plugins/packs/install', { previewId: j.result.previewId });
    const j2 = await app.waitJob(ins.job.id);
    assert.equal(j2.status, 'done', j2.error);
    assert.ok(fs.existsSync(path.join(packs.PACKS_DIR, 'gitpack', 'plugin.json')));
    assert.deepEqual(packs.metaOf('gitpack').source, { type: 'git', url: 'https://example.test/pack.git', branch: 'v1' });
    assert.ok(fc.seq().some((x) => x.startsWith('plugin install gitpack@overworkbench-user --scope user')), '之後流程與 AC5.1 相同');
    assert.equal(fg.calls.filter((c) => c.args[0] === 'clone').length, 1, '確認安裝不再 clone 第二次');
  } finally { await app.close(); packs.useFakeGit(null); plugins.useFakeCli(null); }
});

test('AC5.3 Git 下載失敗時不留下半套', async () => {
  const mkBefore = fs.existsSync(MK()) ? fs.readFileSync(MK(), 'utf8') : null;
  for (const reply of [{ ok: false, out: '', err: 'fatal: repository not found' }, { ok: false, out: '', err: '逾時', timedOut: true }]) {
    const fg = fakeGit({ fail: { cmd: 'clone', reply } }), fc = fakeClaude([]);
    packs.useFakeGit(fg); plugins.useFakeCli(fc);
    const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
    try {
      const r = await app.post('/api/plugins/packs/preview', { source: 'https://example.test/broken.git' });
      const j = await app.waitJob(r.job.id);
      assert.equal(j.status, 'error'); assert.match(j.error, /git clone 失敗/);
      assert.ok(j.error.includes(reply.err), j.error);
      assert.ok(!fs.existsSync(path.join(packs.PACKS_DIR, 'broken')), 'packs/<id>/ 不存在');
      const staging = path.join(packs.PACKS_DIR, '.staging');
      assert.deepEqual(fs.existsSync(staging) ? fs.readdirSync(staging) : [], [], '暫存也清掉');
      assert.equal(fs.existsSync(MK()) ? fs.readFileSync(MK(), 'utf8') : null, mkBefore, 'marketplace.json 沒變');
      assert.equal(fc.calls.length, 0, '沒呼叫 claude');
    } finally { await app.close(); packs.useFakeGit(null); plugins.useFakeCli(null); }
  }
  // 不支援的網址（ssh、其他協定）直接拒絕，不呼叫 git
  const fg = fakeGit(); packs.useFakeGit(fg);
  try {
    for (const u of ['git@github.com:a/b.git', 'ssh://example.test/x.git', 'file:///x', '-c core.x=1']) await assert.rejects(packs.previewGit(u), /https|本機/, u);
    assert.equal(fg.calls.length, 0);
  } finally { packs.useFakeGit(null); }
});

test('AC6.2 取消確認時不安裝（Git 來源：預覽的 clone 之後不再呼叫 git）', async () => {
  fs.rmSync(REMOTE, { recursive: true, force: true });
  makePack(REMOTE, { id: 'gitcancel', claudeName: 'gitcancel' });
  const fg = fakeGit(), fc = fakeClaude([listReply([])]);
  packs.useFakeGit(fg); plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    const j = await app.waitJob((await app.post('/api/plugins/packs/preview', { source: 'https://example.test/c.git' })).job.id);
    assert.equal(j.status, 'done', j.error);
    const n = fg.calls.length;
    assert.equal((await app.post('/api/plugins/packs/cancel', { previewId: j.result.previewId })).ok, true);
    assert.ok(!fs.existsSync(path.join(packs.PACKS_DIR, 'gitcancel')), 'packs/ 沒有新檔');
    assert.equal(fg.calls.length, n, '假 git 在預覽的 clone 之後沒有再收到呼叫');
    assert.ok(!fc.seq().some((x) => x.includes('install')), '假 claude 沒收到 install');
  } finally { await app.close(); packs.useFakeGit(null); plugins.useFakeCli(null); }
});

test('AC6.3 Git 更新時標出 hook 指令變動並需確認', async () => {
  // 已裝的 gitpack 有 1 條 SessionStart hook；遠端新版：改了那條的指令、新增 1 條 Stop hook
  remoteRev = 2;
  makePack(REMOTE, { id: 'gitpack', claudeName: 'gitpack', hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js --v2' }] }],
    Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/stop.js' }] }],
  } });
  const fg = fakeGit(), fc = fakeClaude([listReply([{ name: 'overworkbench-user', path: packs.PACKS_DIR }])]);
  packs.useFakeGit(fg); plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  const hooksFile = path.join(packs.PACKS_DIR, 'gitpack', 'claude', 'hooks', 'hooks.json');
  const before = fs.readFileSync(hooksFile, 'utf8');
  try {
    const up = await app.post('/api/plugins/packs/update', { id: 'gitpack' });
    assert.equal(up.ok, true, up.error);
    const j = await app.waitJob(up.job.id);
    assert.equal(j.status, 'done', j.error);
    const d = j.result.diff.hooks;
    const changed = d.find((h) => h.status === 'changed'), added = d.find((h) => h.status === 'added');
    assert.deepEqual([changed.event, changed.old, changed.command], ['SessionStart', 'node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js', 'node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js --v2'], '改過的那條標成變更，列出新舊指令全文');
    assert.deepEqual([added.event, added.command], ['Stop', 'node ${CLAUDE_PLUGIN_ROOT}/hooks/stop.js'], '新增的那條標成新增');
    assert.ok(!fg.calls.some((c) => c.args[0] === 'pull'), '預覽時還沒 pull');
    // 取消：包內容不變
    await app.post('/api/plugins/packs/cancel', { previewId: j.result.previewId });
    assert.equal(fs.readFileSync(hooksFile, 'utf8'), before, '取消時包內容不變');
    assert.ok(!fg.calls.some((c) => c.args[0] === 'pull'));
    // 再預覽一次，確認才 pull 並套用
    const j2 = await app.waitJob((await app.post('/api/plugins/packs/update', { id: 'gitpack' })).job.id);
    const c2 = await app.waitJob((await app.post('/api/plugins/packs/update-confirm', { previewId: j2.result.previewId })).job.id);
    assert.equal(c2.status, 'done', c2.error);
    const pull = fg.calls.find((c) => c.args[0] === 'pull');
    assert.ok(pull && path.resolve(pull.cwd) === path.join(packs.PACKS_DIR, 'gitpack') && pull.timeout > 0, '確認後在包資料夾 pull（帶逾時）');
    assert.match(fs.readFileSync(hooksFile, 'utf8'), /stop\.js/, '套用了新版');
    assert.equal(packs.metaOf('gitpack').pack.hooks.length, 2);
  } finally { await app.close(); packs.useFakeGit(null); plugins.useFakeCli(null); }
});

// ── S8：設定 → 插件的使用者包卡片、安裝預覽框、開關同步 Claude 端、包配色 ──
const fe = await import('../web/js/packs-map.js');
const togglePack = async (app, id, on) => app.post('/api/plugins/toggle', { id, on });

test('AC6.1 安裝前預覽列出 hook 指令全文且尚未寫檔', async () => {
  const LONG = 'node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js --a ' + 'very-long-argument-'.repeat(12) + 'end';
  const fc = fakeClaude([]); plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  const before = fs.readdirSync(packs.PACKS_DIR).sort();
  try {
    const pv = await app.post('/api/plugins/packs/preview', { source: fresh({ id: 'preview-pack', claudeName: 'preview-pack', hooks: { SessionStart: [{ hooks: [{ type: 'command', command: LONG }] }] } }) });
    assert.equal(pv.ok, true, pv.error);
    const p = pv.preview;
    assert.deepEqual(p.actions.map((a) => a.name), ['打招呼', '列待辦']);
    assert.deepEqual(p.themes.map((t) => t.name), ['夕陽']);
    assert.deepEqual(p.skills, ['say-hi']);
    assert.deepEqual(p.hooks, [{ event: 'SessionStart', matcher: '', command: LONG }], 'hook 事件名與指令全文');
    // 確認框的內容（web/js/packs-map.js 的 previewSections，設定頁照它畫）：每一項都在、指令沒被截斷
    const secs = fe.previewSections(p);
    const flat = secs.flatMap((s) => s.items.map((it) => it.text));
    for (const want of ['打招呼', '列待辦', '夕陽', 'say-hi', LONG]) assert.ok(flat.some((t) => t.includes(want)), `確認框列出 ${want.slice(0, 20)}`);
    const hk = secs.find((s) => s.key === 'hooks');
    assert.equal(hk.items[0].event, 'SessionStart'); assert.equal(hk.items[0].mono, true); assert.equal(hk.items[0].text, LONG);
    assert.deepEqual(fs.readdirSync(packs.PACKS_DIR).sort(), before, '這時 packs/ 底下沒有新檔');
    assert.equal(fc.calls.length, 0);
    await app.post('/api/plugins/packs/cancel', { previewId: pv.previewId });
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC7.1 使用者包在設定頁並列並標示「使用者」', async () => {
  const fc = fakeClaude([listReply([{ name: 'overworkbench-user', path: packs.PACKS_DIR }])]); plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'uipack', claudeName: 'uipack' }))).previewId);
    const list = (await app.get('/api/plugins')).list;
    const i = list.findIndex((m) => m.id === 'uipack');
    assert.ok(i >= 0 && list.slice(0, i).every((m) => !m.user || m.id < 'uipack') && list.filter((m) => !m.user).every((m) => list.indexOf(m) < i), '內建卡片之後');
    const card = fe.packCard(list[i]);
    assert.equal(card.userTag, '使用者');
    assert.match(card.appLine, /^使用者插件包，來源：/);
    // 開關寫入 settings.plugins[<包id>]；關掉後動作和配色從清單消失
    const { allActions } = await import('../core/actions.js');
    assert.ok((await allActions('claude')).list.some((a) => a.id === 'uipack-hello'));
    assert.ok(packs.packThemes(await settings.get()).some((t) => t.id === 'pack-uipack-sunset'));
    const off = await togglePack(app, 'uipack', false);
    assert.equal(off.ok, true, off.error);
    assert.equal((await settings.get()).plugins.uipack, false);
    assert.ok(!(await allActions('claude')).list.some((a) => a.id.startsWith('uipack-')), '動作消失');
    assert.ok(!packs.packThemes(await settings.get()).some((t) => t.id.startsWith('pack-uipack-')), '配色消失');
    assert.equal((await togglePack(app, 'uipack', true)).ok, true);
    assert.equal((await settings.get()).plugins.uipack, true);
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC7.2 只有 Git 來源的包有更新按鈕', async () => {
  const list = plugins.registry.list().filter((m) => m.user);
  const git = list.find((m) => m.source.type === 'git'), dir = list.find((m) => m.source.type === 'dir');
  assert.ok(git && dir, '一個 Git 來源、一個本機資料夾來源');
  assert.deepEqual(fe.packButtons(git), ['update', 'remove']);
  assert.deepEqual(fe.packButtons(dir), ['remove']);
  assert.deepEqual(fe.packButtons(plugins.registry.get('knowledge')), [], '內建插件沒有這兩顆');
});

test('AC7.5 使用者包開關同步 Claude 端 enable/disable', async () => {
  const fc = fakeClaude([{ when: (a) => a[1] === 'enable' || a[1] === 'disable', reply: ok }]); plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    const seen = [];
    assert.equal((await togglePack(app, 'uipack', false)).ok, true); seen.push((await settings.get()).plugins.uipack);
    assert.equal((await togglePack(app, 'uipack', true)).ok, true); seen.push((await settings.get()).plugins.uipack);
    assert.deepEqual(fc.seq().filter((x) => !x.startsWith('plugin marketplace list')), ['plugin disable uipack@overworkbench-user --scope user --json', 'plugin enable uipack@overworkbench-user --scope user --json']);
    assert.deepEqual(seen, [false, true]);
    // 不含 claude/ 的包開關時不呼叫 claude
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'noclaude', claude: false }))).previewId);
    fc.calls.length = 0;
    assert.equal((await togglePack(app, 'noclaude', false)).ok, true);
    assert.equal((await togglePack(app, 'noclaude', true)).ok, true);
    assert.equal(fc.calls.length, 0);
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC7.4 移除或關掉包時選用中的配色退回 dark', async () => {
  const fc = fakeClaude([{ when: () => true, reply: ok }]); plugins.useFakeCli(fc);
  const app = await miniApp([(await import('../server/routes/plugins.js')).default]);
  try {
    await settings.update((d) => { d.theme = 'pack-noclaude-sunset'; });
    assert.equal((await settings.get()).theme, 'pack-noclaude-sunset');
    await togglePack(app, 'noclaude', false);
    assert.equal((await settings.get()).theme, 'dark', '關掉包');
    await togglePack(app, 'noclaude', true);
    await settings.update((d) => { d.theme = 'pack-noclaude-sunset'; });
    await packs.removePack('noclaude', { recycle: async (p) => gone(p) });
    assert.equal((await settings.get()).theme, 'dark', '移除包');
    // 別包的配色不受影響
    await settings.update((d) => { d.theme = 'pack-uipack-sunset'; });
    await packs.confirmInstall((await packs.previewPack(fresh({ id: 'noclaude', claude: false }))).previewId);
    await packs.removePack('noclaude', { recycle: async (p) => gone(p) });
    assert.equal((await settings.get()).theme, 'pack-uipack-sunset');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC7.6 包配色選擇在重啟後保留', async () => {
  const { normalizeSettings } = await import('../core/settings.js');
  assert.equal(normalizeSettings({ theme: 'pack-uipack-sunset' }).theme, 'pack-uipack-sunset');
  for (const bad of ['pack-', 'pack-UI-x', 'pack-uipack', 'packx-uipack-sunset', 'pack-uipack-sun set']) assert.equal(normalizeSettings({ theme: bad }).theme, 'dark', bad);
  // 真的重啟：子行程用同一個 CC_HOME 起伺服器（走 normalizeSettings 讀設定檔），settings.theme 照舊
  await settings.update((d) => { d.theme = 'pack-uipack-sunset'; });
  const { execFileSync } = await import('node:child_process');
  const code = `const { start } = await import(${JSON.stringify(new URL('../server/index.js', import.meta.url).href)});
    const s = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
    const { settings } = await import(${JSON.stringify(new URL('../core/settings.js', import.meta.url).href)});
    process.stdout.write(JSON.stringify({ theme: (await settings.get()).theme })); await s.shutdown(); process.exit(0);`;
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, CC_HOME: CCH }, encoding: 'utf8', timeout: 60000 }));
  assert.equal(out.theme, 'pack-uipack-sunset');
  await settings.update((d) => { d.theme = 'dark'; });
});

// ── S9：範例包與打包說明 ──
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..');
const SAMPLE = path.join(REPO, 'examples', 'plugin-pack-sample');
const DOC = path.join(REPO, 'docs', 'AI', 'plugin-packs.md');
// 文件「## 禁止項」段落裡每一行開頭的 `鍵`
const docForbidden = () => {
  const md = fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n');
  const sec = md.split(/^## /m).find((s) => s.startsWith('禁止項')) || '';
  return [...sec.matchAll(/^- `([^`]+)`/gm)].map((m) => m[1]);
};

test('AC8.1 範例包可在假世界安裝成功', async () => {
  const fc = fakeClaude([listReply([])]); plugins.useFakeCli(fc);
  try {
    if (packs.installedIds().includes('sample-pack')) await packs.removePack('sample-pack', { recycle: async (p) => gone(p) });
    fc.calls.length = 0;
    const pv = await packs.previewPack(SAMPLE);
    assert.deepEqual(pv.preview.hooks, [{ event: 'SessionStart', matcher: '', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/x.js' }]);
    assert.equal(pv.preview.actions.length, 2); assert.equal(pv.preview.themes.length, 1); assert.deepEqual(pv.preview.skills, ['say-hi']);
    const r = await packs.confirmInstall(pv.previewId);
    assert.equal(r.id, 'sample-pack');
    assert.ok(fs.existsSync(path.join(packs.PACKS_DIR, 'sample-pack', 'claude', 'hooks', 'x.js')));
    assert.ok(fc.seq().some((x) => x.startsWith('plugin install sample-pack@overworkbench-user --scope user')));
    assert.equal((await settings.get()).plugins['sample-pack'], true);
    // 文件寫出格式、禁止項、安裝方式和 hook 預覽
    const md = fs.readFileSync(DOC, 'utf8');
    for (const h of ['## 格式', '## 禁止項', '## 安裝', '## hook 預覽']) assert.ok(md.includes(h), `文件有「${h}」`);
    assert.ok(md.includes('examples/plugin-pack-sample'), '文件指到範例包');
  } finally { plugins.useFakeCli(null); }
});

test('AC8.2 打包說明符合文件規則並列入 INDEX', () => {
  const md = fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n');
  assert.match(md, /^# .+\n\n- 涵蓋：/, 'docs/AI 的格式：標題＋「涵蓋」一行');
  const index = fs.readFileSync(path.join(REPO, 'docs', 'AI', 'INDEX.md'), 'utf8');
  assert.match(index, /\]\(plugin-packs\.md\)/, 'INDEX 連到新文件');
  const plug = fs.readFileSync(path.join(REPO, 'docs', 'AI', 'plugins.md'), 'utf8');
  assert.ok(plug.includes('registry') && plug.includes('plugin-packs.md'), 'plugins.md 已改寫閘控說明並指到打包說明');
});

test('AC8.3 文件禁止項與驗證拒絕清單一致', async () => {
  const listed = docForbidden();
  assert.deepEqual([...listed].sort(), packs.PACK_FORBIDDEN.map((f) => f.key).sort(), '文件列出的禁止項＝驗證函式的拒絕清單');
  for (const k of listed) {
    // 把範例包複製一份，依文件的每個禁止項做一個違規變體
    const dir = path.join(ROOT, 'variants', k.replace(/\W/g, '_'));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(SAMPLE, dir, { recursive: true });
    if (k === '*.js') fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)');
    else {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
      if (['menu', 'command', 'settings'].includes(k)) m.contributes = { [k]: ['x'] }; else m[k] = k === 'explicit' || k === 'defaultOn' ? true : ['x'];
      fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(m));
    }
    const r = await packs.validatePack(dir, { installedIds: [] });
    assert.equal(r.ok, false, `${k} 的變體應被拒絕`);
    assert.ok(r.errors.some((e) => e.includes(k === '*.js' ? 'app.js' : `「${k}」`)), `${k}：${r.errors.join('；')}`);
  }
});

test('AC13.1 新測試只碰假世界', () => {
  assert.ok(packs.PACKS_DIR.startsWith(CCH), `packs 在拋棄式 CC_HOME（${packs.PACKS_DIR}）`);
  assert.deepEqual(realList(), REAL_BEFORE, '真的 ~/.claude/cc-client/packs 與 cache/ 沒有新增項目');
});

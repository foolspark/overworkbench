// T-038 S2（R3）：掃描根常數拆成 features 根與 marketplace 根；manifest 缺漏大聲報錯、start 拒絕啟動；掃描根與鎖檔路徑單一來源。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-roots-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOTS = path.join(REPO, 'v2/core/plugin-roots.js');
const roots = await import('../core/plugin-roots.js');
const plugins = await import('../core/plugins.js');

/** 三條正規式：只抓字串字面值形式的掃描根或鎖檔路徑（AC3.3） */
export function rootLiteralErrors(src) {
  const res = [/['"`](?:\.\.\/)*v2\/plugins(?:[\/'"`])/, /['"`](?:\.\.\/)+plugins(?:[\/'"`])/, /['"`]features(?:\/|['"`]\s*[,)])/];
  const out = [];
  src.split(/\r?\n/).forEach((line, i) => { for (const re of res) if (re.test(line)) { out.push(`${i + 1}: ${line.trim()}`); break; } });
  return out;
}

test('AC3.1 features 根讀 manifest、marketplace 根讀 Claude 端，常數不依 cwd', async () => {
  assert.equal(roots.FEATURES_DIR, 'v2/plugins');
  assert.equal(roots.MARKETPLACE_DIR, 'v2/plugins');
  assert.equal(roots.FEATURES_ROOT, path.join(roots.REPO_ROOT, roots.FEATURES_DIR));
  assert.equal(roots.MARKETPLACE_ROOT, path.join(roots.REPO_ROOT, roots.MARKETPLACE_DIR));
  assert.equal(roots.REPO_ROOT, REPO);
  assert.equal(plugins.FEATURES_ROOT, roots.FEATURES_ROOT);
  assert.equal(plugins.MARKETPLACE_ROOT, roots.MARKETPLACE_ROOT);
  const all = plugins.registry.list();
  assert.equal(all.length, 12);
  for (const m of all) assert.equal(m.version, JSON.parse(fs.readFileSync(path.join(roots.FEATURES_ROOT, m.id, 'plugin.json'), 'utf8')).version, m.id);
  const want = { handoff: '1.0.18', devflow: '1.0.0', grill: '1.0.0', knowledge: '1.0.0' };
  for (const [id, v] of Object.entries(want)) {
    assert.equal(plugins.get(id).claude.version, v, id);
    assert.equal(JSON.parse(fs.readFileSync(path.join(roots.MARKETPLACE_ROOT, id, 'claude', '.claude-plugin', 'plugin.json'), 'utf8')).version, v);
  }
  // 假 claude CLI：安裝 argv 含 marketplace add <repo>/v2/plugins；registeredAt 以 marketplace 根比對
  const { fakeClaude } = await import('./t011-helpers.js');
  const none = async () => ({ handoff: { state: 'none', pluginId: 'cc-handoff@overworkbench', manualFound: [] } });
  const run = async (rows) => {
    const fc = fakeClaude([{ when: ['plugin', 'marketplace', 'list'], reply: { out: rows } }, { when: ['plugin', 'marketplace', 'add'], reply: { out: { outcome: 'ok', marketplace: 'overworkbench' } } }]);
    plugins.useFakeCli(fc);
    try { await plugins.claudeOp('handoff', 'install', { status: none }); } finally { plugins.useFakeCli(null); }
    return fc.seq().map((x) => x.split(' --json')[0]);
  };
  assert.deepEqual(await run([]), ['plugin marketplace list', `plugin marketplace add ${path.join(REPO, 'v2/plugins')}`, 'plugin install cc-handoff@overworkbench --scope user']);
  assert.deepEqual(await run([{ name: 'overworkbench', path: roots.MARKETPLACE_ROOT }]), ['plugin marketplace list', 'plugin install cc-handoff@overworkbench --scope user']);
  // 子行程：cwd 在 os.tmpdir() 也印出同樣的值
  const code = `import(${JSON.stringify(pathToUrl(ROOTS))}).then((m) => console.log(JSON.stringify([m.REPO_ROOT, m.FEATURES_ROOT, m.MARKETPLACE_ROOT])))`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: os.tmpdir(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [roots.REPO_ROOT, roots.FEATURES_ROOT, roots.MARKETPLACE_ROOT]);
});
const pathToUrl = (p) => new URL(`file:///${p.replace(/\\/g, '/')}`).href;

test('AC3.2 manifest 缺漏或 id 不符時大聲報錯且 start 拒絕啟動', async () => {
  const fake = fs.mkdtempSync(path.join(HOME, 'fake-features-'));
  fs.mkdirSync(path.join(fake, 'nomanifest'));
  fs.mkdirSync(path.join(fake, 'wrongid'));
  fs.writeFileSync(path.join(fake, 'wrongid', 'plugin.json'), JSON.stringify({ id: 'other', name: 'x', version: '1.0.0' }));
  fs.mkdirSync(path.join(fake, 'okpack'));
  fs.writeFileSync(path.join(fake, 'okpack', 'plugin.json'), JSON.stringify({ id: 'okpack', name: 'ok', version: '1.0.0' }));
  assert.deepEqual(plugins.listErrors(), [], '正式根下沒有錯誤');
  const lines = [];
  const orig = process.stderr.write;
  process.stderr.write = (s, ...a) => { lines.push(String(s)); return true; };
  const origWarn = console.warn, origErr = console.error;
  console.warn = (...a) => lines.push(a.join(' ') + '\n'); console.error = (...a) => lines.push(a.join(' ') + '\n');
  let ids, errs, started;
  try {
    plugins.useRoot(fake);
    ids = plugins.list().map((m) => m.id);
    errs = plugins.listErrors();
    const { start } = await import('../server/index.js');
    started = await start({ port: 0 }).then((s) => { s.shutdown(); return true; }, (e) => e);
  } finally { process.stderr.write = orig; console.warn = origWarn; console.error = origErr; plugins.useRoot(null); }
  assert.deepEqual(ids, ['okpack']);
  assert.deepEqual(errs.map((e) => ({ ...e })).sort((a, b) => a.dir.localeCompare(b.dir)), [{ dir: 'nomanifest', reason: 'missing-manifest' }, { dir: 'wrongid', reason: 'id-mismatch' }]);
  const text = lines.join('');
  assert.match(text, /\[plugins\] nomanifest: missing-manifest/);
  assert.match(text, /\[plugins\] wrongid: id-mismatch/);
  assert.ok(started instanceof Error, 'start() 要 reject');
  assert.match(started.message, /nomanifest/); assert.match(started.message, /missing-manifest/);
  assert.match(started.message, /wrongid/); assert.match(started.message, /id-mismatch/);
  assert.deepEqual(plugins.listErrors(), []);
  assert.equal(plugins.registry.list().length, 12);
  // 正式根下 start() 照常啟動
  const { start } = await import('../server/index.js');
  const srv = await start({ port: 0 });
  assert.ok(srv.url);
  srv.shutdown();
});

test('AC3.3 掃描根與鎖檔路徑單一來源（三種路徑字面值皆無）且內建撞名檢查照舊', async () => {
  assert.equal(rootLiteralErrors("path.join(root,'features')").length, 1);
  assert.equal(rootLiteralErrors("const f = 'docs/AI/features.md'; const m = { features: [] }; m.features").length, 0);
  assert.equal(rootLiteralErrors("fs.readdirSync('v2/plugins/')").length, 1);
  assert.equal(rootLiteralErrors("new URL('../plugins/', import.meta.url)").length, 1);
  for (const f of ['v2/core/packs.js', 'tools/features.mjs', 'v2/test/plugin-lock.js', 'v2/test/readme-plugins.test.js']) {
    assert.deepEqual(rootLiteralErrors(fs.readFileSync(path.join(REPO, f), 'utf8')), [], f);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'v2/core/packs.js'), 'utf8'), /^import[^\n]*from\s+['"]\.\/plugins\.js['"]/m);
  const lock = await import('./plugin-lock.js');
  assert.equal(lock.PLUGINS_DIR, roots.FEATURES_ROOT);
  assert.equal(path.resolve(lock.LOCK_FILE), path.join(roots.MARKETPLACE_ROOT, 'manifest-lock.json'));
  assert.equal(path.resolve(lock.LOCK_FILE), path.join(REPO, 'v2/plugins/manifest-lock.json'));
  const feat = fs.readFileSync(path.join(REPO, 'tools/features.mjs'), 'utf8');
  assert.match(feat, /path\.join\(root, FEATURES_DIR\)/);
  assert.match(feat, /path\.join\(root, MARKETPLACE_DIR, 'manifest-lock\.json'\)/);
  const ft = fs.readFileSync(path.join(REPO, 'v2/test/features-tool.test.js'), 'utf8');
  assert.match(ft, /FEATURES_DIR/);
  // 和內建撞名的使用者包照舊被拒
  const packs = await import('../core/packs.js');
  assert.equal(packs.builtinIds().length, 12);
  const pk = fs.mkdtempSync(path.join(HOME, 'pack-'));
  fs.writeFileSync(path.join(pk, 'plugin.json'), JSON.stringify({ id: 'feedback', name: 'x', version: '1.0.0' }));
  const r = await packs.validatePack(pk, { installedIds: [] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /撞名/.test(e) && e.includes('feedback')), r.errors.join('；'));
});

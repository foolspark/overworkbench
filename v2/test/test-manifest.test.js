// 守門（#132）：npm test 經 tools/test.mjs 自動收集 v2/test/*.test.js，新增的測試不用登記也會跑；
// 刻意不跑的檔寫進 tools/test.mjs 的 EXCLUDED 並註明原因。這裡也守執行器的挑選（模組／改動）與平行數。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { tierOf } from '../../tools/test-layers.mjs';
import { EXCLUDED, MAX_CONCURRENCY, PER_WORKER, RESERVE, allTests, autoConcurrency, parseArgs, selectTests } from '../../tools/test.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const onDisk = readdirSync(join(root, 'v2', 'test')).filter((f) => f.endsWith('.test.js'));
const listed = new Set(allTests(root).map((t) => t.slice('v2/test/'.length)));

test('npm test 走 tools/test.mjs；v2/test 下每個 *.test.js 都會跑（或在 EXCLUDED 寫明原因）', () => {
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.test, 'node tools/test.mjs');
  const missing = onDisk.filter((f) => !listed.has(f) && !EXCLUDED.has(f));
  assert.deepEqual(missing, [], `npm test 不會跑：${missing.join(', ')}`);
});

test('EXCLUDED 沒有過期項目、每項都寫了原因', () => {
  const stale = [...EXCLUDED.keys()].filter((f) => !onDisk.includes(f));
  assert.deepEqual(stale, [], `EXCLUDED 過期：${stale.join(', ')}`);
  for (const [f, why] of EXCLUDED) assert.ok(String(why).trim(), `${f} 沒寫原因`);
});

test('執行器：平行數看可用記憶體，限制在 1～上限、不超過 CPU 數', () => {
  assert.equal(autoConcurrency(0, 16), 1);
  assert.equal(autoConcurrency(RESERVE + PER_WORKER * 3, 16), 3);
  assert.equal(autoConcurrency(RESERVE + PER_WORKER * 100, 16), MAX_CONCURRENCY);
  assert.equal(autoConcurrency(RESERVE + PER_WORKER * 100, 2), 2);
});

test('執行器：參數解析（模組、--changed、--list、平行數，其他交給 node --test）', () => {
  assert.deepEqual(parseArgs(['spec', '--changed', '--list', '--concurrency=2', '--test-name-pattern=x']),
    { mods: ['spec'], changedRef: 'HEAD', list: true, concurrency: 2, tier: null, pass: ['--test-name-pattern=x'] });
  assert.equal(parseArgs(['--changed=origin/main']).changedRef, 'origin/main');
});

test('執行器：依模組宣告、測試檔、改動檔挑測試；對不到測試的程式檔回報出來', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-test-runner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (f, s) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), s); };
  put('v2/core/a.js', 'export const a = 1;\n');
  put('v2/core/b.js', "import { a } from './a.js';\n");
  put('v2/core/lonely.js', '\n');
  put('v2/test/helper.js', "export * from '../core/b.js';\n");
  put('v2/test/a.test.js', "import { a } from '../core/a.js';\n");
  put('v2/test/b.test.js', "import './helper.js';\n");
  put('v2/test/text.test.js', "const src = readFileSync('v2/web/style.css', 'utf8');\n");
  put('v2/test/decl.test.js', '\n');
  const decls = [{ id: 'mod', files: ['v2/web/x.js'], tests: ['v2/test/decl.test.js'] }];
  const pick = (o) => selectTests({ root: dir, decls, ...o }).files.map((f) => f.slice('v2/test/'.length));
  assert.deepEqual(pick({ mods: ['mod', 'v2/test/a.test.js'] }), ['a.test.js', 'decl.test.js']);
  assert.throws(() => pick({ mods: ['nope'] }), /認不得/);
  assert.deepEqual(pick({ changed: ['v2/core/a.js'] }), ['a.test.js'], '只追測試直接 import 的檔，不追進 b.js 的相依');
  assert.deepEqual(pick({ changed: ['v2/core/b.js'] }), ['b.test.js'], '經 v2/test 輔助檔 import 也算');
  assert.deepEqual(pick({ changed: ['v2/web/style.css'] }), ['text.test.js'], '測試內文提到檔名');
  assert.deepEqual(pick({ changed: ['v2/web/x.js', 'v2/test/b.test.js'] }), ['b.test.js', 'decl.test.js']);
  assert.deepEqual(pick({ changed: ['docs/x.md'] }), []);
  assert.deepEqual(selectTests({ root: dir, decls, changed: ['v2/core/lonely.js'] }).unmapped, ['v2/core/lonely.js']);
  const all = selectTests({ root: dir, decls, changed: ['tools/test.mjs'] });
  assert.equal(all.all, true);
  assert.equal(all.files.length, 4);
});

// T-029 R13：新的切片工具與測試都要登記（spec 插件 module.json 的 files／tests；npm test 自動收集）
test('AC13.1 新 CLI 與測試都已登記', () => {
  const mod = JSON.parse(readFileSync(join(root, 'features', 'spec', 'module.json'), 'utf8'));
  const CLIS = ['preflight', 'evidence', 'related', 'ask', 'comm' + 'it', 'finish', 'verify'];
  for (const c of CLIS) assert.ok(mod.files.includes(`v2/core/spec/${c}-cli.js`), `files 少了 ${c}-cli.js`);
  assert.ok(mod.files.includes('v2/core/spec/toolchain/scope.js'), 'files 少了 scope.js');
  const NEW_TESTS = ['spec-scope', 'spec-preflight', 'spec-evidence', 'spec-related', 'spec-ask', 'spec-commit', 'spec-finish', 'spec-verify'];
  for (const t of NEW_TESTS) {
    assert.ok(mod.tests.includes(`v2/test/${t}.test.js`), `module.json tests 少了 ${t}`);
    assert.ok(listed.has(`${t}.test.js`), `npm test 不會跑 ${t}`);
  }
  // 會建 git commit 的新測試，第一個 import 都是 './fake-env.js'
  for (const t of ['spec-preflight', 'spec-evidence', 'spec-related', 'spec-ask', 'spec-commit', 'spec-finish', 'spec-verify']) {
    const first = readFileSync(join(root, 'v2', 'test', `${t}.test.js`), 'utf8').split(/\r?\n/).find((l) => /^import\s/.test(l));
    assert.match(first, /['"]\.\/fake-env\.js['"]/, `${t} 的第一個 import 不是 fake-env.js`);
  }
});

// T-037 R9：--tier 篩選（子行程只跑 --list，不啟動 node --test）
const runList = (...args) => spawnSync(process.execPath, ['tools/test.mjs', ...args, '--list'], { cwd: root, encoding: 'utf8' });
const listRows = (r) => r.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));

test('AC9.1 --tier 篩選並可與模組 id、--changed 取交集', () => {
  assert.equal(parseArgs(['--tier=unit']).tier, 'unit');
  for (const args of [['--tier=unit'], ['spec', '--tier=e2e'], ['--changed=HEAD~1', '--tier=integration']]) {
    const tier = args.find((a) => a.startsWith('--tier=')).slice(7);
    const r = runList(...args);
    assert.equal(r.status, 0, r.stderr);
    const rows = listRows(r);
    assert.ok(rows.length > 0 || args.includes('--changed=HEAD~1'), `${args.join(' ')} 要有結果`);
    for (const [p, t] of rows) { assert.equal(t, tier, `${p} 的層`); assert.equal(tierOf(p), tier); }
    const base = listRows(runList(...args.filter((a) => !a.startsWith('--tier='))));
    const want = base.filter(([p]) => tierOf(p) === tier).map(([p]) => p);
    assert.deepEqual(rows.map(([p]) => p), want, `${args.join(' ')} 要等於不帶 --tier 的選取與該層的交集`);
  }
});

test('AC9.2 認不得的層或模組 id 退出碼 2', () => {
  for (const [args, word] of [[['--tier=foo'], 'foo'], [['no-such-mod'], 'no-such-mod']]) {
    const r = runList(...args);
    assert.equal(r.status, 2);
    assert.ok(r.stderr.includes(word), `stderr 要點名 ${word}：${r.stderr}`);
    assert.equal(r.stdout.includes('# 跑'), false);
  }
});

test('AC9.3 不帶 --tier 時選取集合與標頭照舊', () => {
  const fx = JSON.parse(readFileSync(join(root, 'v2', 'test', 'fixtures', 't037', 'list-sets.json'), 'utf8'));
  const now = new Set(allTests(root));
  for (const [key, args] of [['none', []], ['spec', ['spec']]]) {
    const r = runList(...args);
    assert.equal(r.status, 0, r.stderr);
    const got = new Set(listRows(r).map(([p]) => p));
    for (const f of fx[key]) assert.ok(got.has(f), `${key}：少了 ${f}`);
    const old = new Set(fx[key]);
    for (const f of got) if (!old.has(f)) assert.ok(!fx.none.includes(f), `${key}：多了舊就存在的檔 ${f}`);
  }
  const ch = new Set(selectTests({ mods: [], changed: fx.changed.input }).files);
  for (const f of fx.changed.files) assert.ok(ch.has(f), `changed：少了 ${f}`);
  for (const f of ch) if (!fx.changed.files.includes(f)) assert.ok(!fx.none.includes(f), `changed：多了 ${f}`);
  assert.equal(selectTests({ changed: ['tools/test-layers.mjs'] }).all, true);
  assert.equal(selectTests({ changed: ['tools/test.mjs'] }).files.length, now.size);
  const hdr = spawnSync(process.execPath, ['tools/test.mjs', '--tier=none-such'], { cwd: root, encoding: 'utf8' });
  assert.equal(hdr.status, 2);
});

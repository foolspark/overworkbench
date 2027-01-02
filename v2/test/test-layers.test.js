// 測試分層守門（T-037 R8／R10）：每支測試恰好一層、層清單是葉節點、無參數 npm test 等於全部、安全底線守門測試不被層篩選漏掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXCLUDED, allTests } from '../../tools/test.mjs';
import { LAYERS, TIERS, tierOf, checkLayers } from '../../tools/test-layers.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');

// 掃描常數（開工時從 533c7cb 確認）：server 入口路徑與假／真 PTY、fake-claude 特徵
const SERVER_ENTRY = /server\/index(\.js)?['"`]/;
const E2E_MARKS = [SERVER_ENTRY, /fake-claude/, /ptyhost-fake-pty|fake-pty|FakePty/i, /real-pty/];
const INTEGRATION_MARKS = [
  /\b(spawn|spawnSync|execFile|execFileSync|execSync|fork)\s*\(/,
  /mkdtemp|tmpdir/,
  /-cli\.(c|m)?js|handoff-guard|issues-hint|[\\/]hooks?[\\/'"]/,
];
// Electron 自檢＝測試（含閉包）起 Electron 並帶 CC_BOOT_TEST；單純在字串或 process.env 裡提到不算
const ELECTRON_LAUNCH = /(spawn|spawnSync|execFile|execFileSync|fork)\s*\([^)]*electron/i;
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+)['"]/gm;

/** 測試檔加它在 v2/test 內的 import／require 閉包，合併成一份原始碼 */
function mergedSource(file) {
  const seen = new Set();
  const stack = [file];
  const parts = [];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (!f.startsWith('v2/test/')) continue;
    let text = '';
    try { text = read(f); } catch { continue; }
    parts.push(text);
    for (const m of text.matchAll(IMPORT_RE)) {
      const p = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
      if (/\.(m|c)?js$/.test(p) && !p.startsWith('..')) stack.push(p);
    }
  }
  return parts.join('\n');
}
/** 執行器的選取：無參數（npm test）＝allTests；帶 tier 只取該層（執行器尚未支援 --tier 前，用層清單等價地算） */
const selectByTier = (root, tier) => allTests(root).filter((f) => !tier || tierOf(f) === tier);
const any = (marks, s) => marks.some((r) => r.test(s));

test('AC8.1 每支測試恰好歸入一層且層清單是葉節點', () => {
  const files = allTests(REPO);
  assert.deepEqual(Object.keys(LAYERS).sort(), [...files].sort());
  assert.deepEqual(TIERS, ['unit', 'integration', 'e2e']);
  for (const [f, e] of Object.entries(LAYERS)) {
    assert.ok(TIERS.includes(e.tier), `${f} 的 tier 不屬於 TIERS`);
    if (e.loadSensitive !== undefined) {
      assert.ok(typeof e.loadSensitive.why === 'string' && e.loadSensitive.why.trim(), `${f} loadSensitive.why`);
      assert.ok(typeof e.loadSensitive.src === 'string' && e.loadSensitive.src.trim(), `${f} loadSensitive.src`);
    }
    if (e.slowMs !== undefined) assert.ok(Number.isInteger(e.slowMs) && e.slowMs > 0, `${f} slowMs`);
  }
  const src = read('tools/test-layers.mjs');
  const specs = [...src.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  for (const s of specs) assert.ok(s.startsWith('node:'), `層清單只能 import node: 內建模組：${s}`);
  assert.ok(!/test\.mjs|features\.mjs/.test(specs.join('\n')));
  assert.deepEqual(checkLayers({ files, layers: LAYERS }), []);
});

test('AC8.2 未登記的新測試照跑、歸 e2e 且守門要求補登', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-layers-'));
  try {
    fs.mkdirSync(path.join(root, 'v2', 'test'), { recursive: true });
    fs.writeFileSync(path.join(root, 'v2', 'test', 'new.test.js'), "import test from 'node:test';\ntest('x', () => {});\n");
    const files = allTests(root);
    assert.deepEqual(files, ['v2/test/new.test.js']);
    const errs = checkLayers({ files, layers: LAYERS });
    assert.ok(errs.some((e) => e.includes('new.test.js') && e.includes('請在 tools/test-layers.mjs 登記')), errs.join('\n'));
    assert.equal(tierOf('v2/test/new.test.js'), 'e2e');
    assert.ok(selectByTier(root, 'e2e').includes('v2/test/new.test.js'));
    assert.ok(selectByTier(root).includes('v2/test/new.test.js'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC8.3 各層依測試檔加 v2/test 內 import 閉包符合分層判準、e2e 不含 Electron 自檢', () => {
  for (const [f, e] of Object.entries(LAYERS)) {
    const s = mergedSource(f);
    assert.ok(!ELECTRON_LAUNCH.test(s), `${f}（含閉包）不該起 Electron 自檢`);
    if (e.note) continue;
    const isE2e = any(E2E_MARKS, s);
    const isInt = any(INTEGRATION_MARKS, s);
    if (e.tier === 'e2e') assert.ok(isE2e, `${f} 登記 e2e，但閉包沒有 server 入口／fake-claude／假或真 PTY 特徵`);
    else if (e.tier === 'integration') { assert.ok(!isE2e, `${f} 登記 integration，但閉包有 e2e 特徵`); assert.ok(isInt, `${f} 登記 integration，但閉包沒有子行程／暫存目錄／hook／CLI 特徵`); }
    else { assert.ok(!isE2e && !isInt, `${f} 登記 unit，但閉包有 e2e 或 integration 特徵`); }
  }
});

test('AC10.1 無參數 npm test 等於全部測試且發布流程不變少', () => {
  const all = allTests(REPO);
  const picked = selectByTier(REPO);
  assert.deepEqual([...picked].sort(), [...all].sort());
  const byTier = TIERS.map((t) => all.filter((f) => tierOf(f) === t));
  const union = byTier.flat();
  assert.equal(new Set(union).size, union.length, '三層不可重複');
  assert.deepEqual([...union].sort(), [...all].sort());
  assert.equal(JSON.parse(read('package.json')).scripts.test, 'node tools/test.mjs');
  for (const wf of ['.github/workflows/release.yml', '.github/workflows/ci.yml']) {
    const steps = read(wf).split(/\r?\n/).filter((l) => /\bnpm test\b/.test(l));
    assert.ok(steps.length >= 1, `${wf} 沒有 npm test 步驟`);
    for (const l of steps) assert.match(l.trim(), /^(- )?run: npm test\s*$/, `${wf} 的測試步驟不可帶參數：${l}`);
  }
  assert.equal(EXCLUDED.size, 0);
});

test('AC10.2 安全底線守門測試都在預設全跑範圍內且不被層篩選漏掉', () => {
  const guards = ['api', 'viewer', 'remote', 'quota-core', 'keystore', 'agent-auth', 'core', 'fake-world', 'public-gate']
    .map((n) => `v2/test/${n}.test.js`);
  const all = new Set(selectByTier(REPO));
  for (const g of guards) {
    assert.ok(Object.prototype.hasOwnProperty.call(LAYERS, g), `${g} 沒登記層`);
    assert.ok(all.has(g), `${g} 不在無參數選取內`);
    const inTiers = TIERS.filter((t) => allTests(REPO).filter((f) => tierOf(f) === t).includes(g));
    assert.equal(inTiers.length, 1, `${g} 應恰好出現在一種 --tier 選取，實際：${inTiers.join(',')}`);
  }
  const section = read('CLAUDE.md').split('## 安全底線')[1].split(/\n## /)[0];
  assert.equal((section.match(/^\d+\. /gm) || []).length, 7);
});

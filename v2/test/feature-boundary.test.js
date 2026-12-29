// T-038 S7（R4）：邊界守門。以解析後的落點判定 features/<a> 不 import features/<b>、v2/core 不 import features/。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FEATURES = path.join(REPO, 'features');
const CORE = path.join(REPO, 'v2', 'core');

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));

// 取出靜態 import／export from、動態 import()、字面量 require 的 specifier
export const specifiersOf = (src) => {
  const out = [];
  const res = [
    /\b(?:import|export)\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of res) for (const m of src.matchAll(re)) out.push(m[1]);
  return out;
};

const within = (file, dir) => { const r = path.relative(dir, file); return r !== '' && !r.startsWith('..') && !path.isAbsolute(r); };

// files：[{ file（絕對路徑）, src }]；回傳違規字串陣列
export const scanBoundary = (files, { featuresDir = FEATURES, coreDir = CORE } = {}) => {
  const bad = [];
  for (const { file, src } of files) {
    const owner = within(file, featuresDir) ? path.relative(featuresDir, file).split(path.sep)[0] : null;
    const inCore = within(file, coreDir);
    for (const spec of specifiersOf(src)) {
      if (!spec.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), spec);
      if (owner && within(target, featuresDir) && path.relative(featuresDir, target).split(path.sep)[0] !== owner) {
        bad.push(`${path.relative(REPO, file)} -> ${spec}：features/${owner} 不可引 features/${path.relative(featuresDir, target).split(path.sep)[0]}`);
      }
      if (inCore && (within(target, featuresDir) || target === featuresDir)) bad.push(`${path.relative(REPO, file)} -> ${spec}：v2/core 不可引 features/`);
    }
  }
  return bad;
};

const load = (dirs) => dirs.flatMap(walk).map((file) => ({ file, src: fs.readFileSync(file, 'utf8') }));

test('AC4.1 邊界守門：以解析後落點判定 features 不互引、core 不引 features，AC1.2 涵蓋 features', async () => {
  assert.ok(fs.existsSync(FEATURES), 'features/ 不存在：守門會變盲');
  const featFiles = walk(FEATURES);
  assert.ok(featFiles.length > 0, 'features/ 底下沒有 .js：守門會變盲');
  assert.ok(featFiles.some((f) => f.includes(`${path.sep}server${path.sep}`)), 'features/*/server 有檔可掃');
  const coreFiles = walk(CORE);
  assert.ok(coreFiles.length > 0, 'v2/core 沒有 .js');

  // 正式 repo 0 筆
  assert.deepEqual(scanBoundary(load([FEATURES, CORE])), []);

  // 假輸入 (1)：features/notes 引 features/handoff
  const f1 = scanBoundary([{ file: path.join(FEATURES, 'notes', 'server', 'x.js'), src: "import t from '../../handoff/lib/triage.js';" }]);
  assert.equal(f1.length, 1, '(1) 要報錯');
  // 動態 import 與 require 也要抓
  assert.equal(scanBoundary([{ file: path.join(FEATURES, 'notes', 'server', 'x.js'), src: "const m = await import('../../handoff/lib/triage.js'); const r = require('../../quota/server/quota.js');" }]).length, 2);
  // 同包內、指向 core 的不算違規
  assert.deepEqual(scanBoundary([{ file: path.join(FEATURES, 'notes', 'server', 'x.js'), src: "import a from '../lib/visualize.js'; import b from '../../../v2/core/store.js';" }]), []);

  // 假輸入 (2)：v2/core 以相對路徑指向 features/
  const f2 = scanBoundary([{ file: path.join(CORE, 'y.js'), src: "import x from '../../features/notes/lib/visualize.js';" }]);
  assert.equal(f2.length, 1, '(2) 要報錯');

  // registry.test.js 的 AC1.2 走訪根含 features（原始碼斷言：不存在就失敗，由 readdirSync 丟錯）
  const reg = fs.readFileSync(path.join(REPO, 'v2', 'test', 'registry.test.js'), 'utf8');
  assert.match(reg, /walk\(path\.join\(V2, '\.\.', 'features'\)\)/, 'AC1.2 走訪根要含 repo 根的 features');
  assert.match(reg, /含禁用舊閘控呼叫的假 features 檔/, 'registry 要有假 features 檔的負向測試');
});

// T-039 S1（R1）：spec 引擎三子系統的歸屬表與依賴規則守門（負向案例用假輸入，真實掃描目前全在根目錄所以是空集合）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OWNERS, SHARED, collectImports, scanSpecBoundary } from './spec-subsystems.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SPEC_DIR = path.join(REPO, 'v2', 'core', 'spec');

// 真實檔案：v2/core/spec 底下的 .js（report-theme/ 是範本資料夾，不是模組，不列入）
const realFiles = () => {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) { if (e.name !== 'report-theme') walk(path.join(d, e.name), `${rel}${e.name}/`); } else if (e.name.endsWith('.js')) out.push(`${rel}${e.name}`);
    }
  };
  walk(SPEC_DIR, '');
  return out.sort();
};

// A 組：7 筆違規（每種各一）＋每種允許情況各一
const A_FILES = [
  'flow/pipeline.js', 'toolchain/card.js', 'report/report.js',
  'store.js', 'git.js', 'cli-path.js', 'card-cli.js', 'finish-cli.js',
];
const A_IMPORTS = {
  'flow/pipeline.js': ['../toolchain/card.js', '../report/report.js', '../store.js', '../../brief.js'],
  'report/report.js': ['../toolchain/card.js', '../flow/pipeline.js', '../../issues.js'],
  'toolchain/card.js': ['../flow/pipeline.js', '../report/report.js', '../../agents.js', '../git.js'],
  'store.js': ['./flow/pipeline.js', './git.js'],
  'cli-path.js': ['./toolchain/card.js'],
  'card-cli.js': ['./toolchain/card.js', './flow/pipeline.js', './report/report.js', './finish-cli.js', './store.js'],
};
const A_EXPECT = [
  { file: 'flow/pipeline.js', spec: '../toolchain/card.js', rule: 'cross' },
  { file: 'flow/pipeline.js', spec: '../report/report.js', rule: 'cross' },
  { file: 'report/report.js', spec: '../toolchain/card.js', rule: 'cross' },
  { file: 'report/report.js', spec: '../flow/pipeline.js', rule: 'cross' },
  { file: 'toolchain/card.js', spec: '../flow/pipeline.js', rule: 'cross' },
  { file: 'store.js', spec: './flow/pipeline.js', rule: 'shared' },
  { file: 'cli-path.js', spec: './toolchain/card.js', rule: 'infra' },
];
const sortKey = (x) => `${x.file}|${x.spec}|${x.rule}`;
const sorted = (a) => [...a].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));

test('AC1.1 spec 子系統邊界：歸屬表與依賴規則抓得到跨子資料夾、共用層、基礎檔與解析失敗', () => {
  // 真實掃描：目前所有檔都在根目錄，或已搬完後依規則，都應該是空集合
  const files = realFiles();
  const imports = {};
  for (const f of files) imports[f] = collectImports(fs.readFileSync(path.join(SPEC_DIR, f), 'utf8'));
  assert.deepEqual(scanSpecBoundary({ files, imports }), []);

  // A 組：剛好 7 筆（5 cross、1 shared、1 infra），沒有 unresolved
  const a = scanSpecBoundary({ files: A_FILES, imports: A_IMPORTS });
  assert.equal(a.length, 7);
  assert.equal(a.filter((x) => x.rule === 'cross').length, 5);
  assert.equal(a.filter((x) => x.rule === 'shared').length, 1);
  assert.equal(a.filter((x) => x.rule === 'infra').length, 1);
  assert.equal(a.filter((x) => x.rule === 'unresolved').length, 0);
  assert.deepEqual(sorted(a), sorted(A_EXPECT));
  // 允許的情況都不報
  const hit = (file, spec) => a.some((x) => x.file === file && x.spec === spec);
  assert.equal(hit('toolchain/card.js', '../report/report.js'), false);
  for (const s of ['../../brief.js', '../../issues.js', '../../agents.js']) assert.equal(a.some((x) => x.spec === s), false);
  assert.equal(hit('flow/pipeline.js', '../store.js'), false);
  assert.equal(hit('toolchain/card.js', '../git.js'), false);
  assert.equal(hit('store.js', './git.js'), false);
  for (const s of A_IMPORTS['card-cli.js']) assert.equal(hit('card-cli.js', s), false);

  // B 組：flow 檔 import 不在 files 裡的 ./missing.js
  const b = scanSpecBoundary({ files: ['flow/pipeline.js'], imports: { 'flow/pipeline.js': ['./missing.js'] } });
  assert.deepEqual(b, [{ file: 'flow/pipeline.js', spec: './missing.js', rule: 'unresolved' }]);
});

test('AC1.1 歸屬表：40 支、15 支 *-cli.js 都在 root、共用五支在 root，report-theme 範本檔不在表上', () => {
  assert.equal(Object.keys(OWNERS).length, 40);
  const clis = Object.keys(OWNERS).filter((n) => n.endsWith('-cli.js'));
  assert.equal(clis.length, 15);
  assert.ok(clis.every((n) => OWNERS[n] === 'root'));
  assert.equal(SHARED.length, 5);
  assert.ok(SHARED.every((n) => OWNERS[n] === 'root'));
  assert.ok(Object.values(OWNERS).every((v) => ['root', 'flow', 'toolchain', 'report'].includes(v)));
  assert.equal(Object.values(OWNERS).filter((v) => v === 'flow').length, 11);
  assert.equal(Object.values(OWNERS).filter((v) => v === 'toolchain').length, 3);
  assert.equal(Object.values(OWNERS).filter((v) => v === 'report').length, 4);
  // theme.css／theme.js 不是模組：不在 OWNERS、不列入 files、掃描不報錯
  assert.equal('theme.js' in OWNERS, false);
  assert.equal('theme.css' in OWNERS, false);
  assert.equal(realFiles().some((f) => f.includes('report-theme/')), false);
});

test('AC1.1 collectImports：靜態、export from、動態 import() 都收，動態 import 組成 report 檔輸入後回報 cross', () => {
  const src = [
    "import a from './a.js';",
    "import { b } from '../b.js';",
    "export * from './c.js';",
    "import 'node:fs';",
    "const m = await import('../toolchain/card.js');",
  ].join('\n');
  assert.deepEqual(collectImports(src).sort(), ['../b.js', '../toolchain/card.js', './a.js', './c.js']);

  const dyn = collectImports("const m = await import('../toolchain/card.js')");
  assert.ok(dyn.includes('../toolchain/card.js'));
  const r = scanSpecBoundary({ files: ['report/x.js', 'toolchain/card.js'], imports: { 'report/x.js': dyn } });
  assert.deepEqual(r, [{ file: 'report/x.js', spec: '../toolchain/card.js', rule: 'cross' }]);
});

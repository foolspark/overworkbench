// T-039 S1（R1）：spec 引擎三子系統的歸屬表與依賴規則守門（負向案例用假輸入，真實掃描目前全在根目錄所以是空集合）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { OWNERS, SHARED, collectImports, scanSpecBoundary, checkSpecLayout } from './spec-subsystems.js';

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

// ── T-039 S2（AC1.2）：報告模組搬進 report/ ─────────────────────────────
test('AC1.2 報告模組位於 report/ 且根目錄無殘留、CLI 皆可載入', () => {
  for (const n of ['report.js', 'report-theme.js', 'usage.js', 'measure.js']) {
    assert.ok(fs.existsSync(path.join(SPEC_DIR, 'report', n)), `report/${n} 應存在`);
    assert.equal(fs.existsSync(path.join(SPEC_DIR, n)), false, `根目錄不該留 ${n}`);
  }
  for (const n of ['theme.css', 'theme.js']) assert.ok(fs.existsSync(path.join(SPEC_DIR, 'report', 'report-theme', n)), `report/report-theme/${n}`);
  assert.equal(fs.existsSync(path.join(SPEC_DIR, 'report-theme')), false, '根目錄不該留 report-theme/');
  // 歸屬表 owner 是 report 的檔，實際位置逐支一致
  const real = realFiles();
  for (const [name, owner] of Object.entries(OWNERS)) if (owner === 'report') assert.ok(real.includes(`report/${name}`), `${name} 應在 report/`);
  assert.deepEqual(real.filter((f) => f.startsWith('report/')).sort(), ['report/measure.js', 'report/report-theme.js', 'report/report.js', 'report/usage.js']);
  const imports = {};
  for (const f of real) imports[f] = collectImports(fs.readFileSync(path.join(SPEC_DIR, f), 'utf8'));
  assert.deepEqual(scanSpecBoundary({ files: real, imports }), []);

  // THEME_DIR 解析到 report/report-theme，讀得到 theme.css／theme.js；CC_REPORT_THEME_DIR 仍以它為準
  const url = pathToFileURL(path.join(SPEC_DIR, 'report', 'report-theme.js')).href;
  const probe = (extra) => {
    const env = { ...process.env, ...extra };
    if (!extra) delete env.CC_REPORT_THEME_DIR;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(url)}).then((m) => console.log(JSON.stringify({ dir: m.THEME_DIR })))`], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop()).dir;
  };
  const dir = probe(null);
  assert.equal(path.resolve(dir), path.join(SPEC_DIR, 'report', 'report-theme'));
  assert.ok(fs.existsSync(path.join(dir, 'theme.css')) && fs.existsSync(path.join(dir, 'theme.js')));
  const custom = path.join(REPO, 'no-such-theme-dir');
  assert.equal(path.resolve(probe({ CC_REPORT_THEME_DIR: custom })), custom);

  // B21：根目錄 15 支 *-cli.js 用 node 載入都不丟 ERR_MODULE_NOT_FOUND（只看載入錯誤，不要求結束碼）
  const clis = fs.readdirSync(SPEC_DIR).filter((f) => f.endsWith('-cli.js'));
  assert.equal(clis.length, 15);
  for (const c of clis) {
    const r = spawnSync(process.execPath, [path.join(SPEC_DIR, c), '--help'], { encoding: 'utf8', timeout: 20000, cwd: REPO, input: '' });
    const err = `${r.stderr || ''}${r.stdout || ''}`;
    assert.equal(/ERR_MODULE_NOT_FOUND|Cannot find module|requested module/.test(err), false, `${c} 載入失敗：${err.slice(0, 300)}`);
  }
  const ck = spawnSync(process.execPath, [path.join(SPEC_DIR, 'report-theme-cli.js'), '--check'], { encoding: 'utf8', cwd: REPO });
  // 走樣清單為空：結束碼 0、只印通過那一行，沒有「- 範本 CSS…（N）」清單列
  assert.equal(ck.status, 0);
  assert.ok(ck.stdout.includes('走樣檢查通過'));
  assert.equal(/^- /m.test(ck.stdout), false);
  assert.ok(fs.readFileSync(path.join(SPEC_DIR, 'report', 'report.js'), 'utf8').includes('v2/core/spec/report/report-theme/'));
});

// ── T-039 S3（AC1.3）：需求流程模組搬進 flow/ ───────────────────────────
test('AC1.3 需求流程模組位於 flow/ 且流程計數不變', async () => {
  const FLOW = ['pipeline', 'prompts', 'schemas', 'render', 'claude', 'rebase', 'recall', 'cross', 'patch', 'prefix', 'gapsync'].map((n) => `${n}.js`);
  for (const n of FLOW) {
    assert.ok(fs.existsSync(path.join(SPEC_DIR, 'flow', n)), `flow/${n} 應存在`);
    assert.equal(fs.existsSync(path.join(SPEC_DIR, n)), false, `根目錄不該留 ${n}`);
  }
  const real = realFiles();
  for (const [name, owner] of Object.entries(OWNERS)) if (owner === 'flow') assert.ok(real.includes(`flow/${name}`), `${name} 應在 flow/`);
  assert.deepEqual(real.filter((f) => f.startsWith('flow/')).sort(), FLOW.map((n) => `flow/${n}`).sort());
  const imports = {};
  for (const f of real) imports[f] = collectImports(fs.readFileSync(path.join(SPEC_DIR, f), 'utf8'));
  assert.deepEqual(scanSpecBoundary({ files: real, imports }), []);

  // 邊界：render 與 prompts 互相 import，兩者同在 flow/ → 載入成功
  assert.ok(imports['flow/render.js'].includes('./prompts.js') || imports['flow/prompts.js'].includes('./render.js'), 'render／prompts 在 flow/ 內互引');
  const P = await import(pathToFileURL(path.join(SPEC_DIR, 'flow', 'prompts.js')).href);
  const R = await import(pathToFileURL(path.join(SPEC_DIR, 'flow', 'render.js')).href);
  assert.equal(typeof R.renderSpec, 'function');
  // 失敗檢查點：提示詞首行仍以「［步驟 N／名稱］」開頭（假 claude 靠它辨識步驟）
  assert.match(String(P.scanPrompt.toString()), /［步驟 \d／/);

  // 失敗檢查點：例外清單、VERIFY_FILES、module.json、brief 宣告都改指新路徑
  const src = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
  const ex = src('v2/test/issue-line-single-source.test.js');
  assert.ok(ex.includes("file: 'v2/core/spec/flow/prefix.js'") && ex.includes("file: 'v2/core/spec/flow/pipeline.js'"));
  assert.ok(src('v2/test/rules.test.js').includes("'v2/core/spec/flow/render.js'"));
  const mod = JSON.parse(src('features/spec/module.json')).files;
  for (const n of ['pipeline', 'claude', 'render', 'gapsync', 'recall', 'cross', 'patch', 'rebase']) assert.ok(mod.includes(`v2/core/spec/flow/${n}.js`), `module.json files 含 flow/${n}.js`);
  for (const n of FLOW) assert.equal(mod.includes(`v2/core/spec/${n}`), false, `module.json files 不該留舊路徑 ${n}`);
  assert.ok(src('v2/modules/brief.module.json').includes('v2/core/spec/flow/pipeline.js'));

  // 失敗檢查點：repo 範圍找不到這 11 支的舊路徑引用（其他測試用的假輸入樣本除外）
  const re = `core/spec/(${FLOW.map((n) => n.replace('.js', '')).join('|')})\\.js`;
  const scope = ['v2', 'features', 'tools', 'electron', 'package.json', 'bin'];
  const g = spawnSync('git', ['grep', '-nE', re, '--', ...scope,':!v2/test/spec-subsystem-boundary.test.js', ':!v2/plugins/handoff/claude/scripts/issues-hint.cjs',':!v2/test/spec-rebase-detect.fixtures.js', ':!v2/test/spec-rebase-detect.test.js', ':!v2/test/spec-card.test.js'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(g.stdout.trim(), '', `仍有舊路徑引用：\n${g.stdout}`);

  // B21：根目錄 15 支 *-cli.js 仍可載入
  const clis = fs.readdirSync(SPEC_DIR).filter((f) => f.endsWith('-cli.js'));
  assert.equal(clis.length, 15);
  for (const c of clis) {
    const r = spawnSync(process.execPath, [path.join(SPEC_DIR, c), '--help'], { encoding: 'utf8', timeout: 20000, cwd: REPO, input: '' });
    const err = `${r.stderr || ''}${r.stdout || ''}`;
    assert.equal(/ERR_MODULE_NOT_FOUND|Cannot find module|requested module/.test(err), false, `${c} 載入失敗：${err.slice(0, 300)}`);
  }
});

// ── T-039 S4（AC1.4）：工具鏈模組搬進 toolchain/，位置和歸屬表逐支一致 ─────
test('AC1.4 v2/core/spec 每支檔案位置與歸屬表逐支一致', () => {
  // 失敗檢查點（假輸入）：多一支根目錄 x.js、少了 flow/pipeline.js、card.js 放在根目錄
  const good = Object.entries(OWNERS).map(([n, o]) => (o === 'root' ? n : `${o}/${n}`));
  assert.equal(good.length, 40);
  assert.deepEqual(checkSpecLayout(good), []);
  assert.ok(checkSpecLayout([...good, 'x.js']).some((r) => r.file === 'x.js' && r.problem === '未列入歸屬表'));
  assert.ok(checkSpecLayout(good.filter((f) => f !== 'flow/pipeline.js')).some((r) => r.file === 'pipeline.js' && r.problem === '缺檔'));
  assert.ok(checkSpecLayout(good.map((f) => (f === 'toolchain/card.js' ? 'card.js' : f))).some((r) => r.file === 'card.js' && r.problem === '位置不符'));
  assert.ok(checkSpecLayout(good.map((f) => (f === 'toolchain/card.js' ? 'flow/card.js' : f))).some((r) => r.file === 'flow/card.js' && r.problem === '位置不符'));

  // 正向：真實目錄回傳 []，表上 40 支都在
  const real = realFiles();
  assert.deepEqual(checkSpecLayout(real), []);
  assert.equal(real.length, 40);
  for (const n of ['card.js', 'scope.js', 'agent.js']) {
    assert.ok(fs.existsSync(path.join(SPEC_DIR, 'toolchain', n)), `toolchain/${n} 應存在`);
    assert.equal(fs.existsSync(path.join(SPEC_DIR, n)), false, `根目錄不該留 ${n}`);
  }
  assert.deepEqual(real.filter((f) => f.startsWith('toolchain/')).sort(), ['toolchain/agent.js', 'toolchain/card.js', 'toolchain/scope.js']);
  const imports = {};
  for (const f of real) imports[f] = collectImports(fs.readFileSync(path.join(SPEC_DIR, f), 'utf8'));
  assert.deepEqual(scanSpecBoundary({ files: real, imports }), []);
  assert.ok(imports['toolchain/card.js'].includes('../report/report.js'), 'toolchain→report 允許且 card 指向 report/');

  // 邊界：搬動檔案裡用 import.meta.url／__dirname 定位的只有這三支，各有守護斷言（report-theme：AC1.2；card：AC2.1；agent：AC2.2）
  const dirs = ['v2/core/spec/toolchain', 'v2/core/spec/report', 'v2/core/spec/flow'];
  const g = spawnSync('git', ['grep', '-lE', 'import\\.meta\\.url|__dirname', '--', ...dirs], { cwd: REPO, encoding: 'utf8' });
  assert.deepEqual(g.stdout.trim().split('\n').sort(), ['v2/core/spec/report/report-theme.js', 'v2/core/spec/toolchain/agent.js', 'v2/core/spec/toolchain/card.js']);

  // 失敗檢查點：repo 範圍找不到 card／scope／agent 的舊路徑引用（假輸入樣本除外）
  const re = 'core/spec/(card|scope|agent)\\.js';
  const roots = ['v2', 'features', 'tools', 'electron', 'package.json', 'bin'];
  const g2 = spawnSync('git', ['grep', '-nE', re, '--', ...roots, ':!v2/test/spec-subsystem-boundary.test.js', ':!v2/test/spec-scope.test.js', ':!v2/test/spec-rebase-detect.fixtures.js', ':!v2/test/spec-rebase-detect.test.js'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(g2.stdout.trim(), '', `仍有舊路徑引用：\n${g2.stdout}`);

  // module.json files 指向新路徑
  const mod = JSON.parse(fs.readFileSync(path.join(REPO, 'features/spec/module.json'), 'utf8')).files;
  for (const n of ['card', 'scope', 'agent']) {
    assert.ok(mod.includes(`v2/core/spec/toolchain/${n}.js`), `module.json files 含 toolchain/${n}.js`);
    assert.equal(mod.includes(`v2/core/spec/${n}.js`), false, `module.json files 不該留舊路徑 ${n}`);
  }

  // B21：根目錄 15 支 *-cli.js 仍可載入
  const clis = fs.readdirSync(SPEC_DIR).filter((f) => f.endsWith('-cli.js'));
  assert.equal(clis.length, 15);
  for (const c of clis) {
    const r = spawnSync(process.execPath, [path.join(SPEC_DIR, c), '--help'], { encoding: 'utf8', timeout: 20000, cwd: REPO, input: '' });
    const err = `${r.stderr || ''}${r.stdout || ''}`;
    assert.equal(/ERR_MODULE_NOT_FOUND|Cannot find module|requested module/.test(err), false, `${c} 載入失敗：${err.slice(0, 300)}`);
  }
});

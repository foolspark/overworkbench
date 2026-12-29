// T-037 S8：宣告與文件改寫成「單一來源（v2/web/js/issue-line.js）＋守門測試」，features.md 同步
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO, loadDecls, renderFeatures } from '../../tools/features.mjs';

const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const git = (args, cwd = REPO) => spawnSync('git', args, { cwd, encoding: 'utf8' });

const DOC_FILES = [
  'features/handoff/module.json',
  'v2/modules/plugins.module.json',
  'docs/AI/plugins.md',
  'v2/core/issues.js',
  'v2/plugins/handoff/claude/scripts/handoff-guard.cjs',
  'v2/plugins/handoff/claude/scripts/issues-hint.cjs',
];
// 待辦解析的舊說法：改成單一來源後不該再出現（字樣只對照這三個）
const OLD_PHRASES = ['兩處同步', '三處同步', '改一處要'];

test('AC7.1 宣告與文件改寫成單一來源且 features.md 同步', () => {
  const handoff = JSON.parse(read('features/handoff/module.json'));
  const plugins = JSON.parse(read('v2/modules/plugins.module.json'));
  for (const f of ['v2/web/js/issue-line.js', 'tools/gen-hook-parser.mjs']) assert.ok(handoff.files.includes(f), `handoff files 要含 ${f}`);
  for (const [name, inv] of [['handoff', handoff.invariants.join('\n')], ['plugins', plugins.invariants.join('\n')]]) {
    assert.match(inv, /ISSUE_RE/, `${name} 不變量保留 ISSUE_RE`);
    assert.match(inv, /ASK_HEAD_RE/, `${name} 不變量保留 ASK_HEAD_RE`);
    assert.match(inv, /單一來源/, `${name} 不變量寫單一來源`);
    assert.match(inv, /v2\/web\/js\/issue-line\.js/, `${name} 不變量指向 issue-line.js`);
    assert.match(inv, /守門測試/, `${name} 不變量寫守門測試`);
  }
  const md = read('docs/AI/plugins.md');
  const line = md.split('\n').find((l) => l.startsWith('- **待辦行格式**'));
  assert.ok(line, 'plugins.md 有待辦行格式那條');
  for (const s of ['單一來源', 'issue-line.js', 'ISSUE_RE', 'ASK_HEAD_RE', '守門']) assert.ok(line.includes(s), `plugins.md 待辦行格式要提到 ${s}`);
  const head = read('v2/core/issues.js').split('\n').slice(0, 12).join('\n');
  assert.match(head, /issue-line\.js/, 'issues.js 檔頭指向共用檔');
  for (const f of DOC_FILES) {
    const txt = read(f);
    for (const p of OLD_PHRASES) assert.ok(!txt.includes(p), `${f} 不該再出現「${p}」`);
  }
  // features.md 與 node tools/features.mjs 的輸出逐字相同
  assert.equal(read('docs/AI/features.md').replace(/\r\n/g, '\n'), renderFeatures(loadDecls()), 'features.md 與宣告不同步：跑 node tools/features.mjs');
});

test('AC7.2 每個改宣告引用檔的切片 commit 上 features.md 都同步', { timeout: 300000 }, (t) => {
  const base = git(['cat-file', '-t', '533c7cb']);
  if (base.status !== 0) return t.skip('找不到基準 commit 533c7cb（淺層 clone），待 CI 驗');
  const log = git(['log', '--format=%H%x09%s', '533c7cb..HEAD']);
  const found = {};
  for (const row of log.stdout.split('\n')) {
    const [h, s] = row.split('\t');
    const m = /\[(S[3458])\]/.exec(s || '');
    if (m && !found[m[1]]) found[m[1]] = h;
  }
  const need = ['S3', 'S4', 'S5'];
  for (const k of need) if (!found[k]) return t.skip(`找不到 ${k} 的 commit，待 CI 驗`);
  // 殘留檢查比對測試前後的 worktree 清單：使用者自己另開的 worktree 不算這支測試的殘留，這支加的一個都不能留
  const wtNow = () => git(['worktree', 'list', '--porcelain']).stdout.split('\n').filter((l) => l.startsWith('worktree ')).sort();
  const before = { head: git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout, st: git(['status', '--porcelain']).stdout, wt: wtNow() };
  const nm = path.join(REPO, 'node_modules');
  assert.ok(fs.existsSync(nm), '主工作區要有 node_modules');
  const wtList = Object.entries(found).sort();
  assert.ok(wtList.length >= 3);
  for (const [k, hash] of wtList) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `s8-${k}-`));
    const wt = path.join(dir, 'wt');
    const add = git(['worktree', 'add', '--detach', wt, hash]);
    assert.equal(add.status, 0, add.stderr);
    try {
      fs.symlinkSync(nm, path.join(wt, 'node_modules'), 'junction');
      const mdPath = path.join(wt, 'docs/AI/features.md');
      const committed = fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
      const gen = spawnSync(process.execPath, ['tools/features.mjs'], { cwd: wt, encoding: 'utf8' });
      assert.equal(gen.status, 0, `${k} features.mjs：${gen.stderr}`);
      assert.equal(fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n'), committed, `${k}（${hash.slice(0, 7)}）features.md 與重產結果不同`);
      const r = spawnSync(process.execPath, ['--test', 'v2/test/features-map.test.js'], { cwd: wt, encoding: 'utf8', env: { ...process.env, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1' } });
      assert.equal(r.status, 0, `${k} features-map.test.js 紅：${(r.stdout || '').slice(-1500)}`);
      assert.ok(!/ERR_MODULE_NOT_FOUND/.test(`${r.stdout}${r.stderr}`), `${k} 有 ERR_MODULE_NOT_FOUND`);
    } finally {
      try { fs.rmSync(path.join(wt, 'node_modules'), { force: true }); } catch { /* 連結已不在 */ }
      git(['worktree', 'remove', '--force', wt]);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout, before.head);
  assert.equal(git(['status', '--porcelain']).stdout, before.st);
  const left = wtNow();
  assert.deepEqual(left, before.wt, `worktree 殘留：${left.filter((l) => !before.wt.includes(l)).join(' | ')}`);
});

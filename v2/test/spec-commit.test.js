// node --test v2/test/spec-commit.test.js — T-029 R7：commit-cli 切片 commit（core/spec/commit-cli.js）。
// 全在拋棄式 git repo 跑，內容全是假的；絕不碰真 repo 的暫存區。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'commit-cli.js');
const ID = 'T-9';
const EV = `docs/specs/${ID}_evidence`;
const SPEC = `docs/specs/${ID}_x.md`;
const REPORT = `docs/specs/${ID}_報告.html`;

// 子行程的 git 要有身分、不簽章（hooksPath 已由 fake-env 指到空資料夾）
const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  [`GIT_CONFIG_KEY_${n}`]: 'commit.gpgsign', [`GIT_CONFIG_VALUE_${n}`]: 'false', GIT_CONFIG_COUNT: String(n + 1),
});

const specMd = (where) => `# 假需求\n\n## 影響地圖\n| 需求 | 碰到的地方 | 與舊行為的接觸面 | 風險 | 證據／信心 |\n|---|---|---|---|---|\n| R1 | ${where} | x | 低 | 讀到 |\n\n## 任務切片\n- **S2** 假 → AC2.1\n`;

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-commit-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const mk = (name, base) => {
  const proj = path.join(tmp, name);
  fs.mkdirSync(proj, { recursive: true });
  const put = (rel, s) => { const f = path.join(proj, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  const git = (...a) => execFileSync('git', ['-C', proj, '-c', 'core.quotePath=false', ...a], { encoding: 'utf8' }).trim();
  for (const [rel, s] of Object.entries(base)) put(rel, s);
  git('init', '-q'); git('config', 'core.autocrlf', 'false'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  const run = (...a) => spawnSync(process.execPath, [CLI, ID, 'S2', ...a], { cwd: proj, encoding: 'utf8', env: process.env });
  const lines = (s) => s.split(/\r?\n/).filter(Boolean);
  const staged = () => git('diff', '--cached', '--name-only').split(/\r?\n/).filter(Boolean);
  const files = (rev = 'HEAD') => git('show', '--name-only', '--format=', '--no-renames', rev).split(/\r?\n/).filter(Boolean).sort();
  const slice = (o) => put(`${EV}/slices/S2.json`, JSON.stringify({ slice: 'S2', status: 'done', ...o }));
  return { proj, put, git, run, lines, staged, files, slice };
};

const BASE = {
  'src/a.js': 'a\n', 'src/b.js': 'b\n', 'src/c.js': 'c\n', 'v2/test/a.test.js': 't\n', 'other.txt': 'o\n', 'ISSUES.md': 'i\n',
  [SPEC]: specMd('src/ , v2/test/a.test.js'), [REPORT]: '<html>1</html>\n',
};
const ALL = ['--part', 'all', '--title', 'feat(mp): 補 a'];
const handoff = (...p) => ({ files: p.map((x) => ({ path: x, symbols: [] })) });
const acs = (red, green, ev) => [
  { id: 'AC2.1', verdict: 'pass', mode: 'auto', evidence: ev, red, green },
  { id: 'AC2.2', verdict: 'pass', mode: 'auto', evidence: ev, red, green },
];

// 共用情境：本片改 src/a.js、v2/test/a.test.js，證據與旁檔都在，另有不該被帶走的三處改動
const scene = (name, extra = {}) => {
  const r = mk(name, { ...BASE, ...extra });
  r.put('src/a.js', 'a2\n'); r.put('v2/test/a.test.js', 't2\n');
  r.put(`${EV}/S2_red.txt`, 'red'); r.put(`${EV}/S2_red.txt.meta.json`, '{}');
  r.put(`${EV}/S2_green.txt`, 'green'); r.put(`${EV}/S2_green.txt.meta.json`, '{}');
  r.put(`${EV}/S2_manifest_green.txt`, 'm'); r.put(`${EV}/S2_manifest_green.txt.meta.json`, '{}');
  r.put(REPORT, '<html>2</html>\n');
  r.put('ISSUES.md', 'i2\n'); r.put(SPEC, `${specMd('src/ , v2/test/a.test.js')}改\n`);
  r.put(`${EV}/uloop-sample/s.json`, '{}');
  r.slice({ acs: acs('S2_red.txt', 'S2_green.txt', ['S2_green.txt']), handoff: handoff('src/a.js', 'v2/test/a.test.js') });
  return r;
};

test('AC7.1 commit-cli 只 add 列出的檔與本片證據並帶 AC 標記', () => {
  const r = scene('r71');
  const res = r.run(...ALL, '--why', '補 a');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.equal(res.stdout.trim(), r.git('rev-parse', '--short', 'HEAD'));
  assert.equal(r.git('log', '-1', '--format=%s'), 'feat(mp): [S2] 補 a');
  assert.equal(r.git('log', '-1', '--format=%b'), '補 a\n\n[T-9 AC2.1 AC2.2]');
  assert.deepEqual(r.files(), [
    `${EV}/S2_green.txt`, `${EV}/S2_green.txt.meta.json`, `${EV}/S2_manifest_green.txt`, `${EV}/S2_manifest_green.txt.meta.json`,
    `${EV}/S2_red.txt`, `${EV}/S2_red.txt.meta.json`, `${EV}/slices/S2.json`, REPORT, 'src/a.js', 'v2/test/a.test.js',
  ].sort());
  const st = r.git('status', '--porcelain', '--untracked-files=all');
  for (const p of ['ISSUES.md', SPEC, `${EV}/uloop-sample/s.json`]) assert.ok(st.includes(p), `${p} 仍是未 commit：${st}`);
  assert.deepEqual(r.staged(), []);
});

test('AC7.2 commit-cli 漏列改動或暫存區已有他檔時不 commit', () => {
  const a = scene('r72a');
  a.put('src/b.js', 'b2\n'); a.put('src/new/c.js', 'new\n');
  const head = a.git('rev-parse', 'HEAD');
  const ra = a.run(...ALL, '--why', '補 a');
  assert.equal(ra.status, 1);
  const la = a.lines(ra.stdout);
  assert.ok(la.includes('漏掉：src/b.js'), ra.stdout);
  assert.ok(la.includes('漏掉：src/new/c.js'), ra.stdout);
  assert.equal(a.git('rev-parse', 'HEAD'), head);
  assert.deepEqual(a.staged(), []);

  const b = scene('r72b');
  b.put('other.txt', 'o2\n'); b.git('add', 'other.txt');
  const headB = b.git('rev-parse', 'HEAD');
  const rb = b.run(...ALL, '--why', '補 a');
  assert.equal(rb.status, 1);
  assert.ok(b.lines(rb.stdout).includes('暫存區已有：other.txt'), rb.stdout);
  assert.equal(b.git('rev-parse', 'HEAD'), headB);
  assert.deepEqual(b.staged(), ['other.txt']);
});

test('AC7.3 commit-cli 多列或檔案不存在時不 commit', () => {
  const r = scene('r73');
  r.slice({ acs: acs('S2_red.txt', 'S2_green.txt', []), handoff: handoff('src/a.js', 'src/c.js', 'src/missing.js') });
  const head = r.git('rev-parse', 'HEAD');
  const res = r.run(...ALL, '--why', '補 a');
  assert.equal(res.status, 1);
  const l = r.lines(res.stdout);
  assert.ok(l.includes('多出：src/c.js'), res.stdout);
  assert.ok(l.includes('多出：src/missing.js'), res.stdout);
  assert.equal(r.git('rev-parse', 'HEAD'), head);
  assert.deepEqual(r.staged(), []);
});

test('AC7.4 commit-cli 處理 meta、已提交證據、刪檔與重跑', () => {
  const r = mk('r74', {
    ...BASE, [SPEC]: specMd('src/ , Assets/'),
    'Assets/X.prefab': 'x', 'Assets/X.prefab.meta': 'xm', 'Assets/Y.prefab': 'y', 'Assets/Y.prefab.meta': 'ym', 'src/old.js': 'old\n',
    [`${EV}/S2_red.txt`]: 'red',
  });
  r.put('Assets/X.prefab', 'x2'); r.put('Assets/Y.prefab', 'y2'); r.put('Assets/Y.prefab.meta', 'ym2');
  fs.rmSync(path.join(r.proj, 'src/old.js'));
  r.put('src/tmp.log', 'tmp');
  r.put(`${EV}/S2_green.txt`, 'green');
  r.slice({
    acs: [{ id: 'AC2.1', verdict: 'pass', mode: 'auto', evidence: 'S2_green.txt', red: 'S2_red.txt', green: 'S2_green.txt' }],
    handoff: handoff('Assets/X.prefab', 'Assets/Y.prefab', 'src/old.js'), tempFiles: ['src/tmp.log'],
  });
  const res = r.run('--part', 'all', '--title', 'feat(mp): 改 prefab', '--why', '改 prefab');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const short = r.git('rev-parse', '--short', 'HEAD');
  assert.equal(res.stdout.trim(), short);
  assert.deepEqual(r.files(), ['Assets/X.prefab', 'Assets/Y.prefab', 'Assets/Y.prefab.meta', `${EV}/S2_green.txt`, `${EV}/slices/S2.json`, 'src/old.js'].sort());
  assert.ok(r.git('status', '--porcelain', '--untracked-files=all').includes('src/tmp.log'));

  const again = r.run('--part', 'all', '--title', 'feat(mp): 改 prefab', '--why', '改 prefab');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout.trim(), `已 commit：${short}`);
  assert.equal(r.git('rev-parse', '--short', 'HEAD'), short);
});

test('commit-cli 中文檔名與 commit 失敗時還原暫存區', () => {
  const r = scene('r7x', { '文件/說明.js': 'z\n' });
  r.put('文件/說明.js', 'z2\n');
  r.slice({ acs: acs('S2_red.txt', 'S2_green.txt', []), handoff: handoff('src/a.js', 'v2/test/a.test.js', '文件/說明.js') });
  // 擋 commit 的 hook：只對這個 repo 生效（hooksPath 用 -c 在 repo 設定覆蓋）
  const hooks = path.join(r.proj, '.hooks');
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho 拒絕 >&2\nexit 1\n', { mode: 0o755 });
  r.git('config', 'core.hooksPath', hooks);
  // 環境變數的 hooksPath 優先於 repo 設定，所以這支用不帶它的環境
  const env = { ...process.env };
  const keys = Object.keys(env).filter((k) => /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(k));
  for (const k of keys) delete env[k];
  env.GIT_CONFIG_COUNT = '0';
  const head = r.git('rev-parse', 'HEAD');
  const bad = spawnSync(process.execPath, [CLI, ID, 'S2', ...ALL, '--why', '補 a'], { cwd: r.proj, encoding: 'utf8', env });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /還原暫存區/);
  assert.equal(r.git('rev-parse', 'HEAD'), head);
  assert.deepEqual(r.staged(), []);
  r.git('config', '--unset', 'core.hooksPath');
  const ok = r.run(...ALL, '--why', '補 a');
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.ok(r.files().includes('文件/說明.js'));
});

test('commit-cli --trailer 接在訊息最後一段，重跑仍判定已 commit', () => {
  const r = scene('rtr');
  const res = r.run(...ALL, '--why', '補 a', '--trailer', 'Co-Authored-By: X <x@x>', '--trailer', 'Refs: 1');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.equal(r.git('log', '-1', '--format=%s'), 'feat(mp): [S2] 補 a');
  assert.deepEqual(r.lines(r.git('log', '-1', '--format=%(trailers)')), ['Co-Authored-By: X <x@x>', 'Refs: 1']);
  const again = r.run(...ALL, '--why', '補 a', '--trailer', 'Co-Authored-By: X <x@x>');
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.match(again.stdout, /^已 commit：/);
});

test('CC-132 commit-cli handoff.files 有字串元素時報錯、不碰暫存區', () => {
  const r = scene('rstr');
  r.slice({ acs: acs('S2_red.txt', 'S2_green.txt', []), handoff: { files: ['src/a.js', { path: 'v2/test/a.test.js' }] } });
  const head = r.git('rev-parse', 'HEAD');
  const res = r.run(...ALL, '--why', '補 a');
  assert.equal(res.status, 1);
  assert.ok(r.lines(res.stdout).includes('handoff.files 第 1 個是字串：src/a.js'), res.stdout);
  assert.match(res.stderr, /\{ "path": "…", "what": "…" \}/);
  assert.equal(r.git('rev-parse', 'HEAD'), head);
  assert.deepEqual(r.staged(), []);
});

test('CC-132 commit-cli 切片完成那筆擋沒有缺口題號的 decisions，程式那筆不擋', () => {
  const r = scene('rdec');
  const base = { acs: acs('S2_red.txt', 'S2_green.txt', ['S2_green.txt']), handoff: handoff('src/a.js', 'v2/test/a.test.js') };
  r.slice({ ...base, decisions: [{ gap: 'GAP-1', text: '有題號' }, { q: 3, text: '有題號 q' }, { text: '自選做法沒登記', why: 'x' }] });
  const code = r.run('--part', 'code', '--title', 'feat(mp): 補 a', '--why', '補 a');
  assert.equal(code.status, 0, code.stderr + code.stdout);
  const head = r.git('rev-parse', 'HEAD');
  const docs = r.run('--part', 'docs');
  assert.equal(docs.status, 1);
  assert.deepEqual(r.lines(docs.stdout), ['decisions 第 3 筆沒有缺口題號：自選做法沒登記']);
  assert.match(docs.stderr, /ask-cli 加 GAP 題.*handoff\.notes/);
  assert.equal(r.git('rev-parse', 'HEAD'), head);
  assert.deepEqual(r.staged(), []);
  r.slice({ ...base, decisions: [{ gap: 'GAP-1', text: '有題號' }], handoff: { ...base.handoff, notes: ['自選做法沒登記：純實作細節'] } });
  const ok = r.run('--part', 'docs');
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
});

test('CC-132 commit-cli 不被別片未提交的檔與本片 notMine 擋下，其他漏掉照擋並提示 notMine', () => {
  const r = scene('rdraft');
  r.put('src/b.js', 'b2\n'); r.put('src/draft.md', 'S5 的草稿\n'); r.put('src/input.txt', '使用者放的輸入檔\n'); r.put('src/c.js', 'c2\n');
  r.put(`${EV}/slices/S5.json`, JSON.stringify({ slice: 'S5', status: 'partial', handoff: { files: [{ path: 'src/b.js' }] }, tempFiles: ['src/draft.md'] }));
  const bad = r.run(...ALL, '--why', '補 a');
  assert.equal(bad.status, 1);
  assert.deepEqual(r.lines(bad.stdout).sort(), ['漏掉：src/c.js', '漏掉：src/input.txt']);
  assert.match(bad.stderr, /notMine/);
  r.slice({ acs: acs('S2_red.txt', 'S2_green.txt', ['S2_green.txt']), handoff: handoff('src/a.js', 'v2/test/a.test.js', 'src/c.js'), notMine: ['src/input.txt'] });
  const ok = r.run(...ALL, '--why', '補 a');
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.ok(!r.files().some((p) => ['src/b.js', 'src/draft.md', 'src/input.txt', `${EV}/slices/S5.json`].includes(p)), r.files().join(','));
});

// 每片兩筆（render.js 的 commit 粒度）：code 只收程式＋測試、AC 標記在內文結尾；docs 收證據／切片 JSON／報告、AC 標記在標題尾端
test('commit-cli --part code 再 --part docs：每片兩筆、短標題補 [S<n>]、AC 在程式那筆內文結尾、證據那筆標題尾端', () => {
  const r = scene('rpart');
  const early = r.run('--part', 'docs');
  assert.equal(early.status, 1);
  assert.ok(r.lines(early.stdout).includes('程式還沒提交：src/a.js'), early.stdout);
  assert.match(early.stderr, /先跑 --part code/);
  assert.deepEqual(r.staged(), []);

  const code = r.run('--part', 'code', '--title', 'feat(mp): [T-9 S2] 語音加隊伍頻道', '--why', '分隊比賽要隔開兩隊語音。', '--trailer', 'Co-Authored-By: X <x@x>');
  assert.equal(code.status, 0, code.stderr + code.stdout);
  assert.equal(r.git('log', '-1', '--format=%s'), 'feat(mp): [S2] 語音加隊伍頻道');
  assert.equal(r.git('log', '-1', '--format=%B').trim(), 'feat(mp): [S2] 語音加隊伍頻道\n\n分隊比賽要隔開兩隊語音。\n\n[T-9 AC2.1 AC2.2]\n\nCo-Authored-By: X <x@x>');
  assert.deepEqual(r.files(), ['src/a.js', 'v2/test/a.test.js']);
  const again = r.run('--part', 'code', '--title', 'feat(mp): 語音加隊伍頻道', '--why', '分隊比賽要隔開兩隊語音。');
  assert.match(again.stdout, /^已 commit：/);

  const docs = r.run('--part', 'docs', '--trailer', 'Co-Authored-By: X <x@x>');
  assert.equal(docs.status, 0, docs.stderr + docs.stdout);
  assert.equal(r.git('log', '-1', '--format=%s'), 'docs(mp): [S2] 證據與報告 [T-9 AC2.1 AC2.2]');
  assert.equal(r.git('log', '-1', '--format=%b').trim(), 'S2 的證據、切片 JSON 與報告更新。\n\nCo-Authored-By: X <x@x>');
  assert.deepEqual(r.files(), [
    `${EV}/S2_green.txt`, `${EV}/S2_green.txt.meta.json`, `${EV}/S2_manifest_green.txt`, `${EV}/S2_manifest_green.txt.meta.json`,
    `${EV}/S2_red.txt`, `${EV}/S2_red.txt.meta.json`, `${EV}/slices/S2.json`, REPORT,
  ].sort());
  const st = r.git('status', '--porcelain', '--untracked-files=all');
  for (const p of ['ISSUES.md', SPEC, `${EV}/uloop-sample/s.json`]) assert.ok(st.includes(p), `${p} 仍是未 commit：${st}`);
});

test('commit-cli 標題格式、長度、AC 標記與缺參數一律擋下、不碰暫存區', () => {
  const r = scene('rtitle');
  const head = r.git('rev-parse', 'HEAD');
  const cases = [
    [['--part', 'code', '--title', '新增語音模式列舉', '--why', 'x'], /<類型>\(<範圍>\): 短說明/],
    [['--part', 'code', '--title', `feat(mp): ${'很'.repeat(31)}`, '--why', 'x'], /超過 30 字/],
    [['--part', 'code', '--title', 'feat(mp): 補 a [T-9 AC2.1]', '--why', 'x'], /不要自己帶/],
    [['--part', 'code', '--title', 'feat(mp): 補 a'], /--why/],
    [['--part', 'code', '--why', 'x'], /--title/],
  ];
  for (const [args, re] of cases) {
    const res = r.run(...args);
    assert.equal(res.status, 1, args.join(' '));
    assert.match(res.stderr, re, args.join(' '));
  }
  const noPart = r.run('--title', 'feat(mp): 補 a', '--why', 'x');
  assert.equal(noPart.status, 1);
  assert.match(noPart.stderr, /--part code\|docs\|all/);
  assert.equal(r.git('rev-parse', 'HEAD'), head);
  assert.deepEqual(r.staged(), []);
});

test('CC-141 docs/specs 被 .gitignore 忽略：每片只有程式那一筆、--part docs 略過、decisions 改在程式那筆擋、--why 自帶標記不重複', () => {
  const r = scene('rign', { '.gitignore': '/docs/specs/\n' });
  assert.equal(r.git('ls-files', 'docs'), '', '證據與 spec 沒被追蹤');
  const base = { acs: acs('S2_red.txt', 'S2_green.txt', ['S2_green.txt']), handoff: handoff('src/a.js', 'v2/test/a.test.js') };
  r.slice({ ...base, decisions: [{ text: '自選做法沒登記' }] });
  const head0 = r.git('rev-parse', 'HEAD');
  const loose = r.run('--part', 'code', '--title', 'feat(mp): 補 a', '--why', '補 a');
  assert.equal(loose.status, 1);
  assert.deepEqual(r.lines(loose.stdout), ['decisions 第 1 筆沒有缺口題號：自選做法沒登記']);
  assert.equal(r.git('rev-parse', 'HEAD'), head0);

  r.slice(base);
  const code = r.run('--part', 'code', '--title', 'feat(mp): 補 a', '--why', '補 a。[T-9 AC2.1 AC2.2]');
  assert.equal(code.status, 0, code.stderr + code.stdout);
  assert.equal(r.git('log', '-1', '--format=%b').trim(), '補 a。\n\n[T-9 AC2.1 AC2.2]');
  assert.deepEqual(r.files(), ['src/a.js', 'v2/test/a.test.js']);
  const head1 = r.git('rev-parse', 'HEAD');
  const docs = r.run('--part', 'docs');
  assert.equal(docs.status, 0, docs.stderr + docs.stdout);
  assert.match(docs.stdout, /^略過：docs\/specs 被 \.gitignore 忽略.*只有程式那一筆/);
  assert.equal(r.git('rev-parse', 'HEAD'), head1);
  assert.deepEqual(r.staged(), []);
});

test('CC-141 證據被忽略時 --part all：只有證據就略過，有其他檔只收其他檔', () => {
  const r = mk('rignall', { ...BASE, '.gitignore': '/docs/specs/\n', 'README.md': 'r\n' });
  r.put(`${EV}/S2_note.txt`, 'n');
  const acs1 = [{ id: 'AC2.1', verdict: 'pass', mode: 'auto', evidence: ['S2_note.txt'] }];
  r.slice({ acs: acs1, handoff: handoff(`${EV}/S2_note.txt`) });
  const head0 = r.git('rev-parse', 'HEAD');
  const skip = r.run('--part', 'all', '--title', 'docs(x): 量基準', '--why', '量基準');
  assert.equal(skip.status, 0, skip.stderr + skip.stdout);
  assert.match(skip.stdout, /^略過：.*沒有要 commit 的檔/);
  assert.equal(r.git('rev-parse', 'HEAD'), head0);

  r.put('README.md', 'r2\n');
  r.slice({ acs: acs1, handoff: handoff('README.md', `${EV}/S2_note.txt`) });
  const res = r.run('--part', 'all', '--title', 'docs(readme): 補說明', '--why', '補說明');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(r.files(), ['README.md']);
  assert.match(r.git('log', '-1', '--format=%B'), /\[T-9 AC2\.1\]/);
});

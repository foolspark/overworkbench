// node --test v2/test/spec-preflight.test.js — T-029 S2：preflight-cli 開工前檢查（拋棄式 git repo＋多個 worktree，不碰真的 repo）。
import './fake-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'preflight-cli.js');
const SPEC_NAME = 'T-9_假.md';
const sp = (n) => n.replace(/\\/g, '/');
const mk = (root, rel, body = rel) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const gitIn = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' }).trim();
const commit = (cwd, msg, files) => { for (const f of files) { mk(cwd, f, `${f}\n${Math.random()}`); } gitIn(cwd, 'add', ...files); gitIn(cwd, 'commit', '-q', '-m', msg); };
const run = (specPath) => {
  const r = spawnSync(process.execPath, [CLI, specPath], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout.replace(/\r/g, ''), err: r.stderr };
};
const specText = (base) => ['# 假 spec', '', `基準 commit：\`${base}\``, '', '## 影響地圖', '| 需求 | 碰到的地方 | 接觸面 | 風險 | 證據 |', '|---|---|---|---|---|', '| R1 | src/ | x | 低 | y |', ''].join('\n');

// 建 repo：commit0（含 src/seed.js）→ spec 入庫（spec 內寫 commit0 的 sha 當基準）
function newRepo(tmp, name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  gitIn(dir, 'init', '-q', '-b', 'main');
  commit(dir, 'seed', ['README.md', 'src/seed.js']);
  const base = gitIn(dir, 'rev-parse', 'HEAD');
  mk(dir, `docs/specs/${SPEC_NAME}`, specText(base));
  gitIn(dir, 'add', '-A'); gitIn(dir, 'commit', '-q', '-m', 'spec 入庫');
  return { dir, base, spec: path.join(dir, 'docs', 'specs', SPEC_NAME) };
}

let tmp;
// .native 才會展開 Windows 短檔名（CI 的 RUNNER~1）；git 回的 worktree 路徑是長檔名
before(() => { tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-preflight-'))); });
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 拋棄式 */ } });

test('AC2.1 preflight 只有本單標記 commit、本單文件與範圍外檔時通過', () => {
  const { dir, spec } = newRepo(tmp, 'r1');
  commit(dir, '做一片\n\n[T-9 AC1.1]', ['src/x.js']);
  commit(dir, 'docs only', ['docs/specs/T-9_evidence/e.txt', 'ISSUES.md']);
  mk(dir, 'other/z.txt');
  mk(dir, 'docs/specs/T-9_evidence/uloop-sample/s.json', '{}');
  const r = run(spec);
  assert.equal(r.out.trim(), '通過', r.err);
  assert.equal(r.code, 0);
});

test('AC2.2 preflight 他人 commit、未追蹤檔與中文檔名列為重疊，切片 JSON 列出的中斷殘留不算', () => {
  const { dir, spec } = newRepo(tmp, 'r2');
  commit(dir, '前一片 [T-9 AC1.1]', ['src/r.js']);
  commit(dir, '別人的改動', ['src/a.js']);
  mk(dir, 'src/r.js', 'changed');
  mk(dir, 'src/b.js'); mk(dir, 'src/說明.js'); mk(dir, 'src/new/c.js'); mk(dir, 'other/z.txt');
  mk(dir, 'docs/specs/T-9_evidence/slices/S2.json', JSON.stringify({ handoff: { files: [{ path: 'src/r.js', symbols: [] }] } }));
  mk(dir, 'docs/specs/T-9_evidence/slices/bad.json', '{壞掉');
  const r = run(spec);
  const lines = r.out.trim().split('\n');
  assert.equal(r.code, 2, r.err);
  assert.equal(lines[0], '重疊：');
  assert.deepEqual(lines.slice(1).sort(), ['src/a.js', 'src/b.js', 'src/new/c.js', 'src/說明.js'].sort());
  assert.ok(!r.out.includes('src/r.js') && !r.out.includes('other/'));
});

test('AC2.3 preflight 排除目前 worktree、檢查其他 worktree（含主 worktree 與 detached），排除本單標記與 HEAD 已有的 commit，跳過已刪 worktree', () => {
  const { dir, base, spec } = newRepo(tmp, 'r3');
  commit(dir, 'g 已在 HEAD 歷史', ['src/g.js']);
  const mkwt = (name, ...extra) => { const p = path.join(tmp, name); gitIn(dir, 'worktree', 'add', '-q', ...extra.map((x) => x.replace('<p>', p))); return p; };
  const wt = mkwt('wt', '-b', 'wt', '<p>');
  const det = mkwt('wtdet', '--detach', '<p>');
  const wt2 = mkwt('wt2', '-b', 'wt2', '<p>');
  const wt3 = mkwt('wt3', '-b', 'wt3', '<p>');
  const gone = mkwt('wtgone', '-b', 'wtgone', '<p>');
  commit(wt, '別人的 d', ['src/d.js']);
  mk(wt, 'src/c.js');
  commit(det, '別人的 e', ['src/e.js']);
  commit(wt2, '前一片 [T-9 AC1.1]', ['src/f.js']);
  fs.rmSync(gone, { recursive: true, force: true });
  mk(dir, 'src/m.js');
  const main = sp(dir), w = sp(wt);

  const r1 = run(spec);
  assert.equal(r1.code, 2, r1.err);
  const L1 = r1.out.trim().split('\n');
  assert.equal(L1[0], '重疊：');
  assert.ok(L1.includes(`${w}: src/c.js`), r1.out);
  assert.ok(L1.some((l) => l.includes('src/d.js')) && L1.some((l) => l.includes('src/e.js')), r1.out);
  assert.ok(L1.includes('src/m.js'), 'm.js 不帶前綴');
  assert.ok(!L1.some((l) => l.includes('src/f.js')), 'wt2 只有本單標記 commit');
  assert.ok(!L1.some((l) => l.startsWith(`${sp(wt2)}:`) || l.startsWith(`${sp(wt3)}:`)), 'wt2、wt3 沒有重疊');
  // g.js 在主 worktree 目前 HEAD 之後（基準之後的未標記 commit），照 (1) 列為不帶前綴；wt3 指向同一筆，不重複算成他人改動（規格缺口，見 ISSUES）
  assert.ok(L1.includes('src/g.js') && !L1.some((l) => l.includes('src/g.js') && l.includes(': ')));
  assert.ok(/wtgone/.test(r1.err), `stderr 要提到被刪掉的 worktree：${r1.err}`);

  // 情況二：在 wt 內用 wt 的 spec md
  const r2 = run(path.join(wt, 'docs', 'specs', SPEC_NAME));
  assert.equal(r2.code, 2, r2.err);
  const L2 = r2.out.trim().split('\n');
  assert.ok(L2.includes('src/c.js'), `c.js 以相對路徑列出：${r2.out}`);
  assert.ok(!L2.some((l) => l.startsWith(`${w}: `)), '目前 worktree 不帶前綴');
  assert.ok(L2.some((l) => l.startsWith(`${main}: `) && l.includes('src/m.js')), r2.out);
  assert.ok(base.length > 0);
});

test('AC2.4 preflight 工具失敗時結束碼 1', () => {
  const r1 = run(path.join(tmp, '不存在', 'T-9_x.md'));
  assert.equal(r1.code, 1);
  assert.ok(r1.err.length > 0 && !r1.out.includes('通過'));
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, SPEC_NAME), specText('abc1234'));
  const r2 = run(path.join(plain, SPEC_NAME));
  assert.equal(r2.code, 1);
  assert.ok(r2.err.length > 0 && !r2.out.includes('通過'));
});

// 接一個本機的假 origin（bare repo），origin/HEAD 指到 main
function withOrigin(dir) {
  const bare = `${dir}-origin.git`;
  gitIn(path.dirname(dir), 'clone', '-q', '--bare', dir, bare);
  gitIn(dir, 'remote', 'add', 'origin', bare);
  gitIn(dir, 'fetch', '-q', 'origin');
  gitIn(dir, 'remote', 'set-head', 'origin', 'main');
  return bare;
}

test('CC-141 preflight 在 main 上開工：從最新 origin/main 開 feat/<編號>，已有就切過去；main 有沒推的 commit 就擋', () => {
  const { dir, spec } = newRepo(tmp, 'rbr');
  withOrigin(dir);
  const r = run(spec);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), '通過');
  assert.match(r.err, /分支：在 main 上開工，已從 origin\/main 開分支 feat\/T-9/);
  assert.equal(gitIn(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feat/T-9');
  const again = run(spec);
  assert.equal(again.code, 0, again.err);
  assert.doesNotMatch(again.err, /分支：/, '已在功能分支上不再動');

  gitIn(dir, 'switch', '-q', 'main');
  assert.match(run(spec).err, /已切到既有分支 feat\/T-9/);
  gitIn(dir, 'switch', '-q', 'main');
  commit(dir, '本機直接 commit 到 main', ['other/x.txt']);
  const blocked = run(spec);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /本機 main 有 1 筆還沒推的 commit/);
  assert.equal(gitIn(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('CC-141 preflight 基準 commit 不在目前分支的歷史上：換成和 origin/main 的分岔點並改寫 spec 檔頭', () => {
  const { dir, spec } = newRepo(tmp, 'rbase');
  gitIn(dir, 'switch', '-q', '-c', 'old');
  commit(dir, '舊 main 上的 commit', ['other/old.txt']);
  const old = gitIn(dir, 'rev-parse', 'HEAD');
  gitIn(dir, 'switch', '-q', 'main');
  withOrigin(dir);
  const fork = gitIn(dir, 'rev-parse', '--short=7', 'HEAD');
  gitIn(dir, 'switch', '-q', '-c', 'feat/T-9');
  fs.writeFileSync(spec, `${specText(old)}下次先跑 \`git log ${old}..HEAD -- src/\`\n`);
  commit(dir, '做一片 [T-9 AC1.1]', ['src/x.js']);
  const r = run(spec);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), '通過');
  assert.match(r.err, new RegExp(`基準 commit：${old} 不在目前分支的歷史上.*已換成分岔點 ${fork}`));
  const text = fs.readFileSync(spec, 'utf8');
  assert.ok(text.includes(`基準 commit：\`${fork}\``) && text.includes(`git log ${fork}..HEAD`), text);
  assert.ok(!text.includes(old));
});

// T-017 S3：hooks:install／hooks:uninstall 與 .githooks/pre-commit 轉發（AC2.3～AC2.5）。
// 只在共用 clone helper 建的暫存 clone 裡操作；global 設定一律用 GIT_CONFIG_GLOBAL 指到暫存檔、
// 關掉 system 設定（安全底線第 6 條：不碰真的 repo 與使用者的 git 設定）。
// 違規 fixture 在執行期組字串（D25），這支檔本身不含違規字面值。
import './fake-env.js'; // 第一個載入（fake-world 守門）；它塞的 GIT_CONFIG_* 會在 gitEnv() 拿掉，改由各情境自己設定 hooksPath
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { cloneSkipReason, makeGateClone } from './public-gate-clone.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKUP = '.t014-prev-hookspath';
const COPY = ['package.json', 'tools/hooks.mjs', '.githooks/**', 'tools/public-gate/**'];
const TIMEOUT = 60000; // 逾時保護：轉發若遞迴，spawnSync 會在這裡被砍掉而不是卡住
const fwd = (p) => p.replace(/\\/g, '/');

// 拋棄式 git 環境：拿掉外層 GIT_*（例如在 hook 裡跑 npm test 時的 GIT_INDEX_FILE），global 指到暫存檔
function gitEnv(globalFile) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k];
  delete env.CC_T014_HOOK_ACTIVE;
  return { ...env, GIT_CONFIG_GLOBAL: globalFile, GIT_CONFIG_NOSYSTEM: '1' };
}
const run = (cmd, args, cwd, env, shell = false) => {
  // npm 在 Windows 是 .cmd，要經 shell；參數都是本檔寫死的常數，直接接成一行（避免 DEP0190）
  const r = shell
    ? spawnSync([cmd, ...args].join(' '), { cwd, env, encoding: 'utf8', timeout: TIMEOUT, shell: true })
    : spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: TIMEOUT });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), timedOut: r.error?.code === 'ETIMEDOUT' };
};
const COMMIT_CFG = ['-c', 'user.name=gate-test', '-c', 'user.email=gate-test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];

// 寫一支會在 mark 檔追加一行的 pre-commit
function markerHook(dir, mark) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'pre-commit');
  fs.writeFileSync(f, `#!/bin/sh\necho ran >> "${fwd(mark)}"\nexit 0\n`);
  fs.chmodSync(f, 0o755);
  return f;
}
const runs = (mark) => (fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean).length : 0);

// 建一個情境 clone：kind = local｜global｜default｜self
function makeCase(t, kind) {
  const c = makeGateClone({ repo: REPO, paths: COPY, prefix: `hooks-${kind}-` });
  t.after(c.cleanup);
  const globalFile = path.join(c.root, 'global.gitconfig');
  fs.writeFileSync(globalFile, '');
  const env = gitEnv(globalFile);
  const mark = path.join(c.root, `${kind}.mark`);
  const g = (...args) => run('git', args, c.dir, env);
  let prev = '無';
  if (kind === 'local') {
    const P = path.join(c.root, 'P');
    markerHook(P, mark);
    assert.equal(g('config', '--local', 'core.hooksPath', fwd(P)).status, 0);
    prev = fwd(P);
  } else if (kind === 'global') {
    const Q = path.join(c.root, 'Q');
    markerHook(Q, mark);
    assert.equal(g('config', '--global', 'core.hooksPath', fwd(Q)).status, 0);
  } else if (kind === 'default') {
    markerHook(path.join(c.dir, '.git', 'hooks'), mark);
  } else if (kind === 'self') {
    assert.equal(g('config', '--local', 'core.hooksPath', '.githooks').status, 0);
    prev = '.githooks';
  }
  const npm = (script) => run('npm', ['run', '--silent', script], c.dir, env, true);
  const local = () => { const r = g('config', '--local', '--get', 'core.hooksPath'); return r.status === 0 ? r.out.trim() : null; };
  const backupFile = () => path.join(path.resolve(c.dir, g('rev-parse', '--git-common-dir').out.trim()), 'hooks', BACKUP);
  const commitFile = (name, body) => {
    fs.writeFileSync(path.join(c.dir, name), body);
    g('add', '--', name);
    return run('git', [...COMMIT_CFG, 'commit', '-m', `test: ${name}`], c.dir, env);
  };
  const unstage = (name) => { g('rm', '-q', '--cached', '-f', '--', name); fs.rmSync(path.join(c.dir, name), { force: true }); };
  return { c, env, mark, g, npm, local, backupFile, commitFile, unstage, prev };
}

function skipIfNoGit(t) {
  const why = cloneSkipReason(REPO);
  if (why) { t.skip(why); return true; }
  return false;
}

test('AC2.3 hooks:install 備份原設定並轉發原本生效的 hook', (t) => {
  if (skipIfNoGit(t)) return;
  const evil = 'https://' + 'evil' + 'github.com/x';
  for (const kind of ['local', 'global', 'default']) {
    const k = makeCase(t, kind);
    const ins = k.npm('hooks:install');
    assert.equal(ins.status, 0, `${kind} install：${ins.out}`);
    assert.equal(k.local(), '.githooks', `${kind}：local core.hooksPath 要變成 .githooks`);
    assert.equal(fs.readFileSync(k.backupFile(), 'utf8').trim(), k.prev, `${kind}：備份要記原本的值`);

    const bad = k.commitFile('evil.txt', 'see ' + evil + '\n');
    assert.ok(!bad.timedOut, `${kind}：違規 commit 逾時`);
    assert.notEqual(bad.status, 0, `${kind}：違規 commit 要被擋：${bad.out}`);
    assert.ok(bad.out.includes('evil.txt:1 [url]'), `${kind}：輸出要含 file:line：${bad.out}`);
    assert.equal(runs(k.mark), 0, `${kind}：違規時原本的 hook 不執行`);
    k.unstage('evil.txt');

    const ok = k.commitFile('clean.txt', 'hello\n');
    assert.ok(!ok.timedOut, `${kind}：乾淨 commit 逾時`);
    assert.equal(ok.status, 0, `${kind}：乾淨 commit 要成功：${ok.out}`);
    assert.equal(runs(k.mark), 1, `${kind}：原本的 hook 要剛好執行一次`);
  }
  // 前一個 hooksPath 就是 .githooks：不遞迴，閘門只跑一次
  const s = makeCase(t, 'self');
  assert.equal(s.npm('hooks:install').status, 0);
  assert.equal(fs.readFileSync(s.backupFile(), 'utf8').trim(), '.githooks');
  const ok = s.commitFile('clean.txt', 'hello\n');
  assert.ok(!ok.timedOut, '指向自己時不可遞迴到逾時');
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.out.split('公開閘門 pre-commit：').length - 1, 1, `閘門只執行一次：${ok.out}`);
});

test('AC2.4 hooks:uninstall 還原備份或 unset 且重複安裝不覆蓋備份', (t) => {
  if (skipIfNoGit(t)) return;
  for (const kind of ['local', 'global', 'default']) {
    const k = makeCase(t, kind);
    assert.equal(k.npm('hooks:install').status, 0);
    if (kind === 'local') {
      assert.equal(k.npm('hooks:install').status, 0, '第二次安裝');
      assert.equal(k.local(), '.githooks');
      assert.equal(fs.readFileSync(k.backupFile(), 'utf8').trim(), k.prev, '重複安裝不覆蓋備份');
    }
    const un = k.npm('hooks:uninstall');
    assert.equal(un.status, 0, `${kind} uninstall：${un.out}`);
    if (kind === 'local') assert.equal(k.local(), k.prev, 'local：還原成 P');
    else assert.equal(k.local(), null, `${kind}：沒有 local 設定的要 unset`);
    assert.ok(!fs.existsSync(k.backupFile()), `${kind}：備份檔要刪掉`);
  }
});

test('AC2.5 沒有 install 生命週期 script 且 npm install 不改 git 設定', (t) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  const scripts = pkg.scripts || {};
  for (const k of ['prepare', 'preinstall', 'install', 'postinstall', 'preprepare', 'postprepare']) {
    assert.ok(!(k in scripts), `package.json 不可有 ${k} script`);
  }
  assert.ok(scripts['hooks:install'], '要有 hooks:install');
  assert.ok(scripts['hooks:uninstall'], '要有 hooks:uninstall');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-npm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  const globalFile = path.join(root, 'global.gitconfig');
  fs.writeFileSync(globalFile, '');
  const env = gitEnv(globalFile);
  assert.equal(run('git', ['init', '-q'], dir, env).status, 0);
  // 清空依賴（optionalDependencies 也清，避免 npm install 連網抓 node-pty）
  const copy = { ...pkg, dependencies: {}, devDependencies: {}, optionalDependencies: {} };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(copy, null, 2) + '\n');
  const cfg = () => run('git', ['config', '--local', '--list'], dir, env).out;
  const before = cfg();
  const r = run('npm', ['install', '--no-audit', '--no-fund'], dir, env, true);
  assert.equal(r.status, 0, `npm install：${r.out}`);
  assert.equal(cfg(), before, 'npm install 前後 git config --local --list 要相同');
});

// T-017 共用 clone helper（D40）：從 REPO 的 HEAD 建拋棄式 clone，把工作樹裡「還沒 commit 的工具」複製進去並 commit，
// 讓需要乾淨 git 狀態的測試（AC2.2 閘門、之後 S3 hooks、S4 匯出）在 clone 裡跑，不碰真的 repo。
// - REPO 沒有 .git（公開匯出樹）時呼叫端用 cloneSkipReason() 決定 skip（D24）
// - clone 裡的 git 一律把 core.hooksPath 指到空資料夾、關掉簽章：不跑使用者全域 hook（安全底線第 6 條）
// - 跑巢狀 node --test 時拿掉 NODE_TEST_CONTEXT，並設 CC_PG_NESTED=1 讓呼叫端擋遞迴
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

export const NESTED_ENV = 'CC_PG_NESTED';

export function cloneSkipReason(repo) {
  if (!fs.existsSync(path.join(repo, '.git'))) return 'REPO 沒有 .git（例如公開匯出樹），需要 git 歷史的測試略過（D24）';
  return null;
}

// paths：repo 根目錄起算的相對路徑清單；資料夾可寫成「dir」「dir/」或「dir/**」；工作樹沒有的路徑略過並記在 missing
export function makeGateClone({ repo, paths = [], prefix = 'pg-clone-' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = path.join(root, 'repo');
  const hooks = path.join(root, 'no-hooks');
  fs.mkdirSync(hooks);
  const cfg = ['-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false',
    '-c', 'user.name=gate-test', '-c', 'user.email=gate-test@example.com', '-c', 'core.autocrlf=false'];
  const git = (args, cwd = dir) => execFileSync('git', [...cfg, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  git(['clone', '-q', '--shared', '--no-checkout', repo, dir], root);
  git(['checkout', '-q', '--detach', head]);
  const copied = [];
  const missing = [];
  for (const raw of paths) {
    const rel = String(raw).replace(/\\/g, '/').replace(/\/\*\*$/, '').replace(/\/$/, '');
    const src = path.join(repo, rel);
    if (!fs.existsSync(src)) { missing.push(rel); continue; }
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
    copied.push(rel);
  }
  const commitAll = (msg) => { git(['add', '-A']); git(['commit', '-q', '--allow-empty', '-m', msg]); };
  commitAll('test: 複製工作樹的閘門工具');
  // 巢狀跑 node --test：回 { status, out }（stdout＋stderr）
  const runNodeTest = (file, extraEnv = {}) => {
    const env = { ...process.env, [NESTED_ENV]: '1', ...extraEnv };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', file], { cwd: dir, env, encoding: 'utf8', maxBuffer: 64 << 20 });
    return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, dir, head, copied, missing, git, commitAll, runNodeTest, cleanup };
}

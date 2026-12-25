#!/usr/bin/env node
// 開 release PR：從最新的 origin/main 開 release/x.y.z 分支，只改版號三處（package.json version、
// package-lock.json 最上層 version 與 packages[""].version）並 commit；release PR 合併進 main 後由 release.yml 發版。
// 用法：node tools/release.mjs <patch|minor|major|x.y.z> [--push]
//   不帶 --push 只在本機開分支並 commit，印出 push 與開 PR 的指令；帶 --push 直接 push 並用 gh 開 PR（對外動作，由人執行）
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 下一個版號：kind 是 patch／minor／major 或明確的 x.y.z（必須比 cur 新） */
export function nextVersion(cur, kind) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(cur);
  if (!m) throw new Error(`目前版號 ${cur} 不是 x.y.z`);
  const [maj, min, pat] = m.slice(1).map(Number);
  if (kind === 'patch') return `${maj}.${min}.${pat + 1}`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  if (kind === 'major') return `${maj + 1}.0.0`;
  const t = /^(\d+)\.(\d+)\.(\d+)$/.exec(kind || '');
  if (!t) throw new Error(`升版方式要是 patch、minor、major 或 x.y.z，收到 ${kind}`);
  const a = t.slice(1).map(Number);
  const newer = a[0] - maj || a[1] - min || a[2] - pat;
  if (newer <= 0) throw new Error(`指定的版號 ${kind} 沒有比目前的 ${cur} 新`);
  return kind;
}

/** 改版號三處，回傳新的檔案內容；格式和 npm 寫出的一致（兩格縮排、結尾換行），對不上就拒絕以免改到別的欄位。
 *  換行沿用原檔（Windows 開 autocrlf 時工作目錄是 CRLF） */
export function bumpFiles(pkgText, lockText, version) {
  const fmt = (obj) => JSON.stringify(obj, null, 2) + '\n';
  const lf = (t) => t.replace(/\r\n/g, '\n');
  const eol = (t, s) => (t.includes('\r\n') ? s.replace(/\n/g, '\r\n') : s);
  const pkg = JSON.parse(pkgText);
  const lock = JSON.parse(lockText);
  if (fmt(pkg) !== lf(pkgText)) throw new Error('package.json 的格式不是 npm 的兩格縮排，請先手動整理');
  if (fmt(lock) !== lf(lockText)) throw new Error('package-lock.json 的格式不是 npm 的兩格縮排，請先跑 npm install 重寫');
  pkg.version = version;
  lock.version = version;
  if (!lock.packages?.['']) throw new Error('package-lock.json 沒有 packages[""]');
  lock.packages[''].version = version;
  return { pkg: eol(pkgText, fmt(pkg)), lock: eol(lockText, fmt(lock)) };
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function main(argv) {
  const kind = argv.find((a) => !a.startsWith('--'));
  const push = argv.includes('--push');
  if (!kind) throw new Error('用法：node tools/release.mjs <patch|minor|major|x.y.z> [--push]');
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('工作目錄有未 commit 的改動，先收乾淨');
  git('fetch', 'origin', 'main', '--tags');
  const cur = JSON.parse(git('show', 'origin/main:package.json')).version;
  const version = nextVersion(cur, kind);
  const branch = `release/${version}`;
  const since = git('tag', '--list', `v${cur}`) ? `v${cur}..origin/main` : 'origin/main~20..origin/main';
  console.log(`這一版包含（${since}）：\n${git('log', '--oneline', since) || '（沒有新的 commit）'}\n`);

  git('switch', '-c', branch, 'origin/main');
  const pkgPath = join(ROOT, 'package.json');
  const lockPath = join(ROOT, 'package-lock.json');
  const files = bumpFiles(readFileSync(pkgPath, 'utf8'), readFileSync(lockPath, 'utf8'), version);
  writeFileSync(pkgPath, files.pkg);
  writeFileSync(lockPath, files.lock);
  git('add', 'package.json', 'package-lock.json');
  git('commit', '-m', `chore(release): v${version}`);
  console.log(`已在 ${branch} commit 版號 ${cur} → ${version}`);

  const prArgs = ['pr', 'create', '--base', 'main', '--head', branch, '--title', `chore(release): v${version}`, '--body', `發布 v${version}。合併後 release.yml 自動打包並建立 Release。`];
  if (!push) {
    console.log(`\n確認後執行：\n  git push -u origin ${branch}\n  gh ${prArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
    return;
  }
  git('push', '-u', 'origin', branch);
  execFileSync('gh', prArgs, { cwd: ROOT, stdio: 'inherit' });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

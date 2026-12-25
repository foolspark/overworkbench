// T-017 R2：repo 內公開閘門 pre-commit 的安裝、移除與轉發（npm run hooks:install／hooks:uninstall 手動執行，
// 不掛任何 install 生命週期 script——npm install 不應該偷改使用者的 git 設定）。
//   install    備份原本的 local core.hooksPath 到 <git-common-dir>/hooks/.t014-prev-hookspath（沒有就記「無」；
//              備份已存在就不覆蓋，重複安裝不會把 .githooks 記成原值），再把 local core.hooksPath 設成 .githooks
//   uninstall  有備份就還原（「無」＝unset），刪掉備份；沒有備份才 unset
//   scan-staged  .githooks/pre-commit 呼叫：掃 staged 內容（git show :<path>），有命中結束碼 1
//   prev-hook <name>  .githooks/pre-commit 呼叫：印出原本生效的 hook 檔（local 備份 → global → system → 預設 hooks），
//              指回 .githooks 自己時印空字串（防遞迴）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadContext, prepareRules, scanText, formatFinding } from './public-gate/scan.mjs';
import { isRepoProfileSkipped } from './public-gate/paths.mjs';

export const HOOKS_DIR = '.githooks';
export const BACKUP_NAME = '.t014-prev-hookspath';
export const NONE = '無';
export const BANNER = '公開閘門 pre-commit：';

function git(args, cwd, { allowFail = false } = {}) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\r?\n$/, ''); }
  catch (e) { if (allowFail) return null; throw e; }
}
const toplevel = (cwd) => git(['rev-parse', '--show-toplevel'], cwd);
const commonDir = (top) => path.resolve(top, git(['rev-parse', '--git-common-dir'], top));
export const backupFile = (top) => path.join(commonDir(top), 'hooks', BACKUP_NAME);
const getConfig = (scope, top) => git(['config', scope, '--get', 'core.hooksPath'], top, { allowFail: true });
const samePath = (a, b) => {
  const norm = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const x = norm(a); const y = norm(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

export function install(cwd = process.cwd()) {
  const top = toplevel(cwd);
  const bak = backupFile(top);
  if (fs.existsSync(bak)) {
    process.stdout.write(`已有備份 ${bak}，保留原值不覆蓋\n`);
  } else {
    fs.mkdirSync(path.dirname(bak), { recursive: true });
    fs.writeFileSync(bak, (getConfig('--local', top) ?? NONE) + '\n');
  }
  git(['config', '--local', 'core.hooksPath', HOOKS_DIR], top);
  process.stdout.write(`已安裝：core.hooksPath=${HOOKS_DIR}（原值備份在 ${bak}）\n`);
  return 0;
}

export function uninstall(cwd = process.cwd()) {
  const top = toplevel(cwd);
  const bak = backupFile(top);
  const prev = fs.existsSync(bak) ? fs.readFileSync(bak, 'utf8').trim() : NONE;
  if (prev && prev !== NONE) git(['config', '--local', 'core.hooksPath', prev], top);
  else git(['config', '--local', '--unset-all', 'core.hooksPath'], top, { allowFail: true });
  fs.rmSync(bak, { force: true });
  process.stdout.write(prev && prev !== NONE ? `已還原 core.hooksPath=${prev}\n` : '已移除 local core.hooksPath\n');
  return 0;
}

// git 對 core.hooksPath 的解讀：~ 展開；相對路徑以執行 hook 的目錄（工作樹頂層）為準
function resolveHooksPath(value, top) {
  const v = value.replace(/^~(?=$|[\\/])/, os.homedir());
  return path.resolve(top, v);
}

export function prevHook(name, cwd = process.cwd()) {
  const top = toplevel(cwd);
  const bak = backupFile(top);
  const saved = fs.existsSync(bak) ? fs.readFileSync(bak, 'utf8').trim() : NONE;
  let dir;
  if (saved && saved !== NONE) dir = resolveHooksPath(saved, top);
  else {
    const outer = getConfig('--global', top) ?? getConfig('--system', top);
    // 預設位置用 common dir 算（git rev-parse --git-path hooks 會跟著 core.hooksPath 指回 .githooks）
    dir = outer ? resolveHooksPath(outer, top) : path.join(commonDir(top), 'hooks');
  }
  if (samePath(dir, path.join(top, HOOKS_DIR))) return '';
  const f = path.join(dir, name);
  return fs.existsSync(f) && fs.statSync(f).isFile() ? f.replace(/\\/g, '/') : '';
}

export function scanStaged(cwd = process.cwd()) {
  const top = toplevel(cwd);
  const ctx = loadContext({ root: top });
  const prepared = prepareRules(ctx);
  const files = git(['-c', 'core.quotepath=off', 'diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], top)
    .split('\0').filter(Boolean).filter((f) => ctx.profile !== 'repo' || !isRepoProfileSkipped(f));
  const findings = [];
  let scanned = 0;
  for (const f of files) {
    const buf = execFileSync('git', ['show', `:${f}`], { cwd: top, maxBuffer: 64 << 20 });
    if (buf.subarray(0, 8000).includes(0)) continue;
    scanned++;
    findings.push(...scanText(buf.toString('utf8'), f, ctx, prepared));
  }
  process.stderr.write(`${BANNER}profile=${ctx.profile} 掃描 staged ${scanned} 檔，命中 ${findings.length} 筆\n`);
  for (const f of findings) process.stderr.write(formatFinding(f) + '\n');
  if (findings.length) process.stderr.write('commit 已擋下：修掉上面的命中後再 commit（隱私規則不能豁免）\n');
  return findings.length ? 1 : 0;
}

function cli([cmd, ...rest]) {
  if (cmd === 'install') return install();
  if (cmd === 'uninstall') return uninstall();
  if (cmd === 'scan-staged') return scanStaged();
  if (cmd === 'prev-hook') { process.stdout.write(prevHook(rest[0] || 'pre-commit')); return 0; }
  process.stderr.write(`用法：node tools/hooks.mjs install|uninstall|scan-staged|prev-hook <name>\n`);
  return 2;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = cli(process.argv.slice(2));

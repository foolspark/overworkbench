// 打包：把目前工作目錄的程式打成免安裝產物。
//   Windows：dist/win-unpacked/overworkbench.exe
//   macOS  ：dist/mac-<arch>/overworkbench.app（arm64 → dist/mac-arm64，x64 → dist/mac）
// --installer（只限 Windows）：不重打，把既有的 dist/win-unpacked 包成 NSIS 安裝檔 dist/overworkbench-<版本>-win-x64-setup.exe
//   （release 先自檢 win-unpacked 再跑這步，安裝檔裝的就是自檢過的那份）。
// 非互動：成功結束碼 0、最後一行印出產物路徑；失敗非 0。Windows 雙擊入口是根目錄的「打包.cmd」。
// 只能打「當前平台」：node-pty 的原生元件是 optionalDependencies，只會裝到當前平台的版本。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
if (!isWin && !isMac) { console.error(`打包失敗：目前只支援 Windows 與 macOS（偵測到 ${process.platform}）`); process.exit(1); }

const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const npm = isWin ? 'npm.cmd' : 'npm';
const APP_NAME = 'overworkbench';

// 各平台：electron-builder 參數、產物位置、產物內 app 資料夾、必須存在的 node-pty 套件前綴
const target = isWin
  ? {
      args: ['--win', 'dir', '--x64'],
      outDir: path.join(root, 'dist', 'win-unpacked'),
      product: path.join(root, 'dist', 'win-unpacked', `${APP_NAME}.exe`),
      appDir: path.join(root, 'dist', 'win-unpacked', 'resources', 'app'),
      ptyPrefix: 'node-pty-win32',
    }
  : (() => {
      const outDir = path.join(root, 'dist', arch === 'arm64' ? 'mac-arm64' : 'mac');
      const product = path.join(outDir, `${APP_NAME}.app`);
      return {
        args: ['--mac', 'dir', `--${arch}`],
        outDir,
        product,
        appDir: path.join(product, 'Contents', 'Resources', 'app'),
        ptyPrefix: 'node-pty-darwin',
      };
    })();

function run(cmd, args) {
  const line = [cmd, ...args].join(' ');
  return spawnSync(line, { cwd: root, stdio: 'inherit', shell: true });
}
function git(args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}
function fail(msg) { console.error(`\n打包失敗：${msg}`); process.exit(1); }

function isRunning() {
  if (isWin) {
    const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${APP_NAME}.exe`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
    return new RegExp(`${APP_NAME}\\.exe`, 'i').test(r.stdout || '');
  }
  // 比對 .app 內的主程式路徑，避免誤抓到名字相近的其他行程
  const r = spawnSync('pgrep', ['-f', `${target.product}/Contents/MacOS/`], { encoding: 'utf8' });
  return r.status === 0 && !!(r.stdout || '').trim();
}

if (process.argv.includes('--installer')) {
  if (!isWin) fail('--installer 只支援 Windows（macOS 照舊用 zip）');
  if (!fs.existsSync(target.product)) fail(`找不到 ${target.product}，請先跑一次 node tools/pack.mjs`);
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const setup = path.join(root, 'dist', `${APP_NAME}-${pkgVersion}-win-x64-setup.exe`);
  console.log('執行 electron-builder（NSIS 安裝檔，來源 dist/win-unpacked）…');
  const r = run(npm, ['exec', '--', 'electron-builder', '--win', 'nsis', '--x64', '--prepackaged', JSON.stringify(target.outDir), '--publish', 'never']);
  if (r.status !== 0) fail('electron-builder（NSIS）失敗，看上方訊息');
  if (!fs.existsSync(setup)) fail(`沒有產出 ${setup}`);
  console.log(`\n完成。\n${setup}`);
  process.exit(0);
}

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
const commit = git(['rev-parse', '--short', 'HEAD']);
const dirty = (git(['status', '--porcelain']) || '').split('\n').filter((l) => l && !/^\?\? dist\//.test(l)).length;
console.log(`打包來源：${branch || '?'} @ ${commit || '?'}${dirty ? `（含 ${dirty} 個未 commit 的變更）` : '（乾淨）'}`);
console.log(`目標平台：${isWin ? 'Windows x64' : `macOS ${arch}`}`);

if (fs.existsSync(target.product) && isRunning()) {
  fail('打包出來的工作台正在執行，請先關閉它再打包（檔案被鎖住會無法覆蓋）。');
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const missing = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
  .filter((n) => !fs.existsSync(path.join(root, 'node_modules', n, 'package.json')));
if (missing.length) {
  // 已有 node_modules 時用 install 只補缺的：ci 會先整個刪掉，原始碼版開著時檔案被鎖住會失敗
  const sub = fs.existsSync(path.join(root, 'node_modules')) ? 'install' : 'ci';
  console.log(`\n缺相依套件（${missing.join('、')}），執行 npm ${sub} …`);
  if (run(npm, [sub]).status !== 0) fail(`npm ${sub} 失敗`);
}

// 先清掉上次的產物資料夾：Finder 開著 dist/mac-arm64 時會在裡面寫 .DS_Store，
// electron-builder 清資料夾（rmdir）撞到就 ENOTEMPTY，要打第二次才過。maxRetries 應付 Finder 剛好又寫入。
try { fs.rmSync(target.outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
catch (e) { fail(`清不掉舊產物 ${target.outDir}（${e.code || e.message}），請關掉開著它的 Finder／檔案總管視窗再試`); }

console.log('\n執行 electron-builder …');
const b = run(npm, ['exec', '--', 'electron-builder', ...target.args]);
if (b.status !== 0) fail('electron-builder 失敗，看上方訊息');

if (!fs.existsSync(target.product)) fail(`沒有產出 ${target.product}`);
const pty = path.join(target.appDir, 'node_modules', '@lydell');
if (!fs.existsSync(pty) || !fs.readdirSync(pty).some((n) => n.startsWith(target.ptyPrefix))) {
  fail(`產物缺少終端元件 @lydell/${target.ptyPrefix}-*，App 會退化成外部終端模式`);
}

console.log(`\n完成。\n${target.product}`);

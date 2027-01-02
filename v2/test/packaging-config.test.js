// 打包設定守門（CC-139）：Windows 出 NSIS 安裝檔（每位使用者、免管理員、zip 保留），release 從自檢過的 win-unpacked 打安裝檔，
// Release 附 SHA-256 校驗碼與 build provenance。只讀設定檔與原始碼，不跑 electron-builder。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickDownload } from '../core/update.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json：NSIS 逐步安裝（可選路徑、預設每位使用者免管理員）、已裝同版問修復／移除、解除安裝不刪資料；asar／npmRebuild 不變', () => {
  const b = pkg.build;
  assert.equal(b.asar, false); assert.equal(b.npmRebuild, false);
  assert.equal(b.nsis.oneClick, false);
  assert.equal(b.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(b.nsis.perMachine, false);
  assert.deepEqual(b.nsis.installerLanguages, ['zh_TW']);
  const nsh = fs.readFileSync(path.join(ROOT, b.nsis.include));
  assert.deepEqual([...nsh.subarray(0, 3)], [0xef, 0xbb, 0xbf], '含中文的 .nsh 要存成 UTF-8 含 BOM');
  const s = nsh.toString('utf8');
  assert.match(s, /!macro customWelcomePage/);
  assert.match(s, /DisplayVersion[\s\S]*"\$\{VERSION\}"/, '只有裝的是同一版才問修復／移除，升級直接安裝');
  assert.match(s, /UninstallString[\s\S]*ExecWait/);
  assert.equal(b.nsis.deleteAppDataOnUninstall, false);
  assert.equal(b.win.target[0].target, 'dir', '打包.cmd 照舊只出免安裝資料夾');
});

test('安裝檔檔名和更新檢查挑資產的規則對得上', () => {
  const name = pkg.build.nsis.artifactName.replace('${productName}', pkg.build.productName).replace('${version}', '9.9.9').replace('${ext}', 'exe');
  assert.equal(name, 'overworkbench-9.9.9-win-x64-setup.exe');
  const url = `https://github.com/foolspark/overworkbench/releases/download/v9.9.9/${name}`;
  assert.deepEqual(pickDownload([{ name, browser_download_url: url }], 'win32', 'x64'), { name, url });
});

test('pack.mjs --installer：從既有的 win-unpacked 打 NSIS（--prepackaged），不重打、不發布', () => {
  const s = read('tools/pack.mjs');
  assert.match(s, /'--installer'/);
  assert.match(s, /'--prepackaged'/);
  assert.match(s, /'nsis'/);
  assert.match(s, /'--publish', 'never'/);
});

test('release.yml：自檢通過後才打安裝檔、在改名打 zip 之前；附 SHA256SUMS 與 build provenance', () => {
  const y = read('.github/workflows/release.yml');
  const selftest = y.indexOf('自檢（Windows）'), installer = y.indexOf('node tools/pack.mjs --installer'), zip = y.indexOf('打成 zip（Windows）');
  assert.ok(selftest > 0 && installer > selftest && zip > installer, '順序：自檢 → 安裝檔 → zip');
  assert.match(y, /-setup\.exe/);
  assert.match(y, /actions\/attest-build-provenance@/);
  assert.match(y, /id-token: write/); assert.match(y, /attestations: write/);
  assert.match(y, /sha256sum .*SHA256SUMS\.txt/);
  assert.match(y, /assets\/SHA256SUMS\.txt/);
});

// CC-140：App 圖示（tools/app-icon.cjs 產生、commit 進 repo）。只讀檔頭，不跑 electron-builder
const ICO = (p) => {
  const b = fs.readFileSync(path.join(ROOT, p));
  assert.equal(b.readUInt16LE(2), 1, `${p} 是 ICO`);
  return [...Array(b.readUInt16LE(4)).keys()].map((i) => b[6 + 16 * i] || 256);
};

test('App 圖示：exe／安裝檔用 ico（16/24/32/48/256）、mac 用 icns，打包會改寫 exe 資源（signAndEditExecutable）', () => {
  assert.equal(pkg.build.win.icon, 'electron/icon/app.ico');
  assert.equal(pkg.build.win.signAndEditExecutable, true, '關掉的話 exe 本體與工作列會是 Electron 的圖示');
  assert.deepEqual(ICO(pkg.build.win.icon), [16, 24, 32, 48, 256]);
  assert.equal(pkg.build.mac.icon, 'electron/icon/app.icns');
  const icns = fs.readFileSync(path.join(ROOT, pkg.build.mac.icon));
  assert.equal(icns.toString('ascii', 0, 4), 'icns'); assert.equal(icns.readUInt32BE(4), icns.length);
  assert.ok(icns.includes(Buffer.from('ic10')), 'icns 有 1024px（512@2x）');
  assert.ok(pkg.build.files.includes('!electron/icon/app.icns'), '執行期用不到 icns，不進 app 資料夾');
  assert.ok(fs.existsSync(path.join(ROOT, 'tools', 'app-icon-source.png')), '重產用的來源圖在 repo 裡');
});

test('App 圖示：視窗（非 macOS）帶 icon、網頁有 favicon、原始碼版捷徑用 App 圖示', () => {
  const main = read('electron/main.js');
  assert.match(main, /path\.join\(here, 'icon', process\.platform === 'win32' \? 'app\.ico' : 'app\.png'\)/);
  assert.match(main, /\.\.\.\(isMac \? \{\} : \{ icon: APP_ICON \}\)/);
  assert.ok(fs.existsSync(path.join(ROOT, 'electron', 'icon', 'app.png')));
  assert.match(read('v2/web/index.html'), /<link rel="icon" href="\/favicon\.ico">/);
  assert.deepEqual(ICO('v2/web/favicon.ico'), [16, 32, 48]);
  const ps = read('tools/install.ps1');
  assert.match(ps, /\$Icon = Join-Path \$Root 'electron\\icon\\app\.ico'/);
  assert.match(ps, /\$s\.IconLocation = "\$Icon,0"/);
  assert.match(ps, /\$s\.IconLocation -eq "\$Icon,0"/, '舊捷徑（electron.exe 圖示）算過期、會重建');
});

// T-038 S3（R5）：打包清單與換行規則要涵蓋 features/；檢查函式吃 package.json 與 .gitattributes 的內容
export function featuresPackagingErrors(pkgJson, gitattributes) {
  const errs = [];
  if (!Array.isArray(pkgJson?.build?.files) || !pkgJson.build.files.includes('features/**')) errs.push("package.json build.files 缺 'features/**'");
  if (!/^features\/\*\*\/\*\.md\s+text\s+eol=lf\s*$/m.test(String(gitattributes))) errs.push('.gitattributes 缺 features/**/*.md text eol=lf');
  return errs;
}

test('AC5.1 打包清單、換行與忽略規則涵蓋 features', () => {
  assert.ok(pkg.build.files.includes('features/**'));
  assert.match(read('.gitattributes'), /^features\/\*\*\/\*\.md\s+text\s+eol=lf\s*$/m);
  for (const f of ['features/handoff/plugin.json', 'features/handoff/CHANGELOG.md']) {
    const r = spawnSync('git', ['check-ignore', '--no-index', '-q', f], { cwd: ROOT });
    assert.equal(r.status, 1, `${f} 不能被忽略規則排除（1＝未忽略；128＝git 執行失敗）：${r.stderr}`);
  }
});

test('AC5.2 打包清單或換行規則漏掉 features 時守門會紅', () => {
  const attrs = read('.gitattributes');
  const noPkg = { ...pkg, build: { ...pkg.build, files: pkg.build.files.filter((f) => f !== 'features/**') } };
  const e1 = featuresPackagingErrors(noPkg, attrs);
  assert.equal(e1.length, 1); assert.match(e1[0], /features\/\*\*/);
  const e2 = featuresPackagingErrors(pkg, attrs.split('\n').filter((l) => !l.startsWith('features/')).join('\n'));
  assert.equal(e2.length, 1); assert.match(e2[0], /eol=lf/);
  assert.deepEqual(featuresPackagingErrors(pkg, attrs), []);
});

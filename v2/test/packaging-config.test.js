// 打包設定守門（CC-139）：Windows 出 NSIS 安裝檔（每位使用者、免管理員、zip 保留），release 從自檢過的 win-unpacked 打安裝檔，
// Release 附 SHA-256 校驗碼與 build provenance。只讀設定檔與原始碼，不跑 electron-builder。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickDownload } from '../core/update.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json：NSIS 一鍵、每位使用者安裝（免管理員）、解除安裝不刪資料；asar／npmRebuild 不變', () => {
  const b = pkg.build;
  assert.equal(b.asar, false); assert.equal(b.npmRebuild, false);
  assert.equal(b.nsis.oneClick, true);
  assert.equal(b.nsis.perMachine, false);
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

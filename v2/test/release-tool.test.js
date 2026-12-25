// tools/release.mjs（開 release PR）的可測邏輯：算下一個版號、只改版號三處。不跑 git，不碰真的 package.json。
// 另外守 ci.yml 的版號守門還在：功能 PR 不准動版號、release PR 只准動版號。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nextVersion, bumpFiles } from '../../tools/release.mjs';

test('nextVersion：patch／minor／major 依 semver 進位、低位歸零', () => {
  assert.equal(nextVersion('0.19.1', 'patch'), '0.19.2');
  assert.equal(nextVersion('0.19.1', 'minor'), '0.20.0');
  assert.equal(nextVersion('0.19.1', 'major'), '1.0.0');
});

test('nextVersion：明確版號要比目前新，格式錯誤就拒絕', () => {
  assert.equal(nextVersion('0.19.1', '0.21.0'), '0.21.0');
  assert.throws(() => nextVersion('0.19.1', '0.19.1'), /沒有比目前/);
  assert.throws(() => nextVersion('0.19.1', '0.18.9'), /沒有比目前/);
  assert.throws(() => nextVersion('0.19.1', 'v0.20.0'), /patch、minor、major/);
  assert.throws(() => nextVersion('0.19.1-beta', 'patch'), /不是 x\.y\.z/);
});

const fmt = (o) => JSON.stringify(o, null, 2) + '\n';

test('bumpFiles：只改 package.json version 與 lock 的最上層 version、packages[""].version', () => {
  const pkg = fmt({ name: 'x', version: '0.19.1', dependencies: { a: '1.0.0' } });
  const lock = fmt({ name: 'x', version: '0.19.1', lockfileVersion: 3, packages: { '': { name: 'x', version: '0.19.1' }, 'node_modules/a': { version: '1.0.0' } } });
  const out = bumpFiles(pkg, lock, '0.20.0');
  assert.deepEqual(JSON.parse(out.pkg), { name: 'x', version: '0.20.0', dependencies: { a: '1.0.0' } });
  const l = JSON.parse(out.lock);
  assert.equal(l.version, '0.20.0');
  assert.equal(l.packages[''].version, '0.20.0');
  assert.equal(l.packages['node_modules/a'].version, '1.0.0');
  assert.ok(out.pkg.endsWith('}\n') && out.lock.endsWith('}\n'));
});

test('bumpFiles：CRLF 的檔案照樣處理，輸出沿用 CRLF', () => {
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  const out = bumpFiles(crlf(fmt({ version: '1.0.0' })), crlf(fmt({ version: '1.0.0', packages: { '': { version: '1.0.0' } } })), '1.0.1');
  assert.equal(out.pkg, crlf(fmt({ version: '1.0.1' })));
  assert.equal(out.lock, crlf(fmt({ version: '1.0.1', packages: { '': { version: '1.0.1' } } })));
});

test('bumpFiles：格式不是 npm 兩格縮排就拒絕，不重排別的欄位', () => {
  const lock = fmt({ version: '1.0.0', packages: { '': { version: '1.0.0' } } });
  assert.throws(() => bumpFiles(JSON.stringify({ version: '1.0.0' }), lock, '1.0.1'), /package\.json 的格式/);
  assert.throws(() => bumpFiles(fmt({ version: '1.0.0' }), fmt({ version: '1.0.0', packages: {} }), '1.0.1'), /packages\[""\]/);
});

test('真的 package.json／package-lock.json 可被 bumpFiles 處理（格式和 npm 一致）', () => {
  const pkg = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
  const lock = readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8');
  const v = JSON.parse(pkg).version;
  const out = bumpFiles(pkg, lock, nextVersion(v, 'patch'));
  assert.equal(out.pkg.replace(/"version": "[^"]+"/, `"version": "${v}"`), pkg);
});

test('ci.yml 有版號守門：PR 上檢查版號只能由 release/ 分支改，且 release PR 只改版號檔', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /version-guard:/);
  assert.match(ci, /release\/\*/);
  assert.match(ci, /HEAD_REF: \$\{\{ github\.head_ref \}\}/, 'head_ref 要經 env 傳，不直接內插進 run（防注入）');
  assert.doesNotMatch(ci, /^\s*pull_request_target:/m,'PR CI 不用 pull_request_target，fork 的 PR 拿不到 secrets');
});

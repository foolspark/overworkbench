// T-035 S14（R20）：PTY 主機相關的文件、模組宣告、features.md 同步。純讀檔，不起 server、不碰外部世界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, loadDecls, syncError, FEATURES_MD } from '../../tools/features.mjs';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const pty = () => loadDecls().find((d) => d.id === 'pty');
const windows = () => loadDecls().find((d) => d.id === 'windows');

test('AC20.1 文件、模組宣告、features.md 同步', () => {
  const d = pty();
  assert.ok(d, 'pty 宣告存在');
  assert.ok(d.files.some((f) => f.startsWith('v2/ptyhost/')), 'files 含 v2/ptyhost/ 的檔');
  assert.ok(d.tests.some((t) => /ptyhost-.*\.test\.js$/.test(t)), 'tests 含主機測試');
  assert.ok(d.tests.includes('v2/test/ptyhost-docs.test.js'), 'tests 含本測試');
  assert.match(d.purpose, /PTY 主機|主機/, 'purpose 已改寫成主機架構');
  assert.doesNotMatch(d.purpose, /TermManager 常駐在伺服器開/, 'purpose 不再寫舊的常駐說法');
  const inv = [...d.invariants, ...windows().invariants].join('\n');
  assert.ok(inv.includes('killAllAndWait'), '不變量仍含 killAllAndWait');
  assert.ok(inv.includes('detach'), '不變量仍含 detach');
  assert.ok(/CC_PTY_HOST/.test(inv) || /主機/.test(d.invariants.join('\n')), 'pty 不變量提到主機');
  // pty.js 的 entry 行號對得上
  const src = read('v2/core/pty.js').split('\n');
  for (const e of d.entry.filter((x) => /^v2\/core\/pty\.js:\d+$/.test(x.at))) {
    const line = src[Number(e.at.split(':')[1]) - 1] || '';
    assert.match(line, /loadPtySpawn|class TermManager/, `${e.at} 指到定義行`);
  }
  // CLAUDE.md 生效方式分開寫 cc web 與 Electron
  const claude = read('CLAUDE.md');
  const line = claude.split('\n').find((l) => l.includes('electron/main.js') && l.includes('完全關閉再重開'));
  assert.ok(line, 'CLAUDE.md 有生效方式那行');
  assert.ok(line.includes('cc web') && line.includes('Electron'), '分開寫 cc web 與 Electron');
  assert.ok(read('docs/AI/selftest.md').includes('CC_PTY_HOST'), 'selftest.md 含 CC_PTY_HOST');
  // features.md 與宣告同步
  assert.equal(syncError(loadDecls(), read(FEATURES_MD)), null, 'features.md 與宣告同步');
});

test('AC20.2 模組宣告涵蓋所有主機檔且 selftest 寫齊 CC_PTY_HOST 值域', () => {
  const onDisk = fs.readdirSync(path.join(REPO, 'v2/ptyhost')).filter((f) => f.endsWith('.js')).map((f) => `v2/ptyhost/${f}`).sort();
  const declared = pty().files.filter((f) => f.startsWith('v2/ptyhost/')).sort();
  assert.deepEqual(onDisk.filter((f) => !declared.includes(f)), [], '磁碟有、宣告沒有');
  assert.deepEqual(declared.filter((f) => !onDisk.includes(f)), [], '宣告有、磁碟沒有');
  const doc = read('docs/AI/selftest.md');
  const i = doc.indexOf('CC_PTY_HOST');
  assert.ok(i >= 0, '有 CC_PTY_HOST 段落');
  const sec = doc.slice(i, i + 1500);
  assert.match(sec, /'0'/, '列出 0');
  assert.match(sec, /'1'/, '列出 1');
  assert.match(sec, /沒設/, '列出沒設');
  assert.match(sec, /其他值/, '列出其他值');
});

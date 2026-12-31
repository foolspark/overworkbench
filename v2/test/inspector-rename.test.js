// 右欄可見名稱改為「脈絡」（T-040 S8，R2）：只改顯示文字，程式識別字不變（B10）。純讀檔。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const titleOf = (html, id) => (html.match(new RegExp(`id="${id}"[^>]*?title="([^"]*)"`)) || [])[1];
const ariaOf = (html, id) => (html.match(new RegExp(`id="${id}"[^>]*?aria-label="([^"]*)"`)) || [])[1];

test('AC2.1 右欄可見名稱改為脈絡且識別字不變', () => {
  const html = read('v2/web/index.html');
  assert.equal(titleOf(html, 'insp-toggle'), '脈絡（Ctrl+Shift+I）');
  assert.equal(ariaOf(html, 'insp-toggle'), '脈絡');
  const app = read('v2/web/js/app.js');
  assert.ok(app.includes("name: '顯示／隱藏脈絡'") && !app.includes('顯示／隱藏對話資訊'));
  const insp = read('v2/web/js/ui/inspector.js');
  assert.ok(insp.includes("withIcon('info', '脈絡')") && !insp.includes("'對話資訊'"), '手機標題列');
  const st = read('v2/web/js/ui/settings.js');
  assert.ok(st.includes('Ctrl+Shift+I 脈絡') && !st.includes('Ctrl+Shift+I 資訊欄'), '關於頁快捷鍵列');
  for (const f of ['v2/test/t011-entries.snap.json', 'v2/test/t011-entries.after.json']) {
    const t = read(f);
    assert.ok(t.includes('顯示／隱藏脈絡') && !t.includes('對話資訊'), f);
  }
  // 邊界（B10）：識別字仍在原處
  assert.ok(app.includes("run('toggle-insp')"));
  assert.ok(html.includes('id="insp-toggle"'));
  assert.ok(read('v2/web/js/keys.js').includes('toggle-insp'));
  assert.ok(read('v2/web/js/app.js').includes('no-insp'));
  assert.ok(read('v2/web/js/mobile.js').includes('m-insp'));
  // 邊界（D12）：側欄與其他指令名不變
  assert.ok(app.includes('顯示／隱藏側欄') && html.includes('title="側欄（Ctrl+Shift+B）"'));
  // 失敗檢查：兩份 t011 一致
  assert.deepEqual(JSON.parse(read('v2/test/t011-entries.snap.json')), JSON.parse(read('v2/test/t011-entries.after.json')));
});

test('AC2.2 README 右欄描述改為脈絡三分頁', () => {
  const r = read('README.md');
  assert.ok(r.includes('脈絡（狀態／任務／文件）'));
  const lines = r.split('\n');
  const l56 = lines.find((l) => l.startsWith('- **脈絡'));
  assert.ok(l56 && /狀態/.test(l56) && /任務/.test(l56) && /文件/.test(l56), '使用段說明各頁放什麼');
  assert.ok(lines.some((l) => l.startsWith('| Ctrl+Shift+I |') && l.includes('脈絡')), '快捷鍵表');
  assert.ok(!lines.some((l) => l.startsWith('- **資訊欄**')), '不再用資訊欄描述右欄');
  assert.ok(!lines.some((l) => l.startsWith('| Ctrl+Shift+I |') && l.includes('資訊欄')));
  // 邊界：鎖住的行
  assert.ok(lines.find((l) => l.includes('刻意避開'))?.includes('Ctrl+B'));

});

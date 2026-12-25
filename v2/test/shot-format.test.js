// T-006 S7：CC_BOOT_SHOT 選用的 jpg 縮圖輸出（electron/shot-format.js 純邏輯）＋ main.js 的接線守門
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { shotOptions } from '../../electron/shot-format.js';

// Windows 的 git 可能取出成 CRLF，接線比對的 regex 寫的是 \n
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const PNG = { ext: 'png', quality: null, width: null };

test('AC9.1 CC_BOOT_SHOT_JPEG 開啟時輸出縮圖 jpg', () => {
  assert.deepEqual(shotOptions({ CC_BOOT_SHOT_JPEG: '60', CC_BOOT_SHOT_WIDTH: '800' }), { ext: 'jpg', quality: 60, width: 800 });
  assert.deepEqual(shotOptions({ CC_BOOT_SHOT_JPEG: '85' }), { ext: 'jpg', quality: 85, width: null });
  const main = read('../../electron/main.js');
  assert.match(main, /import \{ shotOptions \} from '\.\/shot-format\.js';/);
  const shot = main.match(/const shot = async \(name, js\) => \{[\s\S]*?\n      \};/)?.[0];
  assert.ok(shot, '找不到 runBootTest 的 shot()');
  assert.match(shot, /shotOptions\(process\.env\)/);
  assert.match(shot, /name \+ '\.jpg'/);
  assert.match(shot, /\.width > o\.width\) img = img\.resize\(\{ width: o\.width \}\)/, '原圖比 width 寬時才 resize');
  assert.match(shot, /img\.toJPEG\(o\.quality\)/);
  assert.ok(shot.indexOf('resize') < shot.indexOf('toJPEG'), '先縮圖再轉 jpg');
});

test('AC9.2 沒開 jpg 開關時照舊輸出原尺寸 png', () => {
  for (const env of [{}, { CC_BOOT_SHOT_JPEG: '' }, { CC_BOOT_SHOT_WIDTH: '800' }]) assert.deepEqual(shotOptions(env), PNG, JSON.stringify(env));
  // B12：沒開時照舊 capturePage().toPNG() 寫成 <name>.png
  const shot = read('../../electron/main.js').match(/const shot = async \(name, js\) => \{[\s\S]*?\n      \};/)?.[0] || '';
  assert.match(shot, /name \+ '\.png'\), img\.toPNG\(\)/);
});

test('AC9.3 品質或寬度無效時退回預設', () => {
  for (const q of ['abc', '0', '101', '7.5']) assert.deepEqual(shotOptions({ CC_BOOT_SHOT_JPEG: q }), { ext: 'jpg', quality: 60, width: null }, q);
  for (const w of ['-5', '0', 'abc', '12.5']) assert.deepEqual(shotOptions({ CC_BOOT_SHOT_JPEG: '60', CC_BOOT_SHOT_WIDTH: w }), { ext: 'jpg', quality: 60, width: null }, w);
  // 邊界值本身有效
  assert.equal(shotOptions({ CC_BOOT_SHOT_JPEG: '1' }).quality, 1);
  assert.equal(shotOptions({ CC_BOOT_SHOT_JPEG: '100' }).quality, 100);
});

test('AC9.5 腳本截圖走同一支 shot()，註解與副檔名一致', () => {
  const main = read('../../electron/main.js');
  const i = main.indexOf('if (process.env.CC_BOOT_SHOT_SCRIPT) {');
  assert.ok(i > 0, '找不到 CC_BOOT_SHOT_SCRIPT 迴圈');
  const loop = main.slice(i, main.indexOf('// CC_BOOT_PEER=1', i));
  assert.match(loop, /await shot\(it\.name\);/);
  assert.match(loop, /path\.join\(dir, it\.name \+ '\.json'\)/, '<name>.json 寫法不變');
  const above = main.slice(main.lastIndexOf('// CC_BOOT_SHOT_SCRIPT=', i), i);
  assert.ok(!above.includes('<name>.png'), '註解不再寫死 <name>.png');
  assert.match(above, /CC_BOOT_SHOT_JPEG/, '註解寫明副檔名依開關決定');
  // 固定截圖的檔名照舊（B12）
  for (const n of ['main', 'palette', 'kb', 'vibe', 'issues', 'plugin-card', 'plugin-card-click', 'plugin-card-after']) assert.ok(main.includes(`shot('${n}'`), n);
});

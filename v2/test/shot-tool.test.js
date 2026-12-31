// CC-85：拍證據截圖工具 tools/shot.mjs（清單＋一個指令 → 壓縮 jpg＋純文字量測報告）
// 純邏輯直接測 tools/shot-lib.mjs；端對端實際起 Electron 拍一次（CI 上略過：不讓截圖環境差異擋發布）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { normalizeManifest, substitute, judge, formatReport, measureJs } from '../../tools/shot-lib.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOT = path.join(REPO, 'tools', 'shot.mjs');
const ok = (m) => normalizeManifest(m, 'C:/base');
const errs = (m) => ok(m).errors.join('\n');

test('清單：必填欄位、步驟與預期寫錯都擋下，錯誤訊息講得出是哪一張哪一步', () => {
  assert.match(errs({}), /缺 out/);
  assert.match(errs({}), /缺 shots/);
  assert.match(errs({ out: 'o', shots: [{ name: 'a b' }] }), /shots\[0\]\.name/);
  assert.match(errs({ out: 'o', shots: [{ name: 'a' }, { name: 'a' }] }), /name 重複：a/);
  assert.match(errs({ out: 'o', shots: [{ name: 'a', steps: [{ tap: '#x' }] }] }), /steps\[0\] 不認得的步驟：tap/);
  assert.match(errs({ out: 'o', shots: [{ name: 'a', steps: [{ click: '#x', js: '1' }] }] }), /一步只能做一件事/);
  assert.match(errs({ out: 'o', shots: [{ name: 'a', steps: [{ type: '#x' }] }] }), /type 要帶 text/);
  assert.match(errs({ out: 'o', shots: [{ name: 'a', expect: [{ text: 'x' }] }] }), /expect\[0\] 要有 sel/);
  assert.match(errs({ out: 'o', shots: [{ name: 'a', expect: [{ js: '1' }] }] }), /js 預期要寫 equals 或 includes/);
  assert.equal(errs({ out: 'o', shots: [{ name: 'a', expect: [{ sel: '#x' }] }] }), '', '只寫 sel＝要存在');
  assert.match(errs({ out: 'o', size: '100', shots: [{ name: 'a' }] }), /size 格式/);
  assert.match(errs({ out: 'o', data: { home: 'x' }, shots: [{ name: 'a' }] }), /data 不認得的鍵：home/);
  assert.equal(ok({}).plan, null);
});

test('清單：只能用拋棄式資料——env 不准改 CC_HOME 與兩個關閉開關，啟動器一律自建暫存 CC_HOME', () => {
  for (const k of ['CC_HOME', 'CC_NO_FIRST_RUN', 'CC_NO_UPDATE_CHECK']) assert.match(errs({ out: 'o', env: { [k]: 'x' }, shots: [{ name: 'a' }] }), new RegExp(`env 不能改 ${k}`));
  const src = fs.readFileSync(SHOT, 'utf8');
  assert.match(src, /mkdtempSync\(path\.join\(os\.tmpdir\(\)/);
  assert.match(src, /\.\.\.plan\.env, CC_HOME: home, CC_NO_FIRST_RUN: '1', CC_NO_UPDATE_CHECK: '1'/, '清單的 env 先展開、固定值後蓋');
  assert.match(fs.readFileSync(path.join(REPO, 'tools', 'shot-electron.mjs'), 'utf8'), /ptySpawn: fakePty/, '不起真的 claude');
});

test('清單：預設值與路徑相對於清單資料夾', () => {
  const { plan } = ok({ out: 'ev', data: { prep: 'p.mjs' }, url: 'r.html', shots: [{ name: 'S1-a', steps: [{ wait: 10 }] }, { name: '中文', shot: false, keep: true, quality: 60 }] });
  assert.equal(plan.out, path.resolve('C:/base', 'ev'));
  assert.equal(plan.data.prep, path.resolve('C:/base', 'p.mjs'));
  assert.equal(plan.url, path.resolve('C:/base', 'r.html'));
  assert.deepEqual([plan.width, plan.height, plan.maxWidth, plan.firstWait], [1400, 900, 1600, 2500]);
  assert.equal(plan.data.fixtures, true, '沒寫 data 也有示範資料');
  assert.deepEqual(plan.shots.map((s) => [s.shot, s.keep, s.quality]), [[true, false, 80], [false, true, 60]]);
  assert.equal(ok({ out: 'o', url: 'file:///x.html', shots: [{ name: 'a' }] }).plan.url, 'file:///x.html', '網址照原樣');
});

test('{{變數}} 代換：遞迴、找不到的照原樣留下並回報；js 的 ${} 不受影響', () => {
  const miss = new Set();
  const got = substitute({ a: ['[data-id="{{id}}"]', { js: '`${x}` + "{{nope}}"' }], n: 3 }, { id: 'r1' }, miss);
  assert.deepEqual(got, { a: ['[data-id="r1"]', { js: '`${x}` + "{{nope}}"' }], n: 3 });
  assert.deepEqual([...miss], ['nope']);
});

test('判定：sel 預期逐項成列，元素不在時其餘比對略過', () => {
  const m = { count: 2, text: '重審這份 spec', visible: true, disabled: false, value: null, attr: { role: 'button' }, css: { color: 'rgb(0, 0, 0)' }, rect: { w: 10, h: 5 } };
  const rows = judge({ sel: '#b', text: '重審', disabled: false, visible: true, attr: { role: 'button' }, css: { color: 'rgb(1, 1, 1)' } }, m);
  assert.deepEqual(rows.map((r) => r.ok), [true, true, true, true, true, false]);
  assert.match(rows[5].got, /rgb\(0, 0, 0\)/, '不符合時寫出實際值');
  assert.deepEqual(judge({ sel: '#b', count: 3 }, m).map((r) => [r.ok, r.got]), [[false, '2 個']]);
  assert.deepEqual(judge({ sel: '#x', text: 'a' }, { count: 0 }).map((r) => [r.ok, r.what]), [[false, '#x 存在']]);
  assert.deepEqual(judge({ sel: '#x', exists: false }, { count: 0 }).map((r) => r.ok), [true]);
  assert.deepEqual(judge({ sel: '#x', exists: false, text: 'a' }, m).map((r) => r.ok), [false], '要求不存在卻存在：只報一列');
  assert.deepEqual(judge({ sel: '#x', textNot: '重審' }, m).map((r) => r.ok), [true, false]);
  assert.deepEqual(judge({ sel: '#x', visible: true }, { error: 'boom' }).map((r) => [r.ok, r.got]), [[false, '出錯：boom']]);
});

test('判定：js 預期比 equals（深度）與 includes', () => {
  assert.deepEqual(judge({ js: 'x', equals: { a: [1] } }, { value: { a: [1] } }).map((r) => r.ok), [true]);
  assert.deepEqual(judge({ js: 'x', equals: 2 }, { value: 3 }).map((r) => r.ok), [false]);
  assert.deepEqual(judge({ js: 'x', includes: '工作台', label: '標題' }, { value: 'overworkbench 工作台' }).map((r) => [r.ok, r.what]), [[true, '標題 含「工作台」']]);
  assert.deepEqual(judge({ js: 'x', includes: 'k' }, { value: { k: 1 } }).map((r) => r.ok), [true], '物件比 JSON 字串');
});

test('量測程式只量 attr／css 指定的鍵，並帶上選擇器', () => {
  const js = measureJs({ sel: '#a "b"', attr: { role: 'x' }, css: { color: 'y' } });
  assert.ok(js.includes(JSON.stringify('#a "b"')));
  assert.ok(js.includes('["role"]') && js.includes('["color"]'));
});

test('報告：摘要列、每張的圖與預期、量測、console 錯誤；不符合／出錯／超過 2 MB／致命錯誤都算失敗', () => {
  const { plan } = ok({ out: 'ev', shots: [{ name: 'a', ac: 'AC1.1', expect: [{ sel: '#b', count: 1 }] }, { name: 'b', shot: false }] });
  const img = { file: path.join(plan.out, 'a.jpg'), width: 800, height: 400, bytes: 50 * 1024 };
  const good = { shots: { a: { image: img, measures: [{ count: 1 }], values: [{ w: 3 }] }, b: { measures: [], values: [] } }, consoleErrors: [] };
  const r1 = formatReport(plan, good, { manifest: 'm.json', rel: (p) => path.basename(p) });
  assert.equal(r1.fail, false);
  assert.match(r1.text, /結果：全部符合｜預期 1 項（符合 1、不符合 0）｜圖 1 張｜console 錯誤 0 則/);
  assert.match(r1.text, /\[a\]（AC1\.1）\n {2}圖：a\.jpg（800x400，50 KB）\n {2}符合｜#b 數量 = 1｜實際：1 個\n {2}量測 1：\{"w":3\}/);
  const cases = [
    { ...good, shots: { ...good.shots, a: { ...good.shots.a, measures: [{ count: 0 }] } } },
    { ...good, shots: { ...good.shots, b: { error: '找不到元素：#z' } } },
    { ...good, shots: { ...good.shots, a: { ...good.shots.a, image: { ...img, bytes: 3 * 1024 * 1024 } } } },
    { ...good, fatal: 'boom' },
    { ...good, shots: { a: good.shots.a } },
  ];
  for (const raw of cases) assert.equal(formatReport(plan, raw).fail, true, JSON.stringify(raw).slice(0, 80));
  assert.match(formatReport(plan, cases[2]).text, /3\.0 MB，超過 2 MB/);
  assert.match(formatReport(plan, cases[4]).text, /\[b\]\n {2}出錯：沒有執行到/);
  // 沒量到 js 預期（Electron 提早結束）：照樣出報告，不蓋掉致命錯誤
  const { plan: jsPlan } = ok({ out: 'ev', shots: [{ name: 'a', expect: [{ js: 'x', equals: 1 }, { js: 'y', includes: 'z' }] }] });
  const died = formatReport(jsPlan, { shots: {}, fatal: 'boom' });
  assert.equal(died.fail, true);
  assert.match(died.text, /致命錯誤：boom/);
  assert.match(died.text, /js 等於 1｜實際：undefined/);
  assert.match(formatReport(plan, { ...good, consoleErrors: ['x is not defined'] }).text, /console 錯誤：\n {2}! x is not defined/);
});

test('指令：清單有錯時結束碼 2、不起 Electron', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-shot-t-'));
  try {
    fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ shots: [] }));
    const r = spawnSync(process.execPath, [SHOT, path.join(dir, 'bad.json')], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /缺 out/);
    assert.equal(spawnSync(process.execPath, [SHOT], { encoding: 'utf8' }).status, 2, '沒給清單');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

let electronOk = false;
try { electronOk = fs.existsSync(createRequire(import.meta.url)('electron')); } catch {}
test('端對端：一次指令拿到裁切過的 jpg 與量測報告，prep 的變數可引用，暫存資料夾收掉', { skip: process.env.CI ? 'CI 上略過' : !electronOk && '沒有 electron', timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-shot-t-'));
  try {
    fs.writeFileSync(path.join(dir, 'prep.mjs'), "import fs from 'node:fs'; import path from 'node:path';\nconst [repo, work, home] = process.argv.slice(2);\nfs.writeFileSync(path.join(work, 'prep-ran.txt'), home);\nconsole.log('雜訊');\nconsole.log(JSON.stringify({ want: '新對話', ccHome: process.env.CC_HOME === home }));\n");
    fs.writeFileSync(path.join(dir, 'm.json'), JSON.stringify({
      out: 'ev', size: '1200x800', data: { prep: 'prep.mjs' },
      shots: [
        { name: 'side', ac: 'AC0.1', clip: '#sidebar', steps: [{ waitFor: '#convlist > *' }, { js: 'document.querySelectorAll("#convlist .conv, #convlist [data-id]").length > 0' }],
          expect: [{ sel: '#new-btn', text: '{{want}}', visible: true }, { js: '"{{ccHome}}"', equals: 'true', label: 'prep 有拿到 CC_HOME' }] },
        { name: 'miss', shot: false, expect: [{ sel: '#new-btn', count: 2 }] },
      ],
    }));
    const tmp = path.join(dir, 'tmp'); fs.mkdirSync(tmp); // 子行程的 os.tmpdir() 導到這裡：只看本次執行的殘留，系統暫存裡舊的 cc-shot-* 不影響
    const r = spawnSync(process.execPath, [SHOT, path.join(dir, 'm.json')], { encoding: 'utf8', timeout: 110000, env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp } });
    assert.equal(r.status, 1, r.stdout + r.stderr); // 第二張故意寫錯，要回 1
    const report = fs.readFileSync(path.join(dir, 'ev', 'm-report.txt'), 'utf8');
    assert.equal(r.stdout.startsWith(report), true, 'stdout 就是報告內容');
    assert.match(report, /預期 5 項（符合 4、不符合 1）｜圖 1 張/);
    assert.match(report, /符合｜#new-btn 文字含「新對話」/);
    assert.match(report, /符合｜prep 有拿到 CC_HOME 等於「true」/);
    assert.match(report, /不符合｜#new-btn 數量 = 2｜實際：1 個/);
    for (const h of [os.homedir(), os.homedir().split(path.sep).join('/')]) assert.ok(!report.includes(h), '家目錄已遮：' + h);
    const jpg = fs.readFileSync(path.join(dir, 'ev', 'side.jpg'));
    assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff], '是 jpg');
    const w = Number(/side\.jpg（(\d+)x\d+/.exec(report)?.[1]);
    assert.ok(w > 100 && w < 600, `裁到側欄的寬度：${w}`);
    assert.ok(!fs.existsSync(path.join(dir, 'ev', 'miss.jpg')), 'shot:false 不拍');
    assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.startsWith('cc-shot-')), [], '暫存資料夾已收掉');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

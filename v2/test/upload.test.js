// 手機鍵列的「上傳」鍵：照片／影片／其他檔案上傳成電腦上的副本，再把路徑貼進 claude。
// 檔名清理（core/upload.js）與前端的分類／訊息（web/js/paste-map.js）是純函式，在這裡測；endpoint 在拋棄式 CC_HOME 起真的 server 打。
// 系統的檔案選擇器（iOS「照片圖庫／拍照或錄影／選擇檔案」）只能真機驗。
import * as WS from './web-src.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { uploadName, saveUpload, UPLOAD_MAX_BYTES } from '../core/upload.js';
import { UPLOAD_MAX_BYTES as WEB_MAX, isImageFile, uploadTooBig, fileUploadFailText } from '../web/js/paste-map.js';
import { SOFT_KEYS, softKeySeq } from '../web/js/softkeys-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8');

test('uploadName：只留檔名本身、去掉路徑與控制字元，空白換成底線（貼進 claude 不必加引號）', () => {
  assert.equal(uploadName('報告 v2.pdf'), '報告_v2.pdf');
  assert.equal(uploadName('../../etc/passwd'), 'passwd');
  assert.equal(uploadName('C:\\Users\\x\\a.txt'), 'a.txt');
  assert.equal(uploadName('a\x00b\x1f.txt'), 'ab.txt');
  assert.equal(uploadName('a<b>c:d"e|f?g*h.mov'), 'a_b_c_d_e_f_g_h.mov');
  assert.equal(uploadName("it's $(x) & y;.txt"), 'it_s___x____y_.txt', 'shell 會解讀的字元也換掉');
  assert.equal(uploadName('...hidden'), 'hidden', '開頭的點去掉，不產生隱藏檔或 ..');
  assert.equal(uploadName('notes.'), 'notes', '結尾的點去掉（Windows 存檔時會吃掉，回傳的路徑就對不上）');
  assert.equal(uploadName(''), 'file');
  assert.equal(uploadName(undefined), 'file');
  assert.equal(uploadName('..'), 'file');
  assert.equal(uploadName('CON.txt'), '_CON.txt', 'Windows 保留名稱');
  const long = uploadName('長'.repeat(300) + '.mp4');
  assert.ok(long.endsWith('.mp4'), '太長時保留副檔名');
  assert.ok(Buffer.byteLength(long) <= 200, '位元組數有上限（檔案系統多半 255 bytes）');
  const emoji = uploadName('😀'.repeat(80) + '.txt');
  assert.ok(!/\uFFFD/.test(Buffer.from(emoji).toString()) && emoji.endsWith('😀.txt'), '截斷不切開 surrogate pair');
});

test('前端與伺服器的上限一致：100MB', () => {
  assert.equal(UPLOAD_MAX_BYTES, 100 * 1024 * 1024);
  assert.equal(WEB_MAX, UPLOAD_MAX_BYTES);
  assert.equal(uploadTooBig({ size: WEB_MAX }), false);
  assert.equal(uploadTooBig({ size: WEB_MAX + 1 }), true);
});

test('isImageFile：image/* 走圖片管線（HEIC 轉 JPEG），其他（影片、PDF、沒有類型）走一般檔案', () => {
  assert.equal(isImageFile({ type: 'image/heic' }), true);
  assert.equal(isImageFile({ type: 'image/png' }), true);
  assert.equal(isImageFile({ type: 'video/quicktime' }), false);
  assert.equal(isImageFile({ type: 'application/pdf' }), false);
  assert.equal(isImageFile({ type: '' }), false);
});

test('fileUploadFailText：附檔名與大小，超過上限另外講明', () => {
  assert.match(fileUploadFailText({ name: 'a.mov', size: 2048 }, 'HTTP 500'), /a\.mov.*2KB.*HTTP 500/);
  assert.match(fileUploadFailText({ name: 'big.mov', size: WEB_MAX + 1 }), /超過.*100MB/);
});

test('鍵列有「上傳」鍵：不送序列、排在貼上後面；在 click 才開系統的檔案選擇器', () => {
  const ids = SOFT_KEYS.map((k) => k.id);
  assert.equal(ids[ids.indexOf('paste') + 1], 'upload');
  assert.equal(softKeySeq('upload'), '');
  const src = read('js/softkeys.js');
  assert.match(src, /id === 'upload'/);
  assert.match(src, /openUploadPicker/, '開選擇器的函式在 click 分支呼叫');
  const tabs = WS.js('js/tabs.js');
  assert.match(tabs, /type: 'file'[^\n]*multiple/, '檔案選擇器可多選、不限 accept（iOS 才會給照片／相機／檔案三個選項）');
  assert.doesNotMatch(tabs, /accept:/);
});

// ---- endpoint ----
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-upload-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
let srv, base;
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  base = srv.url.replace(/\/$/, '');
});
after(() => { srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* Windows 偶爾還鎖著 */ } });
const up = (body, name, headers = {}) => fetch(base + '/api/upload-file', { method: 'POST',
  headers: { 'x-cc-token': srv.token, 'content-type': 'application/octet-stream', 'x-cc-name': encodeURIComponent(name), ...headers }, body });

test('POST /api/upload-file：存成 cc-client/uploads 底下、保留清理過的原檔名，回傳絕對路徑', async () => {
  const r = await (await up(Buffer.from('hello'), '我的 影片.mov')).json();
  assert.equal(r.ok, true);
  assert.equal(path.basename(r.path), '我的_影片.mov');
  assert.ok(path.isAbsolute(r.path));
  assert.ok(r.path.startsWith(path.join(HOME, 'cc-client', 'uploads') + path.sep));
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'hello');
  const r2 = await (await up(Buffer.from('x'), '我的 影片.mov')).json();
  assert.notEqual(r2.path, r.path, '同名檔不互相覆蓋');
});

test('POST /api/upload-file：路徑穿越的檔名只留檔名；空檔照存、沒帶 token 被拒', async () => {
  const r = await (await up(Buffer.from('x'), '../../../evil.sh')).json();
  assert.equal(r.ok, true);
  assert.equal(path.basename(r.path), 'evil.sh');
  assert.ok(r.path.startsWith(path.join(HOME, 'cc-client', 'uploads') + path.sep));
  const empty = await (await up(Buffer.alloc(0), 'a.txt')).json();
  assert.equal(empty.ok, true, '0 位元組的檔照存');
  assert.equal(fs.statSync(empty.path).size, 0);
  const st = await fetch(base + '/api/upload-file', { method: 'POST', body: 'x' }).then((x) => x.status);
  assert.equal(st, 403);
});

test('saveUpload：宣告的大小（content-length）超過上限直接拒絕，不建目錄', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-up-'));
  const r = await saveUpload(Readable.from([Buffer.from('x')]), { dir: path.join(dir, 'u'), name: 'a.bin', max: 10, declared: 11 });
  assert.deepEqual([r.ok, r.status], [false, 413]);
  assert.equal(fs.existsSync(path.join(dir, 'u')), false);
});

test('saveUpload：實際串流超過上限（沒宣告大小或宣告不實）中途停下、刪掉寫了一半的檔', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-up-'));
  const r = await saveUpload(Readable.from([Buffer.alloc(6), Buffer.alloc(6)]), { dir, name: 'a.bin', max: 10 });
  assert.deepEqual([r.ok, r.status], [false, 413]);
  const left = fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile());
  assert.deepEqual(left, [], '不留下半個檔');
  const ok = await saveUpload(Readable.from([Buffer.alloc(10)]), { dir, name: 'b.bin', max: 10 });
  assert.equal(ok.ok, true, '剛好等於上限可以');
  assert.equal(fs.statSync(ok.path).size, 10);
});

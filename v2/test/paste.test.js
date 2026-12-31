// 貼上（#50）：剪貼簿讀取的決策、讀不到時的訊息、送進 PTY 的字串都是純函式（web/js/paste-map.js），在這裡測。
// 真的剪貼簿、iOS 的「貼上」確認泡泡只能真機驗。
import * as WS from './web-src.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readClipboard, readPasteData, pasteErrorText, pasteBody, stripBracket, needsConvert, fitSize, CONVERT_MAX_EDGE,
  CONVERT_MAX_BYTES, emptyPasteText, uploadFailText, EMPTY_PASTE_TEXT } from '../web/js/paste-map.js';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => fs.readFileSync(path.join(web, f), 'utf8');

const blob = (s, type = 'text/plain') => ({ type, text: async () => s });
const item = (map) => ({ types: Object.keys(map), getType: async (t) => map[t] });
const err = (name) => Object.assign(new Error(name), { name });
// 假剪貼簿：記下呼叫了哪些方法
function fakeClip({ items, readErr, text = '', textErr, noRead = false } = {}) {
  const calls = [];
  const c = {
    calls,
    readText: async () => { calls.push('readText'); if (textErr) throw textErr; return text; },
  };
  if (!noRead) c.read = async () => { calls.push('read'); if (readErr) throw readErr; return items || []; };
  return c;
}

test('有 read()：文字從 ClipboardItem 的 text/plain 取，不再呼叫 readText（iOS 第二次讀會被拒或再跳泡泡） (#50)', async () => {
  const c = fakeClip({ items: [item({ 'text/plain': blob('hello') })] });
  assert.deepEqual(await readClipboard(c), { text: 'hello' });
  assert.deepEqual(c.calls, ['read']);
});

test('同時有文字與圖片時當文字貼（Excel／Word 複製） (#50)', async () => {
  const png = { type: 'image/png' };
  const c = fakeClip({ items: [item({ 'image/png': png }), item({ 'text/plain': blob('A1'), 'image/png': png })] });
  assert.deepEqual(await readClipboard(c), { text: 'A1' });
});

test('只有圖片：回傳圖片 blob (#50)', async () => {
  const png = { type: 'image/png' }, jpg = { type: 'image/jpeg' };
  const c = fakeClip({ items: [item({ 'image/png': png }), item({ 'image/jpeg': jpg })] });
  assert.deepEqual(await readClipboard(c), { images: [png, jpg] });
});

test('文字是空的、同時有圖片：貼圖片（iOS 複製照片可能附一段空文字） (#62)', async () => {
  const png = { type: 'image/png' };
  const c = fakeClip({ items: [item({ 'text/plain': blob(''), 'image/png': png })] });
  assert.deepEqual(await readClipboard(c), { images: [png] });
});

test('同一個項目有 HEIC 與 PNG：挑 claude 認得的 PNG，省一次轉檔；只有 HEIC 就給 HEIC（之後轉成 JPEG） (#62)', async () => {
  const heic = { type: 'image/heic' }, png = { type: 'image/png' };
  assert.deepEqual(await readClipboard(fakeClip({ items: [item({ 'image/heic': heic, 'image/png': png })] })), { images: [png] });
  assert.deepEqual(await readClipboard(fakeClip({ items: [item({ 'image/heic': heic })] })), { images: [heic] });
});

test('系統的「貼上」（paste 事件的 clipboardData）：非空文字優先，否則圖片檔；都沒有回 null (#62)', () => {
  const dt = ({ text = '', items = [], files = [] }) => ({ getData: (t) => (t === 'text/plain' ? text : ''), items, files });
  const heic = { type: 'image/heic' }, png = { type: 'image/png' };
  const fileItem = (f) => ({ kind: 'file', type: f.type, getAsFile: () => f });
  assert.deepEqual(readPasteData(dt({ text: 'hi', items: [fileItem(png)] })), { text: 'hi' });
  assert.deepEqual(readPasteData(dt({ items: [{ kind: 'string', type: 'text/html' }, fileItem(heic)] })), { images: [heic] });
  assert.deepEqual(readPasteData(dt({ files: [png, { type: 'application/pdf' }] })), { images: [png] }, 'items 沒有檔案時看 files');
  assert.equal(readPasteData(dt({})), null);
  assert.equal(readPasteData(null), null);
});

test('轉檔判定：claude 認得 png／jpeg／gif／webp 原檔照傳；HEIC、bmp、沒有 type 都轉 JPEG；長邊縮到 2048、不放大 (#62)', () => {
  for (const t of ['image/png', 'image/jpeg', 'IMAGE/WEBP', 'image/gif; x=1']) assert.equal(needsConvert(t), false, t);
  for (const t of ['image/heic', 'image/heif', 'image/bmp', '', undefined]) assert.equal(needsConvert(t), true, String(t));
  assert.equal(CONVERT_MAX_EDGE, 2048);
  assert.deepEqual(fitSize(4032, 3024), { w: 2048, h: 1536 });
  assert.deepEqual(fitSize(3024, 4032), { w: 1536, h: 2048 });
  assert.deepEqual(fitSize(800, 600), { w: 800, h: 600 });
  assert.deepEqual(fitSize(0, 0), { w: 1, h: 1 });
});

test('太大的圖片即使是 claude 認得的格式也轉檔縮圖：iOS 複製照片可能給原尺寸 PNG，超過伺服器 30MB 上限', () => {
  assert.ok(CONVERT_MAX_BYTES < 30 * 1024 * 1024, '門檻要低於伺服器上限');
  assert.equal(needsConvert('image/png', CONVERT_MAX_BYTES), false, '剛好在門檻上不轉');
  assert.equal(needsConvert('image/png', CONVERT_MAX_BYTES + 1), true);
  assert.equal(needsConvert('image/jpeg', 40 * 1024 * 1024), true);
  assert.equal(needsConvert('image/png'), false, '沒給大小＝只看格式（拖入的原檔路徑不受伺服器上限影響）');
});

test('讀不到東西時，提示附上實際讀到的格式（真機查問題用）；上傳失敗附格式與大小', async () => {
  assert.equal(emptyPasteText({}), EMPTY_PASTE_TEXT);
  assert.equal(emptyPasteText(undefined), EMPTY_PASTE_TEXT);
  assert.equal(emptyPasteText({ types: ['text/html', 'image/heic'] }), EMPTY_PASTE_TEXT + '（讀到的格式：text/html、image/heic）');
  const info = {};
  assert.equal(await readClipboard(fakeClip({ items: [item({ 'text/plain': blob('') }), item({ 'text/html': blob('<b></b>'), 'text/rtf': blob('') })] }), info), null);
  assert.deepEqual(info.types, ['text/plain', 'text/html+text/rtf'], 'readClipboard 記下每個 ClipboardItem 的格式');
  const info2 = {};
  const dt = { types: ['text/html'], getData: () => '', items: [{ kind: 'file', type: 'application/pdf', getAsFile: () => null }], files: [] };
  assert.equal(readPasteData(dt, info2), null);
  assert.deepEqual(info2.types, ['text/html', 'application/pdf'], 'readPasteData 記下字串格式與檔案格式');
  assert.equal(uploadFailText({ type: 'image/png', size: 40 * 1024 * 1024 }, 'HTTP 413'), '圖片上傳失敗（image/png，40960KB）：HTTP 413');
  assert.equal(uploadFailText({}, undefined), '圖片上傳失敗（未知格式，0KB）：');
});

test('接線：觸控裝置的系統貼上由 paste 事件接手（桌面照舊只攔）、空剪貼簿有提示、上傳前先轉檔、CSP 允許 blob: 圖片 (#62)', () => {
  const tabs = WS.js('js/tabs.js');
  assert.match(tabs, /pane\.addEventListener\('paste', \(e\) => \{\s*e\.preventDefault\(\); e\.stopImmediatePropagation\(\);\s*if \(!document\.body\.classList\.contains\('touch'\) \|\| Date\.now\(\) - lastPasteAt < 1000/);
  assert.match(tabs, /readPasteData\(e\.clipboardData, info\)/);
  assert.match(tabs, /if \(!r\) return void toast\(emptyPasteText\(info\)/);
  assert.ok(!/await uploadImage\(/.test(tabs), '貼上與拖入都先經 toClaudeImage');
  assert.match(read('index.html'), /img-src 'self' https: data: blob:;/);
});

test('分享選單拷貝的連結只有 text/uri-list（沒有 text/plain）也要貼得上', async () => {
  const c = fakeClip({ items: [item({ 'text/uri-list': blob('# c\r\nhttps://example.com/a\r\n') })] });
  assert.deepEqual(await readClipboard(c), { text: 'https://example.com/a' });
  const dt = { getData: (t) => (t === 'text/uri-list' ? 'https://example.com/b' : ''), items: [], files: [] };
  assert.deepEqual(readPasteData(dt), { text: 'https://example.com/b' });
});

test('剪貼簿是空的：回 null (#50)', async () => {
  assert.equal(await readClipboard(fakeClip({ items: [] })), null);
  assert.equal(await readClipboard(fakeClip({ items: [item({ 'text/plain': blob('') })] })), null);
});

test('沒有 read()：才退回 readText (#50)', async () => {
  const c = fakeClip({ noRead: true, text: 'x' });
  assert.deepEqual(await readClipboard(c), { text: 'x' });
  assert.deepEqual(c.calls, ['readText']);
});

test('read() 被使用者或瀏覽器拒絕（NotAllowedError）：直接拋出，不再試 readText (#50)', async () => {
  const c = fakeClip({ readErr: err('NotAllowedError'), text: 'x' });
  await assert.rejects(readClipboard(c), { name: 'NotAllowedError' });
  assert.deepEqual(c.calls, ['read']);
});

test('read() 因其他原因失敗（不支援的格式等）：照舊退回 readText，桌面行為不變 (#50)', async () => {
  const c = fakeClip({ readErr: err('DataError'), text: 'x' });
  assert.deepEqual(await readClipboard(c), { text: 'x' });
  assert.deepEqual(c.calls, ['read', 'readText']);
});

test('沒有剪貼簿 API：拋出 NoClipboard (#50)', async () => {
  await assert.rejects(readClipboard(undefined), { name: 'NoClipboard' });
});

test('讀不到剪貼簿時的訊息：非安全來源要說要用 https、被拒要說權限 (#50)', () => {
  assert.match(pasteErrorText(err('NoClipboard'), { secure: false }), /https/);
  assert.match(pasteErrorText(err('NotAllowedError'), { secure: false }), /https/, '非安全來源優先說原因');
  assert.match(pasteErrorText(err('NotAllowedError'), { secure: true }), /允許|拒絕/);
  assert.match(pasteErrorText(err('NoClipboard'), { secure: true }), /不支援/);
  assert.match(pasteErrorText(err('Whatever'), { secure: true }), /讀取剪貼簿失敗/);
});

test('送進 PTY 的字串：有換行一律包 bracketed、換行改 \\r、剪貼簿裡的標記先去掉 (#50)', () => {
  assert.equal(pasteBody('abc'), 'abc');
  assert.equal(pasteBody('a\nb\r\nc'), '\x1b[200~a\rb\rc\x1b[201~');
  assert.equal(pasteBody('x\x1b[201~y'), 'xy');
  assert.equal(stripBracket('\x1b[200~q\x1b[201~'), 'q');
});

test('tabs.js 的貼上走 paste-map，並 export pasteInto 給鍵列用；送出帶 fromPaste (#50)', () => {
  const js = WS.js('js/tabs.js');
  assert.match(js, /export async function pasteInto\(tab\)/);
  assert.match(js, /readClipboard\(navigator\.clipboard, info\)/);
  assert.match(js, /feed\(tab, pasteBody\(r\.text\), true\)/);
  assert.ok(!/readText\(/.test(js), 'tabs.js 不可自己再呼叫 readText');
});

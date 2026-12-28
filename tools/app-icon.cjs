// App 圖示產生器（CC-140）：從一張透明底的方形 PNG（建議 1024px）產出打包、視窗、網頁要用的全部圖示。
//   npm run icon -- [來源.png]（＝electron tools/app-icon.cjs；要 Electron 的 nativeImage 縮圖，所以不能用 node 跑）
//   不帶參數＝從 tools/app-icon-source.png 重產；帶新來源＝先把它存成 1024px 的 tools/app-icon-source.png（換圖就是這樣換）
// 產物（都 commit 進 repo，打包與執行期直接讀，不在打包時才產）：
//   electron/icon/app.png   512px：Linux 視窗圖示、macOS 原始碼版的 Dock 圖示
//   electron/icon/app.ico   16/24/32/48/256：exe（build.win.icon）、Windows 視窗與工作列、NSIS 安裝檔、原始碼版捷徑
//   electron/icon/app.icns  16～1024：macOS .app（build.mac.icon）
//   v2/web/favicon.ico      16/32/48：瀏覽器分頁
// 小尺寸（≤48）先裁到圖案本體的外框再縮，不然四周的透明邊在 16px 會吃掉 1～2px；256 以上保留原圖留白（macOS 需要）。
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const OUT = path.join(root, 'electron', 'icon');
const SOURCE = path.join(__dirname, 'app-icon-source.png');
const ICO_SIZES = [16, 24, 32, 48, 256];
const FAVICON_SIZES = [16, 32, 48];
const SMALL = 48;
// ICNS 類型 → 實際像素邊長（全部存 PNG；ic11／ic12／ic13／ic10 是 16／32／128／512 的 @2x，ic14 和 ic10 重複不放）
const ICNS = [['icp4', 16], ['icp5', 32], ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic09', 512], ['ic10', 1024]];

function fail(msg) { console.error('產生圖示失敗：' + msg); app.exit(1); }

// 圖案本體（alpha > 0）的正方形外框，四周留 2%
function contentSquare(img) {
  const { width, height } = img.getSize(); const bmp = img.toBitmap();
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (bmp[(y * width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return { x: 0, y: 0, width, height };
  const side = Math.min(width, height, Math.round(Math.max(x1 - x0 + 1, y1 - y0 + 1) * 1.04));
  const clamp = (v, max) => Math.max(0, Math.min(max - side, v));
  return { x: clamp(Math.round((x0 + x1 + 1 - side) / 2), width), y: clamp(Math.round((y0 + y1 + 1 - side) / 2), height), width: side, height: side };
}

// 大幅縮小一次做完會鋸齒：先逐次對半，最後一步縮到目標
function scaled(img, size) {
  let cur = img;
  while (cur.getSize().width / 2 >= size) { const w = Math.round(cur.getSize().width / 2); cur = cur.resize({ width: w, height: w, quality: 'best' }); }
  return cur.getSize().width === size ? cur : cur.resize({ width: size, height: size, quality: 'best' });
}

// nativeImage.toBitmap 是 premultiplied BGRA；ICO 的 BMP 要 straight alpha
function straightBgra(img) {
  const b = Buffer.from(img.toBitmap());
  for (let i = 0; i < b.length; i += 4) {
    const a = b[i + 3]; if (a === 0 || a === 255) continue;
    for (let c = 0; c < 3; c++) b[i + c] = Math.min(255, Math.round(b[i + c] * 255 / a));
  }
  return b;
}

// 32 位元 BMP 圖示項：BITMAPINFOHEADER（高度×2）＋由下往上的 BGRA＋全 0 的 AND 遮罩（每列補到 4 bytes）
function bmpEntry(img, size) {
  const px = straightBgra(img);
  const maskRow = Math.ceil(size / 32) * 4;
  const out = Buffer.alloc(40 + size * size * 4 + maskRow * size);
  out.writeUInt32LE(40, 0); out.writeInt32LE(size, 4); out.writeInt32LE(size * 2, 8);
  out.writeUInt16LE(1, 12); out.writeUInt16LE(32, 14); out.writeUInt32LE(size * size * 4 + maskRow * size, 20);
  for (let y = 0; y < size; y++) px.copy(out, 40 + (size - 1 - y) * size * 4, y * size * 4, (y + 1) * size * 4);
  return out;
}

// ICO：256 存 PNG（Vista 起支援、檔案小），其他存 BMP（NSIS、舊版工具只吃 BMP）
function ico(images) {
  const entries = images.map(({ size, img }) => ({ size, data: size >= 256 ? img.toPNG() : bmpEntry(img, size) }));
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  let offset = head.length;
  entries.forEach(({ size, data }, i) => {
    const o = 6 + 16 * i;
    head[o] = size >= 256 ? 0 : size; head[o + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(data.length, o + 8); head.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...entries.map((e) => e.data)]);
}

function icns(pngOf) {
  const parts = ICNS.map(([type, size]) => {
    const data = pngOf(size); const h = Buffer.alloc(8);
    h.write(type, 0, 'ascii'); h.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([h, data]);
  });
  const body = Buffer.concat(parts); const h = Buffer.alloc(8);
  h.write('icns', 0, 'ascii'); h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}

app.whenReady().then(() => {
  const arg = process.argv.slice(2).filter((a) => !a.startsWith('-') && path.resolve(a) !== __filename).pop();
  if (arg && !/\.png$/i.test(arg)) return fail('用法：npm run icon -- [來源.png]');
  const src = arg ? path.resolve(arg) : SOURCE;
  const base = nativeImage.createFromPath(src);
  if (base.isEmpty()) return fail('讀不到 ' + src);
  const { width, height } = base.getSize();
  if (width !== height || width < 512) return fail(`來源要是 ≥512px 的正方形，拿到 ${width}x${height}`);

  const small = base.crop(contentSquare(base));
  const at = (size) => scaled(size <= SMALL ? small : base, size);
  const cache = new Map(); const png = (size) => { if (!cache.has(size)) cache.set(size, at(size).toPNG()); return cache.get(size); };

  fs.mkdirSync(OUT, { recursive: true });
  const write = (file, buf) => { fs.writeFileSync(file, buf); console.log(`${path.relative(root, file)}  ${(buf.length / 1024).toFixed(1)} KB`); };
  if (src !== SOURCE) write(SOURCE, scaled(base, 1024).toPNG());
  write(path.join(OUT, 'app.png'), png(512));
  write(path.join(OUT, 'app.ico'), ico(ICO_SIZES.map((size) => ({ size, img: at(size) }))));
  write(path.join(OUT, 'app.icns'), icns(png));
  write(path.join(root, 'v2', 'web', 'favicon.ico'), ico(FAVICON_SIZES.map((size) => ({ size, img: at(size) }))));
  app.quit();
});

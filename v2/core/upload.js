// 上傳的一般檔案（手機鍵列的「上傳」鍵：影片、PDF 等非圖片）存成電腦上的副本，前端再把路徑貼進 claude。
// 圖片另走 /api/paste-image（前端先把 HEIC 轉成 JPEG）。存在 cc-client/uploads/<時間>-<亂數>/<原檔名>：
// 保留原檔名讓 claude 看得懂是什麼檔，一個檔一個資料夾所以同名不互相覆蓋。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const UPLOAD_MAX_BYTES = 100 * 1024 * 1024; // 與 web/js/paste-map.js 的 UPLOAD_MAX_BYTES 相同
const NAME_MAX_BYTES = 200;
const WIN_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

// 使用者給的檔名 → 安全的單一檔名：只留最後一段（擋 ../ 與絕對路徑）、去控制字元，
// 空白與 shell／Windows 會解讀的字元換成底線（貼進 claude 的路徑不必加引號）、開頭與結尾的點去掉（Windows 存檔時會吃掉結尾的點，回傳的路徑就對不上）；
// 太長時以字元（不切斷 emoji 的 surrogate pair）截主檔名、保留副檔名。
export function uploadName(raw) {
  let s = String(raw ?? '').split(/[\\/]/).pop();
  s = s.replace(/[\x00-\x1f\x7f]/g, '').replace(/[\s<>:"|?*'`$&;()!#%{}[\]^~]/g, '_').replace(/^\.+|\.+$/g, '');
  if (!s) return 'file';
  if (WIN_RESERVED.test(s)) s = '_' + s;
  if (Buffer.byteLength(s) > NAME_MAX_BYTES) {
    const ext = path.extname(s).slice(0, 20);
    const stem = Array.from(s.slice(0, s.length - ext.length));
    while (Buffer.byteLength(stem.join('') + ext) > NAME_MAX_BYTES) stem.pop();
    s = stem.join('') + ext;
  }
  return s;
}

const tooBig = (max) => ({ ok: false, status: 413, error: `檔案超過 ${Math.round(max / 1024 / 1024)}MB 上限` });

// 把請求本體串流寫進 dir 底下的新資料夾（不整個讀進記憶體）。declared＝content-length（有的話先擋）；
// 實際位元組數超過 max 就中止、刪掉寫了一半的檔與資料夾。回 { ok, path } 或 { ok:false, status, error }（413 時呼叫端要關掉連線，不收剩下的本體）。
// 0 位元組的檔照存（使用者真的可能選空檔）。
export async function saveUpload(stream, { dir, name, max = UPLOAD_MAX_BYTES, declared }) {
  if (Number(declared) > max) return tooBig(max);
  const sub = path.join(dir, `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`);
  await fsp.mkdir(sub, { recursive: true });
  const file = path.join(sub, uploadName(name));
  let n = 0;
  const count = new Transform({ transform(chunk, _e, cb) { n += chunk.length; cb(n > max ? Object.assign(new Error('too big'), { tooBig: true }) : null, chunk); } });
  try {
    await pipeline(stream, count, fs.createWriteStream(file));
  } catch (e) {
    await fsp.rm(sub, { recursive: true, force: true });
    return e.tooBig ? tooBig(max) : { ok: false, status: 500, error: String(e.message || e) };
  }
  return { ok: true, path: file };
}

// 檔案檢視頁（#71）：GET /view/<對話 id>/<簽章>/<目錄>/<相對路徑…>，在 /api 之外（新分頁的導覽帶不了 x-cc-token）。
// 簽章網址本身就是授權（core/viewer.js）；能看的範圍每次依當下的相關筆記清單重新判斷。
// 遠端入口沒有裝置 cookie 的請求（sandbox 頁面的子資源不帶 SameSite=Strict 的 cookie）由閘門判成 view，只會進到這個 handler。
// 這個 handler 對 /view 底下的所有請求都自己結束回應（不 next）：不讓 express.static 看到 ../ 之類的路徑。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { registry } from '../../core/plugins.js';
import { settings } from '../../core/settings.js';
import { resolveTarget, headersFor, mdPage, within, shellPage, SHELL_CSP } from '../../core/viewer.js';
import { listNotes } from './note-list.js';

const MD_MAX = 2 * 1024 * 1024;
const LIST_TTL = 3000;

export function viewHandler({ findConv, viewKeys }) {
  const nope = (res, code = 404) => { if (!res.headersSent) res.status(code).set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(code === 405 ? 'method not allowed' : 'not found'); };
  // 一個頁面的圖片、css 會連發好幾十個請求：清單短暫快取（同一筆對話 3 秒內共用），不要每個請求都重建
  const lists = new Map(); // convId → { at, p }
  const notesOf = (c) => {
    const now = Date.now(), o = lists.get(c.id);
    if (o && now - o.at < LIST_TTL) return o.p;
    for (const [k, v] of lists) if (now - v.at >= LIST_TTL) lists.delete(k);
    const p = listNotes(c); p.catch(() => lists.delete(c.id));
    lists.set(c.id, { at: now, p });
    return p;
  };
  return async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return nope(res, 405);
      if (!registry.switch(await settings.get(), 'notes')) return nope(res); // 只看開關（B9）：notes 非 explicit，與舊的 isOn 相同
      const v = viewKeys.verify(req.originalUrl);
      if (!v) return nope(res);
      const c = await findConv(v.convId);
      if (!c) return nope(res);
      const t = resolveTarget(v, await notesOf(c));
      if (!t) return nope(res);
      const real = within(t.file, v.dir); // realpath 後仍要在那個目錄底下、沒有 . 開頭的段（擋 symlink／junction／8.3 短檔名）
      const st = real && (await fsp.stat(real).catch(() => null));
      if (!st || !st.isFile()) return nope(res);
      const name = real.split(/[\\/]/).pop();
      if (t.ext === '.md' && st.size > MD_MAX) return nope(res);
      // standalone 網頁 App 用的外殼（#72）：同一個網址去掉查詢字串就是內容本身
      if (req.query.shell === '1') {
        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': SHELL_CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        return req.method === 'HEAD' ? res.end() : res.send(shellPage(name, req.originalUrl.split('?')[0], t.ext));
      }
      // 不帶 Content-Length：stat 與讀檔之間檔案可能正被 Claude 改寫，長度對不上會弄壞連線
      res.status(200).set(headersFor(t.ext));
      if (req.method === 'HEAD') return res.end();
      if (t.ext === '.md') return res.send(mdPage(name, await fsp.readFile(real, 'utf8')));
      const s = fs.createReadStream(real);
      s.on('error', () => res.destroy());
      s.pipe(res);
    } catch { nope(res); }
  };
}

export default function mount(app, ctx) {
  app.use('/view', viewHandler(ctx));
}

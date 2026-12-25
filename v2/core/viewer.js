// 檔案檢視頁（#71）：手機／遠端裝置上用瀏覽器直接看對話產出的 html／md／圖片／pdf。
// 網址 /view/<對話 id>/<簽章>/<目錄>/<相對路徑…>：簽章＝HMAC(行程內金鑰, 對話 id)，伺服器重啟或撤銷裝置時換金鑰就全部失效。
// 簽章只證明「這個網址是工作台自己發的」；能看哪些檔案每次都由路由依當下的相關筆記清單重新判斷（resolveTarget）。
// 頁面一律用 CSP sandbox 隔離成 opaque origin：生成頁的 script 讀不到工作台的 token、呼叫不了 /api、/ws。
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const VIEW_PREFIX = '/view/';
// 回應的 Content-Type 只看副檔名（不猜內容；另加 nosniff）。查不到的一律不給。
export const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.md': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.pdf': 'application/pdf',
};
// 能執行 script 的類型要 sandbox；md 是我們自己渲染的，連 script 都不給。
// 點陣圖與 pdf 不加：不會跑頁面 script，而且有的瀏覽器在 sandbox 裡不顯示 pdf。
const SANDBOX = 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads';
const MD_CSP = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:";
export function headersFor(ext) {
  const h = { 'Content-Type': TYPES[ext], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  if (ext === '.md') h['Content-Security-Policy'] = MD_CSP;
  else if (ext === '.html' || ext === '.htm' || ext === '.svg') h['Content-Security-Policy'] = SANDBOX;
  return h;
}

const ID_RE = /^[\w-]{1,80}$/;
const SIG_LEN = 32;
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const unb64 = (s) => { if (!/^[\w-]+$/.test(s)) return null; try { return Buffer.from(s, 'base64url').toString('utf8'); } catch { return null; } };
// 每一段都要解得開、不能是空的、. 或 .. 開頭（含 .git、.env）、不能藏分隔符或磁碟代號
const badSeg = (s) => !s || s.startsWith('.') || /[\\/:\0]/.test(s);

/** 簽章金鑰：只在這個行程的記憶體裡。rotate() 讓之前發出去的網址全部失效（撤銷裝置時用）。 */
export function createViewKeys({ secret = randomBytes(32) } = {}) {
  let key = secret;
  const sign = (convId) => createHmac('sha256', key).update('view\n' + convId).digest('base64url').slice(0, SIG_LEN);
  return {
    /** 某對話某個檔案的檢視網址（路徑部分，不含 origin） */
    url(convId, file) {
      return `${VIEW_PREFIX}${encodeURIComponent(convId)}/${sign(convId)}/${b64(path.dirname(file))}/${encodeURIComponent(path.basename(file))}`;
    },
    /** 原始（未解碼）路徑 → { convId, dir, rel: [段…] }；格式不對或簽章不符回 null */
    verify(rawPath) {
      const v = parseViewPath(rawPath);
      if (!v) return null;
      const want = Buffer.from(sign(v.convId)), got = Buffer.from(v.sig);
      return want.length === got.length && timingSafeEqual(want, got) ? v : null;
    },
    rotate() { key = randomBytes(32); },
  };
}

export function parseViewPath(rawPath) {
  const p = String(rawPath || '').split('?')[0];
  if (!p.startsWith(VIEW_PREFIX)) return null;
  const parts = p.slice(VIEW_PREFIX.length).split('/');
  if (parts.length < 4) return null;
  const [cid, sig, dirB64, ...raw] = parts;
  let convId; const rel = [];
  try { convId = decodeURIComponent(cid); for (const s of raw) rel.push(decodeURIComponent(s)); } catch { return null; }
  if (!ID_RE.test(convId) || !/^[\w-]{32}$/.test(sig)) return null;
  if (rel.some(badSeg)) return null;
  const dir = unb64(dirB64);
  if (!dir || dir.includes('\0') || !path.isAbsolute(dir) || path.normalize(dir) !== dir) return null;
  return { convId, sig, dir, rel };
}

// 只有 Windows 的檔案系統一律不分大小寫；其他平台照字面比（大小寫敏感的磁碟上，不同大小寫是不同的檔）
const keyOf = process.platform === 'win32' ? (p) => path.resolve(p).toLowerCase() : (p) => path.resolve(p);
// html 引用的資源只放行這些（頁面會用到的）；json、md、pdf、html 要本身在清單上才看得到，免得放在大資料夾（家目錄、repo 根）的 html 把整棵樹的文件都帶出來
export const RESOURCE_EXT = new Set(['.css', '.js', '.mjs', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.woff', '.woff2', '.ttf', '.otf']);
/**
 * 能不能看：只有這筆對話目前清單上的檔案本身，或清單上某個（還在的）html 所在目錄（含子目錄）底下、RESOURCE_EXT 的資源。
 * notes：相關筆記清單（{ path, ext, exists }）。回 { file, ext } 或 null。不碰檔案系統（realpath 由呼叫端做，見 within）。
 */
export function resolveTarget({ dir, rel }, notes) {
  const file = path.join(dir, ...rel);
  const ext = path.extname(file).toLowerCase();
  if (!TYPES[ext]) return null;
  const k = keyOf(file);
  if (notes.some((n) => keyOf(n.path) === k)) return { file, ext };
  const d = keyOf(dir);
  // 只靠回覆文字提到的 html（mention）不放行同目錄資源：提到家目錄下的一頁，不該讓整個目錄的圖片都看得到
  if (RESOURCE_EXT.has(ext) && notes.some((n) => n.ext === 'html' && n.exists !== false && !n.mention && keyOf(path.dirname(n.path)) === d)) return { file, ext };
  return null;
}

/** realpath 之後仍在 dir 底下，而且相對路徑沒有任何一段以 . 開頭（Windows 的 8.3 短檔名 CLAUDE~1 解開後也擋得到）。回真實路徑或 null */
export function within(file, dir, { realpath = fs.realpathSync.native } = {}) {
  let rf, rd;
  try { rf = realpath(file); rd = realpath(dir); } catch { return null; }
  const rel = path.relative(rd, rf);
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).some((s) => !s || s.startsWith('.'))) return null;
  return rf;
}

// md 在伺服器端用前端同一支 md.js 渲染（零依賴；先整段 escape 再做行內語法），頁面不必載任何腳本
const MD_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'md.js');
let renderMd = null;
function mdRenderer() {
  if (!renderMd) { const win = {}; vm.runInNewContext(fs.readFileSync(MD_JS, 'utf8'), { window: win }); renderMd = win.renderMarkdown; }
  return renderMd;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MD_STYLE = `
:root { color-scheme: light dark; --bg: #fff; --fg: #1f2328; --dim: #59636e; --line: #d1d9e0; --panel: #f6f8fa; --accent: #0969da; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #e6edf3; --dim: #9198a1; --line: #3d444d; --panel: #151b23; --accent: #4493f8; } }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.75 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 20px 16px 48px; overflow-wrap: anywhere; }
h1, h2, h3, h4 { line-height: 1.35; margin: 1.2em 0 .5em; } h1 { font-size: 1.6em; } h2 { font-size: 1.3em; border-bottom: 1px solid var(--line); padding-bottom: 4px; } h3 { font-size: 1.1em; }
code { background: var(--panel); padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .9em; }
pre { background: var(--panel); border: 1px solid var(--line); padding: 10px 12px; border-radius: 8px; overflow: auto; } pre code { background: none; padding: 0; }
table { border-collapse: collapse; display: block; overflow: auto; margin: .6em 0; } th, td { border: 1px solid var(--line); padding: 5px 9px; }
blockquote { margin: .6em 0; padding: .2em .9em; border-left: 3px solid var(--accent); color: var(--dim); }
a { color: var(--accent); } img { max-width: 100%; } hr { border: 0; border-top: 1px solid var(--line); }`;
export function mdPage(name, text) {
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${esc(name)}</title><style>${MD_STYLE}</style></head><body><main class="md">${mdRenderer()(String(text))}</main></body></html>`;
}

// 外殼頁（#72）：iPhone「加入主畫面」的網頁 App（standalone）沒有網址列與上一頁，開了檢視頁就回不去。
// 前端在 standalone 時改開 `<檢視網址>?shell=1`：頂列放「返回工作台」（一般連結回 /，PTY 常駐，重載後照常 attach），內容照原網址載入。
// 外殼本身零腳本、不帶 token、不加 sandbox（sandbox 會傳給 iframe，蓋掉生成頁原本的 allow-popups 等旗標）；生成頁仍是自己那份 sandbox CSP。
// 圖片直接用 <img>（iframe 裡的圖片文件不會縮到畫面寬）；其他類型用 iframe。
export const SHELL_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico']);
const SHELL_STYLE = `
:root { color-scheme: light dark; --bg: #fff; --fg: #1f2328; --line: #d1d9e0; --panel: #f6f8fa; --accent: #0969da; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #e6edf3; --line: #3d444d; --panel: #151b23; --accent: #4493f8; } }
html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; height: 100dvh; background: var(--bg); color: var(--fg); font: 15px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", sans-serif; }
header { flex: none; display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 12px; background: var(--panel); border-bottom: 1px solid var(--line); }
header a { flex: none; display: inline-flex; align-items: center; min-height: 44px; padding: 0 6px; color: var(--accent); text-decoration: none; font-weight: 600; }
header span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .8; }
main { flex: 1; min-height: 0; overflow: auto; -webkit-overflow-scrolling: touch; }
iframe { display: block; width: 100%; height: 100%; border: 0; background: #fff; }
.img { display: flex; justify-content: center; padding: 8px; } .img img { max-width: 100%; height: auto; }`;
// Lucide chevron-left（介面不用單色符號）
const BACK_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
export function shellPage(name, src, ext) {
  const body = IMG_EXT.has(ext) ? `<div class="img"><img src="${esc(src)}" alt="${esc(name)}"></div>` : `<iframe src="${esc(src)}" title="${esc(name)}"></iframe>`;
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${esc(name)}</title><style>${SHELL_STYLE}</style></head><body>`
    + `<header><a href="/">${BACK_ICON}返回工作台</a><span>${esc(name)}</span></header><main>${body}</main></body></html>`;
}

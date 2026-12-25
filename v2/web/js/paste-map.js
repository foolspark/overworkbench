// paste-map.js — 貼上（#50）的純邏輯：不碰 DOM、不 import 其他模組，node 測試直接 import（v2/test/paste.test.js）。
// 呼叫端在 tabs.js 的 pasteInto（Ctrl+V／⌘V／右鍵「貼上」／手機鍵列的貼上鍵共用）。

export const stripBracket = (s) => String(s).replace(/\x1b\[20[01]~/g, '');

// claude 認得的圖片格式（伺服器 /api/paste-image 也收 bmp，但 claude 不認）。其他格式（iPhone 的 HEIC 等）在瀏覽器端轉成 JPEG 再上傳（#62）
export const CLAUDE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// size：iOS 複製照片可能給整張原尺寸 PNG（數十 MB），超過伺服器 30MB 上限會被擋，所以太大的也走轉檔縮圖
export const CONVERT_MAX_BYTES = 8 * 1024 * 1024;
export const needsConvert = (type, size = 0) => !CLAUDE_IMAGE_TYPES.includes(String(type || '').split(';')[0].trim().toLowerCase()) || size > CONVERT_MAX_BYTES;
export const CONVERT_MAX_EDGE = 2048; // px：轉檔時長邊縮到這以內（iOS 的 canvas 有像素上限；claude 收到大圖本來也會縮）
// 轉檔輸出的尺寸：等比縮到長邊 ≤ max，不放大
export function fitSize(w, h, max = CONVERT_MAX_EDGE) {
  const k = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
// 同一個項目有多種圖片格式時（例如 image/heic 與 image/png），先挑 claude 認得的，省一次轉檔
const pickImageType = (types) => types.find((t) => t.startsWith('image/') && !needsConvert(t)) || types.find((t) => t.startsWith('image/'));

// text/uri-list 內容 → 第一個網址（略過 # 註解行）
export const uriText = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || '';

// 讀剪貼簿 → { text } | { images: Blob[] } | null（空的）。clip＝navigator.clipboard。
// 只讀一次：有 read() 就從 ClipboardItem 取 text/plain，不再呼叫 readText——iOS 第二次讀可能被拒或再跳一次「貼上」泡泡。
// read() 是第一個 await：呼叫端在使用者手勢的處理函式裡同步呼叫本函式，iOS 才會放行。
// 同時有「非空的」文字與圖片（Excel／Word 複製）當文字貼；文字是空的就貼圖片（iOS 複製照片可能附一段空文字，#62）。
// read() 被拒（NotAllowedError）直接拋出；其他失敗（格式不支援等）照舊退回 readText。
export async function readClipboard(clip, info = {}) {
  if (!clip || (!clip.read && !clip.readText)) throw Object.assign(new Error('no clipboard'), { name: 'NoClipboard' });
  if (clip.read) {
    let items = null;
    try { items = await clip.read(); } catch (e) { if (e?.name === 'NotAllowedError' || !clip.readText) throw e; }
    if (items) {
      info.types = items.map((it) => [...it.types].join('+'));
      let text = '';
      const txt = items.find((it) => it.types.includes('text/plain'));
      if (txt) text = await (await txt.getType('text/plain')).text();
      // 分享選單的「拷貝」連結：iOS 可能只給 text/uri-list、沒有 text/plain
      if (!text) { const u = items.find((it) => it.types.includes('text/uri-list')); if (u) text = uriText(await (await u.getType('text/uri-list')).text()); }
      if (text) return { text };
      const images = [];
      for (const it of items) { const ty = pickImageType(it.types); if (ty) images.push(await it.getType(ty)); }
      return images.length ? { images } : null;
    }
  }
  const s = await clip.readText();
  return s ? { text: s } : null;
}

// 系統的「貼上」（paste 事件的 clipboardData，手機長按選單／鍵盤上的貼上，#62）→ 同 readClipboard 的結果與規則
export function readPasteData(dt, info = {}) {
  if (!dt) return null;
  info.types = [...(dt.types || [])].concat([...(dt.items || [])].filter((i) => i.kind === 'file').map((i) => i.type || '檔案'));
  const text = dt.getData?.('text/plain') || uriText(dt.getData?.('text/uri-list') || '');
  if (text) return { text };
  const images = [];
  for (const it of dt.items || []) if (it.kind === 'file' && String(it.type).startsWith('image/')) { const f = it.getAsFile(); if (f) images.push(f); }
  if (!images.length) for (const f of dt.files || []) if (String(f.type).startsWith('image/')) images.push(f);
  return images.length ? { images } : null;
}

// 讀不到時給使用者看的原因。secure＝window.isSecureContext：http://<區網 IP> 不是安全來源，navigator.clipboard 不存在或一律被拒。
export function pasteErrorText(e, { secure = true } = {}) {
  if (!secure) return '無法讀取剪貼簿：瀏覽器只在 https（例如 Tailscale 的網址）或本機開啟時允許貼上';
  if (e?.name === 'NotAllowedError') return '無法讀取剪貼簿：瀏覽器拒絕了（請在「貼上」提示中允許，或檢查網站權限）';
  if (e?.name === 'NoClipboard') return '無法讀取剪貼簿：這個瀏覽器不支援讀取剪貼簿';
  return '讀取剪貼簿失敗';
}
export const EMPTY_PASTE_TEXT = '剪貼簿裡沒有可以貼上的文字或圖片';
// 空的時候把 iOS 實際交出的格式附上，真機才查得出缺哪一種
export const emptyPasteText = (info) => EMPTY_PASTE_TEXT + (info?.types?.length ? `（讀到的格式：${info.types.join('、')}）` : '');
// 上傳失敗的提示：附上格式與大小（真機上查是格式不支援還是超過伺服器的 30MB 上限）。blob＝送出前的原檔
export const uploadFailText = (blob, error) => `圖片上傳失敗（${blob?.type || '未知格式'}，${Math.round((blob?.size || 0) / 1024)}KB）：${error || ''}`;

// 手機鍵列「上傳」（選照片／影片／檔案）：圖片走上面的圖片管線（HEIC 轉 JPEG＋/api/paste-image），其他走 /api/upload-file。
// 上限與伺服器 core/upload.js 的 UPLOAD_MAX_BYTES 相同；送出前先擋，免得手機傳了幾百 MB 才被拒
export const UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
export const isImageFile = (f) => String(f?.type || '').startsWith('image/');
export const uploadTooBig = (f) => (f?.size || 0) > UPLOAD_MAX_BYTES;
export function fileUploadFailText(f, error) {
  const name = f?.name || '檔案';
  if (uploadTooBig(f)) return `「${name}」超過 ${UPLOAD_MAX_BYTES / 1024 / 1024}MB 上限，沒有上傳`;
  return `「${name}」上傳失敗（${Math.round((f?.size || 0) / 1024)}KB）：${error || ''}`;
}

// 文字 → 送進 PTY 的字串。有換行一律包 bracketed：不包時開頭的換行會被 claude 當 Enter 送出草稿。
// 不看 term.modes：Ctrl+R 重連後重播可能沒帶到 ESC[?2004h，模式會誤判成關閉。
export function pasteBody(txt) {
  const body = stripBracket(txt).replace(/\r?\n/g, '\r');
  return /\r/.test(body) ? `\x1b[200~${body}\x1b[201~` : body;
}

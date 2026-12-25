// 自願贊助連結白名單：前端只傳 id，網址只在這裡定義（不放設定檔，避免任意網址流到「開外部程式」）。
// 空陣列＝關於頁不顯示贊助列。順序＝按鈕順序（台灣在前）。fork 的人改成自己的連結即可。
export const DONATE_LINKS = [
  { id: 'tw', label: '台灣贊助（Portaly：信用卡／LINE Pay）', url: 'https://portaly.cc/foolspark/support' },
  { id: 'kofi', label: '海外贊助（Ko-fi）', url: 'https://ko-fi.com/foolspark' },
];

// 只放行 https，用 URL parser 判斷（startsWith 可被 https://a.com.evil.example 之類繞過）
export function isSafeUrl(u) {
  try { return new URL(u).protocol === 'https:'; } catch { return false; }
}
export const donateList = (links = DONATE_LINKS) => links.map(({ id, label }) => ({ id, label }));
export function donateUrl(id, links = DONATE_LINKS) {
  const u = links.find((d) => d.id === id)?.url;
  return u && isSafeUrl(u) ? u : null;
}

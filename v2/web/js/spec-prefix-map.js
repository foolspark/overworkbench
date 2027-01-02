// spec-prefix-map.js — 需求規格表單的專案編號前綴（CC-49）純邏輯。不碰 DOM，node 測試直接載入。
// 格式規則同 core/spec/flow/prefix.js 的 PREFIX_RE（前端先擋一次，伺服器照樣再驗）。

const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,11}$/;

// 編號欄的 placeholder：<前綴>-001，沒設定是 T-001
export const sampleId = (prefix) => `${prefix || 'T'}-001`;
// commit 標記預覽：有編號用編號，沒有就用範例編號
export const tagText = (ticketId, prefix) => `[${ticketId || sampleId(prefix)} AC1.1]`;
// 前綴欄的檢查：空字串＝清空（合法）；不合格式回錯誤訊息
export const prefixError = (s) => {
  const t = String(s ?? '').trim();
  return !t || PREFIX_RE.test(t) ? '' : '前綴要英文字母開頭、最多 12 個英數字（例如 WB）';
};

// 接續卡片的純邏輯（不碰 DOM，node 測試直接載入）
// 選項按鈕的顯示文字：超過 max 字只顯示前 max 字＋...（title、輸入框、送出的內容仍用全文）
export const optLabel = (o, max = 20) => (o.length > max ? o.slice(0, max) + '...' : o);
// 待確認面板的「已答」標記：answerOpt 是選項代號（「B」）或沒有代號時的完整選項（T-006 D25、D28）
export const isAnsweredOpt = (o, answerOpt) => !!answerOpt && (o === answerOpt || (o.match(/^[A-Z](?=[\s.、:：（()）｜，,；;]|$)/) || [''])[0] === answerOpt);

// 接續寫入時間（T-028 R9）：同一本地日期只給 HH:MM，其他日子給 M/D HH:MM；null／無法解析回 ''
export const fmtHoTime = (iso, now = new Date()) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  const hm = p(d.getHours()) + ':' + p(d.getMinutes());
  const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return same ? hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
};

// 側欄滑過提示中接續那一段：沒有 raw 回 ''；updatedAt 有效時在前面加一行寫入時間
export const handoffTip = (handoff, now = new Date()) => {
  if (!handoff || !handoff.raw) return '';
  const t = fmtHoTime(handoff.updatedAt, now);
  return t ? '接續寫入：' + t + '\n' + handoff.raw : handoff.raw;
};

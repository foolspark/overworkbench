// specdev-map.js — 同一份 spec 已在別的分頁實做時（T-010 R5、D16）「新對話」對話框的提示文案與接續句。純函式，node 測試直接載入。
// server 收到開發指示的 start、發現同專案同編號的開發分頁還活著，回 {t:'spec-dev-busy', other}（other＝那個分頁的 termInfo，含 specDev＝'<mode>:<id>'）。

export const STOP_TEXT = '停止，不開這個對話';
export const TAKEOVER_TEXT = '結束舊分頁，在這個對話接續';
// 轉移＝重新開工：新對話靠檔案接續，不搬舊對話的內容（D16）
export const CONTINUE_NOTE = '（接續：另一個分頁原本在實做這份 spec，已經結束。先讀 spec、Trace、回顧、_報告.html 和 git log，判斷哪些切片已完成，再從未完成的切片接著做）';

const idOf = (other) => { const s = String(other?.specDev || ''); return s.slice(s.indexOf(':') + 1); };
export const busyText = (other) => `${idOf(other)} 已在分頁「${other?.title || '未命名'}」實做中`;
// 接續句接在第一句結尾：開頭「請照 <檔> 開發 <id>：」不動，devmark 照樣認得出
export const withTakeover = (prefill) => `${String(prefill || '').trimEnd()}\n\n${CONTINUE_NOTE}`;

// T-026（CC-73）詳細接續文件的純邏輯：不碰 DOM、不 import 延後載入的面板；node 測試、伺服器（features/handoff/lib/fullho.js）與前端共用這一份。
// 新對話第一句（D7）、憑證遮蔽（R9）。
// CC-82：拿掉定時自動詳細接續（排程、逐筆開關、模型設定），只留手動「用詳細接續開新對話」。
export const MASK = '［已遮蔽］';
const PROMPT_HEAD = '（工作台自動訊息）這個對話已閒置約 50 分鐘'; // CC-81 之前注入的那一句開頭：舊存檔裡還有，擷取時要濾掉

/** 這則使用者訊息是工作台送的那一句（備援擷取不算使用者原話，R4） */
export const isFullPrompt = (text) => typeof text === 'string' && text.trim().startsWith(PROMPT_HEAD);


/** R6：CC-72 過期小卡的擴充選項（ui/handoff-full.js 經 registerHintAction 註冊；Lucide 圖示名） */
export const FULLNEW_HINT = Object.freeze({ id: 'fullnew', icon: 'file-text', label: '用詳細接續開新對話' });

/** D7：新對話第一句，只帶路徑與指示（不放文件內容進命令列）。paths：依閱讀順序 1～2 個絕對路徑 */
export function newPrefill({ oldId, paths = [] } = {}) {
  const ps = paths.filter(Boolean).map((p) => String(p).replace(/[\r\n]+/g, ' '));
  const read = ps.length > 1 ? `${ps[0]}，再讀 ${ps[1]}` : ps[0] || '';
  return `接續上一個對話（${String(oldId || '').slice(0, 8)}）：先讀 ${read} 了解目標、決策、進度與下一步，讀完用三句話摘要現況，等我確認再動手。`;
}

// R9：疑似憑證的片段。順序有意義：先換掉 Bearer 後面的值，再換「鍵: 值」整段
const SECRET_RES = [
  /sk-ant-[A-Za-z0-9_-]+/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[po]_[A-Za-z0-9]+/g,
  /\bgithub_pat_[A-Za-z0-9_]+/g,
  /\bxox[bpas]-[A-Za-z0-9-]+/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /(token|secret|password|passwd|api[_-]?key|authorization)\s*[:=]\s*\S+/gi,
];
/** R9：符合憑證樣式的片段換成［已遮蔽］。不是字串＝空字串 */
export function maskSecrets(text) {
  if (typeof text !== 'string' || !text) return '';
  let s = text;
  for (const re of SECRET_RES) s = s.replace(re, MASK);
  return s;
}

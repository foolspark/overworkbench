// shellpid-map.js — 資訊欄「PID」分類（Terminal 分頁）與身分分類的選擇，純邏輯、不碰 DOM（node 測試直接載入）；畫面在 ui/inspector.js 的 pidSection。
// pid 來自 termInfo：伺服器只對 kind:'shell' 的終端帶（core/pty.js 的 pub），agent 終端沒有這欄。

export const PID_COPIED = '已複製 PID';

/**
 * 資訊欄標題區下面那一段身分分類要畫哪一種。Terminal 分頁一律 PID（不受「資訊欄顯示 SESSION」控制），
 * agent 分頁是 SESSION，設定 sessionInfo:false 時不畫。
 * @param {{kind?:string}|null|undefined} t 分頁物件
 * @param {{sessionInfo?:boolean}|null|undefined} settings
 * @returns {'pid'|'session'|null}
 */
export function idSectionOf(t, settings) {
  if (!t) return null;
  if (t.kind === 'shell') return 'pid';
  return settings?.sessionInfo === false ? null : 'session';
}

/**
 * @param {{kind?:string, alive?:boolean, pid?:number}|null|undefined} t 分頁物件
 * @returns {{pid:string, title:string} | null}  null＝整段不畫（不是 Terminal、沒在跑、沒有 pid）
 */
export function shellPidView(t) {
  if (!t || t.kind !== 'shell' || !t.alive || !Number.isSafeInteger(t.pid) || t.pid <= 0) return null;
  const pid = String(t.pid);
  return { pid, title: `PID：${pid}\n點一下複製` };
}

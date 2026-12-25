// livename-map.js — 資訊欄 session 名稱的顯示判斷（#147），純邏輯、不碰 DOM（node 測試直接載入）；畫面在 ui/inspector.js 的 liveNameLine。
// 名稱來自 claude 的 sessions/<pid>.json（server 經 live 事件帶來，見 docs/AI/livestatus.md），只有活著的 claude 分頁才有。

export const LIVE_NAME_COPIED = '已複製 session 名稱';

/**
 * @param {{alive?:boolean, live?:{name?:string|null, nameSource?:string|null}|null}|null|undefined} t 分頁物件
 * @returns {{name:string, title:string} | null}  null＝不顯示（沒在跑、沒有 live、沒有名稱）
 */
export function liveNameView(t) {
  const name = t?.alive && typeof t.live?.name === 'string' ? t.live.name.trim() : '';
  if (!name) return null;
  return { name, title: `session 名稱：${name}\n點一下複製` };
}

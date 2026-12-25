// livestate-map.js — 分頁／側欄狀態點的判定（#146）。純邏輯：不碰 DOM、不 import 其他模組，node 測試直接 import（v2/test/livestate.test.js）。
// 畫面在 tabs.js 的 renderTabs 與 ui/sidebar.js 的 item。live 的來源與格式見 docs/AI/livestatus.md。

const TRUSTED = new Set(['idle', 'busy', 'waiting']);

// 回 '' | 'waiting' | 'busy' | 'unread' | 'idle'（'' ＝分頁已結束，不畫狀態）。
// live：termInfo／WS live 事件的 { status, ... }；沒有（undefined／null）或 status 不在白名單＝不知道，
// 退回 markActivity 依 PTY 輸出推測的 busy。unread（有新輸出、還沒切過去）兩種情況都照用，只在閒置時顯示。
export function tabState({ alive, live, busy, unread }) {
  if (!alive) return '';
  const s = TRUSTED.has(live?.status) ? live.status : busy ? 'busy' : 'idle';
  return s === 'idle' && unread ? 'unread' : s;
}

// waiting 的提示文字：codex 分得出「等你回答」（raw＝waitingOnUserInput），其他一律「等你授權」
export function waitingTitle(live) {
  return live?.raw === 'waitingOnUserInput' ? '等你回答' : '等你授權';
}

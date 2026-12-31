// tabs/state.js — 分頁的共用狀態（T-040 R8）：整個前端只有這一份；tabs/ 底下其他子檔與門面 tabs.js 都從這裡拿，不再另外宣告
export const T = { tabs: [], active: null };
export const pending = new Map(); // start 的 ref → resolve

export const activeTab = () => T.tabs.find((t) => t.id === T.active) || null;
// 乾淨的 Terminal 分頁（docs/AI/terminal.md）：使用者的 shell，沒有 agent（agent／tui 為 null）、沒有對話存檔（sessionId 永遠 null）
export const isShell = (t) => !!t && t.kind === 'shell';
// sessionId 可以是 null（還沒綁定的 codex 新對話，#81）：null 不是 key，不配對任何分頁
export const tabOf = (sessionId) => (sessionId ? T.tabs.find((t) => t.sessionId === sessionId) || null : null);

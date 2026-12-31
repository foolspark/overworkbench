// 脈絡（右欄 #inspector）頁籤的純邏輯：頁籤清單、區塊歸屬、各頁空狀態判定（T-040 R3／R4）。
// 純函式，不碰 DOM、不依賴其他模組；接線在 ui/inspector.js。頁籤標題不帶數量（D15）。

export const TABS = Object.freeze([
  Object.freeze({ key: 'status', label: '狀態' }),
  Object.freeze({ key: 'task', label: '任務' }),
  Object.freeze({ key: 'doc', label: '文件' }),
]);

export const DEFAULT_TAB = 'status';

// 是頁籤 key 就原樣回傳，其他一律回預設頁
export function resolveTab(v) {
  return TABS.some((t) => t.key === v) ? v : DEFAULT_TAB;
}

const BLOCK_TAB = Object.freeze({
  statuscard: 'status', identity: 'status', session: 'status', pid: 'status', context: 'status', quota: 'status', actions: 'status', reorg: 'status',
  handoff: 'task', dirIssues: 'task', triage: 'task', specs: 'task', taskActions: 'task',
  notes: 'doc', related: 'doc',
});

// 區塊名 → 所屬頁籤；不認得回 null
export function tabOfBlock(name) {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(BLOCK_TAB, name) ? BLOCK_TAB[name] : null;
}

export const NO_TASK = '這個工作區目前沒有任務';

// 該頁沒有任何可畫區塊時的空狀態文字；有區塊回 null。一律不拋例外
// ctx：{conv:boolean, kind:'claude'|'codex'|'gemini'|'terminal', blocks:string[], apiError:boolean}
export function emptyText(tab, ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const blocks = Array.isArray(c.blocks) ? c.blocks : [];
  if (c.conv && blocks.some((b) => tabOfBlock(b) === tab)) return null;
  if (!c.conv) {
    // 狀態頁的額度卡不需要對話
    if (blocks.some((b) => tabOfBlock(b) === tab)) return null;
    // 有工作區（非空字串）時任務頁改顯示工作區任務的空狀態（T-041 D17）；沒有 workspace 欄位照舊
    return tab === 'task' && typeof c.workspace === 'string' && c.workspace ? NO_TASK : '尚未開啟對話';
  }
  if (c.kind === 'terminal') return 'Terminal 分頁沒有這一頁的內容';
  if (c.kind === 'codex' || c.kind === 'gemini') return '這個 agent 不提供這一頁的內容';
  if (c.apiError) return '讀取失敗，稍後會自動重試';
  return '這一頁的區塊都已在插件設定關閉';
}

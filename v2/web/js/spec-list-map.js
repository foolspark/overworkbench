// spec-list-map.js — Spec 側欄紀錄的純邏輯（T-004）：依專案資料夾分組、開發狀態。不碰 DOM，node 測試直接載入。

// 組的 key：照 store.js 的 dirKey 一律正規化（斜線統一、去結尾斜線、轉小寫），不判斷平台
export const projKey = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

// runs 已依 createdAt 由新到舊：組的順序依組內最新一筆，組內維持原順序；project／name 取組內最新一筆的原字串
export function groupRuns(runs) {
  const groups = new Map();
  for (const r of runs || []) {
    const key = projKey(r.project);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, project: r.project, name: base(r.project), runs: [], waiting: false }));
    g.runs.push(r);
    if (r.status === 'waiting') g.waiting = true;
  }
  return [...groups.values()];
}

// 組內「更多」（T-008）：規則照對話列表 sidebar.js 的 limited()——超過 preview+1 筆才折，
// 只顯示最新 preview 筆，目前開啟的那筆排在後面也照樣顯示。toggle：null／「更多（n）」／「收合」
export function limitRuns(runs, { open = false, curId = null, preview = 3 } = {}) {
  const all = runs || [];
  if (all.length <= preview + 1) return { shown: all, hidden: 0, toggle: null };
  const shown = open ? all : all.filter((r, i) => i < preview || (curId != null && r.id === curId));
  const hidden = all.length - shown.length;
  return { shown, hidden, toggle: open ? '收合' : `更多（${hidden}）` };
}

// done 的紀錄顯示開發狀態：[class, 文字]。ISSUES.md 那一行為準；沒有那一行或還是 [ ] 時看有沒有按過開發按鈕（run.dev）。
// 非 done 回 null（列表沿用原本的流程狀態 badge）
const DEV_ST = { doing: ['run', '開發中'], wait: ['warn', '開發待確認'], done: ['ok', '已完成'], cancel: ['err', '已取消'] };
export function devStatus({ status, dev, issueStatus } = {}) {
  if (status !== 'done') return null;
  return DEV_ST[issueStatus] || (dev ? DEV_ST.doing : ['', '待開發']);
}

// 側欄篩選：狀態分類（單選）＋關鍵字（比對編號、標題、專案資料夾，不分大小寫、空白隔開的每個字都要中）
export const RUN_FILTERS = [
  ['all', '全部'], ['active', '產生中'], ['todo', '待開發'], ['dev', '開發中'], ['done', '已完成'], ['other', '取消'],
];
export function runCategory(r) {
  if (r.status === 'running' || r.status === 'waiting') return 'active'; // 等你回覆也算產生中
  if (r.status !== 'done') return 'other';
  const d = devStatus(r)[1];
  return d === '待開發' ? 'todo' : d === '已完成' ? 'done' : d === '已取消' ? 'other' : 'dev';
}
export function filterRuns(runs, { cat = 'all', q = '' } = {}) {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  return (runs || []).filter((r) => {
    if (cat !== 'all' && runCategory(r) !== cat) return false;
    const hay = `${r.ticketId || ''} ${r.title || ''} ${r.project || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
// 每個分類的筆數（篩選列的數字）；「取消」含出錯
export function countRuns(runs) {
  const n = Object.fromEntries(RUN_FILTERS.map(([k]) => [k, 0]));
  for (const r of runs || []) { n[runCategory(r)]++; n.all++; }
  return n;
}

// ── 落後欄位（T-027 R7、R8）────────────────────────────────────────
// ws 推播或動作回應的新摘要併進列表：照舊沿用上一次 GET 拿到的 issueStatus；
// 新摘要有 drift 就用新的，沒有 drift 時才沿用上一次的 base／paths／all，這時新摘要有 dev 的話 canRebase 改 false、reason「開發中」
export function mergeSummary(prev, sum) {
  if (!prev) return sum;
  const out = { issueStatus: prev.issueStatus ?? null, ...sum };
  if (!('cost' in sum) && prev.cost) out.cost = prev.cost; // ws 事件的 summary 不帶成本：沿用清單上一次的（T-039 R4）
  if (!sum.drift && prev.drift) out.drift = sum.dev ? { ...prev.drift, canRebase: false, reason: '開發中' } : prev.drift;
  return out;
}
const escAttr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 側欄 .t 行狀態 badge 後面的黃色「落後 N」：只看後端給的 drift.canRebase 與影響路徑筆數，不看側欄分類（D12）
export function driftBadge(summary) {
  const d = summary?.drift;
  const n = Number(d?.paths);
  if (!d || d.canRebase !== true || !(n > 0)) return '';
  return `<span class="badge drift" title="基準 ${escAttr(d.base)} 之後影響路徑有 ${n} 筆 commit">落後 ${n}</span>`;
}

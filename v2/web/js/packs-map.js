// 使用者插件包在「設定 → 插件」的畫法（純邏輯，不碰 DOM；node 測試直接載入）：卡片的標籤與來源、按鈕、安裝／更新確認框的內容。
// 資料＝GET /api/plugins 的 list 裡 user:true 的那幾筆（{ source:{ type:'dir'|'git', path|url, branch }, pack:{ claude, actions, themes, skills, hooks } }），
// 以及 POST /api/plugins/packs/preview｜update 回的 preview（＋更新時的 diff）。

/** 來源的一行字：本機資料夾或 Git 網址（＋branch／tag） */
export const sourceText = (src) => (src?.type === 'git' ? `Git：${src.url}${src.branch ? `（${src.branch}）` : ''}` : `本機資料夾：${src?.path || '—'}`);

/** 卡片：標題列的「使用者」標籤、App 端那一行、內容清單（動作、配色、skills、hooks） */
export function packCard(m) {
  const p = m?.pack || {};
  const n = (xs) => (Array.isArray(xs) ? xs : []);
  return {
    userTag: '使用者',
    appLine: `使用者插件包，來源：${sourceText(m?.source)}`,
    contents: [
      n(p.actions).length && `動作 ${n(p.actions).length} 個：${n(p.actions).map((a) => a.name).join('、')}`,
      n(p.themes).length && `配色 ${n(p.themes).length} 套：${n(p.themes).map((t) => t.name).join('、')}（跟著這個包的開關）`,
      n(p.skills).length && `Claude 端 skill：${n(p.skills).join('、')}`,
      n(p.hooks).length && `Claude 端 hook ${n(p.hooks).length} 條（開關會同步 claude plugin enable／disable）`,
    ].filter(Boolean),
  };
}

/** 卡片上的按鈕：只有 Git 來源的有「更新」；使用者包都有「移除」；內建插件沒有這兩顆 */
export const packButtons = (m) => (!m?.user ? [] : m.source?.type === 'git' ? ['update', 'remove'] : ['remove']);

const HOOK_STATUS = { added: '新增', changed: '變更', removed: '刪除', same: '' };
/**
 * 安裝／更新確認框的段落：[{ key, title, items:[{ text, sub?, mono?, event?, matcher?, status?, statusText?, old? }] }]。
 * hook 一律列事件名與指令全文（mono，不截斷）；更新時用 diff.hooks（帶 status 與舊指令）。沒有內容的段落不列。
 */
export function previewSections(p, diff = null) {
  const hooks = diff?.hooks || (p?.hooks || []).map((h) => ({ ...h, status: null }));
  const secs = [
    { key: 'actions', title: '動作', items: (p?.actions || []).map((a) => ({ text: a.name, sub: a.text })) },
    { key: 'themes', title: '配色', items: (p?.themes || []).map((t) => ({ text: t.name })) },
    { key: 'skills', title: 'Claude 端 skill', items: (p?.skills || []).map((s) => ({ text: s })) },
    { key: 'hooks', title: 'Claude 端 hook（每一條都會在你的 claude 對話裡執行，請確認指令內容）',
      items: hooks.map((h) => ({ event: h.event, matcher: h.matcher || '', text: h.command, mono: true, status: h.status || null, statusText: HOOK_STATUS[h.status] || '', ...(h.old ? { old: h.old } : {}) })) },
  ];
  return secs.filter((s) => s.items.length).map((s) => ({ ...s, title: `${s.title}（${s.items.length}）` }));
}

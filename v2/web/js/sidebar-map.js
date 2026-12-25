// 側欄第二行與空白頁「接著上次的進度」的純邏輯（不碰 DOM，node 測試直接載入；T-028 R10、R11、CC-92）

// 狀態 chip：下一步幾乎都是〔我〕（回合結束本來就在等使用者），標「等你」沒有區分度，所以〔我〕再分兩種：
// 要回答／實測（step.ask）＝待回覆；下一步是「開新對話處理…」（全域規則的固定寫法）＝這個對話可收尾；其餘不標。
// 等 Claude、等外部（帶名字時寫出名字）照標。回 { text, cls }（cls 給 CSS：o-claude｜o-ext｜ask｜wrap）或 null
// 呼叫端先用 hasOpenIssue 判定：這個對話動過的 issue 全都結案（或根本沒有）就整個不標——
// 接續最後一句常是問句，但事情已在別處處理完，光看接續會把已完結的對話一直標成待回覆。
export function waitChip(step) {
  if (step?.owner === 'claude') return { text: '等 Claude', cls: 'o-claude' };
  if (step?.owner === 'ext') return { text: step.ownerName ? `等外部：${step.ownerName}` : '等外部', cls: 'o-ext' };
  if (step?.owner !== 'me') return null;
  if (step.ask) return { text: '待回覆', cls: 'ask' };
  if (/開新對話/.test(step.text || '')) return { text: '可收尾', cls: 'wrap' };
  return null;
}

// 第二行只放狀態訊號（CC-92）：[專案・]時間・誰在等・本輪未更新・快取標示；下一步文字只留在懸停說明與資訊欄接續卡片。
// kind：'proj'｜'time'｜'cache'｜'wait'｜'missed'；wait 帶 cls（見 waitChip）。
// cacheLabel 是已算好的快取標示文字；已歸檔（state !== 'recent'）的對話不給 cache。
// 這個對話動過的 issue（handoff.issueIds）在該目錄的 ISSUES.md 裡還有沒結案的嗎；items 是 issues 清單的 d.items
const OPEN = new Set(['todo', 'doing', 'wait']);
export function hasOpenIssue(issueIds, items) {
  const ids = new Set(issueIds || []);
  return ids.size > 0 && (items || []).some((it) => ids.has(it.id) && OPEN.has(it.status));
}

// opts.showProject：專案群組裡的列不顯示專案名（預設顯示）；opts.ago：時間文字函式（呼叫端傳 util.js 的 ago）；
// opts.openIssue：hasOpenIssue 的結果，false 時不出狀態 chip（預設 false）。
export function sideMetaParts(s, cacheLabel, { showProject = true, ago = () => '', openIssue = false } = {}) {
  const parts = [];
  if (showProject && s.project) parts.push({ kind: 'proj', text: `${s.project}・` });
  parts.push({ kind: 'time', text: ago(s.activeAt ?? s.mtimeMs) });
  const chip = openIssue && waitChip(s.handoff?.step);
  if (chip) parts.push({ kind: 'wait', ...chip });
  if (s.handoff?.missedAt) parts.push({ kind: 'missed', text: '本輪未更新' });
  if (cacheLabel && s.state === 'recent') parts.push({ kind: 'cache', text: cacheLabel }); // 排最後：側欄窄時只截它
  return parts;
}

// 空白頁「接著上次的進度」：未歸檔且有接續下一步的對話，最多 5 筆，順序照原清單（這裡照舊顯示下一步文字）
export function emptyRecent(convs, ago = () => '', max = 5) {
  return convs.filter((c) => c.state === 'recent' && c.handoff?.next).slice(0, max)
    .map((c) => ({ conv: c, title: c.title, project: c.project, time: ago(c.activeAt ?? c.mtimeMs), next: c.handoff.next }));
}

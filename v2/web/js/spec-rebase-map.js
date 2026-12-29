// spec-rebase-map.js — 需求規格結果面板的重審落後列（T-027 R9、R11）：由列表摘要的 drift 算出文字、按鈕停用與原因、按下去要做什麼。
// 純函式、不碰 DOM，node 測試直接載入。drift＝GET /api/spec/runs 或 ws 推播帶的 { base, paths, all, canRebase, reason }。
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

// → { text, disabled, reason, action }。action：'judge'（影響路徑有 commit，叫 AI 判讀）｜'choose'（影響路徑 0、全部 >0，讓人選）｜'only'（兩個都是 0，直接只換基準）
export function rebaseRow(drift) {
  if (!drift) return { text: '基準落後：偵測中', disabled: true, reason: '還沒取得落後資料', action: null };
  const p = num(drift.paths), a = num(drift.all);
  const text = p !== null && a !== null ? `基準落後 ${p} 筆（全部 ${a} 筆）` : '基準落後：無法偵測';
  if (drift.canRebase !== true || p === null || a === null) return { text, disabled: true, reason: String(drift.reason || '不能重審'), action: null };
  return { text, disabled: false, reason: '', action: p > 0 ? 'judge' : a > 0 ? 'choose' : 'only' };
}

// 落後列 HTML（放在「調整這份 spec」正上方）。choosing：按過重審、影響路徑 0 但全部 >0 時，換成「只換基準」「仍要 AI 判讀」兩個按鈕
export function rebaseRowHtml(drift, { choosing = false } = {}) {
  const r = rebaseRow(drift);
  const lead = `<span class="sp-drift-text">${esc(r.text)}</span>`;
  if (choosing && r.action === 'choose') {
    return `<div class="row sp-drift">${lead}<span class="hint">影響路徑沒有 commit，其他地方有 ${esc(drift.all)} 筆：</span><button id="o-rebase-only">只換基準</button><button id="o-rebase-judge">仍要 AI 判讀</button></div>`;
  }
  return `<div class="row sp-drift">${lead}<button id="o-rebase"${r.disabled ? ' disabled' : ''}>重審這份 spec</button>${r.disabled ? `<span class="hint sp-drift-why">${esc(r.reason)}</span>` : ''}</div>`;
}

// 按「重審這份 spec」要做什麼（R11、R19）：影響路徑有 commit 才叫判讀、兩個都是 0 才直接只換基準；
// 影響路徑 0、全部 >0 只切成讓人選（choosing），不呼叫任何 API。不能重審時什麼都不做
export function rebaseClick(drift) {
  const a = rebaseRow(drift).action;
  return { call: a === 'judge' ? 'rebase-judge' : a === 'only' ? 'rebase-only' : null, choosing: a === 'choose' };
}

// ── 判讀狀態（T-027 R13、R22）────────────────────────────────────
const two = (n) => String(n).padStart(2, '0');
// ISO 時間 → 本機 HH:MM（判讀開始時間）；讀不出來回 '—'
export const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : `${two(d.getHours())}:${two(d.getMinutes())}`; };
export const isJudging = (run) => run?.rebase?.status === 'running';
// 判讀中要停用的按鈕：重審、調整送出、寫回待辦回覆、照判讀修訂／整份重跑（apply）
export const panelLocks = (run) => { const j = isJudging(run); return { rebase: j, adjust: j, writeback: j, apply: j }; };
export const sinceJudgeHint = (n) => (typeof n === 'number' && n > 0 ? `判讀後又有 ${n} 筆 commit，修訂後列表會再顯示落後` : '');

const VERDICT_CLS = { 需改: 'warn', 已被取代: 'err', 不受影響: 'ok' };
const VERDICT_ORDER = ['需改', '已被取代', '不受影響'];
const commitsHtml = (cs) => (Array.isArray(cs) && cs.length ? cs.map((c) => `<code>${esc(c)}</code>`).join(' ') : '<span class="hint">沒有引用 commit</span>');
const pct = (r) => `${Math.round((Number(r) || 0) * 100)}%`;
// 判讀報告：建議放最前面（醒目），逐條判讀依 需改 → 已被取代 → 不受影響 分組（每條帶 commit 證據與理由），再列被推翻的決策與新衝突
export function judgeReportHtml(rb) {
  const j = rb?.judge || {}, items = Array.isArray(j.items) ? j.items : [], over = Array.isArray(j.overturned) ? j.overturned : [], conf = Array.isArray(j.conflicts) ? j.conflicts : [];
  const rerun = rb?.suggest === 'rerun', none = rb?.suggest === 'none';
  const why = none ? '每一條都不受影響，也沒有新衝突' : [over.length ? `推翻 ${over.length} 個已定決策` : '', `需改＋已被取代的 AC 佔 ${pct(rb?.ratio)}`].filter(Boolean).join('；');
  const label = rerun ? '整份重跑' : none ? '只換基準（不升版、不叫 AI 修訂）' : '照判讀修訂';
  const suggest = rb?.suggest ? `<div class="sp-judge-suggest ${rerun ? 'rerun' : 'revise'}"><b>建議：${label}</b><span class="hint">${esc(why)}（門檻：推翻任一決策或超過三分之一就整份重跑，全部不受影響就只換基準；只是建議，都可以選）</span></div>` : '';
  const count = (v) => items.filter((it) => it.verdict === v).length;
  const tally = `<div class="hint sp-judge-tally">${VERDICT_ORDER.map((v) => `${v} ${count(v)} 條`).join('｜')}</div>`;
  const groups = VERDICT_ORDER.map((v) => {
    const rows = items.filter((it) => it.verdict === v);
    if (!rows.length) return '';
    return `<div class="sp-judge-grp"><h4><span class="badge ${VERDICT_CLS[v]}">${v}</span> ${rows.length} 條</h4><ul>${rows.map((it) => `<li class="sp-judge-it ${VERDICT_CLS[v]}"><b>${esc(it.id)}</b> <span class="badge ${VERDICT_CLS[v]}">${v}</span> ${commitsHtml(it.commits)}<div class="sp-judge-why">${esc(it.reason)}</div></li>`).join('')}</ul></div>`;
  }).join('');
  const overHtml = `<div class="sp-judge-grp"><h4>被推翻的決策（${over.length}）</h4>${over.length ? `<ul>${over.map((o) => `<li class="sp-judge-it err"><b>${esc(o.decision)}</b> ${commitsHtml(o.commits)}<div class="sp-judge-why">${esc(o.reason)}</div></li>`).join('')}</ul>` : '<p class="hint">沒有</p>'}</div>`;
  const confHtml = `<div class="sp-judge-grp"><h4>新衝突（${conf.length}）</h4>${conf.length ? `<ul>${conf.map((c) => `<li class="sp-judge-it warn">${esc(c.text)} ${commitsHtml(c.commits)}</li>`).join('')}</ul>` : '<p class="hint">沒有</p>'}</div>`;
  return `<div class="sp-judge-report">${suggest}${tally}${groups}${overHtml}${confHtml}</div>`;
}

// 落後列那個位置依 run.rebase.status 顯示（R13）：running 判讀中＋取消；done 報告＋兩個套用按鈕（建議只換基準時前面多一顆「只換基準」當主要按鈕；＋判讀後又有 N 筆的提示）；
// error 錯誤＋重新判讀；applied 報告＋已套用於 vX；cancelled 或沒有判讀 → 落後列與重審按鈕
export function rebaseSectionHtml(run, drift, { choosing = false, sinceJudge = null } = {}) {
  const rb = run?.rebase, st = rb?.status;
  const range = rb?.from && rb?.to ? `（${esc(String(rb.from).slice(0, 7))}..${esc(String(rb.to).slice(0, 7))}）` : '';
  if (st === 'running') {
    return `<div class="row sp-drift sp-judging"><span class="spin"></span><span class="sp-drift-text">判讀中…（自 ${hhmm(rb.at)} 起）</span><button id="o-rebase-cancel">取消判讀</button><button id="o-rebase" disabled>重審這份 spec</button></div>`;
  }
  if (st === 'done') {
    const hint = sinceJudgeHint(sinceJudge);
    return `<div class="sp-judge"><h3>重審判讀${range}</h3>${hint ? `<p class="hint sp-judge-since">${esc(hint)}</p>` : ''}${judgeReportHtml(rb)}
      <div class="go">${rb.suggest === 'none' ? '<button id="o-rebase-only" class="primary">只換基準</button>' : ''}<button id="o-rebase-revise"${rb.suggest !== 'rerun' && rb.suggest !== 'none' ? ' class="primary"' : ''}>照判讀修訂</button><button id="o-rebase-rerun"${rb.suggest === 'rerun' ? ' class="primary"' : ''}>整份重跑</button></div></div>`;
  }
  if (st === 'error') {
    return `<div class="sp-judge sp-judge-error"><h3>重審判讀沒有完成${range}</h3><div class="err-box">${esc(rb.error || '判讀失敗')}</div><div class="go"><button id="o-rebase-retry">重新判讀</button></div></div>`;
  }
  if (st === 'applied') {
    return `<div class="sp-judge"><h3>重審判讀${range}<span class="badge ok">已套用於 ${esc(rb.appliedVersion || run?.result?.version || '—')}</span></h3>${judgeReportHtml(rb)}</div>`;
  }
  return rebaseRowHtml(drift, { choosing });
}

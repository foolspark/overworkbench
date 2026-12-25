// spec-goal.js — 純邏輯（不碰 DOM，node 測試直接載入）：需求規格的目標重述與「更正目標」（T-007 R3）。
// 主畫面步驟卡片上方一直顯示 goalRestated＋「更正目標」按鈕（輸入框預填目前的目標、按鈕「更正並重跑」）；
// 等作答頁在題目卡上方另有選填欄位，送出時對應 answer 的 goal，留白就不送。esc＝呼叫端的 HTML 跳脫函式。
const goalOf = (run) => String(run?.steps?.classify?.out?.goalRestated ?? '').trim();

export const GOAL_TOAST = '已更正目標，重跑中';

export function goalBarHtml(run, esc) {
  const g = goalOf(run);
  if (!g) return '';
  const busy = run.status === 'running' || !!run.adjusting;
  const fixed = String(run.goal?.text ?? '').trim();
  return `<div class="card goalbar"><div class="gt"><b>目標重述</b><span>${esc(g)}</span>${fixed && fixed !== g ? `<div class="hint">已更正為：${esc(fixed)}</div>` : ''}</div>`
    + `<button id="g-fix"${busy ? ` disabled title="${run.adjusting ? '調整中不能更正目標' : '執行中，停下來後才能更正'}"` : ''}>更正目標</button></div>`;
}

export function goalAskOpts(run) {
  const done = run?.status === 'done';
  return {
    title: '更正目標', icon: 'pencil', multiline: true, ok: '更正並重跑',
    input: String(run?.goal?.text ?? '').trim() || goalOf(run),
    placeholder: '做完之後要達成什麼',
    message: done ? '寫下正確的目標。已完成的 spec 會走「調整」重跑並升版（v1.n），舊檔備份到 trash。'
      : '寫下正確的目標，會寫成決策（GOAL）並從「一次問完」重跑；掃描還沒跑完就從掃描重跑。',
  };
}

export function goalFieldHtml(d, esc) {
  return `<div class="field"><label for="w-goal">更正目標（選填）</label><input id="w-goal" class="full" placeholder="目標重述不對就在這裡寫正確的目標；留白就不改" value="${esc(d?.goal || '')}">`
    + '<div class="hint">會寫成決策（GOAL），排在這一輪的題目前面。</div></div>';
}

// POST answer 的內容：goal 留白就不送
export function answerBody(d) {
  const g = String(d?.goal ?? '').trim();
  return { answers: d.answers, by: d.by, reply: d.reply, ...(g ? { goal: g } : {}) };
}

// upgrade-map.js — 純邏輯（不碰 DOM，node 測試直接載入）：三段逐段升級（T-007 R8、R10）。
// 需求簡報（vibe）→「送去需求問答」「轉成需求規格」；需求問答定案 →「轉成需求規格」。目標插件關閉（bgPlugOn）時不顯示。
// 預填：topic／raw 用原文（vibe 編輯後的文字、問答的 run.topic），brief 另外帶、不混進原文（D17、D26）。
const list = (a) => (Array.isArray(a) ? a : []);

// vibe footer 的按鈕順序（D22）：清除｜複製｜送去需求問答｜轉成需求規格｜填入目前對話｜開新對話帶入（primary）
export function vibeButtons({ hasBrief, grillOn, specOn }) {
  return ['clear', 'copy', ...(hasBrief && grillOn ? ['toGrill'] : []), ...(hasBrief && specOn ? ['toSpec'] : []), 'fill', 'new'];
}

// 需求問答定案區：再問一輪｜對共識有疑問｜轉成需求規格｜開新對話照定案做（primary）；舊紀錄（沒有 brief）沒有轉成需求規格
export function grillDoneButtons({ hasBrief, specOn }) {
  return ['more', 'doubt', ...(hasBrief && specOn ? ['toSpec'] : []), 'newConv'];
}

// 「填入目前對話」前要不要先問（R10）：brief 還有沒決定的題、而且需求問答開著才問；回詢問文字或 null
export function fillQuestion(brief, grillOn) {
  if (!brief || !grillOn) return null;
  const n = list(brief.open).filter((q) => !q.decision).length;
  return n ? `還有 ${n} 題待確認，要先需求問答嗎？` : null;
}

export const grillPrefill = (text, brief) => ({ topic: String(text ?? '').trim(), brief: brief || null });
export const specPrefill = (run) => ({ raw: String(run?.topic ?? ''), brief: run?.brief || null, project: run?.project || '' });

// 關掉起始表單時：從別的插件預填來的表單清掉（不殘留到下一次一般開啟，AC8.6）；自己打的草稿照舊保留（B21）
export const formAfterClose = (form) => (form?.prefill ? null : form);

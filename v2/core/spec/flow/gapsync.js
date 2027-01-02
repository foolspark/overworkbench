// v2/core/spec/flow/gapsync.js — 純函式：從 ISSUES.md 那一行（core/issues.js 的 parseIssues 結果）找出已回覆、但 spec 決策紀錄還沒寫回的規格缺口（T-018 R2）。
// 缺口題照 spec 的缺口回報格式以「GAP-<數字>」開頭；人回覆＝句尾接「→ …」（askOf 的 answer）。只有預設、沒有回覆的不算。
const list = (a) => (Array.isArray(a) ? a : []);
const GAP_RE = /^GAP-(\d+)/;
const KEY_RE = /^([A-Z])\s+(.*)$/;

export function gapReplies(item, decisions = []) {
  const done = new Set(list(decisions).map((d) => d?.q).filter((q) => GAP_RE.test(String(q || ''))));
  const out = [];
  for (const a of list(item?.asks)) {
    const m = String(a?.text || '').match(GAP_RE);
    const answer = String(a?.answer || '').trim();
    if (!m || !answer) continue;
    const gap = `GAP-${m[1]}`;
    if (done.has(gap)) continue;
    const opt = list(a.options).map((o) => String(o).match(KEY_RE)).find((x) => x && x[1] === a.answerOpt);
    out.push(opt ? { gap, question: a.text, choice: opt[1], text: opt[2].trim() } : { gap, question: a.text, choice: '', text: answer });
  }
  return out;
}

// 那一行所有待確認都有回覆（寫回後要不要把 [?] 改回 [ ]，T-018 R4）；全自動已套用推薦的缺口題（settled）也算
export const allAnswered = (item) => list(item?.asks).length > 0 && list(item.asks).every((a) => a?.settled || String(a?.answer || '').trim());

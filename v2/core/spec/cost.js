// v2/core/spec/cost.js — 背景工作費用與 token 量的累加（spec 的 pipeline、一次問完的 grill-run 共用；#124，T-002 AC10.4）。
// claude runner 一定回數字；codex／gemini runner 回 cost:null＝不知道費用。cost 只加已知的數字，
// 遇到不是有限數字的就記 costUnknown:true（之後不清掉）；只在遇到未知時才寫這個欄位，claude 的紀錄逐字不變。
export function addCost(target, cost) {
  const known = typeof cost === 'number' && Number.isFinite(cost);
  target.cost = (target.cost || 0) + (known ? cost : 0);
  if (!known) target.costUnknown = true;
  return target;
}

// token 量：runner 回 tokens:{ in, out }（in＝輸入含快取讀寫、out＝輸出）；null／缺欄位＝不知道 → tokensUnknown:true（之後不清掉），規則同 addCost
export function addTokens(target, t) {
  const known = !!t && Number.isFinite(t.in) && Number.isFinite(t.out);
  const cur = target.tokens || { in: 0, out: 0 };
  target.tokens = known ? { in: cur.in + t.in, out: cur.out + t.out } : cur;
  if (!known) target.tokensUnknown = true;
  return target;
}

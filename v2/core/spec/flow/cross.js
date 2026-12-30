// v2/core/spec/flow/cross.js — 交叉審查的純函式（T-014 v2）：合併兩家的第 5 步審查、合併第 3 步主 AI 與第二家的題、題目標來源。
const list = (a) => (Array.isArray(a) ? a : []);
const trimQ = (q) => String(q?.question ?? '').trim();

// 兩家審查合併（R3）：checklist 同一項兩邊都 pass 才 pass，沒過的 note 帶〔來源〕；fixes、escapes 取聯集並標 by；canStart 任一邊是 false 就是 false
export function mergeReviews(a = {}, b = {}, { byA, byB } = {}) {
  const items = new Map();
  for (const [r, by] of [[a, byA], [b, byB]]) {
    for (const c of list(r?.checklist)) {
      const cur = items.get(c.item) || { item: c.item, pass: true, notes: [] };
      if (!c.pass) { cur.pass = false; if (String(c.note || '').trim()) cur.notes.push(`〔${by}〕${String(c.note).trim()}`); else cur.notes.push(`〔${by}〕沒過`); }
      items.set(c.item, cur);
    }
  }
  const tag = (xs, by) => list(xs).map((x) => ({ ...x, by: x.by || by })); // 已有來源（例：邊界審查，CC-66）就保留
  return {
    checklist: [...items.values()].map((c) => ({ item: c.item, pass: c.pass, note: c.notes.join('；') })),
    fixes: [...tag(a?.fixes, byA), ...tag(b?.fixes, byB)],
    escapes: [...tag(a?.escapes, byA), ...tag(b?.escapes, byB)],
    canStart: !(a?.canStart === false || b?.canStart === false),
  };
}

// 題目標來源（R7）
export const tagBy = (qs, by) => list(qs).map((q) => ({ ...q, by }));

// 第 3 步這一輪：主 AI 的題在前，第二家補的題接在後面；和已問過的或主 AI 這一輪的題文字相同（trim 後）的丟掉（R6）
export function mergeQuestions(main, extra, { asked = [], byA, byB } = {}) {
  const seen = new Set([...list(asked).map(trimQ), ...list(main).map(trimQ)]);
  const add = list(extra).filter((q) => { const t = trimQ(q); if (!t || seen.has(t)) return false; seen.add(t); return true; });
  return [...tagBy(main, byA), ...tagBy(add, byB)];
}

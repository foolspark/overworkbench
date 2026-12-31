// req-map.js — 「需求」單一入口的純邏輯（T-042 S1）：選單四項、各表面的閘控 key、三個面板的狀態彙整。
// 純函式、沒有依賴；bg 和 plug.bg 同形（gateKey）=> boolean。呼叫端（app.js）負責畫選單與需求鈕。

// 各表面的閘控 key：vibe、spec 的入口 key 依表面不同，grill 三個表面共用；auto 和 spec 同一個
const GATES = {
  top: { vibe: 'vibe.vibe-btn', grill: 'grill.grill-btn', spec: 'spec.spec-btn' },
  empty: { vibe: 'vibe.empty-vibe', grill: 'grill.grill-btn', spec: 'spec.empty-spec' },
  more: { vibe: 'vibe.more-vibe', grill: 'grill.grill-btn', spec: 'spec.more-spec' },
};

export function reqItems(bg, surface = 'top') {
  const g = GATES[surface] || GATES.top;
  const all = [
    { k: 'vibe', label: '快速簡報', sub: '丟一段想法，整理成一頁簡報', open: 'openVibe', track: 'vibe.open', gate: g.vibe },
    { k: 'grill', label: '問答釐清', sub: '一次問完（面板版）：把要決定的題目一輪問完再作答', open: 'openGrillRuns', track: 'grill.open', gate: g.grill },
    { k: 'spec', label: '完整規格', sub: '掃描程式碼、含一次問完、寫出可驗收的規格', open: 'openSpec', track: 'spec.open', gate: g.spec },
    { k: 'auto', label: '規格＋全自動開發', sub: '同完整規格，預選全自動模式', open: 'openSpec', pre: { mode: 'auto' }, track: 'spec.open', gate: g.spec },
  ];
  return all.filter((it) => bg(it.gate));
}

export const reqVisible = (bg, surface = 'top') => reqItems(bg, surface).length > 0;

// 三個面板各自回報 {working, ready}；彙整給需求鈕與選單狀態點。booting 時全暗；gate 關著的 kind 不計
export function reqStatus(byKind, bg, booting) {
  const dots = { vibe: null, grill: null, spec: null, auto: null };
  if (booting) return { working: false, ready: false, dots };
  const on = new Set(reqItems(bg, 'top').map((it) => it.k));
  let working = false, ready = false;
  for (const k of ['vibe', 'grill', 'spec']) {
    if (!on.has(k)) continue;
    const s = byKind?.[k] || {};
    if (s.working) working = true;
    if (s.ready) ready = true;
    dots[k] = s.ready ? 'ready' : s.working ? 'working' : null;
  }
  dots.auto = dots.spec;
  return { working, ready, dots };
}

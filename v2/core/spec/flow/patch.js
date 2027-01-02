// v2/core/spec/flow/patch.js — 第 5 步修訂只回改動（T-022）：暫時編號、合併改動清單、補回弄丟的條目。純函式，不改傳入的物件、不碰檔案。
const list = (a) => (Array.isArray(a) ? a : []);
const one = (s) => String(s ?? '').trim();
const clone = (v) => JSON.parse(JSON.stringify(v));

export const KEYED = ['requirements', 'acceptance', 'baseline', 'slices']; // 本來就有編號的段落
// 沒有編號的段落：送給修訂前由程式加暫時編號（不做什麼 X、影響地圖 M、假設 H），合併後拿掉
export const TEMP = { outOfScope: 'X', impactMap: 'M', assumptions: 'H' };
const SECTIONS = ['requirements', 'acceptance', 'outOfScope', 'baseline', 'impactMap', 'slices', 'assumptions'];
const TEXT = ['title', 'summary', 'commitExample'];

export function withTempIds(spec) {
  const out = clone(spec || {});
  for (const [k, p] of Object.entries(TEMP)) out[k] = list(out[k]).map(({ id, ...x }, i) => ({ id: `${p}${i + 1}`, ...x }));
  return out;
}
const stripTempIds = (spec) => {
  for (const k of Object.keys(TEMP)) spec[k] = list(spec[k]).map(({ id, ...x }) => x);
  return spec;
};

// 改動清單合併回 spec：同編號整條取代、新編號接在段落最後；文字欄空字串＝不改；
// removed 要有理由、編號存在才刪。回傳 { spec, changed, removed, ignored }（changed 依文字欄、段落順序）
export function applyPatch(spec, patch = {}) {
  const out = withTempIds(spec), changed = [], removed = [], ignored = [];
  for (const k of TEXT) if (one(patch[k])) { out[k] = patch[k]; changed.push(k); }
  for (const k of SECTIONS) {
    const items = list(out[k]);
    for (const it of list(patch[k])) {
      if (!it || typeof it !== 'object') continue;
      let id = one(it.id);
      if (!id && TEMP[k]) id = `${TEMP[k]}${items.length + 1}`; // 新增的不做什麼／影響地圖／假設可以不帶編號
      if (!id) { ignored.push(`${k}：有一條沒有編號，略過`); continue; }
      const at = items.findIndex((x) => x.id === id);
      if (at >= 0) items[at] = { ...it, id }; else items.push({ ...it, id });
      changed.push(id);
    }
    out[k] = items;
  }
  for (const r of list(patch.removed)) {
    const id = one(r?.id), reason = one(r?.reason);
    const k = SECTIONS.find((s) => list(out[s]).some((x) => x.id === id));
    if (!id || !k) { ignored.push(`${id || '（空）'}：沒有這個編號`); continue; }
    if (!reason) { ignored.push(`${id}：沒附理由，不刪`); continue; }
    out[k] = out[k].filter((x) => x.id !== id);
    removed.push({ id, reason });
  }
  return { spec: stripTempIds(out), changed, removed, ignored };
}

// 比對前後，補回弄丟的編號（明說刪掉的 removed 不補）：插在原本前一條的後面，前面都不在就插最前面。
// sections 預設是有編號的四段；before 沒有的段落略過。回傳 { spec, restored }
export function restoreLost(before, after, removed = [], sections = KEYED) {
  const out = clone(after || {}), gone = new Set(list(removed).map((r) => one(r?.id))), restored = [];
  for (const k of sections) {
    const old = list(before?.[k]);
    if (!old.length) continue;
    const items = list(out[k]);
    old.forEach((it, i) => {
      if (!it?.id || gone.has(it.id) || items.some((x) => x.id === it.id)) return;
      let at = 0;
      for (let j = i - 1; j >= 0; j--) { const p = items.findIndex((x) => x.id === old[j].id); if (p >= 0) { at = p + 1; break; } }
      items.splice(at, 0, clone(it));
      restored.push(it.id);
    });
    out[k] = items;
  }
  return { spec: out, restored };
}

// 編號互相對照（T-022 R3）：需求↔AC↔切片↔影響地圖，每類一條，全對得上回空陣列。
// 影響地圖的 req 抓出所有「R數字」，「R1～R3」這種範圍只查兩端
export function xrefSpec(spec) {
  const R = list(spec?.requirements), AC = list(spec?.acceptance), S = list(spec?.slices);
  const rIds = new Set(R.map((r) => r.id)), acIds = new Set(AC.map((a) => a.id)), covered = new Set(S.flatMap((s) => list(s.acs)));
  const out = [];
  const add = (label, xs) => { if (xs.length) out.push(`${label}：${xs.join('、')}`); };
  add('沒有 AC 的需求', R.filter((r) => !AC.some((a) => a.req === r.id)).map((r) => r.id));
  add('對不到需求的 AC', AC.filter((a) => !rIds.has(a.req)).map((a) => `${a.id}→${a.req || '（空）'}`));
  add('沒被切片涵蓋的 AC', AC.filter((a) => !covered.has(a.id)).map((a) => a.id));
  add('切片引用不存在的 AC', S.flatMap((s) => list(s.acs).filter((a) => !acIds.has(a)).map((a) => `${s.id}→${a}`)));
  add('影響地圖引用不存在的需求', list(spec?.impactMap).flatMap((m, i) => (String(m?.req ?? '').match(/R\d+/g) || []).filter((r) => !rIds.has(r)).map((r) => `第 ${i + 1} 列→${r}`)));
  return out;
}

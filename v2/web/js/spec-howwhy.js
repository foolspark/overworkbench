// spec-howwhy.js — 純邏輯（不碰 DOM，node 測試直接載入）：需求規格步驟 2 卡片的「現在怎麼運作」「為什麼長這樣」（T-007 R1）。
// 查證文字與 core/spec/flow/render.js 的 verifyText 同一套；舊紀錄沒有這些欄位就回空字串（整段不顯示）。
const list = (a) => (Array.isArray(a) ? a : []);

export function verifyLabel(t) {
  if (t?.verified === true) return `${String(t.commit).slice(0, 7)} ${t.subject || ''}（${t.date || ''}）`;
  if (t?.verified === false) return `來源查不到${t.note ? `（${t.note}）` : ''}`;
  return `未查證${t?.note ? `（${t.note}）` : ''}`;
}

// esc：呼叫端的 HTML 跳脫函式（所有外部文字都經過它）
export function howWhyHtml(o, esc) {
  const how = String(o?.howItWorks ?? '').trim(), why = list(o?.whyRecord), unknown = list(o?.whyUnknown);
  if (!how && !why.length && !unknown.length) return '';
  let h = '';
  if (how) h += `<h3>運作說明</h3><p class="howit">${esc(how)}</p>`;
  if (why.length) {
    const inf = why.filter((w) => w.kind !== 'quote').length;
    const cls = (t) => (t?.verified === true ? 'ok' : t?.verified === false ? 'danger' : 'dim');
    h += `<h3>為什麼長這樣 <small class="hint">推論 ${inf} 條／共 ${why.length} 條</small></h3>`
      + '<div class="tbl-scroll"><table><thead><tr><th>claim</th><th>來源</th><th>原話或推論</th><th>查證</th></tr></thead><tbody>'
      + why.map((w) => `<tr><td>${esc(w.claim)}</td><td><code>${esc(w.source || '—')}</code></td><td>${w.kind === 'quote' ? '原話' : '推論'}</td><td class="${cls(w.trace)}">${esc(verifyLabel(w.trace))}</td></tr>`).join('')
      + '</tbody></table></div>';
  }
  if (unknown.length) h += `<h3>查不到的事</h3><ul class="plain">${unknown.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  return h;
}

// qcard.js — 需求規格（spec 的一次問完／審查缺口）與需求問答面板版（新紀錄）共用的題目卡（T-007 R6）。
// 題目形狀是 core/brief.js 的 QUESTION：判斷／確認、問誰、擋住哪條、不能回頭、推薦；必答題不預選（避免一路按「照建議」變蓋章）。
// 卡片是 HTML 字串（外部文字一律經 esc() 跳脫），bindQCards 掛事件。d＝作答草稿 { answers: { 題號: {choice} | {choice:'other', text} | {skip:true} } }。
// 對話版與面板版舊紀錄仍用 grill.js 的 DOM 卡（qCard），這裡不碰。不 import util.js（node 測試要能直接載入）。
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const list = (a) => (Array.isArray(a) ? a : []);
const PENCIL = '<svg class="ic" aria-hidden="true"><use href="#i-pencil"/></svg>';

export const mustAnswer = (q) => q.reversible === false || list(q.blocks).length > 0;

// 畫面上顯示選了哪個：作答過的照作答；可以回頭的題預選預設（或推薦）；必答題不預選
export function shownChoice(q, d) {
  const a = d.answers[q.id];
  if (a) return a;
  if (mustAnswer(q)) return null;
  const def = String(q.default || '').trim();
  const o = q.options.find((x) => def && (x.text === def || def.includes(x.text))) || q.options.find((x) => x.recommended);
  return o ? { choice: o.key, preset: true } : null;
}

// 衝突題的上下對照（q.diff＝{before, after, source, req}）：逐字詞比對（中文一字一單位、英數連成一詞），
// before 只有 same／del、after 只有 same／add。太長（> 25 萬格）不比對，整段標成刪／增
const tokens = (s) => String(s ?? '').match(/[A-Za-z0-9_./-]+|\s+|[\s\S]/gu) || [];
export function wordDiff(a, b) {
  const x = tokens(a), y = tokens(b), n = x.length, m = y.length;
  if (n * m > 250000) return { before: n ? [['del', x.join('')]] : [], after: m ? [['add', y.join('')]] : [] };
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const before = [], after = [];
  const push = (out, type, s) => { const last = out[out.length - 1]; if (last && last[0] === type) last[1] += s; else out.push([type, s]); };
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { push(before, 'same', x[i]); push(after, 'same', y[j]); i++; j++; }
    else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) push(after, 'add', y[j++]);
    else push(before, 'del', x[i++]);
  }
  return { before, after };
}
const segs = (parts, tag) => parts.map(([type, s]) => (type === 'same' ? esc(s) : `<${tag}>${esc(s)}</${tag}>`)).join('');
function diffBox(d) {
  const { before, after } = wordDiff(d.before, d.after);
  return `<div class="qdiff">
      <div class="old"><div class="lbl">舊決策${d.source ? `（${esc(d.source)}）` : ''}</div><div class="txt">${segs(before, 'del')}</div></div>
      <div class="new"><div class="lbl">新設計${d.req ? `（這次的 ${esc(d.req)}）` : ''}</div><div class="txt">${segs(after, 'ins')}</div></div></div>`;
}

// 建議的理由（CC-117）：有理由就列；一個選項都沒標建議時照實寫「沒有建議」，不讓人以為 A 是建議。舊紀錄沒有 recommendWhy 又有建議時不加行
export function recLine(q) {
  const why = String(q.recommendWhy || '').trim(), has = list(q.options).some((o) => o.recommended);
  if (!has) return `<br>AI 沒有建議${why ? `：${esc(why.replace(/^沒有建議[:：]\s*/, ''))}` : ''}`;
  return why ? `<br>建議理由：${esc(why)}` : '';
}

// skip：面板版多一個「略過」（沒選、或按略過的題就是略過，留在待確認）
const BY_LABEL = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };
export function qCard(q, d, { skip = false } = {}) {
  const must = mustAnswer(q), sel = shownChoice(q, d), skipped = !!sel?.skip;
  const tags = [
    `<span class="badge">${q.kind === '確認' ? '確認（推測）' : '判斷'}</span>`,
    q.askWho ? `<span class="badge">問：${esc(q.askWho)}</span>` : '',
    list(q.blocks).length ? `<span class="badge warn">擋 ${esc(q.blocks.join('、'))}</span>` : '',
    q.reversible === false ? '<span class="badge err">改錯不能輕易回頭</span>' : '',
    must ? '<span class="badge warn">要你決定</span>' : '<span class="badge">沒回就照預設</span>',
    q.carried ? `<span class="badge ok">上次選 ${esc(q.carried.choice || '其他')}（${esc(q.carried.id)}）</span>` : '', // 含新需求的調整沿用上次的答案（T-010 D20）
    q.by ? `<span class="badge by" title="交叉審查：這題是哪一家 AI 問的">${esc(BY_LABEL[q.by] || q.by)} 問</span>` : '', // T-014 R7；沒有 by 的題畫法不變
  ].join(' ');
  return `<div class="q ${must ? 'must' : ''}" data-q="${esc(q.id)}">
    <div class="qh"><b>${esc(q.id)}</b> ${tags}</div>
    <div class="qt">${esc(q.question)}</div>${q.diff ? `
    ${diffBox(q.diff)}` : ''}
    <div class="bg">${esc(q.background)}${recLine(q)}${q.cost ? `<br>選錯的代價：${esc(q.cost)}` : ''}${q.default ? `<br>預設：${esc(q.default)}` : ''}</div>
    <div class="opts">${q.options.map((o) => `<button class="opt ${sel && !skipped && sel.choice === o.key ? 'sel' : ''}" data-k="${esc(o.key)}"><span class="k">${esc(o.key)}</span><span>${esc(o.text)}${o.recommended ? '<span class="rec">建議</span>' : ''}</span></button>`).join('')}
      <div class="opt other ${sel && sel.choice === 'other' ? 'sel' : ''}"><span class="k">${PENCIL}</span><input placeholder="其他：自己寫答案" value="${esc(sel && sel.choice === 'other' ? sel.text : '')}"></div>${skip ? `
      <button class="opt skip ${skipped ? 'sel' : ''}" data-skip="1"><span class="k">—</span><span>略過（先不決定，留在待確認）</span></button>` : ''}</div></div>`;
}

// 掛事件：點選項、寫其他、略過；改完呼叫 onChange（更新「還有幾題要決定」之類）
export function bindQCards(root, d, onChange = () => {}) {
  root.querySelectorAll('.q[data-q]').forEach((card) => {
    const id = card.dataset.q, opts = [...card.querySelectorAll('.opt')];
    const pick = (el) => opts.forEach((x) => x.classList.toggle('sel', x === el));
    card.querySelectorAll('.opt[data-k]').forEach((b) => b.onclick = () => { d.answers[id] = { choice: b.dataset.k }; pick(b); onChange(); });
    const sk = card.querySelector('.opt[data-skip]');
    if (sk) sk.onclick = () => { d.answers[id] = { skip: true }; pick(sk); onChange(); };
    const inp = card.querySelector('.opt.other input');
    inp.oninput = () => {
      if (inp.value.trim()) { d.answers[id] = { choice: 'other', text: inp.value }; pick(inp.parentElement); }
      else if (d.answers[id]?.choice === 'other') { delete d.answers[id]; inp.parentElement.classList.remove('sel'); }
      onChange();
    };
  });
}

// 面板版送出的答案：預選的也算作答；略過、空白的「其他」不送（沒送的題就是略過）
export function panelAnswers(questions, d) {
  const out = {};
  for (const q of questions) {
    const a = shownChoice(q, d);
    if (!a || a.skip || (a.choice === 'other' && !String(a.text || '').trim())) continue;
    out[q.id] = a.choice === 'other' ? { choice: 'other', text: String(a.text).trim() } : { choice: a.choice };
  }
  return out;
}

// v2/core/brief.js — 需求三段（需求簡報 vibe → 需求問答 grill 面板版 → 需求規格 spec）共用的結構與作答邏輯（T-007）。
// brief＝一則需求的結構化簡報 { schemaVersion, goal, background, do, dont, ac, proof, open[] }，升級時從上一段帶到下一段。
// open 每題和 spec 的題目同形（QUESTION），另加 resolveBy（lookup＝讀檔或實驗能回答｜human＝要人決定）、
// ref（'<插件>:<題號>'，最後回答它的插件覆寫）、from（被覆寫前的 ref）、decision（程式依作答填入；沒答＝null）。
// 題目正規化、一題 → 一筆決策、重編 D 編號、必答判定也在這裡（spec 的 ask／review 與面板版共用）。細節見 docs/AI/brief.md。

export const BRIEF_VERSION = 1;

const str = (description) => ({ type: 'string', ...(description ? { description } : {}) });
const arr = (items, description) => ({ type: 'array', items, ...(description ? { description } : {}) });
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const list = (a) => (Array.isArray(a) ? a : []);
// 建議要照優劣選（CC-117）：AI 沒標建議時程式不再硬把 A 當建議，卡片照實顯示「沒有建議」
const option = obj({ key: str('A、B、C…'), text: str(), recommended: { type: 'boolean', description: '你建議的選項標 true，最多一個：照效果、成本、風險比較後選最好的那個，不要因為它排第一、比較保守或範圍比較大就選；選項真的分不出高下時全部填 false' } });

// 題目（原 spec/schemas.js 的 SCAN.questions 題目形狀，搬來共用；SCAN／ADJUST 重新引用它）
export const QUESTION = obj({
  id: str('Q1、Q2…'),
  kind: { type: 'string', enum: ['判斷', '確認'], description: '判斷＝要有權的人決定；確認＝推測題，請對方確認你的推測' },
  askWho: { type: 'string', enum: ['自己', '企劃', '技術', '客戶', 'PM', '其他'], description: '技術判斷且使用者本人能決定時填「自己」' },
  question: str('一句話'),
  background: str('證據 file:line，或「推測，信心 高／中／低」'),
  blocks: arr(str(), '這題沒答案就無法寫出驗收條件的 R 編號；不擋就空陣列'),
  reversible: { type: 'boolean', description: '選錯之後能不能輕易回頭' },
  options: { ...arr(option), minItems: 2 },
  recommendWhy: str('為什麼建議那個選項：一句話，講它比其他選項好在哪（效果、成本、風險）；沒有建議時寫「沒有建議：」加原因'),
  cost: str('選錯的代價'),
  default: str('沒回覆時照哪個做（只有可以回頭且不擋的題才填，其餘空字串）'),
});

// 程式填的決策（AI 不用填）：形狀和 spec 的決策紀錄相同
const DECISION = obj({ choice: str(), text: str(), by: str(), basis: str(), date: str() }, []);

export const OPEN_ITEM = obj({
  ...QUESTION.properties,
  resolveBy: { type: 'string', enum: ['lookup', 'human'], description: 'lookup＝讀檔或做實驗就能回答；human＝要人決定' },
  ref: str('來源，例 vibe:O1、grill:Q3（程式填）'),
  from: str('上一段的 ref（程式填）'),
  decision: { ...DECISION, description: '已決定的答案（程式依作答填入，AI 不要填）' },
}, [...QUESTION.required, 'resolveBy']);

// brief 的內容欄位（goal…proof）；BRIEF_ROUND 的 brief 只有這些
const BRIEF_FIELDS = {
  goal: str('一句話：做完後使用者得到什麼'),
  background: str('現況、為什麼要做'),
  do: arr(str(), '要做的事，一條一件'),
  dont: arr(str(), '不做的事'),
  ac: arr(str(), '驗收條件：可觀察、可驗證的結果'),
  proof: arr(str(), '完成怎麼證明：要附什麼證據（測試、截圖、指令輸出）'),
};

export const BRIEF = obj({
  schemaVersion: { type: 'integer', enum: [BRIEF_VERSION], description: `固定填 ${BRIEF_VERSION}` },
  ...BRIEF_FIELDS,
  open: arr(OPEN_ITEM, '還沒決定的事（待確認）'),
});

// 需求問答面板版每一輪的結構化輸出（D27）：沒 done 時 brief 各欄給空值，程式只在 done 時採用
export const BRIEF_ROUND = obj({
  done: { type: 'boolean', description: '設計樹每個分支都走過就 true，此時 questions 給空陣列' },
  questions: arr(QUESTION, '這一輪的整個前緣；done 時為空'),
  brief: { ...obj(BRIEF_FIELDS), description: 'done 時填整理好的簡報；沒 done 時各欄給空字串與空陣列' },
});

const strs = (a) => list(a).map((x) => String(x ?? '').trim()).filter(Boolean);
const normDecision = (d) => (d && typeof d === 'object' && (String(d.text ?? '').trim() || String(d.choice ?? '').trim())
  ? { choice: String(d.choice ?? ''), text: String(d.text ?? ''), by: String(d.by ?? ''), basis: String(d.basis ?? ''), date: String(d.date ?? '') } : null);

// 外部帶進來的 brief（API、上一段的產出）→ 固定形狀；版本不對或不是物件丟錯，缺的欄位補預設
export function normalizeBrief(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('brief 格式不對：要是物件');
  const v = raw.schemaVersion ?? BRIEF_VERSION;
  if (v !== BRIEF_VERSION) throw new Error(`brief 版本 ${v} 不支援（只支援 ${BRIEF_VERSION}）`);
  return {
    schemaVersion: BRIEF_VERSION,
    goal: String(raw.goal ?? '').trim(), background: String(raw.background ?? '').trim(),
    do: strs(raw.do), dont: strs(raw.dont), ac: strs(raw.ac), proof: strs(raw.proof),
    open: list(raw.open).filter((q) => q && typeof q === 'object').map((q) => ({
      ...q,
      resolveBy: q.resolveBy === 'lookup' ? 'lookup' : 'human',
      options: list(q.options).map((o, k) => ({ key: String(o?.key || String.fromCharCode(65 + k)), text: String(o?.text ?? ''), recommended: !!o?.recommended })),
      blocks: list(q.blocks).map(String), reversible: q.reversible !== false,
      ref: String(q.ref ?? ''), from: String(q.from ?? ''), decision: normDecision(q.decision),
    })),
  };
}

// 問題要不要等人回覆：不能回頭、或會擋住需求的，一律要回覆（不准用預設帶過）
export const mustAnswer = (q) => q.reversible === false || list(q.blocks).length > 0;

export function normalizeQuestions(qs, { step, prefix, start = 0, round }) {
  return list(qs).map((q, i) => {
    // 建議最多留一個（AI 標了多個時留第一個）；一個都沒標就照實保留「沒有建議」（CC-117：以前硬補 A，等於把排第一的當建議）
    let seen = false;
    const options = list(q.options).map((o, k) => {
      const rec = !!o.recommended && !seen; if (rec) seen = true;
      return { key: String(o.key || String.fromCharCode(65 + k)), text: String(o.text || ''), recommended: rec };
    });
    const nq = { ...q, id: `${prefix}${start + i + 1}`, step, ...(round ? { round } : {}), options, recommendWhy: String(q.recommendWhy || '').trim(), blocks: list(q.blocks).map(String), reversible: q.reversible !== false };
    if (mustAnswer(nq)) nq.default = '';
    return nq;
  });
}

// 一題 → 一筆決策。answer：undefined（沒回）｜{choice:'A'}｜{choice:'other', text}
export function decide(q, answer, { by, auto, date }) {
  const hasRec = q.options.some((o) => o.recommended);
  const rec = q.options.find((o) => o.recommended) || q.options[0] || { key: '', text: '' };
  const base = { q: q.id, date, question: q.question };
  if (answer && answer.choice === 'other') return { ...base, choice: '', text: String(answer.text || '').trim(), by, basis: '另外指定', assumed: false };
  if (answer && answer.choice) {
    const o = q.options.find((x) => x.key === answer.choice) || rec;
    return { ...base, choice: o.key, text: o.text, by, basis: !hasRec ? '自選（沒有建議）' : o.recommended ? '照建議' : '改選', assumed: false };
  }
  // 沒有建議的必答題沒人回：照第一個選項帶過，依據照實寫（不算照建議）
  if (mustAnswer(q)) return { ...base, choice: rec.key, text: rec.text, by: 'AI', basis: hasRec ? 'AI 建議' : 'AI 代選（沒有建議）', assumed: !!auto };
  // default 可能是選項文字，也可能只寫選項代號（"A"）：寫代號時要換成該選項的文字，否則決策只剩一個字母，Plan 與審查看不到內容
  const def = String(q.default || '').trim();
  const o = (def && (q.options.find((x) => x.key === def) || q.options.find((x) => x.text && (x.text === def || def.includes(x.text))))) || rec;
  const asIs = !def || o.key === def || o.text === def;
  return { ...base, choice: asIs ? o.key : '', text: asIs ? o.text : def, by: '預設', basis: '沒回就照預設', assumed: false };
}

export const renumber = (ds) => ds.map((d, i) => ({ ...d, id: `D${i + 1}` }));

// 決策的整體排序（T-007 R9）：brief 帶進來的（q＝'<插件>:<題號>'）→ GOAL → ask 的 Q 與草案提問的 PQ（同一類，照發生順序）→ review 的 GAP → 調整的 ADJ；同類照原順序。
// keep＝調整中的 base 決策數：前 keep 筆（調整前已定案的）原樣不動，這次調整新增的接在後面，GOAL 排在最前、其餘照發生順序（GAP-22）。
// 沒有 brief 和 GOAL 時，結果和改動前（照發生順序接在後面）相同。
const RANK = (d) => (/^[a-z]+:/i.test(String(d.q)) ? 0 : d.q === 'GOAL' ? 1 : /^GAP-/.test(d.q) ? 3 : /^ADJ-/.test(d.q) ? 4 : 2);
const stable = (ds, rank) => ds.map((d, i) => [d, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
export function orderDecisions(ds, { keep = 0 } = {}) {
  const head = list(ds).slice(0, keep), tail = list(ds).slice(keep);
  return [...head, ...(keep ? stable(tail, (d) => (d.q === 'GOAL' ? 0 : 1)) : stable(tail, RANK))];
}

// 更正目標寫成的決策（q＝'GOAL'，D24）：was＝AI 原本的目標重述
export const goalDecision = (text, { by = '我', date = '', was = '' } = {}) => ({
  q: 'GOAL', date, question: `目標重述${String(was).trim() ? `（原本：${String(was).trim()}）` : ''}`,
  choice: '', text: String(text).trim(), by, basis: '另外指定', assumed: false,
});

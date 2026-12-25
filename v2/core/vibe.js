// 需求簡報（vibe 插件）：把白話需求整理成 brief（T-007 R7：結構化輸出、仍用快速模型、不給工具），再轉成可直接丟給 Claude 的 Markdown。
// 用完即丟，不存紀錄；升級成需求問答／需求規格時由前端把 brief 帶過去。
// 提示詞開頭固定是「［需求簡報］」（測試用的假 claude 靠它辨識；改名時 v2/test/spec-fake-claude.js 要一起改）。
import { runBackground } from './bgjobs.js';
import { BRIEF, normalizeBrief } from './brief.js';

export const VIBE_MAX = 8000; // 白話需求上限（字元），避免誤貼整份檔案

export function buildVibePrompt(text) {
  return `［需求簡報］你是需求整理員。下面是使用者用白話寫的開發需求，請整理成一份需求簡報（brief），之後會直接貼給 Claude Code（AI 程式助理）開工，目的是讓它一次看懂、少來回確認。

規則：
- 繁體中文；技術名詞、檔名、指令保留原文。
- 只整理使用者說過的內容，不要自行發明需求、技術選型或檔案路徑。
- 使用者沒講清楚、但會影響做法的地方，列進 open（待確認），不要自己猜答案。每題標 resolveBy：
  - lookup＝讀專案的檔案或做個小實驗就能回答（例如「現在的 API 有沒有分頁」）；
  - human＝要使用者自己決定（範圍、取捨、外觀、文字）。
  每題附 2–4 個選項（key 用 A、B、C…，你建議的那一個 recommended＝true）、問誰（askWho）、會不會擋住需求（blocks，不擋就空陣列）、選錯能不能回頭（reversible）；只有可以回頭而且不擋的題才填 default（沒人回答時照這樣做），其餘空字串。
- 精簡：每條一句；沒有內容的欄位給空字串或空陣列。
- goal：一句話，做完後使用者得到什麼；background：現況、為什麼要做；do／dont：要做／不做的事；ac：可觀察、可驗證的驗收條件；proof：完成怎麼證明（要附什麼證據：測試、截圖、指令輸出）。
- schemaVersion 固定填 1。

使用者的白話需求：
<<<
${text}
>>>`;
}

const list = (a) => (Array.isArray(a) ? a : []);
const optText = (q) => list(q.options).map((o) => `${o.key} ${o.text}${o.recommended ? '（建議）' : ''}`).join('／');
const openLine = (q) => `- ${q.question}${list(q.options).length ? `（${optText(q)}）` : ''}${String(q.default || '').trim() ? `預設：${q.default}` : ''}`;

// brief → 給人看、可以直接貼給 Claude 的 Markdown；沒有內容的段落整段省略
export function briefToMarkdown(b) {
  const L = [];
  const sec = (title, lines) => { if (lines.length) L.push(`## ${title}`, ...lines, ''); };
  sec('目標', b.goal ? [b.goal] : []);
  sec('背景', b.background ? [b.background] : []);
  sec('要做的事', b.do.map((x) => `- ${x}`));
  sec('不做的事', b.dont.map((x) => `- ${x}`));
  sec('驗收條件', b.ac.map((x) => `- ${x}`));
  sec('完成怎麼證明', b.proof.map((x) => `- ${x}`));
  const open = b.open.filter((q) => !q.decision), look = open.filter((q) => q.resolveBy === 'lookup'), human = open.filter((q) => q.resolveBy !== 'lookup');
  if (open.length) {
    L.push('## 待確認');
    if (look.length) L.push('### 讀檔或實驗能回答', ...look.map(openLine));
    if (human.length) L.push('### 要你決定', ...human.map(openLine));
    L.push('');
  }
  return L.join('\n').trim();
}

/**
 * 回 { text, brief }：runner 給了結構化結果 → brief（open 的 ref 依序 vibe:O1…）＋轉好的 Markdown；
 * runner 只回 text、沒有 data → 照舊用原文（brief:null，D23）。runner 丟錯照舊往外丟，不改用純文字重試。
 * inject 原樣交給 runBackground（測試注入 runner）。
 */
export async function makeVibe(text, { model = 'haiku', ...opts } = {}, inject) {
  const t = String(text || '').trim();
  if (!t) throw new Error('需求是空的');
  if (t.length > VIBE_MAX) throw new Error(`需求太長（${t.length} 字，上限 ${VIBE_MAX}）`);
  const r = await runBackground('vibe', { prompt: buildVibePrompt(t), model, schema: BRIEF, ...opts }, inject);
  if (r && r.data && typeof r.data === 'object') {
    const b = normalizeBrief(r.data);
    b.open = b.open.map((q, i) => ({ ...q, id: `O${i + 1}`, ref: `vibe:O${i + 1}`, from: '' }));
    return { text: briefToMarkdown(b), brief: b };
  }
  const out = String(r?.text || '');
  return { text: out.replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim(), brief: null };
}

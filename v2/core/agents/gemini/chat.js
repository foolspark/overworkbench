// Gemini CLI chat 存檔（新格式，0.68 起）的讀法：SessionStore 的底層（agents/gemini/store.js）。一律唯讀；清單只讀檔頭 64KB＋檔尾 128KB，全文／搜尋才整檔。
// 一個 session 一個 jsonl（spec Q0「Gemini 存檔」、Q2）：
//   第一行   metadata { sessionId, projectHash, startTime, lastUpdated, kind:'main', directories?, summary? }
//   之後     每行一則訊息 { id, timestamp, type:'user'|'gemini'|'info'|'error'|'warning', content, displayContent?, toolCalls?, thoughts?, tokens?, model? }
// 寬鬆解析（實際格式沒在這台跑過）：沒有 type 的行當 metadata 更新（$set 或欄位）、同一個 id 出現多次以最後一次為準、
// content 可以是字串、parts 陣列（[{ text }]）或 { text }。
// resumable（spec Q10）：gemini 的 --resume 只認「有可接續內容」的 session——至少一則內容非空的 user 訊息，或一則有 content／toolCalls／thoughts 的 gemini 訊息。
import fsp from 'node:fs/promises';
import { readChunk, safeParse } from '../fsread.js';

export const HEAD_BYTES = 64 * 1024;
export const TAIL_BYTES = 128 * 1024;
const FIRST_LINE_MAX = 1024 * 1024; // metadata 帶很長的 summary／directories 時，第一行最多讀這麼多

const MSG_TYPES = new Set(['user', 'gemini', 'info', 'error', 'warning']);
const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const lines = (s) => s.split('\n').filter((l) => l.trim());
const str = (v) => (typeof v === 'string' && v ? v : null);

// content／displayContent → 純文字（字串、parts 陣列、{ text }）
export function textOf(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
  if (c && typeof c === 'object' && typeof c.text === 'string') return c.text;
  return '';
}
const nonEmpty = (a) => Array.isArray(a) && a.length > 0;

// 一行 → 訊息 { id, type, role:'user'|'assistant'|null, text, ts, model, resumable }｜null（不是訊息）
export function messageOf(o) {
  if (!o || typeof o !== 'object' || !MSG_TYPES.has(o.type)) return null;
  const text = o.type === 'user' ? textOf(o.displayContent) || textOf(o.content) : textOf(o.content);
  const role = o.type === 'user' ? 'user' : o.type === 'gemini' ? 'assistant' : null;
  const resumable = o.type === 'user' ? !!text.trim() : o.type === 'gemini' ? !!text.trim() || nonEmpty(o.toolCalls) || nonEmpty(o.thoughts) : false;
  return { id: str(o.id), type: o.type, role, text, ts: str(o.timestamp), model: str(o.model), resumable };
}
// 第一行 → metadata { sessionId, startTime, lastUpdated, kind, summary }；不是 metadata 回 null。
// 第一行還沒寫完（JSON 不完整）時用 regex 撈 sessionId 等字串欄位
const strField = (s, k) => { const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(s); return m ? safeParse(`"${m[1]}"`) : null; };
export function metaOf(line) {
  const o = safeParse(line);
  if (o) {
    if (typeof o !== 'object' || MSG_TYPES.has(o.type) || typeof o.sessionId !== 'string') return null;
    return { sessionId: str(o.sessionId), startTime: str(o.startTime), lastUpdated: str(o.lastUpdated), kind: str(o.kind), summary: str(o.summary) };
  }
  const head = String(line || '').slice(0, 4096);
  if (!/"sessionId"\s*:/.test(head)) return null;
  return { sessionId: strField(head, 'sessionId'), startTime: strField(head, 'startTime'), lastUpdated: null, kind: strField(head, 'kind'), summary: null };
}

// 第一行（metadata）。檔頭 64KB 內沒有換行而檔案更大時，最多讀到 1MB
export async function readMeta(file) {
  let head = await readChunk(file, HEAD_BYTES, false);
  if (!head.includes('\n') && Buffer.byteLength(head) >= HEAD_BYTES) head = await readChunk(file, FIRST_LINE_MAX, false);
  const nl = head.indexOf('\n');
  return { meta: metaOf(nl >= 0 ? head.slice(0, nl) : head), head };
}

// 一段行 → 訊息（同 id 以最後一次為準，位置照第一次出現）
function messagesIn(ls) {
  const out = []; const at = new Map();
  for (const l of ls) {
    const m = messageOf(safeParse(l)); if (!m) continue;
    if (m.id && at.has(m.id)) out[at.get(m.id)] = m;
    else { if (m.id) at.set(m.id, out.length); out.push(m); }
  }
  return out;
}

/**
 * 一個 chat 檔 → 清單記錄的資料（欄位見 docs/AI/agents-session.md「清單」「三家的存檔」）。cwd 由呼叫端給（store 從 projects.json＋.project_root 驗過）。
 * prev＝上次的結果：檔尾被長工具輸出塞滿時沿用 promptTs／resumable。
 */
export async function parseChat(file, { cwd = null, prev = null } = {}) {
  const { size } = await fsp.stat(file);
  const { meta, head } = await readMeta(file);
  if (!meta || !meta.sessionId) throw new Error('讀不到 gemini session 的 metadata（sessionId）');
  const hm = messagesIn(lines(head).slice(1));
  const firstUser = hm.find((m) => m.role === 'user' && m.text.trim()) || null;
  let firstTs = meta.startTime || hm.find((m) => m.ts)?.ts || null;
  const tm = size > HEAD_BYTES ? messagesIn(lines(await readChunk(file, TAIL_BYTES, true))) : hm;
  let promptTs = null, replyTs = null, preview = null, lastTs = null, model = null;
  for (let i = tm.length - 1; i >= 0; i--) {
    const m = tm[i];
    if (!model && m.model) model = m.model;
    if (!m.role || !m.text.trim()) continue;
    if (!promptTs && m.role === 'user') promptTs = m.ts;
    if (!replyTs && m.role === 'assistant') replyTs = m.ts;
    if (!preview) { preview = m.text; lastTs = m.ts; }
  }
  if (!model) for (const m of hm) if (m.model) model = m.model;
  const grown = prev ? size - (prev.bytes || 0) : Infinity;
  const keep = prev && grown >= 0 && grown <= TAIL_BYTES; // 上次之後長出來的都在檔尾內
  if (!promptTs && size > HEAD_BYTES + TAIL_BYTES && keep) promptTs = prev.promptTs || null;
  // 中段沒讀到的部分（檔案超過頭＋尾）一定有內容（gemini 的空 session 不會長那麼大）；檔尾內沒有就看上次的結果
  const resumable = hm.some((m) => m.resumable) || tm.some((m) => m.resumable) || size > HEAD_BYTES + TAIL_BYTES || !!(keep && prev.resumable);
  const sessionId = meta.sessionId;
  const title = firstUser ? firstUser.text : meta.summary || sessionId;
  return {
    sessionId, cwd,
    title: clean(title, 90), titleSource: firstUser ? 'first-user' : meta.summary ? 'summary' : 'id',
    preview: clean(preview || (firstUser && firstUser.text) || '', 140),
    color: null, colorSrc: null, // 顏色與改名寫工作台自己的 convmeta（#85），不寫 gemini 的檔
    firstTs, lastTs, promptTs, replyTs, model, bytes: size,
    resumable, // false＝gemini 的 --resume 不認這個 session：側欄灰掉、server 不 spawn（#87）
  };
}

// 整檔讀：給全文、搜尋（只取 user／gemini 有文字的訊息）
async function allMessages(file) {
  return messagesIn(lines(await fsp.readFile(file, 'utf8')).slice(1)).filter((m) => m.role && m.text.trim());
}

export async function readMessages(file, q = '') {
  const ql = q.toLowerCase(); const out = [];
  for (const m of await allMessages(file)) {
    let text = m.text;
    if (text.length > 8000) text = text.slice(0, 8000) + '…（已截斷）';
    out.push({ i: out.length, role: m.role, text, ts: m.ts, hit: ql ? text.toLowerCase().includes(ql) : false });
  }
  return out;
}

export async function searchFile(file, q) {
  const ql = q.toLowerCase();
  let list; try { list = await allMessages(file); } catch { return null; }
  let count = 0, snippet = null;
  for (const m of list) {
    const idx = m.text.toLowerCase().indexOf(ql);
    if (idx < 0) continue;
    count++;
    if (!snippet) { const s = Math.max(0, idx - 30); snippet = (s ? '…' : '') + clean(m.text.slice(s, idx + q.length + 60), 200) + '…'; }
  }
  return count ? { count, snippet } : null;
}

export async function buildExcerpt(file, maxChars = 6000) {
  let head; try { head = await readChunk(file, 256 * 1024, false); } catch { return ''; }
  const parts = []; let total = 0;
  for (const m of messagesIn(lines(head).slice(1))) {
    if (!m.role) continue;
    const t = clean(m.text, 800); if (!t) continue;
    parts.push((m.role === 'user' ? '使用者：' : '助理：') + t); total += t.length;
    if (total > maxChars) break;
  }
  return parts.join('\n');
}

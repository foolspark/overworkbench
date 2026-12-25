// Codex rollout jsonl 的讀法（SessionStore 的底層，agents/codex/store.js）。一律唯讀；清單只讀檔頭 64KB＋檔尾 128KB，全文／搜尋才整檔。
// 一行一筆 { timestamp, type, payload }：
//   session_meta  第一行：payload { id, timestamp, cwd, originator, cli_version, source, … }（cwd 以這裡為準，不在路徑）
//   turn_context  payload { cwd, model, effort, … }
//   event_msg     payload.type：user_message { message }（使用者打的字）、agent_message { message }、token_count { info: { last_token_usage, model_context_window } }
//   response_item payload { type:'message', role:'user'|'assistant'|'developer', content:[{ type, text }] }（user 也包含 codex 自己注入的 <environment_context> 等）
// 訊息優先取 event_msg（乾淨、不重複）；整份檔都沒有 user_message／agent_message 時才退回 response_item。
import fsp from 'node:fs/promises';
import { readChunk, safeParse } from '../fsread.js'; // 與 gemini 共用（#87）

export const HEAD_BYTES = 64 * 1024;
export const TAIL_BYTES = 128 * 1024;
const FIRST_LINE_MAX = 1024 * 1024;
export const SCAN_BACK_MAX = 4 * 1024 * 1024; // 檔尾找不到使用者訊息時往回找的上限（不整檔讀大 rollout；再往前就退回 firstTs） // session_meta 可能帶很長的 base_instructions：第一行最多讀這麼多

const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const lines = (s) => s.split('\n').filter((l) => l.trim());


// session_meta → { id, cwd, originator, cliVersion, source, ts }；不是 session_meta 回 null。
// 第一行太長或還沒寫完（JSON 不完整）時，從開頭那段用 regex 撈 payload 的幾個字串欄位
const strField = (s, k) => { const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(s); return m ? safeParse(`"${m[1]}"`) : null; };
export function metaOf(line) {
  const o = safeParse(line);
  if (o) {
    if (o.type !== 'session_meta' || !o.payload || typeof o.payload !== 'object') return null;
    const p = o.payload;
    return { id: str(p.id), cwd: str(p.cwd), originator: str(p.originator), cliVersion: str(p.cli_version), source: typeof p.source === 'string' ? p.source : null, ts: str(p.timestamp) || str(o.timestamp) };
  }
  if (!/"type"\s*:\s*"session_meta"/.test(line.slice(0, 4096))) return null;
  return { id: strField(line, 'id'), cwd: strField(line, 'cwd'), originator: strField(line, 'originator'), cliVersion: strField(line, 'cli_version'), source: null, ts: strField(line, 'timestamp') };
}
const str = (v) => (typeof v === 'string' && v ? v : null);

// 第一行（session_meta）。檔頭 64KB 內沒有換行而檔案更大時，最多讀到 1MB
export async function readMeta(file) {
  let head = await readChunk(file, HEAD_BYTES, false);
  if (!head.includes('\n') && Buffer.byteLength(head) >= HEAD_BYTES) head = await readChunk(file, FIRST_LINE_MAX, false);
  const nl = head.indexOf('\n');
  return { meta: metaOf(nl >= 0 ? head.slice(0, nl) : head), head };
}

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && typeof b.text === 'string').map((b) => b.text).join('\n');
};
// codex 自己塞進 user 角色的內容（環境、AGENTS.md、權限說明），不是使用者打的字
const INJECTED = /^\s*(<[a-z_][\w-]*>|# AGENTS\.md instructions)/i;

// 一行 → { kind:'event'|'item', role:'user'|'assistant', text, ts }｜null
export function messageOf(o) {
  if (!o || !o.payload) return null;
  const p = o.payload, ts = o.timestamp || null;
  if (o.type === 'event_msg') {
    if (p.type === 'user_message' && typeof p.message === 'string' && p.message.trim()) return { kind: 'event', role: 'user', text: p.message, ts };
    if (p.type === 'agent_message' && typeof p.message === 'string' && p.message.trim()) return { kind: 'event', role: 'assistant', text: p.message, ts };
    return null;
  }
  if (o.type === 'response_item' && p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
    const text = textOf(p.content);
    if (!text.trim() || (p.role === 'user' && INJECTED.test(text))) return null;
    return { kind: 'item', role: p.role, text, ts };
  }
  return null;
}
const modelOf = (o) => (o && o.type === 'turn_context' && o.payload && typeof o.payload.model === 'string' && o.payload.model) || null;

// 一個 rollout → 清單記錄的資料（欄位見 docs/AI/agents-session.md「清單」「三家的存檔」）。prev＝上次的結果：檔尾被長工具輸出塞滿時沿用 promptTs
export async function parseRollout(file, prev = null, idFromName = null) {
  const { size } = await fsp.stat(file);
  const { meta, head } = await readMeta(file);
  const hl = lines(head);
  let firstUser = null, firstUserItem = null, model = null, firstTs = meta?.ts || null;
  for (const l of hl) {
    const o = safeParse(l); if (!o) continue;
    if (!firstTs && o.timestamp) firstTs = o.timestamp;
    if (!model) model = modelOf(o);
    const m = messageOf(o);
    if (m && m.role === 'user') { if (m.kind === 'event' && !firstUser) firstUser = m.text; if (m.kind === 'item' && !firstUserItem) firstUserItem = m.text; }
  }
  const tail = lines(await readChunk(file, TAIL_BYTES, true));
  let promptTs = null, replyTs = null, preview = null, lastTs = null, tModel = null, itemPrompt = null, itemReply = null, itemPreview = null, turnEndTs = null;
  for (let i = tail.length - 1; i >= 0; i--) {
    const o = safeParse(tail[i]); if (!o) continue;
    if (!tModel) tModel = modelOf(o);
    if (!turnEndTs && o.type === 'event_msg' && o.payload?.type === 'task_complete') turnEndTs = o.timestamp || null; // 回合結束（自動命名等它，#85）
    const m = messageOf(o); if (!m) continue;
    if (m.kind === 'event') {
      if (!promptTs && m.role === 'user') promptTs = m.ts;
      if (!replyTs && m.role === 'assistant') replyTs = m.ts;
      if (!preview) { preview = m.text; lastTs = m.ts; }
    } else {
      if (!itemPrompt && m.role === 'user') itemPrompt = m.ts;
      if (!itemReply && m.role === 'assistant') itemReply = m.ts;
      if (!itemPreview) itemPreview = { text: m.text, ts: m.ts };
    }
  }
  // 舊格式（沒有 event_msg 的 user_message／agent_message）才退回 response_item
  if (!firstUser && !promptTs && !replyTs) {
    promptTs = itemPrompt; replyTs = itemReply;
    if (itemPreview) { preview = itemPreview.text; lastTs = itemPreview.ts; }
    firstUser = firstUserItem;
  }
  const grown = prev ? size - (prev.bytes || 0) : Infinity;
  if (!promptTs && size > TAIL_BYTES) {
    if (prev && grown >= 0 && grown <= TAIL_BYTES) promptTs = prev.promptTs || null; // 上次之後長出來的都在檔尾內：沿用
    else {
      const all = lines(await readChunk(file, SCAN_BACK_MAX, true));
      for (let i = all.length - 1; i >= 0 && !promptTs; i--) if (all[i].includes('"user_message"')) { const m = messageOf(safeParse(all[i])); if (m && m.role === 'user') promptTs = m.ts; }
    }
  }
  const sessionId = meta?.id || idFromName;
  return {
    sessionId,
    cwd: meta?.cwd || null,
    title: clean(firstUser || sessionId || '', 90),
    titleSource: firstUser ? 'first-user' : 'id',
    preview: clean(preview || firstUser || '', 140),
    color: null, colorSrc: null, // 顏色與改名寫工作台自己的 convmeta（#85），不寫 codex 的檔
    firstTs, lastTs, promptTs, replyTs, turnEndTs, model: tModel || model || null, bytes: size,
    originator: meta?.originator || null, // 誰寫的：codex_cli_rs（CLI）、桌面版、VS Code…（資訊欄顯示，Q9c）
    cliVersion: meta?.cliVersion || null,
  };
}

// 整檔讀：給全文、搜尋（event_msg 優先，沒有才用 response_item）
async function allMessages(file) {
  const content = await fsp.readFile(file, 'utf8');
  const ev = [], items = [];
  for (const l of content.split('\n')) {
    if (!l.trim()) continue;
    const m = messageOf(safeParse(l)); if (!m) continue;
    (m.kind === 'event' ? ev : items).push(m);
  }
  return ev.length ? ev : items;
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

// 最後一次 token_count：context 用量＝last_token_usage 的 total_tokens 扣掉 reasoning（codex TUI 的算法），分母＝model_context_window（Q7）
export async function lastUsage(file) {
  let data; try { data = await readChunk(file, 512 * 1024, true); } catch { return null; }
  const ls = lines(data);
  let usage = null, model = null;
  for (let i = ls.length - 1; i >= 0 && !(usage && model); i--) {
    const o = safeParse(ls[i]); if (!o) continue;
    if (!model) model = modelOf(o);
    const info = !usage && o.type === 'event_msg' && o.payload?.type === 'token_count' ? o.payload.info : null;
    const u = info && info.last_token_usage;
    if (u && typeof u === 'object') {
      const tokens = typeof u.total_tokens === 'number' ? u.total_tokens - (u.reasoning_output_tokens || 0) : (u.input_tokens || 0) + (u.output_tokens || 0);
      usage = { tokens: Math.max(0, tokens), contextWindow: typeof info.model_context_window === 'number' && info.model_context_window > 0 ? info.model_context_window : null };
    }
  }
  return usage ? { tokens: usage.tokens, model: model || '', ...(usage.contextWindow ? { contextWindow: usage.contextWindow } : {}) } : null;
}

// 最後一次 token_count 的 rate_limits（帳號層級的額度，與哪個對話無關）：每個 limit_id 各取最後一筆。
// 回 { at（事件時間，毫秒或 null）, limits: [rate_limits…], plan }；檔尾沒有（剛開始、rate_limits 是 null）回 null
export async function lastRateLimits(file) {
  let data; try { data = await readChunk(file, 512 * 1024, true); } catch { return null; }
  const ls = lines(data); const byId = new Map(); let at = null;
  for (let i = ls.length - 1; i >= 0; i--) {
    const o = safeParse(ls[i]);
    const rl = o && o.type === 'event_msg' && o.payload?.type === 'token_count' ? o.payload.rate_limits : null;
    if (!rl || typeof rl !== 'object') continue;
    const id = typeof rl.limit_id === 'string' ? rl.limit_id : 'codex';
    if (byId.has(id)) continue;
    byId.set(id, rl);
    if (at == null) { const t = Date.parse(o.timestamp); at = Number.isFinite(t) ? t : null; }
  }
  if (!byId.size) return null;
  const limits = [...byId.values()];
  const main = byId.get('codex') || limits[0];
  return { at, limits, plan: typeof main.plan_type === 'string' ? main.plan_type : null };
}

export async function buildExcerpt(file, maxChars = 6000) {
  let head; try { head = await readChunk(file, 256 * 1024, false); } catch { return ''; }
  const ev = [], items = [];
  for (const l of lines(head)) { const m = messageOf(safeParse(l)); if (m) (m.kind === 'event' ? ev : items).push(m); }
  const parts = []; let total = 0;
  for (const m of ev.length ? ev : items) {
    const t = clean(m.text, 800); if (!t) continue;
    parts.push((m.role === 'user' ? '使用者：' : '助理：') + t); total += t.length;
    if (total > maxChars) break;
  }
  return parts.join('\n');
}

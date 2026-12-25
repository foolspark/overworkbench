// claude 對話 jsonl 的讀法（SessionStore 的底層，agents/claude/store.js）。清單只讀檔頭 64KB＋檔尾 128KB；全文／搜尋才整檔。
import fsp from 'node:fs/promises';
import path from 'node:path';

export const HEAD_BYTES = 64 * 1024;
export const TAIL_BYTES = 128 * 1024;

export const safeParse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

export function extractText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const t = content.find((b) => b && b.type === 'text' && typeof b.text === 'string');
  if (t) return t.text;
  const any = content.find((b) => b && typeof b.text === 'string');
  if (any) return any.text;
  const tu = content.find((b) => b && b.type === 'tool_use' && b.name);
  return tu ? `[tool_use: ${tu.name}]` : '';
}

// 檔尾會丟掉被截斷的第一行
export async function readChunk(file, bytes, fromTail) {
  const fd = await fsp.open(file, 'r');
  try {
    const { size } = await fd.stat();
    if (!size) return '';
    const len = Math.min(bytes, size);
    const pos = fromTail ? size - len : 0;
    const buf = Buffer.alloc(len);
    await fd.read(buf, 0, len, pos);
    let s = buf.toString('utf8');
    if (fromTail && pos > 0) { const i = s.indexOf('\n'); if (i >= 0) s = s.slice(i + 1); }
    return s;
  } finally { await fd.close(); }
}

const lines = (s) => s.split('\n').filter((l) => l.trim());

// 使用者真的送出訊息的時間（不是就回 null）。排序只認這個：claude 沒有新訊息時也會補寫檔案
// （cost-state、away_summary、標題…），看 mtime 會讓沒動過的對話被頂上去。
// 工具結果、背景任務通知、指令輸出、isMeta 都不算使用者打的字。
export const NO_TEXT_TITLE = '新對話';
const COMMAND_LINE = /^\s*<command-(name|message|args)>/; // 斜線指令的記錄（/clear、/model…）
const NOT_TYPED = /^\s*(<(task-notification|local-command-(stdout|stderr|caveat)|bash-(stdout|stderr))\b|\[Request interrupted)/;
export function promptAt(o) {
  if (!o || o.type !== 'user' || !o.timestamp || o.isMeta || o.isSidechain || o.isCompactSummary || o.toolUseResult) return null;
  const c = o.message && o.message.content;
  const txt = typeof c === 'string' ? c : Array.isArray(c) ? c.find((b) => b && b.type === 'text')?.text : null;
  return typeof txt === 'string' && txt.trim() && !NOT_TYPED.test(txt) ? o.timestamp : null;
}

const markOf = (o) => (typeof o?.uuid === 'string' && o.uuid) || (typeof o?.timestamp === 'string' && o.timestamp) || null;
// /color 指令的輸出（system/local_command）→ 顏色名稱；重設回 'default'（前端對應不到就不標示）；不是、或顏色無效沒設成功就回 null
// 輸出字串取自 claude 2.1.322：「Session color set to: green」「Session color reset to default」
function colorCmdOf(o) {
  if (!o || o.type !== 'system' || o.subtype !== 'local_command' || o.commandRun?.command !== 'color') return null;
  const s = String(o.content || '');
  if (/Session color reset to default/.test(s)) return 'default';
  const m = /Session color set to:\s*([A-Za-z-]+)/.exec(s);
  return m ? m[1].toLowerCase() : null;
}

// 真的打過 API 的 assistant（T-025 快取倒數的起點）：用量 input＋cache_read＋cache_creation > 0。
// 壓縮後保留段重寫的 assistant 用量全是 0（同 lastUsage 的規則）；側鏈（子代理，另一段快取前綴）與 '<synthetic>' 不算。
function apiAt(o) {
  if (!o || o.type !== 'assistant' || !o.timestamp || o.isSidechain || o.message?.model === '<synthetic>') return null;
  const u = o.message?.usage;
  if (!u || typeof u.input_tokens !== 'number') return null;
  return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) > 0 ? o.timestamp : null;
}
const isBoundary = (o) => !!o && o.type === 'system' && o.subtype === 'compact_boundary';
const compactOf = (o) => ({ at: o.timestamp || null, postTokens: typeof o.compactMetadata?.postTokens === 'number' ? o.compactMetadata.postTokens : null });

// sessionId 以檔內欄位為準（舊版封存檔名不是 id），退回檔名。
// prev＝上次的解析結果：長回合的工具輸出可能塞滿檔尾而找不到使用者訊息；新長出的都在檔尾內就沿用上次的 promptTs，否則整檔往回找。
export async function parseSession(file, prev = null) {
  const { size } = await fsp.stat(file);
  const head = lines(await readChunk(file, HEAD_BYTES, false));
  let sessionId = null, cwd = null, firstUser = null, hCustom = null, hAi = null, hColor = null, firstTs = null;
  for (const l of head) {
    const o = safeParse(l); if (!o) continue;
    if (!sessionId && typeof o.sessionId === 'string') sessionId = o.sessionId;
    if (!cwd && o.cwd) cwd = o.cwd;
    if (!firstTs && o.timestamp) firstTs = o.timestamp;
    if (!hCustom && o.type === 'custom-title' && o.customTitle) hCustom = o.customTitle;
    if (!hAi && o.type === 'ai-title' && o.aiTitle) hAi = o.aiTitle;
    if (o.type === 'agent-color' && typeof o.agentColor === 'string') hColor = o.agentColor; // 檔頭取最後一筆
    if (!firstUser && o.type === 'user' && o.message && !o.isMeta && !o.isSidechain) { // 標題的退路：/clear 後的 <local-command-caveat>、<command-name>、背景通知不是使用者打的字
      const tx = extractText(o.message.content);
      if (tx && !NOT_TYPED.test(tx) && !COMMAND_LINE.test(tx)) firstUser = tx;
    }
  }
  // 檔尾反向掃：標題會重複生成，最新的在後段
  const tail = lines(await readChunk(file, TAIL_BYTES, true));
  let tCustom = null, tAi = null, tColor = null, cmdColor = null, cmdMark = null, tPrompt = null, preview = null, lastTs = null, model = null, promptTs = null, replyTs = null;
  let apiTs = null, bound = null; // T-025：最後一次 API 回應、它之後的最後一個 compact_boundary
  for (let i = tail.length - 1; i >= 0; i--) {
    const o = safeParse(tail[i]); if (!o) continue;
    if (!apiTs) { if (!bound && isBoundary(o)) bound = o; else apiTs = apiAt(o); }
    if (!tCustom && o.type === 'custom-title' && o.customTitle) tCustom = o.customTitle;
    if (!tAi && o.type === 'ai-title' && o.aiTitle) tAi = o.aiTitle;
    // /color 會 append {"type":"agent-color","agentColor":"red"}，但 claude 之後補寫的 metadata 區塊可能帶著舊顏色（實測 /color green 後
    // 下一則訊息又寫回 red），所以以最後一次 /color 指令的輸出為準，agent-color 只當退路。對應不到的顏色由前端當成沒設。
    if (!cmdColor) { cmdColor = colorCmdOf(o); if (cmdColor) cmdMark = markOf(o); }
    if (!tColor && o.type === 'agent-color' && typeof o.agentColor === 'string') tColor = o.agentColor;
    if (!tPrompt && o.type === 'last-prompt' && o.lastPrompt) tPrompt = o.lastPrompt;
    if (!cwd && o.cwd) cwd = o.cwd;
    if (!sessionId && typeof o.sessionId === 'string') sessionId = o.sessionId;
    if (!model && o.type === 'assistant' && o.message && o.message.model && o.message.model !== '<synthetic>') model = o.message.model;
    if (!promptTs) promptTs = promptAt(o);
    if (!replyTs && o.type === 'assistant' && o.timestamp && Array.isArray(o.message?.content) && o.message.content.some((b) => b && b.type === 'text' && b.text?.trim())) replyTs = o.timestamp; // 側欄「有新回應」用
    if (!preview && (o.type === 'assistant' || promptAt(o)) && o.message) {
      const txt = extractText(o.message.content);
      if (txt && !txt.startsWith('[tool_use: ')) { preview = txt; lastTs = o.timestamp || null; }
    }
  }
  const grown = prev ? size - (prev.bytes || 0) : Infinity;
  const tailHasAllNew = grown >= 0 && grown <= TAIL_BYTES; // 上次解析之後長出來的都在檔尾內
  let allLines = null; // 整檔讀的退路共用一次
  const readAll = async () => (allLines ??= lines(await readChunk(file, Infinity, true)));
  if (!promptTs && size > TAIL_BYTES) {
    if (tailHasAllNew) promptTs = prev.promptTs || null;
    else {
      const all = await readAll();
      for (let i = all.length - 1; i >= 0 && !promptTs; i--) if (all[i].includes('"type":"user"')) promptTs = promptAt(safeParse(all[i]));
    }
  }
  // T-025：有用量的 assistant 被擠出檔尾（同 promptTs 的退路）。檔尾有 boundary 就是它；沒有就跟著沿用上次或整檔找
  let compact = bound ? compactOf(bound) : null;
  if (!apiTs && size > TAIL_BYTES) {
    if (tailHasAllNew) { apiTs = prev.apiTs ?? null; if (!bound) compact = prev.compact ?? null; }
    else {
      const all = await readAll();
      for (let i = all.length - 1; i >= 0 && !apiTs; i--) {
        if (!all[i].includes('"assistant"') && !all[i].includes('"compact_boundary"')) continue;
        const o = safeParse(all[i]);
        if (!bound && isBoundary(o)) { bound = o; compact = compactOf(o); } else apiTs = apiAt(o);
      }
    }
  }
  const base = path.basename(file, '.jsonl');
  const custom = tCustom || hCustom, ai = tAi || hAi;
  // /color 指令被擠出檔尾（例：貼圖的 base64 很大）：之後沒有新指令就沿用上次讀到的；沒有可沿用的才整檔往回找一次，
  // 找到後存進清單快取（colorSrc='cmd'），之後的解析都走沿用，不會每次整檔讀。
  const keepCmd = !cmdColor && prev?.colorSrc === 'cmd' && tailHasAllNew;
  if (!cmdColor && !keepCmd && (tColor || hColor) && size > TAIL_BYTES) {
    const all = await readAll();
    for (let i = all.length - 1; i >= 0 && !cmdColor; i--) if (all[i].includes('"local_command"')) { const o = safeParse(all[i]); cmdColor = colorCmdOf(o); if (cmdColor) cmdMark = markOf(o); }
  }
  const color = cmdColor || (keepCmd ? prev.color : tColor || hColor) || null;
  const colorSrc = cmdColor || keepCmd ? 'cmd' : 'meta';
  // colorMark：那一行 /color 輸出是哪一筆（uuid，沒有就 timestamp）。convmeta 靠它分辨「使用者又打了一次 /color」（#85）；
  // 只給 scanAll 交給 convmeta，不出現在清單記錄裡
  const colorMark = cmdColor ? cmdMark : keepCmd ? prev.colorMark ?? null : null;
  return {
    sessionId: sessionId || base,
    cwd: cwd || null,
    title: clean(custom || ai || tPrompt || firstUser || NO_TEXT_TITLE, 90), // 沒打過字（例：/clear 後）＝「新對話」，與分頁的預設名稱相同
    titleSource: custom ? 'custom' : ai ? 'ai' : tPrompt ? 'prompt' : firstUser ? 'first-user' : 'id',
    preview: clean(preview || firstUser || '', 140),
    color, colorSrc, colorMark,
    firstTs, lastTs, promptTs, replyTs, model, bytes: size,
    apiTs, compact, // T-025：側欄快取倒數（cachettl-map.js 的 cacheState）
  };
}

// claude 把對話整段複製到新 session 繼續時（例：轉成背景 session），會在舊檔尾寫
// {"type":"continued-in","continuedInSessionId":<新 id>}；之後的訊息都只寫在新檔。
export async function continuedIn(file) {
  let s; try { s = await readChunk(file, 32 * 1024, true); } catch { return null; }
  if (!s.includes('"continued-in"')) return null;
  const ls = lines(s);
  for (let i = ls.length - 1; i >= 0; i--) {
    const o = safeParse(ls[i]);
    if (o && o.type === 'continued-in' && typeof o.continuedInSessionId === 'string') return o.continuedInSessionId;
  }
  return null;
}

// /clear 開出的新 session：檔頭（第一則訊息之前，實測都在第 3 行）會寫
// {"type":"derived-from","sessions":[{"id":<舊 id>,"via":"clear"}, …]}。sessions 可能另帶 compact 等祖先，取第一個 via clear 的。
// 回 { from, settled }：from＝/clear 前的舊 id（不是 /clear 開的＝null）；settled＝結論已定（看到 derived-from、第一則訊息，或檔頭已滿）。
// 沒定＝檔案剛建、還在寫，下次寫入再看。讀不到回 null。只看檔頭：compact 之後也會在訊息中間寫 derived-from，那不是 /clear。
const CLEAR_HEAD_BYTES = 16 * 1024;
export async function clearedFrom(file) {
  let s; try { s = await readChunk(file, CLEAR_HEAD_BYTES, false); } catch { return null; }
  const ls = s.split('\n');
  if (!s.endsWith('\n')) ls.pop(); // 最後一行可能還沒寫完
  for (const l of ls) {
    const o = safeParse(l); if (!o) continue;
    if (o.type === 'derived-from') {
      const d = Array.isArray(o.sessions) ? o.sessions.find((x) => x && x.via === 'clear' && typeof x.id === 'string') : null;
      return { from: d ? d.id : null, settled: true };
    }
    if (o.type === 'user' || o.type === 'assistant') return { from: null, settled: true };
  }
  return { from: null, settled: s.length >= CLEAR_HEAD_BYTES };
}

export async function readMessages(file, q = '') {
  const content = await fsp.readFile(file, 'utf8');
  const ql = q.toLowerCase(); const out = [];
  for (const l of content.split('\n')) {
    if (!l.trim()) continue;
    const o = safeParse(l);
    if (!o || (o.type !== 'user' && o.type !== 'assistant') || !o.message) continue;
    let text = extractText(o.message.content);
    if (!text || !text.trim() || /^\[tool_use: /.test(text)) continue;
    if (text.length > 8000) text = text.slice(0, 8000) + '…（已截斷）';
    out.push({ i: out.length, role: o.type, text, ts: o.timestamp || null, hit: ql ? text.toLowerCase().includes(ql) : false });
  }
  return out;
}

export async function searchFile(file, q) {
  const ql = q.toLowerCase();
  let content; try { content = await fsp.readFile(file, 'utf8'); } catch { return null; }
  if (!content.toLowerCase().includes(ql)) return null;
  let count = 0, snippet = null;
  for (const l of content.split('\n')) {
    if (!l || !l.toLowerCase().includes(ql)) continue;
    const o = safeParse(l);
    if (!o || (o.type !== 'user' && o.type !== 'assistant') || !o.message) continue;
    const txt = extractText(o.message.content); const idx = txt.toLowerCase().indexOf(ql);
    if (idx < 0) continue;
    count++;
    if (!snippet) { const s = Math.max(0, idx - 30); snippet = (s ? '…' : '') + clean(txt.slice(s, idx + q.length + 60), 200) + '…'; }
  }
  return count ? { count, snippet } : null;
}

// 最後一輪 assistant 的 context 用量（input＋cache_read＋cache_creation）
// 壓縮（CC-76）：最後一筆有用量的 assistant 之後若有 compact_boundary，用它的 compactMetadata.postTokens（標 compacted）；
// 舊版 claude 沒有 postTokens → tokens:null＋pending（前端顯示「已壓縮，下一句更新」）。保留段重寫的 assistant 用量全是 0，略過。
export async function lastUsage(file) {
  let data; try { data = await readChunk(file, 512 * 1024, true); } catch { return null; }
  const ls = lines(data);
  let compact = null;
  for (let i = ls.length - 1; i >= 0; i--) {
    const o = safeParse(ls[i]); if (!o) continue;
    if (!compact && o.type === 'system' && o.subtype === 'compact_boundary') { compact = o.compactMetadata || {}; continue; }
    const u = o.message && o.message.usage;
    if (u && typeof u.input_tokens === 'number') {
      const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      if (!tokens) continue;
      const model = o.message.model || '';
      if (!compact) return { tokens, model };
      return typeof compact.postTokens === 'number' ? { tokens: compact.postTokens, model, compacted: true } : { tokens: null, model, compacted: true, pending: true };
    }
  }
  if (compact) return typeof compact.postTokens === 'number' ? { tokens: compact.postTokens, model: '', compacted: true } : { tokens: null, model: '', compacted: true, pending: true };
  return null;
}


export async function buildExcerpt(file, maxChars = 6000) {
  let head; try { head = await readChunk(file, 256 * 1024, false); } catch { return ''; }
  const parts = []; let total = 0;
  for (const l of lines(head)) {
    const o = safeParse(l);
    if (!o || (o.type !== 'user' && o.type !== 'assistant') || !o.message) continue;
    const t = clean(extractText(o.message.content), 800);
    if (!t || t.startsWith('[tool_use')) continue;
    parts.push((o.type === 'user' ? '使用者：' : '助理：') + t); total += t.length;
    if (total > maxChars) break;
  }
  return parts.join('\n');
}

// 改名＝append 一行 custom-title（claude 自身格式）；還原 mtime 以免改變排序
export async function appendCustomTitle(file, sessionId, title) {
  const st = await fsp.stat(file);
  let prefix = '';
  if (st.size > 0) {
    const fd = await fsp.open(file, 'r');
    try { const b = Buffer.alloc(1); await fd.read(b, 0, 1, st.size - 1); if (b.toString() !== '\n') prefix = '\n'; } finally { await fd.close(); }
  }
  await fsp.appendFile(file, prefix + JSON.stringify({ type: 'custom-title', customTitle: title, sessionId }) + '\n', 'utf8');
  try { await fsp.utimes(file, st.atime, st.mtime); } catch { /* */ }
}

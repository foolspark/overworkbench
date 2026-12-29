// T-026（CC-73）詳細接續（docs/AI/handoff-full.md）：手動「用詳細接續開新對話」時寫 <handoff>/<id>-brief.md，零注入（不往任何終端寫字）。
// CC-82：拿掉定時自動詳細接續；對話壓縮過就直接用 claude 寫的壓縮摘要＋壓縮之後的事實（不叫模型），
// 沒壓縮過就本機擷取事實＋最後幾則 claude 回覆直接寫檔（CC-83 拿掉 Haiku 摘要，全程不叫模型）。測試一律用拋棄式 CC_HOME（R10）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import * as agents from '../../../v2/core/agents/index.js';
import { writeTextAtomic } from '../../../v2/core/store.js';
import { safeParse } from '../../../v2/core/agents/claude/jsonl.js';
import { isFullPrompt, maskSecrets } from '../../../v2/web/js/fullho-map.js';
import * as issues from '../../../v2/core/issues.js';
import { recentOf } from '../../../v2/core/git.js';

export const REPLIES = 5; // CC-81：多帶最後幾則 claude 回覆（試過失敗的路、卡點多半只在回覆裡）
export const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // 檔名只用 session id（R9，防路徑穿越）
export const handoffDir = () => agents.get('claude').home.handoff; // claude 的家（#89）
export const briefFileOf = (id, dir = handoffDir()) => path.join(dir, `${id}-brief.md`);
const fmLine = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ');
/** frontmatter＋本文（值不換行） */
export const withFrontmatter = (fm, body) => `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${fmLine(v)}`).join('\n')}\n---\n${body.trim()}\n`;

// ── 本機擷取事實（R4），零注入 ──
export const BRIEF_INPUT_MAX = 24000; // D9：接續檔裡事實的上限（字）
const CAP = { users: 40, userLen: 300, commands: 30, cmdLen: 200, files: 50, issues: 20, replyLen: 3000 };
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const cut = (s, n) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
// 使用者打的文字：字串內容，或陣列裡的 text 區塊（tool_result、圖片、附件都不收）
const userText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');

/**
 * R4：逐行串流讀 jsonl，收使用者原話（最後 40 則、各 300 字）、改過的檔（Edit／Write／MultiEdit／NotebookEdit 的路徑，去重、最近 50 個）、
 * Bash 指令（最後 30 則、各 200 字）；dir（呼叫端確認過的已知專案目錄）有給才讀 ISSUES.md 未完成行與 git 近況。
 * since（毫秒）：只收這個時間之後的段落（D8）。replies（CC-81）：另收最後幾則 claude 回覆的文字區塊（各 3000 字），預設 0＝不收。
 * compact（CC-82）：遇到壓縮摘要（isCompactSummary）就記下最後一份的全文，並清掉它之前收的原話、檔案、指令、回覆（摘要已涵蓋），
 *   since 改成那份摘要的時間；沒壓縮過 compact 是 null。
 * 不收工具輸出、檔案內容、思考區塊、圖片；全部過 maskSecrets。
 * → { users, files, commands, replies, issues, log, status, since, cwd, compact }
 */
export async function extractFacts(file, { since = null, dir = null, cwd = null, replies: nReplies = 0, compact: wantCompact = false } = {}) {
  let users = [], commands = [], files = new Map(), replies = [], compact = null;
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    const o = safeParse(line);
    if (!o || o.isSidechain || !o.message) continue;
    if (since != null) { const ts = Date.parse(o.timestamp || ''); if (!Number.isFinite(ts) || ts < since) continue; }
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
    if (o.type === 'user') {
      if (wantCompact && o.isCompactSummary) {
        const t = userText(o.message.content).trim();
        if (t) { compact = t; users = []; commands = []; files = new Map(); replies = []; const ts = Date.parse(o.timestamp || ''); if (Number.isFinite(ts)) since = ts; }
        continue;
      }
      if (o.isMeta || o.isCompactSummary || o.toolUseResult) continue;
      const t = userText(o.message.content);
      if (!t.trim() || isFullPrompt(t)) continue;
      users.push(cut(t, CAP.userLen)); if (users.length > CAP.users) users.shift();
    } else if (o.type === 'assistant' && Array.isArray(o.message.content)) {
      if (nReplies > 0) {
        const txt = o.message.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
        if (txt) { replies.push(txt.length > CAP.replyLen ? txt.slice(0, CAP.replyLen) + '…' : txt); if (replies.length > nReplies) replies.shift(); }
      }
      for (const b of o.message.content) {
        if (!b || b.type !== 'tool_use' || !b.input) continue;
        if (EDIT_TOOLS.has(b.name)) { const p = b.input.file_path || b.input.notebook_path; if (typeof p === 'string' && p) { files.delete(p); files.set(p, 1); } }
        else if (b.name === 'Bash' && typeof b.input.command === 'string') { commands.push(cut(b.input.command, CAP.cmdLen)); if (commands.length > CAP.commands) commands.shift(); }
      }
    }
  }
  let open = [], log = [], status = [];
  if (dir) {
    const r = await issues.readDir(dir).catch(() => null);
    open = (r?.items || []).filter((it) => issues.OPEN.has(it.status)).slice(0, CAP.issues)
      .map((it) => `[${issues.SYMBOL_OF[it.status]}] ${it.id} ${it.title}${it.next ? `｜下一步：${it.next}` : ''}`);
    ({ log, status } = await recentOf(dir).catch(() => ({ log: [], status: [] })));
  }
  const m = (a) => a.map(maskSecrets);
  return { users: m(users), files: m([...files.keys()].slice(-CAP.files)), commands: m(commands), replies: m(replies), issues: m(open), log: m(log), status: m(status), since, cwd, compact: compact && maskSecrets(compact) };
}

function renderFacts(f) {
  const sec = (title, list, fmt = (x) => `- ${x}`) => (list.length ? [`## ${title}`, ...list.map(fmt), ''] : []);
  return [
    '# 對話事實（工作台本機擷取，不含工具輸出與檔案內容）',
    `工作目錄：${f.cwd || '（不明）'}`,
    `擷取範圍：${f.since != null ? `${new Date(f.since).toISOString()} 之後` : '整段對話'}`,
    '',
    ...sec('使用者原話（舊到新）', f.users),
    ...sec('改過的檔', f.files),
    ...sec('跑過的指令', f.commands, (x) => `- \`${x}\``),
    ...sec('claude 最後幾則回覆（舊到新）', f.replies, (x) => `### 回覆\n${x}\n`),
    ...sec('未完成待辦（ISSUES.md）', f.issues),
    ...sec('最近的 commit', f.log),
    ...sec('未 commit 的檔', f.status),
  ].join('\n').trim();
}
/** R4、D9：事實 → 文字；超過 max 依序砍指令（舊的先）→ 較舊的回覆（CC-81，留最新一則）→ 較舊的原話 → 檔案清單尾端，最後硬截 */
export function factsText(facts, { max = BRIEF_INPUT_MAX } = {}) {
  const f = { ...facts, users: [...(facts.users || [])], commands: [...(facts.commands || [])], replies: [...(facts.replies || [])], files: [...(facts.files || [])], issues: facts.issues || [], log: facts.log || [], status: facts.status || [] };
  let s = renderFacts(f);
  while (s.length > max) {
    if (f.commands.length) f.commands.shift();
    else if (f.replies.length > 1) f.replies.shift();
    else if (f.users.length > 1) f.users.shift();
    else if (f.files.length) f.files.pop();
    else break;
    s = renderFacts(f);
  }
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * R5：「用詳細接續開新對話」整份流程（jobs.start 裡跑）。conv：清單記錄；dir：已知專案目錄或 null。
 * 壓縮過（CC-82）：壓縮摘要＋壓縮之後的事實直接寫檔（source: compact），不叫模型。
 * 沒壓縮過（CC-83）：事實＋最後幾則 claude 回覆直接寫檔（source: facts），也不叫模型——等 Haiku 摘要要數十秒，改由新對話自己整理。
 * 不往任何終端寫入。→ { path, source:'compact'|'facts' }
 */
export async function runBrief({ conv, dir = null, progress = () => {}, now = Date.now } = {}) {
  const id = conv.id, cwd = conv.cwd || conv.projectCwd || '';
  progress('擷取對話事實');
  const facts = await extractFacts(conv.file, { dir, cwd, replies: REPLIES, compact: true });
  const file = briefFileOf(id);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const at = new Date(now()).toISOString();
  if (facts.compact) {
    const body = `# 壓縮摘要（claude 壓縮對話時寫的）\n\n${facts.compact}\n\n${factsText(facts)}`;
    await writeTextAtomic(file, withFrontmatter({ session: id, cwd, source: 'compact', since: facts.since != null ? new Date(facts.since).toISOString() : '無', writtenAt: at }, body));
    return { path: file, source: 'compact' };
  }
  await writeTextAtomic(file, withFrontmatter({ session: id, cwd, source: 'facts', writtenAt: at }, `${FACTS_NOTE}\n\n${factsText(facts)}`));
  return { path: file, source: 'facts' };
}
// CC-83：沒經過摘要的接續檔開頭，請新對話自己從事實整理
const FACTS_NOTE = '> 這份沒有經過摘要。請從下面的使用者原話與 claude 最後幾則回覆，自己整理出目標、已定的決策、試過但失敗的路、卡點與下一步；以最新的原話與回覆為準。';


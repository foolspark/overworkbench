// Claude Code 的 SessionStore：claude 的對話在磁碟上長什麼樣（契約見 docs/AI/agents-session.md）。
//   recent   CLAUDE_HOME/projects/<folder>/<id>.jsonl（folder＝cwd 把非英數換成 '-'，不可逆；真實 cwd 以檔內為準）
//   archived cc-client/archive/conversations/<id>.jsonl、舊版封存 cc-client/archive/*.jsonl、舊版回收區 cc-client/trash/*.jsonl
// 只 import paths.js 與同資料夾的 jsonl.js；不可 import conversations.js／pty.js（它們反過來經 agents 用這裡）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PROJECTS_DIR, ARCHIVE_DIR, ARCHIVE_CONV_DIR, TRASH_DIR, folderOf } from '../../paths.js';
import { parseSession, continuedIn, clearedFrom, readMessages, searchFile, lastUsage, buildExcerpt, appendCustomTitle } from './jsonl.js';

const dirOf = (cwd) => path.join(PROJECTS_DIR, folderOf(cwd));
const inside = (p, root) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
async function listJsonl(dir) {
  try { return (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isFile() && /\.jsonl$/i.test(d.name)).map((d) => path.join(dir, d.name)); }
  catch { return []; }
}
// 舊版回收區檔名 <folder>__<id>.jsonl：cwd 不明時用來推回原資料夾
const legacyFolder = (file) => { const m = path.basename(file).match(/^(?!conv__|doc__)(.+?)__[0-9a-f-]{36}/i); return m ? m[1] : null; };

export default Object.freeze({
  agent: 'claude',

  // 要監看的資料夾（server 對每個 fs.watch）。match：哪些相對路徑的異動要讓清單重掃（.md 是 projects/<folder>/memory/ 的專案記憶）
  roots: () => [{ dir: PROJECTS_DIR, recursive: true, match: /\.jsonl$|\.md$/i }],

  // 監看到的相對路徑 → 這個檔屬於哪個 session（給 TermManager.noteFileChange）；不是對話檔回 null。
  // 附屬資料夾 <id>/subagents/*.jsonl 也會回一個 id（現況如此，對不到任何終端就沒事）。
  sessionIdOf: (rel) => (/\.jsonl$/i.test(rel) ? path.basename(rel, '.jsonl') : null),

  // 依序：projects（各資料夾）→ archive/conversations → archive/ → trash/。順序會影響同分排序與同資料夾專案名，不要改。
  async list() {
    const out = [];
    let folders = [];
    try { folders = (await fsp.readdir(PROJECTS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()); } catch { /* */ }
    for (const d of folders) for (const file of await listJsonl(path.join(PROJECTS_DIR, d.name))) out.push({ file, state: 'recent', folder: d.name });
    for (const file of await listJsonl(ARCHIVE_CONV_DIR)) out.push({ file, state: 'archived', legacyFolder: legacyFolder(file) });
    for (const file of await listJsonl(ARCHIVE_DIR)) out.push({ file, state: 'archived', legacy: true, legacyFolder: legacyFolder(file) });
    for (const file of await listJsonl(TRASH_DIR)) out.push({ file, state: 'archived', legacy: true, legacyFolder: legacyFolder(file) });
    return out;
  },

  // 一個檔 → 清單記錄的資料（只讀檔頭 64KB＋檔尾 128KB；prev＝上次的結果，增量沿用）。檔案讀不到會拋錯，scanAll 接住。
  parse: (file, prev = null) => parseSession(file, prev),

  // 某 cwd 底下某 session 的檔（存在才回，否則 null）
  async fileOf(cwd, sessionId) {
    const f = path.join(dirOf(cwd), `${sessionId}.jsonl`);
    return fsp.access(f).then(() => f, () => null);
  },

  // claude 自己把對話接續到新 session：舊檔尾的 continued-in。一跳；沒有標記或讀不到回 null，不拋錯。
  // file＝新 session 的檔（同資料夾，不存在就是 null：claude 可能還沒寫出來）
  async follow(file) {
    const next = await continuedIn(file);
    if (!next) return null;
    const f = path.join(path.dirname(file), `${next}.jsonl`);
    return { sessionId: next, file: fs.existsSync(f) ? f : null };
  },

  // 選填：這個檔是哪個 session /clear 出來的（檔頭 derived-from via clear）→ { from, settled }｜null（讀不到）。
  // TermManager 拿它把 /clear 的分頁重綁到新檔，不靠追按鍵（補全選單、Tab、貼上打的 /clear 也抓得到）
  clearedFrom: (file) => clearedFrom(file),

  // /clear 前：快照該 cwd 目前已有的檔（不透明，只交回 newSessionSince）。不拋錯：讀不到資料夾＝空快照（之後出現的都算新）
  async snapshot(cwd) {
    try { return new Set(await fsp.readdir(dirOf(cwd))); } catch { return new Set(); }
  },
  // 快照之後才出現的對話檔，依建立時間由早到晚（不能看 mtime：舊檔也會被寫入收尾記錄）。
  // 排除舊 id、其他終端佔用的 id 是呼叫端（TermManager）的事。讀不到資料夾回 []。
  async newSessionSince(cwd, snapshot) {
    const dir = dirOf(cwd);
    let names; try { names = await fsp.readdir(dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!n.endsWith('.jsonl') || snapshot.has(n)) continue;
      const file = path.join(dir, n);
      let st; try { st = await fsp.stat(file); } catch { continue; }
      out.push({ sessionId: n.slice(0, -6), file, born: st.birthtimeMs || st.ctimeMs });
    }
    return out.sort((a, b) => a.born - b.born); // 穩定排序：同時間的照 readdir 順序（與改動前取「第一個最早的」相同）
  },

  // 全文（q：標記命中）、搜尋（沒命中回 null）、最後一輪 context 用量（沒有回 null）、給 AI 命名的摘錄（讀不到回 ''）
  messages: (file, q = '') => readMessages(file, q),
  search: (file, q) => searchFile(file, q),
  usage: (file) => lastUsage(file),
  excerpt: (file, maxChars) => buildExcerpt(file, maxChars),

  // 改名＝append 一行 custom-title（claude 自身格式），不改 mtime。title 已由呼叫端清理過（conversations.rename）
  rename: (conv, title) => appendCustomTitle(conv.file, conv.id, title),

  // ── claude 專屬（不屬於 SessionStore interface，其他 agent 不用實作） ──
  // 歸檔／還原／刪除的路徑規則（#89；搬檔、回收區、唯讀閘控在 conversations.js，只有 caps.lifecycle.archive 的 agent 會被呼叫）。
  // 附屬資料夾（subagents/、tool-results/）：在 projects 是 <folder>/<id>/，移出後放 <同名>.files/
  sidecarOf: (file) => (inside(file, PROJECTS_DIR) ? file.replace(/\.jsonl$/i, '') : file.replace(/\.jsonl$/i, '.files')),
  // 還原的目的地 projects/<folder>/<id>.jsonl（folder 由 cwd 算，沒有 cwd 退記錄的 folder）；判斷不出原資料夾回 null
  restoreTarget(conv) {
    const folder = conv.cwd ? folderOf(conv.cwd) : conv.folder;
    return folder ? path.join(PROJECTS_DIR, folder, `${conv.id}.jsonl`) : null;
  },

  // 萃取知識（harvest.js）要 `claude --resume` 這個對話，但 claude 只認目前 cwd 對應的 projects 資料夾裡的 session，
  // 而對話可能已歸檔或 cwd 已不存在：暫時把 jsonl 複製到拋棄式 cwd 的 projects 資料夾，fn(cwd) 結束後清掉。
  async withResumableCopy(conv, fn) {
    const cwd = path.join(os.tmpdir(), 'cc-harvest-' + randomUUID().slice(0, 8));
    const pdir = dirOf(cwd);
    await fsp.mkdir(cwd, { recursive: true });
    await fsp.mkdir(pdir, { recursive: true });
    await fsp.copyFile(conv.file, path.join(pdir, `${conv.id}.jsonl`));
    try { return await fn(cwd); }
    finally {
      await fsp.rm(pdir, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  },
});

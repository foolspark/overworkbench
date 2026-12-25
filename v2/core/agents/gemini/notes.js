// gemini chat 存檔 → 「相關筆記」碰過的檔（store.noteTouches；介面同 codex/notes.js，見 docs/AI/agents-session.md）。
// 訊息行的 toolCalls[]：{ id, name, args, status, timestamp }。讀＝read_file，寫＝write_file，改＝replace／edit，都帶 args.file_path
// （相對路徑以對話的 cwd 為準）——可靠；run_shell_command 的 args.command（cat、sed…）照 ../notescan.js 的 commandReads 盡量抓（候選，maybe:true）。
// 同一則訊息會隨進度重寫多次（同 id，status 從 scheduled／executing 變成 success／error）：先寫進來的照記，
// 之後同一個 id 變成 error／cancelled 就記進 acc.failed，core/notes.js 的 settle 會把那個 id 的全部拿掉。重複的由 buildNotes 去重。唯讀。
import path from 'node:path';
import { safeParse } from '../fsread.js';
import { commandReads, resolvePath } from '../notescan.js';

const TOOLS = new Set(['read_file', 'write_file', 'replace', 'edit']);
const BAD = new Set(['error', 'cancelled']);

/** 參數同 codex 的 noteTouches：(text, cwd, acc, { isNote }) → acc */
export function noteTouches(text, cwd, acc, { isNote } = {}) {
  for (const l of String(text).split('\n')) {
    if (!l.includes('"toolCalls"')) continue;
    const o = safeParse(l);
    if (!o || !Array.isArray(o.toolCalls)) continue;
    for (const t of o.toolCalls) {
      if (!t || typeof t !== 'object') continue;
      const id = typeof t.id === 'string' && t.id ? t.id : null;
      if (BAD.has(t.status)) { if (id) acc.failed.add(id); continue; }
      const ts = Date.parse(t.timestamp || o.timestamp) || 0;
      if (t.name === 'run_shell_command' && typeof t.args?.command === 'string') {
        const dir = typeof t.args.dir_path === 'string' && t.args.dir_path ? resolvePath(t.args.dir_path, cwd) : cwd;
        for (const f of commandReads(t.args.command, dir, isNote)) acc.uses.push({ id, path: f, ts, maybe: true });
        continue;
      }
      const fp = TOOLS.has(t.name) && t.args && typeof t.args.file_path === 'string' ? t.args.file_path : null;
      if (!fp) continue;
      const p = path.normalize(path.isAbsolute(fp) ? fp : path.resolve(cwd || '.', fp));
      if (isNote(p)) acc.uses.push({ id, path: p, ts });
    }
  }
  return acc;
}

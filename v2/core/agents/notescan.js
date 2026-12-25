// 「相關筆記」從工具呼叫的文字抓檔案路徑（codex、gemini 的 store.noteTouches 共用；claude 的 Bash 也用 commandReads，Read／Write／Edit 另有結構化的 file_path）。純函式、唯讀、不碰檔案系統。
// - patchWrites：apply_patch 格式的 `*** Add File:`／`*** Update File:`／`*** Move to:`（`*** Delete File:` 不算）——可靠
// - commandReads：讀檔指令（cat／sed／head／rg…，同一段指令裡前面出現過）後面、看起來是筆記路徑的參數——盡量。
//   patch 內文不看；echo、程式註解、說明文字提到的不算；glob（* ?）、`-`／`!` 開頭、-g／--glob 這類旗標後面的樣式不算；含空白的路徑抓不到。
//   `cd <目錄>` 會改之後各段的相對路徑基準；`f=docs/x.html` 這種賦值之後、讀檔指令參數裡的 `$f`／`${f}` 會換成那個路徑（賦值本身不算碰過）。
//   回的是「候選」（maybe）：存不存在由 core/notes.js 每次列清單時才判斷（指令可能還沒跑、或之後才建出那個檔）
import os from 'node:os';
import path from 'node:path';

const PATTERN_FLAGS = new Set(['-g', '--glob', '--iglob', '--include', '--exclude', '--exclude-dir', '-name', '-iname', '-path', '-ipath', '--type-add']);
const READERS = new Set(['cat', 'bat', 'less', 'more', 'head', 'tail', 'sed', 'awk', 'nl', 'rg', 'grep', 'open', 'type', 'get-content', 'gc', 'tee', 'python', 'python3', 'node', 'perl', 'wc', 'diff']);
const PATCH_RE = /\*\*\* Begin Patch[\s\S]*?(?:\*\*\* End Patch|$)/g;
const HEAD_RE = /^\s*\*\*\* (?:Add File|Update File|Move to): (.+?)\s*$/gm;
const SEG_RE = /[;\n|&]+/; // 一段指令（cat a.md | head、a && b 各算一段）
const SPLIT_RE = /[\s'"`(),{}[\]<>]+/;

// Windows 上 git-bash 的 /c/Users/… 就是 C:\Users\…；不轉的話會被當成目前磁碟的 \c\Users\…
// 只有磁碟代號（/d）也要補成 d:/：裸的 d: 是「D 槽的目前目錄」，resolve 會變成那顆磁碟上的 cwd
const gitBash = (p) => (process.platform === 'win32' ? p.replace(/^\/([a-zA-Z])(?:\/|$)/, '$1:/') : p);
export const resolvePath = (p0, cwd) => { const p = gitBash(p0); return path.normalize(p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : path.isAbsolute(p) ? p : path.resolve(cwd || '.', p)); };

/** patch 標頭寫到的檔（絕對路徑，只留 isNote 的） */
export function patchWrites(text, cwd, isNote) {
  const out = [];
  for (const m of String(text).matchAll(HEAD_RE)) { const f = resolvePath(m[1], cwd); if (isNote(f)) out.push(f); }
  return out;
}

const ASSIGN_RE = /^\s*(?:export\s+)?([A-Za-z_]\w*)=(?:"([^"]*)"|'([^']*)'|(\S*))\s*$/;
const VAR_RE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g;

/** 讀檔指令的參數裡的筆記路徑（絕對路徑的候選，不檢查存在） */
export function commandReads(text, cwd, isNote) {
  const out = [];
  const vars = new Map();
  let dir = cwd;
  for (const seg of String(text).replace(PATCH_RE, ' ').split(SEG_RE)) {
    const a = ASSIGN_RE.exec(seg);
    if (a) { vars.set(a[1], a[2] ?? a[3] ?? a[4]); continue; }
    // 認得的 $f／${f} 先換成值；不認得的留著，之後含 $ 的參數一律不算路徑
    const toks = seg.replace(VAR_RE, (m, b, c) => (vars.has(b || c) ? vars.get(b || c) : m)).split(SPLIT_RE);
    let reading = false, first = true;
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i];
      if (!w) continue;
      if (!reading) {
        // 一段的第一個字是 cd／pushd：之後各段的相對路徑改以那裡為準
        if (first && (w === 'cd' || w === 'pushd')) { const d = toks.slice(i + 1).find(Boolean); if (d && !/^[-$]/.test(d)) dir = resolvePath(d, dir); break; }
        first = false;
        reading = READERS.has(path.basename(w.replace(/^.*:/, '')).toLowerCase()); continue; // cmd:cat（JS 物件寫法）也認
      }
      if (/[*?$]/.test(w) || /^[-!]/.test(w) || PATTERN_FLAGS.has(toks[i - 1]) || !isNote(w)) continue;
      out.push(resolvePath(w, dir));
    }
  }
  return out;
}

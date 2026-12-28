// 所有磁碟位置的單一來源。CC_HOME 可覆寫 ~/.claude（測試用拋棄式目錄，兩個根一起換）。
// 兩個根是兩個概念（spec T-002 R2）：
// - CLAUDE_HOME：claude 的家。這些常數只有 claude adapter（agents/claude/）import：對話存檔（projects/）經它的 SessionStore，
//   handoff、tech-kb、notes、skills（claude 的 hook／skill 寫的）經 adapter 的 home 交給 claude 專屬功能（#89，claude-home.test.js 讀碼守）。
// - 工作台資料根（DATA_DIR＝cc-client/，與清單索引 CACHE_FILE）：所有 agent 共用。歷史上放在 ~/.claude 底下，位置不變，
//   也刻意不寫成 CLAUDE_HOME 的子目錄：之後 claude 的家改從別處決定時，工作台資料不會跟著搬。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = os.homedir();
export const CLAUDE_HOME = process.env.CC_HOME || path.join(HOME, '.claude');
export const CLAUDE_DIR = CLAUDE_HOME; // 舊名（只剩測試在用）
const WORKBENCH_BASE = process.env.CC_HOME || path.join(HOME, '.claude'); // 工作台資料根的所在處
export const PROJECTS_DIR = path.join(CLAUDE_HOME, 'projects'); // claude 的對話存檔：清單、重綁、監看、歸檔路徑一律經 claude 的 SessionStore
export const HANDOFF_DIR = path.join(CLAUDE_HOME, 'handoff');
export const TECH_KB_DIR = path.join(CLAUDE_HOME, 'tech-kb');
export const NOTES_DIR = path.join(CLAUDE_HOME, 'notes');
export const SKILLS_DIR = path.join(CLAUDE_HOME, 'skills');
export const CACHE_FILE = path.join(WORKBENCH_BASE, 'cache', 'cc-client-v2-index.json'); // 清單索引（所有 agent 合併）：可再生

// 使用者資料不放 cache/：~/.claude/cache 視為可再生，可能被清
export const DATA_DIR = path.join(WORKBENCH_BASE, 'cc-client');
export const ARCHIVE_DIR = path.join(DATA_DIR, 'archive');            // 舊版封存（jsonl＋md 混放）
export const ARCHIVE_CONV_DIR = path.join(ARCHIVE_DIR, 'conversations');
export const TRASH_DIR = path.join(DATA_DIR, 'trash');
export const BACKUP_DIR = path.join(DATA_DIR, 'edit-backups');
export const PASTE_IMG_DIR = path.join(DATA_DIR, 'paste-images');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');             // 手機鍵列「上傳」的非圖片檔案（core/upload.js）
export const PTYHOST_DIR = path.join(DATA_DIR, 'ptyhost');                   // PTY 主機的連線檔與秘密檔（ptyhost/host.js 寫、客戶端讀）
export const LEGACY_PREFS = path.join(DATA_DIR, 'prefs.json');
export const TIPS_FILE = path.join(DATA_DIR, 'tips.json');
export const SETTINGS_FILE = path.join(DATA_DIR, 'v2-settings.json');
export const STATE_FILE = path.join(DATA_DIR, 'v2-state.json');

// 資料夾名＝cwd 把非英數字元全換成 '-'（claude 建 projects/<folder> 的規則；中文不可逆）
export const folderOf = (cwd) => String(cwd || '').replace(/[^A-Za-z0-9]/g, '-');

// 顯示用專案名：有 cwd 取尾段（保留中文），否則把資料夾名可讀化（不是還原真實路徑）
export function projectName(cwd, folder) {
  if (cwd) return cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;
  if (!folder) return '(unknown)';
  return folder.replace(/^C--Users-[^-]+-/i, '').replace(/-+$/g, '').replace(/-{2,}/g, '/') || folder;
}

// 路徑必須落在某個根目錄內（realpath 後比對，擋 .. 與 junction 逃逸）。回傳正規化路徑或 null。
export function safePath(p, roots) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return null;
  let abs = path.resolve(p);
  try { abs = fs.realpathSync.native(abs); } catch { /* 尚不存在的檔：用父目錄 realpath */
    try { abs = path.join(fs.realpathSync.native(path.dirname(abs)), path.basename(abs)); } catch { return null; }
  }
  for (const r of roots) {
    let rr = path.resolve(r);
    try { rr = fs.realpathSync.native(rr); } catch { /* 根不存在 */ }
    if (abs.toLowerCase() === rr.toLowerCase() || abs.toLowerCase().startsWith(rr.toLowerCase() + path.sep)) return abs;
  }
  return null;
}

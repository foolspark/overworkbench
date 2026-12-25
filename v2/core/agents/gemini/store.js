// Gemini CLI 的 SessionStore（契約與 gemini 的細節見 docs/AI/agents-session.md）。只支援新格式（0.68 起，spec Q2）：
//   對照表   <gemini 家>/projects.json：{ "projects": { "<cwd>": "<slug>" } }（gemini 0.68 第一次執行時建立）
//   存檔     <gemini 家>/tmp/<slug>/chats/session-<UTC 時間>-<id 前 8 碼>.jsonl；<slug> 目錄裡的 .project_root＝cwd（二次驗證）
//   不讀     projects.json 沒列的 tmp/ 目錄（舊版的 sha256 目錄搬完後仍留著）、舊格式的 .json、logs、tool-outputs
// <gemini 家>＝$GEMINI_CLI_HOME/.gemini，沒設就是 ~/.gemini（gemini-cli 的 homedir() 先看 GEMINI_CLI_HOME；工作台不設它，只跟著使用者的環境）。
// **唯讀**：這個檔與 chat.js 只有讀檔的呼叫，不寫入、搬動、刪除 gemini 家底下的任何東西（R10）；沒有 rename（改名／顏色寫工作台的 convmeta，#85）。
// 存檔會消失（caps.store.mayVanish）：gemini 在非 resume 的 session 結束時，沒有可接續內容就自己刪掉那個檔（Q10）。
// 只在 settings.agents.gemini.enabled 時才被呼叫（conversations.activeStores）：沒啟用就不掃描、不監看。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sameDir } from '../fsread.js';
import { parseChat, readMeta, readMessages, searchFile, buildExcerpt } from './chat.js';
import { noteTouches } from './notes.js';

// 每次呼叫時才解析（測試與自檢在 import 之後才設 GEMINI_CLI_HOME 也照樣生效）
export const geminiDir = () => path.join(process.env.GEMINI_CLI_HOME || os.homedir(), '.gemini');
export const projectsFile = () => path.join(geminiDir(), 'projects.json');
const tmpDir = () => path.join(geminiDir(), 'tmp');
const CHAT_RE = /^session-.+\.jsonl$/;
const SLUG_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,200}$/; // projects.json 是外部輸入：slug 只收單一段路徑名稱（不能 ../、不能帶分隔符）
const PROJECTS_MAX = 4 * 1024 * 1024;

// projects.json → 驗過的專案 [{ cwd, slug, dir, chats }]：slug 合法、目錄裡的 .project_root 與 cwd 是同一個資料夾。
// 同步讀（roots()／snapshot() 是同步的；兩種檔都很小）。讀不到、格式不對＝[]
function projects() {
  let raw;
  try { const st = fs.statSync(projectsFile()); if (!st.isFile() || st.size > PROJECTS_MAX) return []; raw = JSON.parse(fs.readFileSync(projectsFile(), 'utf8')); }
  catch { return []; }
  const map = raw && typeof raw === 'object' && raw.projects && typeof raw.projects === 'object' && !Array.isArray(raw.projects) ? raw.projects : null;
  if (!map) return [];
  const out = []; const seen = new Set();
  for (const [cwd, slug] of Object.entries(map)) {
    if (typeof slug !== 'string' || !SLUG_RE.test(slug) || seen.has(slug) || !path.isAbsolute(cwd)) continue;
    const dir = path.join(tmpDir(), slug);
    let root = null; try { root = fs.readFileSync(path.join(dir, '.project_root'), 'utf8').trim(); } catch { continue; }
    if (!sameDir(root, cwd)) continue;
    seen.add(slug);
    out.push({ cwd, slug, dir, chats: path.join(dir, 'chats') });
  }
  return out;
}
const projectsOf = (cwd) => projects().filter((p) => sameDir(p.cwd, cwd));
// 檔案所在的專案（從自己的路徑推：<tmp>/<slug>/chats/<檔名>），不靠 list() 填過的表
function projectOfFile(file) {
  const chats = path.dirname(file), dir = path.dirname(chats);
  if (path.basename(chats) !== 'chats' || !sameDir(path.dirname(dir), tmpDir())) return null;
  return projects().find((p) => p.slug === path.basename(dir)) || null;
}

async function readdir(dir) { try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; } }
async function chatFiles(p) { return (await readdir(p.chats)).filter((e) => e.isFile() && CHAT_RE.test(e.name)).map((e) => path.join(p.chats, e.name)); }

// 檔 → 完整 session id（檔名只有前 8 碼）：parse／newSessionSince／fileOf 讀到 metadata 時記下。sessionIdOf 查這張表，查不到回 null
const idOfFile = new Map(); // 完整路徑 → id
const idOfName = new Map(); // 檔名 → id（監看給的是 root 底下的相對路徑；不同專案同檔名＝同 id 前 8 碼＋同一分鐘，撞了就不給）
function remember(file, id) {
  idOfFile.set(file, id);
  const n = path.basename(file), had = idOfName.get(n);
  idOfName.set(n, had === undefined || had === id ? id : null);
}

/** 沒有 projects.json＝還沒用新版 gemini 跑過：清單是空的，設定頁顯示這段提示（/api/agents/detect 的 notice）。有就回 null。 */
export function notice() {
  if (fs.existsSync(projectsFile())) return null;
  return `找不到 ${projectsFile()}：gemini 0.68 以上第一次執行時才會建立它（並搬移舊格式的對話）。請先在終端機用新版 gemini 跑一次，側欄才會列出 gemini 的對話；舊版（sha256 資料夾、.json）的對話不支援。`;
}

export default Object.freeze({
  agent: 'gemini',

  // 監看：每個專案目錄（遞迴，只認 chats/session-*.jsonl；chats/ 可能之後才建立）＋ gemini 家的 projects.json（resync：
  // 新專案出現時 server 重算監看，否則之後才建立的專案目錄要等清單的 10 秒信任上限才看得到）。不是整個 tmp/、更不是家目錄
  roots: () => [
    { dir: geminiDir(), recursive: false, match: /^projects\.json$/, resync: true },
    ...projects().map((p) => ({ dir: p.dir, recursive: true, match: /^chats[\\/]session-[^\\/]*\.jsonl$/ })),
  ],

  sessionIdOf: (rel) => {
    const s = String(rel || '');
    if (path.isAbsolute(s) && idOfFile.has(s)) return idOfFile.get(s);
    return idOfName.get(path.basename(s)) || null;
  },

  // 唯讀 agent 一律 recent；folder 不給（scanAll 用 cwd 算，與同 cwd 的 claude／codex 對話同一組）
  async list() {
    const out = [];
    for (const p of projects()) for (const file of await chatFiles(p)) out.push({ file, state: 'recent' });
    const live = new Set(out.map((x) => x.file)); // 消失的檔（mayVanish）不留在對照表
    for (const f of [...idOfFile.keys()]) if (!live.has(f)) { idOfFile.delete(f); idOfName.delete(path.basename(f)); }
    return out;
  },

  async parse(file, prev = null) {
    const p = projectOfFile(file);
    const d = await parseChat(file, { cwd: p ? p.cwd : null, prev });
    remember(file, d.sessionId);
    return d;
  },

  // gemini 的 id 全域唯一：先查記下的表，再到每個專案的 chats/ 找檔名尾段＝id 前 8 碼、metadata 的 sessionId 完全相等的檔
  async fileOf(cwd, sessionId) {
    void cwd;
    if (!sessionId) return null;
    for (const [f, id] of idOfFile) if (id === sessionId && fs.existsSync(f)) return f;
    const tail = `-${String(sessionId).slice(0, 8)}.jsonl`;
    for (const p of projects()) {
      for (const file of await chatFiles(p)) {
        if (!file.endsWith(tail)) continue;
        let meta = null; try { ({ meta } = await readMeta(file)); } catch { continue; }
        if (meta && meta.sessionId) remember(file, meta.sessionId);
        if (meta && meta.sessionId === sessionId) return file;
      }
    }
    return null;
  },

  // gemini 沒有「把對話接續到新 session」的標記
  async follow() { return null; },

  // /clear 重綁的快照：**呼叫當下同步讀**這個 cwd 的專案的 chats/（回已 resolve 的 promise）。TermManager 在把 Enter 交給 PTY 之前呼叫，
  // 所以 gemini 收到那一句才建立的 session 檔一定不在快照裡。還沒有專案或 chats/＝空快照。不拋錯
  snapshot(cwd) {
    const files = new Set();
    for (const p of projectsOf(cwd)) { let names = []; try { names = fs.readdirSync(p.chats); } catch { /* 還沒有 chats/ */ } for (const n of names) files.add(`${p.slug}/${n}`); }
    return Promise.resolve({ at: Date.now(), files });
  },

  // 快照之後才出現、在這個 cwd 的專案底下的 session（專案每次重新查：快照時還沒登記的專案也算），依 metadata 的 startTime（→ birthtime）由早到晚。
  // metadata 還沒寫完、kind 不是 main（不是主對話）的不回。排除其他終端佔用的 id 是 TermManager 的事。讀不到回 []
  async newSessionSince(cwd, snap) {
    if (!snap || !snap.files) return [];
    const out = [];
    for (const p of projectsOf(cwd)) {
      for (const file of await chatFiles(p)) {
        if (snap.files.has(`${p.slug}/${path.basename(file)}`)) continue;
        let meta = null; try { ({ meta } = await readMeta(file)); } catch { continue; }
        if (!meta || !meta.sessionId || (meta.kind && meta.kind !== 'main')) continue;
        remember(file, meta.sessionId);
        let born = Date.parse(meta.startTime);
        if (!Number.isFinite(born)) { try { const st = await fsp.stat(file); born = st.birthtimeMs || st.ctimeMs; } catch { continue; } }
        out.push({ sessionId: meta.sessionId, file, born });
      }
    }
    return out.sort((a, b) => a.born - b.born);
  },

  messages: (file, q = '') => readMessages(file, q),
  search: (file, q) => searchFile(file, q),
  usage: async () => null, // 分母估不到（gemini 沒有 statusline、存檔沒有 context 上限）：不顯示用量（caps.contextWindow:'none'，Q8）
  excerpt: (file, maxChars) => buildExcerpt(file, maxChars),
  noteTouches, // 「相關筆記」碰過的檔（notes.js；core/notes.js 的 touchesOf 增量餵文字進來）

  notice, // 設定頁的提示（沒有 projects.json）；選用成員，只有 gemini 有

  // 沒有 rename：改名與 AI 命名由 conversations.rename 寫工作台自己的 convmeta.json，不寫 gemini 的檔（R10，#85）
});

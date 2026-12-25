// Codex CLI 的 SessionStore（契約與 codex 的細節見 docs/AI/agents-session.md）。
//   recent   $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<時間>-<uuid>.jsonl（CODEX_HOME 預設 ~/.codex；桌面版、VS Code 寫的 thread 也在這裡，一起列）
//   名稱     session_index.jsonl（唯讀、同 id 最後一筆；不當作對話列出）
//   不讀     sessions/ 裡壓縮過的 *.jsonl.zst、archived_sessions/（Q5）
// **唯讀**：這個檔與 rollout.js 只有讀檔的呼叫，任何路徑都不寫入、搬動、刪除 CODEX_HOME 底下的東西（R10；改名／顏色是工作台自己的 convmeta，#85）。
// 只在 settings.agents.codex.enabled 時才被呼叫（conversations.activeStores）：沒啟用就不掃描、不監看。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sameDir } from '../fsread.js';
import { parseRollout, readMeta, readMessages, searchFile, lastUsage, lastRateLimits, buildExcerpt } from './rollout.js';
import { noteTouches } from './notes.js';

// 每次呼叫時才解析（測試與自檢在 import 之後才設 CODEX_HOME 也照樣生效）。os.homedir() 在 POSIX 先看 $HOME
export const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const sessionsDir = () => path.join(codexHome(), 'sessions');
const ROLLOUT_RE = /^rollout-(.+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const DAY = 86400000;

const idOfName = (name) => { const m = ROLLOUT_RE.exec(name); return m ? m[2] : null; };
const stampOfName = (name) => { const m = ROLLOUT_RE.exec(name); return m ? m[1] : ''; };
// UUIDv7（codex 新版的 thread id）的前 48 bits 是建立時間（毫秒）：比檔案系統的 birthtime 可靠
const v7ms = (id) => (id && id[14] === '7' ? parseInt(id.replace(/-/g, '').slice(0, 12), 16) : null);

async function readdir(dir) { try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; } }
// sessions/YYYY/MM/DD 的日期資料夾（只認數字名稱）
async function dayDirs() {
  const out = [];
  for (const y of await readdir(sessionsDir())) {
    if (!y.isDirectory() || !/^\d{4}$/.test(y.name)) continue;
    const yd = path.join(sessionsDir(), y.name);
    for (const m of await readdir(yd)) {
      if (!m.isDirectory() || !/^\d{2}$/.test(m.name)) continue;
      const md = path.join(yd, m.name);
      for (const d of await readdir(md)) if (d.isDirectory() && /^\d{2}$/.test(d.name)) out.push(path.join(md, d.name));
    }
  }
  return out;
}
// 綁定只看「快照當下前一天 ～ 現在後一天」的日期資料夾（codex 用哪個時區分日不確定，本地與 UTC 都算），不掃整個 sessions/
function windowDirs(fromMs, toMs) {
  const set = new Set();
  const p2 = (n) => String(n).padStart(2, '0');
  for (let t = fromMs - DAY; t <= toMs + DAY; t += DAY / 2) {
    const d = new Date(t);
    set.add(path.join(String(d.getFullYear()), p2(d.getMonth() + 1), p2(d.getDate())));
    set.add(path.join(String(d.getUTCFullYear()), p2(d.getUTCMonth() + 1), p2(d.getUTCDate())));
  }
  return [...set].map((rel) => path.join(sessionsDir(), rel));
}


// id → 檔：list()／newSessionSince 時順手記，fileOf 先查這裡（找不到才走一次日期資料夾）。每次 list() 重建（刪掉的檔不留）
const idFile = new Map();
async function listAll() {
  const out = []; const seen = new Map();
  for (const dir of await dayDirs()) {
    for (const e of await readdir(dir)) {
      if (!e.isFile() || !ROLLOUT_RE.test(e.name)) continue;
      const file = path.join(dir, e.name);
      seen.set(idOfName(e.name), file);
      out.push({ file, state: 'recent' });
    }
  }
  idFile.clear(); for (const [k, v] of seen) idFile.set(k, v);
  return out;
}

// 名稱與 rollout 分開更新；不得放進 parse 的快取。只在索引變動時重讀，重寫／刪除也會作廢。
let nameCache = null;
async function titles() {
  const file = path.join(codexHome(), 'session_index.jsonl');
  try {
    const st = await fsp.stat(file);
    const sig = `${st.ino}:${st.ctimeMs}:${st.mtimeMs}:${st.size}`;
    if (nameCache?.file === file && nameCache.sig === sig) return nameCache.names;
    const text = await fsp.readFile(file, 'utf8');
    const names = new Map();
    for (const line of text.slice(0, text.lastIndexOf('\n') + 1).split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (!o || typeof o.id !== 'string' || typeof o.thread_name !== 'string') continue;
      const name = o.thread_name.replace(/\s+/g, ' ').trim().slice(0, 90);
      if (name) names.set(o.id, name); else names.delete(o.id);
    }
    nameCache = { file, sig, names };
    return names;
  } catch { nameCache = null; return new Map(); }
}

export default Object.freeze({
  agent: 'codex',

  // 家目錄只非遞迴監看名稱索引，不接收 sqlite／其他檔案的異動。
  roots: () => [
    { dir: codexHome(), recursive: false, match: /^session_index\.jsonl$/ },
    { dir: sessionsDir(), recursive: true, match: /rollout-[^\\/]*\.jsonl$/i },
  ],
  titles,

  // 監看到的相對路徑（或任何檔路徑）→ 檔名尾段的 uuid；不是 rollout（含 .jsonl.zst）回 null
  sessionIdOf: (rel) => idOfName(path.basename(String(rel || ''))),

  // 唯讀 agent 一律 recent；folder 不給（scanAll 用 cwd 算，與同 cwd 的 claude 對話同一組）
  list: () => listAll(),

  parse: (file, prev = null) => parseRollout(file, prev, idOfName(path.basename(file))),

  // codex 的 id 全域唯一、檔不分 cwd 放：只用 id 找（cwd 不比對——resume 時原 cwd 不存在會退回家目錄，比對 cwd 反而找不到）
  async fileOf(cwd, sessionId) {
    if (!sessionId) return null;
    const hit = idFile.get(sessionId);
    if (hit && fs.existsSync(hit)) return hit;
    for (const { file } of await listAll()) if (idOfName(path.basename(file)) === sessionId) return file;
    return null;
  },

  // codex 沒有「把對話接續到新 session」的標記：forked_from_id／parent_thread_id 是分叉，不是接續（docs/AI/agents-session.md）
  async follow() { return null; },

  // 綁定前的快照：**呼叫當下同步讀目錄**（回已 resolve 的 promise）。TermManager 在把 Enter 交給 PTY 之前呼叫，
  // codex 收到那一句才建立的 rollout 一定不在快照裡。只記附近幾天的日期資料夾。不拋錯：讀不到＝空快照
  snapshot(cwd) {
    void cwd;
    const at = Date.now(); const files = new Set();
    for (const dir of windowDirs(at, at)) { let names = []; try { names = fs.readdirSync(dir); } catch { /* 沒有這天 */ } for (const n of names) files.add(n); }
    return Promise.resolve({ at, files });
  },

  // 快照之後才出現、session_meta.payload.cwd 等於 cwd 的 rollout，依建立時間由早到晚（檔名時間 → UUIDv7／birthtime）。
  // 第一行還沒寫完、cwd 不同（桌面版或別的專案）的都不回。排除其他終端佔用的 id 是 TermManager 的事。讀不到回 []
  async newSessionSince(cwd, snap) {
    if (!snap || !snap.files) return [];
    const out = [];
    for (const dir of windowDirs(snap.at || Date.now(), Date.now())) {
      for (const e of await readdir(dir)) {
        if (!e.isFile() || !ROLLOUT_RE.test(e.name) || snap.files.has(e.name)) continue;
        const file = path.join(dir, e.name);
        let meta = null; try { ({ meta } = await readMeta(file)); } catch { continue; }
        if (!meta || !sameDir(meta.cwd, cwd)) continue;
        const sessionId = meta.id || idOfName(e.name);
        let born = v7ms(sessionId);
        if (born == null) { try { const st = await fsp.stat(file); born = st.birthtimeMs || st.ctimeMs; } catch { continue; } }
        idFile.set(sessionId, file);
        out.push({ sessionId, file, born, stamp: stampOfName(e.name) });
      }
    }
    return out.sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : a.born - b.born)).map(({ stamp, ...x }) => { void stamp; return x; });
  },

  messages: (file, q = '') => readMessages(file, q),
  search: (file, q) => searchFile(file, q),
  usage: (file) => lastUsage(file), // { tokens, model, contextWindow? }：分母取 rollout 的 model_context_window（caps.contextWindow:'rollout'）
  // 帳號額度（用量額度卡，#57）：由新到舊（檔案修改時間）找最近幾個 rollout，第一個有 rate_limits 的就是答案。唯讀、不碰網路與憑證
  async rateLimits(maxFiles = 8) {
    const withTime = [];
    for (const { file } of await listAll()) { try { withTime.push({ file, m: (await fsp.stat(file)).mtimeMs }); } catch { /* 剛被搬走 */ } }
    withTime.sort((a, b) => b.m - a.m);
    for (const { file } of withTime.slice(0, maxFiles)) { const r = await lastRateLimits(file); if (r) return r; }
    return null;
  },
  excerpt: (file, maxChars) => buildExcerpt(file, maxChars),
  noteTouches, // 「相關筆記」碰過的檔（notes.js；core/notes.js 的 touchesOf 增量餵文字進來）

  // 沒有 rename：改名與 AI 命名由 conversations.rename 寫工作台自己的 convmeta.json，不寫 codex 的檔（R10，#85）
});

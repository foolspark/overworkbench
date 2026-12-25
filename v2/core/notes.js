// 相關筆記：本對話存檔裡工具呼叫碰過的 .md／.html／圖片／pdf（LIST_EXT）；範圍＝這筆 session（/clear 自然重置）。
// claude＝jsonl 的 Read／Write／Edit tool_use（這個檔的 collect；可靠）＋Bash 指令裡讀寫的檔（agents/notescan.js 的 commandReads，候選 maybe）
//   ＋回覆文字寫出的絕對路徑（pathsInText，候選 maybe＋mention）＋subagents/*.jsonl 的 Write／Edit（collectSubagent，可靠）；其他 agent＝它 store 的 noteTouches（codex／gemini，touchesOf 的 collector 參數）。
// 「移除」與「重新命名」存在 state.notes[sessionId]（移除只記時間，之後再碰到就加回；改名記舊→新路徑對照）。
import { execFile } from 'node:child_process';
import { explorer } from './reveal.js';
import { parse as devmark, specFileOf } from './spec/devmark.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commandReads } from './agents/notescan.js';

// NOTE_EXT：同名併成一筆、改名時一起改的那一對；LIST_EXT：會列出來的（#71 加上圖片與 pdf，能在檢視頁看）
export const NOTE_EXT = ['.md', '.html'];
export const LIST_EXT = [...NOTE_EXT, '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf'];
const TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit']);
export const keyOf = (p) => path.resolve(p).toLowerCase();
// ISSUES.md 不列：資訊欄的「待辦」區已經顯示了
const EXCLUDE = new Set(['issues.md']);
const safeParse = (line) => { try { return JSON.parse(line); } catch { return null; } };
// spec 開發的證據（docs/specs/<編號>_evidence/ 底下的截圖與文字）不列：報告 html 已經引用它們（CC-51）
const EVIDENCE_RE = /[\\/]docs[\\/]specs[\\/][^\\/]+_evidence[\\/]/i;
const isNote = (p) => LIST_EXT.includes(path.extname(p).toLowerCase()) && !EXCLUDE.has(path.basename(p).toLowerCase()) && !EVIDENCE_RE.test(p);
// spec 開發對話（使用者那句是開發指示）：同一份 spec 的 <id>_報告.html 不論 Claude 有沒有碰過都列，檔案存在才顯示（maybe）
const reportOf = (text, cwd) => {
  const dev = devmark(text), file = dev && specFileOf(text);
  return file ? path.join(path.dirname(path.resolve(cwd || '.', file)), `${dev.id}_報告.html`) : null;
};
const userTexts = (content) => (typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')) : []);

// Claude 回覆文字裡寫出的絕對路徑（「請開這個檔確認」）：/…、~/…、C:\… 或 C:/…，副檔名在 LIST_EXT 裡（後面可接 #片段、標點）。
// 前面不能是網址或路徑的一部分（https://x/y.md 的 /y.md、docs/a.md 這種相對路徑都不算）；file:// 先拿掉。
// 一般寫法不含空白；整段用反引號包住的可以含空白。回成候選 maybe（檔案存在才列）＋mention（只靠文字提到，檢視頁不放行同目錄資源）。
const EXT_ALT = LIST_EXT.map((e) => e.slice(1)).join('|');
const MENTION_HINT = new RegExp(`\\.(?:${EXT_ALT})\\b`, 'i');
const ROOT = String.raw`(?:~[\\/]|[A-Za-z]:[\\/]|/)`;
const END = String.raw`\.(?:${EXT_ALT})(?![A-Za-z0-9_-]|\.[A-Za-z0-9])`;
const PATH_RE = new RegExp(String.raw`(?<![\w:/.~%\\-])${ROOT}[^\s\`'"<>()\[\]{}|*?，。、；：！？「」『』（）【】]*?${END}`, 'gi');
const TICK_RE = new RegExp(String.raw`\`(${ROOT}[^\`\n]*?\.(?:${EXT_ALT}))(?:#[^\`\s]*)?\``, 'gi');
export function pathsInText(text, home = os.homedir()) {
  const t = String(text).replace(/file:\/\//gi, '');
  const out = [];
  for (let p of [...[...t.matchAll(TICK_RE)].map((m) => m[1]), ...[...t.matchAll(PATH_RE)].map((m) => m[0])]) {
    if (p.startsWith('~')) p = path.join(home, p.slice(2));
    else if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1); // file:///C:/x 拿掉 file:// 後剩 /C:/x
    try { p = decodeURIComponent(p); } catch { /* 不是編碼過的網址路徑就照原樣 */ }
    p = path.normalize(p);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

// 執行失敗的 tool_use（例：Read 不存在的檔）不算
export function extractTouches(text, cwd) {
  return settle(collect(text, cwd, { failed: new Set(), uses: [] }));
}
const settle = ({ failed, uses }) => uses.filter((u) => !failed.has(u.id))
  .map(({ path: p, ts, maybe, mention }) => ({ path: p, ts, ...(maybe ? { maybe } : {}), ...(mention ? { mention } : {}) }));
// maybe＝從指令或回覆文字猜的候選：每次回清單時才看存不存在（快取裡留著，之後才建出來的檔也會出現）
const isFileNow = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const present = (touches) => touches.filter((t) => !t.maybe || isFileNow(t.path)).map(({ path: p, ts, mention }) => (mention ? { path: p, ts, mention } : { path: p, ts }));
function collect(text, cwd, acc) {
  const { failed, uses } = acc;
  for (const l of String(text).split('\n')) {
    if (l.includes('"type":"user"') && l.includes('開發 ')) {
      const o = safeParse(l);
      for (const t of userTexts(o && o.type === 'user' && o.message && o.message.content)) {
        const r = reportOf(t, cwd);
        if (r) uses.push({ id: `spec-report:${r}`, path: path.normalize(r), ts: Date.parse(o.timestamp) || 0, maybe: true });
      }
    }
    if (l.includes('"type":"assistant"') && l.includes('"type":"text"') && MENTION_HINT.test(l)) {
      const o = safeParse(l); const content = o && o.type === 'assistant' && o.message && o.message.content;
      const ts = Date.parse(o && o.timestamp) || 0;
      if (Array.isArray(content)) for (const b of content) {
        if (!b || b.type !== 'text' || typeof b.text !== 'string') continue;
        for (const p of pathsInText(b.text)) if (isNote(p)) uses.push({ id: `mention:${p}`, path: p, ts, maybe: true, mention: true });
      }
    }
    if (!l.includes('"file_path"') && !l.includes('"command"') && !l.includes('"is_error":true')) continue;
    const o = safeParse(l); const content = o && o.message && o.message.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (!b) continue;
      if (b.type === 'tool_result' && b.is_error) failed.add(b.tool_use_id);
      else if (b.type === 'tool_use' && TOOLS.has(b.name) && b.input && typeof b.input.file_path === 'string') {
        const p = path.isAbsolute(b.input.file_path) ? b.input.file_path : path.resolve(cwd || '.', b.input.file_path);
        if (isNote(p)) uses.push({ id: b.id, path: path.normalize(p), ts: Date.parse(o.timestamp) || 0 });
      } else if (b.type === 'tool_use' && b.name === 'Bash' && b.input && typeof b.input.command === 'string') {
        const ts = Date.parse(o.timestamp) || 0;
        for (const f of commandReads(b.input.command, cwd, isNote)) uses.push({ id: b.id, path: f, ts, maybe: true });
      }
    }
  }
  return acc;
}

// subagent（Agent 工具開的背景 agent）的存檔：<session>/subagents/agent-*.jsonl。只收它寫出或改過的檔
// （Write／Edit／MultiEdit）；它研究時 Read 的、Bash 讀的、文字提到的都不收，否則清單會被翻過的參考資料塞滿。
const AGENT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);
function collectSubagent(text, cwd, acc) {
  const { failed, uses } = acc;
  for (const l of String(text).split('\n')) {
    if (!l.includes('"file_path"') && !l.includes('"is_error":true')) continue;
    const o = safeParse(l); const content = o && o.message && o.message.content;
    if (!Array.isArray(content)) continue;
    const base = o.cwd || cwd || '.';
    for (const b of content) {
      if (!b) continue;
      if (b.type === 'tool_result' && b.is_error) failed.add(b.tool_use_id);
      else if (b.type === 'tool_use' && AGENT_TOOLS.has(b.name) && b.input && typeof b.input.file_path === 'string') {
        const p = path.isAbsolute(b.input.file_path) ? b.input.file_path : path.resolve(base, b.input.file_path);
        if (isNote(p)) uses.push({ id: b.id, path: path.normalize(p), ts: Date.parse(o.timestamp) || 0 });
      }
    }
  }
  return acc;
}
export function extractSubagentTouches(text, cwd) {
  return settle(collectSubagent(text, cwd, { failed: new Set(), uses: [] }));
}

// 改名對照可能串接（A→B→C），最多追 20 層防環
function follow(p, renamed) {
  for (let i = 0; i < 20; i++) { const n = renamed[keyOf(p)]; if (!n) break; p = n; }
  return p;
}
const htmlTwin = (p) => p.slice(0, -path.extname(p).length) + '.html';

// 套改名 → 同名 .md／.html 併成 .html（任一在清單裡或 .html 存在於磁碟）→ 去重（位置取首次出現）→ 濾掉移除後沒再碰過的
// last＝這筆 session 最後一次碰到它的時間（ms）；前端據此由新到舊排、顯示「幾分鐘前」
// mention＝這筆只靠回覆文字提到、沒被任何工具碰過（檢視頁不放行它所在目錄的資源）
export function buildNotes(touches, { hidden = {}, renamed = {}, exists = fs.existsSync } = {}) {
  const map = new Map(); // key → {path, last, mention}
  const listed = new Set(touches.map((t) => keyOf(follow(t.path, renamed))));
  for (const t of touches) {
    let p = follow(t.path, renamed);
    if (path.extname(p).toLowerCase() === '.md') { const h = htmlTwin(p); if (listed.has(keyOf(h)) || exists(h)) p = h; }
    const k = keyOf(p), o = map.get(k), mention = !!t.mention;
    if (o) { o.last = Math.max(o.last, t.ts); o.mention = o.mention && mention; } else map.set(k, { path: p, last: t.ts, mention });
  }
  const out = [];
  for (const [k, { path: p, last, mention }] of map) {
    if (hidden[k] && last <= hidden[k]) continue;
    out.push({ path: p, key: k, name: path.basename(p), ext: path.extname(p).slice(1).toLowerCase(), exists: exists(p), last, ...(mention ? { mention } : {}) });
  }
  return out;
}

// 活躍對話會被定期輪詢：jsonl 只增不改，沒變不重讀、變長只讀新增的部分。
// offset 停在最後一個換行之後：寫到一半的行留到下次，也不會切在多位元組字元中間。
// collector(text, cwd, acc, { isNote })：claude 用這個檔的 collect；其他 agent 傳它 store 的 noteTouches
// claude 的對話另外併入同名資料夾 subagents/ 底下各 agent 的存檔（collectSubagent）；前端依 last 排序，這裡直接串接
const cache = new Map(); // file → {sig, cwd, col, offset, acc, touches}
export async function touchesOf(file, cwd, collector = collect) {
  const main = await scanFile(file, cwd, collector);
  if (collector !== collect) return main;
  const dir = path.join(file.replace(/\.jsonl$/i, ''), 'subagents');
  let names;
  try { names = (await fsp.readdir(dir)).filter((n) => /\.jsonl$/i.test(n)).sort(); } catch { return main; }
  const subs = [];
  for (const n of names) { try { subs.push(...await scanFile(path.join(dir, n), cwd, collectSubagent)); } catch { /* 讀到一半被刪就略過 */ } }
  return subs.length ? [...main, ...subs] : main;
}
async function scanFile(file, cwd, collector) {
  const col = (text, d, acc) => collector(text, d, acc, { isNote });
  const st = await fsp.stat(file); const sig = `${st.mtimeMs}:${st.size}`;
  const c = cache.get(file); if (c && c.sig === sig && c.cwd === cwd && c.col === collector) return present(c.touches);
  const keep = c && c.cwd === cwd && c.col === collector && st.size >= c.offset;
  const offset = keep ? c.offset : 0;
  // 不就地改快取：同一檔並發兩個請求時各算各的，後寫的蓋掉即可
  const acc = keep ? { failed: new Set(c.acc.failed), uses: c.acc.uses.slice() } : { failed: new Set(), uses: [] };
  let buf, n;
  const fd = await fsp.open(file, 'r');
  try { buf = Buffer.alloc(st.size - offset); n = (await fd.read(buf, 0, buf.length, offset)).bytesRead; } finally { await fd.close(); }
  const end = buf.lastIndexOf(10, n - 1) + 1;
  col(buf.toString('utf8', 0, end), cwd, acc);
  const rest = buf.toString('utf8', end, n);
  const touches = settle(rest.trim() ? col(rest, cwd, { failed: new Set(acc.failed), uses: acc.uses.slice() }) : acc);
  cache.set(file, { sig, cwd, col: collector, offset: offset + end, acc, touches });
  return present(touches);
}

// 重新命名：同目錄同名的 .md 與 .html 一起改（圖片、pdf 只改自己）；任一目標已存在就整個取消（不覆寫）
const BAD_NAME = /[\\/:*?"<>|\x00-\x1f]|[. ]$/;
export async function renameNote(p, name, { exists = fs.existsSync } = {}) {
  const exts = NOTE_EXT.includes(path.extname(p).toLowerCase()) ? NOTE_EXT : [path.extname(p)];
  let stem = String(name || '').trim();
  if (exts.some((e) => e.toLowerCase() === path.extname(stem).toLowerCase())) stem = stem.slice(0, -path.extname(stem).length);
  if (!stem || BAD_NAME.test(stem) || stem.length > 200) throw new Error('檔名不合法');
  const dir = path.dirname(p), oldStem = path.basename(p, path.extname(p));
  const pairs = exts.map((ext) => [path.join(dir, oldStem + ext), path.join(dir, stem + ext)]).filter(([src]) => exists(src));
  if (!pairs.length) throw new Error('找不到檔案（可能已刪除或移動）');
  for (const [src, dst] of pairs) if (keyOf(src) !== keyOf(dst) && exists(dst)) throw new Error(`已有同名檔案：${path.basename(dst)}`);
  const done = [];
  try { for (const [src, dst] of pairs) { await fsp.rename(src, dst); done.push([src, dst]); } }
  catch (e) { for (const [src, dst] of done.reverse()) await fsp.rename(dst, src).catch(() => {}); throw e; }
  return done; // [[舊, 新], …]
}

// .html 交給 http 協定的關聯程式（避免 .html 被關聯到編輯器）；其他用系統預設程式。
// 路徑經 env 傳給 PowerShell（不放命令列；腳本維持純 ASCII，PS 5.1 會把中文解壞）。
// 網址不加引號：Chromium 系的關聯指令是 --single-argument %1，會連引號一起當成網址；AbsoluteUri 已編碼空白與中文。
const OPEN_PS = String.raw`$p=$env:CC_OPEN
if ($env:CC_OPEN_MODE -eq 'browser') { try {
  $id=(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction Stop).ProgId
  $cmd=(Get-ItemProperty ('Registry::HKEY_CLASSES_ROOT\' + $id + '\shell\open\command') -ErrorAction Stop).'(default)'
  if ($cmd -match '^\s*"([^"]+)"\s*(.*)$') { $exe=$matches[1]; $rest=$matches[2] } elseif ($cmd -match '^\s*(\S+)\s*(.*)$') { $exe=$matches[1]; $rest=$matches[2] } else { throw 'no command' }
  $url=([System.Uri]$p).AbsoluteUri
  if ($rest -match '%1') { $a=$rest.Replace('"%1"','%1').Replace('%1', $url) } else { $a=($rest + ' ' + $url).Trim() }
  if ($env:CC_OPEN_DRY) { Write-Output $exe; Write-Output $a; exit 0 }
  Start-Process -FilePath $exe -ArgumentList $a; exit 0
} catch { } }
if ($p -match '^https?://') { if ($env:CC_OPEN_DRY) { Write-Output 'Start-Process'; exit 0 }; Start-Process $p; exit 0 }
if ($env:CC_OPEN_DRY) { Write-Output 'Invoke-Item'; exit 0 }
Invoke-Item -LiteralPath $p`;
export function openNote(p, { dry = false } = {}) {
  // macOS：open 會依網址或副檔名交給預設程式（.html 也是預設瀏覽器）
  if (process.platform === 'darwin') {
    if (dry) return Promise.resolve('open');
    return new Promise((resolve, reject) => execFile('open', [p], { timeout: 30000 },
      (err, so, se) => (err ? reject(new Error(String(se || err.message).trim().slice(0, 300))) : resolve(''))));
  }
  const mode = path.extname(p).toLowerCase() === '.html' || /^https?:\/\//i.test(p) ? 'browser' : 'default';
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', OPEN_PS],
      { env: { ...process.env, CC_OPEN: p, CC_OPEN_MODE: mode, CC_OPEN_DRY: dry ? '1' : '' }, windowsHide: true, timeout: 30000 },
      (err, so, se) => (err ? reject(new Error(String(se || err.message).trim().slice(0, 300))) : resolve(String(so).trim())));
  });
}
// 在檔案總管中選取該檔。回 { ok } 或 { ok:false, error }（非 Windows 還不支援）
export function revealNote(p) { return explorer(p, { select: true }); }

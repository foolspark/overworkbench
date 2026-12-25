// 知識＝給 Claude 讀、也給人學的 md。tech-kb 維護 INDEX.md，讓 skill／hook 以漸進揭露方式回送給日後的對話。
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ARCHIVE_DIR, BACKUP_DIR, safePath } from './paths.js';
import * as agents from './agents/index.js';
import * as fm from './frontmatter.js';
import { readJson, writeJsonAtomic } from './store.js';

// 知識庫是 claude 專屬功能（knowledge 插件），讀寫的是 claude 的家裡的 md：位置一律從 claude adapter 的 home 拿（#89）
const { techKb: TECH_KB_DIR, notes: NOTES_DIR, skills: SKILLS_DIR, projects: PROJECTS_DIR } = agents.get('claude').home;

export const KINDS = {
  tech: { label: '技術筆記', root: TECH_KB_DIR },
  note: { label: '筆記', root: NOTES_DIR },
  memory: { label: '專案記憶', root: PROJECTS_DIR },
  skill: { label: 'Skills', root: SKILLS_DIR },
  legacy: { label: '舊封存報告', root: ARCHIVE_DIR },
};
export const ROOTS = Object.values(KINDS).map((k) => k.root);
const SKIP = new Set(['readme.md', 'index.md']);

async function mdIn(dir) {
  try { return (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isFile() && /\.md$/i.test(d.name)).map((d) => path.join(dir, d.name)); }
  catch { return []; }
}
async function subdirs(dir) {
  try { return (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); }
  catch { return []; }
}
async function existing(f) { try { await fsp.access(f); return [f]; } catch { return []; } }
async function filesOf(kind) {
  switch (kind) {
    case 'tech': return (await mdIn(TECH_KB_DIR)).filter((f) => !SKIP.has(path.basename(f).toLowerCase()));
    case 'note': return [...(await mdIn(NOTES_DIR)), ...(await Promise.all((await subdirs(NOTES_DIR)).map(mdIn))).flat()];
    case 'memory': return (await Promise.all((await subdirs(PROJECTS_DIR)).map((d) => mdIn(path.join(d, 'memory'))))).flat();
    case 'skill': return (await Promise.all((await subdirs(SKILLS_DIR)).map((d) => existing(path.join(d, 'SKILL.md'))))).flat();
    case 'legacy': return mdIn(ARCHIVE_DIR);
    default: return [];
  }
}

const cleanTitle = (s) => String(s || '').replace(/_技術筆記$/, '').trim().replace(/^\[(.*)\]$/, '$1');
function titleOf(file, data, body, kind) {
  if (kind === 'skill') return data.name || path.basename(path.dirname(file));
  if (kind === 'memory') return data.name || path.basename(file, '.md');
  const h = body.match(/^#\s+(.+)$/m);
  return cleanTitle(data.title || (h && h[1]) || path.basename(file, '.md'));
}
const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(/[,，、]/).map((x) => x.trim()).filter(Boolean) : []);

// 標題斷詞：拉丁字詞＋CJK 二字組（相似度與相關比對用）
export function tokens(s) {
  const out = new Set(); const t = String(s || '').toLowerCase();
  for (const w of t.match(/[a-z0-9][a-z0-9.+#-]{1,}/g) || []) out.add(w);
  for (const run of t.match(/[㐀-鿿]+/g) || []) {
    if (run.length === 1) out.add(run);
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}
const jaccard = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); };

// 關鍵字／摘要旁存檔：不改動筆記本身（筆記可能沒有 frontmatter，也可能被其他工具整篇重寫）。
// 筆記自己的 frontmatter 有值時優先。
const META_FILE = path.join(TECH_KB_DIR, '.index-meta.json');
const readMeta = async () => (await readJson(META_FILE)) || {};

export async function list(kinds = Object.keys(KINDS)) {
  const out = [];
  const meta = kinds.includes('tech') ? await readMeta() : {};
  for (const kind of kinds) {
    for (const file of await filesOf(kind)) {
      let st, head;
      try { st = await fsp.stat(file); head = (await fsp.readFile(file, 'utf8')).slice(0, 6000); } catch { continue; }
      const { data, body } = fm.parse(head);
      const m = kind === 'tech' ? meta[path.basename(file)] || {} : {};
      const item = {
        kind, file, title: titleOf(file, data, body, kind), mtimeMs: st.mtimeMs, size: st.size,
        keywords: asList(data.keywords || data.tags || m.keywords), summary: String(data.summary || data.description || m.summary || '').slice(0, 200),
      };
      if (kind === 'memory') item.project = path.basename(path.dirname(path.dirname(file)));
      out.push(item);
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export async function read(file) {
  const p = safePath(file, ROOTS); if (!p) throw new Error('路徑不在知識庫範圍內');
  return fsp.readFile(p, 'utf8');
}

// 覆寫前一律備份（AI 合併時可能丟內容）
export async function backup(p) {
  let old; try { old = await fsp.readFile(p, 'utf8'); } catch { return null; }
  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  const dst = path.join(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}__${path.basename(p)}`);
  await fsp.writeFile(dst, old, 'utf8');
  return dst;
}

const isTech = (p) => path.resolve(p).toLowerCase().startsWith(path.resolve(TECH_KB_DIR).toLowerCase() + path.sep);
export async function save(file, content) {
  const p = safePath(file, ROOTS); if (!p) throw new Error('路徑不在知識庫範圍內');
  if (!/\.md$/i.test(p)) throw new Error('只能存 .md');
  await backup(p);
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p, String(content), 'utf8');
  if (isTech(p)) await rebuildIndex();
  return p;
}

// INDEX.md：- [標題](檔名) ｜ 關鍵字1, 關鍵字2 ｜ 一句話摘要
// tech-kb skill 與 hook（v2/plugins/knowledge/claude）會解析這個格式，改了要同步。
export function keywordsFor(item) {
  if (item.keywords.length) return item.keywords;
  // 沒有 keywords：用標題的拉丁字詞與括號內詞暫代（可跑「補關鍵字」job 補正）
  const t = item.title;
  const latin = t.match(/[A-Za-z][A-Za-z0-9.+#-]{1,}/g) || [];
  const paren = [...t.matchAll(/[（(]([^）)]+)[）)]/g)].map((m) => m[1]);
  return [...new Set([...latin, ...paren])].slice(0, 8);
}

export async function rebuildIndex() {
  const items = await list(['tech']);
  const lines = [
    '# tech-kb INDEX', '',
    '> 自動產生（cc-client），請勿手改。一篇一行：`- [標題](檔名) ｜ 關鍵字 ｜ 摘要`。',
    '> 用法：先掃這份索引挑出 1–3 篇相關的，再讀全文；不要把整個資料夾讀進來。', '',
  ];
  for (const it of items.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'))) {
    const kw = keywordsFor(it).join(', ');
    const sum = (it.summary || '').replace(/[\r\n|｜]+/g, ' ');
    lines.push(`- [${it.title.replace(/[[\]]/g, '')}](<${path.basename(it.file)}>) ｜ ${kw} ｜ ${sum}`);
  }
  await fsp.mkdir(TECH_KB_DIR, { recursive: true });
  const out = lines.join('\n') + '\n';
  const target = path.join(TECH_KB_DIR, 'INDEX.md');
  let prev = ''; try { prev = await fsp.readFile(target, 'utf8'); } catch { /* */ }
  if (prev !== out) await fsp.writeFile(target, out, 'utf8');
  return items.length;
}

// 相關知識：文字（對話標題＋handoff）與每篇的關鍵字／標題詞比對
export function related(items, text, limit = 5, min = 2) {
  const tl = String(text || '').toLowerCase(); const tt = tokens(text);
  if (!tl.trim()) return [];
  // 太常見的關鍵字（例：一半筆記都有 Unity）不具鑑別力，不計分
  const df = new Map();
  for (const it of items) for (const k of new Set(keywordsFor(it).map((x) => x.toLowerCase()))) df.set(k, (df.get(k) || 0) + 1);
  const common = Math.max(3, items.length * 0.2);
  const scored = [];
  for (const it of items) {
    let s = 0;
    for (const k of keywordsFor(it)) { const kl = k.toLowerCase(); if (kl.length >= 2 && df.get(kl) <= common && tl.includes(kl)) s += 3; }
    s += jaccard(tokens(it.title), tt) * 10;
    if (s >= min) scored.push({ ...it, score: Math.round(s * 10) / 10 });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

// 疑似重複：同 kind 內標題斷詞 Jaccard ≥ threshold
export function duplicates(items, threshold = 0.4) {
  const out = []; const toks = items.map((it) => tokens(it.title));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (items[i].kind !== items[j].kind) continue;
      const s = jaccard(toks[i], toks[j]);
      if (s >= threshold) out.push({ a: items[i].file, b: items[j].file, score: Math.round(s * 100) / 100 });
    }
  }
  return out;
}

// 補關鍵字／摘要，結果寫進旁存檔（不動筆記本身）。這兩欄是 INDEX、相關知識、tech-kb hook 比對的依據。
export async function enrich({ run, signal, progress = () => {}, concurrency = 3 }) {
  const todo = (await list(['tech'])).filter((it) => !it.keywords.length || !it.summary);
  const meta = await readMeta();
  let done = 0, failed = 0;
  const one = async (it) => {
    const text = await fsp.readFile(it.file, 'utf8');
    const prompt = `下面是一篇技術筆記。請輸出 JSON：{"keywords":[5–10 個關鍵字，含英文技術名詞與常見同義詞/縮寫],"summary":"一句話（40 字內）說明這篇解決什麼問題"}。只輸出 JSON。\n\n${text.slice(0, 5000)}`;
    const raw = await run(prompt);
    const s = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
    const j = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
    const keywords = (j.keywords || []).map((k) => String(k).replace(/[,，|｜\r\n]+/g, ' ').trim()).filter(Boolean).slice(0, 12);
    if (!keywords.length) throw new Error('沒有關鍵字');
    meta[path.basename(it.file)] = { keywords, summary: String(j.summary || '').replace(/[\r\n|｜]+/g, ' ').slice(0, 120), at: new Date().toISOString() };
    await writeJsonAtomic(META_FILE, meta); // 每篇都落地：中途取消也保得住已完成的
  };
  const queue = [...todo];
  const worker = async () => {
    while (queue.length) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' });
      const it = queue.shift();
      try { await one(it); } catch (e) { if (e.code === 'ABORTED') throw e; failed++; }
      done++; progress(`${done}/${todo.length}：${it.title}`, Math.round((done / todo.length) * 100));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  await rebuildIndex();
  return { total: todo.length, failed };
}

// 「🎓 教我這個」：開新對話時帶入的起始指令
export const teachPrompt = (file, title) =>
  `我想學習「${title}」。請先讀這份筆記：${file}\n然後當我的家教：先用 3 句話講核心概念，再問我 2 個問題確認我的程度，依我的回答逐步深入；每一段都附一個可動手的小練習。`;

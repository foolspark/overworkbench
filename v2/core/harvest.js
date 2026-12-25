// 從對話萃取技術知識進 tech-kb（fork 對話，不污染原對話）。背景工作 'harvest'（core/bgjobs.js；claude-session 只有 claude runner 做得到）：
// 對話一律經 claude store 的 withResumableCopy 複製到拋棄式 cwd 再 resume（見 agents/claude/store.js）。
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as agents from './agents/index.js';
import { parseJsonLoose, sanitizeTitle } from './claude.js';
import { runBackground } from './bgjobs.js';
import * as fm from './frontmatter.js';
import { backup, rebuildIndex, list as listKnowledge } from './knowledge.js';
const TECH_KB_DIR = agents.get('claude').home.techKb; // claude 的家（#89）


function buildPrompt(indexText) {
  return `請回顧「這整段對話」，萃取值得長期沉澱、可跨專案重用的技術知識（踩過的坑、非顯而易見的作法、決策與理由、可複用的模式）。
不要寫專案流水帳；沒有可沉澱的就回空陣列。

既有的技術筆記索引如下（tech-kb/INDEX.md）。主題相近時要「合併進既有那篇」而不是新建：先用 Read 讀既有檔（路徑在 ${TECH_KB_DIR}），再輸出合併後的完整內容。
<INDEX>
${indexText || '（目前沒有任何筆記）'}
</INDEX>

只輸出一個 JSON 物件（不要 code fence、不要其他文字）：
{"notes":[{"mode":"new|merge","target":"<merge 時填既有檔名，new 時留空>","title":"<主題，繁中，40 字內>","keywords":["<5–10 個關鍵字，含英文技術名詞>"],"summary":"<一句話摘要>","markdown":"<筆記全文 Markdown（不含 frontmatter），去專案化、繁體中文，包含：適用情境、核心作法、坑與原因、範例>"}]}`;
}

export async function harvestConversation(conv, { signal, progress = () => {} } = {}) { // 模型＝claude 的 toolModel（bgjobs.js 的 modelFor）
  let indexText = '';
  try { indexText = await fsp.readFile(path.join(TECH_KB_DIR, 'INDEX.md'), 'utf8'); } catch { /* */ }
  progress('讀取完整對話並萃取中（可能需要數分鐘）…');
  // --resume <id> --fork-session ＋ -p 不留新 session：帶完整上下文提問、不污染原對話
  const { text: raw } = await agents.get('claude').store.withResumableCopy(conv, (cwd) =>
    runBackground('harvest', { prompt: buildPrompt(indexText), cwd, signal, session: conv.id, addDir: TECH_KB_DIR }));
  const parsed = parseJsonLoose(raw);
  if (!parsed || !Array.isArray(parsed.notes)) throw new Error('萃取結果格式不正確');
  progress('寫入 tech-kb…');
  const existing = new Map((await listKnowledge(['tech'])).map((it) => [path.basename(it.file).toLowerCase(), it]));
  const written = [];
  for (const n of parsed.notes) {
    if (!n || !String(n.markdown || '').trim()) continue;
    const title = sanitizeTitle(n.title, 40) || '未命名技術筆記';
    const target = n.mode === 'merge' && n.target ? existing.get(path.basename(String(n.target)).toLowerCase()) : null;
    const file = target ? target.file : await freeName(path.join(TECH_KB_DIR, `${title}_技術筆記.md`));
    let data = { title, keywords: (n.keywords || []).map(String).slice(0, 12), summary: String(n.summary || '').slice(0, 200), updated: new Date().toISOString().slice(0, 10), sources: [conv.id] };
    if (target) {
      const old = fm.parse(await fsp.readFile(target.file, 'utf8')).data;
      const sources = [...new Set([...(Array.isArray(old.sources) ? old.sources : []), conv.id])];
      data = { ...old, ...data, sources };
      await backup(target.file);
    }
    await fsp.mkdir(TECH_KB_DIR, { recursive: true });
    await fsp.writeFile(file, fm.serialize(data, String(n.markdown).trim() + '\n'), 'utf8');
    written.push({ file, mode: target ? 'merge' : 'new', title });
  }
  await rebuildIndex();
  return { written, none: written.length === 0 };
}

async function freeName(p) {
  const ext = path.extname(p), base = p.slice(0, -ext.length);
  for (let i = 1; ; i++) { const c = i === 1 ? p : `${base}-${i}${ext}`; try { await fsp.access(c); } catch { return c; } }
}

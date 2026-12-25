// 相關筆記：清單、開啟、檔案總管、移除（只從清單拿掉）、重新命名。
// 能操作的路徑只限「這筆對話目前清單上的項目」，不接受任意路徑。
import fs from 'node:fs';
import path from 'node:path';
import { buildNotes, touchesOf, renameNote, openNote, revealNote, keyOf } from '../../core/notes.js';
import { state, settings } from '../../core/settings.js';
import * as agents from '../../core/agents/index.js';
import { visualizeNote } from '../../core/visualize.js';
import { startBgJob, pickRunner, bgUnsupported } from '../../core/bgjobs.js';
import { convGate } from '../../core/plugins.js';

// 資訊欄其他區塊已顯示的不重複列：接續報告（handoff 檔）；ISSUES.md 在 core/notes.js 排除，相關知識在前端排除
const HANDOFF_KEY = keyOf(agents.get('claude').home.handoff) + path.sep; // handoff 檔在 claude 的家（#89）

const agentOfConv = (c) => (c && c.agent) || agents.LEGACY_AGENT;
// 這筆對話目前的清單（含移除、改名）；檢視頁（routes/view.js）也以它為準。
// 存檔怎麼解析看對話的 agent：claude＝core/notes.js 的 jsonl 解析；其他＝它 store 的 noteTouches（codex、gemini）；都沒有＝空清單。
// 對話的 agent 沒啟用＝空清單（沒啟用的 agent 的存檔一律不碰；路由另外回 unsupported）
export async function listNotes(c) {
  const id = agentOfConv(c);
  if (!agents.isEnabled(await settings.get(), id)) return [];
  const collector = id === 'claude' ? undefined : agents.get(id)?.store?.noteTouches;
  if (id !== 'claude' && typeof collector !== 'function') return [];
  const n = (await state.get()).notes[c.id] || {};
  return buildNotes(await touchesOf(c.file, c.projectCwd || c.cwd, collector), n).filter((x) => !x.key.startsWith(HANDOFF_KEY));
}
// 插件閘門（manifest 的 agents）＋ 這筆對話的 agent 有啟用：manifest 宣告三家，claude 關掉、codex 開著時 convGate 會放行 claude 的對話，
// 但不能去讀 claude 的家（R13）
async function notesGate(c) {
  const se = await settings.get();
  const no = convGate('notes', c, se); if (no) return no;
  const id = agentOfConv(c);
  return agents.isEnabled(se, id) ? null : { ok: false, unsupported: true, error: `${agents.get(id)?.label || id} 還沒啟用：到「設定 → Agent」打開` };
}

export default function mount(app, { findConv, jobs, isRemote, viewKeys }) {
  const pick = async (req, res) => {
    const c = await findConv(req.params.id);
    if (!c) { res.status(404).json({ ok: false, error: '找不到該對話' }); return null; }
    const no = await notesGate(c); if (no) { res.json(no); return null; }
    const key = keyOf(String(req.body?.path || ''));
    const it = (await listNotes(c)).find((x) => x.key === key);
    if (!it) { res.json({ ok: false, error: '清單裡沒有這個檔案' }); return null; }
    return { c, it };
  };
  const missing = (res) => res.json({ ok: false, missing: true, error: '找不到檔案（可能已刪除或移動）' });
  const patch = (id, fn) => state.update((s) => { const n = s.notes[id] || (s.notes[id] = { hidden: {}, renamed: {} }); fn(n); });

  app.get('/api/conversations/:id/notes', async (req, res) => {
    const c = await findConv(req.params.id);
    if (!c) return res.status(404).json({ ok: false, error: '找不到該對話' });
    const no = await notesGate(c); if (no) return res.json(no);
    // view：檢視頁網址（#71）；viewer：這個前端點項目時開檢視頁（遠端裝置，或電腦不是 Windows——openNote 只支援 Windows），否則請伺服器在電腦上開
    const viewer = isRemote(req) || process.platform !== 'win32';
    try { res.json({ ok: true, viewer, items: (await listNotes(c)).map(({ key, ...x }) => ({ ...x, view: viewKeys.url(c.id, x.path) })) }); }
    catch (e) { res.json({ ok: false, error: String(e.message || e) }); }
  });

  app.post('/api/conversations/:id/notes/open', async (req, res) => {
    const r = await pick(req, res); if (!r) return;
    if (!fs.existsSync(r.it.path)) return missing(res);
    try { await openNote(r.it.path); res.json({ ok: true }); } catch (e) { res.json({ ok: false, error: String(e.message || e) }); }
  });

  app.post('/api/conversations/:id/notes/reveal', async (req, res) => {
    const r = await pick(req, res); if (!r) return;
    if (!fs.existsSync(r.it.path)) return missing(res);
    res.json(revealNote(r.it.path));
  });

  // 移除：記下時間，之後對話再讀／寫到這個檔就會回來
  app.post('/api/conversations/:id/notes/hide', async (req, res) => {
    const r = await pick(req, res); if (!r) return;
    await patch(r.c.id, (n) => { n.hidden[r.it.key] = Date.now(); });
    res.json({ ok: true });
  });

  // 視覺化 html：背景 job（拋棄式 claude -p），不注入對話
  app.post('/api/conversations/:id/notes/visualize', async (req, res) => {
    const se = await settings.get();
    if (!pickRunner('visualize', se)) return res.json(bgUnsupported()); // 先於其他檢查（#116）
    const r = await pick(req, res); if (!r) return;
    if (r.it.ext !== 'md') return res.json({ ok: false, error: '只能視覺化 .md' });
    if (!fs.existsSync(r.it.path)) return missing(res);
    res.json(startBgJob(jobs, 'visualize', se, { kind: 'visualize', label: `視覺化：${r.it.name}`, key: 'visualize:' + r.it.key },
      ({ signal, progress }) => visualizeNote(r.it.path, { signal, progress })));
  });

  app.post('/api/conversations/:id/notes/rename', async (req, res) => {
    const r = await pick(req, res); if (!r) return;
    let done;
    try { done = await renameNote(r.it.path, req.body?.name); } catch (e) { return res.json({ ok: false, error: String(e.message || e) }); }
    await patch(r.c.id, (n) => { for (const [src, dst] of done) n.renamed[keyOf(src)] = dst; });
    res.json({ ok: true, files: done.map(([, dst]) => dst) });
  });
}

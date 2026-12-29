// 知識庫：清單、讀寫（存檔前備份、限根目錄）、相關、INDEX、新筆記、開檔位置。
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as kb from '../../../v2/core/knowledge.js';
import { explorer } from '../../../v2/core/reveal.js';
import { safePath } from '../../../v2/core/paths.js';
import * as agents from '../../../v2/core/agents/index.js';
import { sanitizeTitle } from '../../../v2/core/claude.js';
import { runBackground, startBgJob } from '../../../v2/core/bgjobs.js';
import { state, settings } from '../../../v2/core/settings.js';

const NOTES_DIR = agents.get('claude').home.notes; // 知識庫的「筆記」在 claude 的家（#89）

export default function mount(app, { broadcast, jobs }) {
  const changed = () => broadcast({ t: 'changed', what: 'knowledge' });

  app.get('/api/knowledge', async (req, res) => {
    const kinds = String(req.query.kinds || '').split(',').filter((k) => kb.KINDS[k]);
    const items = await kb.list(kinds.length ? kinds : undefined);
    const studied = new Set((await state.get()).kbStudied);
    res.json({
      ok: true, kinds: kb.KINDS,
      items: items.map((it) => ({ ...it, studied: studied.has(it.file) })),
      dups: kb.duplicates(items.filter((it) => it.kind === 'tech')),
    });
  });

  app.get('/api/knowledge/file', async (req, res) => {
    res.json({ ok: true, content: await kb.read(String(req.query.path || '')) });
  });

  app.post('/api/knowledge/save', async (req, res) => {
    const p = await kb.save(String(req.body?.path || ''), String(req.body?.content ?? ''));
    changed(); res.json({ ok: true, path: p });
  });

  app.get('/api/knowledge/related', async (req, res) => {
    const items = await kb.list(['tech']);
    res.json({ ok: true, items: kb.related(items, String(req.query.text || ''), Number(req.query.limit) || 5, 1.2) });
  });

  app.post('/api/knowledge/reindex', async (req, res) => { res.json({ ok: true, count: await kb.rebuildIndex() }); });

  app.post('/api/knowledge/enrich', async (req, res) => {
    res.json(startBgJob(jobs, 'enrich', await settings.get(), { kind: 'enrich', label: '補技術筆記關鍵字', key: 'enrich' }, ({ signal, progress }) =>
      kb.enrich({ signal, progress, run: async (prompt) => (await runBackground('enrich', { prompt, signal })).text }).then((r) => { changed(); return r; })));
  });

  app.post('/api/knowledge/new-note', async (req, res) => {
    const title = sanitizeTitle(req.body?.title, 60);
    if (!title) return res.json({ ok: false, error: '請輸入標題' });
    await fsp.mkdir(NOTES_DIR, { recursive: true });
    let p = path.join(NOTES_DIR, `${title}.md`);
    for (let i = 2; await fsp.access(p).then(() => true, () => false); i++) p = path.join(NOTES_DIR, `${title}-${i}.md`);
    await fsp.writeFile(p, `# ${title}\n\n`, 'utf8');
    changed(); res.json({ ok: true, path: p });
  });

  app.post('/api/knowledge/studied', async (req, res) => {
    const f = String(req.body?.path || '');
    await state.update((s) => { if (!s.kbStudied.includes(f)) s.kbStudied.push(f); });
    res.json({ ok: true });
  });

  // 在檔案總管中選取該檔（路徑已驗證在知識庫根內且不含引號，才用 verbatim 拼參數）
  app.post('/api/knowledge/reveal', async (req, res) => {
    const p = safePath(String(req.body?.path || ''), kb.ROOTS);
    if (!p || p.includes('"')) return res.json({ ok: false, error: '路徑不在知識庫範圍內' });
    res.json(explorer(p, { select: true }));
  });
}

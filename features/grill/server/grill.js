// 一次問完（grill 插件）。兩種用法：
// 1. 面板版（/api/grill/runs…）：像「需求 → Spec」，伺服器每輪跑 claude -p 出題，全程在面板，紀錄可讀、可移除。進度用 WS { t:'grill-run', ev }。
// 2. 對話版（/api/grill、done、dismiss）：對話裡的 claude 照 skill grill-board 把題目寫到 CC_WB_ASK，App 開面板作答後送回該終端。
import fs from 'node:fs';
import path from 'node:path';
import * as grill from '../../../v2/core/grill.js';
import { createGrill, httpError } from '../../../v2/core/grill-run.js';
import { createStore } from '../../../v2/core/spec/store.js';
import { runBackground, assertBgRunner, bgUnsupported, noteResult } from '../../../v2/core/bgjobs.js';
import { openNote, revealNote } from '../../../v2/core/notes.js';
import { DATA_DIR } from '../../../v2/core/paths.js';
import { normalizeBrief } from '../../../v2/core/brief.js';
import * as recent from '../../../v2/core/spec/recent.js';

export const GRILL_DIR = path.join(DATA_DIR, 'grill');

export default function mount(app, { terms, broadcast }) {
  const live = (id) => { const t = terms.get(String(id || '')); return t && t.alive ? t : null; };

  // ── 面板版 ──
  const store = createStore(GRILL_DIR);
  const engine = createGrill({ store, runClaude: (o) => runBackground('grill', o), emit: (ev) => broadcast({ t: 'grill-run', ev }) });
  engine.recover();
  const wrap = (fn) => async (req, res) => {
    try { res.json({ ok: true, ...(await fn(req)) }); }
    catch (e) { if (e.unsupported) return res.json(bgUnsupported()); res.status(e.status || 500).json({ ok: false, error: String(e.message || e) }); }
  };
  const summary = (r) => ({ id: r.id, createdAt: r.createdAt, updatedAt: r.updatedAt, status: r.status, topic: r.topic, project: r.project, rounds: r.rounds.length });
  const projectDir = (d) => {
    d = String(d || '').trim().replace(/^"(.*)"$/, '$1');
    if (!d) return '';
    if (!path.isAbsolute(d)) throw httpError(400, '專案請給完整路徑，或留空');
    let real; try { real = fs.realpathSync(d); } catch { throw httpError(400, '找不到這個資料夾'); }
    if (!fs.statSync(real).isDirectory()) throw httpError(400, '這不是資料夾');
    return real;
  };

  app.get('/api/grill/runs', wrap(() => ({ runs: store.listRuns().map(summary), prefs: store.prefs(), dir: path.join(GRILL_DIR, 'runs') })));
  app.post('/api/grill/runs', wrap(async (req) => {
    const bg = await assertBgRunner('grill'); // 沒有 runner 做得到 → { ok:false, unsupported:true }，不建紀錄；有退路時回應帶 note
    const b = req.body || {};
    const topic = String(b.topic || '').trim();
    if (!topic) throw httpError(400, '請先輸入要被問的主題');
    if (topic.length > 20000) throw httpError(400, '主題太長（上限 2 萬字）');
    // 從需求簡報帶來的 brief（T-007 R8）：先驗證，無效就 400、不建紀錄；topic 仍然必填
    let brief = null;
    if (b.brief !== undefined && b.brief !== null) { try { brief = normalizeBrief(b.brief); } catch (e) { throw httpError(400, String(e.message || e)); } }
    const project = projectDir(b.project);
    const model = /^[\w.[\]-]{1,60}$/.test(String(b.model || '')) ? String(b.model) : 'default';
    const p = store.prefs();
    const prefs = store.setPrefs({ model, ...(project ? recent.touch(p, project) : { recentProjects: p.recentProjects || [] }) });
    return noteResult({ run: engine.start({ topic, project, model, brief }), prefs }, bg.note);
  }));
  // 最近專案 chip 的右鍵選單（T-008，規則同需求規格）：只改需求問答自己的 prefs
  app.post('/api/grill/prefs/recent', wrap((req) => ({ prefs: store.setPrefs(recent.act(store.prefs(), req.body || {})) })));
  app.get('/api/grill/runs/:id', wrap((req) => { const run = store.loadRun(req.params.id); if (!run) throw httpError(404, '找不到這筆紀錄'); return { run }; }));
  app.post('/api/grill/runs/:id/:action', wrap(async (req) => {
    const { id, action } = req.params, b = req.body || {};
    if (['answer', 'more', 'finish', 'retry'].includes(action)) await assertBgRunner('grill'); // 這四個會跑下一輪
    if (action === 'answer') return { run: engine.answer(id, b.answers) };
    if (action === 'more') return { run: engine.more(id, b.note) };
    if (action === 'finish') return { run: engine.finish(id) };
    if (action === 'retry') return { run: engine.retry(id) };
    if (action === 'cancel') return { run: engine.cancel(id) };
    if (action === 'remove') { engine.remove(id); return {}; }
    if (action === 'open' || action === 'reveal') {
      if (!store.loadRun(id)) throw httpError(404, '找不到這筆紀錄');
      const f = engine.mdFile({ id });
      if (!fs.existsSync(f)) throw httpError(404, '找不到紀錄檔');
      await (action === 'reveal' ? revealNote(f) : openNote(f));
      return {};
    }
    throw httpError(404, '沒有這個動作');
  }));

  // ── 對話版 ──
  app.get('/api/grill', async (req, res) => {
    const list = await Promise.all(terms.list().filter((t) => t.alive).map((t) => grill.read(t.id)));
    res.json({ ok: true, items: list.filter(Boolean) });
  });

  app.post('/api/grill/done', async (req, res) => {
    const t = live(req.body?.termId);
    if (!t) return res.json({ ok: false, error: '這個對話的終端已關閉' });
    const answers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {};
    try { const r = await grill.finish(t.id, answers, { cwd: t.cwd }); broadcast({ t: 'grill' }); res.json({ ok: true, ...r }); }
    catch (e) { res.json({ ok: false, error: String(e.message || e) }); }
  });

  app.post('/api/grill/dismiss', async (req, res) => {
    await grill.dismiss(req.body?.termId).catch(() => {});
    broadcast({ t: 'grill' }); res.json({ ok: true });
  });
}

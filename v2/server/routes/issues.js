// 待辦（各工作目錄的 ISSUES.md）：列出、改狀態、用預設程式開檔。
// 只認「已知的專案目錄」（對話的 cwd、常用目錄、開著的終端），而且只改既有的 ISSUES.md，不替使用者建檔。
import fs from 'node:fs';
import path from 'node:path';
import * as issues from '../../core/issues.js';
import { explorer } from '../../core/reveal.js';
import { settings, state } from '../../core/settings.js';
import { registry, agentGate } from '../../core/plugins.js';
import { agentOf } from '../../core/agents/gate.js';
import { projectName, folderOf, safePath, DATA_DIR } from '../../core/paths.js';
import * as triage from '../../core/triage.js';
import { startBgJob } from '../../core/bgjobs.js';
import { compareLast } from '../../web/js/triage-map.js';

const SPEC_DIR = path.join(DATA_DIR, 'spec'); // 與 routes/spec.js 同一處

// 已知專案目錄（小寫路徑 → 原路徑）；routes/git.js 也用這份當白名單
export function knownDirsOf({ convs, terms }) {
  const knownDirs = async () => {
    const [list, st] = await Promise.all([convs(), state.get()]);
    const map = new Map();
    const add = (d) => { if (d && typeof d === 'string') map.set(path.resolve(d).toLowerCase(), path.resolve(d)); };
    for (const c of list) add(c.projectCwd);
    st.favCwds.forEach(add);
    for (const t of terms.list()) add(t.cwd);
    // 需求 → Spec 跑過的目標專案（ticket 會寫進那裡的 ISSUES.md，還沒開過對話也要看得到）；釘選的專案（T-008）也算
    try { const p = JSON.parse(fs.readFileSync(path.join(SPEC_DIR, 'prefs.json'), 'utf8')); [...(p.recentProjects || []), ...(p.pinnedProjects || [])].forEach(add); } catch { /* 沒用過 */ }
    return map;
  };
  const resolveDir = async (d) => (typeof d === 'string' && d ? (await knownDirs()).get(path.resolve(d).toLowerCase()) || null : null);
  return { knownDirs, resolveDir };
}

export default function mount(app, ctx) {
  const { broadcast } = ctx;
  const { knownDirs, resolveDir } = knownDirsOf(ctx);
  const pub = (r) => r && { ...r, project: projectName(r.dir), folder: folderOf(r.dir) };
  // 屬於「接續與待辦」插件：關閉時清單回空、寫入類拒絕
  const on = async () => registry.switch(await settings.get(), 'handoff'); // 只看開關（B9）：handoff 不是 explicit 包，與舊的 isOn 相同
  const OFF = { ok: false, error: '「接續與待辦」插件未啟用（設定 → 插件）' };
  // 「接續與待辦」標成 claude 專屬（#86）：manifest 沒有 api 範圍（關閉時的回應在上面自己處理），agent 也在這裡判。
  // 前端 loadIssues 帶目前分頁的 agent：codex 分頁收到 unsupported 就當成沒有待辦（與插件關閉同效果，store.js）；沒帶 header 照常
  // claude 沒啟用時沒帶 header 也一樣 unsupported（D20）
  const agentNo = async (req) => agentGate('handoff', agentOf(req), await settings.get());

  app.get('/api/issues', async (req, res) => {
    if (!(await on())) return res.json({ ok: true, dirs: [], off: true });
    const no = await agentNo(req); if (no) return res.json(no);
    const dirs = [...(await knownDirs()).values()];
    const out = (await Promise.all(dirs.map((d) => issues.readDir(d).catch(() => null)))).filter(Boolean).map(pub);
    // 帶 spec 的 ticket：附上 AC 進度（spec 追溯表的標記數 vs git log 裡出現過的）；不改快取裡的 items
    for (const d of out) {
      if (!d.items.some((it) => it.spec)) continue;
      d.items = await Promise.all(d.items.map(async (it) => (it.spec ? { ...it, ac: await issues.acProgress(d.dir, it).catch(() => null) } : it)));
    }
    res.json({ ok: true, dirs: out });
  });

  app.post('/api/issues/status', async (req, res) => {
    if (!(await on())) return res.json(OFF);
    const no = await agentNo(req); if (no) return res.json(no);
    const dir = await resolveDir(req.body?.dir);
    if (!dir) return res.json({ ok: false, error: '不是已知的專案目錄' });
    if (!safePath(path.join(dir, issues.ISSUES_FILE), [dir])) return res.json({ ok: false, error: '路徑不合法' });
    const r = await issues.setStatus(dir, req.body?.id, String(req.body?.status || ''));
    broadcast({ t: 'changed', what: 'issues' });
    res.json({ ok: true, data: pub(r) });
  });

  app.post('/api/issues/open', async (req, res) => {
    if (!(await on())) return res.json(OFF);
    const no = await agentNo(req); if (no) return res.json(no);
    const dir = await resolveDir(req.body?.dir);
    const file = dir && safePath(path.join(dir, issues.ISSUES_FILE), [dir]);
    if (!file || !(await issues.readDir(dir))) return res.json({ ok: false, error: '找不到 ISSUES.md' });
    res.json(explorer(file));
  });

  // ===== 盤點（T-031 R1／R11）：/api/issues/triage*，與上面共用 on()／agentNo()／白名單 =====
  // 目錄：先 resolveDir；認不得再用 triageKey 比對白名單每一項（只用在盤點路由，resolveDir 本身不改，B9）
  const triageDir = async (d) => {
    const r = await resolveDir(d); if (r) return r;
    if (typeof d !== 'string' || !d) return null;
    const k = triage.triageKey(d);
    for (const v of (await knownDirs()).values()) if (triage.triageKey(v) === k) return v;
    return null;
  };
  const NODIR = { ok: false, error: '不是已知的專案目錄' };
  // 共用前置：插件開關 → agent → 目錄；過不了回 { no: 回應 }
  const gate = async (req, d) => {
    if (!(await on())) return { no: OFF };
    const no = await agentNo(req); if (no) return { no };
    const dir = await triageDir(d);
    return dir ? { dir } : { no: NODIR };
  };
  const runs = new Map(); // job key → { id, file, fileP }；只認 jobs 裡仍 running 的那筆
  const runningOf = (key) => { const r = runs.get(key); const j = r && ctx.jobs.get(r.id); return j && j.status === 'running' ? r : null; };
  const reply = async (res, r) => { const file = await r.fileP; const j = ctx.jobs.get(r.id); return file ? res.json({ ok: true, jobId: r.id, file }) : res.json({ ok: false, jobId: r.id, error: (j && j.error) || '盤點沒有產生結果檔' }); };
  // 開新一輪（file 省略）或重試 AI（帶 file）；同 key 有 running 的就接上那一筆
  const startTriage = async (res, dir, file) => {
    const key = triage.triageJobKey(dir);
    const cur = runningOf(key); if (cur) return reply(res, cur);
    const ent = { id: null, file: null, fileP: null };
    let done; ent.fileP = new Promise((r) => { done = r; });
    const r = startBgJob(ctx.jobs, 'triage', await settings.get(), { kind: 'triage', label: `工作台盤點：${projectName(dir)}`, key }, async ({ signal }) => {
      try {
        return await triage.runTriage(dir, { convs: ctx.convs, terms: ctx.terms, signal, file, onFile: (f) => { ent.file = f; done(f); } });
      } finally { done(ent.file); }
    });
    if (!r.ok) { done(null); return res.json(r); }
    ent.id = r.job.id; runs.set(key, ent);
    return reply(res, ent);
  };

  app.get('/api/issues/triage', async (req, res) => {
    const g = await gate(req, req.query?.dir); if (g.no) return res.json(g.no);
    const run = runningOf(triage.triageJobKey(g.dir));
    const job = run ? { id: run.id, file: await run.fileP } : null;
    const { file, result } = await triage.readLatest(g.dir);
    if (!file) return res.json({ ok: true, file: null, result: null, compare: null, job });
    // pending 而同目錄沒有 running 的 job（例如伺服器中途重啟）＝AI 中斷；只改回傳、不改檔（R11）
    const { ai } = result;
    const out = ai?.status === 'pending' && !run ? { ...result, ai: { ...ai, status: 'failed', error: 'AI 中斷' } } : result;
    const compare = compareLast(await triage.readPrev(g.dir, file, triage.KEEP_RESULTS - 1), out);
    res.json({ ok: true, file, result: out, compare, job });
  });

  app.post('/api/issues/triage', async (req, res) => {
    const g = await gate(req, req.body?.dir); if (g.no) return res.json(g.no);
    return startTriage(res, g.dir);
  });

  app.post('/api/issues/triage/retry', async (req, res) => {
    const g = await gate(req, req.body?.dir); if (g.no) return res.json(g.no);
    // 1. 檔名先驗（命名規則＋basename）才拼路徑，且要在該目錄的盤點子目錄裡、檔案存在
    const file = req.body?.file;
    const sub = path.join(DATA_DIR, 'triage', folderOf(triage.triageKey(g.dir)));
    const p = triage.isResultName(file) && safePath(path.join(sub, file), [sub]);
    if (!p || !fs.existsSync(p)) return res.status(400).json({ ok: false, error: '不是這個目錄的盤點結果檔' });
    // 2. 有 running 的就接上（不論新一輪或重試）；3. 其餘開重試 job
    return startTriage(res, g.dir, file);
  });
}

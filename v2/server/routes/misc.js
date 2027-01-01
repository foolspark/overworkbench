// 設定／狀態、專案、動作、工作、模型、選目錄、外部終端、帳號、關於。
import { execFile } from 'node:child_process';
import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { settings, state, normalizeAction, applySettingsPatch, mergePinsByAgent } from '../../core/settings.js';
import { allActions } from '../../core/actions.js';
import { agentOf, featureGate, isEnabled, needsEnabled } from '../../core/agents/gate.js';
import { registry } from '../../core/plugins.js';
import { fetchModels } from '../../core/claude.js';
import { abortOnClose } from '../../core/cliquery.js';
import * as agents from '../../core/agents/index.js';
import { pickAgent, resumeAgent, launchable } from '../../core/agents/launchable.js';
import { authEnv, methodNeedsSecret, EXTERNAL_BLOCKED_TEXT } from '../../core/agents/auth.js';
import { openTerminal } from '../../core/reveal.js';
import { ensureShellPath } from '../../core/shellpath.js';
import { makeVibe } from '../../core/vibe.js';
import { generateAiTheme } from '../../core/aitheme.js';
import { startBgJob, pickRunner, bgUnsupported, noteResult } from '../../core/bgjobs.js';
import { projectName, PASTE_IMG_DIR, UPLOAD_DIR } from '../../core/paths.js';
import { saveUpload } from '../../core/upload.js';
import { enabled as remoteEnabled } from '../../core/remote.js';
import { enabled as quotaEnabled } from '../../core/quota.js';
import { packThemes } from '../../core/packs.js';
import { THEMES, THEME_VARS, KIND_NAME, MAX_CUSTOM } from '../../core/themes.js';
import { donateList, donateUrl } from '../../core/donate.js';
import { openNote } from '../../core/notes.js';
import { flushWithTimeout } from '../../core/usage.js';

// 即時狀態要使用者明確打開的設定鍵（adapter.live.setting，例：codex 的 codexLive）；改到它們要重算監看
const LIVE_SETTINGS = agents.list().map((a) => a.live?.setting).filter(Boolean);

export default function mount(app, { jobs, convs, pickDir, appRoot, terms, ptyInfo, isRemote, remote, updateSchedule, quota, storeWatch, convChanged, usage }) {
  const themes = { list: THEMES.map(({ key, name, kind, c }) => ({ key, name, kind, c })), vars: THEME_VARS, kinds: KIND_NAME, maxCustom: MAX_CUSTOM };
  // themes.packs：開著的使用者包帶的配色（T-011；跟著包的開關，不跟「配色模板」插件）
  app.get('/api/settings', async (req, res) => { const se = await settings.get(); res.json({ ok: true, settings: se, state: await state.get(), themes: { ...themes, packs: packThemes(se) }, platform: process.platform }); }); // platform：檔案所在那台機器（前端可能是手機）
  app.post('/api/settings', async (req, res) => {
    let patch = req.body && typeof req.body === 'object' ? req.body : {};
    // 遠端裝置（即使已配對）不能開關「遠端存取」：這道門只能在這台電腦上動
    if (isRemote(req) && 'plugins' in patch && remoteEnabled({ plugins: patch.plugins }) !== remoteEnabled(await settings.get()))
      return res.status(403).json({ ok: false, error: '遠端存取的開關只能在這台電腦上操作' });
    if (isRemote(req) && 'plugins' in patch && quotaEnabled({ plugins: patch.plugins }) !== quotaEnabled(await settings.get()))
      return res.status(403).json({ ok: false, error: '用量額度的開關只能在這台電腦上操作' });
    // agent 的指令路徑（agents[id].bin）會被拿去 spawn：只能在這台電腦上設定（#79）
    if (isRemote(req) && patch.agents && typeof patch.agents === 'object' && Object.values(patch.agents).some((a) => a && typeof a === 'object' && 'bin' in a))
      return res.status(403).json({ ok: false, error: 'agent 的指令路徑只能在這台電腦上設定' });
    // 即時狀態要明確打開的開關（adapter.live.setting，例：codex 的 codexLive）會讓工作台去連這台電腦的 daemon（originator 副作用，docs/AI/livestatus.md）：跟用量額度一樣只能在這台電腦上動
    if (isRemote(req) && LIVE_SETTINGS.some((k) => k in patch))
      return res.status(403).json({ ok: false, error: '即時狀態的開關只能在這台電腦上操作' });
    // 登入方式（authMethod，T-002 R17、AC13.6）會決定子行程帶哪一把金鑰：同 bin，只能在這台電腦上改（含「不指定」＝null）
    if (isRemote(req) && patch.agents && typeof patch.agents === 'object' && Object.values(patch.agents).some((a) => a && typeof a === 'object' && 'authMethod' in a))
      return res.status(403).json({ ok: false, error: '登入方式只能在這台電腦上設定' });
    // 核心級（tier=core，T-038 O-15）使用者不能關：plugins 裡的核心鍵剔除不寫入，其餘照常（上面遠端 403 的判斷用的是原 patch）
    if (patch.plugins && typeof patch.plugins === 'object' && Object.keys(patch.plugins).some((k) => registry.get(k)?.tier === 'core'))
      patch = { ...patch, plugins: Object.fromEntries(Object.entries(patch.plugins).filter(([k]) => registry.get(k)?.tier !== 'core')) };
    // agents 逐 id 逐欄位合併，其他鍵照舊整個換掉。啟用規則的不變式（R13、D18：不關掉最後一個、關掉預設 agent 時移到下一個）在 settleAgentSwitch：拒絕就不存檔
    let refused = null;
    const s = await settings.update((d) => { const before = structuredClone(d); applySettingsPatch(d, patch); if ((refused = agents.settleAgentSwitch(before, d))) throw new Error(refused); })
      .catch((e) => { if (refused) return null; throw e; });
    if (!s) return res.json({ ok: false, error: refused });
    if (('plugins' in patch || 'agents' in patch) && !registry.active(s, 'quota')) quota?.reset(); // 用量額度關掉或 claude 關掉（manifest agents:[claude]，R13）＝記憶體裡的 token 與資料一起丟掉
    if ('plugins' in patch) remote.sync(); // 這條路也改得到「遠端存取」的開關：照新設定開或關（已經一致就不動作）
    // 啟用／停用 agent：存檔監看與對話清單照新設定（#83；沒啟用的不掃描、不監看）。插件開關也會改 claude 的家裡要不要監看 handoff／tech-kb（R13）
    if ('agents' in patch && storeWatch) { await storeWatch.sync(); convChanged?.(); }
    else if (LIVE_SETTINGS.some((k) => k in patch) && storeWatch) await storeWatch.sync(); // 即時狀態的開關（codexLive）：立即開／關監看（關＝斷線、推 live:null）
    if ('plugins' in patch && !('agents' in patch) && storeWatch) await storeWatch.syncHome();
    updateSchedule?.sync(s.updateCheck);
    res.json({ ok: true, settings: s });
  });
  // state 只開放前端該動的欄位
  const STATE_KEYS = ['favCwds', 'openTabs', 'collapsed', 'pinsByAgent', 'softkeyOrder', 'softkeyHidden', 'pinnedProjects', 'pinnedConvs', 'layout', 'updateDismissed'];
  app.post('/api/state', async (req, res) => {
    const patch = req.body || {};
    const s = await state.update((d) => { for (const k of STATE_KEYS) if (k in patch) d[k] = k === 'pinsByAgent' ? mergePinsByAgent(d.pinsByAgent, patch[k]) : patch[k]; }); // pinsByAgent 只換送來的那幾個 agent
    res.json({ ok: true, state: s });
  });

  // 開新對話的目錄來源：近期對話的工作目錄＋常用
  app.get('/api/projects', async (req, res) => {
    const [list, st] = await Promise.all([convs(), state.get()]);
    const map = new Map();
    for (const c of list) {
      const cwd = c.projectCwd; if (!cwd || c.state !== 'recent') continue;
      const p = map.get(cwd.toLowerCase()) || { cwd, name: projectName(cwd), count: 0, lastActive: 0 };
      p.count++; p.lastActive = Math.max(p.lastActive, c.activeAt ?? c.mtimeMs); map.set(cwd.toLowerCase(), p);
    }
    for (const f of st.favCwds) if (!map.has(f.toLowerCase())) map.set(f.toLowerCase(), { cwd: f, name: projectName(f), count: 0, lastActive: 0 });
    const favs = new Set(st.favCwds.map((x) => x.toLowerCase()));
    const out = [...map.values()].map((p) => ({ ...p, fav: favs.has(p.cwd.toLowerCase()), exists: fs.existsSync(p.cwd) }))
      .sort((a, b) => (b.fav - a.fav) || (b.lastActive - a.lastActive));
    res.json({ ok: true, projects: out, lastCwd: st.lastCwd });
  });
  app.post('/api/projects/fav', async (req, res) => {
    const cwd = String(req.body?.cwd || '').trim(); const on = !!req.body?.fav;
    if (!cwd) return res.json({ ok: false });
    await state.update((s) => { s.favCwds = s.favCwds.filter((x) => x.toLowerCase() !== cwd.toLowerCase()); if (on) s.favCwds.push(cwd); });
    res.json({ ok: true });
  });
  app.get('/api/pick-dir', async (req, res) => {
    if (typeof pickDir !== 'function') return res.json({ ok: false, available: false });
    res.json({ ok: true, available: true, dir: await pickDir(String(req.query.current || '') || undefined) });
  });

  app.get('/api/actions', async (req, res) => res.json({ ok: true, ...(await allActions(agentOf(req))) }));
  app.post('/api/actions/save', async (req, res) => {
    const a = normalizeAction(req.body);
    if (!a) return res.json({ ok: false, error: '名稱與內容都必填' });
    await state.update((s) => { const i = s.actions.findIndex((x) => x.id === a.id); if (i >= 0) s.actions[i] = a; else s.actions.push(a); });
    res.json({ ok: true, action: a });
  });
  app.post('/api/actions/delete', async (req, res) => {
    const id = String(req.body?.id || '');
    await state.update((s) => { s.actions = s.actions.filter((x) => x.id !== id); for (const ag of Object.keys(s.pinsByAgent)) s.pinsByAgent[ag] = s.pinsByAgent[ag].filter((x) => x !== id); });
    res.json({ ok: true });
  });

  app.get('/api/jobs', (req, res) => res.json({ ok: true, jobs: jobs.list() }));
  app.post('/api/jobs/:id/cancel', (req, res) => res.json({ ok: jobs.cancel(req.params.id) }));

  // 與 CLI /model 同源；失敗時前端用內建後備
  // 會跑 claude 的查詢（這裡、/api/agents/:id/account、/api/plugins*）：瀏覽器先關掉請求就不再等，沒有別人在等時收掉子行程
  // claude 沒啟用＝不跑（R13）。只看 claude 是否啟用、不看 x-cc-agent：claude 開著時從 codex 分頁打開新對話框選 claude，照樣要拿得到模型清單
  app.get('/api/models', async (req, res) => {
    if (!isEnabled(await settings.get(), 'claude')) return res.json(needsEnabled('模型清單', ['claude']));
    const signal = abortOnClose(res);
    try { res.json({ ok: true, models: await fetchModels({ refresh: !!req.query.refresh, signal }) }); }
    catch (e) { if (!signal.aborted) res.json({ ok: false, error: String(e.message || e) }); }
  });

  // 不存紀錄；前端關掉視窗＝連線中斷＝殺子行程
  app.post('/api/vibe', async (req, res) => {
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const p = pickRunner('vibe', await settings.get()); if (!p) return res.json(bgUnsupported());
    const model = ['haiku', 'sonnet'].includes(req.body?.model) ? req.body.model : 'haiku';
    // text 照舊（給沒拿到結構化結果時用），另帶 brief（升級成需求問答／需求規格時帶過去；沒有＝null）
    try { const { text, brief } = await makeVibe(req.body?.text, { model, signal: ac.signal }); res.json(noteResult({ ok: true, text, brief }, p.note)); }
    catch (e) { if (!ac.signal.aborted) res.json({ ok: false, error: String(e.message || e) }); }
  });

  // AI 配色走背景 job，關掉設定視窗也會完成並存成自訂模板
  app.post('/api/themes/ai', async (req, res) => {
    const se = await settings.get();
    if (!pickRunner('aitheme', se)) return res.json(bgUnsupported()); // 先於其他檢查（#116）
    const keyword = String(req.body?.keyword || '').trim().slice(0, 80);
    if (!keyword) return res.json({ ok: false, error: '請輸入風格關鍵詞' });
    if (se.customThemes.length >= MAX_CUSTOM) return res.json({ ok: false, error: `自訂模板已達上限 ${MAX_CUSTOM} 個` });
    const apply = req.body?.apply !== false;
    res.json(startBgJob(jobs, 'aitheme', se, { kind: 'aitheme', label: `AI 配色：${keyword}`, key: 'aitheme' }, async ({ signal, progress }) => {
      const t = await generateAiTheme(keyword, { signal, progress });
      const id = 'custom-' + Date.now().toString(36);
      const s = await settings.update((d) => {
        if (d.customThemes.length >= MAX_CUSTOM) throw new Error(`自訂模板已達上限 ${MAX_CUSTOM} 個`);
        let name = t.name; while (d.customThemes.some((x) => x.name === name)) name += '（AI）';
        d.customThemes.push({ id, name, base: t.base, c: t.c });
        if (apply) d.theme = id;
      });
      const saved = s.customThemes.find((x) => x.id === id);
      return { id, name: saved?.name || t.name, applied: apply, mood: t.mood, sources: t.sources, fixed: t.fixed, missing: t.missing, warnings: t.warnings };
    }));
  });

  // 無 PTY 時退回外部終端：要跑什麼由 adapter 的 launch({ target: 'external' }) 決定
  app.post('/api/external', async (req, res) => {
    const b = req.body || {};
    await ensureShellPath(); // launch() 是同步的（找指令不等 PATH）：與 WS start 一樣先等 PATH 補好（#97）
    const se = await settings.get();
    // 開哪個 agent 與能不能開，與 PTY 的路徑同一套（#81）：resume＝那筆對話的 agent；新對話＝選的 agent 或 defaultAgent。
    // 偵測不過（找不到指令、版本太舊）就不開，也不改開 claude；claude 沒有 requires，不多跑任何東西
    // 登入方式（T-002 R17）：選定 token／key＝不開（金鑰帶不進外部終端，又不能上命令列）；選定 account＝指令前面清掉憑證變數；未指定＝照舊
    const how = async (id) => {
      const L = await launchable(id, se); if (L.unavailable) return { error: L.unavailable };
      // 選定的那段要帶金鑰：不讀憑證庫就擋（反正帶不進去）
      if (methodNeedsSecret(se, L.agent)) return { error: EXTERNAL_BLOCKED_TEXT };
      const plan = await authEnv(L.agent, se, { store: settings });
      if (plan.error) return { error: plan.error };
      return { agent: agents.get(L.agent), extra: L.bin ? { bin: L.bin } : {}, term: plan.unset.length ? { unset: plan.unset } : undefined };
    };
    if (b.sessionId) {
      const c = (await convs()).find((x) => x.id === b.sessionId);
      if (!c) return res.json({ ok: false, error: '找不到該對話' });
      let id; try { id = resumeAgent(c, se); } catch (e) { return res.json({ ok: false, unavailable: true, error: e.message }); } // 那筆對話的 agent（缺＝LEGACY_AGENT）沒啟用：不開（R13）
      const r = await how(id);
      if (r.error) return res.json({ ok: false, unavailable: true, error: r.error });
      return res.json({ ok: await openTerminal(c.projectCwd, () => r.agent.launch({ mode: 'resume', sessionId: c.id, cwd: c.projectCwd, target: 'external', ...r.extra }), r.term) });
    }
    let r; try { r = await how(pickAgent(b.agent, se)); } catch (e) { return res.json({ ok: false, unavailable: true, error: e.message }); }
    if (r.error) return res.json({ ok: false, unavailable: true, error: r.error });
    const cwd = b.cwd || undefined;
    res.json({ ok: await openTerminal(cwd, () => r.agent.launch({ mode: 'new', cwd, target: 'external', ...r.extra }), r.term) }); // macOS 回 Promise（Terminal.app，#122）
  });

  // 帳號（Claude 的帳號區）：routes/account.js（T-002 #121、T-036 S9 三家合一）

  const git = (args) => new Promise((resolve) => execFile('git', args, { cwd: appRoot, windowsHide: true, timeout: 30000 }, (e, out) => resolve(e ? null : String(out).trim())));
  // 健康與版本（T-035 R13）：頂層帶 pty／ptyMode／ptyReason，和 hello、/api/conversations 一致；仍要 token（照 /api 的閘門）
  const ptyFields = () => ({ pty: terms.available, ptyMode: ptyInfo.mode, ptyReason: ptyInfo.reason });
  const appVersion = async () => { try { return JSON.parse(await fsp.readFile(path.join(appRoot, 'package.json'), 'utf8')).version; } catch { return '?'; } };
  app.get('/api/health', (req, res) => res.json({ ok: true, ...ptyFields() }));
  app.get('/api/version', async (req, res) => res.json({ ok: true, version: await appVersion(), ...ptyFields() }));
  app.get('/api/about', async (req, res) => {
    let version = '?'; try { version = JSON.parse(await fsp.readFile(path.join(appRoot, 'package.json'), 'utf8')).version; } catch { /* */ }
    const [commit, date, branch] = await Promise.all([git(['rev-parse', '--short', 'HEAD']), git(['log', '-1', '--format=%cs']), git(['rev-parse', '--abbrev-ref', 'HEAD'])]);
    res.json({ ok: true, version, commit, date, branch, ...ptyFields(), appRoot, donate: donateList() });
  });
  // 贊助：只收 id，網址查白名單；開不了回 url 讓前端複製
  app.post('/api/donate/open', async (req, res) => {
    const url = donateUrl(String(req.body?.id || ''));
    if (!url) return res.json({ ok: false, error: '沒有這個贊助連結' });
    let opened = true; try { await openNote(url); } catch { opened = false; }
    res.json({ ok: true, opened, url });
  });
  // 貼上／拖入的圖片存成檔案，前端再把路徑貼進 claude（claude 會把圖片路徑認成附件）
  const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' };
  app.post('/api/paste-image', express.raw({ type: 'image/*', limit: '30mb' }), async (req, res) => {
    const ext = IMG_EXT[String(req.get('content-type') || '').split(';')[0].trim().toLowerCase()];
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) return res.json({ ok: false, error: '不支援的圖片格式' });
    await fsp.mkdir(PASTE_IMG_DIR, { recursive: true });
    const name = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const file = path.join(PASTE_IMG_DIR, name);
    await fsp.writeFile(file, req.body);
    res.json({ ok: true, path: file });
  });
  // 手機鍵列「上傳」的一般檔案（影片、PDF 等）：本體是原始位元組、檔名放 x-cc-name（encodeURIComponent），串流寫檔、上限 100MB
  app.post('/api/upload-file', async (req, res) => {
    let name = ''; try { name = decodeURIComponent(String(req.get('x-cc-name') || '')); } catch { /* 壞掉的編碼：用預設檔名 */ }
    const r = await saveUpload(req, { dir: UPLOAD_DIR, name, declared: req.get('content-length') });
    if (r.status === 413) res.set('Connection', 'close'); // 超過上限：回完就斷線，不把剩下的本體收完
    res.status(r.ok ? 200 : r.status).json(r.ok ? { ok: true, path: r.path } : { ok: false, error: r.error });
  });
  // 使用計數（T-034）：只記功能入口 id；遠端裝置一律 403
  const noRemote = (req, res) => (isRemote(req) ? (res.status(403).json({ ok: false, error: 'forbidden' }), true) : false);
  app.post('/api/usage', (req, res) => {
    if (noRemote(req, res)) return;
    const ids = req.body && req.body.ids;
    if (!Array.isArray(ids) || ids.length > 50 || ids.some((x) => typeof x !== 'string')) return res.status(400).json({ ok: false, error: 'bad ids' });
    usage.add(ids);
    res.status(204).end();
  });
  app.get('/api/usage', async (req, res) => {
    if (noRemote(req, res)) return;
    res.json(await usage.snapshot());
  });
  app.delete('/api/usage', async (req, res) => {
    if (noRemote(req, res)) return;
    try { await usage.clear(); } catch { return res.status(500).json({ error: '清除使用計數失敗' }); }
    res.status(204).end();
  });
  app.post('/api/shutdown', async (req, res) => { res.json({ ok: true }); await flushWithTimeout(usage, 2000); setTimeout(() => process.exit(0), 200); });
}


// 插件管理器：列出插件（App 端開關＋Claude 端安裝狀態）、開關、代跑 claude plugin 安裝／移除／更新。
import { settings } from '../../core/settings.js';
import * as plugins from '../../core/plugins.js';
import * as packs from '../../core/packs.js';
import { featureGate, isEnabled, declGate } from '../../core/agents/gate.js';
import { abortOnClose } from '../../core/cliquery.js';
import { PLUGIN_ID as REMOTE_ID } from '../../core/remote.js';
import { PLUGIN_ID as QUOTA_ID } from '../../core/quota.js';

// claude 沒啟用時每包 Claude 端的狀態（R13）：不跑 claude plugin list、不讀 ~/.claude 的 settings.json／skills/
const CLAUDE_OFF_STATUS = Object.freeze({ state: 'unsupported', unsupported: true });

export default function mount(app, { jobs, broadcast, isRemote, remote, quota, storeWatch }) {
  // claude plugin list 進行中就共用、瀏覽器關掉請求就不再等（core/cliquery.js）。設定在 list 回來之後才讀：
  // 共用的請求等待期間開關過的插件要照最新的開關回
  app.get('/api/plugins', async (req, res) => {
    const signal = abortOnClose(res);
    const st = isEnabled(await settings.get(), 'claude') ? await plugins.claudeStatus({ signal, fresh: !!req.query.fresh }) : null;
    if (signal.aborted) return;
    const se = await settings.get();
    res.json({ ok: true, base: se.pluginBase, marketplace: plugins.MARKETPLACE, root: plugins.MARKETPLACE_ROOT,
      list: plugins.registry.list().map((m) => ({ ...m, on: plugins.registry.active(se, m), claudeStatus: st ? st[m.id] || null : m.claude ? CLAUDE_OFF_STATUS : null })) });
  });

  // 前端開機時和 /api/agents 一起抓（D11）：只有 manifest 的 id、explicit、contributes、agents，不跑 claudeStatus（不呼叫 claude）
  app.get('/api/plugins/registry', (req, res) => res.json({ ok: true, list: plugins.registry.info() }));

  app.post('/api/plugins/toggle', async (req, res) => {
    const id = String(req.body?.id || '');
    const m = plugins.registry.get(id);
    if (!m) return res.json({ ok: false, error: '沒有這個插件' });
    // 遠端裝置（即使已配對）不能開關「遠端存取」：這道門只能在這台電腦上動
    if (id === REMOTE_ID && isRemote(req)) return res.status(403).json({ ok: false, error: '遠端存取的開關只能在這台電腦上操作' });
    // 「用量額度」的開關＝同意讀這台電腦的登入 token（macOS 可能跳 Keychain 視窗在這台電腦上）：同樣只能在這台電腦上動
    if (id === QUOTA_ID && isRemote(req)) return res.status(403).json({ ok: false, error: '用量額度的開關只能在這台電腦上操作' });
    // 核心級（tier=core，T-038 O-15）：使用者不能關；放在遠端 403 之後，原有的 403 照舊
    if (m.tier === 'core') return res.status(400).json({ error: 'core-locked' });
    const on = m.explicit ? req.body?.on === true : !!req.body?.on; // 必須明確打開的插件只認布林 true（"false" 這類字串不算開）
    // 宣告的 agent 一個都沒啟用（claude 關掉時的 claude 專屬插件，D20）：不讓打開——畫面上的開關是停用的，這裡只擋直接打 API 的（關掉照常可以）
    if (on) { const no = declGate(m, null, await settings.get(), m.name); if (no) return res.json(no); }
    // 使用者包（T-011 D16）：有 Claude 端的同步 claude plugin enable／disable，失敗就不改開關；關掉時選用中的包配色退回 dark（D13、AC7.4）
    if (m.user && m.pack?.claude) {
      const mkName = await packs.userMarketplaceName().catch(() => packs.USER_MARKETPLACE); // 舊機器登記的是 cc-workbench-user；查不到就用新名（失敗由下一步回報）
      const r = await plugins.pluginCli(['plugin', on ? 'enable' : 'disable', `${id}@${mkName}`, '--scope', 'user', '--json']);
      if (!r.ok) return res.json({ ok: false, error: `Claude 端${on ? '啟用' : '停用'}失敗：${r.msg}` });
    }
    const s = await settings.update((d) => { d.plugins = { ...d.plugins, [id]: on }; if (!on && m.user && m.pack.themes.some((t) => t.id === d.theme)) d.theme = 'dark'; });
    if (!plugins.registry.active(s, QUOTA_ID)) quota?.reset(); // 用量額度關掉＝記憶體裡的 token 與資料一起丟掉
    if (id === REMOTE_ID) remote.sync(); // 執行中開關立即生效（AC9.1）：不等 tailscale，狀態變了另外推 changed/remote
    storeWatch?.syncHome(); // handoff／knowledge 的開關決定要不要監看 claude 的家裡那兩個資料夾（R13；其他插件 sync 是空操作）
    broadcast({ t: 'changed', what: 'plugins' });
    res.json({ ok: true, settings: s });
  });

  // ── 使用者插件包（T-011 B 段）：預覽 → 確認才安裝；安裝、更新、移除只能在這台電腦上（D6：會在主機執行第三方 hook）──
  const localOnly = (req, res) => {
    if (!isRemote(req)) return true;
    res.status(403).json({ ok: false, error: '使用者插件包的安裝、更新、移除只能在這台電腦上操作' });
    return false;
  };
  const packJob = (label, fn) => jobs.start({ kind: 'plugin', label, key: 'plugin-claude' }, async ({ progress }) => {
    const r = await fn(progress);
    storeWatch?.syncHome();
    broadcast({ t: 'changed', what: 'plugins' }); // 前端重抓 registry、動作、配色
    return r;
  });
  app.post('/api/plugins/packs/preview', async (req, res) => {
    if (!localOnly(req, res)) return;
    const source = String(req.body?.source || '').trim(), branch = String(req.body?.branch || '').trim();
    // https 網址、或填了 branch／tag、或勾了 git：從 Git 下載（長任務：clone 要數秒到數十秒），其他＝本機資料夾直接驗證
    if (/^https:\/\//i.test(source) || branch || req.body?.git === true) {
      const bad = packs.gitSourceError(source); if (bad) return res.json({ ok: false, error: bad });
      return res.json({ ok: true, job: jobs.start({ kind: 'plugin', label: '下載使用者插件包（預覽）', key: 'plugin-pack-preview' }, ({ progress }) => packs.previewGit(source, { branch, progress })) });
    }
    try { res.json({ ok: true, ...(await packs.previewPack(source)) }); } catch (e) { res.json({ ok: false, error: e.message }); }
  });
  app.post('/api/plugins/packs/cancel', (req, res) => {
    if (!localOnly(req, res)) return;
    res.json({ ok: true, dropped: packs.cancelPreview(req.body?.previewId) });
  });
  app.post('/api/plugins/packs/install', (req, res) => {
    if (!localOnly(req, res)) return;
    const id = String(req.body?.previewId || '');
    if (!packs.hasPreview(id)) return res.json({ ok: false, error: '預覽已過期或已取消，請重新預覽' });
    res.json({ ok: true, job: packJob('安裝使用者插件包', (progress) => packs.confirmInstall(id, { progress })) });
  });
  app.post('/api/plugins/packs/update', async (req, res) => {
    if (!localOnly(req, res)) return;
    const id = String(req.body?.id || '');
    const m = plugins.registry.get(id);
    if (!m?.user) return res.json({ ok: false, error: '沒有這個使用者包' });
    if (m.source?.type !== 'git') return res.json({ ok: false, error: '只有 Git 來源的包可以更新' });
    res.json({ ok: true, job: jobs.start({ kind: 'plugin', label: `下載 ${m.name} 的新版（預覽）`, key: 'plugin-pack-preview' }, ({ progress }) => packs.previewUpdate(id, { progress })) });
  });
  app.post('/api/plugins/packs/update-confirm', (req, res) => {
    if (!localOnly(req, res)) return;
    const id = String(req.body?.previewId || '');
    if (!packs.hasPreview(id)) return res.json({ ok: false, error: '預覽已過期或已取消，請重新預覽' });
    res.json({ ok: true, job: packJob('更新使用者插件包', (progress) => packs.confirmUpdate(id, { progress })) });
  });
  app.post('/api/plugins/packs/remove', (req, res) => {
    if (!localOnly(req, res)) return;
    const id = String(req.body?.id || '');
    if (!plugins.registry.get(id)?.user) return res.json({ ok: false, error: '沒有這個使用者包' });
    res.json({ ok: true, job: packJob('移除使用者插件包', (progress) => packs.removePack(id, { progress })) });
  });

  // Claude 端安裝與「其他 Claude Code 插件」是 claude 專屬（#86）：codex 分頁的請求回 unsupported；App 端開關（/toggle）不看分頁 agent
  app.use('/api/plugins/claude', featureGate('marketplace', () => settings.get()));
  app.use('/api/plugins/external', featureGate('marketplace', () => settings.get()));
  // Claude 端：背景工作（claude plugin 指令要數秒到數十秒），完成時前端重抓狀態
  // 遠端裝置不能代跑 Claude 端安裝／移除／更新與其他插件的開關、更新、移除（T-011 D6：刻意改變的舊行為，以前遠端也能打，B22）
  const localOps = (req, res) => {
    if (!isRemote(req)) return true;
    res.status(403).json({ ok: false, error: 'Claude Code 插件的安裝、更新、移除與開關只能在這台電腦上操作' });
    return false;
  };
  app.post('/api/plugins/claude', async (req, res) => {
    if (!localOps(req, res)) return;
    const id = String(req.body?.id || ''), op = String(req.body?.op || '');
    const m = plugins.get(id);
    if (!m || !m.claude) return res.json({ ok: false, error: '這個插件沒有 Claude 端' });
    if (!['install', 'uninstall', 'update'].includes(op)) return res.json({ ok: false, error: '未知操作' });
    const verb = { install: '安裝', uninstall: '移除', update: '更新' }[op];
    const job = jobs.start({ kind: 'plugin', label: `${verb}插件 Claude 端：${m.name}`, key: 'plugin-claude' }, ({ progress }) => plugins.claudeOp(id, op, { progress }));
    res.json({ ok: true, job });
  });

  // ── Discover（T-011 C 段）：搜尋 claude plugin list --available 的快取（遠端可以看），安裝只限本機（D6）──
  app.use('/api/plugins/available', featureGate('marketplace', () => settings.get()));
  app.use('/api/plugins/discover', featureGate('marketplace', () => settings.get()));
  app.get('/api/plugins/available', async (req, res) => {
    try {
      const a = await plugins.availableList({ fresh: !!req.query.fresh });
      res.json({ ok: true, at: a.at, ...plugins.searchAvailable(a.list, String(req.query.q || ''), Number(req.query.page) || 1) });
    } catch (e) { res.json({ ok: false, error: e.message }); }
  });
  // 元件明細（T-011 R11，唯讀）：解析 claude plugin details 的文字；解析不了回原文
  app.use('/api/plugins/details', featureGate('marketplace', () => settings.get()));
  app.get('/api/plugins/details', async (req, res) => {
    try { res.json({ ok: true, details: await plugins.pluginDetails(String(req.query.name || '')) }); } catch (e) { res.json({ ok: false, error: e.message }); }
  });
  app.post('/api/plugins/discover/install', (req, res) => {
    if (!localOnly(req, res)) return;
    const t = { id: String(req.body?.id || ''), scope: String(req.body?.scope || 'user'), projectPath: String(req.body?.projectPath || ''), acceptCommand: String(req.body?.acceptCommand || '') };
    const job = jobs.start({ kind: 'plugin', label: `安裝插件：${t.id}`, key: 'plugin-claude' }, async ({ progress }) => {
      const r = await plugins.discoverInstall(t, { progress });
      if (!r.needsConfirm) broadcast({ t: 'changed', what: 'plugins' });
      return r.needsConfirm ? { ...r, note: '還沒安裝：marketplace 宣告了安裝指令，要在確認框看過並確認' } : r;
    });
    res.json({ ok: true, job });
  });

  // ── Marketplace 增刪（T-011 R10）：列表遠端可以看，增刪只限本機；自家的兩個不能移除 ──
  app.use('/api/plugins/marketplaces', featureGate('marketplace', () => settings.get()));
  app.get('/api/plugins/marketplaces', async (req, res) => {
    try { res.json({ ok: true, list: await plugins.marketplaceList() }); } catch (e) { res.json({ ok: false, error: e.message }); }
  });
  app.post('/api/plugins/marketplaces/add', (req, res) => {
    if (!localOnly(req, res)) return;
    const source = String(req.body?.source || '').trim();
    if (!source || source.startsWith('-')) return res.json({ ok: false, error: 'marketplace 來源不合法（owner/repo、網址或本機路徑）' });
    res.json({ ok: true, job: jobs.start({ kind: 'plugin', label: `加入 marketplace：${source}`, key: 'plugin-claude' }, async ({ progress }) => { const r = await plugins.marketplaceAdd(source, { progress }); broadcast({ t: 'changed', what: 'plugins' }); return r; }) });
  });
  app.post('/api/plugins/marketplaces/remove', (req, res) => {
    if (!localOnly(req, res)) return;
    const name = String(req.body?.name || '').trim();
    if (plugins.OWN_MARKETPLACES.includes(name)) return res.json({ ok: false, error: `「${name}」是工作台自己的 marketplace，不能從這裡移除` });
    res.json({ ok: true, job: jobs.start({ kind: 'plugin', label: `移除 marketplace：${name}`, key: 'plugin-claude' }, async ({ progress }) => { const r = await plugins.marketplaceRemove(name, { progress }); broadcast({ t: 'changed', what: 'plugins' }); return r; }) });
  });

  app.get('/api/plugins/external', async (req, res) => {
    const signal = abortOnClose(res);
    const list = await plugins.externalList({ signal }).catch(() => null);
    if (signal.aborted) return;
    res.json(list ? { ok: true, list } : { ok: false, error: '無法執行 claude plugin list（claude 未安裝或版本太舊）' });
  });

  app.post('/api/plugins/external', async (req, res) => {
    if (!localOps(req, res)) return;
    const id = String(req.body?.id || ''), op = String(req.body?.op || '');
    if (op === 'marketplace-update') {
      const job = jobs.start({ kind: 'plugin', label: '更新全部 marketplace', key: 'plugin-claude' }, ({ progress }) => plugins.updateMarketplaces({ progress }));
      return res.json({ ok: true, job });
    }
    const target = { id, scope: String(req.body?.scope || 'user'), projectPath: String(req.body?.projectPath || '') };
    try { plugins.externalArgs({ ...target, skillsDir: id.endsWith('@skills-dir') }, op); } catch (e) { return res.json({ ok: false, error: e.message }); }
    const job = jobs.start({ kind: 'plugin', label: `${plugins.EXT_OPS[op]}插件：${id}`, key: 'plugin-claude' }, ({ progress }) => plugins.externalOp(target, op, { progress }));
    res.json({ ok: true, job });
  });
}

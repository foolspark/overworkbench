// 前端判斷「這個入口在目前分頁的 agent 能不能用」的資料（#80）：GET /api/agents＝{ ok, default, list:[{ id, label, caps, efforts?, badge?, runner? }], plugins:{ <插件 id>: [agent…] }, features:{ <入口 id>: [agent…] }, bgJobs:{ <背景工作 id>: [needs…] } }。
// 只有能力表（布林／枚舉）、顯示名稱與 manifest 宣告的 agents，不含路徑；本機與已配對的遠端前端拿到同一份（遠端只經閘門，不另外過濾）。
// 模型清單（#130）：GET /api/agents/models?id=＝{ ok, agent, models:[{ value, name, desc, efforts }] }，只給有 adapter models() 的 agent（codex）；
// claude 照舊走 /api/models，gemini 沒有清單來源（D10）。沒啟用＝空清單、不讀它的家也不跑它的指令。不看 x-cc-agent（從別的分頁開新對話框也要拿得到）。
// 外部 agent 的指令偵測（#81）：GET／POST /api/agents/detect，結果含指令路徑與版本（設定頁顯示用）。
import * as agents from '../../core/agents/index.js';
import { detector as defaultDetector, probesBin } from '../../core/agents/detect.js';
import { registry as pluginRegistry } from '../../core/plugins.js';
import { settings } from '../../core/settings.js';
import { binSetting, launchable } from '../../core/agents/launchable.js';
import { abortOnClose } from '../../core/cliquery.js';
import { ensureShellPath } from '../../core/shellpath.js';
import { FEATURES } from '../../core/agents/gate.js';
import { BG_JOBS } from '../../core/bgjobs.js';

// se＝目前設定：default＝defaultAgentOf(se)（沒指定時用誰；一個都沒啟用＝null，R13）。前端不讀它、以 S.settings 自己算
// （agents-map.js 的 defaultAgentOf，存設定後不必重抓這支）；缺 agent 欄位的記錄一律當 LEGACY_AGENT，不看 default
export function agentInfo({ registry = agents, plugins = pluginRegistry.list(), features = FEATURES, se = null } = {}) {
  return {
    default: agents.defaultAgentOf(se, registry.list()),
    // label：給人看的名稱（新對話框、設定頁）；efforts：這個 agent 的思考強度選項（claude 沒有：前端用自己原本那份）；
    // badge：{ icon, color, label } 分頁／側欄／資訊欄的徽章（#82；前端 agents-map.js 的 badgeFor 決定畫不畫）
    // runner：背景工作 runner 的 supports（#116；沒有 runner 就沒有這個鍵）
    // auth：登入方式的分段（#121；{ methods:[{ id, label, short }] }，帳號區照它畫；變數名與注入規則留在伺服器）
    list: registry.list().map((a) => ({ id: a.id, ...(a.label ? { label: a.label } : {}), caps: a.caps, ...(a.efforts ? { efforts: [...a.efforts] } : {}), ...(a.badge ? { badge: { ...a.badge } } : {}), ...(a.runner?.supports ? { runner: { ...a.runner.supports } } : {}), ...(a.auth ? { auth: authInfo(a.auth) } : {}) })),
    bgJobs: Object.fromEntries(Object.values(BG_JOBS).map((j) => [j.id, [...j.needs]])), // 每項背景工作的 needs：前端 agents-map.js 的 bgPick 用它決定入口出不出現（#116）
    plugins: Object.fromEntries(plugins.filter((m) => m.agents).map((m) => [m.id, [...m.agents]])), // 只列有宣告的插件；沒列＝全部 agent
    features: Object.fromEntries(Object.entries(features).map(([id, f]) => [id, [...f.agents]])), // 不屬於插件的 c 類入口（#86，gate.js 的 FEATURES）
  };
}

const authInfo = (au) => ({ methods: au.methods.map(({ id, label, short }) => ({ id, label, short })) });

// 存檔那邊要使用者處理的事（store 的選用成員 notice()，gemini：還沒有 projects.json）：只對已啟用的 agent 查——沒啟用的 agent 的存檔一律不碰（#83）
const noticeOf = (ad, enabled) => { if (!enabled || typeof ad.store?.notice !== 'function') return null; try { return ad.store.notice() || null; } catch { return null; } };

// firstRun：這個行程做過首次偵測時的 { at, enabled }（#122，AC12.7）：前端第一個畫面看預設 agent 有沒有登入，沒有就先開 Agent 頁。
// 沒做過（既有使用者、CC_NO_FIRST_RUN）＝不帶這個鍵（回應與改動前相同）
export default function mount(app, { detector = defaultDetector, firstRun = null } = {}) {
  app.get('/api/agents', async (req, res) => res.json({ ok: true, ...agentInfo({ se: await settings.get() }), ...(firstRun ? { firstRun } : {}) }));

  app.get('/api/agents/models', async (req, res) => {
    const id = String(req.query.id || ''); const ad = agents.get(id);
    if (!ad) return res.json({ ok: false, error: `未知的 agent：${id}` });
    const se = await settings.get();
    if (typeof ad.models !== 'function' || !agents.isEnabled(se, id)) return res.json({ ok: true, agent: id, models: [] });
    const signal = abortOnClose(res);
    await ensureShellPath(); // codex 是 `#!/usr/bin/env node` 腳本：GUI 啟動的 App 要先補 PATH（#97）
    const L = await launchable(id, se).catch(() => ({}));
    const models = await ad.models({ bin: L.bin || null, signal });
    if (!signal.aborted) res.json({ ok: true, agent: id, models });
  });

  // 偵測結果：{ ok, agent, required, enabled, min, result（版本檢查的結果；沒查過是 null）, found（只列 PATH 上的路徑，不執行該指令）, notice（存檔的提示，#87） }
  // 已啟用的 agent：沒查過就查一次（之後用快取）；還沒啟用的不執行它的指令，只列路徑讓設定頁提示「本機有這個指令」
  const target = (id) => { const ad = agents.get(id); return ad && ad.requires ? ad : null; };
  // claude（沒有 requires、有 binReady，#117）：required:false（開分頁不過偵測，launch 不變）；GET 只給快取（首次偵測或按過重新檢查）＋
  // found（binReady 找到的路徑：只跑 which／where，不執行 claude——claude 沒啟用時也一樣，AC9.6）。版本只在 POST（使用者按重新檢查）時查
  const probed = (id) => { const ad = agents.get(id); return probesBin(ad) ? ad : null; };
  const binInfo = async (ad, se, result) => ({ ok: true, agent: ad.id, required: false, enabled: !!se.agents[ad.id]?.enabled, min: null, result, found: result ? null : await detector.locate(ad), notice: null });
  app.get('/api/agents/detect', async (req, res) => {
    const id = String(req.query.id || ''); const ad = agents.get(id);
    if (!ad) return res.json({ ok: false, error: `未知的 agent：${id}` });
    if (probed(id)) return res.json(await binInfo(ad, await settings.get(), await detector.peek(ad)));
    if (!target(id)) return res.json({ ok: true, agent: id, required: false });
    const se = await settings.get();
    const enabled = !!se.agents[id]?.enabled, settingBin = binSetting(se, id);
    const result = enabled ? await detector.check(ad, { settingBin }) : await detector.peek(ad, { settingBin });
    res.json({ ok: true, agent: id, required: true, enabled, min: ad.requires.minVersion, result, found: result ? null : await detector.locate(ad), notice: noticeOf(ad, enabled) });
  });
  // 手動重新檢查（設定頁的按鈕、啟用開關、改指令路徑後）：一律重跑版本檢查
  app.post('/api/agents/detect', async (req, res) => {
    const id = String((req.body && req.body.id) || ''); const ad = target(id);
    if (!ad && probed(id)) return res.json(await binInfo(probed(id), await settings.get(), await detector.probe(probed(id), { refresh: true })));
    if (!ad) return res.json({ ok: false, error: `沒有要偵測的指令：${id}` });
    const se = await settings.get();
    const result = await detector.check(ad, { settingBin: binSetting(se, id), refresh: true });
    const enabled = !!se.agents[id]?.enabled;
    res.json({ ok: true, agent: id, required: true, enabled, min: ad.requires.minVersion, result, found: null, notice: noticeOf(ad, enabled) });
  });
}

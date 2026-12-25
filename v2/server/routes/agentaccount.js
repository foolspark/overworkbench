// codex／gemini 的帳號區（T-002 R16 的 Codex／Gemini 列、R17、R18、D31、D33；#122，S18）。Claude 的在 routes/account.js（/api/account）。
// 細節見 docs/AI/agents-account.md。路由一律 /api/agents/:id/account…，只收有 account 成員的 adapter（codex、gemini）。
// - 閘門（掛在所有子路由前）：遠端裝置的非 GET 一律 403（AC12.5、AC14.6）；不認得、沒有帳號區、header 宣告的分頁 agent 不是它、
//   或沒啟用（沒啟用的 agent 的指令一律不碰）→ { ok:false, unsupported:true }。
// - GET：帳號狀態（codex login status／gemini 只讀推斷；環境拿掉 auth.vars）＋選定的方式、憑證庫紀錄（只有 { set, tail, savedAt }）、
//   外部設定（環境變數）。**不讀系統憑證庫**（AC14.5）。
// - 金鑰原文只在「貼上」那一次經過這裡（POST key、import）：只粗檢，存進憑證庫，不回前端、不記 log、不寫工作台的檔；
//   codex 不跑 `codex login --with-api-key`（D29）。
import os from 'node:os';
import { settings } from '../../core/settings.js';
import { abortOnClose } from '../../core/cliquery.js';
import * as agents from '../../core/agents/index.js';
import { agentOf, isEnabled } from '../../core/agents/gate.js';
import { launchable as defaultLaunchable } from '../../core/agents/launchable.js';
import { authEnv, applyAuthEnv, authMethodOf, maskSecrets } from '../../core/agents/auth.js';
import { cliEnv, terminalArgv } from '../../core/agents/acctkit.js';
import * as accountCore from '../../core/account.js';
import * as keystoreCore from '../../core/keystore.js';
import { openTerminal as defaultOpenTerminal } from '../../core/reveal.js';
import { ensureShellPath } from '../../core/shellpath.js';

const LOCAL_ONLY = '只能在這台電腦上操作';
const SCOPES = ['User', 'Machine', 'Process'];
const credVars = (ad) => ad.auth.vars.filter((n) => Object.hasOwn(ad.auth.imports || {}, n)); // 憑證變數（外部設定、刪除環境變數只看這些）

/**
 * deps 可注入（agent-account-cli.test.js）：account（envScopes／readEnvScopes／setUserEnv）、keystore（get／set／del／status）、platform、
 * launchable、openTerminal、openOpts（給 openTerminal 的 run 等）
 */
export default function mount(app, { isRemote = () => false, agentAccountDeps: deps = {} } = {}) {
  const acc = { ...accountCore, ...(deps.account || {}) };
  const ks = deps.keystore || keystoreCore;
  const platform = () => deps.platform || process.platform;
  const launchable = deps.launchable || defaultLaunchable;
  const openTerminal = deps.openTerminal || defaultOpenTerminal;
  const base = '/api/agents/:id/account';
  const adOf = (req) => agents.get(req.params.id);
  const scopesOf = (ad) => acc.envScopes({ platform: platform(), read: acc.readEnvScopes, names: ad.auth.vars });
  const setMethod = (id, kind) => settings.update((d) => { d.agents[id] = { ...d.agents[id], authMethod: kind }; });
  const credOut = (se, id, kind) => keystoreCore.credsView(se, id)[kind];
  // 偵測到的指令（快取；啟動與「重新檢查」才重查）。PATH 先補好：codex／gemini 是 `#!/usr/bin/env node` 腳本
  const binOf = async (ad, se) => { await ensureShellPath(); const L = await launchable(ad.id, se); return L.bin ? { bin: L.bin } : { error: L.unavailable || `找不到 ${ad.requires?.cmd || ad.id} 指令` }; };

  app.use(base, async (req, res, next) => {
    if (isRemote(req) && req.method !== 'GET') return res.status(403).json({ ok: false, error: LOCAL_ONLY });
    const ad = adOf(req), id = req.params.id;
    if (!ad || !ad.account || !ad.auth) return res.json({ ok: false, unsupported: true, error: `「帳號」不支援這個 agent（${id}）` });
    const tab = agentOf(req);
    if (tab && tab !== id) return res.json({ ok: false, unsupported: true, error: `「${ad.label} 帳號」不支援這個分頁的 agent（${tab}）` });
    if (!isEnabled(await settings.get(), id)) return res.json({ ok: false, unsupported: true, error: `${ad.label} 還沒啟用：到「設定 → Agent」打開` });
    next();
  });

  app.get(base, async (req, res) => {
    const ad = adOf(req), id = ad.id, signal = abortOnClose(res);
    const se = await settings.get();
    const b = await binOf(ad, se);
    const loginP = b.error ? Promise.resolve({ loggedIn: false, via: null, error: b.error }) : ad.account.status({ bin: b.bin, env: cliEnv(ad.auth.vars), signal });
    loginP.catch(() => {});
    const scopes = await scopesOf(ad);
    let login;
    try { login = await loginP; } catch (e) { if (signal.aborted) return; login = { loggedIn: false, via: null, error: String(e?.message || e) }; }
    // 外部設定（D33）：環境裡有哪些這個 agent 的憑證變數、在哪一層；只回名稱、層級、末 4 碼（不是金鑰）
    // 只列憑證變數（auth.imports 對得上的）：GOOGLE_GENAI_USE_VERTEXAI 這類開關不是憑證，不算「外部設定」（R16）
    const env = [];
    for (const name of credVars(ad)) for (const scope of SCOPES) {
      const v = scopes[scope]?.[name]; if (v) env.push({ name, scope, kind: ad.auth.imports?.[name] || null, tail: String(v).trim().slice(-4) });
    }
    const s = ks.status();
    res.json({
      ok: true, scopeError: scopes.error || '', login,
      auth: {
        method: authMethodOf(se, id), creds: keystoreCore.credsView(se, id),
        keystore: { available: !!s.available, reason: s.reason || null }, env, platform: platform(),
        logout: typeof ad.account.logout === 'function', noLogout: ad.account.noLogout || null, loginHint: ad.account.login?.hint || null,
      },
    });
  });

  // 貼上 API key：只粗檢長度與字元集（不實測；要驗證用「測試連線」），存進憑證庫就選定 key（D32）。不 spawn codex login（D29）
  app.post(base + '/key', async (req, res) => {
    const id = adOf(req).id, k = String(req.body?.key || '').trim();
    try { await keystoreCore.saveCred({ store: settings, agent: id, kind: 'key', value: k, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, { set: { k } }) }); }
    await setMethod(id, 'key');
    res.json({ ok: true, cred: credOut(await settings.get(), id, 'key') });
  });
  // 清除：刪憑證庫那一筆，成功才清紀錄；選定的方式不變（之後新對話會擋下，直到存好或改選別的）
  app.post(base + '/cred-remove', async (req, res) => {
    const id = adOf(req).id;
    if (req.body?.kind !== 'key') return res.json({ ok: false, error: '不認得的憑證項目' });
    try { await keystoreCore.removeCred({ store: settings, agent: id, kind: 'key', keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: e.message }); }
    res.json({ ok: true });
  });

  // 測試連線（AC12.10）：authEnv 組的環境（＝新分頁實際會用的那份）跑一次最小請求；未就緒＝不跑。不經背景 runner
  app.post(base + '/test', async (req, res) => {
    const ad = adOf(req), id = ad.id, se = await settings.get();
    const plan = await authEnv(id, se, { store: settings, keystore: ks });
    if (plan.error) return res.json({ ok: false, error: plan.error, notReady: true });
    const b = await binOf(ad, se);
    if (b.error) return res.json({ ok: false, error: b.error });
    const env = applyAuthEnv(ad.launch({ mode: 'new', target: 'external', bin: b.bin }).env, plan);
    const t0 = Date.now();
    const r = await ad.account.test({ bin: b.bin, env, mask: (s) => maskSecrets(s, plan) });
    const ms = Date.now() - t0;
    res.json(r.ok ? { ok: true, ms, reply: maskSecrets(r.reply, plan) } : { ok: false, ms, error: maskSecrets(String(r.error || ''), plan) });
  });

  // 登入（D31）：外部終端跑登入指令（codex login／互動式 gemini）。指令由伺服器組（偵測到的 bin＋固定子指令），不收前端的字串；
  // 一律拿掉 auth.vars（拼進指令本身＋spawn 的 env，R17）。開不了（Linux、沒權限、測試環境）＝ok:false＋可複製的指令
  app.post(base + '/login', async (req, res) => {
    const ad = adOf(req), se = await settings.get();
    const command = [ad.requires?.cmd || ad.id, ...ad.account.login.args].join(' ');
    const b = await binOf(ad, se);
    if (b.error) return res.json({ ok: false, error: b.error, command });
    const argv = terminalArgv(b.bin, [...ad.account.login.args]);
    const ok = await openTerminal(os.homedir(), () => ({ bin: argv[0], args: argv.slice(1), env: cliEnv(ad.auth.vars) }), { ...(deps.openOpts || {}), unset: [...ad.auth.vars] });
    res.json({ ok: !!ok, command });
  });
  // 登出（AC12.11）：背景跑（codex logout）；環境拿掉 auth.vars。沒有登出指令的（gemini）回說明
  app.post(base + '/logout', async (req, res) => {
    const ad = adOf(req);
    if (typeof ad.account.logout !== 'function') return res.json({ ok: false, unsupported: true, error: ad.account.noLogout || `${ad.label} 沒有登出指令` });
    const b = await binOf(ad, await settings.get());
    if (b.error) return res.json({ ok: false, error: b.error });
    res.json(await ad.account.logout({ bin: b.bin, env: cliEnv(ad.auth.vars), signal: abortOnClose(res) }));
  });

  // 搬進工作台（D33）：讀最新值（Windows 登錄檔，其他平台 process.env）→ 粗檢 → 存進憑證庫與紀錄 → 選定對應的方式。不刪任何環境變數
  app.post(base + '/import', async (req, res) => {
    const ad = adOf(req), id = ad.id, name = String(req.body?.name || '');
    const kind = ad.auth.imports && Object.hasOwn(ad.auth.imports, name) ? ad.auth.imports[name] : null;
    if (!kind) return res.json({ ok: false, error: '這個環境變數沒有對應的登入方式' });
    const scopes = await scopesOf(ad);
    const scope = SCOPES.find((s) => scopes[s]?.[name]);
    const v = scope ? String(scopes[scope][name]).trim() : '';
    if (!v) return res.json({ ok: false, error: `環境裡沒有 ${name}` });
    try { await keystoreCore.saveCred({ store: settings, agent: id, kind, value: v, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, { set: { [name]: v } }) }); }
    await setMethod(id, kind);
    const win = platform() === 'win32';
    const canDelete = win && !!scopes.User?.[name], machine = win && !!scopes.Machine?.[name];
    const hint = canDelete ? '' : machine ? `${name} 設在系統層（Machine）的環境變數：請自行移除（需要系統管理員權限）` : `要停用環境變數，請從 shell 設定檔移除 export ${name}`;
    res.json({ ok: true, kind, cred: credOut(await settings.get(), id, kind), canDelete, machine, hint });
  });
  // 刪除環境變數（D33）：只限 Windows 的使用者層（User），同時從這個行程的 process.env 拿掉
  app.post(base + '/env-delete', async (req, res) => {
    const ad = adOf(req), name = String(req.body?.name || '');
    if (!credVars(ad).includes(name)) return res.json({ ok: false, error: '不允許的變數名稱' });
    if (platform() !== 'win32') return res.json({ ok: false, error: `請從 shell 設定檔移除 export ${name}（工作台不改 shell 設定檔）` });
    const scopes = await scopesOf(ad);
    if (!scopes.User?.[name]) return res.json({ ok: false, error: scopes.Machine?.[name] ? `${name} 設在系統層（Machine）：請自行移除（需要系統管理員權限）` : `使用者環境變數裡沒有 ${name}` });
    try { await acc.setUserEnv(name, '', { allowed: credVars(ad) }); } catch { return res.json({ ok: false, error: '刪除使用者環境變數失敗' }); }
    delete process.env[name];
    res.json({ ok: true });
  });
}

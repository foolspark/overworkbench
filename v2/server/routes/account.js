// 帳號區（T-002 R16～R18、D31～D33；T-036 R7～R9 把 Claude 與 codex／gemini 兩套路由合成這一個 mount）。細節見 docs/AI/agents-account.md、agents-auth.md。
// 路由一律 /api/agents/:id/account…；舊的 /api/account… 保留一輪，當作 id=claude 的同 handler 別名（D7）。
// - 閘門（掛在所有子路由前，順序固定）：遠端裝置的非 GET 一律 403（AC12.5、AC14.6）→ 不認得、沒有帳號區的 agent → unsupported →
//   claude：header 不符／沒啟用交給 featureGate('account')（文案與狀態碼照它）；codex／gemini：header 宣告的分頁 agent 不是它、沒啟用 → unsupported。
// - GET：帳號狀態＋選定的方式、憑證庫紀錄（只有 { set, tail, savedAt }）、外部設定（環境變數）。**不讀系統憑證庫**（AC14.5）。
// - 金鑰原文只在「貼上」那一次經過這裡：先實測（claude token）或粗檢，成功才存進憑證庫；不回前端、不記 log、不寫工作台的檔。
// 子路徑矩陣（兩邊都有的依 id 分支到各自原本的 handler；某一邊沒有的回 unsupported:true）：
//   兩家都有：GET（根）、POST key、cred-remove、test、logout、import、env-delete；claude 專屬：POST token、open；codex／gemini 專屬：POST login。
// 資料來源：claude 分支用 accountDeps（core/account.js、keystore、prefs、platform、openOpts）；codex／gemini 用 agentAccountDeps 加 adapter.account。
// claude adapter 的 account 成員只用來通過閘門的有無檢查，不當 handler 的資料來源。
import os from 'node:os';
import fsp from 'node:fs/promises';
import { settings } from '../../core/settings.js';
import { featureGate, agentOf, isEnabled } from '../../core/agents/gate.js';
import { abortOnClose } from '../../core/cliquery.js';
import * as agents from '../../core/agents/index.js';
import { launchable as defaultLaunchable } from '../../core/agents/launchable.js';
import * as accountCore from '../../core/account.js';
import * as keystoreCore from '../../core/keystore.js';
import { authEnv, applyAuthEnv, authMethodOf, maskSecrets } from '../../core/agents/auth.js';
import { cliEnv, terminalArgv } from '../../core/agents/acctkit.js';
import { openTerminal as defaultOpenTerminal } from '../../core/reveal.js';
import { ensureShellPath } from '../../core/shellpath.js';
import { LEGACY_PREFS } from '../../core/paths.js';

const ID = 'claude';
const TOKEN_DAYS = 365;
const daysLeftOf = (at) => { const t = Date.parse(at || ''); return Number.isFinite(t) ? Math.floor((t + TOKEN_DAYS * 86400000 - Date.now()) / 86400000) : null; };
const tokenDates = (setAt) => {
  if (!setAt) return { setAt: null, expiresAt: null, daysLeft: null };
  return { setAt, expiresAt: new Date(Date.parse(setAt) + TOKEN_DAYS * 86400000).toISOString(), daysLeft: daysLeftOf(setAt) };
};
const FORMAT_TOKEN = '格式不對：應為 sk-ant-oat01- 開頭的一整串';
const LOCAL_ONLY = '只能在這台電腦上操作';
const SCOPES = ['User', 'Machine', 'Process'];
const NEW_BASE = '/api/agents/:id/account';
const OLD_BASE = '/api/account'; // 舊路徑：id=claude 的別名，保留一輪（D7）
const at = (sub = '') => [NEW_BASE + sub, OLD_BASE + sub];
const idOf = (req) => req.params.id || ID;
const noSub = (id) => ({ ok: false, unsupported: true, error: `「帳號」不支援這個子路徑（${id}）` });
// 「外部設定」裡可以「搬進工作台」的變數 → 存成哪一種（claude adapter 的 auth.imports；ANTHROPIC_AUTH_TOKEN 沒有對應）
const importsOf = () => agents.get(ID)?.auth?.imports || {};
const credVars = (ad) => ad.auth.vars.filter((n) => Object.hasOwn(ad.auth.imports || {}, n)); // 憑證變數（外部設定、刪除環境變數只看這些）
const credOut = (se, id, kind) => keystoreCore.credsView(se, id)[kind];
const setMethod = (id, kind) => settings.update((d) => { d.agents[id] = { ...d.agents[id], authMethod: kind }; });

/**
 * deps 可注入：
 * - accountDeps（claude 分支，agent-account.test.js）：account＝core/account.js 的那幾個函式（readEnvScopes／setUserEnv／testRequest／authStatus／
 *   openExternal／logout／countClaudeProcs）、keystore（get／set／del／status）、platform、prefs（prefs.json 的路徑）、openOpts
 * - agentAccountDeps（codex／gemini 分支，agent-account-cli.test.js）：account（envScopes／readEnvScopes／setUserEnv）、keystore、platform、
 *   launchable、openTerminal、openOpts（給 openTerminal 的 run 等）
 */
export default function mount(app, { isRemote = () => false, accountDeps = {}, agentAccountDeps = {} } = {}) {
  const claudeGate = featureGate('account', () => settings.get()); // claude 專屬（#86）：header 不符、沒啟用的回應照它

  // ── 閘門（所有子路由前）──
  app.use(at(), async (req, res, next) => {
    if (isRemote(req) && req.method !== 'GET') return res.status(403).json({ ok: false, error: LOCAL_ONLY });
    const id = idOf(req), ad = agents.get(id);
    if (!ad || !ad.account || !ad.auth) return res.json({ ok: false, unsupported: true, error: `「帳號」不支援這個 agent（${id}）` });
    if (id === ID) return claudeGate(req, res, next);
    const tab = agentOf(req);
    if (tab && tab !== id) return res.json({ ok: false, unsupported: true, error: `「${ad.label} 帳號」不支援這個分頁的 agent（${tab}）` });
    if (!isEnabled(await settings.get(), id)) return res.json({ ok: false, unsupported: true, error: `${ad.label} 還沒啟用：到「設定 → Agent」打開` });
    next();
  });
  // 新路徑與別名共用同一個 handler；claude 與 CLI 兩邊都有的子路徑依 id 分支，只有一邊有的另一邊回 unsupported
  const route = (method, sub, { claude, cli }) => app[method](at(sub), (req, res, next) => {
    const h = idOf(req) === ID ? claude : cli;
    return h ? h(req, res, next) : res.json(noSub(idOf(req)));
  });

  // ══ claude（accountDeps）══
  const acc = { ...accountCore, ...(accountDeps.account || {}) };
  const ks = accountDeps.keystore || keystoreCore;
  const platform = () => accountDeps.platform || process.platform;
  const PREFS = accountDeps.prefs || LEGACY_PREFS;
  const scopesNow = () => acc.envScopes({ platform: platform(), read: acc.readEnvScopes });
  // 舊長效 token（使用者環境變數）的設定日存在舊版設定檔 prefs.json 的 accountTokenSetAt；搬進工作台時沿用它當 savedAt
  const readTokenDate = async () => { try { return JSON.parse(await fsp.readFile(PREFS, 'utf8')).accountTokenSetAt || null; } catch { return null; } };
  const writeTokenDate = async (v) => {
    let p = {}; try { p = JSON.parse(await fsp.readFile(PREFS, 'utf8')); } catch { /* */ }
    p.accountTokenSetAt = v; const tmp = PREFS + '.tmp'; await fsp.writeFile(tmp, JSON.stringify(p), 'utf8'); await fsp.rename(tmp, PREFS);
  };
  // 新分頁的環境（同一個 launch 的 env，再套登入方式）：測試連線測的就是新分頁實際會用的那份（AC13.1）
  const tabEnv = () => agents.get(ID).launch({ mode: 'new', target: 'external' }).env;
  const loginEnv = (extra) => acc.envFor('login', { User: {}, Machine: {} }, extra);

  const claudeStatus = async (req, res) => {
    const signal = abortOnClose(res);
    const se = await settings.get();
    const method = authMethodOf(se, ID);
    const creds = keystoreCore.credsView(se, ID);
    // 'login' 不看環境變數，可與讀登錄檔同時跑；未指定且環境裡沒有任何憑證變數時 effective 與 login 是同一組環境，共用結果
    const loginP = acc.authStatus(loginEnv(), { signal });
    loginP.catch(() => {}); // 取消時下面的 await 可能還沒接上
    const procsP = acc.countClaudeProcs(), setAtP = readTokenDate();
    const scopes = await scopesNow();
    const anyEnvCred = [scopes.User, scopes.Machine, scopes.Process || {}].some((s) => Object.values(s).some(Boolean));
    // 選定 token／key：「新對話使用」看憑證庫紀錄（不讀憑證庫、不拿金鑰去跑 claude auth status）；選定 account＝login；未指定＝照舊依環境
    const effectiveP = method === 'token' || method === 'key'
      ? Promise.resolve({ loggedIn: !!creds[method].set, authMethod: method === 'token' ? 'oauth_token' : 'api_key', apiProvider: '', method: '', org: '', email: '', source: 'keystore' })
      : method === 'account' || !anyEnvCred ? loginP : acc.authStatus(acc.envFor('effective', scopes), { signal });
    let effective, login, procs, setAt;
    try { [effective, login, procs, setAt] = await Promise.all([effectiveP, loginP, procsP, setAtP]); }
    catch (e) { if (signal.aborted) return; throw e; }
    const T = accountCore.TOKEN_VAR; const fresh = scopes.User[T] || scopes.Machine[T] || scopes.Process?.[T] || '';
    const has = (k) => !!(scopes.User[k] || scopes.Machine[k] || scopes.Process?.[k]);
    // 外部設定（D33）：環境裡有哪些 claude 的憑證變數、在哪一層；只回名稱、層級、末 4 碼（不是金鑰）
    const env = [];
    for (const name of accountCore.AUTH_VARS) for (const scope of SCOPES) {
      const v = scopes[scope]?.[name]; if (v) env.push({ name, scope, kind: importsOf()[name] || null, tail: String(v).trim().slice(-4) });
    }
    res.json({
      ok: true, scopeError: scopes.error || '',
      token: { user: acc.tokenInfo(scopes.User[T] || scopes.Process?.[T]), machine: acc.tokenInfo(scopes.Machine[T]), ...tokenDates(setAt) },
      stale: platform() === 'win32' && (process.env[T] || '') !== fresh,
      apiKey: has('ANTHROPIC_API_KEY'), authToken: has('ANTHROPIC_AUTH_TOKEN'),
      effective, login, procs,
      auth: {
        method, creds, tokenDaysLeft: creds.token.set ? daysLeftOf(creds.token.savedAt) : null,
        keystore: (() => { const s = ks.status(); return { available: !!s.available, reason: s.reason || null }; })(),
        env, platform: platform(),
      },
    });
  };

  // 貼上長效 token：先用這組 token 實測一次 haiku（用剛貼上的值，不讀憑證庫），成功才存進系統憑證庫；存好就選定 token（D32）。claude 專屬
  const claudeToken = async (req, res) => {
    const t = String(req.body?.token || '').trim();
    if (!accountCore.TOKEN_RE.test(t)) return res.json({ ok: false, error: FORMAT_TOKEN });
    const plan = { set: { [accountCore.TOKEN_VAR]: t } };
    const test = await acc.testRequest(loginEnv({ [accountCore.TOKEN_VAR]: t }), { plan });
    if (!test.ok) return res.json({ ok: false, error: '實測請求失敗，未儲存：' + maskSecrets(String(test.error || ''), plan) });
    try { await keystoreCore.saveCred({ store: settings, agent: ID, kind: 'token', value: t, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, plan) }); } // KeystoreError 是固定文字；照樣遮（與 /import 一致）
    await setMethod(ID, 'token');
    res.json({ ok: true, cred: credOut(await settings.get(), ID, 'token') });
  };
  // 貼上 API key：只粗檢長度與字元集（不實測；要驗證用「測試連線」），存好就選定 key
  const claudeKey = async (req, res) => {
    const k = String(req.body?.key || '').trim();
    try { await keystoreCore.saveCred({ store: settings, agent: ID, kind: 'key', value: k, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, { set: { k } }) }); }
    await setMethod(ID, 'key');
    res.json({ ok: true, cred: credOut(await settings.get(), ID, 'key') });
  };
  // 移除（token）／清除（key）：刪憑證庫那一筆，成功才清紀錄；選定的方式不變（之後新對話會擋下，直到存好或改選別的）
  const claudeCredRemove = async (req, res) => {
    const kind = req.body?.kind === 'token' ? 'token' : req.body?.kind === 'key' ? 'key' : null;
    if (!kind) return res.json({ ok: false, error: '不認得的憑證項目' });
    try { await keystoreCore.removeCred({ store: settings, agent: ID, kind, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: e.message }); }
    res.json({ ok: true });
  };
  // 測試連線（AC12.10）：用 authEnv 組的環境（＝新分頁會用的那份）跑一次最小請求；未就緒＝不跑。回覆與錯誤遮掉注入的金鑰
  const claudeTest = async (req, res) => {
    const se = await settings.get();
    const plan = await authEnv(ID, se, { store: settings, keystore: ks });
    if (plan.error) return res.json({ ok: false, error: plan.error, notReady: true });
    const t0 = Date.now();
    const r = await acc.testRequest(applyAuthEnv(tabEnv(), plan), { plan });
    const ms = Date.now() - t0;
    res.json(r.ok ? { ok: true, ms, reply: maskSecrets(r.reply, plan) } : { ok: false, ms, error: maskSecrets(String(r.error || ''), plan) });
  };
  // 登入（claude auth login）／申請（setup-token）：外部終端；選定了登入方式時指令前面清掉 claude 的憑證變數（R17、AC13.7）
  // 選定了登入方式才清變數（未指定＝外部終端與改動前相同，D31「Windows 位元組不變」）。claude 專屬
  const claudeOpen = async (req, res) => {
    const unset = authMethodOf(await settings.get(), ID) ? [...accountCore.AUTH_VARS] : [];
    res.json({ ok: await acc.openExternal(req.body?.kind === 'login' ? 'login' : 'setup-token', { ...(accountDeps.openOpts || {}), unset }) });
  };
  // 登出（AC12.11）：背景跑 claude auth logout，環境拿掉憑證變數
  const claudeLogout = async (req, res) => res.json(await acc.logout({ signal: abortOnClose(res) }));
  // 搬進工作台（D33、AC14.7、AC14.8）：讀最新值（Windows 讀登錄檔，其他平台 process.env）→ 格式檢查（token 再實測一次）→ 存進憑證庫與紀錄
  // → 選定對應的方式。不刪任何環境變數：Windows User 層回 canDelete，由前端問使用者；Machine 層與其他平台只給說明
  const claudeImport = async (req, res) => {
    const name = String(req.body?.name || '');
    const kind = Object.hasOwn(importsOf(), name) ? importsOf()[name] : null;
    if (!kind) return res.json({ ok: false, error: '這個環境變數沒有對應的登入方式' });
    const scopes = await scopesNow();
    const scope = SCOPES.find((s) => scopes[s]?.[name]);
    const v = scope ? String(scopes[scope][name]).trim() : '';
    if (!v) return res.json({ ok: false, error: `環境裡沒有 ${name}` });
    const plan = { set: { [name]: v } };
    if (kind === 'token') {
      if (!accountCore.TOKEN_RE.test(v)) return res.json({ ok: false, error: `${name} 的內容不是長效 token（${FORMAT_TOKEN.slice(4)}）` });
      const test = await acc.testRequest(loginEnv({ [accountCore.TOKEN_VAR]: v }), { plan });
      if (!test.ok) return res.json({ ok: false, error: '實測請求失敗，沒有搬進工作台：' + maskSecrets(String(test.error || ''), plan) });
    }
    const savedAt = kind === 'token' ? await readTokenDate() : null;
    try { await keystoreCore.saveCred({ store: settings, agent: ID, kind, value: v, savedAt: savedAt || undefined, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, plan) }); }
    await setMethod(ID, kind);
    const win = platform() === 'win32';
    const canDelete = win && !!scopes.User?.[name];
    const machine = win && !!scopes.Machine?.[name];
    const hint = canDelete ? '' : machine ? `${name} 設在系統層（Machine）的環境變數：請自行移除（需要系統管理員權限）` : `要停用環境變數，請從 shell 設定檔移除 export ${name}`;
    res.json({ ok: true, kind, cred: credOut(await settings.get(), ID, kind), canDelete, machine, hint });
  };
  // 刪除環境變數（D33）：只限 Windows 的使用者層（User）。同時從這個行程的 process.env 拿掉。claude 不帶 allowed
  const claudeEnvDelete = async (req, res) => {
    const name = String(req.body?.name || '');
    if (!accountCore.AUTH_VARS.includes(name)) return res.json({ ok: false, error: '不允許的變數名稱' });
    if (platform() !== 'win32') return res.json({ ok: false, error: `請從 shell 設定檔移除 export ${name}（工作台不改 shell 設定檔）` });
    const scopes = await scopesNow();
    if (!scopes.User?.[name]) return res.json({ ok: false, error: scopes.Machine?.[name] ? `${name} 設在系統層（Machine）：請自行移除（需要系統管理員權限）` : `使用者環境變數裡沒有 ${name}` });
    try { await acc.setUserEnv(name, ''); } catch { return res.json({ ok: false, error: '刪除使用者環境變數失敗' }); }
    delete process.env[name];
    if (name === accountCore.TOKEN_VAR) await writeTokenDate(null).catch(() => {}); // 這個日期只描述環境變數裡的那個 token
    res.json({ ok: true });
  };

  // ══ codex／gemini（agentAccountDeps ＋ adapter.account）══
  const deps = agentAccountDeps;
  const cacc = { ...accountCore, ...(deps.account || {}) };
  const cks = deps.keystore || keystoreCore;
  const cplatform = () => deps.platform || process.platform;
  const launchable = deps.launchable || defaultLaunchable;
  const openTerminal = deps.openTerminal || defaultOpenTerminal;
  const adOf = (req) => agents.get(req.params.id);
  const scopesOf = (ad) => cacc.envScopes({ platform: cplatform(), read: cacc.readEnvScopes, names: ad.auth.vars });
  // 偵測到的指令（快取；啟動與「重新檢查」才重查）。PATH 先補好：codex／gemini 是 `#!/usr/bin/env node` 腳本
  const binOf = async (ad, se) => { await ensureShellPath(); const L = await launchable(ad.id, se); return L.bin ? { bin: L.bin } : { error: L.unavailable || `找不到 ${ad.requires?.cmd || ad.id} 指令` }; };

  const cliStatus = async (req, res) => {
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
    const s = cks.status();
    res.json({
      ok: true, scopeError: scopes.error || '', login,
      auth: {
        method: authMethodOf(se, id), creds: keystoreCore.credsView(se, id),
        keystore: { available: !!s.available, reason: s.reason || null }, env, platform: cplatform(),
        logout: typeof ad.account.logout === 'function', noLogout: ad.account.noLogout || null, loginHint: ad.account.login?.hint || null,
      },
    });
  };
  // 貼上 API key：只粗檢長度與字元集（不實測；要驗證用「測試連線」），存進憑證庫就選定 key（D32）。不 spawn codex login（D29）
  const cliKey = async (req, res) => {
    const id = adOf(req).id, k = String(req.body?.key || '').trim();
    try { await keystoreCore.saveCred({ store: settings, agent: id, kind: 'key', value: k, keystore: cks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, { set: { k } }) }); }
    await setMethod(id, 'key');
    res.json({ ok: true, cred: credOut(await settings.get(), id, 'key') });
  };
  // 清除：刪憑證庫那一筆，成功才清紀錄；選定的方式不變（之後新對話會擋下，直到存好或改選別的）
  const cliCredRemove = async (req, res) => {
    const id = adOf(req).id;
    if (req.body?.kind !== 'key') return res.json({ ok: false, error: '不認得的憑證項目' });
    try { await keystoreCore.removeCred({ store: settings, agent: id, kind: 'key', keystore: cks }); }
    catch (e) { return res.json({ ok: false, error: e.message }); }
    res.json({ ok: true });
  };
  // 測試連線（AC12.10）：authEnv 組的環境（＝新分頁實際會用的那份）跑一次最小請求；未就緒＝不跑。不經背景 runner
  const cliTest = async (req, res) => {
    const ad = adOf(req), id = ad.id, se = await settings.get();
    const plan = await authEnv(id, se, { store: settings, keystore: cks });
    if (plan.error) return res.json({ ok: false, error: plan.error, notReady: true });
    const b = await binOf(ad, se);
    if (b.error) return res.json({ ok: false, error: b.error });
    const env = applyAuthEnv(ad.launch({ mode: 'new', target: 'external', bin: b.bin }).env, plan);
    const t0 = Date.now();
    const r = await ad.account.test({ bin: b.bin, env, mask: (s) => maskSecrets(s, plan) });
    const ms = Date.now() - t0;
    res.json(r.ok ? { ok: true, ms, reply: maskSecrets(r.reply, plan) } : { ok: false, ms, error: maskSecrets(String(r.error || ''), plan) });
  };
  // 登入（D31）：外部終端跑登入指令（codex login／互動式 gemini）。指令由伺服器組（偵測到的 bin＋固定子指令），不收前端的字串；
  // 一律拿掉 auth.vars（拼進指令本身＋spawn 的 env，R17）。開不了（Linux、沒權限、測試環境）＝ok:false＋可複製的指令。codex／gemini 專屬
  const cliLogin = async (req, res) => {
    const ad = adOf(req), se = await settings.get();
    const command = [ad.requires?.cmd || ad.id, ...ad.account.login.args].join(' ');
    const b = await binOf(ad, se);
    if (b.error) return res.json({ ok: false, error: b.error, command });
    const argv = terminalArgv(b.bin, [...ad.account.login.args]);
    const ok = await openTerminal(os.homedir(), () => ({ bin: argv[0], args: argv.slice(1), env: cliEnv(ad.auth.vars) }), { ...(deps.openOpts || {}), unset: [...ad.auth.vars] });
    res.json({ ok: !!ok, command });
  };
  // 登出（AC12.11）：背景跑（codex logout）；環境拿掉 auth.vars。沒有登出指令的（gemini）回說明
  const cliLogout = async (req, res) => {
    const ad = adOf(req);
    if (typeof ad.account.logout !== 'function') return res.json({ ok: false, unsupported: true, error: ad.account.noLogout || `${ad.label} 沒有登出指令` });
    const b = await binOf(ad, await settings.get());
    if (b.error) return res.json({ ok: false, error: b.error });
    res.json(await ad.account.logout({ bin: b.bin, env: cliEnv(ad.auth.vars), signal: abortOnClose(res) }));
  };
  // 搬進工作台（D33）：讀最新值（Windows 登錄檔，其他平台 process.env）→ 粗檢 → 存進憑證庫與紀錄 → 選定對應的方式。不刪任何環境變數
  const cliImport = async (req, res) => {
    const ad = adOf(req), id = ad.id, name = String(req.body?.name || '');
    const kind = ad.auth.imports && Object.hasOwn(ad.auth.imports, name) ? ad.auth.imports[name] : null;
    if (!kind) return res.json({ ok: false, error: '這個環境變數沒有對應的登入方式' });
    const scopes = await scopesOf(ad);
    const scope = SCOPES.find((s) => scopes[s]?.[name]);
    const v = scope ? String(scopes[scope][name]).trim() : '';
    if (!v) return res.json({ ok: false, error: `環境裡沒有 ${name}` });
    try { await keystoreCore.saveCred({ store: settings, agent: id, kind, value: v, keystore: cks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, { set: { [name]: v } }) }); }
    await setMethod(id, kind);
    const win = cplatform() === 'win32';
    const canDelete = win && !!scopes.User?.[name], machine = win && !!scopes.Machine?.[name];
    const hint = canDelete ? '' : machine ? `${name} 設在系統層（Machine）的環境變數：請自行移除（需要系統管理員權限）` : `要停用環境變數，請從 shell 設定檔移除 export ${name}`;
    res.json({ ok: true, kind, cred: credOut(await settings.get(), id, kind), canDelete, machine, hint });
  };
  // 刪除環境變數（D33）：只限 Windows 的使用者層（User），同時從這個行程的 process.env 拿掉
  const cliEnvDelete = async (req, res) => {
    const ad = adOf(req), name = String(req.body?.name || '');
    if (!credVars(ad).includes(name)) return res.json({ ok: false, error: '不允許的變數名稱' });
    if (cplatform() !== 'win32') return res.json({ ok: false, error: `請從 shell 設定檔移除 export ${name}（工作台不改 shell 設定檔）` });
    const scopes = await scopesOf(ad);
    if (!scopes.User?.[name]) return res.json({ ok: false, error: scopes.Machine?.[name] ? `${name} 設在系統層（Machine）：請自行移除（需要系統管理員權限）` : `使用者環境變數裡沒有 ${name}` });
    try { await cacc.setUserEnv(name, '', { allowed: credVars(ad) }); } catch { return res.json({ ok: false, error: '刪除使用者環境變數失敗' }); }
    delete process.env[name];
    res.json({ ok: true });
  };

  // ── 路由表（新路徑與舊別名同一個 handler）──
  route('get', '', { claude: claudeStatus, cli: cliStatus });
  route('post', '/token', { claude: claudeToken });
  route('post', '/key', { claude: claudeKey, cli: cliKey });
  route('post', '/cred-remove', { claude: claudeCredRemove, cli: cliCredRemove });
  route('post', '/test', { claude: claudeTest, cli: cliTest });
  route('post', '/open', { claude: claudeOpen });
  route('post', '/login', { cli: cliLogin });
  route('post', '/logout', { claude: claudeLogout, cli: cliLogout });
  route('post', '/import', { claude: claudeImport, cli: cliImport });
  route('post', '/env-delete', { claude: claudeEnvDelete, cli: cliEnvDelete });
}

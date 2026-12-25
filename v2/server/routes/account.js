// Claude 的帳號區（T-002 R16 的 Claude、R17、R18、D32、D33；舊「設定 → 帳號」頁的後端，從 misc.js 搬來）。細節見 docs/AI/agents-auth.md。
// - GET /api/account：登入狀態、選定的登入方式、憑證庫紀錄（只有 { set, tail, savedAt }）、外部設定（環境變數）。**不讀系統憑證庫**（AC14.5）。
// - 寫入類（存／換／清金鑰、搬進工作台、刪除環境變數、測試連線、登入、申請、登出）只限本機入口：遠端裝置一律 403（AC14.6）。
// - 金鑰原文只在「貼上」那一次經過這裡：先實測（token）或粗檢（key），成功才存進憑證庫；不回前端、不記 log、不寫工作台的檔。
import fsp from 'node:fs/promises';
import { settings } from '../../core/settings.js';
import { featureGate } from '../../core/agents/gate.js';
import { abortOnClose } from '../../core/cliquery.js';
import * as agents from '../../core/agents/index.js';
import * as accountCore from '../../core/account.js';
import * as keystoreCore from '../../core/keystore.js';
import { authEnv, applyAuthEnv, authMethodOf, maskSecrets } from '../../core/agents/auth.js';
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
// 「外部設定」裡可以「搬進工作台」的變數 → 存成哪一種（claude adapter 的 auth.imports；ANTHROPIC_AUTH_TOKEN 沒有對應）
const importsOf = () => agents.get(ID)?.auth?.imports || {};

/**
 * deps 可注入（agent-account.test.js）：account＝core/account.js 的那幾個函式（readEnvScopes／setUserEnv／testRequest／authStatus／
 * openExternal／logout／countClaudeProcs）、keystore（get／set／del／status）、platform、prefs（prefs.json 的路徑）
 */
export default function mount(app, { isRemote = () => false, accountDeps = {} } = {}) {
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
  const setMethod = (kind) => settings.update((d) => { d.agents[ID] = { ...d.agents[ID], authMethod: kind }; });
  // 新分頁的環境（同一個 launch 的 env，再套登入方式）：測試連線測的就是新分頁實際會用的那份（AC13.1）
  const tabEnv = () => agents.get(ID).launch({ mode: 'new', target: 'external' }).env;
  const loginEnv = (extra) => acc.envFor('login', { User: {}, Machine: {} }, extra);
  const credOut = (se, kind) => keystoreCore.credsView(se, ID)[kind];

  app.use('/api/account', featureGate('account', () => settings.get())); // claude 專屬（#86）：codex 分頁的請求回 unsupported
  app.use('/api/account', (req, res, next) => (isRemote(req) && req.method !== 'GET' ? res.status(403).json({ ok: false, error: LOCAL_ONLY }) : next()));

  app.get('/api/account', async (req, res) => {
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
    for (const name of accountCore.AUTH_VARS) for (const scope of ['User', 'Machine', 'Process']) {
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
  });

  // 貼上長效 token：先用這組 token 實測一次 haiku（用剛貼上的值，不讀憑證庫），成功才存進系統憑證庫；存好就選定 token（D32）
  app.post('/api/account/token', async (req, res) => {
    const t = String(req.body?.token || '').trim();
    if (!accountCore.TOKEN_RE.test(t)) return res.json({ ok: false, error: FORMAT_TOKEN });
    const plan = { set: { [accountCore.TOKEN_VAR]: t } };
    const test = await acc.testRequest(loginEnv({ [accountCore.TOKEN_VAR]: t }), { plan });
    if (!test.ok) return res.json({ ok: false, error: '實測請求失敗，未儲存：' + maskSecrets(String(test.error || ''), plan) });
    try { await keystoreCore.saveCred({ store: settings, agent: ID, kind: 'token', value: t, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, plan) }); } // KeystoreError 是固定文字；照樣遮（與 /import 一致）
    await setMethod('token');
    res.json({ ok: true, cred: credOut(await settings.get(), 'token') });
  });
  // 貼上 API key：只粗檢長度與字元集（不實測；要驗證用「測試連線」），存好就選定 key
  app.post('/api/account/key', async (req, res) => {
    const k = String(req.body?.key || '').trim();
    try { await keystoreCore.saveCred({ store: settings, agent: ID, kind: 'key', value: k, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: maskSecrets(e.message, { set: { k } }) }); }
    await setMethod('key');
    res.json({ ok: true, cred: credOut(await settings.get(), 'key') });
  });
  // 移除（token）／清除（key）：刪憑證庫那一筆，成功才清紀錄；選定的方式不變（之後新對話會擋下，直到存好或改選別的）
  app.post('/api/account/cred-remove', async (req, res) => {
    const kind = req.body?.kind === 'token' ? 'token' : req.body?.kind === 'key' ? 'key' : null;
    if (!kind) return res.json({ ok: false, error: '不認得的憑證項目' });
    try { await keystoreCore.removeCred({ store: settings, agent: ID, kind, keystore: ks }); }
    catch (e) { return res.json({ ok: false, error: e.message }); }
    res.json({ ok: true });
  });

  // 測試連線（AC12.10）：用 authEnv 組的環境（＝新分頁會用的那份）跑一次最小請求；未就緒＝不跑。回覆與錯誤遮掉注入的金鑰
  app.post('/api/account/test', async (req, res) => {
    const se = await settings.get();
    const plan = await authEnv(ID, se, { store: settings, keystore: ks });
    if (plan.error) return res.json({ ok: false, error: plan.error, notReady: true });
    const t0 = Date.now();
    const r = await acc.testRequest(applyAuthEnv(tabEnv(), plan), { plan });
    const ms = Date.now() - t0;
    res.json(r.ok ? { ok: true, ms, reply: maskSecrets(r.reply, plan) } : { ok: false, ms, error: maskSecrets(String(r.error || ''), plan) });
  });

  // 登入（claude auth login）／申請（setup-token）：外部終端；選定了登入方式時指令前面清掉 claude 的憑證變數（R17、AC13.7）
  // 選定了登入方式才清變數（未指定＝外部終端與改動前相同，D31「Windows 位元組不變」）
  app.post('/api/account/open', async (req, res) => {
    const unset = authMethodOf(await settings.get(), ID) ? [...accountCore.AUTH_VARS] : [];
    res.json({ ok: await acc.openExternal(req.body?.kind === 'login' ? 'login' : 'setup-token', { ...(accountDeps.openOpts || {}), unset }) });
  });
  // 登出（AC12.11）：背景跑 claude auth logout，環境拿掉憑證變數
  app.post('/api/account/logout', async (req, res) => res.json(await acc.logout({ signal: abortOnClose(res) })));

  // 搬進工作台（D33、AC14.7、AC14.8）：讀最新值（Windows 讀登錄檔，其他平台 process.env）→ 格式檢查（token 再實測一次）→ 存進憑證庫與紀錄
  // → 選定對應的方式。不刪任何環境變數：Windows User 層回 canDelete，由前端問使用者；Machine 層與其他平台只給說明
  app.post('/api/account/import', async (req, res) => {
    const name = String(req.body?.name || '');
    const kind = Object.hasOwn(importsOf(), name) ? importsOf()[name] : null;
    if (!kind) return res.json({ ok: false, error: '這個環境變數沒有對應的登入方式' });
    const scopes = await scopesNow();
    const scope = ['User', 'Machine', 'Process'].find((s) => scopes[s]?.[name]);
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
    await setMethod(kind);
    const win = platform() === 'win32';
    const canDelete = win && !!scopes.User?.[name];
    const machine = win && !!scopes.Machine?.[name];
    const hint = canDelete ? '' : machine ? `${name} 設在系統層（Machine）的環境變數：請自行移除（需要系統管理員權限）` : `要停用環境變數，請從 shell 設定檔移除 export ${name}`;
    res.json({ ok: true, kind, cred: credOut(await settings.get(), kind), canDelete, machine, hint });
  });
  // 刪除環境變數（D33）：只限 Windows 的使用者層（User）。同時從這個行程的 process.env 拿掉（之後 App 開的子行程不再繼承）
  app.post('/api/account/env-delete', async (req, res) => {
    const name = String(req.body?.name || '');
    if (!accountCore.AUTH_VARS.includes(name)) return res.json({ ok: false, error: '不允許的變數名稱' });
    if (platform() !== 'win32') return res.json({ ok: false, error: `請從 shell 設定檔移除 export ${name}（工作台不改 shell 設定檔）` });
    const scopes = await scopesNow();
    if (!scopes.User?.[name]) return res.json({ ok: false, error: scopes.Machine?.[name] ? `${name} 設在系統層（Machine）：請自行移除（需要系統管理員權限）` : `使用者環境變數裡沒有 ${name}` });
    try { await acc.setUserEnv(name, ''); } catch { return res.json({ ok: false, error: '刪除使用者環境變數失敗' }); }
    delete process.env[name];
    if (name === accountCore.TOKEN_VAR) await writeTokenDate(null).catch(() => {}); // 這個日期只描述環境變數裡的那個 token
    res.json({ ok: true });
  });
}

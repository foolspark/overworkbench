// 系統憑證庫（T-002 R18）：Agent 頁貼上的 API key 與 Claude 長效 token 存在作業系統的憑證庫，不存工作台的任何檔。
// 後端：macOS 登入鑰匙圈（/usr/bin/security）、Windows 認證管理員（powershell.exe 5.1＋WinRT PasswordVault）、Linux libsecret（secret-tool）；
// 測試與自檢走 CC_KEYSTORE_BIN 指向的假指令（v2/test/fake-keystore.cjs）。細節與待實測項目（Q15）見 docs/AI/agents-auth.md。
// 不變量：金鑰原文不上任何子行程的命令列（只走 stdin 或環境變數 CC_V）、不寫檔、不進 log；錯誤只回固定文字＋結束碼（後端的 stderr 一律不往外帶）。
// fail-closed：設了 CC_HOME 或 CC_BOOT_TEST 而沒設 CC_KEYSTORE_BIN＝不可用，真的 security／powershell／secret-tool 一次都不 spawn。
import fs from 'node:fs';
import path from 'node:path';
import { runTracked } from './cliquery.js';
import { AGENT_ID_RE } from './agents/gate.js';

export const SERVICE = 'overworkbench';
// 舊版的服務名：讀取時新的沒有才退回讀它；寫入只寫新的（舊的留著不動，讀取優先讀新的；少一次 spawn，macOS 也少一次授權視窗）；刪除兩邊都刪
export const LEGACY_SERVICE = 'cc-workbench';
export const KINDS = ['token', 'key'];
const VALUE_RE = /^[A-Za-z0-9._~+/=-]{8,4096}$/; // 白名單：不含引號、空白、反斜線、換行，拼進 security -i 那一行也不必跳脫
const TIMEOUT = 30000; // 可能要等使用者在系統的授權視窗按「允許」（macOS，待 Q15a）
const NOT_FOUND = 44; // 「沒有這一筆」：security 的結束碼；Windows 腳本與假指令比照

export class KeystoreError extends Error {
  constructor(code, message) { super(message); this.name = 'KeystoreError'; this.code = code; }
}
const fail = (code, msg) => { throw new KeystoreError(code, msg); };
const BAD_VALUE = '金鑰格式不對：只能包含英數字與 . _ ~ + / = -，長度 8～4096 字元';
const BAD_ACCOUNT = '不認得的憑證項目';
const NO_RESULT = { code: -1, out: '', err: '' };

export const validValue = (v) => typeof v === 'string' && VALUE_RE.test(v);
// 帳號名稱 <agent>:<kind>（claude:token、claude:key、codex:key、gemini:key）；會拼進 security -i 的那一行，所以嚴格驗
export function validAccount(a) {
  if (typeof a !== 'string') return false;
  const i = a.indexOf(':');
  return i > 0 && AGENT_ID_RE.test(a.slice(0, i)) && KINDS.includes(a.slice(i + 1));
}
export const accountOf = (agent, kind) => `${agent}:${kind}`;
export const labelOf = (account) => `overworkbench (${account})`;

// Windows：腳本是固定的純 ASCII 常數（PS 5.1 會把非 ASCII 解壞），服務名、帳號、值一律經環境變數 CC_S／CC_A／CC_V 進去。
// Retrieve 找不到會丟例外（HRESULT 0x80070490 = -2147023728）→ 結束碼 44；其他例外只寫固定的 'failed' 到 stderr、結束碼 1。
// PasswordVault 在非封裝的桌面程式能不能用、Add 同名是否覆蓋，待 Q15b；不行時改 CredWriteW／CredReadW（P/Invoke），不做執行期自動退路。
const WIN_PRE = "$ErrorActionPreference='Stop';try{[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime];$v=New-Object Windows.Security.Credentials.PasswordVault;";
const WIN_FIND = "function F{try{return $v.Retrieve($env:CC_S,$env:CC_A)}catch{$x=$_.Exception;if($x.InnerException){$x=$x.InnerException};if($x.HResult -eq -2147023728){return $null};throw}};$c=F;";
const WIN_POST = "}catch{[Console]::Error.Write('failed');exit 1}";
export const WIN_SCRIPTS = {
  set: WIN_PRE + '$v.Add((New-Object Windows.Security.Credentials.PasswordCredential($env:CC_S,$env:CC_A,$env:CC_V)))' + WIN_POST,
  get: WIN_PRE + WIN_FIND + 'if($c -eq $null){exit 44};$c.RetrievePassword();[Console]::Out.Write($c.Password)' + WIN_POST,
  del: WIN_PRE + WIN_FIND + 'if($c -ne $null){$v.Remove($c)}' + WIN_POST,
};

// 每個後端：cmd(op, account, value, ctx) → { bin, args, stdin, env }（值只出現在 stdin 或 env.CC_V）；
// notFound(r)＝這次結果是「沒有這一筆」；setOk(r)＝寫入成功（預設看結束碼）
const isJs = (bin) => /\.(c|m)?js$/i.test(bin);
const byExit44 = (r) => r.code === NOT_FOUND;
const exit0 = (r) => r.code === 0;
const BACKENDS = {
  // 假指令：<bin> get|set|del <服務> <帳號>，值只從 stdin 進
  fake: { notFound: byExit44, setOk: exit0, cmd: (op, account, value, ctx) => {
    const bin = ctx.env.CC_KEYSTORE_BIN;
    const node = isJs(bin);
    return {
      bin: node ? process.execPath : bin, args: [...(node ? [bin] : []), op, ctx.service, account], stdin: op === 'set' ? value : '',
      env: node && process.versions.electron ? { ...ctx.env, ELECTRON_RUN_AS_NODE: '1' } : ctx.env, // Electron 裡 execPath 是 Electron 本身（同 quota.js）
    };
  } },
  // security -i 裡的子指令失敗時整體結束碼是否非 0 待 Q15a：寧可誤判失敗（看得到、可重試），也不把沒寫進去的金鑰記成已存 → stderr 有字也算失敗
  macos: { notFound: byExit44, setOk: (r) => r.code === 0 && !String(r.err || '').trim(), cmd: (op, account, value, ctx) => {
    const base = ['-s', ctx.service, '-a', account];
    if (op === 'set') return { bin: '/usr/bin/security', args: ['-i'], stdin: `add-generic-password -U -s ${ctx.service} -a ${account} -l "${labelOf(account)}" -w "${value}"\n`, env: ctx.env };
    if (op === 'get') return { bin: '/usr/bin/security', args: ['find-generic-password', ...base, '-w'], stdin: '', env: ctx.env };
    return { bin: '/usr/bin/security', args: ['delete-generic-password', ...base], stdin: '', env: ctx.env };
  } },
  windows: { notFound: byExit44, setOk: exit0, cmd: (op, account, value, ctx) => ({
    bin: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPTS[op]], stdin: '',
    env: { ...ctx.env, CC_S: ctx.service, CC_A: account, ...(op === 'set' ? { CC_V: value } : {}) },
  }) },
  // secret-tool lookup 找不到＝結束碼 1 且沒有任何輸出（或結束碼 0 但沒輸出）
  linux: { notFound: (r) => (r.code === 1 && !r.out && !r.err) || (r.code === 0 && !String(r.out || '').trim()), setOk: exit0, cmd: (op, account, value, ctx) => {
    const attrs = ['service', ctx.service, 'account', account];
    if (op === 'set') return { bin: 'secret-tool', args: ['store', `--label=${labelOf(account)}`, ...attrs], stdin: value, env: ctx.env }; // 不加換行：非 tty 時 secret-tool 整段 stdin 都當值
    return { bin: 'secret-tool', args: [op === 'get' ? 'lookup' : 'clear', ...attrs], stdin: '', env: ctx.env };
  } },
};

// 只給 Linux 分支用：一律照 POSIX 的分隔與路徑（測試在別的平台注入 platform:'linux' 時也算得對）
function onPath(name, env, exists) {
  for (const dir of String(env.PATH || '').split(':')) if (dir && exists(path.posix.join(dir, name))) return true;
  return false;
}

// platform／env／run／exists 可注入（測試）；env 每次呼叫才讀。run 的形狀同 cliquery.runTracked：(bin, args, { env, stdin, timeout }) → { code, out, err }
export function createKeystore({ platform = () => process.platform, env = () => process.env, run = runTracked, exists = fs.existsSync, timeout = TIMEOUT } = {}) {
  const val = (x) => (typeof x === 'function' ? x() : x);
  // 後端只在這裡選，順序固定：假指令 → 測試模式（fail-closed）→ 平台
  function status() {
    const e = val(env) || {}, p = val(platform);
    if (e.CC_KEYSTORE_BIN) return { available: true, backend: 'fake', reason: null };
    if (e.CC_HOME || e.CC_BOOT_TEST) return { available: false, backend: null, reason: 'test-mode' };
    if (p === 'darwin') return exists('/usr/bin/security') ? { available: true, backend: 'macos', reason: null } : { available: false, backend: null, reason: 'no-security' };
    if (p === 'win32') return { available: true, backend: 'windows', reason: null };
    if (p === 'linux') {
      // 只看 secret-tool 在不在、有沒有 D-Bus session，不 spawn（探測查詢在鑰匙圈鎖著時可能跳解鎖視窗）。
      // 有 D-Bus 但沒有 Secret Service 的情形要實際存取才知道（錯誤文字待 Q15c），那時 set／get 回寫入／讀取失敗
      if (!onPath('secret-tool', e, exists)) return { available: false, backend: null, reason: 'no-secret-tool' };
      const bus = e.DBUS_SESSION_BUS_ADDRESS || (e.XDG_RUNTIME_DIR && exists(path.posix.join(e.XDG_RUNTIME_DIR, 'bus')));
      return bus ? { available: true, backend: 'linux', reason: null } : { available: false, backend: null, reason: 'no-dbus' };
    }
    return { available: false, backend: null, reason: 'unsupported' };
  }

  // 唯一的 spawn 咽喉：不可用、帳號或值不合格都在這裡擋下、不 spawn
  const OP_TEXT = { set: '寫入', get: '讀取', del: '刪除' };
  async function exec(op, account, value, service = SERVICE) {
    if (!validAccount(account)) fail('invalid', BAD_ACCOUNT);
    if (op === 'set' && !validValue(value)) fail('invalid', BAD_VALUE);
    const st = status();
    if (!st.available) fail('unavailable', '這台沒有可用的系統憑證庫');
    const be = BACKENDS[st.backend];
    const cmd = be.cmd(op, account, value, { env: val(env) || {}, service });
    let r;
    try { r = await run(cmd.bin, cmd.args, { env: cmd.env, stdin: cmd.stdin, timeout }); }
    catch { r = NO_RESULT; }
    return { r: r || NO_RESULT, be, opName: OP_TEXT[op] };
  }
  // 固定文字＋結束碼；r.err（可能回顯了值）與 r.out 都不帶、也不記錄
  const backendError = (opName, r) => new KeystoreError('backend', `系統憑證庫${opName}失敗（結束碼 ${Number.isInteger(r.code) ? r.code : -1}）`);

  return {
    status,
    available: async () => status().available,
    // 寫入（同名覆蓋）。成功 resolve undefined；失敗 throw KeystoreError
    async set(account, value) {
      const { r, be, opName } = await exec('set', account, value);
      if (!be.setOk(r)) throw backendError(opName, r);
    },
    // 讀出：有＝字串、沒有這一筆＝null；其他失敗（鎖住、逾時、拒絕）throw，呼叫端不可當成「沒有」
    async get(account) {
      for (const service of [SERVICE, LEGACY_SERVICE]) {
        const { r, be, opName } = await exec('get', account, undefined, service);
        if (be.notFound(r)) continue;
        if (r.code !== 0) throw backendError(opName, r);
        const v = String(r.out || '').trim();
        if (!validValue(v)) throw new KeystoreError('backend', '系統憑證庫讀回的內容不是有效的金鑰');
        return v;
      }
      return null;
    },
    // 刪除（新舊服務名都刪）；本來就沒有也算成功
    async del(account) {
      for (const service of [SERVICE, LEGACY_SERVICE]) {
        const { r, be, opName } = await exec('del', account, undefined, service);
        if (r.code !== 0 && !be.notFound(r)) throw backendError(opName, r);
      }
    },
  };
}

const ks = createKeystore();
export const status = () => ks.status();
export const available = () => ks.available();
export const get = (account) => ks.get(account);
export const set = (account, value) => ks.set(account, value);
export const del = (account) => ks.del(account);

// ── agents[id].creds：末 4 碼與儲存日期（不是金鑰；使用者同意寫設定檔）。store＝settings Store（core/settings.js），由呼叫端傳入 ──
export const credRecord = (value, savedAt = new Date().toISOString()) => ({ tail: value.slice(-4), savedAt });
// 給前端的形狀：每個 kind 一份 { set, tail, savedAt }（沒存＝{ set:false }）；只看設定檔，不讀憑證庫
export function credsView(se, agent) {
  const c = se?.agents?.[agent]?.creds || {};
  const out = {};
  for (const k of KINDS) out[k] = c[k] ? { set: true, tail: c[k].tail, savedAt: c[k].savedAt } : { set: false };
  return out;
}
const setRecord = (store, agent, kind, rec) => store.update((d) => {
  const a = d.agents[agent] || {};
  const creds = { ...(a.creds || {}) };
  if (rec) creds[kind] = rec; else delete creds[kind];
  d.agents[agent] = { ...a, creds };
});
const checkKind = (agent, kind) => { if (!validAccount(accountOf(agent, kind))) fail('invalid', BAD_ACCOUNT); };
// 存（或更換）：先寫憑證庫，成功才換紀錄（失敗＝舊值與舊紀錄照用）。savedAt 可指定（遷移沿用 prefs.json 的 accountTokenSetAt）
export async function saveCred({ store, agent, kind, value, savedAt, keystore = ks }) {
  checkKind(agent, kind);
  if (!validValue(value)) fail('invalid', BAD_VALUE);
  await keystore.set(accountOf(agent, kind), value);
  const rec = credRecord(value, savedAt && Number.isFinite(Date.parse(savedAt)) ? savedAt : undefined);
  await setRecord(store, agent, kind, rec);
  return { set: true, ...rec };
}
// 清除：刪憑證庫那一筆，成功才清紀錄
export async function removeCred({ store, agent, kind, keystore = ks }) {
  checkKind(agent, kind);
  await keystore.del(accountOf(agent, kind));
  await setRecord(store, agent, kind, null);
  return { set: false };
}
// 只清紀錄：紀錄說有、憑證庫裡卻讀不到（get 回 null，使用者在系統裡自己刪了；AC14.9）。不碰憑證庫
export async function forgetCred({ store, agent, kind }) {
  checkKind(agent, kind);
  await setRecord(store, agent, kind, null);
  return { set: false };
}

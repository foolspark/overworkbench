// 遠端存取插件（spec T-001）：嚴格開關、Tailscale 身分、遠端請求檢查、裝置 cookie 驗證。
// 這裡不認「請求是不是遠端」：那只由 server 依「從哪個 listener 進來」決定（D5），不看 Host 或 header。
// 任何一步拿不到資料或出錯都當拒絕（fail closed）。
import path from 'node:path';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import net from 'node:net';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { DATA_DIR } from './paths.js';
import { Store, writeTextAtomic } from './store.js';
import { ensureShellPath } from './claude.js';
import { runTree } from './cliquery.js';

export const PLUGIN_ID = 'remote';
export const PUBLIC_PORT = 8443;            // tailscale serve 的對外 HTTPS 埠（D2）
export const COOKIE = 'cc_device';
export const PAIR_PATH = '/remote/pair';
export const REMOTE_DIR = path.join(DATA_DIR, 'remote');
export const DEVICES_FILE = path.join(REMOTE_DIR, 'devices.json');

// 只認明確的 true（D6）：不走通用 isOn，pluginBase:'full' 不會讓它變成開
export const enabled = (se) => se?.plugins?.[PLUGIN_ID] === true;

// ── tailscale 指令 ──────────────────────────────────────────────
// 候選清單（純函式，AC5.8）：每一項是 [執行檔, ...前置參數]，依序試到第一個存在的。
// CC_TAILSCALE_BIN 可指定指令；指向 .js／.cjs／.mjs（測試用假 tailscale）時用目前的 node 執行，與 SP_CLAUDE_BIN 同慣例。
export function tailscaleCandidates({ platform = process.platform, env = process.env, node = process.execPath } = {}) {
  const forced = env.CC_TAILSCALE_BIN;
  if (forced) return [/\.(c|m)?js$/i.test(forced) ? [node, forced] : [forced]];
  if (platform === 'win32') return [['tailscale.exe'], [path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]];
  if (platform === 'darwin') return [['tailscale'], ['/usr/local/bin/tailscale'], ['/Applications/Tailscale.app/Contents/MacOS/Tailscale']];
  return [['tailscale']];
}

// 子行程的執行與整組終止用 core/cliquery.js 的 runTree（/usr/local/bin/tailscale 是 sh 包裝腳本，只殺它會留下真正的行程，S1 實測）。
// track:false：不進 cliquery 的 killAll，`tailscale serve` 的收尾由 remoteCtl.down() 負責（docs/AI/remote.md）。
// 所有 tailscale 呼叫都走這裡（閘門的身分查詢、serve 管理）：依候選清單試到第一個存在的，都找不到回 notFound。
let tsFound = null; // 預設清單裡上次找到的那一個
export async function execTailscale(args, opts = {}) {
  const forced = !!process.env.CC_TAILSCALE_BIN || !!opts.candidates; // opts.candidates：測試用，直接給候選清單
  if (!forced) await ensureShellPath(); // Finder 啟動的 GUI app 只有精簡 PATH
  const list = opts.candidates || tailscaleCandidates();
  const order = !forced && tsFound ? [tsFound, ...list.filter((c) => c[0] !== tsFound[0])] : list;
  let last = { code: -1, out: '', err: '找不到 tailscale 指令', notFound: true };
  for (const cand of order) {
    const [bin, ...pre] = cand;
    // 以「目前的 node」跑假指令時，在 Electron 裡 execPath 是 Electron 本身：要它當 node 用
    const env = bin === process.execPath && process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
    last = await runTree(bin, [...pre, ...args], { ...opts, env, track: false });
    if (!last.notFound) { if (!forced) tsFound = cand; return last; }
  }
  if (!forced) tsFound = null;
  return last;
}

// DNS 名稱（已去掉結尾的點、轉小寫）合不合格。組成網址、交給瀏覽器開之前一律先過這一條。
const DNS_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const dnsOf = (node) => (node && typeof node.DNSName === 'string' ? node.DNSName.replace(/\.+$/, '').toLowerCase() : '');
// 畫面上顯示的電腦名稱：HostName（作業系統的電腦名稱，可能含空白與引號，顯示端要自己跳脫）；空的退回 DNS 名稱第一段
const nodeName = (node, dnsName) => (typeof node.HostName === 'string' && node.HostName.trim() ? node.HostName.trim().slice(0, 80) : dnsName.split('.')[0]);

// `tailscale status --json` 的輸出 → { dnsName, login, name }；缺任何一項回 null。DNSName 結尾的點要去掉（S1 實測）。
export function parseIdentity(out) {
  let j; try { j = JSON.parse(out); } catch { return null; }
  const self = j && j.Self;
  if (!self || typeof self.DNSName !== 'string') return null;
  const dnsName = dnsOf(self);
  const u = j.User && j.User[String(self.UserID)];
  const login = u && typeof u.LoginName === 'string' ? u.LoginName.trim().toLowerCase() : '';
  if (!DNS_RE.test(dnsName) || !login) return null;
  return { dnsName, login, name: nodeName(self, dnsName) };
}
export async function readIdentity(exec = execTailscale) {
  const r = await exec(['status', '--json']);
  return r && r.code === 0 ? parseIdentity(r.out) : null;
}

// ── 遠端請求檢查（純函式）──────────────────────────────────────
// 通過回 null，否則回原因。Host 必須是「本機 DNS 名稱＋對外埠」、帶 Origin 時必須同源 https、
// Tailscale-User-Login 必須等於本機登入帳號（R2、R8）。
export function checkRequest(headers, identity, publicPort = PUBLIC_PORT) {
  if (!identity || !identity.dnsName || !identity.login) return 'no-identity';
  const want = `${identity.dnsName}:${publicPort}`;
  const host = typeof headers.host === 'string' ? headers.host.toLowerCase() : '';
  if (host !== want && !(publicPort === 443 && host === identity.dnsName)) return 'host';
  const o = headers.origin;
  if (o !== undefined) {
    if (typeof o !== 'string') return 'origin';
    let u; try { u = new URL(o); } catch { return 'origin'; }
    if (u.protocol !== 'https:' || `${u.hostname}:${u.port || 443}` !== `${identity.dnsName}:${publicPort}`) return 'origin';
  }
  const login = headers['tailscale-user-login'];
  if (typeof login !== 'string' || login.trim().toLowerCase() !== identity.login) return 'login';
  return null;
}

export function cookieOf(header, name = COOKIE) {
  if (typeof header !== 'string') return '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

// ── 已配對裝置 ──────────────────────────────────────────────────
// devices.json 只存 cookie 的雜湊（AC4.1）：檔案外流也換不回 cookie。
export const hashCookie = (v) => createHash('sha256').update(String(v)).digest('hex');
export const COOKIE_MAX_AGE = 400 * 24 * 3600;  // 秒；400 天（D11），也是瀏覽器願意保留的上限
export const TOUCH_MS = 60 * 1000;              // 續期與 lastUsedAt 每個裝置最多每分鐘寫一次
const MAX_DEVICES = 200;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
function normalizeDevices(d) {
  const list = (d && Array.isArray(d.devices) ? d.devices : []).filter((x) => x && /^[0-9a-f]{64}$/.test(x.hash) && typeof x.id === 'string' && x.id)
    .map((x) => ({ id: str(x.id, 64), hash: x.hash, name: str(x.name, 80), createdAt: Number(x.createdAt) || 0, lastUsedAt: Number(x.lastUsedAt) || 0 }));
  return { version: 1, devices: list.slice(0, MAX_DEVICES) };
}
export const devices = new Store(DEVICES_FILE, normalizeDevices);
// cookie 值 → 裝置（不含 hash），找不到回 null
export async function findDevice(cookieValue) {
  if (typeof cookieValue !== 'string' || cookieValue.length < 16 || cookieValue.length > 256) return null;
  const h = hashCookie(cookieValue);
  const d = (await devices.get()).devices.find((x) => x.hash === h);
  return d ? { id: d.id, name: d.name } : null;
}
// 設定頁的裝置清單用：不帶 hash
export async function listDevices() {
  return (await devices.get()).devices.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt }));
}
// 撤銷（AC4.3）：從 devices.json 移除，回傳有沒有真的移掉。Store 以記憶體為真相，寫完後 findDevice 立刻查不到；
// 已連上的 WS 由 server 另外中斷。
export async function removeDevice(id) {
  let hit = false;
  await devices.update((d) => { const n = d.devices.length; d.devices = d.devices.filter((x) => x.id !== id); hit = d.devices.length < n; });
  // Store 寫入前會把舊檔留成 .bak（主檔壞掉時的退路）：裡面還有剛撤銷的裝置，換成撤銷後的內容，免得之後從備份復活
  if (hit) await fsp.copyFile(DEVICES_FILE, DEVICES_FILE + '.bak').catch(() => {});
  return hit;
}
// user agent → 清單上看得懂的名稱（例「iPhone · Safari」）；不要求使用者輸入（D11）
export function deviceName(ua) {
  const s = typeof ua === 'string' ? ua : '';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows' : /Macintosh|Mac OS X/.test(s) ? 'Mac' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : '';
  const br = /Edg(e|A|iOS)?\//.test(s) ? 'Edge' : /Firefox\/|FxiOS\//.test(s) ? 'Firefox' : /SamsungBrowser\//.test(s) ? 'Samsung Internet' : /OPR\//.test(s) ? 'Opera' : /Chrome\/|CriOS\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ') || '未知裝置';
}
// 配對成功：產生裝置 cookie（256-bit 亂數），只把雜湊寫進 devices.json；cookie 原文只回給呼叫端放進 Set-Cookie
export async function addDevice({ userAgent = '', now = Date.now() } = {}) {
  const cookie = randomBytes(32).toString('base64url');
  const dev = { id: randomBytes(8).toString('hex'), hash: hashCookie(cookie), name: deviceName(userAgent), createdAt: now, lastUsedAt: now };
  // 滿了就先擠掉最久沒用的：新裝置一定寫得進去，不會發出一個驗不過的 cookie
  // evicted：被擠掉的裝置 id，呼叫端要把它們還連著的 WS 切掉
  let evicted = [];
  await devices.update((d) => {
    if (d.devices.length >= MAX_DEVICES) {
      const keep = [...d.devices].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, MAX_DEVICES - 1);
      evicted = d.devices.filter((x) => !keep.includes(x)).map((x) => x.id);
      d.devices = keep;
    }
    d.devices.push(dev);
  });
  return { cookie, device: { id: dev.id, name: dev.name }, evicted };
}
// HttpOnly：頁面腳本讀不到；Secure：只走 https（遠端一律經 tailscale serve 的 https）；SameSite=Strict：別的網站帶不出去
export const cookieHeader = (value) => `${COOKIE}=${value}; Max-Age=${COOKIE_MAX_AGE}; Path=/; HttpOnly; Secure; SameSite=Strict`;
// 記下裝置「最後使用時間」。每個裝置每 TOUCH_MS 最多寫一次檔（靜態檔、輪詢 API 都會經過這裡）；
// 回 true 表示這次有寫，呼叫端順便重發 cookie 續期（同一個節流）。
export function createToucher({ now = Date.now, every = TOUCH_MS } = {}) {
  const last = new Map();
  return function touch(id) {
    const t = now();
    if (last.has(id) && t - last.get(id) < every) return false;
    last.set(id, t);
    devices.update((d) => { const x = d.devices.find((v) => v.id === id); if (x) x.lastUsedAt = t; }).catch(() => {});
    return true;
  };
}

// ── 配對碼 ──────────────────────────────────────────────────────
// 128-bit 亂數、5 分鐘過期、只能用一次、只存在記憶體（重啟就作廢）；同時只有一組有效，再產生就換掉舊的。
// 同一組另附 8 字元短碼給電腦手打（強度的理由見 spec D14）。
// 連續失敗 maxFails 次就暫停所有配對 lockMs：遠端請求全都來自 127.0.0.1，分不出來源，所以是全域的（AC4.2）。
// 暫停期間連正確的碼也不收（也不消耗它）。now 可注入，測試不必真的等。
export const PAIR_TTL = 5 * 60 * 1000;
const SHORT_ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 去掉 0 O 1 I L
const SHORT_LEN = 8;
const newShort = () => Array.from({ length: SHORT_LEN }, () => SHORT_ABC[randomInt(SHORT_ABC.length)]).join('');
export const formatShort = (s) => `${s.slice(0, 4)}-${s.slice(4)}`;
const typedShort = (s) => s.replace(/[\s-]/g, '').toUpperCase();
export function createPairing({ now = Date.now, ttl = PAIR_TTL, maxFails = 5, lockMs = 60 * 1000 } = {}) {
  let cur = null, fails = 0, lockedUntil = 0;
  const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
  return {
    issue() { cur = { code: randomBytes(16).toString('hex'), short: newShort(), expiresAt: now() + ttl }; return { ...cur }; },
    // 回 { ok:true } 或 { ok:false, reason:'invalid'｜'locked', retryMs }
    redeem(code) {
      const t = now();
      if (t < lockedUntil) return { ok: false, reason: 'locked', retryMs: lockedUntil - t };
      if (cur && t >= cur.expiresAt) cur = null;
      if (cur && typeof code === 'string' && (same(code, cur.code) || same(typedShort(code), cur.short))) { cur = null; fails = 0; return { ok: true }; }
      if (++fails >= maxFails) { fails = 0; lockedUntil = t + lockMs; }
      return { ok: false, reason: 'invalid', retryMs: 0 };
    },
    state() { const t = now(); return { active: !!cur && t < cur.expiresAt, expiresAt: cur ? cur.expiresAt : 0, lockedMs: Math.max(0, lockedUntil - t) }; },
  };
}
// 對外的 host[:port]（443 不寫埠）；配對網址、設定頁的對外網址、首頁 CSP 的 wss 都用這一個
export const publicHost = (identity, publicPort) => `${identity.dnsName}${publicPort === 443 ? '' : ':' + publicPort}`;
export const pairUrl = (identity, publicPort, code) => `https://${publicHost(identity, publicPort)}${PAIR_PATH}#${code}`;

// ── 切換電腦（R12）──────────────────────────────────────────────
// `tailscale status --json` → { self: { name, dnsName }, peers: [{ name, dnsName, os, online, url }] }；讀不到本機身分回 null。
// 只留同一個帳號（UserID 與本機相同）的電腦：別人分享進來的節點、手機與平板（iOS／Android）都不列。
// url＝https://<DNS 名稱>:<對外埠>/（假設各台用同一個對外埠）。DNS 名稱不合格的整筆丟掉：這些網址會交給瀏覽器開。
// 在線的排前面，再依名稱。
const MOBILE_OS = new Set(['ios', 'android']);
export function parsePeers(out, publicPort = PUBLIC_PORT) {
  const id = parseIdentity(out);
  if (!id) return null;
  const j = JSON.parse(out); // parseIdentity 過了：一定是 JSON、有 Self
  const uid = String(j.Self.UserID);
  const peers = [];
  for (const p of Object.values(j.Peer && typeof j.Peer === 'object' ? j.Peer : {})) {
    if (!p || typeof p !== 'object' || String(p.UserID) !== uid) continue;
    const os = typeof p.OS === 'string' ? p.OS.trim() : '';
    if (MOBILE_OS.has(os.toLowerCase())) continue;
    const dnsName = dnsOf(p);
    if (!DNS_RE.test(dnsName) || dnsName === id.dnsName) continue;
    peers.push({ name: nodeName(p, dnsName), dnsName, os: os.slice(0, 40), online: p.Online === true, url: `https://${publicHost({ dnsName }, publicPort)}/` });
  }
  peers.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name) || a.dnsName.localeCompare(b.dnsName));
  return { self: { name: id.name, dnsName: id.dnsName }, peers };
}
// 電腦清單的讀取＋短暫快取（開選單、設定頁重畫不必每次都起子行程）。get() 回 parsePeers 的結果或 null；
// has(url)：這個網址是不是「最近一次讀成功的清單」裡某台電腦的網址（Electron 用它決定要不要在 App 內切過去；
// 之後某一次讀失敗不會讓它忘掉，讀成功才整份換掉）。isSelf(url)：是不是同一份清單裡「這台電腦自己」的網址
// （別台電腦的工作台在 App 內點回這台時，Electron 用它切回本機畫面）；selfDns()：同一份清單裡這台的 DNS 名稱（遠端畫面標「本機」用）。stale()：下一次 get 不看快取（Tailscale 狀態剛變）。
// probe(url, signal)：Tailscale 說在線的電腦，再確認它的工作台真的連得上（電腦開著但工作台沒開、serve 沒接上）。
// 有回應就算（含未配對的 403）；502～504＝serve 還在但後面的工作台沒了，算離線——與 Electron 的 peer-watch 同一條規則。
const PEER_PROBE_PATH = '/js/wsurl.js';
export const probeWorkbench = (url, signal) => fetch(new URL(PEER_PROBE_PATH, url), { method: 'HEAD', cache: 'no-store', redirect: 'manual', signal })
  .then((r) => r.status < 502 || r.status > 504);
// 每台在線的電腦並行探一次，逾時（probeTimeout 毫秒）或失敗就改成離線，再照「在線的排前面」重排
export async function checkPeers(list, probe = probeWorkbench, probeTimeout = 2500) {
  if (!list) return list;
  const one = async (p) => {
    if (!p.online) return p;
    const ac = new AbortController();
    let to = null;
    const timeout = new Promise((r) => { to = setTimeout(() => { ac.abort(); r(false); }, probeTimeout); });
    let ok = false;
    try { ok = !!(await Promise.race([Promise.resolve().then(() => probe(p.url, ac.signal)), timeout])); } catch { ok = false; }
    clearTimeout(to);
    return ok ? p : { ...p, online: false };
  };
  const peers = await Promise.all(list.peers.map(one));
  peers.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name) || a.dnsName.localeCompare(b.dnsName));
  return { ...list, peers };
}
export function createPeers({ exec = execTailscale, publicPort = PUBLIC_PORT, now = Date.now, ttl = 10000, failTtl = 3000, probe = probeWorkbench, probeTimeout = 2500 } = {}) {
  let cache = null, at = null, pending = null, known = new Set(), selfUrl = null, selfDns = null;
  const get = () => {
    if (at !== null && now() - at < (cache ? ttl : failTtl)) return Promise.resolve(cache);
    if (!pending) pending = Promise.resolve().then(() => exec(['status', '--json'])).then((r) => (r && r.code === 0 ? parsePeers(r.out, publicPort) : null))
      .then((v) => (probe ? checkPeers(v, probe, probeTimeout) : v)).catch(() => null)
      .then((v) => {
        cache = v; at = now(); pending = null;
        if (v) { known = new Set(v.peers.map((p) => p.url)); selfUrl = `https://${publicHost(v.self, publicPort)}/`; selfDns = v.self.dnsName; }
        return v;
      });
    return pending;
  };
  return { get, has: (url) => typeof url === 'string' && known.has(url), isSelf: (url) => typeof url === 'string' && url === selfUrl, selfDns: () => selfDns, stale() { at = null; } };
}

// 文字 → QR code 的 SVG。一律白底黑碼＋四格靜區，不跟配色走：深色配色下相機也掃得到。
export function qrSvg(text, { margin = 4 } = {}) {
  const q = qrcode(0, 'M'); q.addData(String(text)); q.make();
  const n = q.getModuleCount(), size = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#ffffff"/><path d="${d}" fill="#000000"/></svg>`;
}

// ── 閘門 ────────────────────────────────────────────────────────
// check(req) 只回三種結果：allow（已配對，照本機規則往下走）／pair（未配對，只給配對頁或配對交換）／deny（403）。
// isEnabled、exec、verifyDevice 可注入（測試、後續切片）。身分快取 ttl 毫秒，讀不到時短暫快取避免每個請求都起子行程。
// allowView(原始路徑)：是不是工作台自己發的檔案檢視網址（#71）。沒有裝置 cookie 時，GET／HEAD 這種網址回 view（Host 與帳號照樣要過）
export function createGate({ isEnabled = async () => true, exec = execTailscale, verifyDevice = findDevice, publicPort = PUBLIC_PORT, ttl = 10000, failTtl = 3000, allowView = () => false } = {}) {
  let cache = null, at = 0, pending = null;
  const identity = (fresh = false) => {
    if (!fresh && at && Date.now() - at < (cache ? ttl : failTtl)) return Promise.resolve(cache);
    if (!pending) pending = readIdentity(exec).catch(() => null).then((v) => { cache = v; at = Date.now(); pending = null; return v; });
    return pending;
  };
  const deny = (reason) => ({ action: 'deny', reason });
  async function check(req) {
    try {
      if ((await isEnabled()) !== true) return deny('off');
      const id = await identity();
      const why = checkRequest(req.headers, id, publicPort);
      if (why) return deny(why);
      const v = cookieOf(req.headers.cookie);
      const device = v ? await verifyDevice(v) : null;
      if (device) return { action: 'allow', device, identity: id };
      const p = String(req.url || '').split('?')[0];
      if ((req.method === 'GET' || req.method === 'HEAD') && allowView(p)) return { action: 'view', identity: id };
      if ((req.method === 'GET' && p === '/') || ((req.method === 'GET' || req.method === 'POST') && p === PAIR_PATH)) return { action: 'pair', identity: id };
      return deny('unpaired');
    } catch { return deny('error'); }
  }
  return { check, identity, publicPort };
}

// ── tailscale serve 的自動管理（R5）─────────────────────────────
// 狀態列舉：設定頁與設定精靈直接用。
//   checking 檢查中｜not-installed 找不到 tailscale 指令｜not-logged-in 還沒登入｜not-connected 沒連線｜
//   serve-disabled tailnet 還沒啟用 Serve（附 enableUrl）｜port-taken 對外埠已被其他服務使用｜
//   other-instance 遠端由另一個視窗負責｜running 運作中（附 url）｜error 其他（附 message）｜idle 還沒開始或已收掉
export const SERVE_STATES = ['idle', 'checking', 'not-installed', 'not-logged-in', 'not-connected', 'serve-disabled', 'port-taken', 'other-instance', 'running', 'error'];
export const SERVE_FILE = path.join(REMOTE_DIR, 'serve.json');
const RELEASE_TIMEOUT = 5000;
export const SERVE_TIMEOUT = 8000; // tailnet 沒啟用 Serve 時 `tailscale serve` 印完訊息會一直等（AC5.7）
export const serveTarget = (port) => `http://127.0.0.1:${port}`;

// `tailscale status --json` → { backend, identity }；不是 JSON 回 null
export function parseBackend(out) {
  let j; try { j = JSON.parse(out); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  return { backend: typeof j.BackendState === 'string' ? j.BackendState : '', identity: parseIdentity(out) };
}
// `tailscale serve status --json` → 對外埠目前的用途：null＝沒人用；{ proxy }＝有人用（proxy 是它唯一轉送的目標，判斷不出來就是 null）；
// undefined＝看不懂輸出。有設定時的格式沒實測過（spec S1），所以寬容地走整份 JSON：任何 TCP 底下有這個埠、
// 或任何 Web 的 key 以「:埠」結尾都算有人用；只有「唯一一個 handler "/" 而且是 Proxy」才認得出目標。
export function servePortUse(out, port) {
  let j; try { j = JSON.parse(out); } catch { return undefined; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const p = String(port);
  let used = false; const proxies = []; let unknown = false;
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (k === 'TCP' && v && typeof v === 'object' && Object.hasOwn(v, p)) {
        used = true;
        if (!v[p] || v[p].HTTPS !== true) unknown = true; // 不是 HTTPS serve（例：TCP 轉送）
      } else if (k === 'Web' && v && typeof v === 'object') {
        for (const [host, w] of Object.entries(v)) {
          if (!host.endsWith(':' + p)) continue;
          used = true;
          const hs = w && w.Handlers && typeof w.Handlers === 'object' ? Object.entries(w.Handlers) : [];
          if (hs.length === 1 && hs[0][0] === '/' && hs[0][1] && typeof hs[0][1].Proxy === 'string') proxies.push(hs[0][1].Proxy);
          else unknown = true;
        }
      } else if (k === 'AllowFunnel' && v && typeof v === 'object') {
        if (Object.entries(v).some(([host, on]) => host.endsWith(':' + p) && on)) { used = true; unknown = true; } // 對網際網路公開的不是我們設的
      } else walk(v, depth + 1);
    }
  };
  walk(j, 0);
  if (!used) return null;
  const same = proxies.length > 0 && proxies.every((x) => x === proxies[0]);
  return { proxy: !unknown && same ? proxies[0] : null };
}
// 指令輸出裡的 Serve 啟用網址；只收 login.tailscale.com 的 https 網址（要顯示成可點的連結）
export function serveEnableUrl(text) {
  const m = /https:\/\/login\.tailscale\.com\/[A-Za-z0-9\-._~\/?&=%+:@]*/.exec(String(text || ''));
  return m ? m[0] : null;
}
export const serveNotEnabled = (text) => /serve is not enabled/i.test(String(text || ''));

// 對外埠目前的目標是不是這筆記錄設的（含接手到一半、還指向舊埠的情況）
export const recordOwns = (record, use, publicPort = record && record.publicPort) => !!record && !!use && typeof use.proxy === 'string' && record.publicPort === publicPort
  && (use.proxy === serveTarget(record.port) || (!!record.prev && use.proxy === serveTarget(record.prev)));
// serve.json（對外埠、本機埠、PID）：別的實例也會寫，所以每次直接讀檔；不留 .bak（刪掉的記錄不能從備份復活）
export function readServeRecord(file = SERVE_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rec = { publicPort: Number(j.publicPort), port: Number(j.port), pid: Number(j.pid) };
    if (!Object.values(rec).every((n) => Number.isInteger(n) && n > 0)) return null;
    if (Number.isInteger(j.prev) && j.prev > 0) rec.prev = j.prev; // 接手殘留、還沒改指成功時：對外埠目前仍指向的舊本機埠
    return rec;
  } catch { return null; }
}
export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } // EPERM＝行程在、只是不是我們的
}
// 本機埠上是不是真的有人在聽：短逾時的 TCP connect，連得上才算
export const PROBE_TIMEOUT = 300;
export function portListening(port, { host = '127.0.0.1', timeout = PROBE_TIMEOUT } = {}) {
  return new Promise((resolve) => {
    let sock;
    const done = (v) => { try { sock.destroy(); } catch { /* */ } resolve(v); };
    try { sock = net.connect({ host, port }); } catch { return resolve(false); }
    sock.setTimeout(timeout, () => done(false));
    sock.once('connect', () => done(true)); sock.once('error', () => done(false));
  });
}
// 「另一個實例還活著」（D12）：記錄的 PID 存活且不是自己，而且記錄的本機埠真的有人在聽。
// 只看 PID 的話，當掉後 PID 被不相干的行程重用就會永遠卡在「另一個視窗負責」；缺一項就當殘留（AC5.4）。
export async function otherAlive({ record, pid, alive = pidAlive, listening = portListening }) {
  return !!record && record.pid !== pid && alive(record.pid) && (await listening(record.port)) === true;
}
// 要不要動對外埠（純函式）。record：serve.json 的內容；use：servePortUse 的結果；target：這次要指向的目標；
// other：otherAlive 的結果。
//   other：另一個實例還活著 → 不搶（AC5.3）
//   keep：已經指向這次的目標而且記錄是自己的 → 不必再設
//   taken：有人用，而且不是記錄裡那個目標 → 不覆寫（AC5.2；拿不準也算）
//   set：沒人用，或是自己（含上次當掉、記錄的 PID 已不是工作台）留下的 → 指向這次的目標（AC5.1、AC5.4）
export function serveDecision({ record, use, target, publicPort, pid, other = false }) {
  if (other) return 'other';
  if (use === undefined) return 'unknown';
  if (use === null) return 'set';
  if (!recordOwns(record, use, publicPort)) return 'taken';
  return record.pid === pid && use.proxy === target ? 'keep' : 'set';
}

// 一個工作台實例一個。ensure(localPort)／release() 可重複呼叫，同時只跑一個、依序執行。
// 只有 serve.json 記的是自己（PID 與本機埠都相符）、而且對外埠目前真的指向自己記的目標時才會執行 off。
export function createServe({ exec = execTailscale, publicPort = PUBLIC_PORT, file = SERVE_FILE, pid = process.pid, alive = pidAlive, listening = portListening, timeout = SERVE_TIMEOUT, onChange = null } = {}) {
  let cur = { state: 'idle' }, owned = null, queue = Promise.resolve(), ctl = null;
  const set = (next) => {
    const changed = JSON.stringify(next) !== JSON.stringify(cur);
    cur = next;
    if (changed) { try { onChange?.(cur); } catch { /* */ } }
    return cur;
  };
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
  const record = () => readServeRecord(file);
  const isOther = (rec = record()) => otherAlive({ record: rec, pid, alive, listening });
  const isMine = (rec) => !!rec && rec.pid === pid && owned !== null && rec.port === owned;

  async function doEnsure(localPort, signal) {
    const run = (args, t = timeout) => exec(args, { timeout: t, signal });
    const target = serveTarget(localPort);
    if (await isOther()) return { state: 'other-instance' };
    const st = await run(['status', '--json']);
    if (signal.aborted) return null;
    if (st.notFound) return { state: 'not-installed' };
    if (st.timedOut) return { state: 'error', message: 'tailscale status 沒有回應（逾時）' };
    if (st.code !== 0) return { state: 'not-connected', message: (st.err || st.out || '').slice(0, 300) };
    const b = parseBackend(st.out);
    if (!b) return { state: 'error', message: '看不懂 tailscale status 的輸出' };
    if (b.backend === 'NeedsLogin' || b.backend === 'NoState') return { state: 'not-logged-in' };
    if (b.backend !== 'Running') return { state: 'not-connected', message: b.backend };
    if (!b.identity) return { state: 'not-logged-in' };
    const url = `https://${publicHost(b.identity, publicPort)}/`;
    const ss = await run(['serve', 'status', '--json']);
    if (signal.aborted) return null;
    const rec = record(); // 讀到這裡才決定：盡量貼近寫入的時間點
    const use = ss.code === 0 ? servePortUse(ss.out, publicPort) : undefined;
    const d = serveDecision({ record: rec, use, target, publicPort, pid, other: await isOther(rec) });
    if (d === 'other') return { state: 'other-instance' };
    if (d === 'unknown') return { state: 'error', message: '讀不到目前的 tailscale serve 設定：' + (ss.err || ss.out || '').slice(0, 200) };
    if (d === 'taken') return { state: 'port-taken' };
    // 先記下「這個埠是我設的」再執行：中途當掉也認得回來，不會變成永遠的「被別人佔用」
    await fsp.mkdir(path.dirname(file), { recursive: true });
    // 接手殘留時對外埠還指向舊的本機埠：改指成功前把它記成 prev，這一步失敗了下次也還認得（不會把自己的殘留當成別人的）
    const prevPort = use && use.proxy !== target ? Number(new URL(use.proxy).port) : 0;
    const save = (prev) => writeTextAtomic(file, JSON.stringify({ publicPort, port: localPort, pid, ...(prev ? { prev } : {}) }, null, 1));
    await save(prevPort);
    owned = localPort;
    // 兩個實例同時啟動：後寫的那個贏。寫完再讀一次，記錄已經是別人的就讓給它，不去設對外埠
    if (await isOther()) { owned = null; return { state: 'other-instance' }; }
    if (d === 'keep') return { state: 'running', url };
    const r = await run(['serve', '--bg', `--https=${publicPort}`, target]);
    if (signal.aborted) return null;
    if (r.code === 0) { if (prevPort) await save(0); return { state: 'running', url }; }
    const text = `${r.out}\n${r.err}`;
    if (serveNotEnabled(text)) return { state: 'serve-disabled', enableUrl: serveEnableUrl(text) };
    return { state: 'error', message: r.timedOut ? 'tailscale serve 沒有回應（逾時）' : (r.err || r.out || 'tailscale serve 失敗').slice(0, 300) };
  }
  async function doRelease() {
    const rec = record();
    if (!isMine(rec)) { owned = null; return; } // 不是自己設的：什麼指令都不執行
    const quick = Math.min(timeout, RELEASE_TIMEOUT); // 收尾在結束前跑：兩個指令加起來要在呼叫端等的上限（12 秒）內
    const ss = await exec(['serve', 'status', '--json'], { timeout: quick });
    const use = ss.code === 0 ? servePortUse(ss.out, rec.publicPort) : undefined;
    // 收尾時遠端入口已經關了，別的實例這時會把我們當殘留接手（D12）：每一步動手前都重讀，記錄換人了就不收對外埠、不刪記錄
    const still = () => isMine(record());
    let clear = use === null || (!!use && !recordOwns(rec, use)); // 沒人用、或已經不是指向我們：只要清記錄
    if (recordOwns(rec, use)) clear = still() && (await exec(['serve', `--https=${rec.publicPort}`, 'off'], { timeout: quick })).code === 0;
    // 收不掉（或看不懂狀態）就留著記錄：下次啟動認得出那是自己的殘留、可以覆寫
    if (clear && still()) await fsp.rm(file, { force: true }).catch(() => {});
    owned = null;
  }
  return {
    publicPort, file,
    state: () => ({ ...cur }),
    // 遠端是不是由另一個還活著的實例負責（讀 serve.json＋試連它記錄的本機埠，不執行任何指令）；回 promise
    ownedByOther: () => isOther(),
    mark: (state) => set({ state }),
    // 把對外埠指向 127.0.0.1:localPort。回最後的狀態；不會拋錯。
    ensure(localPort) {
      set({ state: 'checking' });
      return serial(async () => {
        ctl = new AbortController();
        const mine = ctl;
        let next; try { next = await doEnsure(localPort, mine.signal); } catch (e) { next = { state: 'error', message: String(e?.message || e).slice(0, 300) }; }
        if (ctl === mine) ctl = null;
        if (!next || mine.signal.aborted) return cur; // 被 release 打斷：狀態由 release 決定
        return set({ port: localPort, publicPort, ...next });
      });
    },
    // 收掉對外埠並刪 serve.json（只收自己設的）。正在跑的 ensure 會被中止（連同它起的 tailscale 行程）。
    release() {
      if (ctl) ctl.abort();
      return serial(async () => { try { await doRelease(); } catch { /* 收尾失敗不影響關閉 */ } return set({ state: 'idle' }); });
    },
    settled: () => queue,
  };
}

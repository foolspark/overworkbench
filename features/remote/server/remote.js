// 遠端存取插件的路由：設定頁用的狀態與配對碼（只給本機入口）＋未配對裝置看到的配對頁與配對交換。
// 配對頁與配對交換由遠端閘門直接回，不經過 express app：獨立 HTML、不含 token、不引用工作台的任何腳本。
import { randomBytes } from 'node:crypto';
import { settings } from '../../../v2/core/settings.js';
import * as remote from '../../../v2/core/remote.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 配對頁的文案集中在這裡（設定頁的入口路徑改了，改這一處）
export const PAIR_TEXT = {
  title: '這個裝置還沒有配對',
  where: '你連到的電腦',
  steps: ['在那台電腦打開工作台。', '到「設定」裡的「遠端存取」，找「配對新裝置」。', '用這個裝置掃 QR code，或在下面輸入 8 字元配對碼。'],
  codeLabel: '輸入配對碼',
  codeHint: 'XXXX-XXXX',
  codeBtn: '配對',
  note: '每台電腦要各自配對一次。',
  checking: '正在確認這個裝置…',
  pairing: '配對中…',
  done: '配對完成，正在開啟工作台…',
  failed: '配對失敗',
  offline: '連線失敗。確認這個裝置的 Tailscale 還連著，再重新掃一次 QR code。',
  invalid: '配對碼無效或過期。',
  again: '回到那台電腦按「重新產生」，再掃一次新的 QR code 或輸入新的配對碼。',
};

// 配對頁一載入要做什麼（純函式，原文會嵌進頁內腳本）：
//   exchange 網址帶配對碼 → 送去交換
//   retry    沒帶碼、也還沒重試過 → 由這一頁自己再導覽一次到配對網址
//   help     顯示怎麼配對
// 為什麼要 retry（D13）：裝置 cookie 是 SameSite=Strict，從別的網站點連結過來（例如從另一台電腦的工作台切換過來）時，
// 瀏覽器第一個請求不帶 cookie，已配對的裝置也會先拿到這一頁。由這一頁自己發起的導覽是同站的，cookie 會帶上：
// 已配對 → 伺服器把配對網址導回工作台；真的沒配對 → 再拿到這一頁，這次網址已經是配對網址，不會再跳（最多一次，不靠任何儲存）。
export function pairStep(pathname, code, pairPath) {
  if (code) return 'exchange';
  return pathname === pairPath ? 'help' : 'retry';
}

// 配對碼輸入框的自動排版（純函式，原文會嵌進頁內腳本）：只留英數字、轉大寫、最多 8 個字，打完第 4 個字就補 -。
// 刪除時剛好剩 4 個字不補，否則退格刪掉的 - 會馬上被補回來。游標放回原本那個字後面（第 4 個字後面有 - 時放在 - 之後）。
export function typedCode(value, caret, deleting) {
  var keep = function (s) { return s.replace(/[^0-9A-Za-z]/g, '').toUpperCase(); };
  var raw = keep(value).slice(0, 8);
  var n = Math.min(keep(value.slice(0, caret)).length, raw.length);
  var dash = raw.length > 4 || (raw.length === 4 && !deleting);
  var out = dash ? raw.slice(0, 4) + '-' + raw.slice(4) : raw;
  return { value: out, caret: n + (n >= 4 && dash ? 1 : 0) };
}

// 頁內唯一的腳本。配對碼放在 fragment（不會送到伺服器、不進任何 log），讀到後立刻從網址列拿掉。
const PAIR_JS = `(function () {
  var T = ${JSON.stringify({ checking: PAIR_TEXT.checking, pairing: PAIR_TEXT.pairing, done: PAIR_TEXT.done, failed: PAIR_TEXT.failed, offline: PAIR_TEXT.offline, again: PAIR_TEXT.again })};
  ${pairStep.toString()}
  ${typedCode.toString()}
  var msg = document.getElementById('msg'), help = document.getElementById('help');
  var form = document.getElementById('code-form'), input = document.getElementById('code');
  var busy = false;
  function fail(t, next) { busy = false; msg.textContent = (t || T.failed) + (next ? ' ' + next : ''); msg.className = 'err'; msg.hidden = false; help.hidden = false; }
  function send(code) {
    if (busy) return;
    busy = true; help.hidden = true; msg.hidden = false; msg.className = ''; msg.textContent = T.pairing;
    fetch('${remote.PAIR_PATH}', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code }) })
      .then(function (r) { return r.json().catch(function () { return null; }); })
      .then(function (j) {
        if (j && j.ok) { msg.textContent = T.done; location.replace('/'); }
        else fail(j && j.error, j && j.error ? '' : T.again);
      })
      .catch(function () { fail(T.offline); });
  }
  input.addEventListener('input', function (e) {
    var r = typedCode(input.value, input.selectionStart == null ? input.value.length : input.selectionStart, /^delete/.test((e && e.inputType) || ''));
    if (r.value === input.value) return;
    input.value = r.value;
    try { input.setSelectionRange(r.caret, r.caret); } catch (e) { /* */ }
  });
  form.addEventListener('submit', function (e) { e.preventDefault(); var v = input.value.trim(); if (v) send(v); });
  var code = location.hash.replace(/^#/, '');
  var step = pairStep(location.pathname, code, '${remote.PAIR_PATH}');
  if (step === 'help') return;
  if (step === 'retry') { help.hidden = true; msg.hidden = false; msg.textContent = T.checking; location.replace('${remote.PAIR_PATH}'); return; }
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* */ }
  send(code);
})();`;

export function pairHtml({ dnsName, name }, nonce) {
  const T = PAIR_TEXT;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>配對這個裝置</title>
<style>
body { margin: 0; padding: 24px 16px; font: 16px/1.7 system-ui, sans-serif; background: #1a1b26; color: #c0caf5; -webkit-text-size-adjust: 100%; }
main { max-width: 480px; margin: 0 auto; }
h1 { font-size: 20px; margin: 0 0 12px; }
.pc { margin: 0 0 16px; padding: 12px 14px; border-radius: 8px; background: #24283b; }
.pc small { display: block; color: #a9b1d6; font-size: 13px; }
.pc b { display: block; font-size: 18px; color: #7aa2f7; overflow-wrap: anywhere; }
.pc span { display: block; font-size: 13px; color: #a9b1d6; word-break: break-all; }
ol { margin: 8px 0 12px; padding-left: 1.5em; }
li { margin: 6px 0; }
.dim { color: #a9b1d6; font-size: 14px; }
#msg { padding: 10px 12px; border-radius: 6px; background: #24283b; }
#msg.err { color: #f7768e; }
form { margin: 16px 0; }
label { display: block; margin-bottom: 6px; }
.row { display: flex; gap: 8px; }
input { flex: 1; min-width: 0; font: 20px/1.4 ui-monospace, monospace; letter-spacing: 2px; text-transform: uppercase; padding: 8px 10px; border-radius: 6px; border: 1px solid #414868; background: #24283b; color: #c0caf5; }
button { font: inherit; padding: 8px 18px; border-radius: 6px; border: 0; background: #7aa2f7; color: #1a1b26; min-height: 44px; cursor: pointer; }
</style>
</head>
<body>
<main>
<h1>${esc(T.title)}</h1>
<div class="pc"><small>${esc(T.where)}</small><b id="pc-name">${esc(name || dnsName)}</b><span>${esc(dnsName)}</span></div>
<p id="msg" hidden></p>
<div id="help">
<ol>${T.steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
<form id="code-form" autocomplete="off"><label for="code">${esc(T.codeLabel)}</label><div class="row"><input id="code" name="code" maxlength="12" spellcheck="false" autocapitalize="characters" placeholder="${esc(T.codeHint)}"><button type="submit">${esc(T.codeBtn)}</button></div></form>
<p class="dim">${esc(T.note)}</p>
</div>
</main>
<script nonce="${nonce}">${PAIR_JS}</script>
</body>
</html>
`;
}

// 配對頁的 CSP 只開最小需要的：頁內那一段腳本（每次回應換一個 nonce）＋對自己發配對交換
const headers = (nonce) => ({
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; ${nonce ? `script-src 'nonce-${nonce}'; connect-src 'self'; ` : ''}base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
});
const json = (res, status, body, extra = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers(''), ...extra }); res.end(JSON.stringify(body)); };
// 配對交換的請求內容很小（{"code":"<32 個十六進位字元或手打的短碼>"}）：超過上限、不是 JSON、逾時都當沒帶碼
function readCode(req, limit = 1024) {
  return new Promise((resolve) => {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { req.resume(); return resolve(null); }
    let buf = '', done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => finish(null), 5000);
    req.setEncoding('utf8');
    req.on('data', (d) => { if (done) return; buf += d; if (buf.length > limit) { buf = ''; finish(null); } }); // 超過上限就不再收
    req.on('end', () => { try { const j = JSON.parse(buf); finish(j && typeof j.code === 'string' ? j.code : null); } catch { finish(null); } });
    req.on('error', () => finish(null)); req.on('aborted', () => finish(null));
  });
}
// 未配對的遠端請求（閘門判定 pair）：GET 回配對頁；POST /remote/pair 用配對碼換裝置 cookie。
// 任何沒成功的 POST 都算一次失敗（AC4.2），不發 cookie。
export async function servePair(req, res, { identity, pairing, now = Date.now, onPaired = null }) {
  if (req.method === 'GET') {
    const nonce = randomBytes(16).toString('base64');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers(nonce) });
    return res.end(pairHtml(identity, nonce));
  }
  const p = String(req.url || '').split('?')[0];
  if (req.method !== 'POST' || p !== remote.PAIR_PATH || !pairing) return json(res, 403, { ok: false, error: 'forbidden' });
  const r = pairing.redeem(await readCode(req));
  if (!r.ok) {
    if (r.reason === 'locked') { const sec = Math.ceil(r.retryMs / 1000); return json(res, 429, { ok: false, error: `試錯太多次，配對暫停中，請 ${sec} 秒後再試` }, { 'Retry-After': String(sec) }); }
    return json(res, 403, { ok: false, error: PAIR_TEXT.invalid + PAIR_TEXT.again });
  }
  const d = await remote.addDevice({ userAgent: req.headers['user-agent'], now: now() });
  json(res, 200, { ok: true }, { 'Set-Cookie': remote.cookieHeader(d.cookie) });
  try { onPaired?.(d); } catch { /* 通知失敗不影響配對 */ }
}

// 遠端（即使已配對）可以呼叫的 /api/remote 路徑，寫成「方法 掛載後的路徑」。預設全擋：產生配對碼、列出與撤銷裝置只能在本機入口做（AC4.4），
// 被偷的 cookie 不該能再發新裝置。只放唯讀、不洩漏配對資料的路徑：切換電腦的清單（R12）。
const REMOTE_OK = new Set(['GET /peers']);

export default function mount(app, { remote: ctl, isRemote, pairing, remoteDevices, remoteChanged }) {
  app.use('/api/remote', (req, res, next) => (isRemote(req) && !REMOTE_OK.has(`${req.method} ${req.path}`) ? res.status(403).json({ ok: false, error: '只能在這台電腦上操作' }) : next()));
  // 已配對的裝置又開了配對網址（例如重掃 QR）：直接回工作台。本機入口沒有這一頁。
  // 導向的網址帶一個空的 #：瀏覽器才不會把原本 # 後面的配對碼接到首頁的網址列上。
  app.get(remote.PAIR_PATH, (req, res, next) => (isRemote(req) ? res.redirect(302, '/#') : next()));

  // 設定頁用：遠端入口開了沒、對外網址、tailscale serve 的狀態（serve.state 見 core/remote.js 的 SERVE_STATES）。
  // 插件關著時被 apiGate 擋下，不會執行 tailscale。
  const status = async () => {
    const on = remote.enabled(await settings.get());
    const port = ctl.port;
    const id = on && port ? await ctl.identity() : null;
    return { ok: true, enabled: on, running: !!port, port, publicPort: ctl.publicPort,
      identity: id, url: id ? `https://${remote.publicHost(id, ctl.publicPort)}/` : null, serve: ctl.serve.state() };
  };
  app.get('/api/remote/status', async (req, res) => res.set('Cache-Control', 'no-store').json(await status()));

  // 切換電腦的清單（R12，唯讀）：這台電腦的名稱＋同一個 Tailscale 帳號底下的其他電腦。本機與已配對的遠端都能讀；
  // 未配對的遠端在閘門就被擋（AC12.3），插件關著時被 apiGate 擋下。remote：這個請求是不是從遠端入口進來的
  // （前端據此決定點了之後在同一個分頁前往，還是另開）。
  app.get('/api/remote/peers', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const list = await ctl.peers.get();
    if (!list) return res.json({ ok: false, error: '讀不到 Tailscale 的狀態，請確認 Tailscale 已登入並連線', remote: isRemote(req) });
    res.json({ ok: true, self: list.self, peers: list.peers, remote: isRemote(req) });
  });

  // 重新檢查：整個流程重跑一次（誰負責遠端 → 遠端入口 → Tailscale 狀態 → 接上 serve），等結果出來才回。
  // 使用者裝好、登入、到網頁啟用 Serve 或關掉另一個視窗之後按一下就接上。
  app.post('/api/remote/recheck', async (req, res) => {
    if (!remote.enabled(await settings.get())) return res.json({ ok: false, error: '遠端存取沒有開' });
    try { await ctl.up(); await ctl.settled(); if (ctl.port) await ctl.identity(true); }
    catch (e) { return res.json({ ok: false, error: '遠端存取啟動失敗：' + String(e?.message || e) }); }
    res.set('Cache-Control', 'no-store').json(await status());
  });

  // 產生配對碼（再按一次就換一組，舊的作廢）。回 QR code 的 SVG、同內容的連結與給電腦手打的短碼；碼只在這個回應裡出現一次。
  app.post('/api/remote/pair-code', async (req, res) => {
    const on = remote.enabled(await settings.get());
    if (!on || !ctl.port) return res.json({ ok: false, error: ctl.serve.state().state === 'other-instance' ? '遠端存取由另一個視窗負責，請到那個視窗配對' : '遠端存取還沒開始運作，請按「重新檢查」' });
    const id = await ctl.identity();
    if (!id) return res.json({ ok: false, error: '讀不到這台電腦的 Tailscale 登入狀態，請先確認 Tailscale 已登入並連線' });
    const p = pairing.issue();
    const url = remote.pairUrl(id, ctl.publicPort, p.code);
    res.set('Cache-Control', 'no-store').json({ ok: true, url, short: remote.formatShort(p.short), svg: remote.qrSvg(url), expiresAt: p.expiresAt, ttlMs: remote.PAIR_TTL });
  });

  // 已配對裝置清單（不帶 hash）。connected＝目前有 WS 連著。不依賴遠端入口或 Tailscale 的狀態：連不上時也要能看、能撤銷。
  app.get('/api/remote/devices', async (req, res) => {
    const live = remoteDevices.connected();
    res.set('Cache-Control', 'no-store').json({ ok: true, devices: (await remote.listDevices()).map((d) => ({ ...d, connected: live.has(d.id) })) });
  });

  // 撤銷（AC4.3）：先從 devices.json 移除（之後的請求驗不過 → 配對頁），再切掉它還連著的 WS
  app.post('/api/remote/devices/revoke', async (req, res) => {
    const id = req.body && req.body.id;
    if (typeof id !== 'string' || !id) return res.json({ ok: false, error: '沒有指定裝置' });
    // 寫檔失敗也先在記憶體裡擋掉並切斷連線（寧可多擋）；回報失敗讓使用者再按一次，否則重啟後它會回來
    let removed = false, failed = null;
    try { removed = await remote.removeDevice(id); } catch (e) { failed = e; }
    if (removed || failed) remoteDevices.drop(id);
    remoteChanged();
    if (failed) return res.json({ ok: false, error: '已先中斷這台裝置，但裝置清單寫入失敗，重新啟動工作台後它會恢復。請再撤銷一次：' + String(failed.message || failed) });
    res.json({ ok: true, removed });
  });
}

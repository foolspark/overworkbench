// 遠端存取插件（spec T-001 切片 S2～S6、S10）：嚴格開關、遠端入口、未配對全擋；配對碼、配對交換、已配對後與本機相同；裝置清單與撤銷；自動管理 tailscale serve；執行中開關立即生效；切換電腦的清單與配對頁說明。
// 拋棄式 CC_HOME＋假的 tailscale 指令（CC_TAILSCALE_BIN），不碰真的 tailnet。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { listenLocal } from '../server/badport.js';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-remote-'));
process.env.CC_HOME = HOME;
const SETTINGS = path.join(HOME, 'cc-client', 'v2-settings.json');
const TS_LOG = path.join(HOME, 'tailscale-calls.log');
const TS_OUT = path.join(HOME, 'tailscale-status.json');
const TS_SERVE = path.join(HOME, 'tailscale-serve.json');   // 假 tailscale 的 serve 設定（serve status --json 的輸出）
const TS_MODE = path.join(HOME, 'tailscale-mode');          // 假 tailscale 的 serve 行為（見 fake-tailscale.cjs）
const TS_PIDS = path.join(HOME, 'tailscale-hang.pids');
const SERVE_FILE = path.join(HOME, 'cc-client', 'remote', 'serve.json');
const TS_BIN = fileURLToPath(new URL('./fake-tailscale.cjs', import.meta.url)); // .cjs：由目前的 node 執行，Windows 也跑得起來
const DNS = 'my-mac.tail1234.ts.net', LOGIN = 'owner@example.com', HOST = DNS + ':8443';
const ID = { dnsName: DNS, login: LOGIN, name: 'my-mac' }; // STATUS 沒有 HostName：名稱退回 DNS 名稱第一段
const STATUS = JSON.stringify({ BackendState: 'Running', Self: { DNSName: DNS + '.', UserID: 42, OS: 'macOS', Online: true }, User: { 42: { LoginName: LOGIN }, 7: { LoginName: 'friend@example.com' } }, Peer: {} });
process.env.FAKE_TS_DIR = HOME;
process.env.CC_TAILSCALE_BIN = TS_BIN;
// 第一次 start 不跑同步的 login shell 補 PATH（ensureShellPath，負載下會擋住伺服器好幾秒）；不排更新檢查（每次啟動都會 git fetch 真的 repo）（#93）
// 不用 CC_CLAUDE_BIN 指向假 TUI：/api/plugins 會跑 `claude plugin list`，假 TUI 不會結束
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
fs.writeFileSync(TS_OUT, STATUS);
// 既有使用者：設定檔已存在（→ pluginBase:'full'），從沒開過遠端存取
fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
fs.writeFileSync(SETTINGS, JSON.stringify({ theme: 'dark' }));
// 檔案檢視頁（#71）用的對話：寫過一份 html，旁邊有它引用的圖片
const VIEW_SID = '66666666-6666-4666-8666-666666666666', VIEW_PROJ = path.join(HOME, 'work', 'view');
fs.mkdirSync(path.join(VIEW_PROJ, 'img'), { recursive: true });
fs.writeFileSync(path.join(VIEW_PROJ, 'mock.html'), '<!doctype html><img src="img/a.png">');
fs.writeFileSync(path.join(VIEW_PROJ, 'img', 'a.png'), 'png');
fs.mkdirSync(path.join(HOME, 'projects', 'view'), { recursive: true });
fs.writeFileSync(path.join(HOME, 'projects', 'view', VIEW_SID + '.jsonl'), [
  { type: 'user', sessionId: VIEW_SID, cwd: VIEW_PROJ, timestamp: '2020-01-01T00:00:00Z', message: { role: 'user', content: 'x' } },
  { type: 'assistant', sessionId: VIEW_SID, cwd: VIEW_PROJ, timestamp: '2020-01-01T00:00:01Z', message: { content: [{ type: 'tool_use', id: 'w', name: 'Write', input: { file_path: path.join(VIEW_PROJ, 'mock.html') } }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

const remote = await import('../core/remote.js');
const cliquery = await import('../core/cliquery.js');
const { start } = await import('../server/index.js');
const tsCalls = () => (fs.existsSync(TS_LOG) ? fs.readFileSync(TS_LOG, 'utf8').trim().split('\n') : []);
const COOKIE_VAL = 'known-device-cookie-value-0123456789';
const PAIRED = { host: HOST, 'tailscale-user-login': LOGIN, cookie: `${remote.COOKIE}=${COOKIE_VAL}` };
const UNPAIRED = { host: HOST, 'tailscale-user-login': LOGIN };

let srv = null;
after(async () => { if (srv) await srv.shutdown(); });
const localPort = () => Number(new URL(srv.url).port);
// 用 http.request 才能自己指定 Host／Origin／Cookie
function req(port, p, headers = {}, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers, agent: false }, (res) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    r.on('error', reject); r.end(body);
  });
}
// 伺服器的遠端時鐘（配對碼過期、鎖定、續期節流）都吃這一個：測試撥 skew 就好，不必真的等
let skew = 0;
const now = () => Date.now() + skew;
// 開機後等背景的 tailscale serve 設定跑完再回（App 本身不等它，見 AC5.6 的測試）
// 終端一律用假的 PTY（不會起真的 claude）：寫進去什麼就回 echo:<內容>
const fakePty = () => { let out = () => {}; return { onData(cb) { out = cb; }, onExit() {}, write(d) { out('echo:' + d); }, resize() {}, kill() {} }; };
// serveTimeout：要等逾時觸發的測試用短的；靠中止（關掉開關、關閉工作台）收掉卡住指令的測試給長的，負載下假 tailscale 起得慢也不會先被判逾時（#93）
const boot = async ({ wait = true, serveTimeout = 700 } = {}) => { const s = await start({ port: 0, ptySpawn: fakePty, remote: { now, serveTimeout, peerProbe: async () => true } }); if (wait) await s.remote.settled(); return s; };
// WS：連上並收到 hello 回 'open'，被切斷回 'closed'
function wsTry(port, headers, tok = srv.token) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${tok}`, { headers });
    const done = (v) => { try { ws.terminate(); } catch { /* */ } resolve(v); };
    ws.on('message', () => done('open')); ws.on('error', () => done('closed')); ws.on('close', () => done('closed'));
  });
}
const withoutKey = (o, k) => { const c = { ...o }; delete c[k]; return c; };

test('AC1.2 enabled：只有明確的 true 算開', () => {
  assert.equal(remote.enabled({ plugins: { remote: true } }), true);
  for (const se of [undefined, null, {}, { plugins: {} }, { plugins: { remote: false } }, { plugins: { remote: 'true' } }, { plugins: { remote: 1 } }, { pluginBase: 'full', plugins: {} }, { pluginBase: 'full', plugins: { remote: null } }])
    assert.equal(remote.enabled(se), false, JSON.stringify(se));
});

test('parseIdentity：去掉 DNSName 結尾的點、取本機使用者的登入帳號；缺資料回 null', () => {
  assert.deepEqual(remote.parseIdentity(STATUS), ID);
  assert.equal(remote.parseIdentity('not json'), null);
  assert.equal(remote.parseIdentity('{}'), null);
  assert.equal(remote.parseIdentity(JSON.stringify({ Self: { DNSName: DNS + '.', UserID: 99 }, User: { 42: { LoginName: LOGIN } } })), null, '找不到本機使用者');
  assert.equal(remote.parseIdentity(JSON.stringify({ Self: { DNSName: '', UserID: 42 }, User: { 42: { LoginName: LOGIN } } })), null, '沒有 DNS 名稱（未登入）');
});

test('checkRequest：Host、Origin、Tailscale-User-Login 各自不符就拒絕', () => {
  const id = { dnsName: DNS, login: LOGIN }, ok = { host: HOST, 'tailscale-user-login': LOGIN };
  assert.equal(remote.checkRequest(ok, id, 8443), null);
  assert.equal(remote.checkRequest({ ...ok, origin: 'https://' + HOST }, id, 8443), null);
  assert.equal(remote.checkRequest(ok, null, 8443), 'no-identity');
  for (const host of [DNS, DNS + ':443', DNS + ':9999', '127.0.0.1:8443', 'evil.ts.net:8443', DNS + '.evil.example:8443', undefined]) assert.equal(remote.checkRequest({ ...ok, host }, id, 8443), 'host', String(host));
  for (const origin of ['http://' + HOST, 'https://' + DNS, 'https://evil.ts.net:8443', 'null', '']) assert.equal(remote.checkRequest({ ...ok, origin }, id, 8443), 'origin', origin);
  for (const login of [undefined, '', 'friend@example.com', LOGIN + ', ' + LOGIN]) assert.equal(remote.checkRequest({ ...ok, 'tailscale-user-login': login }, id, 8443), 'login', String(login));
});

test('AC1.1 既有設定（pluginBase:full）沒開過：遠端入口不開、不執行 tailscale、設定頁顯示未啟用', async () => {
  srv = await boot();
  const H = { 'x-cc-token': srv.token };
  const se = JSON.parse((await req(localPort(), '/api/settings', H)).body);
  assert.equal(se.settings.pluginBase, 'full');
  assert.equal(srv.remote.port, null);
  assert.equal(srv.remote.address(), null);
  const list = JSON.parse((await req(localPort(), '/api/plugins', H)).body).list;
  assert.equal(list.find((p) => p.id === 'remote').on, false, 'pluginBase:full 不會讓遠端存取顯示成開');
  assert.equal(list.find((p) => p.id === 'notes').on, true, '其他插件照舊跟著 pluginBase');
  const st = JSON.parse((await req(localPort(), '/api/remote/status', H)).body);
  assert.equal(st.off, true, '插件沒開時，它的 API 回未啟用');
  assert.deepEqual(tsCalls(), [], '沒開時完全不執行 tailscale');
});

test('AC1.3 在設定頁打開後重啟仍為開，遠端入口啟動；兩個 listener 都只綁 127.0.0.1', async () => {
  await srv.shutdown();
  assert.deepEqual(tsCalls(), [], '沒開過的實例關閉時也不執行任何 tailscale 指令');
  srv = await boot();
  const r = await fetch(srv.url + 'api/plugins/toggle', { method: 'POST', headers: { 'x-cc-token': srv.token, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'remote', on: true }) }).then((x) => x.json());
  assert.equal(r.settings.plugins.remote, true);
  const loose = await fetch(srv.url + 'api/plugins/toggle', { method: 'POST', headers: { 'x-cc-token': srv.token, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'remote', on: 'false' }) }).then((x) => x.json());
  assert.equal(loose.settings.plugins.remote, false, '開關值不是布林 true 就當關');
  await fetch(srv.url + 'api/plugins/toggle', { method: 'POST', headers: { 'x-cc-token': srv.token, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'remote', on: true }) });
  assert.equal(JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).plugins.remote, true, '寫進設定檔');
  await srv.shutdown(); // 執行中打開當場就會接上（AC9.1，見檔尾 S6 的測試）；這裡只看重啟之後
  fs.rmSync(TS_LOG, { force: true });
  srv = await boot();
  assert.equal(typeof srv.remote.port, 'number');
  assert.notEqual(srv.remote.port, localPort());
  assert.equal(srv.remote.address().address, '127.0.0.1');
  assert.equal(srv.server.address().address, '127.0.0.1');
  const list = JSON.parse((await req(localPort(), '/api/plugins', { 'x-cc-token': srv.token })).body).list;
  assert.equal(list.find((p) => p.id === 'remote').on, true);
  const st = JSON.parse((await req(localPort(), '/api/remote/status', { 'x-cc-token': srv.token })).body);
  assert.deepEqual([st.ok, st.running, st.port, st.url], [true, true, srv.remote.port, `https://${HOST}/`]);
  // 開了之後會執行的只有：讀狀態、讀 serve 設定、把對外埠指向這次的遠端入口（各切片的細節見檔尾 S5 的測試）
  const bg = `serve --bg --https=8443 http://127.0.0.1:${srv.remote.port}`;
  assert.ok(tsCalls().every((c) => ['status --json', 'serve status --json', bg].includes(c)), tsCalls().join('｜'));
  assert.equal(tsCalls().filter((c) => c === bg).length, 1, tsCalls().join('｜') + JSON.stringify(st.serve));
});

test('對照組：已配對裝置＋正確 Host＋正確帳號，從遠端入口可用（之後每條拒絕測試只改一個變因）', async () => {
  await remote.devices.update((d) => { d.devices.push({ id: 'dev-1', hash: remote.hashCookie(COOKIE_VAL), name: '測試裝置', createdAt: Date.now(), lastUsedAt: 0 }); });
  const P = srv.remote.port;
  const page = await req(P, '/', PAIRED);
  assert.equal(page.status, 200); assert.ok(page.body.includes(srv.token), '已配對才拿得到 token');
  const api = await req(P, '/api/plugins', { ...PAIRED, 'x-cc-token': srv.token });
  assert.equal(api.status, 200); assert.equal(JSON.parse(api.body).ok, true);
  assert.equal((await req(P, '/style.css', PAIRED)).status, 200);
  assert.equal((await req(P, '/', { ...PAIRED, origin: 'https://' + HOST })).status, 200, '同源 https 的 Origin 放行');
  assert.equal(await wsTry(P, PAIRED), 'open');
  assert.equal((await req(P, '/api/remote/status', { ...PAIRED, 'x-cc-token': srv.token })).status, 403, '狀態 API 只給本機入口');
});

test('AC2.3 遠端入口：Host 不是「本機 DNS 名稱＋對外埠」或 Origin 不是同源 https → 403', async () => {
  const P = srv.remote.port;
  for (const host of [DNS, DNS + ':443', 'other.tail1234.ts.net:8443', '127.0.0.1:' + P, 'localhost:' + P]) {
    const r = await req(P, '/', { ...PAIRED, host });
    assert.equal(r.status, 403, host); assert.ok(!r.body.includes(srv.token));
    assert.equal(await wsTry(P, { ...PAIRED, host }), 'closed', 'WS ' + host);
  }
  for (const origin of ['http://' + HOST, 'https://evil.example.com', 'https://' + DNS, 'null']) {
    assert.equal((await req(P, '/', { ...PAIRED, origin })).status, 403, origin);
    assert.equal((await req(P, '/api/plugins', { ...PAIRED, origin, 'x-cc-token': srv.token })).status, 403, origin);
    assert.equal(await wsTry(P, { ...PAIRED, origin }), 'closed', 'WS ' + origin);
  }
});

test('AC8.1 遠端入口、有效 cookie：Tailscale-User-Login 缺少或不是本機登入帳號 → 403', async () => {
  const P = srv.remote.port;
  for (const h of [withoutKey(PAIRED, 'tailscale-user-login'), { ...PAIRED, 'tailscale-user-login': 'friend@example.com' }, { ...PAIRED, 'tailscale-user-login': '' }]) {
    const tag = JSON.stringify(h['tailscale-user-login']);
    const r = await req(P, '/', h);
    assert.equal(r.status, 403, tag); assert.ok(!r.body.includes(srv.token));
    assert.equal((await req(P, '/api/plugins', { ...h, 'x-cc-token': srv.token })).status, 403, tag);
    assert.equal(await wsTry(P, h), 'closed', 'WS ' + tag);
  }
  assert.equal((await req(P, '/', withoutKey(UNPAIRED, 'tailscale-user-login'))).status, 403, '沒帶帳號連配對頁都不給');
});

test('AC3.1 遠端、沒有裝置 cookie 請求 /：回配對頁，不含 token、不引用任何腳本', async () => {
  const r = await req(srv.remote.port, '/', UNPAIRED);
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/html/);
  assert.ok(r.body.includes('還沒有配對') && r.body.includes(DNS));
  assert.ok(!r.body.includes(srv.token), '不含 token');
  assert.ok(!/cc-token|__CC_TOKEN__|\.js\b|\bsrc\s*=|<link|\/api\/|\/ws\b/i.test(r.body), '不引用工作台腳本、不碰 API');
  // 頁內只有一段 inline script（讀 fragment 的配對碼送去交換），CSP 只放行帶這次 nonce 的那一段與對自己的連線
  const tags = r.body.match(/<script[^>]*>/g);
  assert.equal(tags.length, 1);
  const nonce = /^<script nonce="([A-Za-z0-9+\/=]{16,})">$/.exec(tags[0])[1];
  const csp = r.headers['content-security-policy'];
  assert.ok(csp.includes("default-src 'none'") && csp.includes(`script-src 'nonce-${nonce}'`) && csp.includes("connect-src 'self'"), csp);
  assert.ok(!/unsafe-eval|script-src[^;]*('self'|unsafe-inline|https?:|\*)/.test(csp), csp);
  assert.notEqual(/nonce="([^"]+)"/.exec((await req(srv.remote.port, '/', UNPAIRED)).body)[1], nonce, '每次回應換一個 nonce');
  assert.equal(r.headers['set-cookie'], undefined);
  const again = await req(srv.remote.port, remote.PAIR_PATH, UNPAIRED);
  assert.equal(again.status, 200); assert.ok(!again.body.includes(srv.token));
});

test('AC3.2 遠端、沒有有效 cookie：API（即使帶正確 token）、靜態檔、WS 一律被拒', async () => {
  const P = srv.remote.port;
  const BAD = { ...UNPAIRED, cookie: `${remote.COOKIE}=not-a-paired-device-000000000000` };
  for (const h of [UNPAIRED, BAD]) {
    for (const p of ['/api/plugins', '/api/settings', '/api/conversations', '/api/remote/status', '/api/issues/triage', '/vendor/xterm/lib/xterm.js', '/style.css', '/css/mobile.css', '/js/ui/spec/flow-format.js', '/js/app.js', '/js/tabs/state.js', '/index.html', '/icons.svg', '/nope']) {
      const r = await req(P, p, { ...h, 'x-cc-token': srv.token });
      assert.equal(r.status, 403, p); assert.ok(!r.body.includes(srv.token), p);
    }
    assert.equal((await req(P, '/api/plugins/toggle', { ...h, 'x-cc-token': srv.token, 'content-type': 'application/json' }, 'POST')).status, 403);
    const px = await req(P, remote.PAIR_PATH, h, 'POST');
    assert.equal(px.status, 403, '沒帶配對碼換不到東西'); assert.equal(px.headers['set-cookie'], undefined);
    assert.equal(await wsTry(P, h), 'closed', 'WS 帶正確 token 也被切斷');
  }
  assert.equal((await req(P, '/', BAD)).status, 200, '無效 cookie 看到的是配對頁');
  assert.ok(!(await req(P, '/', BAD)).body.includes(srv.token));
});

test('AC2.1／AC2.2 本機入口不受影響：帶 Tailscale／X-Forwarded header 照舊可用；ts.net Host 照舊 403，無法靠 header 變成遠端', async () => {
  const L = localPort(), lh = '127.0.0.1:' + L;
  const extra = { 'tailscale-user-login': 'friend@example.com', 'x-forwarded-for': '100.64.0.9', 'x-forwarded-host': HOST, 'x-forwarded-proto': 'https' };
  const page = await req(L, '/', { host: lh, ...extra });
  assert.equal(page.status, 200); assert.ok(page.body.includes(srv.token));
  const api = await req(L, '/api/plugins', { host: lh, ...extra, 'x-cc-token': srv.token });
  assert.equal(JSON.parse(api.body).ok, true);
  assert.equal((await req(L, '/api/plugins', { host: lh, ...extra })).status, 403, '沒 token 照舊 403');
  assert.equal(await wsTry(L, { host: lh, ...extra }), 'open');
  assert.equal(await wsTry(L, { host: lh }, 'wrong'), 'closed');
  // 完整的遠端憑證丟到本機入口也沒用：Host 不是本機就 403
  for (const h of [PAIRED, UNPAIRED, { host: 'xxx.ts.net' }, { host: DNS }]) {
    const r = await req(L, '/', h);
    assert.equal(r.status, 403, h.host); assert.ok(!r.body.includes(srv.token));
    assert.equal((await req(L, '/api/plugins', { ...h, 'x-cc-token': srv.token })).status, 403);
    assert.equal(await wsTry(L, h), 'closed');
  }
  assert.equal((await req(L, '/', { host: lh, origin: 'https://' + lh })).status, 403, '本機入口的 Origin 照舊要 http 同源');
});

test('拿不到 Tailscale 身分時遠端入口全部拒絕（fail closed），本機照常', async () => {
  fs.rmSync(TS_OUT);
  assert.equal(await srv.remote.identity(true), null);
  const P = srv.remote.port;
  assert.equal((await req(P, '/', PAIRED)).status, 403);
  assert.equal((await req(P, '/', UNPAIRED)).status, 403);
  assert.equal(await wsTry(P, PAIRED), 'closed');
  assert.equal((await req(localPort(), '/', {})).status, 200);
  fs.writeFileSync(TS_OUT, STATUS);
  assert.deepEqual(await srv.remote.identity(true), ID);
  assert.equal((await req(P, '/', PAIRED)).status, 200);
});

test('設定被改成關之後，還開著的遠端入口對新的請求與連線立刻全擋（已連上的 WS 由執行中開關那張票中斷）', async () => {
  const { settings } = await import('../core/settings.js');
  await settings.update((d) => { d.plugins.remote = false; });
  const P = srv.remote.port;
  assert.equal((await req(P, '/', PAIRED)).status, 403);
  assert.equal(await wsTry(P, PAIRED), 'closed');
  await settings.update((d) => { d.plugins.remote = true; });
  assert.equal((await req(P, '/', PAIRED)).status, 200);
});

test('遠端入口的啟動／停止可重複呼叫：停止後連不上、已連線的遠端 WS 中斷，本機不受影響', async () => {
  const P = srv.remote.port;
  assert.equal(await srv.remote.start(), P, '已啟動時再呼叫不會另開一個');
  const ws = new WebSocket(`ws://127.0.0.1:${P}/ws?token=${srv.token}`, { headers: PAIRED });
  await new Promise((r) => ws.once('message', r));
  const closed = new Promise((r) => ws.once('close', r));
  await srv.remote.stop(); await srv.remote.stop();
  await closed;
  assert.equal(srv.remote.port, null);
  await assert.rejects(req(P, '/', PAIRED));
  assert.equal((await req(localPort(), '/', {})).status, 200);
  const P2 = await srv.remote.start();
  assert.equal((await req(P2, '/', PAIRED)).status, 200);
});

// ── 切片 S3：配對 ─────────────────────────────────────────────
test('配對碼：128-bit 亂數、5 分鐘過期、只能用一次、再產生就換掉舊的（純邏輯，時鐘可注入）', () => {
  let t = 1000;
  const p = remote.createPairing({ now: () => t });
  const a = p.issue();
  assert.match(a.code, /^[0-9a-f]{32}$/, '16 bytes＝128 bit');
  assert.equal(a.expiresAt, t + 5 * 60 * 1000);
  assert.notEqual(p.issue().code, a.code);
  assert.equal(p.redeem(a.code).ok, false, '舊的那組已作廢');
  const b = p.issue();
  assert.deepEqual(p.redeem(b.code), { ok: true });
  assert.equal(p.redeem(b.code).ok, false, '用過就不能再用');
  const c = p.issue(); t += 5 * 60 * 1000 - 1;
  assert.equal(p.state().active, true);
  t += 1;
  assert.equal(p.state().active, false);
  assert.equal(p.redeem(c.code).ok, false, '剛好 5 分鐘就過期');
  const q = remote.createPairing({ now: () => t });
  for (const bad of [undefined, null, '', 123, {}, [], 'x'.repeat(32), q.issue().code.slice(0, 31)]) assert.equal(q.redeem(bad).ok, false, String(bad));
  assert.equal(remote.createPairing({ now: () => t }).redeem('').ok, false, '沒產生過配對碼時什麼都換不到');
});

test('短配對碼（D14）：8 個字元、不含易混字元；與長碼同一組、同時作廢；手打的大小寫、空白、連字號都認', () => {
  let t = 1000;
  const p = remote.createPairing({ now: () => t });
  const seen = new Set();
  for (let i = 0; i < 200; i++) { const s = p.issue().short; assert.match(s, /^[2-9A-HJKMNP-Z]{8}$/, s); seen.add(s); }
  assert.ok(seen.size > 190, '每次都換一組');
  assert.equal(remote.formatShort('ABCD2345'), 'ABCD-2345');
  const a = p.issue();
  const typed = ` ${a.short.slice(0, 4).toLowerCase()}-${a.short.slice(4)} `;
  assert.deepEqual(p.redeem(typed), { ok: true }, '手打的格式');
  assert.equal(p.redeem(a.code).ok, false, '短碼用掉了，長碼一起作廢');
  const b = p.issue();
  assert.equal(p.redeem(b.code).ok, true);
  assert.equal(p.redeem(b.short).ok, false, '長碼用掉了，短碼一起作廢');
  const c = p.issue(); t += 5 * 60 * 1000;
  assert.equal(p.redeem(c.short).ok, false, '短碼同樣 5 分鐘過期');
  const q = remote.createPairing({ now: () => t });
  const good = q.issue().short;
  for (let i = 0; i < 5; i++) q.redeem('00000000'); // 0 不在字母表，不可能猜中
  assert.equal(q.redeem(good).reason, 'locked', '錯的短碼一樣計入全域鎖定');
  for (const bad of ['', '-', good.slice(0, 7), good + 'A', good.replace(/./, (ch) => (ch === 'A' ? 'B' : 'A'))]) assert.equal(remote.createPairing({ now: () => t }).redeem(bad).ok, false, bad);
});

test('AC4.2 全域鎖定：連續錯 5 次暫停所有配對 1 分鐘，期間正確的碼也不收、不消耗；成功會把次數歸零', () => {
  let t = 5000;
  const p = remote.createPairing({ now: () => t });
  const good = p.issue().code;
  for (let i = 0; i < 4; i++) assert.deepEqual(p.redeem('wrong'), { ok: false, reason: 'invalid', retryMs: 0 });
  assert.equal(p.state().lockedMs, 0, '第 4 次還沒鎖');
  assert.equal(p.redeem('wrong').reason, 'invalid');
  assert.equal(p.state().lockedMs, 60000, '第 5 次鎖 1 分鐘');
  assert.deepEqual(p.redeem(good), { ok: false, reason: 'locked', retryMs: 60000 }, '鎖定中正確的碼也不收');
  t += 59999;
  assert.equal(p.redeem(good).reason, 'locked');
  t += 1;
  assert.deepEqual(p.redeem(good), { ok: true }, '解鎖後原本的碼還在（沒被鎖定期間的嘗試消耗）');
  const q = remote.createPairing({ now: () => t });
  for (let round = 0; round < 3; round++) { for (let i = 0; i < 4; i++) q.redeem('wrong'); assert.equal(q.redeem(q.issue().code).ok, true, '成功後重新計數'); }
  assert.equal(q.state().lockedMs, 0);
});

test('裝置名稱、cookie 屬性、配對網址、QR SVG、ws／wss 切換（純函式）', async () => {
  assert.equal(remote.deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.equal(remote.deviceName('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'), 'Android · Chrome');
  assert.equal(remote.deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'), 'Windows · Edge');
  assert.equal(remote.deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0'), 'Mac · Firefox');
  assert.equal(remote.deviceName(undefined), '未知裝置');
  assert.equal(remote.cookieHeader('abc'), 'cc_device=abc; Max-Age=34560000; Path=/; HttpOnly; Secure; SameSite=Strict', '400 天');
  const id = { dnsName: DNS, login: LOGIN };
  assert.equal(remote.pairUrl(id, 8443, 'c0de'), `https://${DNS}:8443/remote/pair#c0de`, '碼放在 fragment');
  assert.equal(remote.pairUrl(id, 443, 'c0de'), `https://${DNS}/remote/pair#c0de`);
  const svg = remote.qrSvg(remote.pairUrl(id, 8443, 'a'.repeat(32)));
  const size = Number(/viewBox="0 0 (\d+) \1"/.exec(svg)[1]);
  assert.ok(size >= 21 + 8 && (size - 8 - 21) % 4 === 0, 'QR 模組數＋四格靜區：' + size);
  assert.ok(svg.includes(`<rect width="${size}" height="${size}" fill="#ffffff"/>`) && svg.includes('fill="#000000"'), '白底黑碼，不跟配色走');
  assert.ok(svg.includes('M4 4h1v1h-1z') && !/M[0-3] |M\d+ [0-3]h/.test(svg), '定位點從靜區之後開始，靜區內沒有黑點');
  assert.ok(!/<script|href|on\w+=/i.test(svg));
  const { wsScheme, wsUrl } = await import('../web/js/wsurl.js');
  assert.equal(wsScheme('https:'), 'wss'); assert.equal(wsScheme('http:'), 'ws');
  assert.equal(wsUrl({ protocol: 'https:', host: HOST }, 'tok'), `wss://${HOST}/ws?token=tok`);
  assert.equal(wsUrl({ protocol: 'http:', host: '127.0.0.1:4848' }, 'tok'), 'ws://127.0.0.1:4848/ws?token=tok');
  assert.ok(fs.readFileSync(new URL('../web/js/api.js', import.meta.url), 'utf8').includes('new WebSocket(wsUrl(location, TOKEN))'), 'api.js 用這個函式組網址，不再寫死 ws://');
});

// 本機入口要一組配對碼，回 { url, code }
const LH = () => ({ 'x-cc-token': srv.token, 'content-type': 'application/json' });
async function newCode() {
  const r = JSON.parse((await req(localPort(), '/api/remote/pair-code', LH(), 'POST', '{}')).body);
  assert.equal(r.ok, true, JSON.stringify(r));
  return { ...r, code: r.url.split('#')[1] };
}
const JSON_H = { ...UNPAIRED, 'content-type': 'application/json' };
const exchange = (code, headers = JSON_H) => req(srv.remote.port, remote.PAIR_PATH, headers, 'POST', JSON.stringify({ code }));
const rawDevices = () => fs.readFileSync(remote.DEVICES_FILE, 'utf8');
const flush = () => remote.devices.update(() => {}); // 等排隊中的寫入做完
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
function wsFirst(port, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`, { headers });
    const done = (v) => { try { ws.terminate(); } catch { /* */ } resolve(v); };
    ws.on('message', (d) => done(JSON.parse(d.toString()))); ws.on('error', () => done(null)); ws.on('close', () => done(null));
  });
}
let phone = null; // 配對出來的裝置：{ cookie, headers }

test('AC4.1 本機產生配對碼 → 遠端用 QR 網址交換 → 拿到 HttpOnly; Secure; SameSite=Strict 的 cookie；devices.json 只存雜湊', async () => {
  const pc = await newCode();
  assert.match(pc.url, new RegExp(`^https://${DNS.replace(/\./g, '\\.')}:8443/remote/pair#[0-9a-f]{32}$`));
  assert.ok(pc.svg.startsWith('<svg') && pc.ttlMs === 5 * 60 * 1000 && pc.expiresAt > now());
  // 手機開 QR 網址：fragment 不會送到伺服器，拿到的是配對頁
  const page = await req(srv.remote.port, remote.PAIR_PATH, UNPAIRED);
  assert.equal(page.status, 200);
  assert.ok(!page.body.includes(pc.code) && !page.body.includes(srv.token));
  assert.ok(page.body.includes("fetch('/remote/pair'") && page.body.includes('location.hash') && page.body.includes("location.replace('/')"), '頁內腳本讀 fragment、送交換、成功後導向 /');
  const before = (await remote.devices.get()).devices.length;
  skew += 4 * 60 * 1000 + 59 * 1000; // 5 分鐘內
  const r = await exchange(pc.code, { ...JSON_H, 'user-agent': IPHONE, origin: 'https://' + HOST });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(JSON.parse(r.body), { ok: true });
  assert.equal(r.headers['set-cookie'].length, 1);
  const sc = r.headers['set-cookie'][0];
  const m = /^cc_device=([A-Za-z0-9_-]{43}); Max-Age=34560000; Path=\/; HttpOnly; Secure; SameSite=Strict$/.exec(sc);
  assert.ok(m, sc);
  assert.ok(!r.body.includes(m[1]) && !r.body.includes(srv.token), '回應本文不含 cookie 與 token');
  const raw = rawDevices();
  assert.ok(!raw.includes(m[1]), 'devices.json 不含 cookie 原文');
  const list = JSON.parse(raw).devices;
  assert.equal(list.length, before + 1);
  const d = list.at(-1);
  assert.equal(d.hash, remote.hashCookie(m[1]));
  assert.equal(d.name, 'iPhone · Safari', '名稱由 user agent 產生');
  assert.deepEqual(Object.keys(d).sort(), ['createdAt', 'hash', 'id', 'lastUsedAt', 'name']);
  phone = { cookie: m[1], id: d.id, headers: { host: HOST, 'tailscale-user-login': LOGIN, cookie: `cc_device=${m[1]}` } };
});

test('配對頁輸入框自動排版（純函式）：打完第 4 個字就補上連字號；刪除時不補（才刪得掉）；游標跟著原本那個字', async () => {
  const { typedCode } = await import('../../features/remote/server/remote.js');
  const t = (v, c = v.length, del = false) => typedCode(v, c, del);
  assert.deepEqual(t('abc'), { value: 'ABC', caret: 3 });
  assert.deepEqual(t('abcd'), { value: 'ABCD-', caret: 5 }, '打完第 4 個字就補上 -');
  assert.deepEqual(t('ABCD-e'), { value: 'ABCD-E', caret: 6 });
  assert.deepEqual(t('ABCD', 4, true), { value: 'ABCD', caret: 4 }, '退格刪掉 -：不再補回來');
  assert.deepEqual(t('ABCD-', 5, true), { value: 'ABCD', caret: 4 }, '從 ABCD-E 刪掉 E：- 一起拿掉');
  assert.deepEqual(t('ABC', 3, true), { value: 'ABC', caret: 3 });
  assert.deepEqual(t('ABCD-EFGH'), { value: 'ABCD-EFGH', caret: 9 });
  assert.deepEqual(t('abcdefgh'), { value: 'ABCD-EFGH', caret: 9 }, '貼上沒有 - 的');
  assert.deepEqual(t(' ab cd-ef gh '), { value: 'ABCD-EFGH', caret: 9 }, '空白與多餘符號拿掉');
  assert.deepEqual(t('ABCD-EFGHX'), { value: 'ABCD-EFGH', caret: 9 }, '最多 8 個字');
  assert.deepEqual(t('ABXCD-EFG', 3), { value: 'ABXC-DEFG', caret: 3 }, '在中間插字：游標留在剛打的字後面');
  assert.deepEqual(t('ABCD-EFGH', 5), { value: 'ABCD-EFGH', caret: 5 });
  assert.deepEqual(t(''), { value: '', caret: 0 });
});

test('配對頁的頁內腳本：讀 fragment 的碼 → 從網址列拿掉 → POST /remote/pair → 成功導向 /，失敗顯示原因（在 vm 裡用假的 document 跑真的腳本）', async () => {
  const vm = await import('node:vm');
  const page = await req(srv.remote.port, remote.PAIR_PATH, UNPAIRED);
  const js = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(page.body)[1];
  const run = async (hash, pathname = remote.PAIR_PATH) => {
    const el = () => ({ textContent: '', className: '', hidden: false });
    const out = { msg: el(), help: el(), calls: [], replaced: null, to: null, submit: null, focused: false };
    out.msg.hidden = true;
    out['code-form'] = { addEventListener: (ev, fn) => { if (ev === 'submit') out.submit = fn; } };
    out.code = { value: '', selectionStart: null, focus: () => { out.focused = true; }, addEventListener: (ev, fn) => { if (ev === 'input') out.typed = fn; }, setSelectionRange: (a) => { out.code.selectionStart = a; } };
    let settle; const done = new Promise((r) => { settle = r; });
    const sandbox = {
      document: { getElementById: (id) => out[id] },
      location: { hash, pathname, replace: (u) => { out.to = u; } },
      history: { replaceState: (a, b, u) => { out.replaced = u; } },
      fetch: async (u, o) => { out.calls.push([u, o.method, o.headers['content-type']]); const r = await req(srv.remote.port, u, { ...UNPAIRED, 'content-type': o.headers['content-type'] }, o.method, o.body); setTimeout(settle, 20); return { json: async () => JSON.parse(r.body) }; },
      JSON, setTimeout,
    };
    vm.runInNewContext(js, sandbox);
    if (hash) await done;
    out.done = () => done;
    return out;
  };
  const none = await run('');
  assert.deepEqual([none.calls.length, none.msg.hidden, none.help.hidden, none.to, none.focused], [0, true, false, null, false], '沒帶碼：只顯示說明，不送任何請求；不搶焦點（手機不跳鍵盤）');
  // 輸入框接上自動排版：打到第 5 個字補 -，游標放回最後
  none.code.value = 'abcd'; none.code.selectionStart = 4; none.typed({ inputType: 'insertText' });
  assert.deepEqual([none.code.value, none.code.selectionStart], ['ABCD-', 5]);
  none.code.value = 'ABCD'; none.code.selectionStart = 4; none.typed({ inputType: 'deleteContentBackward' });
  assert.deepEqual([none.code.value, none.code.selectionStart], ['ABCD', 4], '退格刪掉 - 不會被補回來');
  // D14：在輸入框打短碼送出 → 同一條交換；空白不送
  let prevented = 0;
  const ev = { preventDefault: () => { prevented++; } };
  none.code.value = '   '; none.submit(ev);
  assert.deepEqual([prevented, none.calls.length], [1, 0], '空的不送，也不讓表單真的送出');
  const sc = await newCode();
  const n1 = (await remote.devices.get()).devices.length;
  none.code.value = ' ' + sc.short.toLowerCase() + ' '; none.submit(ev);
  assert.equal(none.help.hidden, true, '送出中藏起說明');
  await none.done();
  assert.deepEqual([prevented, none.calls, none.to], [2, [['/remote/pair', 'POST', 'application/json']], '/']);
  assert.equal((await remote.devices.get()).devices.length, n1 + 1);
  const typo = await run('');
  typo.code.value = 'ZZZZ-ZZZZ'; typo.submit(ev); await typo.done();
  assert.deepEqual([typo.to, typo.msg.className, typo.help.hidden], [null, 'err', false], '打錯：顯示原因、輸入框回來可以再打');
  assert.equal((await exchange((await newCode()).code)).status, 200); // 失敗次數歸零
  // D13：沒帶碼、網址還不是配對網址（例如從另一台電腦的工作台切換過來，第一個請求沒帶 SameSite=Strict 的 cookie）→ 自己再導覽一次到配對網址
  const retry = await run('', '/');
  assert.deepEqual([retry.calls.length, retry.to, retry.help.hidden, retry.msg.hidden, retry.replaced], [0, remote.PAIR_PATH, true, false, null], '只導覽、不送交換');
  assert.match(retry.msg.textContent, /正在確認/);
  const pc = await newCode();
  const n0 = (await remote.devices.get()).devices.length;
  const ok = await run('#' + pc.code);
  assert.deepEqual(ok.calls, [['/remote/pair', 'POST', 'application/json']]);
  assert.equal(ok.replaced, remote.PAIR_PATH, '配對碼從網址列拿掉');
  assert.equal(ok.to, '/', '成功後導向首頁');
  assert.equal((await remote.devices.get()).devices.length, n0 + 1);
  const bad = await run('#' + pc.code);
  assert.equal(bad.to, null); assert.equal(bad.msg.className, 'err'); assert.match(bad.msg.textContent, /配對碼無效或過期/); assert.equal(bad.help.hidden, false, '失敗時把怎麼做的說明放回來');
  assert.equal((await exchange((await newCode()).code)).status, 200); // 把失敗次數歸零，不影響後面的測試
});

test('AC3.3 配對後經遠端入口：首頁拿到 token、API 可用、WS 收到 hello（與本機相同）', async () => {
  const P = srv.remote.port, H = phone.headers;
  const page = await req(P, '/', H);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes(`<meta name="cc-token" content="${srv.token}">`), '首頁帶 token');
  const local = await req(localPort(), '/', {});
  // 遠端的首頁只多准一個自己的 wss（https 頁面的 WebSocket），其餘與本機逐字相同；本機的頁面不變
  assert.ok(page.body.includes(`connect-src 'self' wss://${HOST} ws://127.0.0.1:*`), 'CSP 准同源 wss');
  assert.equal(page.body.replace(` wss://${HOST}`, ''), local.body);
  assert.ok(!local.body.includes('wss://') && local.body.includes("connect-src 'self' ws://127.0.0.1:* ws://localhost:*"));
  for (const p of ['/js/app.js', '/js/api.js', '/js/wsurl.js', '/js/ui/remote.js', '/js/tabs.js', '/js/tabs/state.js', '/style.css', '/css/mobile.css', '/js/ui/spec/flow-format.js', '/vendor/xterm/lib/xterm.js', '/vendor/addon-fit/lib/addon-fit.js'])
    assert.equal((await req(P, p, H)).status, 200, p);
  assert.ok(!/(src|href)="(https?:)?\/\//.test(page.body), '首頁的資源都是相對路徑，換到 https://名稱:8443 底下照樣載得到');
  const T = { ...H, 'x-cc-token': srv.token };
  for (const p of ['/api/settings', '/api/plugins', '/api/conversations']) {
    const a = await req(P, p, T), b = await req(localPort(), p, { 'x-cc-token': srv.token });
    assert.equal(a.status, 200, p); assert.equal(JSON.parse(a.body).ok, true, p);
    assert.deepEqual(Object.keys(JSON.parse(a.body)), Object.keys(JSON.parse(b.body)), p + ' 與本機同一份回應格式');
  }
  assert.equal((await req(P, '/api/plugins', H)).status, 403, '沒 token 照舊 403（與本機相同）');
  const w = await req(P, '/api/state', { ...T, 'content-type': 'application/json', origin: 'https://' + HOST }, 'POST', '{}');
  assert.equal(w.status, 200, '帶同源 Origin 的 POST 可用');
  const hello = await wsFirst(P, { ...H, origin: 'https://' + HOST });
  assert.equal(hello && hello.t, 'hello'); assert.ok(Array.isArray(hello.terms));
  assert.deepEqual(Object.keys(hello), Object.keys(await wsFirst(localPort(), { host: '127.0.0.1:' + localPort() })));
  const again = await req(P, remote.PAIR_PATH, H);
  assert.equal(again.status, 302, '已配對的裝置再開配對網址：回工作台'); assert.equal(again.headers.location, '/#', '空的 # 蓋掉網址上還沒用的配對碼');
  assert.equal((await req(localPort(), remote.PAIR_PATH, {})).status, 404, '本機入口沒有配對頁');
});

test('T-002 #80 遠端前端拿到同一份 agent 能力資訊；x-cc-agent 經遠端入口照樣送到閘門（與本機結果相同）', async () => {
  const P = srv.remote.port, T = { ...phone.headers, 'x-cc-token': srv.token }, L = { 'x-cc-token': srv.token };
  const a = await req(P, '/api/agents', T), b = await req(localPort(), '/api/agents', L);
  assert.equal(a.status, 200);
  assert.deepEqual(JSON.parse(a.body), JSON.parse(b.body));
  assert.equal(JSON.parse(a.body).list[0].id, 'claude');
  assert.equal((await req(P, '/js/agents-map.js', phone.headers)).status, 200, '前端判斷邏輯照樣載得到');
  for (const ag of ['claude', 'fake', 'codex']) {
    const x = await req(P, '/api/actions', { ...T, 'x-cc-agent': ag }), y = await req(localPort(), '/api/actions', { ...L, 'x-cc-agent': ag });
    assert.deepEqual(JSON.parse(x.body), JSON.parse(y.body), ag);
    // #84：codex 分頁的動作目錄與 TuiProfile（遠端前端送進 PTY 的位元組依它算）與本機同一份
    if (ag === 'codex') { const r = JSON.parse(x.body); assert.equal(r.tui.paste.wrapInject, true); assert.equal(r.tui.keys.stash, undefined); assert.ok(r.list.some((a) => a.id === 'x-status')); }
  }
  assert.equal((await req(P, '/api/agents', phone.headers)).status, 403, '沒 token 照舊 403');
});

test('#71 檔案檢視頁：遠端沒有裝置 cookie 時只憑簽章網址進得來（Host、帳號照樣檢查），而且只拿得到檢視頁；換金鑰（撤銷裝置）後失效', async () => {
  const P = srv.remote.port;
  const list = JSON.parse((await req(P, `/api/conversations/${VIEW_SID}/notes`, { ...phone.headers, 'x-cc-token': srv.token })).body);
  assert.equal(list.ok, true, JSON.stringify(list)); assert.equal(list.viewer, true, '遠端裝置一律開檢視頁');
  const view = list.items.find((x) => x.name === 'mock.html').view;
  const img = view.replace(/[^/]+$/, 'img/a.png');
  const page = await req(P, view, phone.headers);
  assert.equal(page.status, 200); assert.match(page.headers['content-security-policy'], /^sandbox allow-scripts/);
  assert.ok(!page.body.includes(srv.token));
  // sandbox 頁面的子資源不帶 SameSite=Strict 的 cookie
  assert.equal((await req(P, img, UNPAIRED)).status, 200, '沒有 cookie 的子資源請求憑簽章放行');
  assert.equal((await req(P, view, UNPAIRED, 'HEAD')).status, 200);
  assert.equal((await req(P, img, { ...UNPAIRED, 'tailscale-user-login': 'friend@example.com' })).status, 403, '別人的帳號照樣 403');
  assert.equal((await req(P, img, { ...UNPAIRED, host: 'evil.example:8443' })).status, 403, 'Host 不對照樣 403');
  assert.equal((await req(P, img, UNPAIRED, 'POST')).status, 403, '只有 GET／HEAD');
  const forged = img.replace(/\/view\/([^/]+)\/([^/]+)\//, (m, a) => `/view/${a}/${'A'.repeat(32)}/`);
  assert.equal((await req(P, forged, UNPAIRED)).status, 403, '簽章不對：跟其他未配對請求一樣擋在閘門');
  // 簽章網址的前綴接上別的路徑也只會進到檢視 handler（不認得就 404），碰不到 API、靜態檔與首頁
  const head = view.replace(/[^/]+$/, '');
  for (const p of [head + '..%2F..%2F..%2Fapi%2Fsettings', head + '../../../../api/settings', head + '../../../../style.css', head + '../../../../'])
    assert.ok([403, 404].includes((await req(P, p, UNPAIRED)).status), p);
  assert.equal((await req(P, '/api/settings', { ...UNPAIRED, 'x-cc-token': srv.token })).status, 403, '其他路徑沒 cookie 照舊 403');
  // 撤銷任何一台裝置都換金鑰：之前發出去的網址全部失效
  await remote.devices.update((d) => { d.devices.push({ id: 'dev-view', hash: remote.hashCookie('view-revoke-cookie-value-0123456789'), name: '暫時', createdAt: Date.now(), lastUsedAt: 0 }); });
  const rv = await req(localPort(), '/api/remote/devices/revoke', { 'x-cc-token': srv.token, 'content-type': 'application/json' }, 'POST', JSON.stringify({ id: 'dev-view' }));
  assert.equal(JSON.parse(rv.body).ok, true, rv.body);
  assert.equal((await req(P, img, UNPAIRED)).status, 403);
  assert.equal((await req(P, view, phone.headers)).status, 404, '有 cookie 也只是 404（舊簽章）');
});

test('D11 每次使用續期：lastUsedAt 與重發 cookie 同一個節流，一分鐘內只寫一次', async () => {
  const P = srv.remote.port, H = phone.headers;
  const last = async () => { await flush(); return JSON.parse(rawDevices()).devices.find((d) => d.id === phone.id).lastUsedAt; };
  skew += 61 * 1000;
  const a = await req(P, '/style.css', H);
  assert.deepEqual(a.headers['set-cookie'], [remote.cookieHeader(phone.cookie)], '續期：同一個值、重新起算 400 天');
  const t1 = await last();
  assert.ok(Math.abs(t1 - now()) < 5000);
  skew += 30 * 1000;
  for (const p of ['/', '/style.css']) assert.equal((await req(P, p, H)).headers['set-cookie'], undefined, '一分鐘內不重發');
  assert.equal(await wsFirst(P, H).then((m) => m.t), 'hello');
  assert.equal(await last(), t1, '一分鐘內不再寫檔');
  skew += 31 * 1000;
  assert.equal((await req(P, '/api/plugins', { ...H, 'x-cc-token': srv.token })).headers['set-cookie'].length, 1);
  assert.ok((await last()) >= t1 + 60 * 1000);
  assert.ok(!rawDevices().includes(phone.cookie));
  assert.equal((await req(localPort(), '/', {})).headers['set-cookie'], undefined, '本機入口不發 cookie');
});

test('AC4.2 配對碼用過、錯誤、過期都換不到 cookie；連續錯 5 次暫停所有配對 1 分鐘', async () => {
  const count = () => JSON.parse(rawDevices()).devices.length;
  const n0 = count();
  const bad = async (r, tag) => { assert.equal(r.status, 403, tag); assert.equal(r.headers['set-cookie'], undefined, tag); assert.match(JSON.parse(r.body).error, /配對碼無效或過期/, tag); assert.ok(!r.body.includes(srv.token)); };
  // 從乾淨的計數開始：成功一次會歸零（前面的測試送過失敗的交換）
  const used = await newCode();
  assert.equal((await exchange(used.code)).status, 200);
  await bad(await exchange(used.code), '用過的');                                     // 1
  const live = await newCode();
  await bad(await exchange('0'.repeat(32)), '錯的');                                  // 2
  await bad(await req(srv.remote.port, remote.PAIR_PATH, { ...UNPAIRED, 'content-type': 'application/x-www-form-urlencoded' }, 'POST', 'code=' + live.code), '不是 JSON');   // 3
  assert.equal((await exchange(live.code)).status, 200, '中間錯了三次，正確的碼還是能用，也把次數歸零');
  const old = await newCode();
  skew += 5 * 60 * 1000;
  await bad(await exchange(old.code), '過期的');                                      // 1
  for (let i = 0; i < 3; i++) await bad(await exchange('wrong-' + i), '錯 ' + i);     // 2～4
  await bad(await req(srv.remote.port, remote.PAIR_PATH, JSON_H, 'POST', JSON.stringify({ code: 'x'.repeat(5000) })), '超過大小上限'); // 5 → 鎖
  const fresh = await newCode();
  const locked = await exchange(fresh.code);
  assert.equal(locked.status, 429, '鎖定中，正確的碼也不收'); assert.equal(locked.headers['set-cookie'], undefined);
  assert.equal(locked.headers['retry-after'], '60'); assert.match(JSON.parse(locked.body).error, /暫停/);
  assert.equal((await req(srv.remote.port, '/', UNPAIRED)).status, 200, '鎖定只擋交換，配對頁照常');
  assert.equal((await req(srv.remote.port, '/', phone.headers)).status, 200, '已配對的裝置不受影響');
  skew += 59 * 1000;
  assert.equal((await exchange(fresh.code)).status, 429);
  skew += 1000;
  assert.equal((await exchange(fresh.code)).status, 200, '1 分鐘後恢復');
  assert.equal(count(), n0 + 3, '只有三次成功的交換各多一個裝置');
});

test('安全底線 3：遠端裝置不能叫主機開 Release 頁或下載安裝檔（一律 403）；GET /api/update 告訴前端是不是本機', async () => {
  const T = { ...phone.headers, 'x-cc-token': srv.token, 'content-type': 'application/json' };
  for (const p of ['/api/update/open-download', '/api/update/open-release']) {
    const r = await req(srv.remote.port, p, T, 'POST', '{}');
    assert.equal(r.status, 403, p); assert.match(r.body, /只能在這台電腦/, p);
  }
  assert.equal(JSON.parse((await req(srv.remote.port, '/api/update', T)).body).local, false, '遠端：前端改在手機上開連結、隱藏下載鈕');
  const L = localPort();
  assert.equal(JSON.parse((await req(L, '/api/update', { host: '127.0.0.1:' + L, 'x-cc-token': srv.token })).body).local, true);
});

test('AC8.2 別名遇到別家 header 回 unsupported、遠端寫入回 403、claude 停用時新舊路徑回應相同', async () => {
  const { settings } = await import('../core/settings.js');
  const { featureGate } = await import('../core/agents/gate.js');
  const setClaude = (on) => settings.update((d) => { d.agents.claude = { ...d.agents.claude, enabled: on }; });
  const gateOut = async () => { let out = null; await featureGate('account', () => settings.get())({ get: () => undefined, headers: {} }, { json: (b) => { out = b; } }, () => { out = 'next'; }); return out; };
  const L = localPort(), TR = { ...phone.headers, 'x-cc-token': srv.token, 'content-type': 'application/json' };
  const SUBS = ['token', 'key', 'cred-remove', 'import', 'env-delete', 'test', 'open', 'logout'];
  const local = async (p, agent) => { const r = await req(L, p, { ...LH(), ...(agent ? { 'x-cc-agent': agent } : {}) }); return { status: r.status, body: JSON.parse(r.body) }; };
  try {
    for (const on of [true, false]) {
      await setClaude(on);
      assert.equal((await local('/api/account', 'codex')).body.unsupported, true, `claude ${on ? '啟用' : '停用'}：帶 codex header 的別名回 unsupported`);
      assert.equal((await local('/api/agents/claude/account', 'codex')).body.unsupported, true);
      for (const base of ['/api/account', '/api/agents/claude/account']) for (const s of SUBS) {
        const r = await req(srv.remote.port, `${base}/${s}`, TR, 'POST', '{}');
        assert.equal(r.status, 403, `${base}/${s}（claude ${on ? '啟用' : '停用'}）`);
      }
    }
    // 現在是停用：新舊路徑本機 GET 完全相同，而且就是 featureGate('account') 的輸出
    const want = await gateOut();
    assert.equal(want.unsupported, true);
    const a = await local('/api/account'), b = await local('/api/agents/claude/account');
    assert.deepEqual(a, b);
    assert.deepEqual(a, { status: 200, body: want });
  } finally { await setClaude(true); }
});

test('AC4.4 遠端（即使已配對）不能產生配對碼、列出或撤銷裝置；也不能開關遠端存取。其餘照舊可用', async () => {
  let P = srv.remote.port; const T = { ...phone.headers, 'x-cc-token': srv.token, 'content-type': 'application/json' };
  const rs = (p, method, body) => req(P, p, T, method, body);
  // /api/remote 底下對遠端預設全擋：還沒做的列出／撤銷路徑也已經是 403，後續切片加路由時不必各自記得擋
  for (const [p, method] of [['/api/remote/pair-code', 'POST'], ['/api/remote/status', 'GET'], ['/api/remote/recheck', 'POST'], ['/api/remote/devices', 'GET'], ['/api/remote/devices/revoke', 'POST'], ['/api/remote/anything-else', 'DELETE']]) {
    const r = await rs(p, method, method === 'POST' ? '{}' : undefined);
    assert.equal(r.status, 403, method + ' ' + p); assert.ok(!/svg|remote\/pair#/.test(r.body), p);
  }
  assert.equal((await req(localPort(), '/api/remote/devices', LH())).status, 200, '對照：本機入口同一條路徑不是 403（上面的 403 來自遠端這個條件）');
  assert.equal((await req(localPort(), '/api/remote/anything-else', LH(), 'DELETE')).status, 404);
  assert.equal((await req(localPort(), '/api/remote/status', LH())).status, 200);
  const cur = async () => JSON.parse((await req(localPort(), '/api/settings', LH())).body).settings.plugins;
  for (const on of [false, true, 'true']) assert.equal((await rs('/api/plugins/toggle', 'POST', JSON.stringify({ id: 'remote', on }))).status, 403, 'toggle ' + on);
  assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ plugins: { ...(await cur()), remote: false } }))).status, 403, '設定 API 也不能關');
  assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ plugins: {} }))).status, 403, '整包換掉（等於關）也不行');
  assert.equal((await cur()).remote, true, '開關沒被動到');
  assert.equal((await req(P, '/', phone.headers)).status, 200);
  // 另一個方向：關著的時候遠端請求本來就全擋，改由本機關掉後確認遠端打不開
  assert.equal(JSON.parse((await req(localPort(), '/api/plugins/toggle', LH(), 'POST', JSON.stringify({ id: 'remote', on: false }))).body).ok, true, '本機入口可以關');
  await srv.remote.settled(); // 執行中關掉立即生效（AC9.1）：遠端入口整個收掉
  await assert.rejects(rs('/api/plugins/toggle', 'POST', JSON.stringify({ id: 'remote', on: true })), '關掉後遠端無法自己打開（連不上）');
  assert.equal((await cur()).remote, false);
  assert.equal(JSON.parse((await req(localPort(), '/api/plugins/toggle', LH(), 'POST', JSON.stringify({ id: 'remote', on: true }))).body).ok, true);
  await srv.remote.settled();
  P = srv.remote.port; // 重新打開後是新的遠端入口埠；同一個 cookie 照用
  // 其他插件與設定：遠端與本機相同（AC3.3）
  const notes = (await cur()).notes;
  const t = await rs('/api/plugins/toggle', 'POST', JSON.stringify({ id: 'notes', on: false }));
  assert.equal(t.status, 200); assert.equal((await cur()).notes, false);
  const keep = await rs('/api/settings', 'POST', JSON.stringify({ plugins: { ...(await cur()), notes: true } }));
  assert.equal(keep.status, 200, '沒動到 remote 的 plugins 設定可以存'); assert.equal((await cur()).notes, true); assert.equal((await cur()).remote, true);
  if (notes === undefined) await rs('/api/settings', 'POST', JSON.stringify({ plugins: { remote: true } }));
  assert.equal(JSON.parse((await rs('/api/settings', 'POST', JSON.stringify({ fontSize: 15 }))).body).ok, true);
  // 用量額度（#57）：開關＝同意讀這台電腦的登入 token，遠端不能開也不能關
  for (const on of [true, false]) assert.equal((await rs('/api/plugins/toggle', 'POST', JSON.stringify({ id: 'quota', on }))).status, 403, 'quota toggle ' + on);
  assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ plugins: { ...(await cur()), quota: true } }))).status, 403, '設定 API 也不能開');
  assert.equal((await cur()).quota, undefined, '沒被打開');
  assert.equal(JSON.parse((await req(localPort(), '/api/plugins/toggle', LH(), 'POST', JSON.stringify({ id: 'quota', on: true }))).body).ok, true, '本機可以開');
  assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ plugins: { ...(await cur()), quota: false } }))).status, 403, '遠端也不能關');
  assert.equal(JSON.parse((await rs('/api/settings', 'POST', JSON.stringify({ plugins: { ...(await cur()), notes: true } }))).body).ok, true, '沒動到 quota 的 plugins 設定可以存');
  // agent 的指令路徑（T-002 #79）：會被拿去 spawn，遠端不能設；同一個 agent 的其他欄位照常
  assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ agents: { codex: { bin: '/tmp/x/codex' } } }))).status, 403, 'agents[id].bin 只能在本機設定');
  assert.equal(JSON.parse((await req(localPort(), '/api/settings', LH())).body).settings.agents.codex.bin, undefined);
  assert.equal(JSON.parse((await rs('/api/settings', 'POST', JSON.stringify({ agents: { claude: { effort: 'medium' } } }))).body).ok, true);
  // codex 即時狀態（codexLive）：會連這台電腦的 codex daemon，遠端不能開也不能關（帶這個鍵就整個拒絕，設定不變）；本機照常
  for (const v of [true, false]) assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ codexLive: v }))).status, 403, 'codexLive ' + v);
  assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ codexLive: true, termFontSize: 17 }))).status, 403, '夾帶其他鍵也整包拒絕');
  const se0 = JSON.parse((await req(localPort(), '/api/settings', LH())).body).settings;
  assert.equal(se0.codexLive, false, '遠端沒打開');
  assert.equal(se0.agents.codex.enabled, false, '前提：codex 沒啟用，下面本機打開也不會去連這台電腦的 codex daemon'); assert.notEqual(se0.termFontSize, 17, '被拒的那包其他鍵也沒存');
  assert.equal(JSON.parse((await req(localPort(), '/api/settings', LH(), 'POST', JSON.stringify({ codexLive: true }))).body).settings.codexLive, true, '本機可以開');
  assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ codexLive: false }))).status, 403, '遠端也不能關');
  assert.equal(JSON.parse((await req(localPort(), '/api/settings', LH(), 'POST', JSON.stringify({ codexLive: false }))).body).settings.codexLive, false, '本機可以關');
  assert.equal(JSON.parse((await rs('/api/settings', 'POST', JSON.stringify({ termFontSize: se0.termFontSize }))).body).ok, true, '沒帶 codexLive 的設定遠端照常可存');
  // 登入方式（T-002 #121、AC13.6）：決定子行程帶哪一把金鑰，遠端不能選、也不能改回「不指定」（null）
  for (const m of ['key', 'account', null]) assert.equal((await rs('/api/settings', 'POST', JSON.stringify({ agents: { claude: { authMethod: m } } }))).status, 403, 'authMethod ' + m);
  assert.equal('authMethod' in JSON.parse((await req(localPort(), '/api/settings', LH())).body).settings.agents.claude, false, '設定不變');
  // 帳號區的寫入類（AC14.6）：遠端一律 403，不碰憑證庫、不跑 claude
  for (const p of ['/api/account/token', '/api/account/key', '/api/account/cred-remove', '/api/account/import', '/api/account/env-delete', '/api/account/test', '/api/account/open', '/api/account/logout'])
    assert.equal((await rs(p, 'POST', '{}')).status, 403, p);
  assert.equal(JSON.parse((await req(localPort(), '/api/plugins/toggle', LH(), 'POST', JSON.stringify({ id: 'quota', on: false }))).body).ok, true);
});

// ── S10：切換電腦的清單、配對頁說明 ──
// 同帳號（UserID 42）：一台在線的 Windows、一台離線的 Windows、一支 iPhone、一台 Android 平板；另一個使用者（UserID 7）分享進來的電腦
const PEER = (o) => ({ UserID: 42, OS: 'windows', Online: false, HostName: '', ...o });
const PEERS_STATUS = JSON.stringify({ BackendState: 'Running',
  Self: { DNSName: DNS + '.', UserID: 42, OS: 'macOS', Online: true, HostName: "Rex's <MacBook> Pro" },
  User: { 42: { LoginName: LOGIN }, 7: { LoginName: 'friend@example.com' } },
  Peer: {
    'nodekey:aa': PEER({ HostName: 'Rex-MSI', DNSName: 'rex-msi.tail1234.ts.net.' }),
    'nodekey:bb': PEER({ HostName: 'localhost', DNSName: 'iphone-15.tail1234.ts.net.', OS: 'iOS', Online: true }),
    'nodekey:cc': PEER({ HostName: 'DESKTOP-VNQRF8T', DNSName: 'Desktop-VNQRF8T.tail1234.ts.net.', Online: true }),
    'nodekey:dd': PEER({ HostName: 'Friend-PC', DNSName: 'friend-pc.tail9999.ts.net.', UserID: 7, Online: true }),
    'nodekey:ee': PEER({ HostName: 'Tab', DNSName: 'tab.tail1234.ts.net.', OS: 'Android', Online: true }),
  } });
const WANT_PEERS = [
  { name: 'DESKTOP-VNQRF8T', dnsName: 'desktop-vnqrf8t.tail1234.ts.net', os: 'windows', online: true, url: 'https://desktop-vnqrf8t.tail1234.ts.net:8443/' },
  { name: 'Rex-MSI', dnsName: 'rex-msi.tail1234.ts.net', os: 'windows', online: false, url: 'https://rex-msi.tail1234.ts.net:8443/' },
];

test('AC12.1 parsePeers（純函式）：只留同帳號的電腦，排除手機與別人的裝置；去掉 DNS 名稱結尾的點；在線的排前面', () => {
  assert.deepEqual(remote.parsePeers(PEERS_STATUS, 8443), { self: { name: "Rex's <MacBook> Pro", dnsName: DNS }, peers: WANT_PEERS });
  assert.deepEqual(remote.parsePeers(STATUS, 8443), { self: { name: 'my-mac', dnsName: DNS }, peers: [] }, '沒有其他電腦；HostName 空的退回 DNS 名稱第一段');
  assert.equal(remote.parsePeers('not json'), null);
  assert.equal(remote.parsePeers('{"BackendState":"NeedsLogin","Self":{"DNSName":"","UserID":0},"User":{}}'), null, '讀不到本機身分');
  const one = (peer, port = 8443) => remote.parsePeers(JSON.stringify({ Self: { DNSName: DNS + '.', UserID: 42 }, User: { 42: { LoginName: LOGIN } }, Peer: { k: peer } }), port).peers;
  assert.deepEqual(one(PEER({ DNSName: 'pc.tail1234.ts.net.' }), 443).map((p) => [p.name, p.url]), [['pc', 'https://pc.tail1234.ts.net/']], '對外埠 443 不寫埠；HostName 空的用 DNS 名稱第一段');
  for (const os of ['iOS', 'ios', 'IOS', 'android', 'Android', ' iOS ']) assert.deepEqual(one(PEER({ DNSName: 'p.tail1234.ts.net.', OS: os })), [], os);
  for (const os of ['macOS', 'windows', 'linux', '', undefined]) assert.equal(one(PEER({ DNSName: 'p.tail1234.ts.net.', OS: os })).length, 1, String(os));
  assert.deepEqual(one(PEER({ DNSName: 'p.tail1234.ts.net.', UserID: '42' })).length, 1, 'UserID 是字串也認得');
  // 組不出安全網址的整筆丟掉（這些網址會交給瀏覽器開）
  for (const dns of ['', '.', 'evil.example/x?.ts.net.', 'a b.ts.net.', 'user@evil.example.', 'x.ts.net:9999', '-bad.ts.net.', undefined, 42, DNS + '.'])
    assert.deepEqual(one(PEER({ DNSName: dns })), [], String(dns));
  for (const bad of [null, 'str', 7, { UserID: 42 }]) assert.deepEqual(one(bad), [], JSON.stringify(bad));
  assert.equal(one(PEER({ DNSName: 'p.tail1234.ts.net.', Online: 'yes' }))[0].online, false, 'Online 不是布林 true 就當離線');
  const many = remote.parsePeers(JSON.stringify({ Self: { DNSName: DNS + '.', UserID: 42 }, User: { 42: { LoginName: LOGIN } }, Peer: { a: PEER({ HostName: 'b-off', DNSName: 'b.t.ts.net.' }), b: PEER({ HostName: 'z-on', DNSName: 'z.t.ts.net.', Online: true }), c: PEER({ HostName: 'a-off', DNSName: 'a.t.ts.net.' }), d: PEER({ HostName: 'c-on', DNSName: 'c.t.ts.net.', Online: true }) } })).peers;
  assert.deepEqual(many.map((p) => p.name), ['c-on', 'z-on', 'a-off', 'b-off']);
});

test('createPeers：結果快取 10 秒（時鐘可注入）、讀不到時短暫快取、has 只認最近一次清單裡的網址', async () => {
  let t = 1000, n = 0, out = PEERS_STATUS, code = 0;
  const peers = remote.createPeers({ exec: async (args) => { n++; assert.deepEqual(args, ['status', '--json']); return { code, out }; }, publicPort: 8443, now: () => t, probe: async () => true });
  assert.equal(peers.has(WANT_PEERS[0].url), false, '還沒讀過：什麼都不認');
  assert.equal(peers.isSelf(`https://${DNS}:8443/`), false, '還沒讀過：也不認自己');
  assert.deepEqual((await peers.get()).peers, WANT_PEERS);
  assert.equal(peers.selfDns(), DNS);
  assert.equal(peers.isSelf(`https://${DNS}:8443/`), true, '自己的網址（別台電腦清單裡的這台）');
  for (const u of [`https://${DNS}:8443/x`, `http://${DNS}:8443/`, `https://${DNS}/`, WANT_PEERS[0].url, '', null]) assert.equal(peers.isSelf(u), false, String(u));
  await peers.get(); t += 9999; await peers.get();
  assert.equal(n, 1, '10 秒內不重跑 tailscale');
  t += 2; out = STATUS;
  assert.deepEqual((await peers.get()).peers, []); assert.equal(n, 2);
  assert.equal(peers.has(WANT_PEERS[0].url), false, '清單換了，舊網址不再認');
  out = PEERS_STATUS; peers.stale(); assert.deepEqual((await peers.get()).peers, WANT_PEERS, 'stale：下一次不看快取'); assert.equal(n, 3);
  for (const u of WANT_PEERS.map((p) => p.url)) assert.equal(peers.has(u), true, u);
  for (const u of [WANT_PEERS[0].url + 'x', WANT_PEERS[0].url.replace('https:', 'http:'), WANT_PEERS[0].url.replace(':8443', ':443'), 'https://evil.ts.net:8443/', 'https://friend-pc.tail9999.ts.net:8443/', 'https://iphone-15.tail1234.ts.net:8443/', `https://${DNS}:8443/`, '', null, undefined])
    assert.equal(peers.has(u), false, String(u));
  code = 1; t += 10001;
  assert.equal(await peers.get(), null, 'tailscale 失敗'); assert.equal(n, 4);
  await peers.get(); assert.equal(n, 4, '讀不到也短暫快取');
  assert.equal(peers.has(WANT_PEERS[0].url), true, '一次讀不到不會忘掉上次成功的清單（Electron 仍在 App 內切過去）');
  t += 3001; code = 0; assert.ok(await peers.get()); assert.equal(n, 5);
  peers.stale(); const [a, b] = await Promise.all([peers.get(), peers.get()]); assert.equal(a, b); assert.equal(n, 6, '同時要兩次只跑一次');
});

test('checkPeers：Tailscale 說在線、但工作台連不上（失敗、逾時、502～504）的改成離線並排到後面；離線的不探', async () => {
  const list = { self: { name: 'me', dnsName: DNS }, peers: [
    { name: 'a-up', dnsName: 'a.t.ts.net', online: true, url: 'https://a.t.ts.net:8443/' },
    { name: 'b-dead', dnsName: 'b.t.ts.net', online: true, url: 'https://b.t.ts.net:8443/' },
    { name: 'c-hang', dnsName: 'c.t.ts.net', online: true, url: 'https://c.t.ts.net:8443/' },
    { name: 'd-off', dnsName: 'd.t.ts.net', online: false, url: 'https://d.t.ts.net:8443/' },
  ] };
  const seen = [];
  const probe = (url) => { seen.push(url); if (url.startsWith('https://a.')) return Promise.resolve(true); if (url.startsWith('https://b.')) return Promise.reject(new Error('ECONNREFUSED')); return new Promise(() => {}); };
  const r = await remote.checkPeers(list, probe, 50);
  assert.deepEqual(r.peers.map((p) => [p.name, p.online]), [['a-up', true], ['b-dead', false], ['c-hang', false], ['d-off', false]]);
  assert.deepEqual(seen.sort(), ['https://a.t.ts.net:8443/', 'https://b.t.ts.net:8443/', 'https://c.t.ts.net:8443/'], '離線的不探');
  assert.equal(list.peers[1].online, true, '不改傳進來的那一份');
  assert.equal(await remote.checkPeers(null, probe), null);
  // 預設的探測：有回應就算（含 403），502～504 算離線
  const http = await import('node:http');
  for (const [status, want] of [[200, true], [403, true], [502, false], [503, false], [504, false]]) {
    const srv = http.createServer((q, res) => { res.statusCode = status; res.end(); });
    await listenLocal(srv, 0); // CC-87：bad port 會讓 fetch 直接失敗、斷言失敗時 server 沒關整支掛著
    try { assert.equal(await remote.probeWorkbench(`http://127.0.0.1:${srv.address().port}/`), want, String(status)); } finally { srv.closeAllConnections(); srv.close(); }
  }
});

test('AC12.2 切換器的選單項目與前往方式（前端純邏輯）：畫面這台打勾在最上面、人坐在前面那台標本機、在線的可點、離線的不可點並標離線；沒有其他電腦顯示一句話', async () => {
  const { peerMenuItems, peerTarget, peerUrl, keepPeers, PEER_TEXT, NEW_WIN_ICON } = await import('../web/js/peerlist.js');
  const data = { ok: true, ...remote.parsePeers(PEERS_STATUS, 8443), remote: true };
  const went = [];
  const items = peerMenuItems(data, (p) => went.push(p.url));
  const view = (its) => its.map((it) => (it === 'sep' ? 'sep' : [it.icon, it.label, it.hint, !!it.disabled, !!it.cur]));
  assert.deepEqual(view(items), [
    ['check', "Rex's <MacBook> Pro", undefined, false, true], 'sep',
    ['monitor', 'DESKTOP-VNQRF8T', undefined, false, false],
    ['monitor', 'Rex-MSI', '離線', true, false],
  ], '遠端（手機）不知道人在哪台前面：不標本機');
  assert.equal(view(peerMenuItems({ ...data, remote: false }, () => {}))[0][2], PEER_TEXT.local, '本機入口：畫面這台就是本機');
  assert.equal(PEER_TEXT.local, '本機');
  const inApp = view(peerMenuItems(data, () => {}, WANT_PEERS[0].dnsName));
  assert.deepEqual(inApp.map((it) => (it === 'sep' ? it : it[2])), [undefined, 'sep', '本機', '離線'], 'App 內的遠端畫面：preload 給的那台標本機、畫面這台只打勾');
  assert.equal(view(peerMenuItems({ ...data, remote: false }, () => {}, WANT_PEERS[0].dnsName))[2][2], undefined, '本機入口不理 localDns');
  for (const it of items) if (it !== 'sep') it.fn();
  assert.deepEqual(went, [WANT_PEERS[0].url], '只有在線的那一台會前往');
  const alone = peerMenuItems({ ok: true, self: { name: 'my-mac', dnsName: DNS }, peers: [] }, () => assert.fail('不該呼叫'));
  assert.deepEqual(alone.map((it) => it.label || it), ['my-mac', 'sep', '同一個 Tailscale 帳號底下沒有其他電腦']);
  assert.equal(alone[2].disabled, true); assert.equal(PEER_TEXT.none, alone[2].label);
  for (const bad of [null, undefined, {}, { ok: false, error: 'x' }, { ok: true }]) assert.deepEqual(peerMenuItems(bad, () => {}), [], JSON.stringify(bad));
  // 「在新視窗開啟」：只有給了 openWin（Electron 桌面 App）才有；只加在在線的其他電腦那列，打勾那列與離線的都不加；點了交給 openWin、不觸發整列
  assert.ok(items.every((it) => it === 'sep' || !it.side), '沒給 openWin（瀏覽器、手機）：不加');
  const wins = [], gone = [];
  const withWin = peerMenuItems(data, (p) => gone.push(p.url), null, (p) => wins.push(p.url));
  assert.deepEqual(withWin.map((it) => (it === 'sep' ? it : it.side ? [it.side.icon, it.side.title] : null)), [null, 'sep', [NEW_WIN_ICON, PEER_TEXT.newWin], null]);
  assert.equal(NEW_WIN_ICON, 'house-arrow-right'); assert.equal(PEER_TEXT.newWin, '在新視窗開啟');
  withWin[2].side.fn();
  assert.deepEqual([wins, gone], [[WANT_PEERS[0].url], []], '點列尾按鈕只開新視窗');
  assert.ok(!peerMenuItems({ ok: true, self: { name: 'my-mac', dnsName: DNS }, peers: [] }, () => {}, null, () => {}).some((it) => it.side), '沒有其他電腦：沒有按鈕');
  // 遠端（手機）同一個分頁前往；本機入口另開（瀏覽器是新分頁、Electron 交給系統瀏覽器）。由伺服器回的 remote 決定
  assert.equal(peerTarget({ ...data, remote: true }), 'same');
  for (const r of [false, undefined, 'true', 1]) assert.equal(peerTarget({ ...data, remote: r }), 'new', String(r));
  // 只前往清單裡在線電腦的 https 網址
  assert.equal(peerUrl(data, data.peers[0]), WANT_PEERS[0].url);
  assert.equal(peerUrl(data, data.peers[1]), null, '離線的不前往');
  assert.equal(peerUrl(data, { name: 'x', online: true, url: 'https://evil.example/' }), null, '不在清單裡');
  assert.equal(peerUrl({ ...data, peers: [{ name: 'x', online: true, url: 'http://pc.tail1234.ts.net:8443/' }] }, { url: 'http://pc.tail1234.ts.net:8443/' }), null, '不是 https');
  assert.equal(peerUrl({ ...data, peers: [{ name: 'x', online: true, url: 'javascript:alert(1)' }] }, { url: 'javascript:alert(1)' }), null);
  assert.equal(peerUrl(null, data.peers[0]), null);
  // 一時沒抓到不把入口藏起來；插件關掉（off）或本來就沒有成功的資料才換
  assert.equal(keepPeers(data, { ok: false, error: 'x' }), true);
  for (const [prev, next] of [[data, { ok: false, off: true }], [data, { ...data }], [null, { ok: false, error: 'x' }], [{ ok: false }, { ok: false, error: 'x' }]]) assert.equal(keepPeers(prev, next), false, JSON.stringify(next));
  // 入口的接線（讀原始碼守門）：插件關著不抓資料、入口藏起來；Electron 只把清單裡的網址交給系統瀏覽器
  const src = (f) => fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
  const ui = src('../web/js/ui/peers.js');
  assert.match(ui, /if \(!plug\.on\('remote\.peers'\)\) \{[^}]*pending = null; data = null;[^}]*return Promise\.resolve\(null\); \}/, '插件關著：不發請求，進行中的那一次也作廢');
  assert.match(ui, /peersReady = \(\) => !!\(plug\.on\('remote\.peers'\) && data && data\.ok && data\.self\)/);
  assert.match(ui, /el\.classList\.toggle\('hide', !on\)/);
  const html = src('../web/index.html');
  for (const id of ['pc-btn', 'pc-row']) assert.match(html, new RegExp(`<button id="${id}" class="[^"]*\\bhide\\b[^"]*"`), id + ' 預設不顯示');
  assert.match(html, /<button id="pc-row" class="m-only hide"/, '抽屜裡那一列只在手機版面出現');
  assert.match(src('../../electron/main.js'), /isPeer = \(u\) => remote\.peers\.has\(u\);/, 'Electron：「清單裡的電腦」只認伺服器最近一次讀到的清單（去向見 D14 的測試）');
});

const peersApi = async (port, headers) => { const r = await req(port, '/api/remote/peers', headers); return { status: r.status, body: r.body, json: (() => { try { return JSON.parse(r.body); } catch { return null; } })() }; };
test('AC12.1 電腦清單 API：本機與已配對的遠端都讀得到本機名稱與兩台電腦（一台在線、一台離線，各帶網址），不含手機與別人的裝置', async () => {
  fs.writeFileSync(TS_OUT, PEERS_STATUS);
  skew += 11000; // 讓先前快取的清單過期
  const local = await peersApi(localPort(), LH());
  assert.equal(local.status, 200);
  assert.deepEqual(local.json, { ok: true, self: { name: "Rex's <MacBook> Pro", dnsName: DNS }, peers: WANT_PEERS, remote: false });
  const T = { ...phone.headers, 'x-cc-token': srv.token };
  const far = await peersApi(srv.remote.port, T);
  assert.equal(far.status, 200);
  assert.deepEqual(far.json, { ...local.json, remote: true }, '已配對的遠端讀到同一份；remote 由伺服器依入口判定');
  assert.ok(!/iphone|friend|tab\.tail/i.test(far.body), far.body);
  // 短暫快取：連續讀不重跑 tailscale；過了 10 秒才重讀
  const n0 = tsCalls().length;
  await peersApi(localPort(), LH()); await peersApi(srv.remote.port, T);
  assert.equal(tsCalls().length, n0, '10 秒內不起子行程');
  // 只開放唯讀的這一條：同一路徑的其他方法、/api/remote 底下其他路徑對遠端仍是 403（AC4.4 不變）
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await req(srv.remote.port, '/api/remote/peers', { ...T, 'content-type': 'application/json' }, method, method === 'DELETE' ? undefined : '{}')).status, 403, method);
  for (const p of ['/api/remote/peers/', '/api/remote/peers/x', '/api/remote/devices', '/api/remote/status']) assert.equal((await req(srv.remote.port, p, T)).status, 403, p);
  assert.equal((await req(srv.remote.port, '/api/remote/peers', phone.headers)).status, 403, '已配對但沒帶 token：照舊 403');
  assert.equal((await req(localPort(), '/api/remote/peers', {})).status, 403, '本機沒帶 token：照舊 403');
});

test('AC12.3 遠端、未配對請求電腦清單 API → 403，回應不含任何電腦名稱', async () => {
  for (const h of [UNPAIRED, { ...UNPAIRED, 'x-cc-token': srv.token }, { ...UNPAIRED, 'x-cc-token': srv.token, cookie: 'cc_device=' + 'x'.repeat(43) }, { ...withoutKey(phone.headers, 'tailscale-user-login'), 'x-cc-token': srv.token }, { ...phone.headers, host: 'evil.ts.net:8443', 'x-cc-token': srv.token }]) {
    const r = await peersApi(srv.remote.port, h);
    assert.equal(r.status, 403, JSON.stringify(h));
    assert.ok(!/rex-msi|desktop|MacBook|ts\.net/i.test(r.body), r.body);
  }
  for (const p of ['/api/remote/peers?x=1', '/api/remote/peers/', '//api/remote/peers', '/API/remote/peers']) assert.equal((await req(srv.remote.port, p, { ...UNPAIRED, 'x-cc-token': srv.token })).status, 403, p);
});

test('電腦清單 API：讀不到 Tailscale 狀態回錯誤訊息；插件關閉時回未啟用、不執行 tailscale', async () => {
  const saved = fs.readFileSync(TS_OUT, 'utf8');
  fs.rmSync(TS_OUT); skew += 11000;
  const bad = await peersApi(localPort(), LH());
  assert.equal(bad.status, 200); assert.equal(bad.json.ok, false); assert.match(bad.json.error, /Tailscale/); assert.equal(bad.json.peers, undefined);
  assert.equal(bad.json.remote, false, '讀不到清單時也回這個請求是不是遠端（設定精靈靠它決定要不要呼叫只限本機的 API）');
  fs.writeFileSync(TS_OUT, saved); skew += 4000;
  assert.equal((await peersApi(localPort(), LH())).json.ok, true);
  assert.equal(JSON.parse((await req(localPort(), '/api/plugins/toggle', LH(), 'POST', JSON.stringify({ id: 'remote', on: false }))).body).ok, true);
  await srv.remote.settled();
  const n0 = tsCalls().length; skew += 11000;
  const off = await peersApi(localPort(), LH());
  assert.deepEqual([off.json.ok, off.json.off, off.json.peers, off.json.self], [false, true, undefined, undefined], '插件關著：既有的 apiGate 擋下');
  assert.equal(tsCalls().length, n0, '關著時不執行 tailscale');
  assert.equal(JSON.parse((await req(localPort(), '/api/plugins/toggle', LH(), 'POST', JSON.stringify({ id: 'remote', on: true }))).body).ok, true);
  await srv.remote.settled();
});

test('AC13.1 遠端、未配對、網址沒有配對碼：配對頁顯示這台電腦的名稱與「到那台電腦上掃 QR」的步驟；不含 token、不引用工作台腳本', async () => {
  fs.writeFileSync(TS_OUT, PEERS_STATUS); skew += 11000; await srv.remote.identity(true); // 身分重讀：帶 HostName 的那一份
  const routes = await import('../../features/remote/server/remote.js');
  for (const p of ['/', remote.PAIR_PATH, '/?from=other']) {
    const r = await req(srv.remote.port, p, UNPAIRED);
    assert.equal(r.status, 200, p);
    // 電腦名稱（HostName，不只是 DNS 名稱）有跳脫
    assert.ok(r.body.includes('<b id="pc-name">Rex&#39;s &lt;MacBook&gt; Pro</b>'), r.body);
    assert.ok(r.body.includes(DNS) && !r.body.includes('<MacBook>'));
    // 步驟：到那台電腦開工作台 → 設定裡的「遠端存取」（設定頁左側的分類，與實際入口一致）→「配對新裝置」→ 用這個裝置掃 QR code
    const steps = [...r.body.matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1]);
    assert.equal(steps.length, 3);
    assert.match(steps[0], /那台電腦.*工作台/); assert.match(steps[1], /「設定」裡的「遠端存取」.*配對新裝置/); assert.doesNotMatch(steps.join(''), /插件|[→←]/, '入口是設定頁的「遠端存取」分類；文案不用箭頭符號'); assert.match(steps[2], /掃.*QR code/);
    assert.deepEqual(steps, routes.PAIR_TEXT.steps.map((t) => t), '文案來自同一份常數');
    // 不含 token、不引用工作台腳本、不碰 API；仍然只有一段帶 nonce 的頁內腳本
    assert.ok(!r.body.includes(srv.token), '不含 token');
    assert.ok(!/cc-token|__CC_TOKEN__|\.js\b|\bsrc\s*=|<link|\/api\/|\/ws\b|href\s*=/i.test(r.body), '不引用工作台腳本、不碰 API、沒有連結');
    assert.ok(!/rex-msi|desktop-vnqrf8t/i.test(r.body), '未配對拿不到其他電腦的名稱（R3）');
    const tags = r.body.match(/<script[^>]*>/g);
    assert.equal(tags.length, 1); assert.match(tags[0], /^<script nonce="[A-Za-z0-9+\/=]{16,}">$/);
    assert.match(r.headers['content-security-policy'], /default-src 'none'/);
    assert.equal(r.headers['set-cookie'], undefined);
    // D13 的重試邏輯在這一段腳本裡，而且不靠任何儲存
    const js = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(r.body)[1];
    assert.ok(js.includes('function pairStep(') && js.includes(`location.replace('${remote.PAIR_PATH}')`), js);
    assert.ok(!/sessionStorage|localStorage|document\.cookie|location\.reload/.test(js));
    assert.match(r.body, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  }
  // 重試最多一次：只有「沒帶碼、而且網址還不是配對網址」才重試；到了配對網址就停下來顯示說明
  const { pairStep } = routes;
  assert.equal(pairStep('/', '', remote.PAIR_PATH), 'retry');
  assert.equal(pairStep('/anything', '', remote.PAIR_PATH), 'retry');
  assert.equal(pairStep(remote.PAIR_PATH, '', remote.PAIR_PATH), 'help', '重試過了（已經在配對網址）：不再跳，不會無限迴圈');
  assert.equal(pairStep(remote.PAIR_PATH, 'c0de', remote.PAIR_PATH), 'exchange');
  assert.equal(pairStep('/', 'c0de', remote.PAIR_PATH), 'exchange', '帶配對碼時不重試');
  // 重試的那一次導覽：已配對 → 伺服器導回工作台（不是配對頁）；未配對 → 配對頁；cookie 屬性不變（AC4.1）
  const back = await req(srv.remote.port, remote.PAIR_PATH, phone.headers);
  assert.equal(back.status, 302); assert.equal(back.headers.location, '/#');
  assert.match(remote.cookieHeader('v'), /; SameSite=Strict$/);
  fs.writeFileSync(TS_OUT, STATUS); skew += 11000; await srv.remote.identity(true);
});

test('裝置數到上限時配對：擠掉最久沒用的，新 cookie 一定驗得過', async () => {
  const keep = (await remote.devices.get()).devices;
  await remote.devices.update((d) => { for (let i = d.devices.length; i < 200; i++) d.devices.push({ id: 'fill-' + i, hash: remote.hashCookie('fill-' + i), name: '填充', createdAt: 1, lastUsedAt: i === 150 ? 0 : 1000 + i }); });
  const r = await exchange((await newCode()).code);
  const c = /^cc_device=([^;]+)/.exec(r.headers['set-cookie'][0])[1];
  assert.equal((await req(srv.remote.port, '/', { ...UNPAIRED, cookie: 'cc_device=' + c })).body.includes(srv.token), true, '新裝置可用');
  const list = (await remote.devices.get()).devices;
  assert.equal(list.length, 200); assert.ok(!list.some((d) => d.id === 'fill-150'), '被擠掉的是最久沒用的那個');
  assert.equal((await req(srv.remote.port, '/', phone.headers)).status, 200);
  await remote.devices.update((d) => { d.devices = d.devices.filter((x) => !x.id.startsWith('fill-')); });
  assert.ok((await remote.devices.get()).devices.length >= keep.length);
});

test('產生配對碼：只在遠端入口運作中、讀得到 Tailscale 身分時才給；本機入口沒帶 token 一樣 403', async () => {
  assert.equal((await req(localPort(), '/api/remote/pair-code', { 'content-type': 'application/json' }, 'POST', '{}')).status, 403);
  fs.rmSync(TS_OUT);
  await srv.remote.identity(true);
  const r = JSON.parse((await req(localPort(), '/api/remote/pair-code', LH(), 'POST', '{}')).body);
  assert.equal(r.ok, false); assert.ok(!r.url && !r.svg);
  fs.writeFileSync(TS_OUT, STATUS);
  await srv.remote.identity(true);
  const a = await newCode(), b = await newCode();
  assert.notEqual(a.code, b.code);
  assert.equal((await exchange(a.code)).status, 403, '再產生一組，舊的作廢');
  assert.equal((await exchange(b.code)).status, 200);
  // D14：同一個回應附給電腦手打的短碼，配對頁輸入框送的就是它
  const s = await newCode();
  assert.match(s.short, /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  const typed = await exchange(s.short.toLowerCase());
  assert.equal(typed.status, 200, typed.body);
  assert.match(typed.headers['set-cookie'][0], /^cc_device=[^;]+; .*HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await exchange(s.code)).status, 403, '短碼用掉了，長碼一起作廢');
  await srv.shutdown(); srv = await boot();
  const c = await newCode();
  await srv.shutdown(); srv = await boot();
  assert.equal((await exchange(c.code)).status, 403, '配對碼只在記憶體：重啟就作廢');
  assert.equal((await req(srv.remote.port, '/', phone.headers)).status, 200, '已配對的裝置重啟後仍有效');
});

// ── 切片 S4：已配對裝置清單與撤銷 ─────────────────────────────

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
// 配對一台新裝置，回 { cookie, headers }
async function pairNew(ua) {
  const r = await exchange((await newCode()).code, { ...JSON_H, 'user-agent': ua });
  assert.equal(r.status, 200, r.body);
  const cookie = /^cc_device=([^;]+)/.exec(r.headers['set-cookie'][0])[1];
  return { cookie, headers: { ...UNPAIRED, cookie: 'cc_device=' + cookie } };
}
const listDevices = async () => JSON.parse((await req(localPort(), '/api/remote/devices', LH())).body);
const revoke = (id) => req(localPort(), '/api/remote/devices/revoke', LH(), 'POST', JSON.stringify({ id }));
// 連上並收到 hello 後回 { ws, closed }；closed 在連線被切斷時 resolve
function wsOpen(port, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${srv.token}`, { headers });
    const closed = new Promise((r) => ws.once('close', () => r('closed')));
    ws.once('message', () => resolve({ ws, closed })); ws.once('error', reject);
  });
}
// 本機前端的 WS：收集伺服器推送，等到符合條件的那一則
function localEvents() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${localPort()}/ws?token=${srv.token}`);
    const got = [], waits = [];
    ws.on('message', (d) => { const m = JSON.parse(d.toString()); got.push(m); for (const w of [...waits]) if (w.fn(m)) { waits.splice(waits.indexOf(w), 1); w.resolve(m); } });
    ws.once('error', reject);
    ws.once('open', () => resolve({ got, close: () => ws.terminate(), next: (fn) => new Promise((r) => waits.push({ fn, resolve: r })) }));
  });
}
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('逾時：' + what)), ms).unref())]);

test('裝置清單：本機入口列出名稱、配對時間、最後使用時間、是否連線中；不含 cookie 雜湊；配對成功會通知本機前端', async () => {
  const ev = await localEvents();
  after(() => ev.close());
  const told = ev.next((m) => m.t === 'changed' && m.what === 'remote');
  const t0 = now();
  const tablet = await pairNew(ANDROID);
  await within(told, 2000, '配對成功後的 changed 通知');
  const r = await listDevices();
  assert.equal(r.ok, true);
  const raw = JSON.parse(rawDevices()).devices;
  assert.equal(r.devices.length, raw.length);
  const d = r.devices.find((x) => x.name === 'Android · Chrome' && Math.abs(x.createdAt - t0) < 5000);
  assert.ok(d, JSON.stringify(r.devices));
  assert.deepEqual(Object.keys(d).sort(), ['connected', 'createdAt', 'id', 'lastUsedAt', 'name']);
  assert.ok(!JSON.stringify(r).includes(remote.hashCookie(tablet.cookie)) && !/hash/.test(JSON.stringify(r)), '清單不帶雜湊');
  assert.equal(d.connected, false);
  // 最後使用時間：裝置用過之後（超過節流的一分鐘）清單上的時間跟著更新
  skew += 10 * 60 * 1000;
  assert.equal((await req(srv.remote.port, '/style.css', tablet.headers)).status, 200);
  await flush();
  const d2 = (await listDevices()).devices.find((x) => x.id === d.id);
  assert.ok(Math.abs(d2.lastUsedAt - now()) < 5000 && d2.lastUsedAt >= d.lastUsedAt + 10 * 60 * 1000 - 5000, `${d.lastUsedAt} → ${d2.lastUsedAt}`);
  assert.equal(d2.createdAt, d.createdAt);
  // 連線中：WS 連著才是 true
  const live = await wsOpen(srv.remote.port, tablet.headers);
  assert.equal((await listDevices()).devices.find((x) => x.id === d.id).connected, true);
  assert.equal((await listDevices()).devices.find((x) => x.id === phone.id).connected, false, '別台不受影響');
  const gone = ev.next((m) => m.t === 'changed' && m.what === 'remote'); // 斷線也會通知
  live.ws.terminate(); await live.closed;
  await within(gone, 2000, '斷線後的 changed 通知');
  assert.equal((await listDevices()).devices.find((x) => x.id === d.id).connected, false);
  ev.close();
  assert.equal((await req(localPort(), '/api/remote/devices', { 'content-type': 'application/json' })).status, 403, '本機入口沒帶 token 一樣 403');
});

test('AC4.3 撤銷後：該裝置已連線的 WS 立即中斷、下一個請求回配對頁且拿不到 token；其他裝置不受影響', async () => {
  const P = srv.remote.port;
  const lost = await pairNew(IPHONE), kept = await pairNew(ANDROID);
  // 撤銷前：兩台都能用、WS 都連著
  assert.ok((await req(P, '/', lost.headers)).body.includes(srv.token));
  const a = await wsOpen(P, lost.headers), a2 = await wsOpen(P, lost.headers), b = await wsOpen(P, kept.headers);
  const list = (await listDevices()).devices;
  const id = list.find((d) => d.connected && d.name === 'iPhone · Safari').id, keptId = list.find((d) => d.connected && d.name === 'Android · Chrome').id;
  // 遠端（即使是被撤銷的本人）不能撤銷
  assert.equal((await req(P, '/api/remote/devices/revoke', { ...kept.headers, 'x-cc-token': srv.token, 'content-type': 'application/json' }, 'POST', JSON.stringify({ id }))).status, 403);
  assert.ok((await listDevices()).devices.some((d) => d.id === id));
  const ev = await localEvents();
  after(() => { ev.close(); b.ws.terminate(); });
  const told = ev.next((m) => m.t === 'changed' && m.what === 'remote');
  // 本機入口撤銷
  const r = await revoke(id);
  assert.deepEqual(JSON.parse(r.body), { ok: true, removed: true });
  assert.equal(await within(Promise.all([a.closed, a2.closed]), 2000, '被撤銷裝置的 WS 中斷').then((v) => v.join()), 'closed,closed');
  await within(told, 2000, '撤銷後的 changed 通知');
  // 下一個請求：配對頁、不含 token；API（帶正確 token）、靜態檔、重連 WS 都被擋
  const page = await req(P, '/', lost.headers);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes('這個裝置還沒有配對') && !page.body.includes(srv.token), '回配對頁、沒有 token');
  assert.equal(page.headers['set-cookie'], undefined, '不再續期');
  assert.equal((await req(P, '/api/plugins', { ...lost.headers, 'x-cc-token': srv.token })).status, 403);
  assert.equal((await req(P, '/style.css', lost.headers)).status, 403);
  assert.equal(await wsTry(P, lost.headers), 'closed');
  // devices.json 與清單都沒有它了
  assert.ok(!rawDevices().includes(remote.hashCookie(lost.cookie)));
  assert.ok(!fs.readFileSync(remote.DEVICES_FILE + '.bak', 'utf8').includes(remote.hashCookie(lost.cookie)), '備份檔也沒有它：主檔壞掉時不會從備份復活');
  assert.ok(!(await listDevices()).devices.some((d) => d.id === id));
  // 對照組：另一台的 WS 還連著、請求照常
  assert.equal(b.ws.readyState, WebSocket.OPEN);
  assert.ok((await req(P, '/', kept.headers)).body.includes(srv.token));
  assert.equal((await listDevices()).devices.find((d) => d.id === keptId).connected, true);
  assert.equal((await req(P, '/', phone.headers)).status, 200);
  // 被撤銷的裝置之後的請求不會把自己寫回 devices.json（最後使用時間的節流寫入）
  skew += 2 * 60 * 1000;
  await req(P, '/', lost.headers); await flush();
  assert.ok(!rawDevices().includes(remote.hashCookie(lost.cookie)));
  // 再撤銷一次、不存在的 id、沒帶 id：不出錯，也不影響別人
  assert.deepEqual(JSON.parse((await revoke(id)).body), { ok: true, removed: false });
  assert.equal(JSON.parse((await revoke('')).body).ok, false);
  assert.equal(JSON.parse((await req(localPort(), '/api/remote/devices/revoke', LH(), 'POST', JSON.stringify({ id: { $ne: 1 } }))).body).ok, false);
  assert.equal(b.ws.readyState, WebSocket.OPEN);
  // 重啟後仍然無效
  b.ws.terminate(); ev.close();
  await srv.shutdown(); srv = await boot();
  assert.ok(!(await req(srv.remote.port, '/', lost.headers)).body.includes(srv.token));
  assert.ok((await req(srv.remote.port, '/', kept.headers)).body.includes(srv.token));
});

test('裝置數到上限被擠掉的裝置：已連線的 WS 一併中斷', async () => {
  const old = await pairNew(IPHONE);
  const oldId = (await remote.devices.get()).devices.find((d) => d.hash === remote.hashCookie(old.cookie)).id;
  const w = await wsOpen(srv.remote.port, old.headers);
  after(() => w.ws.terminate());
  try {
    await remote.devices.update((d) => {
      for (const x of d.devices) x.lastUsedAt = x.id === oldId ? 1 : now();
      for (let i = d.devices.length; i < 200; i++) d.devices.push({ id: 'fill-' + i, hash: remote.hashCookie('fill-' + i), name: '填充', createdAt: 1, lastUsedAt: now() });
    });
    await pairNew(ANDROID);
    assert.equal(await within(w.closed, 2000, '被擠掉裝置的 WS 中斷'), 'closed');
    assert.ok(!(await req(srv.remote.port, '/', old.headers)).body.includes(srv.token));
  } finally {
    await remote.devices.update((d) => { d.devices = d.devices.filter((x) => !x.id.startsWith('fill-')); });
  }
});

test('撤銷時 devices.json 寫不進去：回報失敗，但該裝置已先被擋下（WS 中斷、請求 403）；之後再撤銷一次就完成', async () => {
  const P = srv.remote.port;
  const lost = await pairNew(IPHONE), kept = await pairNew(ANDROID);
  const id = (await remote.devices.get()).devices.find((d) => d.hash === remote.hashCookie(lost.cookie)).id;
  const a = await wsOpen(P, lost.headers), b = await wsOpen(P, kept.headers);
  after(() => { a.ws.terminate(); b.ws.terminate(); });
  const update = remote.devices.update;
  remote.devices.update = () => Promise.reject(new Error('disk full')); // 測試與伺服器共用同一個 Store
  let r;
  try { r = JSON.parse((await revoke(id)).body); } finally { remote.devices.update = update; }
  assert.equal(r.ok, false); assert.match(r.error, /寫入失敗/);
  assert.equal(await within(a.closed, 2000, 'WS 中斷'), 'closed');
  const page = await req(P, '/', lost.headers);
  assert.equal(page.status, 403); assert.ok(!page.body.includes(srv.token));
  assert.equal((await req(P, '/api/plugins', { ...lost.headers, 'x-cc-token': srv.token })).status, 403);
  assert.equal(await wsTry(P, lost.headers), 'closed');
  assert.equal(b.ws.readyState, WebSocket.OPEN);
  assert.ok((await req(P, '/', kept.headers)).body.includes(srv.token), '另一台不受影響');
  assert.ok((await listDevices()).devices.some((d) => d.id === id), '清單上還在：使用者看得到要再撤銷一次');
  assert.deepEqual(JSON.parse((await revoke(id)).body), { ok: true, removed: true });
  assert.ok(!rawDevices().includes(remote.hashCookie(lost.cookie)));
  b.ws.terminate();
});

// ── 切片 S5：自動管理 tailscale serve ─────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const statusApi = async () => JSON.parse((await req(localPort(), '/api/remote/status', LH())).body);
const recheck = async () => JSON.parse((await req(localPort(), '/api/remote/recheck', LH(), 'POST', '{}')).body);
const serveRecord = () => { try { return JSON.parse(fs.readFileSync(SERVE_FILE, 'utf8')); } catch { return null; } };
const bgCmd = (port) => `serve --bg --https=8443 http://127.0.0.1:${port}`;
const OFF = 'serve --https=8443 off';
const serveCfg = (target, port = 8443) => JSON.stringify({ TCP: { [port]: { HTTPS: true } }, Web: { [`${DNS}:${port}`]: { Handlers: { '/': { Proxy: target } } } } });
const clearCalls = () => fs.rmSync(TS_LOG, { force: true });
// 關掉目前的伺服器並把假 tailscale 與 serve.json 回到乾淨狀態
async function resetServe() {
  if (srv) { await srv.shutdown(); srv = null; }
  for (const f of [TS_LOG, TS_SERVE, TS_MODE, TS_PIDS, SERVE_FILE]) fs.rmSync(f, { force: true });
  fs.writeFileSync(TS_OUT, STATUS);
  process.env.CC_TAILSCALE_BIN = TS_BIN;
}
// 另一個「還活著的工作台」：一個在 127.0.0.1 上真的有 listener 的行程（D12：PID 活著＋記錄的本機埠有人聽才算）
function spawnListener() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', "require('http').createServer((q, r) => r.end('x')).listen(0, '127.0.0.1', function () { console.log(this.address().port); })"], { stdio: ['ignore', 'pipe', 'ignore'] });
    after(() => { try { child.kill('SIGKILL'); } catch { /* */ } });
    child.once('error', reject);
    child.stdout.once('data', (d) => resolve({ child, port: Number(String(d).trim()) }));
  });
}
// 一個現在沒人在聽的本機埠
const closedPort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid; // 已經結束的行程的 PID
async function gone(pids, ms = 3000) { const end = Date.now() + ms; while (pids.some(alive) && Date.now() < end) await sleep(40); return pids.filter(alive); }

test('AC5.8 tailscale 指令的候選清單（純函式）：Windows、macOS 的順序；CC_TAILSCALE_BIN 可指定', () => {
  const c = (platform, env = {}) => remote.tailscaleCandidates({ platform, env, node: '/usr/bin/node' });
  assert.deepEqual(c('win32', { ProgramFiles: 'D:\\Apps' }), [['tailscale.exe'], ['D:\\Apps\\Tailscale\\tailscale.exe']]);
  assert.deepEqual(c('win32'), [['tailscale.exe'], ['C:\\Program Files\\Tailscale\\tailscale.exe']], '沒有 %ProgramFiles% 時用預設位置');
  assert.deepEqual(c('darwin'), [['tailscale'], ['/usr/local/bin/tailscale'], ['/Applications/Tailscale.app/Contents/MacOS/Tailscale']]);
  assert.deepEqual(c('linux'), [['tailscale']]);
  for (const pf of ['win32', 'darwin', 'linux']) {
    assert.deepEqual(c(pf, { CC_TAILSCALE_BIN: '/opt/ts/tailscale' }), [['/opt/ts/tailscale']], pf);
    assert.deepEqual(c(pf, { CC_TAILSCALE_BIN: 'C:\\t\\fake.cjs' }), [['/usr/bin/node', 'C:\\t\\fake.cjs']], '.cjs 用 node 執行');
  }
});

test('serve 設定的解析與判斷（純函式）：寬容解析，拿不準就當被別人佔用', async () => {
  const T = 'http://127.0.0.1:5000', use = (o) => remote.servePortUse(typeof o === 'string' ? o : JSON.stringify(o), 8443);
  assert.equal(use({}), null, '沒有任何設定');
  assert.equal(use('not json'), undefined); assert.equal(use('[]'), undefined); assert.equal(use('null'), undefined);
  assert.deepEqual(use(JSON.parse(serveCfg(T))), { proxy: T });
  assert.equal(use(JSON.parse(serveCfg(T, 443))), null, '別的埠不算');
  assert.equal(use({ TCP: { 18443: { HTTPS: true } }, Web: { [`${DNS}:18443`]: { Handlers: { '/': { Proxy: T } } } } }), null, '埠號要整個相符');
  assert.deepEqual(use({ TCP: { 8443: { HTTPS: true } } }), { proxy: null }, '只有 TCP：有人用但看不出目標');
  assert.deepEqual(use({ TCP: { 8443: { TCPForward: '127.0.0.1:22' } } }), { proxy: null }, 'TCP 轉送');
  assert.deepEqual(use({ Web: { [`${DNS}:8443`]: { Handlers: { '/': { Path: '/var/www' } } } } }), { proxy: null }, '不是 Proxy');
  assert.deepEqual(use({ Web: { [`${DNS}:8443`]: { Handlers: { '/': { Proxy: T }, '/x': { Proxy: 'http://127.0.0.1:1' } } } } }), { proxy: null }, '不只一個 handler');
  assert.deepEqual(use({ ...JSON.parse(serveCfg(T)), AllowFunnel: { [`${DNS}:8443`]: true } }), { proxy: null }, '開了 Funnel 的不是我們設的');
  assert.deepEqual(use({ Foreground: { abc: JSON.parse(serveCfg(T)) } }), { proxy: T }, '包在別層也找得到');
  assert.deepEqual(use({ Services: { 'svc:x': { TCP: { 8443: { HTTPS: true } } } } }), { proxy: null });

  const dec = (o) => remote.serveDecision({ target: T, publicPort: 8443, pid: 100, other: !!o.record && o.record.pid === 200, ...o });
  const rec = (pid, port = 5000) => ({ publicPort: 8443, port, pid });
  assert.equal(dec({ record: null, use: null }), 'set', 'AC5.1 沒人用');
  assert.equal(dec({ record: null, use: { proxy: T } }), 'taken', '沒有記錄：就算目標剛好一樣也不是我們記的');
  assert.equal(dec({ record: rec(300, 4000), use: { proxy: 'http://127.0.0.1:9' } }), 'taken', 'AC5.2 指向的不是記錄裡的目標');
  assert.equal(dec({ record: rec(300, 4000), use: { proxy: null } }), 'taken', '看不出目標');
  assert.equal(dec({ record: { publicPort: 443, port: 4000, pid: 300 }, use: { proxy: 'http://127.0.0.1:4000' } }), 'taken', '記錄的是別的對外埠');
  assert.equal(dec({ record: rec(200), use: null }), 'other', 'AC5.3 另一個實例還活著');
  assert.equal(dec({ record: rec(200), use: { proxy: T } }), 'other');
  assert.equal(dec({ record: rec(300, 4000), use: { proxy: 'http://127.0.0.1:4000' } }), 'set', 'AC5.4 PID 不在了：自己的殘留，覆寫');
  assert.equal(dec({ record: rec(300, 4000), use: null }), 'set');
  assert.equal(dec({ record: rec(100, 4000), use: { proxy: 'http://127.0.0.1:4000' } }), 'set', '自己先前設的另一個埠');
  assert.equal(dec({ record: rec(100), use: { proxy: T } }), 'keep', '已經指向這次的目標');
  assert.equal(dec({ record: rec(300), use: undefined }), 'unknown', '讀不到 serve 設定：不動');

  // D12「另一個實例還活著」：PID 存活且不是自己，而且記錄的本機埠真的有人在聽；缺一項就是殘留
  const oa = (o) => remote.otherAlive({ record: rec(200, 4000), pid: 100, alive: () => true, listening: async () => true, ...o });
  assert.equal(await oa({}), true);
  assert.equal(await oa({ listening: async () => false }), false, 'PID 活著但埠沒人聽（PID 被不相干的行程重用）：殘留');
  assert.equal(await oa({ alive: () => false }), false, 'PID 不在了');
  assert.equal(await oa({ pid: 200 }), false, '是自己');
  assert.equal(await oa({ record: null }), false);
  let probed = 0;
  await oa({ alive: () => false, listening: async () => { probed++; return true; } }); await oa({ pid: 200, listening: async () => { probed++; return true; } });
  assert.equal(probed, 0, 'PID 這關沒過就不必連線去試');
  const L = await spawnListener();
  assert.equal(await remote.portListening(L.port), true);
  assert.equal(await remote.portListening(await closedPort()), false);
  assert.equal(await remote.portListening(9, { host: '10.255.255.1', timeout: 150 }), false, '連不上也不回應：短逾時後當成沒人聽');
  L.child.kill('SIGKILL');

  assert.equal(remote.serveEnableUrl('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nABC123CNTRL\n'), 'https://login.tailscale.com/f/serve?node=nABC123CNTRL');
  assert.equal(remote.serveEnableUrl('visit https://evil.example.com/f/serve'), null, '只收 login.tailscale.com');
  assert.equal(remote.serveEnableUrl('http://login.tailscale.com/f/serve'), null);
  assert.equal(remote.serveEnableUrl('https://login.tailscale.com.evil.example/x'), null);
  assert.deepEqual(remote.parseBackend(STATUS), { backend: 'Running', identity: ID });
  assert.deepEqual(remote.parseBackend('{"BackendState":"NeedsLogin"}'), { backend: 'NeedsLogin', identity: null });
  assert.equal(remote.parseBackend('oops'), null);
  assert.ok(remote.SERVE_STATES.includes('serve-disabled') && remote.SERVE_STATES.includes('other-instance'));
});

test('AC5.7 指令印完訊息不結束：逾時後連同衍生的行程一起終止，並拿得到已經印出的內容', async () => {
  await resetServe();
  fs.writeFileSync(TS_MODE, 'disabled');
  const t0 = Date.now();
  const r = await remote.execTailscale(['serve', '--bg', '--https=8443', 'http://127.0.0.1:1'], { timeout: 900 });
  assert.ok(Date.now() - t0 < 3000, '逾時就回，不等行程自己結束');
  assert.equal(r.timedOut, true); assert.notEqual(r.code, 0);
  assert.match(r.out, /Serve is not enabled on your tailnet/);
  const pids = fs.readFileSync(TS_PIDS, 'utf8').trim().split('\n').map(Number);
  assert.equal(pids.length, 2, '包裝的那一層＋它起的子行程');
  assert.deepEqual(await gone(pids), [], '兩個行程都不在了（沒有孤兒行程）');
  // 中止（關閉工作台時還在跑的指令）也一樣整組終止
  fs.rmSync(TS_PIDS);
  const ac = new AbortController();
  const p = remote.execTailscale(['serve', '--bg', '--https=8443', 'http://127.0.0.1:1'], { timeout: 60000, signal: ac.signal });
  while (!fs.existsSync(TS_PIDS)) await sleep(30);
  ac.abort();
  assert.equal((await p).aborted, true);
  assert.deepEqual(await gone(fs.readFileSync(TS_PIDS, 'utf8').trim().split('\n').map(Number)), []);
  // 找不到指令
  process.env.CC_TAILSCALE_BIN = path.join(HOME, 'no-such-dir', 'tailscale');
  assert.equal((await remote.execTailscale(['status', '--json'])).notFound, true);
  process.env.CC_TAILSCALE_BIN = TS_BIN;
  // AC5.8 依序試：前面的候選不存在就用下一個；全部不存在才算找不到
  const missing = [path.join(HOME, 'no-such-dir', 'tailscale')];
  clearCalls();
  const viaSecond = await remote.execTailscale(['status', '--json'], { candidates: [missing, ['also-not-a-real-command-xyz'], [process.execPath, TS_BIN]] });
  assert.equal(viaSecond.code, 0); assert.equal(viaSecond.out, STATUS); assert.deepEqual(tsCalls(), ['status --json']);
  assert.equal((await remote.execTailscale(['status', '--json'], { candidates: [missing, ['also-not-a-real-command-xyz']] })).notFound, true);
});

test('#110 tailscale 指令不歸 cliquery 的 killAll 管（serve 的收尾由 remoteCtl.down() 負責）；中止才整組終止', async () => {
  await resetServe();
  fs.writeFileSync(TS_MODE, 'disabled');
  const ac = new AbortController();
  const p = remote.execTailscale(['serve', '--bg', '--https=8443', 'http://127.0.0.1:1'], { timeout: 60000, signal: ac.signal });
  const readPids = () => (fs.existsSync(TS_PIDS) ? fs.readFileSync(TS_PIDS, 'utf8').trim().split('\n').filter(Boolean).map(Number) : []);
  const t0 = Date.now();
  while (readPids().length < 2) { assert.ok(Date.now() - t0 < 15000, '等不到假 tailscale 起來'); await sleep(30); }
  const pids = readPids();
  assert.equal(cliquery.liveCount(), 0, '不進 killAll 的登記');
  cliquery.killAll(); // 伺服器 shutdown 時的那一步
  await sleep(300);
  assert.deepEqual(pids.filter(alive), pids, 'killAll 之後 tailscale 還在（由 remote 自己的逾時／中止收）');
  ac.abort();
  const r = await p;
  assert.equal(r.aborted, true); assert.equal(r.code, -1); assert.match(r.out, /Serve is not enabled on your tailnet/);
  assert.deepEqual(await gone(pids), [], '中止後整組都不在了');
});

test('AC5.1 已登入、8443 空著：啟動就把 8443 指向這次的遠端入口，並記下對外埠、本機埠、PID', async () => {
  await resetServe();
  srv = await boot();
  const Q = srv.remote.port;
  // 最後一筆是接上 serve 之後重讀身分（settled() 會等它做完）
  const head = tsCalls().slice(0, -1);
  assert.equal(tsCalls().at(-1), 'status --json', tsCalls().join('｜'));
  assert.deepEqual(head, ['status --json', 'status --json', 'serve status --json', bgCmd(Q)].sort((a, b) => head.indexOf(a) - head.indexOf(b)), tsCalls().join('｜'));
  assert.equal(tsCalls().at(-1) === bgCmd(Q) || tsCalls().includes(bgCmd(Q)), true);
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: Q, pid: process.pid });
  assert.ok(!fs.existsSync(SERVE_FILE + '.bak'), '不留備份檔（刪掉的記錄不能復活）');
  const st = await statusApi();
  assert.deepEqual(st.serve, { state: 'running', port: Q, publicPort: 8443, url: `https://${HOST}/` });
  assert.equal(st.running, true);
  // 重新檢查：已經指向這次的目標，不重設
  clearCalls();
  assert.equal((await recheck()).serve.state, 'running');
  assert.ok(!tsCalls().some((c) => c.startsWith('serve --bg')), tsCalls().join('｜'));
  assert.equal(srv.remote.port, Q);
});

test('AC5.5 正常關閉：執行 tailscale serve --https=8443 off 並刪除 serve.json', async () => {
  assert.equal(JSON.parse(fs.readFileSync(TS_SERVE, 'utf8')).Web[`${DNS}:8443`].Handlers['/'].Proxy, `http://127.0.0.1:${srv.remote.port}`);
  clearCalls();
  await srv.shutdown(); await srv.shutdown(); // 可重複呼叫
  assert.deepEqual(tsCalls(), ['serve status --json', OFF]);
  assert.equal(serveRecord(), null);
  assert.equal(fs.readFileSync(TS_SERVE, 'utf8'), '{}');
  // 收不掉時留著記錄：下次啟動認得出那是自己的殘留
  srv = await boot();
  fs.writeFileSync(TS_MODE, 'off-fail');
  const Q = srv.remote.port;
  await srv.shutdown();
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: Q, pid: process.pid });
  fs.rmSync(TS_MODE);
  srv = await boot();
  assert.equal((await statusApi()).serve.state, 'running');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: srv.remote.port, pid: process.pid });
});

test('AC5.2 8443 指向的不是自己記錄的目標：不覆寫、顯示被其他服務使用；關閉時也不收它', async () => {
  for (const [what, record] of [['沒有記錄', null], ['記錄的是別的目標（PID 已不在）', { publicPort: 8443, port: 4000, pid: deadPid() }]]) {
    await resetServe();
    const theirs = serveCfg('http://127.0.0.1:3000');
    fs.writeFileSync(TS_SERVE, theirs);
    if (record) { fs.mkdirSync(path.dirname(SERVE_FILE), { recursive: true }); fs.writeFileSync(SERVE_FILE, JSON.stringify(record)); }
    srv = await boot();
    const st = await statusApi();
    assert.equal(st.serve.state, 'port-taken', what); assert.equal(st.publicPort, 8443);
    assert.ok(tsCalls().every((c) => c === 'status --json' || c === 'serve status --json'), what + '：' + tsCalls().join('｜'));
    assert.equal(fs.readFileSync(TS_SERVE, 'utf8'), theirs, what);
    assert.equal((await req(localPort(), '/', {})).status, 200);
    await srv.shutdown(); srv = null;
    assert.ok(!tsCalls().some((c) => c.startsWith('serve --')), '關閉時不執行 off：' + tsCalls().join('｜'));
    assert.equal(fs.readFileSync(TS_SERVE, 'utf8'), theirs, what);
    assert.deepEqual(serveRecord(), record, '別人的記錄不動');
  }
  // 讀不到 serve 設定（看不懂輸出）：也不動
  await resetServe();
  fs.writeFileSync(TS_SERVE, 'garbage');
  srv = await boot();
  assert.equal((await statusApi()).serve.state, 'error');
  assert.ok(!tsCalls().some((c) => c.startsWith('serve --')));
});

test('AC5.3 serve.json 的 PID 還活著、不是自己，而且它記錄的本機埠有人在聽：不搶 8443、不開遠端入口；那個視窗關掉後重新檢查就接手', async () => {
  await resetServe();
  const { child: other, port: theirPort } = await spawnListener();
  const theirs = serveCfg(`http://127.0.0.1:${theirPort}`), rec = { publicPort: 8443, port: theirPort, pid: other.pid };
  fs.writeFileSync(TS_SERVE, theirs);
  fs.mkdirSync(path.dirname(SERVE_FILE), { recursive: true }); fs.writeFileSync(SERVE_FILE, JSON.stringify(rec));
  srv = await boot();
  assert.equal(srv.remote.port, null, '不開遠端入口');
  assert.deepEqual(tsCalls(), [], '完全不執行 tailscale');
  let st = await statusApi();
  assert.equal(st.serve.state, 'other-instance'); assert.equal(st.running, false);
  const pc = JSON.parse((await req(localPort(), '/api/remote/pair-code', LH(), 'POST', '{}')).body);
  assert.equal(pc.ok, false); assert.match(pc.error, /另一個視窗/);
  assert.equal((await recheck()).serve.state, 'other-instance', '那個視窗還在：重新檢查也不搶');
  assert.equal(srv.remote.port, null);
  assert.deepEqual(tsCalls(), []);
  assert.equal((await req(localPort(), '/', {})).status, 200, '本機功能照常');
  await srv.shutdown();
  assert.deepEqual(serveRecord(), rec, '關閉時不動別人的記錄'); assert.equal(fs.readFileSync(TS_SERVE, 'utf8'), theirs);
  assert.deepEqual(tsCalls(), []);
  srv = await boot();
  const exited = new Promise((r) => other.once('exit', r));
  other.kill('SIGKILL'); await exited;
  st = await recheck();
  assert.equal(st.serve.state, 'running'); assert.equal(st.running, true);
  assert.equal(typeof srv.remote.port, 'number');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: srv.remote.port, pid: process.pid });
  assert.equal((await req(srv.remote.port, '/', UNPAIRED)).status, 200, '遠端入口開了（未配對看到配對頁）');
});

test('AC5.4／D12 serve.json 的 PID 還活著但記錄的本機埠沒人在聽（PID 被不相干的行程重用）：當成殘留接手，不會卡在「另一個視窗負責」', async () => {
  await resetServe();
  const stranger = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); // 活著，但沒在聽那個埠
  after(() => { try { stranger.kill('SIGKILL'); } catch { /* */ } });
  const old = await closedPort();
  fs.writeFileSync(TS_SERVE, serveCfg(`http://127.0.0.1:${old}`));
  fs.mkdirSync(path.dirname(SERVE_FILE), { recursive: true }); fs.writeFileSync(SERVE_FILE, JSON.stringify({ publicPort: 8443, port: old, pid: stranger.pid }));
  srv = await boot();
  const Q = srv.remote.port;
  assert.equal(typeof Q, 'number', '遠端入口開了');
  assert.equal((await statusApi()).serve.state, 'running');
  assert.ok(tsCalls().includes(bgCmd(Q)), tsCalls().join('｜'));
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: Q, pid: process.pid });
  assert.equal(JSON.parse(fs.readFileSync(TS_SERVE, 'utf8')).Web[`${DNS}:8443`].Handlers['/'].Proxy, `http://127.0.0.1:${Q}`);
  assert.equal(alive(stranger.pid), true, '那個不相干的行程沒被動到');
  stranger.kill('SIGKILL');
});

test('AC5.4 serve.json 的 PID 已不存在（上次當掉）：視為自己的殘留，覆寫成這次的埠', async () => {
  await resetServe();
  fs.writeFileSync(TS_SERVE, serveCfg('http://127.0.0.1:4000'));
  fs.mkdirSync(path.dirname(SERVE_FILE), { recursive: true }); fs.writeFileSync(SERVE_FILE, JSON.stringify({ publicPort: 8443, port: 4000, pid: deadPid() }));
  srv = await boot();
  const Q = srv.remote.port;
  assert.ok(tsCalls().includes(bgCmd(Q)), tsCalls().join('｜'));
  assert.equal((await statusApi()).serve.state, 'running');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: Q, pid: process.pid });
  assert.equal(JSON.parse(fs.readFileSync(TS_SERVE, 'utf8')).Web[`${DNS}:8443`].Handlers['/'].Proxy, `http://127.0.0.1:${Q}`);
});

test('AC5.4 接手殘留時改指失敗：下次仍認得那是自己的殘留（不會變成「被其他服務使用」），關閉時收得掉', async () => {
  await resetServe();
  const dead = deadPid();
  fs.writeFileSync(TS_SERVE, serveCfg('http://127.0.0.1:4000'));
  fs.mkdirSync(path.dirname(SERVE_FILE), { recursive: true }); fs.writeFileSync(SERVE_FILE, JSON.stringify({ publicPort: 8443, port: 4000, pid: dead }));
  fs.writeFileSync(TS_MODE, 'fail');
  srv = await boot();
  assert.equal((await statusApi()).serve.state, 'error');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: srv.remote.port, pid: process.pid, prev: 4000 });
  assert.equal((await recheck()).serve.state, 'error', '還是失敗，但不是 port-taken');
  await srv.shutdown(); // 這時關閉：8443 還指向舊的殘留，一併收掉
  assert.ok(tsCalls().includes(OFF)); assert.equal(serveRecord(), null); assert.equal(fs.readFileSync(TS_SERVE, 'utf8'), '{}');
  // 同樣的殘留，這次失敗後修好再重新檢查：接上，記錄不再帶 prev
  fs.writeFileSync(TS_SERVE, serveCfg('http://127.0.0.1:4000'));
  fs.writeFileSync(SERVE_FILE, JSON.stringify({ publicPort: 8443, port: 4000, pid: dead }));
  srv = await boot();
  assert.equal((await statusApi()).serve.state, 'error');
  fs.rmSync(TS_MODE);
  assert.equal((await recheck()).serve.state, 'running');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: srv.remote.port, pid: process.pid });
});

test('AC5.6 沒裝、未登入或未連線：App 照常啟動、本機功能不受影響，狀態指出缺哪一步；補好後重新檢查就接上', async () => {
  await resetServe();
  process.env.CC_TAILSCALE_BIN = path.join(HOME, 'no-such-dir', 'tailscale');
  srv = await boot();
  assert.equal((await req(localPort(), '/', {})).status, 200);
  assert.equal(JSON.parse((await req(localPort(), '/api/plugins', LH())).body).ok, true);
  assert.equal((await statusApi()).serve.state, 'not-installed');
  assert.equal(serveRecord(), null);
  assert.equal((await req(srv.remote.port, '/', PAIRED)).status, 403, '遠端入口全擋（讀不到身分）');
  process.env.CC_TAILSCALE_BIN = TS_BIN;
  fs.rmSync(TS_OUT);
  assert.equal((await recheck()).serve.state, 'not-connected', 'Tailscale 沒在跑');
  for (const [backend, want] of [['NeedsLogin', 'not-logged-in'], ['NoState', 'not-logged-in'], ['Stopped', 'not-connected'], ['Starting', 'not-connected'], ['NeedsMachineAuth', 'not-connected']]) {
    fs.writeFileSync(TS_OUT, JSON.stringify({ BackendState: backend, Self: { DNSName: '', UserID: 0 }, User: {} }));
    assert.equal((await recheck()).serve.state, want, backend);
  }
  fs.writeFileSync(TS_OUT, 'not json');
  assert.equal((await recheck()).serve.state, 'error');
  assert.ok(!tsCalls().some((c) => c.startsWith('serve')), '沒連線時不碰 serve：' + tsCalls().join('｜'));
  assert.equal(serveRecord(), null);
  await srv.shutdown();
  assert.ok(!tsCalls().some((c) => c.startsWith('serve')), '沒接上過：關閉時不執行 off');
  // 啟動時就沒連線：一樣照常啟動
  srv = await boot();
  assert.equal((await req(localPort(), '/', {})).status, 200);
  fs.writeFileSync(TS_OUT, STATUS);
  const st = await recheck();
  assert.equal(st.serve.state, 'running'); assert.deepEqual(st.identity, ID);
  assert.equal((await req(srv.remote.port, '/', PAIRED)).status === 403, false, '接上後遠端入口讀得到身分');
});

test('AC5.7 tailnet 還沒啟用 Serve：App 不卡住，逾時後指令被終止、狀態附啟用網址；啟用後重新檢查就接上', async () => {
  await resetServe();
  fs.writeFileSync(TS_MODE, 'disabled');
  const t0 = Date.now();
  srv = await boot({ wait: false });
  const bootMs = Date.now() - t0;
  assert.equal((await req(localPort(), '/', {})).status, 200, '本機入口先起來');
  assert.equal((await statusApi()).serve.state, 'checking', '還在背景檢查');
  await srv.remote.settled();
  assert.ok(bootMs < 5000, `啟動不等 tailscale（${bootMs}ms）`); // 真正的判別是上面那一行：啟動完成時 serve 還在檢查中
  const st = await statusApi();
  assert.equal(st.serve.state, 'serve-disabled');
  assert.equal(st.serve.enableUrl, 'https://login.tailscale.com/f/serve?node=nFAKEnodeCNTRL');
  const pids = fs.readFileSync(TS_PIDS, 'utf8').trim().split('\n').map(Number);
  assert.equal(pids.length, 2); assert.deepEqual(await gone(pids), [], '卡住的指令與它的子行程都被終止');
  assert.equal((await recheck()).serve.state, 'serve-disabled', '還沒啟用：重新檢查還是一樣');
  fs.rmSync(TS_MODE); // 使用者到網頁啟用了
  const ok = await recheck();
  assert.equal(ok.serve.state, 'running'); assert.equal(ok.serve.url, `https://${HOST}/`);
  assert.ok(tsCalls().includes(bgCmd(srv.remote.port)));
  // 還在等的時候就關閉：不等逾時，卡住的指令一樣被終止，而且不會執行 off（沒接上過）
  await resetServe();
  fs.writeFileSync(TS_MODE, 'disabled');
  srv = await start({ port: 0, remote: { now, serveTimeout: 60000, peerProbe: async () => true } });
  while (!fs.existsSync(TS_PIDS)) await sleep(30);
  const t1 = Date.now();
  await srv.shutdown(); srv = null;
  assert.ok(Date.now() - t1 < 5000);
  assert.deepEqual(await gone(fs.readFileSync(TS_PIDS, 'utf8').trim().split('\n').map(Number)), []);
  assert.ok(!tsCalls().includes(OFF), tsCalls().join('｜'));
  assert.equal(serveRecord(), null, '自己的記錄刪掉');
  fs.rmSync(TS_MODE);
});

test('serve 的 ensure／release 可重複呼叫（給執行中開關用）：down 收掉並關遠端入口，up 再接上', async () => {
  await resetServe();
  srv = await boot();
  const Q = srv.remote.port;
  clearCalls();
  await srv.remote.down(); await srv.remote.down();
  assert.deepEqual(tsCalls().filter((c) => c.startsWith('serve')), ['serve status --json', OFF]);
  assert.equal(srv.remote.port, null); assert.equal(serveRecord(), null);
  assert.equal(srv.remote.serve.state().state, 'idle');
  const Q2 = await srv.remote.up(); await srv.remote.settled();
  assert.notEqual(Q2, null); assert.equal(srv.remote.serve.state().state, 'running');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: Q2, pid: process.pid });
  assert.ok(tsCalls().includes(bgCmd(Q2)));
  void Q;
});

// ── S6 執行中開關立即生效（AC9.1）────────────────────────────────
const toggle = (on) => req(localPort(), '/api/plugins/toggle', LH(), 'POST', JSON.stringify({ id: 'remote', on }));
const wsSend = (ws, m) => ws.send(JSON.stringify(m));
// 在這條 WS 上等到符合條件的那一則
const wsNext = (ws, fn) => new Promise((resolve) => { const h = (d) => { const m = JSON.parse(d.toString()); if (fn(m)) { ws.off('message', h); resolve(m); } }; ws.on('message', h); });
const termList = async () => JSON.parse((await req(localPort(), '/api/conversations', LH())).body).terms;
// 連按：每一下都不等前一下做完（tailscale 指令還在跑），只錯開幾毫秒讓伺服器收到的順序固定
async function burst(...ons) {
  const last = ons.pop();
  for (const on of ons) { toggle(on).catch(() => {}); await sleep(15); }
  await toggle(last);
}
const proxyNow = () => { try { return JSON.parse(fs.readFileSync(TS_SERVE, 'utf8')).Web[`${DNS}:8443`].Handlers['/'].Proxy; } catch { return null; } };

test('AC9.1 執行中在設定頁關掉：遠端入口停止監聽、遠端 WS 中斷、執行 tailscale serve --https=8443 off；本機 WS 與終端不受影響。重新打開不必重啟，已配對裝置不必重新配對', async () => {
  await resetServe();
  srv = await boot();
  const P = srv.remote.port;
  const dev = await pairNew('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1');
  // 本機：一條 WS、一個活著的終端
  const local = new WebSocket(`ws://127.0.0.1:${localPort()}/ws?token=${srv.token}`);
  await wsNext(local, (m) => m.t === 'hello');
  wsSend(local, { t: 'start', ref: 'r1', cwd: HOME, cols: 80, rows: 24 });
  const term = (await wsNext(local, (m) => m.t === 'started')).term;
  wsSend(local, { t: 'in', id: term.id, d: 'a' });
  assert.equal((await within(wsNext(local, (m) => m.t === 'out'), 3000, '終端輸出')).d, 'echo:a');
  const before = await termList();
  assert.equal(before.length, 1); assert.equal(before[0].alive, true);
  let localClosed = false; local.once('close', () => { localClosed = true; });
  // 遠端：兩條已連上的 WS
  const r1 = await wsOpen(P, dev.headers), r2 = await wsOpen(P, dev.headers);
  const ev = await localEvents();
  const sawIdle = ev.next((m) => m.t === 'changed' && m.what === 'remote');
  clearCalls();

  const off = JSON.parse((await toggle(false)).body);
  assert.equal(off.ok, true); assert.equal(off.settings.plugins.remote, false);
  assert.equal(await within(r1.closed, 3000, '遠端 WS 1 中斷'), 'closed');
  assert.equal(await within(r2.closed, 3000, '遠端 WS 2 中斷'), 'closed');
  await srv.remote.settled();
  await within(sawIdle, 3000, '通知本機前端');
  assert.equal(srv.remote.port, null, '遠端入口關了');
  await assert.rejects(req(P, '/', dev.headers), '舊的遠端入口連不上');
  assert.deepEqual(tsCalls().filter((c) => c.startsWith('serve')), ['serve status --json', OFF]);
  assert.equal(serveRecord(), null); assert.equal(proxyNow(), null, '8443 收掉了');
  assert.equal(srv.remote.serve.state().state, 'idle');
  assert.equal(JSON.parse((await req(localPort(), '/api/remote/status', LH())).body).off, true, '狀態回到關閉');
  // 本機完全不受影響
  assert.equal(localClosed, false); assert.equal(local.readyState, WebSocket.OPEN, '本機 WS 還連著');
  assert.deepEqual(await termList(), before, '終端清單不變');
  wsSend(local, { t: 'in', id: term.id, d: 'b' });
  assert.equal((await within(wsNext(local, (m) => m.t === 'out'), 3000, '關掉之後的終端輸出')).d, 'echo:b');
  assert.equal((await req(localPort(), '/', {})).status, 200);

  // 重新打開：不必重啟、不必重新配對
  clearCalls();
  const sawUp = ev.next((m) => m.t === 'changed' && m.what === 'remote');
  assert.equal(JSON.parse((await toggle(true)).body).settings.plugins.remote, true);
  await srv.remote.settled();
  await within(sawUp, 3000, '打開後通知本機前端更新卡片');
  const P2 = srv.remote.port;
  assert.equal(typeof P2, 'number');
  assert.ok(tsCalls().includes(bgCmd(P2)), tsCalls().join('｜'));
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: P2, pid: process.pid });
  assert.equal(proxyNow(), `http://127.0.0.1:${P2}`);
  assert.equal((await statusApi()).serve.state, 'running');
  const home = await req(P2, '/', dev.headers);
  assert.equal(home.status, 200); assert.ok(home.body.includes(srv.token), '同一個 cookie 直接進工作台');
  assert.equal(await wsTry(P2, dev.headers), 'open');
  assert.equal(local.readyState, WebSocket.OPEN); assert.deepEqual(await termList(), before);
  local.terminate(); ev.close();
});

test('AC9.1 設定 API（/api/settings）改到開關也立即生效；不相干的設定存檔不會重跑 tailscale、不會重開遠端入口', async () => {
  await resetServe();
  srv = await boot();
  const P = srv.remote.port;
  const cur = async () => JSON.parse((await req(localPort(), '/api/settings', LH())).body).settings;
  const save = (patch) => req(localPort(), '/api/settings', LH(), 'POST', JSON.stringify(patch));
  // serve 一接上就在背景重讀身分（status --json，settled() 不等它）：先等它跑完再清記錄，否則它晚寫進記錄會被當成存檔觸發的（#93）
  await srv.remote.identity(true);
  clearCalls();
  const se = await cur();
  await save({ termFontSize: 14 }); await save({ plugins: { ...se.plugins, notes: se.plugins.notes !== true } }); await save({ plugins: se.plugins });
  await toggle(true); // 已經開著再開一次
  await srv.remote.settled();
  assert.deepEqual(tsCalls(), [], '沒動到遠端存取的開關：零 tailscale 呼叫');
  assert.equal(srv.remote.port, P, '遠端入口還是同一個');
  const ev = await localEvents(); // 這時沒有任何遠端 WS：收到的 changed/remote 只可能來自開關本身
  const sawDown = ev.next((m) => m.t === 'changed' && m.what === 'remote');
  assert.equal(JSON.parse((await save({ plugins: { ...se.plugins, remote: false } })).body).ok, true);
  await srv.remote.settled();
  await within(sawDown, 3000, '關掉後通知本機前端更新卡片'); ev.close();
  assert.equal(srv.remote.port, null); assert.equal(serveRecord(), null); assert.ok(tsCalls().includes(OFF));
  await assert.rejects(req(P, '/', UNPAIRED));
  await save({ plugins: { ...se.plugins, remote: true } });
  await srv.remote.settled();
  assert.equal(typeof srv.remote.port, 'number'); assert.equal(proxyNow(), `http://127.0.0.1:${srv.remote.port}`);
});

test('AC9.1 快速連按不留競態：最後狀態以最後一次設定為準（開→關→開、關→開→關，都不等前一次做完）', async () => {
  await resetServe();
  srv = await boot();
  const P0 = srv.remote.port;
  // 關→開→關
  await burst(false, true, false);
  await srv.remote.settled();
  assert.equal(srv.remote.port, null); assert.equal(serveRecord(), null); assert.equal(proxyNow(), null, '8443 沒有指向任何地方');
  assert.equal(srv.remote.serve.state().state, 'idle');
  await assert.rejects(req(P0, '/', UNPAIRED));
  // 開→關→開
  await burst(true, false, true);
  await srv.remote.settled();
  const P1 = srv.remote.port;
  assert.equal(typeof P1, 'number');
  assert.equal(srv.remote.serve.state().state, 'running');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: P1, pid: process.pid });
  assert.equal(proxyNow(), `http://127.0.0.1:${P1}`, '8443 指向現在這個遠端入口');
  assert.equal((await req(P1, '/', UNPAIRED)).status, 200);
  // 關還沒做完就開（有已連線的遠端 WS、收 8443 的指令還在跑）：依序做，最後是開著而且 8443 指向新的遠端入口
  const held = await wsOpen(P1, PAIRED);
  const d = srv.remote.down(), u = srv.remote.up();
  await d; const P2 = await u; await srv.remote.settled();
  assert.equal(await held.closed, 'closed');
  assert.equal(srv.remote.port, P2); assert.notEqual(P2, null);
  assert.equal(srv.remote.serve.state().state, 'running');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: P2, pid: process.pid });
  assert.equal(proxyNow(), `http://127.0.0.1:${P2}`);
  await assert.rejects(req(P1, '/', UNPAIRED));
  // 開還沒做完就關（從關著的狀態）：後到的「關」不會被還在進行的「開」蓋掉
  await srv.remote.down();
  const u2 = srv.remote.up(), d2 = srv.remote.down();
  await u2; await d2; await srv.remote.settled();
  assert.equal(srv.remote.port, null); assert.equal(srv.remote.serve.state().state, 'idle');
  assert.equal(serveRecord(), null); assert.equal(proxyNow(), null);
  await srv.remote.up(); await srv.remote.settled();
  // 一連串：最後一次是關
  await burst(false, true, false, true, true, false, true, false);
  await srv.remote.settled();
  assert.equal(srv.remote.port, null); assert.equal(serveRecord(), null); assert.equal(proxyNow(), null);
  // 佇列裡輪到「開」時設定已經是關的：不開（直接呼叫 up 也一樣）
  assert.equal(await srv.remote.up(), null);
  assert.equal(srv.remote.port, null);
  await toggle(true); await srv.remote.settled();
});

test('AC9.1 tailscale 卡住時開關不卡：打開後 serve 還沒回來就關掉，API 立刻回、卡住的指令被終止、最後是關閉', async () => {
  await resetServe();
  const { settings } = await import('../core/settings.js');
  await settings.update((d) => { d.plugins.remote = false; });
  srv = await boot({ serveTimeout: 60000 }); // 卡住的指令要由「關掉」中止，不能被逾時搶先收掉（#93）
  assert.equal(srv.remote.port, null);
  fs.writeFileSync(TS_MODE, 'disabled'); // serve --bg 印完訊息不結束
  assert.equal(JSON.parse((await toggle(true)).body).ok, true);
  const end = Date.now() + 15000; // 等到卡住的 serve 起來為止（上限只是防呆；負載下前面兩個指令各要起一次假 tailscale）
  while (!fs.existsSync(TS_PIDS) && Date.now() < end) await sleep(20);
  assert.ok(fs.existsSync(TS_PIDS), '卡住的 serve --bg 沒有起來：' + tsCalls().join('｜') + '｜' + JSON.stringify(srv.remote.serve.state()));
  const pids = fs.readFileSync(TS_PIDS, 'utf8').trim().split('\n').map(Number);
  assert.ok(pids.length >= 2 && pids.every(alive), '打開的 API 已經回了，serve 指令還卡著（不等 tailscale）');
  assert.equal(typeof srv.remote.port, 'number', '遠端入口已經先開了');
  const P = srv.remote.port;
  assert.equal(JSON.parse((await toggle(false)).body).ok, true);
  await srv.remote.settled();
  assert.equal(srv.remote.port, null); assert.equal(srv.remote.serve.state().state, 'idle');
  await assert.rejects(req(P, '/', UNPAIRED));
  assert.deepEqual(await gone(pids), [], '卡住的 tailscale 行程都終止了');
  assert.equal(proxyNow(), null);
  fs.rmSync(TS_MODE);
  // 剛按下打開就關閉工作台：收尾會等，結束後沒有留下遠端入口與對外埠
  toggle(true).catch(() => {});
  await sleep(30);
  const closing = srv.shutdown(), late = srv.remote.up(), late2 = srv.remote.sync(); // 關閉中才排到的「開」不做
  await closing; assert.equal(await late, null); await late2; await srv.remote.settled();
  assert.equal(srv.remote.port, null); assert.equal(serveRecord(), null); assert.equal(proxyNow(), null);
  await settings.update((d) => { d.plugins.remote = true; });
});

test('收尾途中記錄被另一個實例接手（D12：遠端入口已關、PID 還在）：不刪對方的 serve.json、不收對方的 8443', async () => {
  const file = path.join(HOME, 'serve-handover.json');
  const mine = { publicPort: 8443, port: 5000, pid: 111 }, theirs = { publicPort: 8443, port: 6000, pid: 222 };
  const calls = [];
  let onStatus = () => '{}';
  const exec = async (args) => {
    const line = args.join(' '); calls.push(line);
    if (line === 'status --json') return { code: 0, out: STATUS, err: '' };
    if (line === 'serve status --json') return { code: 0, out: onStatus(), err: '' };
    return { code: 0, out: '', err: '' };
  };
  const mk = () => remote.createServe({ exec, file, pid: 111, alive: () => true, listening: async () => false });
  // 一：讀設定時已經被接手，8443 指向對方
  let sv = mk();
  assert.equal((await sv.ensure(5000)).state, 'running');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), mine);
  calls.length = 0;
  onStatus = () => { fs.writeFileSync(file, JSON.stringify(theirs)); return serveCfg('http://127.0.0.1:6000'); };
  assert.equal((await sv.release()).state, 'idle');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), theirs, '對方的記錄還在');
  assert.deepEqual(calls, ['serve status --json'], '沒有執行 off');
  // 二：讀設定時還指向自己，之後才被接手（記錄已換人）：也不執行 off
  fs.rmSync(file); onStatus = () => '{}';
  sv = mk();
  await sv.ensure(5000);
  calls.length = 0;
  onStatus = () => { fs.writeFileSync(file, JSON.stringify(theirs)); return serveCfg('http://127.0.0.1:5000'); };
  await sv.release();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), theirs);
  assert.deepEqual(calls, ['serve status --json']);
  fs.rmSync(file);
});

test('AC9.1 執行中關掉只收自己設的：8443 是別的服務在用時，關掉不執行 off、對方的設定不變', async () => {
  await resetServe();
  const theirs = serveCfg('http://127.0.0.1:3000');
  fs.writeFileSync(TS_SERVE, theirs);
  srv = await boot();
  assert.equal((await statusApi()).serve.state, 'port-taken');
  const P = srv.remote.port;
  clearCalls();
  await toggle(false); await srv.remote.settled();
  assert.equal(srv.remote.port, null); await assert.rejects(req(P, '/', UNPAIRED));
  assert.ok(!tsCalls().includes(OFF), tsCalls().join('｜'));
  assert.equal(fs.readFileSync(TS_SERVE, 'utf8'), theirs);
  await toggle(true); await srv.remote.settled();
  assert.equal((await statusApi()).serve.state, 'port-taken', '重新打開還是不覆寫');
  assert.equal(fs.readFileSync(TS_SERVE, 'utf8'), theirs);
});

test('AC9.1 關掉不等 tailscale：收 8443 的指令卡住時，API 已經回了、遠端 WS 已經斷了，指令還在跑', async () => {
  await resetServe();
  srv = await boot();
  const P = srv.remote.port;
  const r = await wsOpen(P, PAIRED);
  fs.writeFileSync(TS_MODE, 'off-hang'); // serve --https=8443 off 不結束
  assert.equal(JSON.parse((await toggle(false)).body).ok, true);
  assert.equal(await within(r.closed, 3000, '遠端 WS 中斷'), 'closed');
  assert.notEqual(srv.remote.serve.state().state, 'idle', 'API 回了、WS 斷了的這一刻，收尾還沒做完');
  assert.equal(srv.remote.port, null, '遠端入口已經先關了');
  await assert.rejects(req(P, '/', PAIRED));
  const end = Date.now() + 3000;
  while (!fs.existsSync(TS_PIDS) && Date.now() < end) await sleep(20);
  const pids = fs.readFileSync(TS_PIDS, 'utf8').trim().split('\n').map(Number);
  await srv.remote.settled();
  assert.equal(srv.remote.serve.state().state, 'idle');
  assert.deepEqual(await gone(pids), [], '卡住的 off 逾時後被終止');
  assert.deepEqual(serveRecord(), { publicPort: 8443, port: P, pid: process.pid }, '收不掉：留著記錄，下次認得是自己的殘留');
  fs.rmSync(TS_MODE);
  await toggle(true); await srv.remote.settled();
  assert.equal((await statusApi()).serve.state, 'running', '重新打開：把自己的殘留改指到新的遠端入口');
  assert.equal(proxyNow(), `http://127.0.0.1:${srv.remote.port}`);
});

// ── D14：Electron 在同一個 App 視窗內切到另一台電腦（spec v1.7）─────────────────
test('Electron 的連結去向（純邏輯）：清單裡的電腦在 App 內切過去、點回這台切回本機畫面；遠端畫面只留在自己那台電腦，其他網址交給系統瀏覽器', async () => {
  const { routeOpen, routeNav, routePeerWindow, REMOTE_PARTITION, REMOTE_VIEW_ARG, remotePermission } = await import('../../electron/remote-nav.js');
  const MAC = 'https://my-mac.tail1234.ts.net:8443/', PC = 'https://rex-msi.tail1234.ts.net:8443/', SELF = 'https://this-mac.tail1234.ts.net:8443/';
  const isPeer = (u) => u === MAC || u === PC;
  const isSelf = (u) => u === SELF;
  // 本機畫面的 window.open
  assert.deepEqual(routeOpen(MAC, { isPeer, isSelf }), { action: 'peer', url: MAC, origin: 'https://my-mac.tail1234.ts.net:8443' });
  for (const u of ['https://login.tailscale.com/admin', 'https://tailscale.com/download']) assert.deepEqual(routeOpen(u, { isPeer, isSelf }), { action: 'external' }, u);
  for (const u of ['https://example.com/', 'https://my-mac.tail1234.ts.net:8443/x', 'about:blank', SELF]) assert.deepEqual(routeOpen(u, { isPeer, isSelf }), { action: 'allow' }, '本機畫面的其他連結行為不變：' + u);
  assert.deepEqual(routeOpen('http://127.0.0.1:4848/view/a/b/c/x.html', { isPeer, isSelf }), { action: 'external' }, '檔案檢視頁（#71）交給系統瀏覽器，不開帶 preload 的子視窗');
  assert.deepEqual(routeOpen('https://example.com/view/123', { isPeer, isSelf }), { action: 'allow' }, '別的網站的 /view/ 不受影響');
  // 遠端畫面的 window.open
  const own = 'https://my-mac.tail1234.ts.net:8443';
  assert.equal(routeOpen(PC, { isPeer, isSelf, own }).action, 'peer', '從遠端畫面再切到第三台');
  assert.equal(routeOpen(SELF, { isPeer, isSelf, own }).action, 'home', '從遠端畫面點回這台：切回本機畫面，不交給系統瀏覽器');
  for (const u of [MAC + 'x', SELF + 'x', 'https://example.com/', 'http://example.com/', 'https://login.tailscale.com/']) assert.equal(routeOpen(u, { isPeer, isSelf, own }).action, 'external', '同源也不另開 App 畫面（每台一個）：' + u);
  for (const u of ['file:///C:/x', 'javascript:alert(1)', 'about:blank', 'cc://x', 'not a url', '']) assert.equal(routeOpen(u, { isPeer, isSelf, own }).action, 'deny', u);
  // 遠端畫面內的導覽（含伺服器的轉址）
  for (const u of [MAC, MAC + 'remote/pair', MAC + '#']) assert.equal(routeNav(u, { isPeer, isSelf, own }).action, 'same', u);
  assert.equal(routeNav(PC, { isPeer, isSelf, own }).action, 'peer', '遠端工作台的切換電腦是同一分頁前往：改切到那台');
  assert.equal(routeNav(SELF, { isPeer, isSelf, own }).action, 'home', '遠端工作台點回這台：切回本機畫面');
  assert.equal(routeNav(SELF, { isPeer, own }).action, 'external', '沒給 isSelf（清單還沒讀到）就不認');
  for (const u of ['https://my-mac.tail1234.ts.net/', 'http://my-mac.tail1234.ts.net:8443/', 'https://evil.ts.net:8443/', 'http://this-mac.tail1234.ts.net:8443/', SELF + 'x']) assert.equal(routeNav(u, { isPeer, isSelf, own }).action, 'external', '換埠、換協定、換主機、換路徑都不算：' + u);
  assert.equal(routeNav('file:///etc/passwd', { isPeer, isSelf, own }).action, 'deny');
  // 切換電腦選單的「在新視窗開啟」：清單裡的電腦＝新視窗切過去、這台自己＝新視窗留在本機畫面，其他一律不開
  assert.deepEqual(routePeerWindow(PC, { isPeer, isSelf }), { action: 'peer', url: PC, origin: 'https://rex-msi.tail1234.ts.net:8443' });
  assert.deepEqual(routePeerWindow(SELF, { isPeer, isSelf }), { action: 'home' });
  assert.equal(routePeerWindow(SELF, { isPeer }), null, '沒給 isSelf 就不認');
  for (const u of [PC + 'x', 'https://evil.ts.net:8443/', 'http://rex-msi.tail1234.ts.net:8443/', 'file:///etc/passwd', 'javascript:alert(1)', '', 'not a url', null, 42]) assert.equal(routePeerWindow(u, { isPeer, isSelf }), null, String(u));
  // 獨立、持久的 session；權限只給剪貼簿，而且只給自己那台電腦
  assert.match(REMOTE_PARTITION, /^persist:/);
  for (const p of ['clipboard-read', 'clipboard-sanitized-write']) assert.equal(remotePermission(p, MAC + 'x', own), true, p);
  for (const [p, u] of [['media', MAC], ['geolocation', MAC], ['notifications', MAC], ['openExternal', MAC], ['clipboard-read', 'https://evil.ts.net:8443/'], ['clipboard-read', '']]) assert.equal(remotePermission(p, u, own), false, p + ' ' + u);
  // main.js 的接線（讀原始碼守門）：遠端畫面是同一個視窗裡的 WebContentsView、開 sandbox、preload 帶遠端旗標，導覽與開新視窗都經過上面兩個函式
  const main = fs.readFileSync(fileURLToPath(new URL('../../electron/main.js', import.meta.url)), 'utf8');
  const fn = (name) => new RegExp(`function ${name}\\b[\\s\\S]*?\\r?\\n}\\r?\\n`).exec(main)?.[0] || '';
  const sp = fn('showPeer'), gr = fn('guardRemote'), sh = fn('showHome');
  assert.match(sp, /new WebContentsView\(\{ webPreferences: \{ \.\.\.REMOTE_PREFS, preload: path\.join\(here, 'preload\.cjs'\), additionalArguments: \[REMOTE_VIEW_ARG, \.\.\.localArg\] \} \}\)/);
  assert.match(sp, /win\.contentView\.addChildView\(view\)/, '同一個視窗，不另開 BrowserWindow');
  assert.ok(!/new BrowserWindow/.test(sp), '切換電腦不另開視窗');
  assert.match(sp, /guardRemote\(ctx, wc, own\)/);
  assert.match(sp, /p\.view\.webContents\.focus\(\)/, '焦點跟過去：打字不會進底下本機的終端');
  assert.match(sp, /did-fail-load/, '連不上就回本機畫面，不卡在錯誤頁');
  assert.match(sh, /win\.webContents\.focus\(\)/);
  assert.match(main, /const REMOTE_PREFS = \{ partition: REMOTE_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false \};/);
  assert.match(gr, /on\('will-navigate', guard\)/); assert.match(gr, /on\('will-redirect', guard\)/);
  assert.match(gr, /setWindowOpenHandler\(\(\{ url: u \}\) => handleOpen\(ctx, u, own\)\)/);
  assert.match(gr, /routeNav\(u, \{ isPeer, isSelf, own \}\)/);
  assert.match(gr, /if \(e\.isMainFrame !== false\) goElsewhere\(ctx, r, u\);/, '子 frame 的轉址只擋');
  assert.ok(!/did-create-window|overrideBrowserWindowOptions/.test(main), '遠端頁面開不出 App 視窗');
  assert.match(main, /rs\.setPermissionRequestHandler\(/); assert.match(main, /rs\.setPermissionCheckHandler\(/);
  assert.match(main, /win\.webContents\.setWindowOpenHandler\(\(\{ url: u \}\) => \{\s*const r = handleOpen\(ctx, u, null\);[\s\S]*?return \{ action: 'deny' \};/, '本機畫面先走 handleOpen，其餘不開 App 子視窗（CC-33）');
  assert.match(main, /label: '回到這台電腦', click: \(\) => showHome\(focusCtx\(\)\)/, '配對頁、錯誤頁上也一定有路回來（作用在有焦點的視窗）');
  // preload：帶遠端旗標時不提供 ccNative（只做標題列）
  const pre = fs.readFileSync(fileURLToPath(new URL('../../electron/preload.cjs', import.meta.url)), 'utf8');
  assert.ok(pre.includes(`process.argv.includes('${REMOTE_VIEW_ARG}')`), 'preload 寫死的旗標要與 REMOTE_VIEW_ARG 一致');
  assert.match(pre, /if \(!remoteView\) \{\s*contextBridge\.exposeInMainWorld\('ccNative'/);
  // 配對頁、錯誤頁（沒有 #top）上 preload 自己補「回到這台電腦」鈕（Windows 選單列藏著，不能只靠選單）；主行程只認遠端畫面送來的
  assert.match(pre, /if \(document\.getElementById\('top'\) \|\| !document\.body\) return;[\s\S]*?回到這台電腦[\s\S]*?ipcRenderer\.send\('cc:peer-home'\)/);
  const ph = /ipcMain\.on\('cc:peer-home'[\s\S]*?\n  \}\);/.exec(main)?.[0] || '';
  assert.match(ph, /if \(alive\(ctx\) && remoteOwn\.has\(e\.sender\)\) showHome\(ctx\);/);
  // 「在新視窗開啟」：主行程只認送來的那一頁屬於某個視窗、網址經 routePeerWindow，開額外視窗（本機畫面不寫回伺服器）再切過去
  assert.match(pre, /peerWindow: \(url\) => ipcRenderer\.invoke\('cc:peer-window'/);
  const pw = /ipcMain\.handle\('cc:peer-window'[\s\S]*?\n  \}\);/.exec(main)?.[0] || '';
  assert.match(pw, /if \(!ctxOf\(e\.sender\)\) return \{ ok: false \};/);
  assert.match(pw, /routePeerWindow\(String\(\(m && m\.url\) \|\| ''\), \{ isPeer, isSelf \}\)/);
  assert.match(fn('openPeerWindow'), /createWindow\(\{ extra: true, query: extraQuery\(''\) \}\)[\s\S]*showPeer\(ctx, r\.origin, r\.url\)/);
});

test('planSwitch：目標已有視窗就 focus、沒有才開新視窗、發起的視窗本來就在那台就留著（一個視窗對一台電腦）', async () => {
  const { planSwitch } = await import('../../electron/remote-nav.js');
  const A = 'https://a.ts.net:8443', B = 'https://b.ts.net:8443';
  const local = { shown: null }, onA = { shown: A }, dead = { shown: B };
  assert.deepEqual(planSwitch([local, onA], local, A), { action: 'focus', win: onA });
  assert.deepEqual(planSwitch([local, onA], onA, null), { action: 'focus', win: local });
  assert.deepEqual(planSwitch([local, onA], local, B), { action: 'open' });
  assert.deepEqual(planSwitch([local, onA], onA, A), { action: 'stay' });
  assert.deepEqual(planSwitch([local, dead], local, B, (w) => w !== dead), { action: 'open' }, '已銷毀的視窗不算');
});

test('接線守門：遠端頁面開電腦視窗的兩條路（IPC、導覽）共用同一個限速', async () => {
  const main = (await import('node:fs')).readFileSync(new URL('../../electron/main.js', import.meta.url), 'utf8');
  assert.match(main, /else if \(takePeerWinSlot\(\)\) openPeerWindow\(target \?/);
  assert.match(main, /if \(!takePeerWinSlot\(\)\) return \{ ok: false \};\s*openPeerWindow\(r\)/);
});

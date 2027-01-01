// Electron 殼：在主行程啟動 v2 伺服器（隨機埠，整個 App 只啟動一次），再開視窗指向它。視窗可以有好幾個（#67），共用同一台伺服器。
import { app, BrowserWindow, WebContentsView, Menu, session, dialog, shell, ipcMain, screen, powerMonitor } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REMOTE_PARTITION, REMOTE_VIEW_ARG, routeOpen, routeNav, routePeerWindow, planSwitch, remotePermission } from './remote-nav.js';
import { createPeerWatch } from './peer-watch.js';
import { shotOptions } from './shot-format.js';
import { TERM_RE, SESSION_RE, extraQuery, legacyQuery, foreignTerms, cleanIds, createTabMerge } from '../v2/web/js/winmode-map.js';
import { shouldConfirmQuit, relaunchRunning, quitDialog, bareTerms, closeWindowDialog } from '../v2/core/quitguard.js';
import { settings } from '../v2/core/settings.js';
import { DATA_DIR } from '../v2/core/paths.js';
// 單一實例（T-013 AC9.9）：第二個行程和開著的工作台搶同一份 userData，第一次碰 localStorage 會被鎖卡住約 6 秒。
// 拿不到鎖就交給已開的那個叫出視窗，自己在啟動伺服器前結束；自檢不受影響（各自帶 --user-data-dir 或本來就要另起一份）
if (!process.env.CC_BOOT_TEST && !app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
import { appTitle } from '../v2/core/computer-name.js';
const { start } = await import('../v2/server/index.js');

const here = path.dirname(fileURLToPath(import.meta.url));
// macOS／Windows 把系統標題列併進頂列（見 createWindow 的 titleBarStyle 與 preload.cjs）
const TB_INSET = process.platform === 'darwin' || process.platform === 'win32';
let server = null;    // start() 的結果 { url, hasPty, shutdown, remote }；整個 App 一台，所有視窗共用（PTY 才接得到彼此）
let serverReady = null; // start() 的 promise：macOS 的 activate 可能比它早到
const bootOpened = []; // 自檢：原本會交給系統瀏覽器開的網址
const bootRemote = []; // 自檢：建過的遠端畫面（origin）
const openExternal = (u) => { if (process.env.CC_BOOT_TEST) bootOpened.push(u); else shell.openExternal(u).catch(() => {}); };
// 自檢不碰系統鑰匙圈：macOS 上 Chromium 存 cookie 加密金鑰會找登入鑰匙圈，自檢常帶拋棄式 HOME（沒有 Library/Keychains），
// 會對使用者跳「Keychain Not Found」。改用 Chromium 的假鑰匙圈；只在 CC_BOOT_TEST，正常啟動不受影響。
if (process.env.CC_BOOT_TEST && process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain');

// ── 視窗（#67）：每個視窗一個 WinCtx，各自一組遠端畫面 ─────────────────────────────
// WinCtx＝{ win, extra, peerViews, shown }。extra＝分頁拖出來的額外視窗（網址帶 ?win=extra，分頁與版面只存在那個視窗的前端）；
// 主視窗只有一個（mainCtx），App 重開只還原它。某個視窗切換電腦不影響其他視窗：peerViews／shown 都掛在自己的 WinCtx 上。
const wins = new Set();
let mainCtx = null;
let lastCtx = null; // 最近有焦點的視窗：App 在背景時 getFocusedWindow() 是 null，選單動作與選資料夾對話框改認它
const ctxOfWin = (w) => (w && [...wins].find((c) => c.win === w)) || null;
// 某個 webContents（本機畫面或某台電腦的遠端畫面）屬於哪個視窗
const ctxOf = (wc) => [...wins].find((c) => c.win.webContents === wc || [...c.peerViews.values()].some((p) => p.view.webContents === wc)) || null;
const focusCtx = () => ctxOfWin(BrowserWindow.getFocusedWindow()) || (lastCtx && wins.has(lastCtx) ? lastCtx : null) || mainCtx || [...wins][0] || null;

// ── 關閉 App 前確認（#68）：本機有進行中的對話（伺服器 TermManager.busy()）時，結束 App／關最後一個視窗前先問 ─────────
// 決策在 v2/core/quitguard.js（純邏輯）；這裡只接事件。遠端畫面（另一台電腦）的對話不受 App 關閉影響，不算
let quitting = false; // 已經在收尾（shutdown 中）：之後的 before-quit／close 一律放行
let quitOk = false;   // 這次結束已確認過（before-quit 確認、或非 macOS 關最後一個視窗確認、Windows session-end）
let asking = false;   // 確認對話框開著
const RELAUNCH_LOCK = path.join(DATA_DIR, 'relaunch.lock'); // tools/relaunch.mjs 的鎖檔（它寫在 ~/.claude/cc-client，沒設 CC_HOME 時是同一個）
const realQuitAsk = (parent, opts) => (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts));
let quitAsk = realQuitAsk; // 自檢 CC_BOOT_QUIT／CC_BOOT_TABOUT 換成假的
let quitBootSkip = !!process.env.CC_BOOT_TEST; // 自檢一律不跳；CC_BOOT_QUIT 量確認流程時暫時關掉
// 同步判斷要不要問（close 的 preventDefault 必須同步）：busy 在記憶體、設定在伺服器啟動時已載入、鎖檔同步讀。回傳要列出的終端，空＝不問
function busyToConfirm() {
  if (!server) return [];
  const busy = server.busyTerms();
  if (!busy.length) return busy;
  return shouldConfirmQuit({ busy, settings: settings.data, relaunchLock: relaunchRunning(RELAUNCH_LOCK), bootTest: quitBootSkip }) ? busy : [];
}
// 問使用者；true＝照常關閉。勾「不再提醒」先存設定（confirmQuitBusy: false，設定頁可再打開）。對話框本身出錯就放行，不讓 App 關不掉
async function askQuit(busy, kind, parent) {
  asking = true;
  try {
    const list = await server.titled(busy).catch(() => busy);
    const r = await quitAsk(parent && !parent.isDestroyed() ? parent : null, quitDialog(list, { kind }));
    if (!r || r.response !== 0) return false;
    if (r.checkboxChecked) await settings.update((d) => { d.confirmQuitBusy = false; }).catch(() => {});
    return true;
  } catch { return true; } finally { asking = false; }
}

// ── 切換電腦：在同一個 App 視窗內切到另一台電腦的工作台（D14，spec v1.7）──────────────
// 本機畫面＝win 自己的 webContents（一直載著，PTY 與 WS 照常）；每台電腦一個 WebContentsView 疊在上面，切換＝換哪一層顯示。
// 切走、切回來都不重載，各台電腦的畫面狀態都留著。遠端畫面：獨立持久 session、sandbox、preload 只做標題列（REMOTE_VIEW_ARG）。
// 「是不是清單裡的電腦／這台自己」只認本機伺服器最近一次讀到的電腦清單，不是任何 ts.net 都算
let isPeer = () => false, isSelf = () => false, selfDns = () => null;
const remoteOwn = new WeakMap();   // webContents → 它所屬電腦的 origin（權限判斷用）
const REMOTE_PREFS = { partition: REMOTE_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false };
const bars = new WeakMap();        // webContents → preload 最近一次回報的頂列 { h, bg, fg }

// 使用者在畫面裡點「切換電腦」：像瀏覽器切 profile——一個視窗對一台電腦。別的視窗已經開著目標就叫它到最前面，
// 沒有才開新視窗；原視窗留在原本那台。（dropPeer 斷線退回本機、選單「回到這台電腦」是脫困用，仍就地切，不走這裡）
function raiseCtx(c) {
  if (!alive(c)) return;
  if (c.win.isMinimized()) c.win.restore();
  c.win.show(); c.win.focus();
  activeWc(c)?.focus();
}
function switchTo(ctx, target, url) {
  const plan = planSwitch([...wins], ctx, target, alive);
  if (plan.action === 'focus') raiseCtx(plan.win);
  else if (plan.action === 'stay') raiseCtx(ctx);
  else if (takePeerWinSlot()) openPeerWindow(target ? { action: 'peer', origin: target, url } : { action: 'home' });
}

const goElsewhere = (ctx, r, u) => {
  if (r.action === 'peer') switchTo(ctx, r.origin, r.url);
  else if (r.action === 'home') switchTo(ctx, null);
  else if (r.action === 'external') openExternal(u);
};

function handleOpen(ctx, u, own) {
  const r = routeOpen(u, { isPeer, isSelf, own });
  if (r.action === 'allow') return { action: 'allow' };
  goElsewhere(ctx, r, u);
  return { action: 'deny' };
}

// 遠端頁面只能待在自己那台電腦：導覽與轉址出了這個 origin 就攔下，改切到那台電腦（或回本機畫面）、或交給系統瀏覽器
function guardRemote(ctx, wc, own) {
  remoteOwn.set(wc, own);
  const guard = (e, legacyUrl) => {
    const u = e.url || legacyUrl;
    const r = routeNav(u, { isPeer, isSelf, own });
    if (r.action === 'same') return;
    e.preventDefault();
    if (e.isMainFrame !== false) goElsewhere(ctx, r, u); // 子 frame 的轉址只擋，不叫起系統瀏覽器
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.setWindowOpenHandler(({ url: u }) => handleOpen(ctx, u, own));
}

const alive = (ctx) => !!ctx && !ctx.win.isDestroyed();
const activeWc = (ctx) => (alive(ctx) ? (ctx.shown && ctx.peerViews.get(ctx.shown)?.view.webContents) || ctx.win.webContents : null);

function layoutPeers(ctx) {
  if (!alive(ctx)) return;
  const { width, height } = ctx.win.getContentBounds();
  for (const p of ctx.peerViews.values()) p.view.setBounds({ x: 0, y: 0, width, height });
}

// 視窗標題與標題列（紅綠燈位置／Windows 視窗鈕）跟著目前顯示的那一層
function syncChrome(ctx) {
  if (!alive(ctx)) return;
  const { win } = ctx;
  const p = ctx.shown && ctx.peerViews.get(ctx.shown);
  const peerTitle = p && p.view.webContents.getTitle();
  // 遠端頁的標題已帶它自己的電腦名稱（新版「Overworkbench — 名稱」、舊版「名稱 Agents 工作台」）；沒帶的才補上 label 分辨
  win.setTitle(p ? (/^overworkbench — |\S Agents 工作台/i.test(peerTitle) ? peerTitle : `${peerTitle || p.label} — ${p.label}`) : win.webContents.getTitle());
  applyBar(ctx, bars.get(activeWc(ctx)));
  // Windows 判斷標題列拖曳區時，被遠端畫面蓋住的本機頁面的 drag 區仍然有效，會吃掉遠端頂列按鈕的點擊
  // （遠端的切換電腦鈕比本機寬，超出的那段點不到）：遠端畫面顯示中，本機頂列整條改 no-drag（preload 掛 html.peer-over）
  if (!win.webContents.isDestroyed()) win.webContents.send('cc:peer-over', !!p);
}

function applyBar(ctx, m) {
  if (!TB_INSET || !alive(ctx) || !m) return;
  const { win } = ctx;
  try {
    if (isMac) win.setWindowButtonPosition({ x: 18, y: Math.max(0, Math.round((m.h - 14) / 2)) });
    else win.setTitleBarOverlay({ height: m.h, ...(m.bg ? { color: m.bg } : {}), ...(m.fg ? { symbolColor: m.fg } : {}) });
  } catch { /* 舊版 Electron 沒有這些 API：維持預設位置 */ }
}

// 切到某台電腦：已有畫面就叫到最上層（不重載），沒有就建。鍵盤焦點一定跟過去（否則打的字會進底下本機的終端）
function showPeer(ctx, own, url) {
  if (!alive(ctx)) return;
  const { win, peerViews } = ctx;
  let p = peerViews.get(own);
  const recheck = !!p;
  if (!p) {
    const label = new URL(own).hostname.split('.')[0];
    const localArg = selfDns() ? [`--cc-local-host=${selfDns()}`] : []; // 對方的切換選單標「本機」用
    const view = new WebContentsView({ webPreferences: { ...REMOTE_PREFS, preload: path.join(here, 'preload.cjs'), additionalArguments: [REMOTE_VIEW_ARG, ...localArg] } });
    view.setBackgroundColor('#1a1b26');
    p = { view, label };
    peerViews.set(own, p);
    if (process.env.CC_BOOT_TEST) bootRemote.push(own);
    const wc = view.webContents;
    guardRemote(ctx, wc, own);
    wc.on('page-title-updated', () => { if (ctx.shown === own) syncChrome(ctx); });
    // 連不上（離線、沒開遠端存取、憑證問題）：收掉這一層、回本機畫面並說明，不讓使用者卡在錯誤頁
    wc.on('did-fail-load', (e, code, desc, _u, isMain) => { if (isMain && code !== -3) dropPeer(ctx, own, `連不上 ${label}（${desc || code}）`); });
    wc.on('render-process-gone', () => dropPeer(ctx, own, `${label} 的畫面意外結束`));
    win.contentView.addChildView(view);
    wc.loadURL(url).catch(() => {});
  } else win.contentView.addChildView(p.view); // 已在裡面：移到最上層
  ctx.shown = own;
  for (const [o, q] of peerViews) q.view.setVisible(o === own);
  layoutPeers(ctx);
  syncChrome(ctx);
  p.view.webContents.focus();
  ctx.watch.watch(own, { recheck }); // #70：載入完才斷線不會有 did-fail-load，由主行程定期探測
}

// 回本機畫面：遠端畫面全藏起來（留著，下次切過去不必重載）
function showHome(ctx) {
  if (!alive(ctx)) return;
  const { win } = ctx;
  ctx.shown = null;
  ctx.watch.watch(null);
  for (const q of ctx.peerViews.values()) q.view.setVisible(false);
  syncChrome(ctx);
  win.webContents.focus();
}

function dropPeer(ctx, own, msg) {
  const p = ctx.peerViews.get(own);
  if (!p) return;
  ctx.peerViews.delete(own);
  if (alive(ctx)) ctx.win.contentView.removeChildView(p.view);
  if (!p.view.webContents.isDestroyed()) p.view.webContents.close();
  if (ctx.shown === own) showHome(ctx);
  if (msg && alive(ctx)) ctx.win.webContents.executeJavaScript(`import('/js/util.js').then((m) => m.toast(${JSON.stringify(msg)}, { err: true })).catch(() => {})`).catch(() => {});
}

// 對方電腦還在不在（#70，peer-watch.js）：對方的工作台有回應就算連得上（含未配對、403）；
// 502～504＝tailscale serve 還在但後面的工作台沒了（App 被強制結束、serve off 沒收成），算離線。
// 打一支小靜態檔（不像 / 每次都要組首頁）；走遠端畫面同一個 session、帶裝置 cookie，量到的就是畫面實際走的路
const PROBE_PATH = '/js/wsurl.js';
const probePeer = (own, signal) => session.fromPartition(REMOTE_PARTITION)
  .fetch(own + PROBE_PATH, { method: 'HEAD', cache: 'no-store', credentials: 'include', signal })
  .then((r) => r.status < 502 || r.status > 504);
const PEER_DOWN = (label) => `${label} 已離線或連不上，已回到這台電腦`;

// 伺服器整個 App 只啟動一次（app.whenReady）；視窗開幾個都接同一台，PTY 才接得到彼此
async function startServer() {
  server = await start({
    port: 0,
    open: false,
    pickDir: async (current) => {
      const r = await dialog.showOpenDialog(focusCtx()?.win || undefined, {
        title: '選擇新對話的工作目錄',
        properties: ['openDirectory'],
        ...(current ? { defaultPath: current } : {}),
      });
      return (r && !r.canceled && r.filePaths && r.filePaths[0]) ? r.filePaths[0] : null;
    },
  });
  const { remote } = server;
  isPeer = (u) => remote.peers.has(u);
  isSelf = (u) => remote.peers.isSelf(u);
  selfDns = () => remote.peers.selfDns();
  return server;
}

// 標題列的 IPC 只註冊一次：preload 從哪一層報到（e.sender）就套到那一層所屬的視窗；本機與遠端畫面的 preload 都會報到
function wireTitlebar() {
  if (!TB_INSET) return;
  // 頁面載入（含 Ctrl+R）時 preload 會報到，這時把目前是不是全螢幕告訴它
  ipcMain.on('cc:titlebar-ready', (e) => { const ctx = ctxOf(e.sender); if (alive(ctx)) { e.sender.send('cc:fullscreen', ctx.win.isFullScreen()); if (e.sender === ctx.win.webContents) e.sender.send('cc:peer-over', !!ctx.shown); } });
  // 頂列的實際高度（實體 px）與配色：紅綠燈垂直置中、Windows 視窗鈕跟著頂列的高度與顏色。各層各記一份，只套用目前顯示的那層
  ipcMain.on('cc:titlebar', (e, m) => {
    const ctx = ctxOf(e.sender);
    if (!alive(ctx) || !m) return;
    const ok = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
    const bar = { h: Math.max(24, Math.min(200, Math.round(Number(m.h) || 42))), bg: ok(m.bg) ? m.bg : null, fg: ok(m.fg) ? m.fg : null };
    bars.set(e.sender, bar);
    if (e.sender === activeWc(ctx)) applyBar(ctx, bar);
  });
}

// ── 分頁拖出成新視窗（#67）──────────────────────────────────────────────
// 前端（本機畫面或某台電腦的遠端畫面）在分頁列外放開分頁 → cc:tab-out。來源只認 e.sender：本機畫面 → 新視窗開本機工作台並接上同一個終端（#135：帶終端 id、新視窗只 attach，不 start）；
// 遠端畫面 → 新視窗的本機畫面照常載入（空的額外視窗），並立即切到同一台電腦、遠端網址帶同樣的參數。origin 取自 remoteOwn，不信任送來的內容。
// 這是遠端頁面唯一能叫主行程開出 App 視窗的路：只開那台電腦自己的工作台、終端 id 驗過格式、限速。
// 各頁開著哪些終端（cc:win-terms，只有額外視窗回報）記在主行程記憶體，主視窗的 ws:hello 用 cc:foreign-terms 跳過它們；不寫進任何伺服器
const termReports = new Map(); // webContents → { who, key, extra, ids }
const termKey = (wc) => remoteOwn.get(wc) || 'local'; // 接的是哪台工作台：本機，或遠端畫面那台電腦的 origin（自檢時「另一台」跟本機同 origin，所以不用網址判斷）
let lastTabOut = 0;
// 新視窗放在放開的位置附近（螢幕座標），夾在那個螢幕的工作區內
function placeAt(m) {
  const x = Number(m && m.x), y = Number(m && m.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  try {
    const wa = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea;
    return { x: Math.max(wa.x, Math.min(x - 160, wa.x + wa.width - 400)), y: Math.max(wa.y, Math.min(y - 20, wa.y + wa.height - 300)) };
  } catch { return null; }
}
// legacy：遠端那台還是舊版（頁面只送對話 id、只認 ?open=）時照舊版的網址開；只會發生在遠端畫面（本機畫面永遠是新版）
function openTabOut(wc, termId, at, legacy = null) {
  const own = remoteOwn.get(wc) || null;
  if (!own) return createWindow({ extra: true, query: extraQuery(termId), at });
  const ctx = createWindow({ extra: true, query: extraQuery(''), at });
  showPeer(ctx, own, new URL('/' + (legacy ? legacyQuery(legacy) : extraQuery(termId)), own).href);
  return ctx;
}
let lastPeerWin = 0;
// 開電腦視窗限速：遠端頁面能觸發（IPC 與導覽兩條路），不能讓它一直開
function takePeerWinSlot() {
  const now = Date.now();
  if (now - lastPeerWin < 800) return false;
  lastPeerWin = now;
  return true;
}
function openPeerWindow(r) {
  const ctx = createWindow({ extra: true, query: extraQuery('') });
  if (r.action === 'peer') showPeer(ctx, r.origin, r.url);
  return ctx;
}
// 關掉額外視窗（還有別的視窗時）：它本機畫面上沒有對話紀錄的分頁（Terminal、還沒綁定的 codex，#135）跟著結束——
// 它們關了視窗就沒有入口找得回來。還在執行的先問（取消＝視窗不關），已結束的直接收掉；有對話紀錄的照舊只消失、不 kill。
// 判斷要同步（close 的 preventDefault 不能等）：用這個視窗最近一次回報的終端（cc:win-terms）對伺服器的 termInfo。
// 遠端畫面的分頁在那台電腦上，不碰。自檢沒換掉 quitAsk 時一律當確認（不跳原生對話框）
function closeExtra(ctx, e) {
  const b = bareTerms(termReports.get(ctx.win.webContents)?.ids, server.terms());
  const end = () => { for (const t of [...b.alive, ...b.dead]) server.killTerm(t.id); };
  if (!b.alive.length) { end(); return; }
  e.preventDefault();
  if (ctx.askingClose) return;
  ctx.askingClose = true;
  const ask = process.env.CC_BOOT_TEST && quitAsk === realQuitAsk ? () => Promise.resolve({ response: 0 }) : quitAsk;
  Promise.resolve(ask(ctx.win, closeWindowDialog(b.alive))).catch(() => ({ response: 1 })).then((r) => {
    ctx.askingClose = false;
    if (r.response !== 0 || ctx.win.isDestroyed()) return;
    end(); ctx.closeOk = true; ctx.win.close();
  });
}

// ── 分頁拖回另一個視窗的分頁列＝合併（#67 的反向）──────────────────────────
// 來源 dragstart 送 cc:tab-drag（終端 id），主行程記下來源與它接的工作台（termKey），推給同一台工作台的其他頁（cc:tab-drag true），
// 它們的分頁列這時才接受放開。目標放開送 cc:tab-in → tabMerge.take 決定歸它（一次拖曳只能被接一次、已拖出成新視窗的不能接），
// 目標接上同一個終端（attach＋claim，#135 起不走 start）後送 cc:tab-in-done，主行程才叫來源只關分頁（cc:tab-moved → detachTab，不 kill）。
// 來源的 dragend 與目標的 drop 先後不定：dragend 若仍判成拖出（跨視窗的 dropEffect 不可靠時），cc:tab-out 看到已被接走就不開新視窗。
const tabMerge = createTabMerge();
const mergeWatched = new WeakSet();
// 接同一台工作台的所有頁（各視窗的本機畫面＋遠端畫面），不含 except
function pagesOf(key, except) {
  const out = [];
  for (const c of wins) {
    if (!alive(c)) continue;
    for (const wc of [c.win.webContents, ...[...c.peerViews.values()].map((p) => p.view.webContents)])
      if (wc !== except && !wc.isDestroyed() && termKey(wc) === key) out.push(wc);
  }
  return out;
}
const tabDragPush = (src, key, on) => { for (const wc of pagesOf(key, src)) wc.send('cc:tab-drag', on); };
function wireTabMerge() {
  ipcMain.on('cc:tab-drag', (e, m) => {
    const wc = e.sender, id = String((m && m.id) || ''), sid = String((m && m.sessionId) || '');
    if (!ctxOf(wc) || !TERM_RE.test(id)) return;
    const prev = tabMerge.current;
    if (prev && !prev.ended && prev.src !== wc && !prev.src.isDestroyed()) tabDragPush(prev.src, prev.key, false);
    tabMerge.start(wc, termKey(wc), id, SESSION_RE.test(sid) ? sid : null); // 對話 id 只給舊版目標頁面用
    if (!mergeWatched.has(wc)) { mergeWatched.add(wc); wc.once('destroyed', () => tabMerge.gone(wc)); }
    tabDragPush(wc, termKey(wc), true);
  });
  ipcMain.on('cc:tab-drag-end', (e) => {
    const d = tabMerge.current;
    if (!d || d.src !== e.sender) return;
    tabMerge.end(e.sender);
    tabDragPush(e.sender, d.key, false);
  });
  ipcMain.handle('cc:tab-in', (e) => {
    const ctx = ctxOf(e.sender);
    if (!ctx) return { ok: false };
    const t = tabMerge.take(e.sender, termKey(e.sender));
    if (!t) return { ok: false };
    if (alive(ctx)) ctx.win.focus();
    return { ok: true, id: t.id, ...(t.sid ? { sessionId: t.sid } : {}) }; // sessionId：舊版目標頁面（遠端那台沒升級）只認它
  });
  ipcMain.on('cc:tab-in-done', (e, ok) => {
    const d = tabMerge.current;
    if (!d || !d.taken || d.src.isDestroyed()) return;
    if (ok) d.src.send('cc:tab-moved', d.id);
  });
  // 合併後來源額外視窗沒有分頁了 → 關掉它（與瀏覽器相同）。只關額外視窗，主視窗一律不關
  ipcMain.on('cc:win-empty', (e) => {
    const ctx = ctxOf(e.sender);
    if (alive(ctx) && ctx.extra) ctx.win.close();
  });
}

function wireTabOut() {
  wireTabMerge();
  ipcMain.handle('cc:tab-out', (e, m) => {
    const from = ctxOf(e.sender);
    const id = String((m && m.id) || ''), sid = String((m && m.sessionId) || '');
    const legacy = !TERM_RE.test(id) && remoteOwn.has(e.sender) && SESSION_RE.test(sid) ? sid : null; // 舊版遠端頁面只送對話 id
    if (!from || (!TERM_RE.test(id) && !legacy)) return { ok: false };
    if (!tabMerge.out(e.sender, legacy || id)) return { ok: false, merged: true }; // 已經被別的視窗的分頁列接走：不再開新視窗
    const now = Date.now();
    if (now - lastTabOut < 800) return { ok: false };
    lastTabOut = now;
    openTabOut(e.sender, id, placeAt(m), legacy);
    return { ok: true };
  });
  // 切換電腦選單的「在新視窗開啟」：開一個額外視窗（本機畫面空的、不寫回本機伺服器），立即切到那台電腦——與在原視窗切過去的畫面相同
  // （載入清單裡那台的網址本身，主視窗模式）。網址只認本機伺服器電腦清單裡的電腦；點的是這台自己（遠端畫面裡標「本機」那列）就只開本機的額外視窗
  ipcMain.handle('cc:peer-window', (e, m) => {
    if (!ctxOf(e.sender)) return { ok: false };
    const r = routePeerWindow(String((m && m.url) || ''), { isPeer, isSelf });
    if (!r) return { ok: false };
    if (!takePeerWinSlot()) return { ok: false };
    openPeerWindow(r);
    return { ok: true };
  });
  // 遠端畫面（配對頁、錯誤頁）上 preload 補的「回到這台電腦」鈕：只認遠端畫面送來的，本機畫面送的不理
  ipcMain.on('cc:peer-home', (e) => {
    const ctx = ctxOf(e.sender);
    if (alive(ctx) && remoteOwn.has(e.sender)) showHome(ctx);
  });
  ipcMain.on('cc:win-terms', (e, ids) => {
    const wc = e.sender, ctx = ctxOf(wc);
    if (!ctx) return;
    if (!termReports.has(wc)) wc.once('destroyed', () => termReports.delete(wc));
    termReports.set(wc, { who: wc, key: termKey(wc), extra: ctx.extra, ids: cleanIds(ids) });
  });
  ipcMain.handle('cc:foreign-terms', (e) => foreignTerms([...termReports.values()], e.sender, termKey(e.sender)));
}

const bootErrors = []; // 自檢：所有視窗的 console 錯誤
const bootMarks = process.env.CC_BOOT_TEST ? { whenReadyAt: null } : null; // 自檢（T-013 D9）：app.whenReady 的絕對時刻（Date.now()）
function watchBootErrors(wc) {
  if (!process.env.CC_BOOT_TEST) return;
  wc.on('console-message', (...args) => {
    let level, message;
    if (args.length >= 3) { level = args[1]; message = args[2]; } else { const d = args[0] || {}; level = d.level; message = d.message; }
    if ((level === 'error' || level === 'warning' || Number(level) >= 2) && message) bootErrors.push(String(message).slice(0, 300));
  });
  wc.on('render-process-gone', (e, d) => bootErrors.push('render-process-gone: ' + (d && d.reason)));
}

// App 圖示（CC-140，tools/app-icon.cjs 產生）：Windows 用 ico（視窗、工作列；原始碼版跑 electron.exe 時才不會是 Electron 的圖示），
// Linux 用 png；macOS 視窗不吃圖示，打包版用 .app 的 icns、原始碼版在 whenReady 設 Dock
const APP_ICON = path.join(here, 'icon', process.platform === 'win32' ? 'app.ico' : 'app.png');

// 開一個視窗（可重複呼叫）：extra＝分頁拖出來的額外視窗；query＝本機畫面網址的查詢字串；at＝{ x, y } 視窗左上角（螢幕座標）。
// 回傳 WinCtx；ctx.loaded＝本機畫面載入完成的 promise
function createWindow({ extra = false, query = '', at = null } = {}) {
  const { url, hasPty } = server;
  // CC_BOOT_SIZE=<寬>x<高>（自檢用，例 390x844）：指定視窗「內容」尺寸，截手機寬度的畫面；沒設＝原本的 1280x820 視窗
  const bootSize = process.env.CC_BOOT_TEST ? /^(\d+)x(\d+)$/.exec(process.env.CC_BOOT_SIZE || '') : null;
  const win = new BrowserWindow({
    width: bootSize ? Number(bootSize[1]) : 1280,
    height: bootSize ? Number(bootSize[2]) : 820,
    ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}),
    ...(bootSize ? { useContentSize: true } : {}),
    title: appTitle() + (hasPty ? '' : '（外部終端模式）'),
    backgroundColor: '#1a1b26',
    autoHideMenuBar: true,
    ...(isMac ? {} : { icon: APP_ICON }),
    // 不要系統標題列：macOS 的紅綠燈、Windows 的最小化／最大化／關閉疊在頂列 #top 上（留白、拖曳區、跟著頂列的高度與配色
    // 都在 preload.cjs＋style.css（門面，其餘樣式拆在 css/*.css）的 html.tb-inset）。Linux 照舊用系統標題列
    ...(TB_INSET ? { titleBarStyle: 'hidden' } : {}),
    ...(isMac ? { trafficLightPosition: { x: 18, y: 14 } } : {}),
    ...(process.platform === 'win32' ? { titleBarOverlay: { color: '#1f2335', symbolColor: '#c0caf5', height: 42 } } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(here, 'preload.cjs') },
  });
  const ctx = { win, extra, peerViews: new Map(), shown: null, loaded: null };
  ctx.watch = createPeerWatch({ probe: probePeer, onDown: (own) => dropPeer(ctx, own, PEER_DOWN(ctx.peerViews.get(own)?.label || new URL(own).hostname)) });
  wins.add(ctx);
  if (!extra && !mainCtx) mainCtx = ctx;
  lastCtx = ctx;
  // 本機畫面的標題在遠端畫面顯示時不蓋掉視窗標題（syncChrome 管）
  win.on('page-title-updated', (e) => { if (ctx.shown) e.preventDefault(); });
  win.on('resize', () => layoutPeers(ctx));
  // 視窗失焦再回來時，系統可能把焦點還給視窗本身的 webContents（＝藏在底下的本機畫面）：顯示遠端時改交給它
  win.on('focus', () => { lastCtx = ctx; if (ctx.shown) activeWc(ctx)?.focus(); });
  // 關最後一個視窗（#68）：有進行中的本機對話就先確認，取消＝視窗不關。結束 App 途中（before-quit 已確認）不再問
  win.on('close', (e) => {
    if (quitting || quitOk || ctx.closeOk || !server) return;
    if (wins.size > 1) { if (ctx.extra) closeExtra(ctx, e); return; } // 還有別的視窗：只處理額外視窗沒有對話紀錄的分頁
    if (asking) { e.preventDefault(); return; } // 對話框已經開著：不疊第二個
    const busy = busyToConfirm();
    if (!busy.length) return; // 沒有要問的：行為與以前完全相同（不碰這個事件）
    e.preventDefault();
    // macOS 關最後一個視窗 App 留在 Dock、claude 照跑（文案不說中斷），確認只放行這一次 close，之後 ⌘Q 還會再問；
    // 其他平台關最後一個視窗＝結束 App：確認後直接走結束流程（quitOk 讓 before-quit 與各視窗的 close 不再問）
    askQuit(busy, isMac ? 'close-last' : 'quit', win).then((ok) => {
      if (!ok || win.isDestroyed()) return;
      if (!isMac) { quitOk = true; app.quit(); return; }
      ctx.closeOk = true;
      win.close();
    });
  });
  // Windows 登出／關機：先問（攔下這次登出，系統會顯示「App 阻止登出」）；系統已決定結束（session-end）就一律放行，不讓 App 卡住
  if (process.platform === 'win32') {
    win.on('query-session-end', (e) => {
      if (quitting || quitOk || asking) return;
      const busy = busyToConfirm();
      if (!busy.length) return;
      e.preventDefault();
      askQuit(busy, 'quit', win).then((ok) => { if (ok) { quitOk = true; app.quit(); } });
    });
    win.on('session-end', () => { quitOk = true; });
  }
  win.on('closed', () => {
    ctx.watch.stop();
    for (const p of ctx.peerViews.values()) if (!p.view.webContents.isDestroyed()) p.view.webContents.close();
    ctx.peerViews.clear(); ctx.shown = null;
    wins.delete(ctx);
    if (mainCtx === ctx) mainCtx = null;
    if (lastCtx === ctx) lastCtx = null;
  });
  if (TB_INSET) {
    const sendFs = () => {
      if (!alive(ctx)) return;
      for (const wc of [win.webContents, ...[...ctx.peerViews.values()].map((p) => p.view.webContents)]) if (!wc.isDestroyed()) wc.send('cc:fullscreen', win.isFullScreen());
    };
    win.on('enter-full-screen', sendFs);
    win.on('leave-full-screen', sendFs);
  }
  // 自檢：錯誤監聽要在 loadURL 前掛上，才抓得到載入期錯誤
  watchBootErrors(win.webContents);
  // 自檢（T-013 D9）：DOM 一好就盯著側欄，第一筆對話出現的絕對時刻記到 window.__ccConvlistAt（給 CC_BOOT_PROBE 的 probe 讀）
  if (process.env.CC_BOOT_TEST) {
    const observer = `(() => {
      const at = () => performance.timeOrigin + performance.now();
      const hit = () => { if (window.__ccConvlistAt == null && document.querySelector('#convlist .conv')) { window.__ccConvlistAt = at(); return true; } return false; };
      if (hit()) return;
      const mo = new MutationObserver(() => { if (hit()) mo.disconnect(); });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    })()`;
    win.webContents.on('dom-ready', () => { win.webContents.executeJavaScript(observer, true).catch(() => {}); });
  }
  // Tailscale 的 Serve 啟用頁與下載頁交給系統瀏覽器（那裡才有使用者的登入狀態）；清單裡的電腦開在 App 內。其他連結的行為不變
  // 其餘不另開 App 子視窗（CC-33：md 預覽的 target=_blank 會開成 App 內新視窗）：http(s) 交系統瀏覽器，其他擋下；離開 App origin 的導覽也擋
  const isHttp = (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } };
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    const r = handleOpen(ctx, u, null);
    if (r.action !== 'allow') return r;
    if (isHttp(u)) setImmediate(() => openExternal(u));
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, legacyUrl) => {
    const u = e.url || legacyUrl;
    let same = false;
    try { same = new URL(u).origin === new URL(url).origin; } catch { /* */ }
    if (!same) { e.preventDefault(); if (isHttp(u)) openExternal(u); }
  });
  ctx.loaded = (async () => {
    // CC_BOOT_TOUCH=1（自檢用）：用 DevTools 協定模擬觸控裝置（pointer: coarse、觸控事件），截手機的特殊鍵列與驗觸控捲動；沒設＝不掛 debugger
    const bootTouch = !!(process.env.CC_BOOT_TEST && process.env.CC_BOOT_TOUCH);
    // CC_BOOT_REDUCED_MOTION=1（自檢用）：模擬系統的「減少動態效果」（prefers-reduced-motion: reduce），量 motion tokens 歸零（docs/AI/motion.md）
    const bootReduce = !!(process.env.CC_BOOT_TEST && process.env.CC_BOOT_REDUCED_MOTION);
    if (bootTouch || bootReduce) {
      try {
        // debugger 要等有頁面才掛得上：先載一張空白頁（帶 CSP，免得 Electron 的安全警告被算成自檢錯誤）掛好，再載入工作台，matchMedia 一開始就是模擬的狀態
        await win.loadURL('data:text/html,' + encodeURIComponent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'));
        win.webContents.debugger.attach('1.3');
        if (bootTouch) {
          await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
          await win.webContents.debugger.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
        }
        if (bootReduce) await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      } catch (e) { bootErrors.push('emulation failed: ' + e.message); }
    }
    await win.loadURL(url + query);
  })();
  return ctx;
}

// 自檢 CC_BOOT_TABOUT：用合成的 DragEvent 走前端真正的拖出路徑（tabs.js 的 document drop → ccWin.tabOut → cc:tab-out），
// 量「多一個視窗、原視窗少一個分頁、同一個終端（PTY id 與假 claude 的 pid 不變）」，以及兩個視窗各自的分頁／版面、Ctrl+R、關視窗、遠端畫面拖出
async function bootTabOut(ctx, dir) {
  const fs = await import('node:fs/promises');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (wc, code) => wc.executeJavaScript(code, true);
  const local = ctx.win.webContents;
  const got = {};
  // 一頁的分頁狀態：終端 id、對話 id、緩衝區裡的假 claude pid、共用尺寸、這個視窗的 sessionStorage
  const state = (wc) => js(wc, `(() => { const T = window.cc.T; const txt = (t) => { const b = t.term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\\n'; return s; };
    return { tabs: T.tabs.map((t) => ({ id: t.id, sid: t.sessionId, alive: t.alive, pids: [...new Set([...txt(t).matchAll(/FAKE-CLAUDE pid=(\\d+)/g)].map((x) => x[1]))], owner: t.share ? t.share.owner : null })),
      href: location.href, ss: { winTabs: sessionStorage.getItem('cc2.winTabs'), tabsOut: sessionStorage.getItem('cc2.tabsOut'), winLayout: sessionStorage.getItem('cc2.winLayout') } }; })()`);
  // 伺服器上的終端（另開一條 WS 拿 hello，不 attach）與存著的 app state
  const srvOf = (wc) => js(wc, `(async () => { const tok = document.querySelector('meta[name="cc-token"]').content; const { wsUrl } = await import('/js/wsurl.js');
    const terms = await new Promise((res) => { const w = new WebSocket(wsUrl(location, tok)); w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'hello') { w.close(); res(m.terms.map((t) => ({ id: t.id, sid: t.sessionId, alive: t.alive }))); } }; });
    const st = await (await fetch('/api/settings', { headers: { 'x-cc-token': tok } })).json(); return { terms, openTabs: st.state.openTabs || [], layout: st.state.layout || null }; })()`);
  // 合成拖曳：在第 i 個分頁 dragstart，再在 target（選擇器）的中央 drop；回傳有沒有被接手
  const drag = (wc, i, target) => js(wc, `(() => { const el = document.querySelectorAll('#tabs .tab')[${i}]; const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const r = document.querySelector(${JSON.stringify(target)}).getBoundingClientRect(); const x = Math.round(r.left + Math.min(60, r.width / 2)), y = Math.round(r.top + r.height / 2);
    const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y, screenX: window.screenX + x, screenY: window.screenY + y });
    document.elementFromPoint(x, y).dispatchEvent(ev); return ev.defaultPrevented; })()`);
  const extras = () => [...wins].filter((c) => c.extra);
  const start = (wc, code) => js(wc, `import('/js/tabs.js').then(async (m) => { ${code} })`);

  // 1. 主視窗開兩個新對話（A、B）
  await start(local, "await m.startConversation({ cwd: 'home' }); await m.startConversation({ cwd: 'home' });");
  await wait(2500);
  // 只有一個視窗時版面照舊存伺服器
  await start(local, "const s = await import('/js/store.js'); await s.saveLayout({ w: { tab: 210 } });");
  await wait(1200);
  const before = await state(local), srv0 = await srvOf(local);
  const A = before.tabs[0];
  got.before = { tabs: before.tabs.length, A, terms: srv0.terms.length, openTabs: srv0.openTabs.length, layout: srv0.layout, windows: wins.size, ss: before.ss };
  // 2. 放在分頁列裡（空白處）：什麼都不做
  await drag(local, 0, '#tabs .newtab'); await wait(1200);
  got.dropInBar = { windows: wins.size, tabs: (await state(local)).tabs.length };
  // 3. 拖到終端上放開 → 新視窗
  got.dropOnTerms = await drag(local, 0, '#terms');
  await wait(3500);
  const x1 = extras()[0];
  const main1 = await state(local), ext1 = x1 ? await state(x1.win.webContents) : null, srv1 = await srvOf(local);
  got.after = { windows: wins.size, extraWindows: extras().length, mainTabs: main1.tabs.map((t) => t.id), extraTabs: ext1 && ext1.tabs, extraHref: ext1 && ext1.href,
    sameTerm: !!ext1 && ext1.tabs.length === 1 && ext1.tabs[0].id === A.id && ext1.tabs[0].sid === A.sid, pidsSame: !!ext1 && JSON.stringify(ext1.tabs[0].pids) === JSON.stringify(A.pids) && A.pids.length === 1,
    serverTerms: srv1.terms, openTabs: srv1.openTabs, mainHidden: main1.ss.tabsOut };
  if (!x1) { await fs.writeFile(path.join(dir, 'tabout.json'), JSON.stringify(got, null, 1)); return; }
  const xw = x1.win.webContents;
  // 4. 版面各自：額外視窗收起側欄只存在它自己（sessionStorage），伺服器的 layout 不變
  await start(xw, "const s = await import('/js/store.js'); s.saveLayout({ side: false });");
  await wait(500);
  const srv2 = await srvOf(local);
  got.layout = { serverBefore: srv1.layout, serverAfter: srv2.layout, extraSS: (await state(xw)).ss.winLayout };
  // 5. 額外視窗自己再開一個新對話（C）：只在額外視窗，伺服器的 openTabs 不變
  await start(xw, "await m.startConversation({ cwd: 'home' });");
  await wait(2500);
  const ext2 = await state(xw), srv3 = await srvOf(local);
  const C = ext2.tabs.find((t) => t.id !== A.id);
  got.extraNew = { extraTabs: ext2.tabs.map((t) => t.id), openTabs: srv3.openTabs, mainTabs: (await state(local)).tabs.map((t) => t.id) };
  // 6. 選單「重新載入」只作用在有焦點的視窗；Ctrl+R 後各自還原自己的分頁（主視窗不會接走 A、C）
  const reloadItem = Menu.getApplicationMenu().items.flatMap((it) => it.submenu ? it.submenu.items : []).find((it) => it.label === '重新載入');
  await js(local, 'window.__mark = 1'); await js(xw, 'window.__mark = 1');
  if (isMac) app.focus({ steal: true });
  x1.win.focus(); lastCtx = x1; await wait(300);
  reloadItem.click();
  await wait(3500);
  got.menuReloadExtra = { mainKept: await js(local, 'window.__mark === 1'), extraReloaded: await js(xw, 'window.__mark !== 1'), extraTabs: (await state(xw)).tabs.map((t) => t.id), extraHref: xw.getURL() };
  ctx.win.focus(); lastCtx = ctx; await wait(300);
  reloadItem.click();
  await wait(3500);
  const main3 = await state(local);
  got.menuReloadMain = { extraKept: await js(xw, 'window.__mark !== 1'), mainTabs: main3.tabs.map((t) => t.id), hasA: main3.tabs.some((t) => t.id === A.id), hasC: !!C && main3.tabs.some((t) => t.id === C.id) };
  // 7. 同一個對話兩個視窗都開：主視窗從側欄的路徑再開 A → 接回同一個終端；尺寸跟著最近操作（claim）的那個
  await start(local, `await m.openConversation({ id: ${JSON.stringify(A.sid)} });`);
  await wait(1500);
  const owners = async () => ({ main: (await state(local)).tabs.find((t) => t.id === A.id)?.owner, extra: (await state(xw)).tabs.find((t) => t.id === A.id)?.owner });
  await js(local, `import('/js/api.js').then((a) => a.wsSend({ t: 'claim', id: ${JSON.stringify(A.id)} }))`); await wait(600);
  const o1 = await owners();
  await js(xw, `import('/js/api.js').then((a) => a.wsSend({ t: 'claim', id: ${JSON.stringify(A.id)} }))`); await wait(600);
  got.bothOpen = { mainHasA: (await state(local)).tabs.some((t) => t.id === A.id), mainHiddenNow: (await state(local)).ss.tabsOut, afterMainClaim: o1, afterExtraClaim: await owners() };
  local.reload(); await wait(3500); // 兩邊都開著時主視窗 Ctrl+R：自己開著的照接回（不被「額外視窗開著」擋掉）
  got.bothOpen.mainReloadKeepsA = (await state(local)).tabs.some((t) => t.id === A.id);
  // 8. 遠端畫面拖出（把本機工作台當成另一台電腦）：新視窗切到同一台、開著該對話；原視窗仍在遠端畫面、少了這個分頁；
  //    「那台電腦」的本機畫面分頁與存著的 openTabs 都不變；之後主視窗切回本機，新視窗的畫面不受影響
  const own = new URL(server.url).origin;
  showPeer(ctx, own, server.url);
  await wait(3500);
  const pv = ctx.peerViews.get(own)?.view.webContents;
  if (pv) {
    const peer0 = await state(pv), local0 = await state(local), srvP0 = await srvOf(local);
    const i = peer0.tabs.findIndex((t) => t.id === before.tabs[1].id);
    got.peerDrop = await drag(pv, i, '#terms');
    await wait(4000);
    const x2 = extras().find((c) => c !== x1);
    const p2 = x2 && x2.peerViews.get(own)?.view.webContents;
    const peer1 = await state(pv), local1 = await state(local), srvP1 = await srvOf(local);
    got.peer = { windows: wins.size, newShown: x2 && x2.shown === own, newPeerHref: p2 && p2.getURL(), newPeerTabs: p2 ? (await state(p2)).tabs.map((t) => t.id) : null, moved: before.tabs[1].id,
      origShown: ctx.shown === own, origPeerTabsBefore: peer0.tabs.map((t) => t.id), origPeerTabsAfter: peer1.tabs.map((t) => t.id),
      localTabsBefore: local0.tabs.map((t) => t.id), localTabsAfter: local1.tabs.map((t) => t.id), openTabsBefore: srvP0.openTabs, openTabsAfter: srvP1.openTabs };
    if (x2) {
      const snap = () => ({ shown: x2.shown, title: x2.win.getTitle(), visible: x2.peerViews.get(own)?.view.getVisible(), url: p2.getURL() });
      const s0 = snap(); showHome(ctx); await wait(500); const s1 = snap(); showPeer(ctx, own, server.url); await wait(500); const s2 = snap(); showHome(ctx); await wait(300);
      got.switchIndependent = { before: s0, afterHome: s1, afterPeer: s2, mainShown: ctx.shown };
      x2.win.close(); await wait(500);
    }
  }
  // 9. 關掉額外視窗：主視窗不變、claude 仍在跑；從側欄的路徑再開 C 接回同一個終端
  const mainBeforeClose = (await state(local)).tabs.map((t) => t.id);
  x1.win.close();
  await wait(1500);
  const srv9 = await srvOf(local), main8 = await state(local);
  await start(local, `await m.openConversation({ id: ${JSON.stringify(C ? C.sid : '')} });`);
  await wait(1500);
  const main9 = await state(local);
  got.closeExtra = { windows: wins.size, mainBefore: mainBeforeClose, mainAfterClose: main8.tabs.map((t) => t.id), serverTerms: srv9.terms, reopenC: !!C && main9.tabs.some((t) => t.id === C.id), cPids: C && main9.tabs.find((t) => t.id === C.id)?.pids, cPidsBefore: C && C.pids };
  // 10. 拖回去合併：主視窗再拖出一個（M）成新視窗，再從新視窗把 M 拖回主視窗分頁列的最前面。
  //     來源的 dragend 用合成事件（dropEffect 'none'、座標在視窗外）＝跨視窗 dropEffect 不可靠時的最壞情況：仍不可以再開新視窗
  const main10 = await state(local);
  const M = main10.tabs.find((t) => t.alive && t.sid);
  if (M) {
    const winsBefore = wins.size;
    await drag(local, main10.tabs.indexOf(M), '#terms');
    await wait(3500);
    const x3 = extras().at(-1);
    const xw3 = x3 && x3.win.webContents;
    const out3 = xw3 ? await state(xw3) : null;
    got.merge = { outWindows: wins.size, outTabs: out3 && out3.tabs.map((t) => t.id), mainAfterOut: (await state(local)).tabs.map((t) => t.id) };
    if (xw3) {
      await js(xw3, `(() => { const el = document.querySelectorAll('#tabs .tab')[0]; window.__dt = new DataTransfer();
        el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.__dt })); return 1; })()`);
      await wait(400);
      got.merge.dropAccepted = await js(local, `(() => { const el = document.querySelectorAll('#tabs .tab')[0]; const r = el.getBoundingClientRect(); const x = Math.round(r.left + 4), y = Math.round(r.top + r.height / 2);
        const dt = new DataTransfer(); const ov = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }); el.dispatchEvent(ov);
        const marked = el.classList.contains('drop-before');
        const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }); el.dispatchEvent(ev);
        return { over: ov.defaultPrevented, marked, drop: ev.defaultPrevented }; })()`);
      await js(xw3, `(() => { const el = document.querySelectorAll('#tabs .tab')[0] || document.body;
        el.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: window.__dt, clientX: -50, clientY: -50, screenX: -5000, screenY: -5000 })); return 1; })()`).catch(() => 0);
      await wait(3500);
      const main11 = await state(local);
      const m0 = main11.tabs[0];
      got.merge.after = { windows: wins.size, winsBefore, extraClosed: !wins.has(x3), mainTabs: main11.tabs.map((t) => t.id), first: m0 && m0.id, moved: M.id,
        sameTerm: !!m0 && m0.id === M.id && m0.sid === M.sid, pidsSame: !!m0 && JSON.stringify(m0.pids) === JSON.stringify(M.pids), mainHidden: main11.ss.tabsOut, serverTerms: (await srvOf(local)).terms };
    }
  }
  // 12. #135：搬家只 attach、不 start。Terminal 分頁（沒有對話 id）拖出再拖回、已結束的分頁拖出、要接的終端已不存在——
  //     三種情況伺服器上的終端集合都不能多（不 spawn 任何東西），搬過去的是同一個終端（shell 的 pid 不變）
  {
    const bufOf = (wc, id) => js(wc, `(() => { const t = window.cc.T.tabs.find((x) => x.id === ${JSON.stringify(id)}); if (!t) return null; const b = t.term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\\n'; return s; })()`);
    const shellPid = async (wc, id) => { const m = /SHELLPID=(\d+)/.exec((await bufOf(wc, id)) || ''); return m ? m[1] : null; };
    const ids = async () => (await srvOf(local)).terms.map((t) => t.id).sort();
    const r = got.attach = {};
    await start(local, "await m.openTerminal('home');"); await wait(2000);
    const S0 = (await state(local)).tabs.at(-1);
    await js(local, `import('/js/tabs.js').then((m) => m.feed(m.T.tabs.find((t) => t.id === ${JSON.stringify(S0.id)}), 'echo SHELLPID=$$\\r'))`); await wait(1200);
    const pid0 = await shellPid(local, S0.id), ids0 = await ids();
    const n0 = wins.size;
    await drag(local, (await state(local)).tabs.findIndex((t) => t.id === S0.id), '#terms'); await wait(3500);
    const xs = extras().at(-1), xsw = xs && xs.win.webContents;
    r.shellOut = { newWindow: wins.size === n0 + 1, extraTabs: xsw ? (await state(xsw)).tabs.map((t) => t.id) : null, sameId: !!xsw && (await state(xsw)).tabs[0]?.id === S0.id,
      pidSame: !!xsw && pid0 !== null && (await shellPid(xsw, S0.id)) === pid0, mainHasIt: (await state(local)).tabs.some((t) => t.id === S0.id), noSpawn: JSON.stringify(await ids()) === JSON.stringify(ids0), href: xsw && xsw.getURL() };
    if (xsw) { // 拖回主視窗
      await js(xsw, `(() => { const el = document.querySelectorAll('#tabs .tab')[0]; window.__dt = new DataTransfer(); el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.__dt })); return 1; })()`);
      await wait(400);
      await js(local, `(() => { const el = document.querySelectorAll('#tabs .tab')[0]; const r = el.getBoundingClientRect(); const x = Math.round(r.left + 4), y = Math.round(r.top + r.height / 2); const dt = new DataTransfer();
        el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })); el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })); return 1; })()`);
      await js(xsw, `(() => { (document.querySelectorAll('#tabs .tab')[0] || document.body).dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: window.__dt, clientX: -50, clientY: -50, screenX: -5000, screenY: -5000 })); return 1; })()`).catch(() => 0);
      await wait(3500);
      const mb = await state(local);
      r.shellBack = { extraClosed: !wins.has(xs), first: mb.tabs[0]?.id === S0.id, pidSame: (await shellPid(local, S0.id)) === pid0, noSpawn: JSON.stringify(await ids()) === JSON.stringify(ids0) };
    }
    // 關掉放著 Terminal 分頁（還在執行）的額外視窗：先問（假的 quitAsk）；取消＝視窗與 shell 都留著，確認＝shell 結束、視窗關掉
    await start(local, "await m.openTerminal('home');"); await wait(2000);
    const S1 = (await state(local)).tabs.at(-1);
    await drag(local, (await state(local)).tabs.findIndex((t) => t.id === S1.id), '#terms'); await wait(3500);
    const xc = extras().at(-1), asks = [];
    if (xc) {
      quitAsk = (parent, opts) => { asks.push({ message: opts.message, detail: opts.detail }); return Promise.resolve({ response: asks.length === 1 ? 1 : 0 }); };
      xc.win.close(); await wait(800);
      const cancelled = { windowOpen: wins.has(xc), alive: (await srvOf(local)).terms.find((t) => t.id === S1.id)?.alive };
      xc.win.close(); await wait(1500);
      quitAsk = realQuitAsk;
      r.closeExtra = { asks, cancelled, confirmed: { windowClosed: !wins.has(xc), termGone: !(await srvOf(local)).terms.some((t) => t.id === S1.id) } };
    }
    // 已結束的分頁：shell 結束後拖出，新視窗重播原本的輸出與結束訊息、不重新啟動
    await js(local, `import('/js/tabs.js').then((m) => m.feed(m.T.tabs.find((t) => t.id === ${JSON.stringify(S0.id)}), 'exit\\r'))`); await wait(1500);
    const ids1 = await ids(), n1 = wins.size;
    await drag(local, (await state(local)).tabs.findIndex((t) => t.id === S0.id), '#terms'); await wait(3500);
    const xd = extras().at(-1), xdw = xd && xd.win.webContents;
    const dt = xdw ? (await state(xdw)).tabs[0] : null, dbuf = xdw ? (await bufOf(xdw, S0.id)) || '' : '';
    r.deadOut = { newWindow: wins.size === n1 + 1, sameId: dt?.id === S0.id, alive: dt?.alive, replayed: dbuf.includes('SHELLPID=' + pid0), exitNotice: dbuf.includes('Terminal 已結束'), noSpawn: JSON.stringify(await ids()) === JSON.stringify(ids1) };
    if (xd) { xd.win.close(); await wait(500); }
    // 要接的終端已不存在（拖出途中被關掉）：新視窗收到 gone，不開任何分頁、不 spawn
    const ids2 = await ids(), n2 = wins.size;
    r.goneReply = await js(local, `window.ccWin.tabOut({ id: '00000000-0000-4000-8000-000000000000', x: 200, y: 200 })`);
    await wait(3500);
    const xg = extras().at(-1), xgw = xg && wins.size === n2 + 1 ? xg.win.webContents : null;
    r.gone = { newWindow: wins.size === n2 + 1, extraTabs: xgw ? (await state(xgw)).tabs.length : null, noSpawn: JSON.stringify(await ids()) === JSON.stringify(ids2), badIdRejected: await js(local, `window.ccWin.tabOut({ id: 'not-a-term', x: 1, y: 1 }).then((r) => !r.ok)`) };
    if (xgw) { xg.win.close(); await wait(500); }
  }
  // 11. 觸控裝置不提供拖出（手機版面另用 CC_BOOT_SIZE 量）
  got.gate = await js(local, "import('/js/winmode.js').then((m) => { const a = m.canTabOut(); document.body.classList.add('touch'); const b = m.canTabOut(); document.body.classList.remove('touch'); return { desktop: a, touch: b }; })");
  await fs.writeFile(path.join(dir, 'tabout.json'), JSON.stringify(got, null, 1));
}

// 自檢 CC_BOOT_QUIT（#68）：開一個一直在吐字的假 claude（進行中），把原生對話框換成假的 quitAsk，走真的 before-quit／視窗 close。
// skip：只確認有進行中的對話，之後照常走自檢結尾的 app.quit()——自檢不跳（假對話框被叫到就寫 quit-asked.json）。
// 1：取消 ⌘Q、對話框開著時再按 ⌘Q、macOS 關最後一個視窗（取消／確認）、之後再 ⌘Q 會再問、relaunch 鎖、「不再提醒」的設定，
// 最後真的「仍要關閉＋不再提醒」結束 App（結束後到 CC_HOME 的 v2-settings.json 看 confirmQuitBusy）
async function bootQuit(ctx, dir) {
  const fs = await import('node:fs/promises');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const got = { platform: process.platform, steps: [] };
  const asks = [];
  let reply = { response: 1 }; // 預設取消
  const ask = (parent, opts) => { asks.push({ message: opts.message, detail: opts.detail, buttons: opts.buttons, checkbox: opts.checkboxLabel, parent: !!parent }); return typeof reply === 'function' ? reply() : Promise.resolve(reply); };
  const snap = async (name) => {
    got.steps.push({ name, asks: asks.length, lastAsk: asks.at(-1) || null, wins: wins.size, busy: server.busyTerms().map((t) => t.id), asking, quitting, quitOk });
  };
  await ctx.win.webContents.executeJavaScript("import('/js/tabs.js').then((m) => m.startConversation({ cwd: 'home' })).then(() => 1)", true);
  await wait(2500);
  got.busyBefore = server.busyTerms().map((t) => ({ id: t.id, sessionId: t.sessionId, title: t.title }));
  got.decideWithBootSkip = busyToConfirm().length; // CC_BOOT_TEST 下＝0
  if (process.env.CC_BOOT_QUIT === 'skip') {
    const { writeFileSync } = await import('node:fs');
    quitAsk = (parent, opts) => { writeFileSync(path.join(dir, 'quit-asked.json'), JSON.stringify(opts)); return Promise.resolve({ response: 0 }); };
    await fs.writeFile(path.join(dir, 'quit.json'), JSON.stringify(got, null, 1));
    return;
  }
  quitAsk = ask; quitBootSkip = false;
  got.decide = busyToConfirm().length;
  // 1. ⌘Q → 取消：App 不結束、終端照舊
  app.quit(); await wait(1500); await snap('quit-cancel');
  // 2. 對話框開著時再按兩次 ⌘Q：只問一次
  let release; reply = () => new Promise((r) => { release = () => r({ response: 1 }); });
  app.quit(); await wait(800); app.quit(); app.quit(); await wait(800); await snap('quit-twice-while-open'); release(); await wait(500); reply = { response: 1 };
  // 3. relaunch 鎖：pid 活著不問、pid 死了照問
  const lock = RELAUNCH_LOCK;
  await fs.mkdir(path.dirname(lock), { recursive: true });
  await fs.writeFile(lock, String(process.pid)); got.lockAliveDecide = busyToConfirm().length;
  await fs.writeFile(lock, '999999'); got.lockDeadDecide = busyToConfirm().length;
  await fs.rm(lock, { force: true });
  // 4. 「不再提醒」的設定關掉就不問，打開又問
  await settings.update((d) => { d.confirmQuitBusy = false; }); got.settingOffDecide = busyToConfirm().length;
  await settings.update((d) => { d.confirmQuitBusy = true; }); got.settingOnDecide = busyToConfirm().length;
  // 5. 關最後一個視窗 → 取消：視窗還在
  ctx.win.close(); await wait(1500); await snap('close-last-cancel'); got.winAliveAfterCancel = !ctx.win.isDestroyed();
  if (isMac) {
    // 6. macOS 關最後一個視窗 → 確認：視窗關掉、App 與 claude 還在
    reply = { response: 0 };
    ctx.win.close(); await wait(1500); await snap('close-last-ok'); got.winDestroyed = ctx.win.isDestroyed();
    // 7. 之後 ⌘Q 會再問一次（取消）
    reply = { response: 1 };
    app.quit(); await wait(1500); await snap('quit-after-close-last');
  }
  // 8. 「仍要關閉」＋勾「不再提醒」：存設定後照原本流程結束 App
  await fs.writeFile(path.join(dir, 'quit.json'), JSON.stringify(got, null, 1));
  reply = { response: 0, checkboxChecked: true };
  app.quit();
  await wait(20000); // 等 App 結束（照理不會醒來）
}

// 自檢（CC_BOOT_TEST）：在主視窗跑 boot-probe、截圖、腳本，最後結束 App
async function runBootTest(ctx) {
  const { win } = ctx;
  const { url, hasPty } = server;
  const fs = await import('node:fs/promises');
  // CC_BOOT_PROBE=<js 檔>（T-013）：改跑這支 probe（預設匯出一段在畫面裡執行的程式碼字串）；沒設＝照舊跑 v2/test/boot-probe.js
  const probeJs = process.env.CC_BOOT_PROBE
    ? (await import((await import('node:url')).pathToFileURL(path.resolve(process.env.CC_BOOT_PROBE)).href)).default
    : (await import('../v2/test/boot-probe.js')).default;
  const resultFile = process.env.CC_BOOT_RESULT || path.join(here, '..', 'electron-boot-ok.txt');
  setTimeout(async () => {
    let probe = {};
    try {
      probe = await win.webContents.executeJavaScript(probeJs, true);
    } catch (e) { bootErrors.push('probe failed: ' + e.message); }
    if (probe && probe.fatal) { console.error('[boot] ' + probe.fatal); bootErrors.push(probe.fatal); }
    // CC_BOOT_RESULT=<檔案路徑>：自檢結果改寫到這裡（同一個工作樹同時跑兩個自檢時用）；沒設＝repo 根目錄的 electron-boot-ok.txt
    // 有 CC_BOOT_PROBE 時多一行 boot=（whenReadyAt 與 server 的 bootTimings），沒設時結果檔的內容照舊
    const bootLine = process.env.CC_BOOT_PROBE ? `boot=${JSON.stringify({ whenReadyAt: bootMarks.whenReadyAt, bootTimings: server.bootTimings || null })}\n` : '';
    await fs.writeFile(resultFile, `url=${url} pty=${hasPty}\nerrors=${bootErrors.length}\n${bootErrors.map((x) => '  ! ' + x).join('\n')}\nprobe=${JSON.stringify(probe)}\n${bootLine}`);
    if (process.env.CC_BOOT_SHOT) {
      const dir = process.env.CC_BOOT_SHOT;
      // CC_BOOT_SHOT_JPEG=<品質 1～100>：改存低解析度 <name>.jpg（再加 CC_BOOT_SHOT_WIDTH=<寬> 先縮到那個寬度）；沒設＝原尺寸 <name>.png
      const shot = async (name, js) => {
        if (js) { await win.webContents.executeJavaScript(js, true); await new Promise((r) => setTimeout(r, 900)); }
        const o = shotOptions(process.env);
        let img = await win.webContents.capturePage();
        if (o.ext === 'jpg') {
          if (o.width && img.getSize().width > o.width) img = img.resize({ width: o.width });
          await fs.writeFile(path.join(dir, name + '.jpg'), img.toJPEG(o.quality));
        } else await fs.writeFile(path.join(dir, name + '.png'), img.toPNG());
      };
      await shot('main');
      await shot('palette', "window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true}))");
      await shot('kb', "window.cc.closeAllLayers(); document.querySelector('#kb-btn').click()");
      // T-042：先點 #req-btn，再在 .menu 內找 label 部分（扣掉 .msub、.mdot 子元素、trim）等於「快速簡報」的列點下；找不到就丟錯（不靜默略過）
      await shot('vibe', "(async () => { window.cc.closeAllLayers(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('#req-btn').click(); await new Promise((r) => setTimeout(r, 300)); const row = [...document.querySelectorAll('.menu button')].find((b) => { const c = b.cloneNode(true); c.querySelectorAll('.msub, .mdot').forEach((e) => e.remove()); return c.textContent.trim() === '快速簡報'; }); if (!row) throw new Error('找不到快速簡報項'); row.click(); await new Promise((r) => setTimeout(r, 1500)); })()");
      await shot('issues', "window.cc.closeAllLayers(); document.querySelector('#convlist .grp-h .ibadges')?.click()");
      // CC_BOOT_SHOT_PLUGIN=<插件名稱，例：遠端存取>：多截一張「設定 → 插件」裡那張卡片（預設不截）
      const pname = process.env.CC_BOOT_SHOT_PLUGIN;
      if (pname) {
        await win.webContents.executeJavaScript("window.cc.closeAllLayers(); document.querySelector('#settings-btn').click(); setTimeout(() => [...document.querySelectorAll('.set-nav button')].find((b) => b.textContent === '插件')?.click(), 200)", true);
        await new Promise((r) => setTimeout(r, 7000)); // 等 claude plugin list 回來
        // CC_BOOT_SHOT_PLUGIN_SCROLL=<卡片內的 CSS 選擇器>：改捲到卡片裡的那個區塊（卡片比視窗高時用；預設捲到卡片中央）
        const pscroll = process.env.CC_BOOT_SHOT_PLUGIN_SCROLL || '';
        await shot('plugin-card', `(() => { const el = [...document.querySelectorAll('.set-body .plug')].find((el) => el.querySelector('.ph b')?.textContent === ${JSON.stringify(pname)}); ((${JSON.stringify(pscroll)} && el?.querySelector(${JSON.stringify(pscroll)})) || el)?.scrollIntoView({ block: 'center' }); })()`);
        // CC_BOOT_SHOT_PLUGIN_CLICK=<卡片內的 CSS 選擇器>：點下去再截一張（例：遠端存取的「配對新裝置」）
        const psel = process.env.CC_BOOT_SHOT_PLUGIN_CLICK;
        // CC_BOOT_SHOT_PLUGIN_AFTER=<毫秒>：點完再等這麼久、捲回那張卡片多截一張（例：點開關後等設定頁重畫）
        const pafter = Number(process.env.CC_BOOT_SHOT_PLUGIN_AFTER) || 0;
        const pafterShot = async () => { await new Promise((r) => setTimeout(r, pafter)); await shot('plugin-card-after', `[...document.querySelectorAll('.set-body .plug')].find((el) => el.querySelector('.ph b')?.textContent === ${JSON.stringify(pname)})?.scrollIntoView({ block: 'center' })`); };
        if (psel) await shot('plugin-card-click', `(() => { const el = [...document.querySelectorAll('.set-body .plug')].find((el) => el.querySelector('.ph b')?.textContent === ${JSON.stringify(pname)}); const t = el?.querySelector(${JSON.stringify(psel)}); t?.click(); setTimeout(() => (el?.querySelector('.pair') || t)?.scrollIntoView({ block: 'center' }), 500); })()`);
        if (psel && pafter) await pafterShot();
      }
      // CC_BOOT_SHOT_SCRIPT=<json 檔>：照腳本多截幾張（預設不截）。格式 [{ name, keep, steps: [{ click: 選擇器 } | { js: 程式 } | { tap: 選擇器 } | { swipe: 選擇器, dx, dy } | { mouse: 選擇器 } | { wheel: 選擇器, dy } | { wait: 毫秒 }] }]
      // 每張先關掉所有圖層（keep:true 不關）→ 依序跑 steps → 截圖（同上面的 shot()：副檔名依 CC_BOOT_SHOT_JPEG 開關決定 .jpg／.png）；js 步驟的回傳值寫進 <name>.json（量版面用）
      if (process.env.CC_BOOT_SHOT_SCRIPT) {
        const run = (js) => win.webContents.executeJavaScript(js, true);
        // 腳本讀不到、寫不出圖都不可以卡住：一定要走到下面的 app.quit()
        let script = [];
        try { script = JSON.parse(await fs.readFile(process.env.CC_BOOT_SHOT_SCRIPT, 'utf8')); } catch (e) { console.error('[boot] CC_BOOT_SHOT_SCRIPT 讀取失敗：' + e.message); }
        for (const it of script) {
          const got = [];
          try {
            if (!it.keep) await run("window.cc.closeAllLayers(); document.body.classList.remove('m-side', 'm-insp')");
            for (const st of it.steps || []) {
              if (st.click) await run(`document.querySelector(${JSON.stringify(st.click)}).click()`);
              else if (st.js) got.push(await run(st.js));
              // { tap: 選擇器, hold: 毫秒 }／{ swipe: 選擇器, dx, dy, hold, after }：在元素中央送真的觸控（按住 hold 再放開／分 8 步滑動 dx,dy，有 hold 就先按住那麼久再滑、有 after 就滑到終點後再按住那麼久才放），要 CC_BOOT_TOUCH=1
              else if (st.tap || st.swipe) {
                const pt = await run(`(() => { const el = document.querySelector(${JSON.stringify(st.tap || st.swipe)}); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
                const touch = (type, x, y) => win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
                await touch('touchStart', pt.x, pt.y);
                if (st.swipe && st.hold) await new Promise((r) => setTimeout(r, st.hold)); // 先按住不動再滑（長按後拖曳）
                if (st.swipe) {
                  for (let i = 1; i <= 8; i++) { await new Promise((r) => setTimeout(r, 16)); await touch('touchMove', Math.round(pt.x + (st.dx || 0) * i / 8), Math.round(pt.y + (st.dy || 0) * i / 8)); }
                  if (st.after) await new Promise((r) => setTimeout(r, st.after)); // 滑到終點後按住不放這麼久（拖到邊緣等自動捲動）
                } else { await new Promise((r) => setTimeout(r, st.hold || 40)); if (st.during) got.push(await run(st.during)); } // { tap, hold, during: js }：按住時量一次再放開
                await touch('touchEnd');
              }
              // { mouse: 選擇器 }：在元素中央送真的滑鼠左鍵按下／放開（會有 mousedown、焦點轉移，click 步驟的 el.click() 沒有）；
              // { wheel: 選擇器, dy }：在元素中央送真的滾輪（dy 負＝往上捲）
              else if (st.mouse || st.wheel) {
                const pt = await run(`(() => { const r = document.querySelector(${JSON.stringify(st.mouse || st.wheel)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
                { const zf = win.webContents.getZoomFactor(); if (zf !== 1) { pt.x = Math.round(pt.x * zf); pt.y = Math.round(pt.y * zf); } } // 頁面有縮放（視窗縮放係數≠1）時，CSS 座標要換成送進去的 DIP 座標
                if (st.wheel) win.webContents.sendInputEvent({ type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: 0, deltaY: -(st.dy || 0), wheelTicksY: -(st.dy || 0) / 120, canScroll: true }); // 沒帶 wheelTicksY 時 DOM 的 wheelDeltaY 是 0，xterm 6 會當成沒捲
                else for (const type of ['mouseDown', 'mouseUp']) {
                  win.webContents.sendInputEvent({ type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
                  await new Promise((r) => setTimeout(r, type === 'mouseDown' && st.during ? (st.hold || 250) : 40));
                  if (type === 'mouseDown' && st.during) got.push(await run(st.during)); // { mouse, during: js, hold }：按住 hold 毫秒時量一次（:active 這類只在按住時成立的狀態），再放開
                }
              }
              await new Promise((r) => setTimeout(r, st.wait ?? 350));
            }
            await shot(it.name);
          } catch (e) { got.push({ error: e.message }); }
          if (got.length) await fs.writeFile(path.join(dir, it.name + '.json'), JSON.stringify(got, null, 1)).catch(() => {});
        }
      }
      // CC_BOOT_PEER=1：把本機工作台當成「另一台電腦」切過去（同一個視窗的遠端畫面），截 peer.png、量 peer.json：
      // 焦點跟過去、視窗失焦再回來焦點仍在遠端、在遠端畫面點回「這台」開出本機視窗、再點一次只 focus、連不上的電腦收掉那層並 toast
      if (process.env.CC_BOOT_PEER) {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const own = new URL(url).origin;
        if (isMac) app.focus({ steal: true }); win.focus(); // 焦點要在這個視窗上，才量得出切換時焦點有沒有跟過去
        const realDns = selfDns; selfDns = () => 'this-mac.tail1234.ts.net'; // 假 tailscale 沒有清單：給個假的本機名稱，量 preload 有沒有交給頁面
        showPeer(ctx, own, url);
        selfDns = realDns;
        await wait(3000);
        const p = ctx.peerViews.get(own);
        const got = { views: win.contentView.children.length, shown: ctx.shown };
        if (p) {
          Object.assign(got, await p.view.webContents.executeJavaScript("({ tbInset: document.documentElement.classList.contains('tb-inset'), tbL: getComputedStyle(document.documentElement).getPropertyValue('--tb-l'), ccNative: typeof window.ccNative, ccLocal: window.ccLocal?.dnsName ?? null, title: document.title })", true).catch((e) => ({ error: e.message })));
          got.bounds = p.view.getBounds(); got.content = win.getContentBounds(); got.peerFocused = p.view.webContents.isFocused(); got.winFocused = win.isFocused(); got.localFocusedWhilePeer = win.webContents.isFocused(); got.winTitle = win.getTitle();
          await fs.writeFile(path.join(dir, 'peer.png'), (await p.view.webContents.capturePage()).toPNG());
          win.blur(); await wait(300); if (isMac) app.focus({ steal: true }); win.focus(); await wait(300);
          got.refocus = { winFocused: win.isFocused(), peerFocused: p.view.webContents.isFocused(), localFocused: win.webContents.isFocused() };
          // 點回這台：isSelf 換成假的自己網址（真的 peers.isSelf 有單元測試），從遠端頁面同一分頁前往。
          // 沒有本機視窗＝開一個；再點一次＝只叫它到最前面、不再開
          const realSelf = isSelf, SELF = 'https://this-mac.invalid:8443/';
          isSelf = (u) => u === SELF;
          const before = new Set(wins), fresh = () => [...wins].filter((c) => !before.has(c));
          const goSelf = async () => { await p.view.webContents.executeJavaScript(`location.assign(${JSON.stringify(SELF)})`).catch(() => {}); await wait(1500); };
          await goSelf();
          const opened = fresh();
          got.backHome = { shown: ctx.shown, opened: opened.length, openedShown: opened[0] ? opened[0].shown : 'none', peerUrl: p.view.webContents.getURL(), openedSelf: bootOpened.includes(SELF) };
          win.focus(); await wait(900);
          await goSelf();
          got.again = { windows: fresh().length, focused: !!opened[0]?.win.isFocused() };
          isSelf = realSelf;
          for (const c of fresh()) if (alive(c)) c.win.destroy();
          await wait(300);
        }
        // 切換電腦選單的「在新視窗開啟」：真的 menu()＋真的 IPC，量 peer.json 的 newWin
        got.newWin = await bootPeerWindow(url).catch((e) => ({ error: String(e && e.stack || e) }));
        // 載入完才離線（#70）：經一個轉送到本機伺服器的 proxy 切過去，載入完把 proxy 整個關掉（＝對方關機），
        // 等主行程的存活偵測收掉那層、回本機、本機頁 toast
        got.offline = await bootPeerOffline(ctx, url).catch((e) => ({ error: String(e && e.stack || e) }));
        // 連不上的電腦：收掉那層、回本機、本機頁 toast
        showPeer(ctx, 'https://127.0.0.1:1', 'https://127.0.0.1:1/');
        await wait(2500);
        got.dead = { shown: ctx.shown, peers: [...ctx.peerViews.keys()], views: win.contentView.children.length, toast: await win.webContents.executeJavaScript("[...document.querySelectorAll('#toasts .toast.err')].map((t) => t.textContent)").catch((e) => e.message) };
        await fs.writeFile(path.join(dir, 'peer.json'), JSON.stringify(got, null, 1)).catch(() => {});
      }
      // CC_BOOT_TABOUT=1：分頁拖出成新視窗（#67），量 tabout.json（要 PTY：可配 CC_CLAUDE_BIN=v2/test/fake-claude-tui.cjs）
      // CC_BOOT_QUIT=1|skip：關閉 App 前確認（#68），量 quit.json（要 PTY：配 CC_CLAUDE_BIN=v2/test/fake-claude-tui.cjs＋FAKE_CLAUDE_SPIN=1）
      if (process.env.CC_BOOT_QUIT) await bootQuit(ctx, dir).catch((e) => fs.writeFile(path.join(dir, 'quit.json'), JSON.stringify({ error: String(e && e.stack || e) })));
      if (process.env.CC_BOOT_TABOUT) await bootTabOut(ctx, dir).catch((e) => fs.writeFile(path.join(dir, 'tabout.json'), JSON.stringify({ error: String(e && e.stack || e) })));
      if (bootOpened.length) await fs.writeFile(path.join(dir, 'opened.json'), JSON.stringify(bootOpened)).catch(() => {});
      if (bootRemote.length) await fs.writeFile(path.join(dir, 'remote-windows.json'), JSON.stringify({ opened: bootRemote, open: [...ctx.peerViews.keys()], shown: ctx.shown })).catch(() => {});
    }
    // 截圖與腳本都跑完後再記一次 console 錯誤（T-013 AC9.15）：點面板時的錯誤也有紀錄。寫在截圖資料夾，沒截圖就寫在結果檔旁邊
    await fs.writeFile(path.join(process.env.CC_BOOT_SHOT || path.dirname(resultFile), 'errors-after.txt'), `errors=${bootErrors.length}\n${bootErrors.map((x) => '  ! ' + x).join('\n')}\n`).catch(() => {});
    if (probe && probe.fatal) app.exit(1); // T-042：probe 找不到需求鈕／完整規格項，以非 0 結束
    else app.quit();
  }, 1500);
}

// 自檢（CC_BOOT_PEER）：對方在畫面載入完之後才離線（#70）。proxy 轉送 HTTP 與 WS 到本機伺服器，關掉後連線被拒
// 自檢（CC_BOOT_PEER）：切換電腦選單列尾的「在新視窗開啟」。本機工作台的網址暫時當成清單裡的電腦（假 tailscale 沒有清單），
// 在本機畫面用真的 peerMenuItems＋menu() 畫出選單、點列尾按鈕（走 preload 的 ccWin.peerWindow → cc:peer-window）；
// 再從新視窗的遠端畫面點「本機」那台（isSelf 暫時換成假的自己網址）、送一個清單外的網址。量完把開出來的視窗關掉
async function bootPeerWindow(url) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const own = new URL(url).origin, SELF = 'https://this-mac.invalid:8443/';
  const realPeer = isPeer, realSelf = isSelf;
  isPeer = (u) => u === url; isSelf = (u) => u === SELF;
  const before = new Set(wins), got = {};
  const fresh = () => [...wins].filter((c) => !before.has(c));
  try {
    const local = mainCtx.win.webContents;
    got.menu = await local.executeJavaScript(`(async () => {
      const [{ peerMenuItems }, { menu, closeMenu }, { canPeerWindow }] = await Promise.all([import('/js/peerlist.js'), import('/js/ui/layer.js'), import('/js/winmode.js')]);
      const data = { ok: true, remote: false, self: { name: 'here', dnsName: 'here.x.ts.net' }, peers: [{ name: 'other', dnsName: 'other.x.ts.net', online: true, url: ${JSON.stringify(url)} }, { name: 'off', dnsName: 'off.x.ts.net', online: false, url: 'https://off.x.ts.net:8443/' }] };
      const went = [];
      menu(10, 10, peerMenuItems(data, (p) => went.push(p.url), null, canPeerWindow() ? (p) => window.ccWin.peerWindow(p.url).then((r) => { window.__pw = r; }) : null));
      const sides = [...document.querySelectorAll('.menu .mrow .mside')];
      const r = { can: canPeerWindow(), rows: document.querySelectorAll('.menu > button, .menu > .mrow').length, sides: sides.length,
        icon: sides[0]?.querySelector('use')?.getAttribute('href') || null, sprite: !!document.getElementById('i-house-arrow-right'),
        title: sides[0]?.title || null, width: Math.round(sides[0]?.getBoundingClientRect().width || 0) };
      sides[0]?.click();
      r.closed = !document.querySelector('.menu'); r.went = went;
      if (!sides[0]) closeMenu();
      return r;
    })()`, true);
    await wait(3000);
    got.ipc = await local.executeJavaScript('window.__pw ?? null');
    const [a] = fresh();
    if (a) {
      const pv = a.peerViews.get(a.shown)?.view.webContents;
      got.peer = { windows: wins.size - before.size, extra: a.extra, shown: a.shown === own, localHref: a.win.webContents.getURL(), peerHref: pv?.getURL() ?? null, peerFocused: !!pv?.isFocused(), title: a.win.getTitle() };
      // 遠端畫面裡標「本機」那列：新視窗留在本機畫面（額外視窗）
      await wait(900); // 限速 800ms
      got.home = { ipc: pv ? await pv.executeJavaScript(`window.ccWin.peerWindow(${JSON.stringify(SELF)})`).catch((e) => e.message) : null };
      await wait(1500);
      const b = fresh().find((c) => c !== a);
      Object.assign(got.home, { windows: wins.size - before.size, extra: b?.extra ?? null, shown: b ? b.shown : 'none', localHref: b?.win.webContents.getURL() ?? null });
      await wait(900);
      got.bad = { ipc: await local.executeJavaScript(`Promise.all(['https://evil.example/', 'file:///etc/passwd', ''].map((u) => window.ccWin.peerWindow(u)))`).catch((e) => e.message), windows: wins.size - before.size };
    }
  } finally {
    isPeer = realPeer; isSelf = realSelf;
    for (const c of fresh()) if (alive(c)) c.win.destroy();
    await wait(300);
  }
  return got;
}

async function bootPeerOffline(ctx, url) {
  const http = await import('node:http'), net = await import('node:net');
  const target = new URL(url), socks = new Set();
  const track = (s) => { socks.add(s); s.on('close', () => socks.delete(s)); return s; };
  const proxy = http.createServer((req, res) => {
    const up = http.request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  proxy.on('connection', track);
  proxy.on('upgrade', (req, sock, head) => {
    const up = track(net.connect(Number(target.port), target.hostname, () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      up.write(head); up.pipe(sock); sock.pipe(up);
    }));
    up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const own = `http://127.0.0.1:${proxy.address().port}`;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  showPeer(ctx, own, own + '/');
  await wait(3000);
  const before = { shown: ctx.shown === own, title: await ctx.peerViews.get(own)?.view.webContents.executeJavaScript('document.title').catch((e) => e.message) };
  const t0 = Date.now();
  proxy.close(); for (const s of socks) s.destroy();
  while (ctx.shown === own && Date.now() - t0 < 20000) await wait(200);
  await wait(300);
  return { before, ms: Date.now() - t0, shown: ctx.shown, peers: [...ctx.peerViews.keys()], watching: ctx.watch.target, localFocused: ctx.win.webContents.isFocused(),
    toast: await ctx.win.webContents.executeJavaScript("[...document.querySelectorAll('#toasts .toast.err')].map((t) => t.textContent)").catch((e) => e.message) };
}

// Windows／Linux 刻意不放 Edit 選單的 copy/paste：會攔走終端要用的 Ctrl+C（SIGINT）／Ctrl+V，複製貼上由前端 xterm 處理。
// macOS 用 ⌘ 不衝突，且沒有 Edit 選單時連一般輸入框的 ⌘C／⌘V／⌘A 都不會動，所以要放。
// 終端內 ⌘C／⌘V 由前端攔（preventDefault）；就算選單也觸發，原生 paste 事件在終端會被擋，不會貼兩份。
const isMac = process.platform === 'darwin';
Menu.setApplicationMenu(Menu.buildFromTemplate([
  ...(isMac ? [{ role: 'appMenu' }, { role: 'editMenu' }] : []),
  { label: '檢視', submenu: [
    // 切換電腦時目前顯示的可能是另一台電腦的畫面：reload／forceReload 的 role 只認視窗本身（本機畫面），所以自己接到顯示中的那層。
    // 放大縮小、開發者工具的 role 本來就作用在有焦點的畫面（切換時焦點跟過去），照用
    // 有好幾個視窗時只作用在有焦點的那個（focusCtx）
    { label: '重新載入', accelerator: 'CmdOrCtrl+R', click: () => activeWc(focusCtx())?.reload() },
    { label: '強制重新載入', accelerator: 'Shift+CmdOrCtrl+R', click: () => activeWc(focusCtx())?.reloadIgnoringCache() },
    { role: 'toggleDevTools', accelerator: 'F12' },
    { type: 'separator' },
    { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    { type: 'separator' },
    // 遠端畫面卡在配對頁、對方的錯誤頁時，頁面裡沒有切換電腦可按：一定有這條路回來
    { label: '回到這台電腦', click: () => showHome(focusCtx()) },
  ] },
]));

if (process.env.CC_BOOT_SHOT) app.disableHardwareAcceleration();
// 有人再開一次工作台：叫出最近用的視窗；伺服器還在啟動、還沒有視窗時不用管，開好就會出現
app.on('second-instance', () => {
  const c = focusCtx();
  if (!alive(c)) return;
  if (c.win.isMinimized()) c.win.restore();
  c.win.show(); c.win.focus();
});
app.whenReady().then(() => {
  if (process.env.CC_BOOT_TEST) bootMarks.whenReadyAt = Date.now(); // 自檢（T-013 D9）：量到側欄第一筆對話出現的起點
  // 放行剪貼簿權限，前端才能 navigator.clipboard.readText()
  try {
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(true));
    session.defaultSession.setPermissionCheckHandler(() => true);
    const rs = session.fromPartition(REMOTE_PARTITION);
    rs.setPermissionRequestHandler((wc, perm, cb, d) => cb(remotePermission(perm, (d && d.requestingUrl) || wc.getURL(), remoteOwn.get(wc))));
    rs.setPermissionCheckHandler((wc, perm, origin) => !!wc && remotePermission(perm, origin, remoteOwn.get(wc)));
  } catch { /* */ }
  if (isMac && !app.isPackaged) app.dock?.setIcon(APP_ICON);
  wireTitlebar();
  wireTabOut();
  // 睡眠醒來網路還沒接回：探測重新計，免得一醒來就被踢回本機（#70）
  powerMonitor.on('resume', () => { for (const c of wins) c.watch.reset(); });
  serverReady = startServer();
  serverReady.then(async () => {
    const ctx = createWindow();
    await ctx.loaded;
    if (process.env.CC_BOOT_TEST) runBootTest(ctx);
  });
});
// 結束前等伺服器收尾：遠端存取開著時要執行 tailscale serve off、刪 serve.json（最多等 12 秒，不讓它卡住結束）。
// 在那之前先確認（#68）：本機有進行中的對話就問一次，取消＝不結束（含 macOS 關機／登出：系統會顯示 App 阻止登出）
app.on('before-quit', (e) => {
  if (quitting || !server) return;
  e.preventDefault();
  if (asking) return; // 對話框開著時再按 ⌘Q：不疊第二個
  const busy = quitOk ? [] : busyToConfirm();
  if (!busy.length) return finishQuit();
  askQuit(busy, 'quit', focusCtx()?.win).then((ok) => { if (ok) finishQuit(); });
});
function finishQuit() {
  quitting = true; quitOk = true;
  // waitPty（#69）：等 claude 的 PTY 真的結束才 quit，否則 node-pty 的 exit 回呼會在 Node 環境收掉後進來 → SIGABRT
  Promise.race([Promise.allSettled([server.shutdown({ waitPty: true })]), new Promise((r) => setTimeout(r, 12000))]).finally(() => app.quit());
}
// 關掉其中一個視窗（含主視窗）不結束 App：剩下的視窗繼續用；全部關掉才結束（macOS 照慣例留在 Dock）
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
// macOS 點 Dock 圖示時沒有視窗：重開一個主視窗，接回同一台伺服器（PTY 都還在）
app.on('activate', () => { serverReady?.then(() => { if (!wins.size) createWindow(); }); });

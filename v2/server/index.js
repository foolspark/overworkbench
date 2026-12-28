// HTTP + 單一多工 WebSocket（/ws）；Electron 與 Web 共用。
// 安全：啟動時產生隨機 token 注入頁面，所有 /api 與 /ws 都要帶；Host 必須是本機（擋 DNS rebinding）、帶 Origin 時必須同源。
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { SETTINGS_FILE } from '../core/paths.js';
import { apiGate, registry } from '../core/plugins.js';
import { TermManager, loadPtySpawn, termInfo, BUSY_WITHIN_MS } from '../core/pty.js';
import { resolvePtyMode, startPtyHost, createDeferredPty } from '../ptyhost/client.js';
import { adoptHost } from '../ptyhost/adopt.js';
import { OWNER_GRACE_MS, createShare, join, leave, settle, claim, mayResize, viewFor, isUserInput } from '../core/termshare.js';
import { JobManager } from '../core/jobs.js';
import { pruneCtx } from '../core/ctxwin.js';
import { scanAll, archive as archiveConv, absorbTrash, storeOf, activeStores, lifecycleOk } from '../core/conversations.js';
import { ConversationIndex } from '../core/convindex.js';
import { bgSessions } from '../core/bgsessions.js';
import { createAutoNamer, startAutoTitle } from '../core/autotitle.js';
import { createClearArchiver } from '../core/cleararchive.js';
import { settings, state } from '../core/settings.js';
import { migrateV1, addNewPins } from '../core/migrate.js';
import * as agents from '../core/agents/index.js';
import { pickAgent, resumeAgent, launchable, binSetting } from '../core/agents/launchable.js';
import { authEnv, planEmpty } from '../core/agents/auth.js';
import { detector } from '../core/agents/detect.js';
import { shouldDetect, detectAgents, firstRunPatch, applyFirstRun } from '../core/agents/firstrun.js';
import { ensureShellPath, stopShellPath } from '../core/shellpath.js';
import { rebuildIndex } from '../core/knowledge.js';
import mountConversations from './routes/conversations.js';
import mountKnowledge from './routes/knowledge.js';
import mountMisc from './routes/misc.js';
import mountIssues from './routes/issues.js';
import mountHandoffFull from './routes/handoff-full.js';
import mountGit from './routes/git.js';
import mountNotes from './routes/notes.js';
import mountView, { viewHandler } from './routes/view.js';
import { createViewKeys } from '../core/viewer.js';
import mountPlugins from './routes/plugins.js';
import mountFeedback from './routes/feedback.js';
import mountSpec from './routes/spec.js';
import mountGrill from './routes/grill.js';
import { ASK_DIR, askFile, clearStale as clearStaleAsks } from '../core/grill.js';
import { parse as devmark } from '../core/spec/devmark.js';
import mountRemote, { servePair } from './routes/remote.js';
import * as remoteCore from '../core/remote.js';
import { openBrowser } from '../core/browser.js';
import mountUpdate from './routes/update.js';
import { createUpdater, createUpdateSchedule } from '../core/update.js';
import mountQuota from './routes/quota.js';
import { createQuota } from '../core/quota.js';
import mountAgents from './routes/agents.js';
import mountAccount from './routes/account.js';
import mountAgentAccount from './routes/agentaccount.js';
import { killAll as killCliQueries } from '../core/cliquery.js';
import { listenLocal } from './badport.js';
import { appLog } from '../core/applog.js';
import { appTitle } from '../core/computer-name.js';
import { createUsage, flushWithTimeout } from '../core/usage.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(here, '..', 'web');
const APP_ROOT = process.env.CC_APP_ROOT || path.join(here, '..', '..');
const NM = path.join(APP_ROOT, 'node_modules');
// 整個請求收完的時限：Node 預設 300 秒，手機慢速上傳 100MB 的檔案（/api/upload-file）會被切斷。兩個 listener 都只綁 127.0.0.1
const UPLOAD_REQUEST_TIMEOUT = 30 * 60 * 1000;

// 同一份 spec 的開發分頁（T-010 R5）：cwd 照 routes/spec.js 的 projKey 正規化（斜線方向、大小寫、結尾斜線不影響），編號不分大小寫；
// cwd 沒給＝家目錄（TermManager 的預設）
const dirKey = (p) => String(p || os.homedir()).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const sameSpec = (term, cwd, id) => dirKey(term.cwd) === dirKey(cwd) && String(term.specDev).slice(String(term.specDev).indexOf(':') + 1).toLowerCase() === String(id).toLowerCase();
const okHost = (h) => /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(h || '');
function isLocal(req) {
  if (!okHost(req.headers.host)) return false;
  const o = req.headers.origin;
  if (!o) return true;
  try { const u = new URL(o); return u.protocol === 'http:' && u.host === req.headers.host; } catch { return false; }
}

// remote：遠端存取插件的可注入項（測試用）：{ exec, verifyDevice, publicPort, now, serveTimeout }；ptySpawn：測試用的假 PTY；ownerGrace：共用終端的 owner 離開後的寬限期（測試用）
// loadPty／migrate／scanConvs：啟動步驟的可注入項（測試用，T-013），預設就是原本的 loadPtySpawn／migrateV1／scanAll；有傳 ptySpawn 時不呼叫 loadPty
// webDir：前端靜態檔的資料夾（測試用，T-013 AC9.7），預設 v2/web
// testHooks（測試專用，T-036 S1，預設 undefined、不傳時行為不變）：{ beforeWsRegister(ws, req)：遠端／本機 upgrade 放行後、連線加進 clients 之前；
//   beforeStartSpawn({ sessionId, shell })：WS start（含 shell start）await 之後、clients.has(c) 檢查之前；onWsHub({ clients })：clients Set 建好後呼叫一次 }；
//   前兩個回傳 Promise 時會被 await。回傳物件不因它多出任何鍵
export async function start({ port = Number(process.env.PORT) || 4848, usage: usageOpt, open = false, pickDir = null, remote: remoteOpts = {}, ptySpawn, ownerGrace = OWNER_GRACE_MS, loadPty = loadPtySpawn, ptyHost = startPtyHost, ptyRestart = ptyHost, ptyAdopt = adoptHost, adoptHostId = null, releaseExit = () => process.exit(0), migrate = migrateV1, scanConvs = scanAll, webDir = WEB_DIR, testHooks } = {}) {
  // 啟動分段計時（T-013 AC9.1）：回傳的 bootTimings 是各段毫秒數，total＝start() 開始到 resolve
  const bootT0 = performance.now(), bootTimings = {};
  const timed = async (k, fn) => { const t = performance.now(); try { return await fn(); } finally { bootTimings[k] = Math.round((performance.now() - t) * 10) / 10; } };
  const token = randomBytes(24).toString('hex');
  // 日誌檔（CC-65）：console.warn／error 另外寫進 cc-client/logs，這次的 token 寫入前遮掉；未捕捉的例外只旁聽、不改結束行為
  appLog.install(); appLog.addSecret(token);
  if (!process.__ccExcMonitor) { process.__ccExcMonitor = true; process.on('uncaughtExceptionMonitor', (e) => appLog.write('FATAL', e)); }
  appLog.write('INFO', `伺服器啟動（${process.platform}，Node ${process.version}${process.versions.electron ? `，Electron ${process.versions.electron}` : ''}）`);
  const viewKeys = createViewKeys(); // 檔案檢視頁的簽章網址（#71）：金鑰只在這個行程裡，撤銷裝置時換掉
  // 插件預設只判定一次：設定檔已存在＝全部啟用，全新安裝＝最小啟動。
  const existed = fs.existsSync(SETTINGS_FILE);
  // Finder／Dock 啟動的精簡 PATH：背景向 login shell 要完整 PATH（#97，不擋事件迴圈）；要 spawn／找指令的地方先 await 它
  ensureShellPath();
  // node-pty 一開始就載（T-013 AC9.2）：和下面的遷移、補釘選、設定判定並行，到建立 TermManager 前才等它。有傳 ptySpawn 時不載
  // CC_PTY_HOST（T-035）：'1' 起 PTY 主機（獨立行程）、'0' 行程內 node-pty；預設主機。連不上主機退回行程內。主機同樣和遷移並行
  // 三層退化（R13）：主機 → 行程內 node-pty → 外部終端（none）。ptyInfo 是 hello 與 /api/health、/api/conversations、/api/version 頂層 ptyMode／ptyReason 的來源。
  // 沒設或其他值的預設是主機（本期；S16 退路才改回行程內：把下一行的 'host' 換成 'inproc'）
  const wantMode = resolvePtyMode(process.env.CC_PTY_HOST, 'host');
  const ptyInfo = { mode: ptySpawn ? 'inproc' : wantMode.mode, reason: wantMode.reason };
  const hostFailTag = (r) => (/handshake-timeout|ready-timeout/.test(r) ? 'handshake-timeout' : /protocol/.test(r) ? 'protocol' : 'fork'); // no-pty（結束碼 3）、host-exited、connect-failed 都算 fork
  let hostClient = null, adoption = null, adoptFail = null;
  const ptyP = ptySpawn ? Promise.resolve(ptySpawn) : (async () => {
    if (wantMode.mode === 'host') {
      // 領養（T-035 R7）：先處理 PTYHOST_DIR 裡既有的主機，完成後才 listen、送 hello；領不到才起新主機
      const a = await ptyAdopt({ log: (m) => appLog.write('INFO', m), kind: process.versions.electron ? 'electron' : 'cc-web', ...(adoptHostId ? { adoptHostId } : {}) }).catch((e) => ({ ok: false, reason: e.message }));
      if (a.ok) { hostClient = a.client; adoption = a; return a.client.spawnFn; }
      if (adoptHostId) { adoptFail = a.reason || 'adopt-failed'; return null; } // --restart（R11）：只領養指定的主機，領不到不自己起新主機
      const h = await ptyHost().catch((e) => ({ ok: false, reason: String((e && e.message) || e) }));
      if (h.ok) { hostClient = h.client; return h.client.spawnFn; }
      console.warn(`[cc2] PTY 主機連不上（${h.reason}），改用行程內 PTY`);
      ptyInfo.mode = 'inproc'; ptyInfo.reason = `host-unavailable:${hostFailTag(String(h.reason))}`;
    }
    return loadPty();
  })().catch(() => null).then((f) => { if (!f) { ptyInfo.mode = 'none'; ptyInfo.reason = 'node-pty-unavailable'; } return f; });
  await timed('migrate', async () => { try { await migrate(); } catch (e) { console.warn('[cc2] v1 遷移失敗（不影響啟動）：', e.message); } });
  await timed('pins', async () => { try { await addNewPins(); } catch (e) { console.warn('[cc2] 補新動作釘選失敗（不影響啟動）：', e.message); } });
  // 首次啟動（R13、D19）：同一個判定點（設定檔原本不存在＝全新安裝）偵測本機有哪些 agent，找得到且版本合格的才啟用。
  // 一定要在下面任何「照設定監看／掃描／偵測」之前寫好：否則全新安裝在寫回前 claude 仍是預設的啟用，會先去碰 claude 的家（D30）
  let firstRun = null, firstRunInfo = null;
  const firstRunT = performance.now();
  if (shouldDetect({ existed })) {
    const { found } = await detectAgents(agents.list(), { detector });
    firstRun = firstRunPatch(found, agents.list().map((a) => a.id));
    const on = Object.keys(firstRun.agents).filter((id) => firstRun.agents[id].enabled);
    console.log(`[cc2] 首次啟動：${on.length ? '啟用 ' + on.join('、') : '本機沒有找到任何 agent（到「設定 → Agent」看安裝方式）'}`);
    firstRunInfo = { at: new Date().toISOString(), enabled: on }; // 這個行程做過首次偵測：前端第一個畫面據此判斷要不要先開 Agent 頁（AC12.7，#122）
  }
  bootTimings.firstRun = Math.round((performance.now() - firstRunT) * 10) / 10;
  const settingsT = performance.now();
  // manifest 標 defaultOn 的（例：意見回報）全新安裝也先打開，讓別人找得到回報管道
  if (!(await settings.get()).pluginBase) await settings.update((d) => {
    d.pluginBase = existed ? 'full' : 'minimal';
    if (!existed) for (const m of registry.list()) if (m.defaultOn && typeof d.plugins[m.id] !== 'boolean') d.plugins[m.id] = true;
    if (firstRun) applyFirstRun(d, firstRun); // 直接寫（不經 settleAgentSwitch）：零啟用要寫得進去
  }).catch(() => {});
  absorbTrash().catch(() => {}); // 沒有回收區：舊版 trash/ 內的對話收進歸檔
  pruneCtx().catch(() => {});
  // 外部 agent 的指令與版本（AC1.4）：啟動時對「已啟用」的查一次（結果快取，之後只在設定頁手動重新檢查時重查）；沒啟用的不執行它的指令
  { const se = await settings.get(); for (const ad of agents.list()) if (ad.requires && se.agents[ad.id]?.enabled) detector.check(ad, { settingBin: binSetting(se, ad.id) }).catch(() => {}); }
  // tech-kb/INDEX.md 只在「知識庫」插件啟用時維護（claude 專屬：claude 沒啟用＝不碰 tech-kb/，R13）
  const kbOn = async () => registry.active(await settings.get(), 'knowledge');
  if (await kbOn()) rebuildIndex().catch(() => {});
  bootTimings.settings = Math.round((performance.now() - settingsT) * 10) / 10;

  const starting = new Map(); // sessionId → 還在開的 WS start（等 PATH／resolveStart）；同一筆的第二個 start 等它開好再接上
  // 每個 WS client 記住自己 attach 了哪些終端
  const clients = new Set();
  testHooks?.onWsHub?.({ clients }); // 測試專用：把 clients 參照交給測試（判定 clients.size）
  let clientSeq = 0;
  const send = (ws, msg) => { try { ws.send(JSON.stringify(msg)); } catch { /* */ } };
  const broadcast = (msg) => { for (const c of clients) send(c.ws, msg); };
  const toAttached = (id, msg) => { for (const c of clients) if (c.attached.has(id)) send(c.ws, msg); };

  // 掃描結果跟「接續與待辦」插件開關有關：開關變了要重掃。handoff/ 在 claude 的家：claude 沒啟用＝不讀（registry.active 含 declOn，R13）
  let hoOn = null;
  const handoffOn = async () => { const on = registry.active(await settings.get(), 'handoff'); if (on !== hoOn) { hoOn = on; index.touch(); } return on; };
  const index = new ConversationIndex({ scan: async () => scanConvs({ handoff: await handoffOn(), stores: activeStores(await settings.get()) }) }); // 只有已啟用 agent 的存檔（#83）
  const convs = async (fresh = false) => { await handoffOn(); return index.list({ fresh }); };
  const findConv = async (id) => { await handoffOn(); return index.get(id); };
  const convChanged = () => { index.touch(); broadcast({ t: 'changed', what: 'conversations' }); };
  const offBgSessions = bgSessions.onAdd(() => convChanged()); // 背景工作記下的 session（D24）：已進快照的那筆要重掃才會從清單消失

  // 多個前端共用一個終端（#49）：PTY 只有一個尺寸，以最近操作的前端（owner）為準。判定在 core/termshare.js，這裡只負責記帳與通知。
  // 每個接著的前端各收到一份 { cols, rows, owner, shared }：started／replay 的 size 欄位，之後有變化時推 tsize。
  const shares = new Map(); // 終端 id → { ...share 狀態, timer }
  const shareOf = (id) => { let s = shares.get(id); if (!s) { s = createShare(); shares.set(id, s); } return s; };
  const sizeFor = (t, c) => ({ cols: t.cols, rows: t.rows, ...viewFor(shareOf(t.id), c.id) });
  const pushSize = (t, except = null) => { for (const c of clients) if (c !== except && c.attached.has(t.id)) send(c.ws, { t: 'tsize', id: t.id, ...sizeFor(t, c) }); };
  const attachTerm = (c, t) => { // 接上後呼叫端自己把 size 帶在 started／replay 給 c，其他前端在這裡通知
    c.attached.add(t.id);
    if (join(shareOf(t.id), c.id, c.view) || shareOf(t.id).members.length <= 2) pushSize(t, c); // owner 換了，或「有沒有別的前端」變了
  };
  const detachTerm = (c, id) => {
    if (!c.attached.delete(id)) return;
    const s = shares.get(id); if (!s) return; // 終端已經關掉
    const r = leave(s, c.id);
    if (r.grace) { // owner 走了：寬限期內同一頁接回來就還給它，過了才讓剩下唯一的前端接手
      clearTimeout(s.timer);
      s.timer = setTimeout(() => { const t = terms.get(id); if (settle(s) && t) pushSize(t); }, ownerGrace);
      s.timer.unref?.();
    }
    const t = terms.get(id);
    if (!t) return;
    if (r.changed) pushSize(t);
  };
  const dropShare = (id) => { const s = shares.get(id); if (s) { clearTimeout(s.timer); shares.delete(id); } };
  // 使用者在這個前端操作（輸入、點終端、按「改用這個裝置的寬度」）：接手；新的 owner 收到通知後會照自己的版面送 size
  const takeOver = (c, id) => { const t = terms.get(id); if (t && c.attached.has(id) && claim(shareOf(id), c.id)) pushSize(t); };

  // 把終端目前的畫面重播給 c（四處 replay 共用）。t.screen 沒有 snapshotSeq（本地鏡像）：同步送，跟以前一樣。
  // 有（主機代理）：先暫存這條連線在等待期間收到的 out（連同 seq），快照回來後送 replay，再只補 seq 大於快照 seq 的，之後恢復即時轉送。
  // opt.term：帶 termInfo；opt.skipEmpty：快照是空的就不送
  const replayTo = (c, t, { term = false, skipEmpty = false } = {}) => {
    const emit = (d) => { if (skipEmpty && !d) return; send(c.ws, { t: 'replay', id: t.id, d, ...(term ? { term: termInfo(t) } : {}), size: sizeFor(t, c) }); };
    if (typeof t.screen.snapshotSeq !== 'function') return emit(t.screen.snapshot());
    const h = { buf: [] };
    if (!c.holds) c.holds = new Map();
    if (!c.holds.has(t.id)) c.holds.set(t.id, new Set());
    c.holds.get(t.id).add(h);
    const done = () => { const s = c.holds.get(t.id); s.delete(h); if (!s.size) c.holds.delete(t.id); };
    return t.screen.snapshotSeq().then((snap) => {
      done();
      if (!clients.has(c) || !c.attached.has(t.id)) return; // 等的期間斷線或已 detach：不送
      emit(snap.text);
      for (const o of h.buf) if (o.seq > snap.seq) send(c.ws, o.msg);
    }, () => { done(); });
  };

  const spawnFn = await timed('pty', () => ptyP); // 只剩還沒載完的部分（多半已經好了）
  if (adoptFail) throw new Error(`領養 PTY 主機 ${adoptHostId} 失敗（${adoptFail}）`);
  // 即時狀態（#145，docs/AI/livestatus.md）：有 adapter.live 的 agent 終端（非 Terminal）。claude 用 PTY pid 對應 sessions/<pid>.json，
  // by:'sessionId' 的（codex）用 thread id，重綁時重新追蹤。監看與 storeWatch.sync 同開關：停用時 stop（不碰那個 agent 的檔，R13）。
  // 四欄沒變不推；{t:'live'} 只給接著該終端的前端，重連靠 termInfo 帶回
  const lives = new Map(); // agent → { by, watch, keys: key（pid／sessionId）→ 終端 id }
  for (const ad of agents.list()) {
    if (!ad.live) continue;
    const keys = new Map();
    const watch = ad.live.watch({
      onChange: (key, v) => { const id = keys.get(key); if (id) pushLive(id, v); },
      getBin: async () => {
        const se = await settings.get();
        const found = await detector.check(ad, { settingBin: binSetting(se, ad.id) });
        return found.ok ? found.bin : null;
      },
    });
    lives.set(ad.id, { by: ad.live.by || 'pid', setting: ad.live.setting || null, watch, keys }); // setting：要使用者明確打開的（codex：codexLive），沒有＝跟著 agent 啟用
  }
  const pushLive = (id, v) => { if (terms.setLive(id, v)) toAttached(id, { t: 'live', id, live: terms.get(id)?.live || null }); };
  const liveTrack = (t) => {
    const l = lives.get(t.agent), key = l && t[l.by];
    if (!key || t.kind === 'shell' || !t.alive) return;
    l.keys.set(key, t.id);
    l.watch.track(key, { startedAt: t.startedAt });
  };
  // 終端結束或被關掉：不再追蹤（untrack 不發 onChange，自己清掉並通知）
  const liveDrop = (id) => {
    for (const l of lives.values()) for (const [key, x] of l.keys) if (x === id) { l.keys.delete(key); l.watch.untrack(key); }
    pushLive(id, null);
  };
  // 主機崩潰處理（T-035 R14、D16）：通道非預期 close → 名下終端標成已結束並寫 [cc] 說明，不自動 resume；
  // 下次新開對話時重起主機（一生最多一次），重起失敗退回行程內 PTY（ptyReason='host-crashed'）。spawnFn 仍同步回傳：
  // 主機不可用的空窗期回延遲代理，write／resize 先排隊，等重起（或退回行程內）後依序送出。t.pty 全程是同一個物件（B1）
  const hostMode = !!hostClient;
  let hostState = hostMode ? 'up' : 'other', restarts = 0, recoverP = null, inprocFn = null;
  const CRASH_NOTE = '\r\n[cc] PTY 主機已結束，請從側欄重開這個對話。\r\n';
  const hostOpsProxy = hostMode ? { killAllAndExit: (...a) => hostClient ? hostClient.killAllAndExit(...a) : Promise.resolve(true), killAllAndWait: (...a) => hostClient ? hostClient.killAllAndWait(...a) : Promise.resolve({ pending: 0 }) } : null;
  const hookCrash = (client) => client.onCrash(({ ids }) => {
    if (closing || client !== hostClient) return; // 自己 shutdown 之後的 close 不算崩潰
    hostState = 'down'; recoverP = null;
    console.warn('[cc] PTY 主機已結束（通道非預期中斷）');
    for (const id of ids) {
      const t = terms.get(id); if (!t) continue;
      t.alive = false; // 通常 exit 已經把它標好；這裡確保一定是已結束
      try { t.screen.write(CRASH_NOTE); } catch { /* */ }
      terms.onEvent(t, { t: 'out', d: CRASH_NOTE });
    }
  });
  const recover = async () => {
    if (restarts < 1) {
      restarts++;
      const h = await ptyRestart({ serverKind: process.versions.electron ? 'electron' : 'cc-web' }).catch((e) => ({ ok: false, reason: String((e && e.message) || e) }));
      if (h && h.ok) { hostClient = h.client; hookCrash(hostClient); hostClient.onRelease(onHostRelease); hostState = 'up'; recoverP = null; return (...a) => hostClient.spawnFn(...a); }
      console.warn(`[cc2] PTY 主機重起失敗（${h && h.reason}），改用行程內 PTY`);
    }
    hostClient = null; terms.hostOps = null; hostState = 'inproc';
    ptyInfo.mode = 'inproc'; ptyInfo.reason = 'host-crashed';
    inprocFn = await Promise.resolve().then(() => loadPty()).catch(() => null);
    if (!inprocFn) { ptyInfo.mode = 'none'; ptyInfo.reason = 'node-pty-unavailable'; }
    return inprocFn;
  };
  const hostSpawn = (bin, args, opts) => {
    if (hostState === 'up') return hostClient.spawnFn(bin, args, opts);
    if (hostState === 'inproc' && inprocFn) return inprocFn(bin, args, opts);
    const d = createDeferredPty();
    if (recoverP || hostState === 'down') (recoverP ||= recover()).then((fn) => (fn ? d.bind(fn(bin, args, opts)) : d.fail('host-crashed')), () => d.fail('host-crashed'));
    else d.fail('host-crashed'); // 行程內 node-pty 也載不到（mode 'none'）
    return d;
  };
  const terms = new TermManager({
    spawnFn: hostMode ? hostSpawn : spawnFn, hostOps: hostOpsProxy,
    onKill: (id) => { dropShare(id); liveDrop(id); },
    onEvent: (t, ev) => {
      if (ev.t === 'pid') { if (lives.get(t.agent)?.by === 'pid') liveTrack(t);if (t.kind === 'shell') broadcast({ t: 'term', term: termInfo(t) }); return; } // 內部事件，不轉給前端
      if (ev.t === 'exit') liveDrop(t.id); // 先推 live:null，下面廣播的 termInfo 才不會帶著舊狀態
      if (ev.t === 'out' && ev.seq !== undefined) { // 主機模式：replay 等快照期間先暫存（連同 seq），之後只補大於快照 seq 的
        const { seq, ...pure } = ev;
        for (const c of clients) {
          if (!c.attached.has(t.id)) continue;
          const hs = c.holds?.get(t.id);
          if (hs?.size) for (const h of hs) h.buf.push({ seq, msg: { ...pure, id: t.id } }); else send(c.ws, { ...pure, id: t.id });
        }
        return;
      }
      toAttached(t.id, { ...ev, id: t.id });
      if (ev.t === 'rebind' && lives.get(t.agent)?.by === 'sessionId') { liveDrop(t.id); liveTrack(t); }
      if (ev.t === 'rebind') { broadcast({ t: 'term', term: termInfo(t) }); onRebind(ev.from, t.agent); if (ev.reason === 'bind') { storeWatch.sync(); autoNamer.watch(ev.sessionId); } } // 綁定＝那個 agent 第一次寫出存檔：資料夾可能剛建立（#83）；新對話第一回合後自動命名（#85）
      if (ev.t === 'exit') broadcast({ t: 'term', term: termInfo(t) });
    },
  });
  if (hostClient) hookCrash(hostClient);
  if (adoption) for (const t of terms.adopt(adoption.terms)) liveTrack(t); // 領養來的終端：補掛即時狀態追蹤，不經 onEvent 廣播 start（前端以 hello 的 terms 為準）
  if (!terms.available) console.warn('[cc2] @lydell/node-pty 不可用：退化為外部終端模式');
  const jobs = new JobManager({ onEvent: (job) => broadcast({ t: 'job', job }) });
  // 自動命名（AC5.6）：只對剛綁定的新對話、標題存在 convmeta 的 agent（core/autotitle.js）
  // 沒有 runner 做得到（claude 關閉且沒有別的 runner、零啟用）＝不命名，不報錯（AC9.5）
  const autoNamer = createAutoNamer({ findConv, start: async (c, excerpt) => { startAutoTitle({ se: await settings.get(), jobs, conv: c, excerpt, changed: convChanged }); } });

  // /clear 後稍等再歸檔舊對話（archiveAfterClear）；存檔唯讀的 agent（codex）不歸檔（R10，規則在 core/cleararchive.js，#86）
  const onRebind = createClearArchiver({ getSettings: () => settings.get(), isLive: (id) => terms.bySession(id), findConv: (id) => findConv(id), archive: archiveConv, lifecycleOk, changed: () => convChanged() });

  const quota = createQuota({ getSettings: () => settings.get(), codexLimits: () => agents.get('codex').store.rateLimits() }); // 用量額度（插件 quota）：token 只在它的記憶體裡
  // 節流：活躍對話每則訊息都會寫檔
  let changeT = null, lastChange = 0;
  const changed = () => {
    if (changeT) return;
    const wait = Math.max(0, 2500 - (Date.now() - lastChange));
    changeT = setTimeout(() => { changeT = null; lastChange = Date.now(); broadcast({ t: 'changed', what: 'conversations' }); }, wait);
  };
  const watchers = [];
  // 各 agent 的對話存檔（SessionStore.roots()）：清單重掃＋偵測 agent 自行換到新 session（f 是 root 底下的相對路徑）
  // store 的方法出錯只記 log（每個 store 記一次）：fs.watch 回呼裡拋出去是 uncaughtException，cc web（純 Node）會整個結束（#90）
  const storeWarned = new Set();
  const storeWarn = (store, e) => { if (!storeWarned.has(store)) { storeWarned.add(store); console.warn(`[cc] ${store.agent} 的 SessionStore 出錯（監看照常）：`, e?.message || e); } };
  const rootsOf = (store) => { try { return store.roots(); } catch (e) { storeWarn(store, e); return []; } };
  // 只監看「已啟用」agent 的 store（activeStores，#83）：設定改了（啟用／停用 agent、改指令路徑）、綁到新 session 時 storeWatch.sync() 重算——
  // 以「store＋資料夾」比對，沒變的 watcher 不動（claude 的監看不會因為存設定而中斷）；停用的關掉；當時不存在的資料夾下次 sync 再試。
  // fs.watch 的 'error'（資料夾被刪、權限）：關掉並忘掉那一個，不讓行程崩，下次 sync 重建
  const storeWatchers = new Map(); // `${agent}\0${dir}` → { store, w }
  let storeWatchQ = Promise.resolve(), storeWatchOff = false;
  const watchRoot = (store, r, k) => {
    const w = fs.watch(r.dir, { recursive: !!r.recursive }, (ev, f) => {
      let hit = true, sid = null;
      try { hit = !f || r.match.test(f); sid = f ? store.sessionIdOf(f) : null; } catch (e) { storeWarn(store, e); }
      if (hit) { index.touch(); changed(); }
      if (hit && r.resync) resyncSoon(); // 對照表變了（gemini 的 projects.json：新專案）：重算監看，新專案的資料夾才會被監看（#87）
      if (sid) terms.noteFileChange(sid, store.agent);
      if (sid && store.agent === 'claude') quota.poke(); // claude 在跑：token 過期時可以再讀一次（它可能剛刷新）
    });
    w.on('error', (e) => {
      storeWarn(store, e);
      try { w.close(); } catch { /* */ }
      if (storeWatchers.get(k)?.w === w) storeWatchers.delete(k);
      index.trustMs = storeWatchers.size ? 10000 : 1500;
      index.touch();
    });
    return w;
  };
  // claude 的家裡不屬於存檔的監看（R13）：handoff/（接續與待辦）、tech-kb/（知識庫）只在 claude 啟用且那包插件開著時監看。
  // 隨 storeWatch.sync 一起照設定開關（存設定、切插件開關都會 sync）；不進 storeWatchers（index.trustMs 看那邊的數量）。目錄不存在＝下次 sync 再試
  const homeWatchers = new Map(); // 'handoff'｜'techKb' → watcher
  const claudeHome = () => agents.get('claude').home;
  const HOME_WATCH = {
    handoff: { plugin: 'handoff', open: () => fs.watch(claudeHome().handoff, { recursive: true }, (ev, f) => { if (!f || /\.jsonl$|\.md$/i.test(f)) { index.touch(); changed(); } }) },
    techKb: { plugin: 'knowledge', open: () => fs.watch(claudeHome().techKb, async (ev, f) => { if (f && /\.md$/i.test(f) && f !== 'INDEX.md' && (await kbOn())) { rebuildIndex().catch(() => {}); broadcast({ t: 'changed', what: 'knowledge' }); } }) },
  };
  const syncHomeWatch = (se) => {
    for (const [k, x] of Object.entries(HOME_WATCH)) {
      const want = registry.active(se, x.plugin), w = homeWatchers.get(k);
      if (!want && w) { try { w.close(); } catch { /* */ } homeWatchers.delete(k); }
      if (want && !w) {
        try {
          const nw = x.open();
          nw.on('error', () => { try { nw.close(); } catch { /* */ } if (homeWatchers.get(k) === nw) homeWatchers.delete(k); }); // 資料夾被刪：忘掉它，下次 sync 重建
          homeWatchers.set(k, nw);
        } catch { /* 目錄不存在 */ }
      }
    }
  };
  const storeWatch = {
    // 照目前設定開／關監看。不拋錯；排隊執行（連續存設定不交錯）
    sync: () => (storeWatchQ = storeWatchQ.then(async () => {
      if (storeWatchOff) return;
      let se; try { se = await settings.get(); } catch (e) { console.warn('[cc] 讀不到設定，存檔監看維持原狀：', e?.message || e); return; } // 不知道誰啟用：不新開、也不拆掉現有的
      if (storeWatchOff) return; // 等設定的期間已經 close（shutdown）：不再開任何監看
      syncHomeWatch(se);
      for (const [id, l] of lives) { if (agents.isEnabled(se, id) && (!l.setting || se[l.setting] === true)) l.watch.start(); else l.watch.stop(); } // stop：有值的終端收到 live:null（codex 同時斷線）
      const want = new Map(), active = activeStores(se);
      terms.dropNewSessionWatches(active); // 停用的 agent：開著的分頁也不再為了綁定去讀它的存檔
      for (const store of active) for (const r of rootsOf(store)) want.set(`${store.agent}\0${r.dir}`, { store, r });
      for (const [k, x] of storeWatchers) if (!want.has(k)) { try { x.w.close(); } catch { /* */ } storeWatchers.delete(k); }
      for (const [k, { store, r }] of want) {
        if (storeWatchers.has(k)) continue;
        try { storeWatchers.set(k, { store, w: watchRoot(store, r, k) }); } catch { /* 目錄不存在：下次 sync 再試 */ }
      }
      // 有監看：快照只在被 touch 時重掃，10 秒上限接住歸檔區等沒監看到的外部異動（一個都沒有時回到預設）
      index.trustMs = storeWatchers.size ? 10000 : 1500;
    }).catch((e) => console.warn('[cc] 存檔監看重建失敗：', e?.message || e))),
    // 只重算 claude 的家裡的 handoff／tech-kb 監看（插件開關改了）：不動存檔監看（#93：不相干的存檔不重建 store 的 watcher）
    syncHome: () => (storeWatchQ = storeWatchQ.then(async () => {
      if (storeWatchOff) return;
      let se; try { se = await settings.get(); } catch { return; }
      syncHomeWatch(se);
    }).catch((e) => console.warn('[cc] handoff／tech-kb 監看重建失敗：', e?.message || e))),
    close() { storeWatchOff = true; for (const l of lives.values()) l.watch.stop(); for (const x of resyncT) clearTimeout(x); resyncT = []; for (const x of storeWatchers.values()) { try { x.w.close(); } catch { /* */ } } storeWatchers.clear(); for (const w of homeWatchers.values()) { try { w.close(); } catch { /* */ } } homeWatchers.clear(); },
  };
  // root 標了 resync 的檔變了：馬上 sync 一次，2 秒後再一次（agent 可能先寫對照表、後建資料夾；不存在的資料夾 sync 會跳過）
  let resyncT = [];
  const resyncSoon = () => { if (resyncT.length) return; resyncT = [300, 2000].map((ms) => { const x = setTimeout(() => { resyncT = resyncT.filter((y) => y !== x); storeWatch.sync(); }, ms); x.unref?.(); return x; }); };
  await storeWatch.sync();
  // 一次問完：Claude 寫進 asks/<終端 id>.json → 通知前端開面板（寫檔可能分好幾次，合併成一次）
  await clearStaleAsks();
  try {
    fs.mkdirSync(ASK_DIR, { recursive: true });
    let askT = null;
    watchers.push(fs.watch(ASK_DIR, (ev, f) => { if (!f || /\.json$/i.test(f)) { clearTimeout(askT); askT = setTimeout(() => broadcast({ t: 'grill' }), 300); } }));
  } catch { /* */ }

  // 遠端存取（spec T-001）：請求是不是遠端，只看它從哪個 listener 進來。這個集合只有遠端入口的 handler 在閘門放行後才寫入，
  // 請求內容（Host、header）影響不了它；本機入口進來的請求永遠不在裡面，照舊走 isLocal。
  const remoteReqs = new WeakMap(); // 請求 → 閘門放行的結果 { device: { id, name }, identity }
  const isRemote = (req) => remoteReqs.has(req);
  // allowView：沒有裝置 cookie、但帶工作台自己發的檢視簽章網址（#71）→ 閘門回 view，只交給檢視 handler（Host 與 Tailscale 帳號照樣檢查）
  const gate = remoteCore.createGate({ ...remoteOpts, isEnabled: async () => remoteCore.enabled(await settings.get()), allowView: (p) => !!viewKeys.verify(p) });
  const remoteNow = remoteOpts.now || Date.now;
  const pairing = remoteCore.createPairing({ now: remoteNow }); // 配對碼只存在這個行程的記憶體
  const touchDevice = remoteCore.createToucher({ now: remoteNow });
  const remoteChanged = () => broadcast({ t: 'changed', what: 'remote' }); // 裝置清單有變（配對、撤銷、連線狀態）：設定頁重抓
  // 撤銷裝置（AC4.3）：devices.json 已移除後呼叫，把它還連著的 WS 立即切掉。id 記進 revoked：
  // 閘門放行與 WS 登記進 clients 之間有非同步空隙，撤銷剛好落在裡面的連線靠它擋下（裝置 id 是亂數，不會重用）。
  const revoked = new Set();
  const remoteDevices = {
    connected: () => new Set([...clients].filter((c) => c.device && c.device.id).map((c) => c.device.id)),
    drop(id) { revoked.add(id); viewKeys.rotate(); for (const c of clients) if (c.device && c.device.id === id) { try { c.ws.terminate(); } catch { /* */ } } },
  };
  // 配對成功：滿額被擠掉的裝置一併中斷，並通知本機的設定頁更新清單
  const onPaired = (d) => { for (const id of d.evicted || []) remoteDevices.drop(id); remoteChanged(); };
  // 首頁的 CSP 寫死只准連本機的 ws；遠端要另外准自己的 wss（不靠 'self' 涵蓋 wss：各瀏覽器版本不一）
  const remoteWs = (id) => `wss://${remoteCore.publicHost(id, gate.publicPort)}`;
  // 切換電腦用的清單（R12）：同帳號底下的其他電腦，短暫快取
  const peers = remoteCore.createPeers({ ...(remoteOpts.exec ? { exec: remoteOpts.exec } : {}), ...('peerProbe' in remoteOpts ? { probe: remoteOpts.peerProbe } : {}), publicPort: gate.publicPort, now: remoteNow });
  // tailscale serve 的自動管理（R5）：狀態一變就通知設定頁；接上之後順便重讀身分（閘門的快取可能還是「讀不到」）。
  // 重讀身分丟背景，settled() 會等它（idDone），否則它的 tailscale 呼叫會落在 settled() 之後
  let idDone = Promise.resolve();
  const serve = remoteCore.createServe({
    ...(remoteOpts.exec ? { exec: remoteOpts.exec } : {}), publicPort: gate.publicPort, ...(remoteOpts.serveTimeout ? { timeout: remoteOpts.serveTimeout } : {}),
    onChange: (st) => { if (st.state === 'running') idDone = gate.identity(true).catch(() => {}); peers.stale(); remoteChanged(); },
  });

  const app = express();
  app.disable('x-powered-by');
  const viewApp = express(); // 遠端入口「只憑檢視簽章放行」的請求專用：除了檢視 handler 什麼都沒有
  viewApp.disable('x-powered-by');
  app.use((req, res, next) => (isRemote(req) || isLocal(req) ? next() : res.status(403).end('forbidden')));
  app.use('/api', (req, res, next) => (req.get('x-cc-token') === token ? next() : res.status(403).json({ ok: false, error: 'bad token' })));
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', apiGate(() => settings.get())); // 插件沒啟用時，屬於它的 API 一律回「未啟用」

  // 遠端入口：第二個只綁 127.0.0.1 的 listener（只給 tailscale serve 轉入），與本機入口共用同一個 app 與 WS handler。
  // 每個請求、每次 WS upgrade 都先過閘門，沒放行的碰不到任何路由、靜態檔與 token。start／stop 可重複呼叫。
  let rsrv = null, rstarting = null;
  const rsockets = new Set();
  const deny = (res) => { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('forbidden'); };
  const remoteHandler = (req, res) => {
    gate.check(req).then((r) => {
      if (r.action === 'allow') {
        if (revoked.has(r.device.id)) return deny(res); // 撤銷時 devices.json 沒寫成功也擋得住（到重啟為止）
        remoteReqs.set(req, r);
        // 每次使用就續期（D11）；與 lastUsedAt 同一個節流，不會每個請求都寫檔、都重發 cookie
        if (r.device.id && touchDevice(r.device.id)) res.setHeader('Set-Cookie', remoteCore.cookieHeader(remoteCore.cookieOf(req.headers.cookie)));
        return app(req, res);
      }
      if (r.action === 'view') { remoteReqs.set(req, r); return viewApp(req, res); } // 只有檢視 handler，碰不到其他路由、靜態檔與 token
      if (r.action === 'pair') return servePair(req, res, { identity: r.identity, pairing, now: remoteNow, onPaired });
      deny(res);
    }).catch(() => { try { if (res.headersSent) res.destroy(); else deny(res); } catch { /* */ } });
  };
  // up／down：整個遠端存取（遠端入口＋tailscale serve）的開與關，可重複呼叫；啟動、執行中開關、重新檢查、關閉都用這一對。
  // 全部排進同一條佇列依序執行（快速連按開→關→開不會交錯）；start／stop 只管遠端入口這個 listener。
  let upDone = Promise.resolve(), opQ = Promise.resolve(), round = 0, applied = false, shuttingDown = false;
  const op = (fn) => { const run = opQ.then(fn, fn); opQ = run.catch(() => {}); return run; };
  const wantOn = async () => !shuttingDown && remoteCore.enabled(await settings.get());
  async function doUp() {
    if (!(await wantOn())) return null; // 輪到的時候設定已經是關的（或正在關閉）：不開
    const mine = ++round;
    applied = true;
    if (await serve.ownedByOther()) { serve.mark('other-instance'); await remoteCtl.stop(); return null; }
    let port; try { port = await remoteCtl.start(); } catch (e) { applied = false; throw e; } // 開不起來：不算開過，下次存設定或重新檢查再試
    // 讓出遠端入口只在還是這一輪時做：之後又關過、開過的話，那個 listener 已經不是這一輪開的
    upDone = serve.ensure(port).then((st) => { if (st.state === 'other-instance' && mine === round) return remoteCtl.stop(); }).catch(() => {});
    return port;
  }
  // 先關遠端入口、中斷遠端 WS（立刻），再收對外埠（要跑 tailscale 指令，可能慢）
  async function doDown() { round++; applied = false; await remoteCtl.stop(); await serve.release(); }
  const remoteCtl = {
    publicPort: gate.publicPort,
    serve,
    // 開：遠端由另一個視窗負責時不開遠端入口、不碰對外埠（AC5.3）。否則先開遠端入口，
    // tailscale 的部分丟背景（不卡啟動，AC5.6）；要等結果就 await settled()。回遠端入口的埠或 null。設定是關的就不開。
    up: () => op(doUp),
    // 關：關遠端入口、中斷遠端 WS、收掉對外埠（只收自己設的）
    down: () => op(doDown),
    // 照目前的設定開或關（AC9.1 執行中開關）：輪到時才讀設定，所以連按幾次都以最後一次為準；已經一致就什麼都不做。
    // 不會拋錯；呼叫端不必等（狀態變了會推 changed/remote）。
    sync: () => op(async () => {
      try {
        const on = await wantOn();
        if (on === applied) return;
        await (on ? doUp() : doDown());
        remoteChanged();
      } catch (e) { console.warn('[cc2] 遠端存取切換失敗（本機功能不受影響）：', e?.message || e); }
    }),
    // 排隊中的開關、背景那一段（接上 serve、必要時讓出遠端入口、接上後重讀身分）都跑完
    async settled() { let q; do { q = opQ; await q; await upDone; await idDone; } while (q !== opQ); },
    get port() { return rsrv ? rsrv.address().port : null; },
    address: () => (rsrv ? rsrv.address() : null),
    identity: (fresh) => gate.identity(fresh),
    peers, // peers.get()：電腦清單；peers.has(url)：是不是最近讀到的清單裡某台電腦的網址
    start() {
      if (rsrv) return Promise.resolve(rsrv.address().port);
      if (!rstarting) rstarting = new Promise((resolve, reject) => {
        const s = http.createServer({ requestTimeout: UPLOAD_REQUEST_TIMEOUT }, remoteHandler);
        s.on('upgrade', (req, socket, head) => {
          socket.on('error', () => {});
          gate.check(req).then((r) => {
            if (r.action !== 'allow' || !wsAuthorized(req) || revoked.has(r.device.id)) return socket.destroy();
            if (r.device.id) touchDevice(r.device.id);
            acceptWs(req, socket, head, r.device);
          }, () => socket.destroy());
        });
        s.on('connection', (sock) => { rsockets.add(sock); sock.on('close', () => rsockets.delete(sock)); });
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => { s.removeListener('error', reject); rsrv = s; gate.identity(true).catch(() => {}); resolve(s.address().port); });
      }).finally(() => { rstarting = null; });
      return rstarting;
    },
    async stop() {
      if (rstarting) await rstarting.catch(() => {});
      const s = rsrv; if (!s) return;
      rsrv = null;
      for (const c of clients) if (c.remote) { try { c.ws.terminate(); } catch { /* */ } }
      const closed = new Promise((r) => s.close(() => r()));
      for (const sock of rsockets) sock.destroy();
      await closed;
    },
  };

  const usage = usageOpt || createUsage(); // 使用計數（T-034）：測試用 start({ usage }) 注入
  const ctx = { terms, ptyInfo, jobs, broadcast, convs, findConv, convChanged, storeWatch, pickDir, appRoot: APP_ROOT, remote: remoteCtl, isRemote, viewKeys, pairing, remoteDevices, remoteChanged, quota, usage, updater: createUpdater({ root: APP_ROOT }) };
  ctx.updateSchedule = process.env.CC_NO_UPDATE_CHECK ? { sync() {} } : createUpdateSchedule({ updater: ctx.updater, onStatus: (status) => broadcast({ t: 'update', status }) }); // 測試用環境變數：不排程
  mountConversations(app, ctx);
  mountKnowledge(app, ctx);
  mountMisc(app, ctx);
  mountAccount(app, ctx);
  mountAgentAccount(app, ctx); // codex／gemini 的帳號區（/api/agents/:id/account…，#122）
  mountIssues(app, ctx);
  mountHandoffFull(app, ctx); // 詳細接續（T-026）：/api/handoff/:id…
  mountGit(app, ctx);
  mountNotes(app, ctx);
  mountView(app, ctx); // 在 express.static 之前，而且 /view 底下一律自己結束回應
  mountPlugins(app, ctx);
  mountFeedback(app, ctx);
  mountSpec(app, ctx);
  mountGrill(app, ctx);
  mountRemote(app, ctx);
  mountUpdate(app, ctx);
  mountQuota(app, ctx);
  mountAgents(app, { firstRun: firstRunInfo });
  viewApp.use('/view', viewHandler(ctx));
  viewApp.use((req, res) => res.status(404).end());
  app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'no such api' }));
  // Express 5 會把 async 例外送到這裡
  app.use((err, req, res, next) => { void next; res.status(500).json({ ok: false, error: String(err?.message || err) }); });

  const escHtml = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  app.get('/', async (req, res) => {
    // SVG 圖示 sprite 整份內嵌（util.js 的 icon() 用 <use href="#i-名稱"> 同步引用，不必等另一個請求）
    const icons = await fsp.readFile(path.join(webDir, 'icons.svg'), 'utf8').catch((e) => { console.warn('[cc] 讀不到 icons.svg，介面圖示會空白：' + e.message); return ''; });
    let html = (await fsp.readFile(path.join(webDir, 'index.html'), 'utf8')).replace('__CC_TOKEN__', token).replace('<!--ICONS-->', () => icons)
      .replace(/<title>[^<]*<\/title>/, () => `<title>${escHtml(appTitle())}</title>`);
    const rr = remoteReqs.get(req);
    if (rr) html = html.replace("connect-src 'self'", () => `connect-src 'self' ${remoteWs(rr.identity)}`); // 本機入口的頁面不變
    res.set('Cache-Control', 'no-store').type('html').send(html);
  });
  // 靜態檔（含 vendor）用 etag＋no-cache（T-013 AC9.6）：每次都向 server 驗證，沒改過回 304 不重傳；
  // 存檔後 etag（大小＋mtime）跟著變，Ctrl+R 一樣拿到新檔，延後載入的模組也一樣（AC9.7）。首頁上面另外是 no-store
  const revalidate = { etag: true, lastModified: true, setHeaders: (res) => res.set('Cache-Control', 'no-cache') };
  app.use('/vendor/xterm', express.static(path.join(NM, '@xterm', 'xterm'), revalidate));
  app.use('/vendor/addon-fit', express.static(path.join(NM, '@xterm', 'addon-fit'), revalidate));
  app.use(express.static(webDir, revalidate));

  const server = http.createServer({ requestTimeout: UPLOAD_REQUEST_TIMEOUT }, app);
  const wss = new WebSocketServer({ noServer: true });
  const wsAuthorized = (req) => { try { const u = new URL(req.url, 'http://x'); return u.pathname === '/ws' && u.searchParams.get('token') === token; } catch { return false; } };
  const acceptWs = (req, socket, head, device) => wss.handleUpgrade(req, socket, head, (ws) => {
    const gate = testHooks?.beforeWsRegister?.(ws, req); // 測試專用：放行後、登記進 clients 之前（Promise 會被 await）；不傳時同步照舊
    if (!gate || typeof gate.then !== 'function') return wss.emit('connection', ws, device);
    ws.on('error', () => {}); // 等的期間還沒有 handler：斷線的 error 不能變成未捕捉
    gate.then(() => {}, () => {}).then(() => { if (ws.readyState === ws.OPEN) wss.emit('connection', ws, device); });
  });
  server.on('upgrade', (req, socket, head) => {
    if (!wsAuthorized(req) || !isLocal(req)) return socket.destroy();
    acceptWs(req, socket, head, null);
  });

  wss.on('connection', (ws, device = null) => {
    // remote／device：從遠端入口連進來的裝置（關閉遠端、撤銷裝置時要能中斷）；id／view：共用終端時認連線與「同一頁」（#49）
    const c = { ws, attached: new Set(), remote: !!device, device, id: ++clientSeq, view: '' };
    if (device && revoked.has(device.id)) return ws.terminate(); // 連線途中被撤銷
    clients.add(c);
    send(ws, { t: 'hello', pty: terms.available, ptyMode: ptyInfo.mode, ptyReason: ptyInfo.reason, terms: terms.list() });
    if (device) remoteChanged(); // 清單上的「連線中」
    ws.on('message', async (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      try {
        if (m.t === 'hi') c.view = typeof m.view === 'string' ? m.view.slice(0, 64) : ''; // 連上後的第一則：這一頁的識別
        else if (m.t === 'start' && m.kind === 'shell') {
          // 乾淨的 Terminal（docs/AI/terminal.md）：不經 resolveStart（不挑 agent、不讀登入方式），每次都開新的；cwd 'last'＝上次開新對話的目錄
          await ensureShellPath();
          { const h = testHooks?.beforeStartSpawn?.({ sessionId: null, shell: true }); if (h) await h; } // 測試專用（見 start() 選項註解）；沒傳時不多一個 await
          if (!clients.has(c)) return;
          let cwd = typeof m.cwd === 'string' && m.cwd ? m.cwd : null;
          if (cwd === 'last') cwd = (await state.get()).lastCwd || null;
          if (cwd === 'home') cwd = null; // TermManager 用家目錄
          const t = terms.startShell({ cwd, cols: m.cols, rows: m.rows });
          attachTerm(c, t);
          send(ws, { t: 'started', ref: m.ref, term: termInfo(t), size: sizeFor(t, c) });
          broadcast({ t: 'term', term: termInfo(t) });
          replayTo(c, t, { skipEmpty: true });
        } else if (m.t === 'start') {
          // 同一筆對話正在開（第一次開分頁要等 PATH 補好，可能 1～5 秒）：等它開好再接上同一個，不起第二個 claude（#97）
          while (m.sessionId && starting.has(m.sessionId)) await starting.get(m.sessionId);
          const ex = m.sessionId && terms.bySession(m.sessionId);
          if (ex) { // 已在別處開著：接上同一個終端，不起第二個 claude；也不改 PTY 尺寸（照現有尺寸顯示，見 #49）
            attachTerm(c, ex);
            send(ws, { t: 'started', ref: m.ref, term: termInfo(ex), size: sizeFor(ex, c) });
            replayTo(c, ex, { term: true });
            return;
          }
          let opened = () => {};
          if (m.sessionId) starting.set(m.sessionId, new Promise((r) => { opened = r; }));
          try {
            await ensureShellPath(); // 第一次開分頁時 PATH 可能還在補（#97）
            const cfg = await resolveStart(m, findConv);
            // 一次問完插件開著才告訴 claude 題目檔位置；沒有這個變數時 skill 退回 AskUserQuestion
            const grillOn = registry.switch(await settings.get(), 'grill'); // 只看開關（不看 declOn，B9）：與舊的 isOn 相同
            { const h = testHooks?.beforeStartSpawn?.({ sessionId: m.sessionId || null, shell: false }); if (h) await h; } // 測試專用（見 start() 選項註解）；沒傳時不多一個 await
            if (!clients.has(c)) return; // 等的期間這個前端斷線了：不開（接上一個永遠不會離開的前端會卡住 owner，見 #49）；重連後會重送 start
            // spec 開發指示開的分頁（T-009）：帶模式與編號給 Claude 端的報告守門 hook，不看插件開關（D9）；兩者都沒有時照舊傳 null
            const dev = devmark(m.prefill);
            const env = grillOn || dev ? (id) => ({ ...(grillOn ? { CC_WB_ASK: askFile(id) } : {}), ...(dev ? { CC_WB_SPEC_DEV: `${dev.mode}:${dev.id}` } : {}) }) : null;
            // 同一份 spec 已在實做（T-010 R5、D15、D16）：同專案、同編號、還活著的開發分頁（auto／dev 都算）。
            // 這裡到 terms.start 之間沒有 await，兩個前端同時送出不會都通過
            const other = dev && terms.list().find((x) => x.alive && x.specDev && sameSpec(x, cfg.cwd, dev.id));
            if (other && !m.takeover) return send(ws, { t: 'spec-dev-busy', ref: m.ref, other });
            if (other) { terms.kill(other.id); broadcast({ t: 'term-closed', id: other.id }); } // 轉移：結束舊分頁，新對話靠 spec、Trace、回顧、報告與 git log 接續
            const t = terms.start({ ...cfg, cols: m.cols, rows: m.rows, prefill: m.prefill, env, ...(dev ? { specDev: `${dev.mode}:${dev.id}` } : {}) });
            liveTrack(t);
            attachTerm(c, t);
            if (!m.sessionId) state.update((s) => { s.lastCwd = t.cwd; }).catch(() => {});
            send(ws, { t: 'started', ref: m.ref, term: termInfo(t), size: sizeFor(t, c) });
            broadcast({ t: 'term', term: termInfo(t) });
            replayTo(c, t, { skipEmpty: true });
          } finally { if (m.sessionId) { starting.delete(m.sessionId); opened(); } }
        } else if (m.t === 'attach') {
          const t = terms.get(m.id); if (!t) return send(ws, { t: 'gone', id: m.id });
          attachTerm(c, t);
          replayTo(c, t, { term: true });
        } else if (m.t === 'detach') detachTerm(c, m.id);
        else if (m.t === 'in') {
          const d = String(m.d || '');
          if (isUserInput(d)) takeOver(c, m.id); // xterm 的自動回覆（焦點、游標位置…）不算操作
          terms.write(m.id, d);
        } else if (m.t === 'claim') takeOver(c, m.id);
        else if (m.t === 'size') {
          // 只有 owner 的版面決定 PTY 尺寸；其他前端送來的丟掉（它們的版面變化不可以動到 PTY）
          const t = terms.get(m.id);
          if (t && mayResize(shareOf(t.id), c.id) && terms.resize(m.id, m.cols | 0, m.rows | 0)) pushSize(t);
        } else if (m.t === 'kill') { terms.kill(m.id); broadcast({ t: 'term-closed', id: m.id }); }
      } catch (e) { send(ws, { t: 'error', ref: m.ref, id: m.id, m: String(e?.message || e) }); }
    });
    const bye = () => {
      if (!clients.delete(c)) return;
      for (const id of [...c.attached]) detachTerm(c, id);
      if (device) remoteChanged();
    };
    ws.on('close', bye); ws.on('error', bye);
  });

  if (process.env.CC_DEV) {
    let t = null;
    try { watchers.push(fs.watch(webDir, { recursive: true }, () => { clearTimeout(t); t = setTimeout(() => broadcast({ t: 'reload' }), 150); })); } catch { /* */ }
  }

  await timed('listen', () => listenLocal(server, port));
  // 背景暖對話索引（T-013 AC9.5）：前端第一個清單請求沿用這次掃描。走 convs()（先過 handoffOn 的 touch，快照才不會一出來就過期）；
  // 這時 storeWatch.sync() 已跑完、trustMs 已依監看數量設好。不等、失敗也不影響啟動
  convs().catch(() => {});
  const url = `http://127.0.0.1:${server.address().port}/`;
  ctx.updateSchedule.sync((await settings.get()).updateCheck);
  // 遠端存取：只有明確打開才開遠端入口；開不起來不影響本機功能
  await timed('remote', () => remoteCtl.sync());
  // 回 promise：收掉 tailscale serve（AC5.5）要跑指令，呼叫端在行程結束前要等它（electron/main.js、bin/cc.js）。可重複呼叫。
  let closing = null;
  // waitPty（Electron 結束 App 時帶，#69）：等 PTY 真的結束再 resolve（有上限），與收 tailscale serve 同時進行。
  // 只看第一次呼叫的參數（closing 記住結果），所以 Electron 只能從 finishQuit 呼叫
  const shutdown = ({ waitPty = false, release = false } = {}) => (closing ||= (async () => {
    shuttingDown = true; // 之後排到的開都不做（要在第一個 await 之前設，否則 flush 的空檔裡排到的開會漏網）
    ctx.updateSchedule.sync(false);
    usage.stop();
    offBgSessions();
    stopShellPath();
    // release（R11）：主機模式只放手，不殺終端、不送 kill-all-and-exit；通道 close 不算崩潰
    const ptys = release && hostClient ? Promise.resolve(hostClient.released = true) : waitPty ? terms.killAllAndWait() : terms.killAll();
    killCliQueries(); // 還在跑的 claude 查詢（plugin list、auth status…）整組收掉，不留孤兒行程
    for (const w of watchers) { try { w.close(); } catch { /* */ } }
    storeWatch.close();
    autoNamer.close();
    await flushWithTimeout(usage, 2000); // 監看停止之後、server.close 之前：把還沒寫的使用次數寫掉（吞錯、最多 2 秒）
    server.close();
    const [, left] = await Promise.all([remoteCtl.down().catch(() => {}), ptys]);
    if (release && hostClient) hostClient.close(); // 放手：只關通道，主機與終端留著
    if (left?.pending) console.warn(`[cc] 結束時仍有 ${left.pending} 個 PTY 沒有結束`);
  })());
  process.once('exit', () => { if (!hostClient) terms.killAll(); }); // 主機模式：崩潰或重啟只放手，不送任何東西給主機（R9）
  // cc web --restart（R11）：主機轉來 release，照 shutdown({release:true}) 放手後結束行程（舊 token 隨之失效）
  function onHostRelease() { Promise.resolve().then(() => shutdown({ release: true })).catch(() => {}).finally(() => releaseExit()); }
  if (hostClient) hostClient.onRelease(onHostRelease);
  if (open) openBrowser(url);
  // busyTerms()：進行中的本機終端（同步，electron/main.js 在 before-quit／視窗 close 當下判斷要不要攔，#68）；
  // titled(list)：補上對話標題（終端的 title 在 /clear、continued-in 重綁後是空的）
  const busyTerms = () => terms.busy({ within: BUSY_WITHIN_MS });
  const titled = (list) => Promise.all(list.map(async (t) => {
    if (t.title) return t;
    const c = await Promise.race([findConv(t.sessionId).catch(() => null), new Promise((r) => setTimeout(r, 500, null))]);
    return { ...t, title: (c && c.title) || '' };
  }));
  // terms()／killTerm(id)（同步）：關掉額外視窗時結束它沒有對話紀錄的分頁（electron/main.js，#135）；killTerm 與 WS kill 同一條路
  const killTerm = (id) => { terms.kill(id); broadcast({ t: 'term-closed', id }); };
  bootTimings.total = Math.round((performance.now() - bootT0) * 10) / 10;
  return { url, hasPty: terms.available, server, shutdown, token, remote: remoteCtl, busyTerms, titled, terms: () => terms.list(), termMgr: terms, killTerm, bootTimings }; // termMgr：TermManager 本體（測試直接呼叫 startShell／讀 t.pty 用，T-035 R14）
}

export const RESUME_EMPTY = '這筆對話還沒有可接續的內容（agent 只接續有對話內容的 session），無法開啟；沒有內容的 session 結束後會被 agent 自己刪掉';
async function resolveStart(m, findConv) {
  const se = await settings.get(); const st = await state.get();
  if (m.sessionId) {
    let c = await findConv(m.sessionId);
    if (!c) throw new Error('找不到該對話');
    // 已被 agent 接續到新 session（claude 的 continued-in，store.follow）：開最新那筆，否則會從舊分叉點再長出另一條
    for (let i = 0; i < 5 && c.state === 'recent'; i++) {
      const next = await storeOf(c).follow(c.file); const n = next && next.sessionId !== c.id && (await findConv(next.sessionId));
      if (!n) break; c = n;
    }
    if (c.state !== 'recent') throw new Error('對話已歸檔，請先還原');
    // store 標了 resumable:false（gemini：沒有可接續的內容，--resume 不認它，Q10）：不 spawn、給可讀的原因（#87）
    if (c.resumable === false) throw new Error(RESUME_EMPTY);
    // resume 一律開這筆對話自己的 agent（清單記錄的 agent，#78；缺欄位＝LEGACY_AGENT），不看新對話的預設；那個 agent 沒啟用就拋錯、不 spawn（R13）
    return { ...(await prepared(resumeAgent(c, se), se)), sessionId: c.id, cwd: c.projectCwd || c.cwd, title: c.title };
  }
  let cwd = m.cwd || se.defaultCwd;
  if (cwd === 'last') cwd = st.lastCwd || 'home';
  if (cwd === 'home') cwd = null; // TermManager 會用家目錄
  const pick = (v) => (v && v !== 'default' ? v : null);
  // 新對話框選的 agent（m.agent，沒啟用就拋錯）或預設 agent（defaultAgentOf；一個都沒啟用就拋錯，R13）；model／effort 的預設取該 agent 的 settings.agents[id]
  const id = pickAgent(m.agent, se);
  const pref = se.agents[id] || {};
  return { ...(await prepared(id, se)), cwd, model: pick(m.model || pref.model), effort: pick(m.effort || pref.effort) };
}
// 新對話與 resume 共用：能不能開＋登入方式＋自動壓縮觸發點（CC-74；只有 claude 的設定有這欄，其他 agent 的 launch 不看）
async function prepared(id, se) {
  const L = await withAuth(await launchable(id, se), se);
  const at = se.agents[L.agent]?.autoCompactAt, noRelay = se.agents[L.agent]?.ctxRelay === false;
  return at || noRelay ? { ...L, ...(at ? { autoCompactAt: at } : {}), ...(noRelay ? { ctxRelay: false } : {}) } : L;
}
// 登入方式（T-002 R17）：可以 spawn 時才組環境計畫。未指定＝空計畫、不加任何鍵（cfg 與改動前相同）；
// 選定的 token／key 未就緒＝不 spawn，開一個顯示原因的分頁（authBlocked：前端給「到設定 → Agent」的按鈕），不退回別的方式（D32）
async function withAuth(L, se) {
  if (L.unavailable) return L;
  const plan = await authEnv(L.agent, se, { store: settings });
  if (plan.error) return { ...L, unavailable: plan.error, authBlocked: true };
  if (planEmpty(plan)) return L;
  // 對話裡再跑 claude 時補同一種登入方式（CC-126）；選 account＝空順序，照樣經 childAuth.env 拿掉繼承來的提示（CC-128）
  const ca = agents.get(L.agent)?.childAuth;
  return { ...L, auth: plan, ...(ca ? { childAuth: ca.order(se) } : {}) };
}

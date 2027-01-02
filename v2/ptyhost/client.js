// PTY 主機客戶端（T-035 R5）：啟動主機、等連線檔、握手，並提供同步的 spawnFn 代理接進 TermManager。
// 純邏輯：通道（channel）、行程啟動、檔案讀取、時間都可注入。客戶端只讀連線檔與秘密檔、不寫。
// 通道介面：{ write(line), onLine(cb), onClose(cb), close() }；行以 \n 分隔由預設的 netChannel 處理。
// 只依賴 node: 內建與協定模組、paths.js，不 import pty.js／agents／settings。
import { spawn as nodeSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PTYHOST_DIR } from '../core/paths.js';
import { encode, decode, encodeHandshake, encodeSpawn, encodeAttach } from './protocol.js';

export const READY_POLL_MS = 50;
export const READY_TIMEOUT_MS = 5000;
export const HANDSHAKE_TIMEOUT_MS = 3000;
export const EXIT_NO_PTY = 3; // 同 host.js：node-pty 載不到

const HOST_SCRIPT = fileURLToPath(new URL('./host.js', import.meta.url));
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** CC_PTY_HOST 解析：'1' 啟用主機、'0' 行程內，其他值（含未設）用 defaultMode（'inproc'｜'host'）。退路＝把預設改成 'inproc'。 */
export function resolvePtyMode(envValue, defaultMode = 'inproc') {
  if (envValue === '1') return { mode: 'host', reason: 'env' };
  if (envValue === '0') return { mode: 'inproc', reason: 'env' };
  return { mode: defaultMode === 'host' ? 'host' : 'inproc', reason: 'default' };
}

/** 啟動主機並連上（start() 用）。回 { ok:true, client, hostId, child } 或 { ok:false, reason }。 */
export async function startPtyHost({ serverKind = process.versions.electron ? 'electron' : 'cc-web', launch = launchHost, connect = connectHost, ...rest } = {}) {
  let exitEv = null;
  const { hostId, child } = launch({ serverKind });
  child.on?.('exit', (code, signal) => { exitEv = { code, signal }; });
  // 啟動失敗（execPath 不存在等）以非同步 error 事件回報：沒接住會直接結束伺服器，這裡當成主機已結束、讓等待提早放棄
  child.on?.('error', () => { if (!exitEv) exitEv = { code: null, signal: null }; });
  const r = await connect({ hostId, exitInfo: () => exitEv, kind: serverKind, ...rest });
  return r.ok ? { ok: true, client: r.client, hostId, child } : { ok: false, reason: r.reason };
}

/** 啟動 detached 的純 node 主機行程。回傳 { hostId, child }。 */
export function launchHost({ spawnProc = nodeSpawn, execPath = process.execPath, hostScript = HOST_SCRIPT, idGen = () => crypto.randomBytes(6).toString('hex'), env = process.env, serverKind = null } = {}) {
  const hostId = idGen();
  if (serverKind === 'electron') env = { ...env, ELECTRON_RUN_AS_NODE: '1' }; // Electron 的 execPath 是 Electron 本身，要當純 node 跑
  // 測試殘留檢查（tools/test.mjs）：看到 CC_PTYHOST_TAG 就多帶 --cc-ptyhost-tag=<tag>（只留英數與 . _ -，不含空白與秘密）
  const tag = String(env.CC_PTYHOST_TAG || '').replace(/[^\w.-]/g, '');
  const child = spawnProc(execPath, [hostScript, '--cc-ptyhost', `--cc-ptyhost-id=${hostId}`, ...(tag ? [`--cc-ptyhost-tag=${tag}`] : [])], { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.unref();
  return { hostId, child };
}

/** 每 50ms 讀一次連線檔，出現就回傳內容；上限 5000ms，逾時回 null。exitInfo() 回非 null 代表主機已結束，提早放棄。 */
export async function waitForConn({ read, sleep = defaultSleep, now = Date.now, pollMs = READY_POLL_MS, timeoutMs = READY_TIMEOUT_MS, exitInfo = () => null } = {}) {
  const start = now();
  for (;;) {
    const v = await read();
    if (v) return v;
    if (exitInfo()) return null;
    if (now() - start >= timeoutMs) return null;
    await sleep(pollMs);
  }
}

/** 預設通道：連到主機的 named pipe／unix socket，行以 \n 分隔。 */
export function netChannel(pipe) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipe);
    let buf = ''; let onLine = () => {}; let onClose = () => {}; let closedFired = false;
    const fire = () => { if (!closedFired) { closedFired = true; onClose(); } };
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) onLine(line); }
    });
    sock.on('close', fire);
    sock.on('error', (e) => { if (!sock.connecting && sock.readyState === 'open') return; reject(e); fire(); });
    sock.once('connect', () => resolve({
      write: (line) => { if (!sock.destroyed) sock.write(line + '\n'); },
      onLine: (cb) => { onLine = cb; }, onClose: (cb) => { onClose = cb; },
      close: () => sock.destroy(),
    }));
  });
}

/**
 * 同步代理：spawnFn(bin, args, opts) 立即回傳 {pid,onData,onExit,write,resize,kill}（pid 可晚到，由主機的 pid 訊息補上，
 * 不另外觸發事件；TermManager 在第一次輸出時用 _takePid 補）。額外帶 alive／lastOutAt 快取與 screen 代理。
 */
export function createHostClient({ channel, idGen = () => crypto.randomUUID(), now = Date.now, onReply = () => {} } = {}) {
  const proxies = new Map();
  let lost = false;
  const releaseCbs = []; // onRelease 的回呼
  const crashCbs = []; // onCrash 的回呼（R14）
  let crashEv = null; // 非預期斷線的事件：晚登記的 onCrash 也收得到
  let gotKilled = false; // 收到 killed／kill-all-ack：之後的 close 是預期內的收尾，不算崩潰
  const listWaiters = []; // list() 在等的 resolver（先進先出）
  const ackWaiters = [], killedWaiters = []; // kill-all-ack／killed 在等的 resolver（R9）
  const send = (m) => { try { channel.write(typeof m === 'string' ? m : encode(m)); } catch { /* 通道已斷 */ } };

  const finish = (p, ev) => {
    if (!p.alive) return;
    p.alive = false;
    p._exit = ev;
    for (const cb of p._exitCbs) { try { cb(ev); } catch { /* */ } }
  };

  channel.onLine((line) => {
    const m = decode(line);
    if (!m) return;
    if (m.t === 'handshake-reply') return onReply(m);
    if (m.t === 'list') { // 領養：回應一到就同步替每個終端建代理（之後的 out 才不會落在空窗期被丟掉）
      const w = listWaiters.shift();
      if (w) w(Array.isArray(m.terms) ? m.terms.map((e) => ({ ...e, proxy: adoptTerm(e) })) : []);
      return;
    }
    if (m.t === 'release') { for (const f of releaseCbs.slice()) { try { f(); } catch { /* */ } } return; } // R11：cc web --restart 經主機要求放手
    if (m.t === 'kill-all-ack') { gotKilled = true; for (const f of ackWaiters.splice(0)) f(); return; }
    if (m.t === 'killed') { gotKilled = true; for (const f of killedWaiters.splice(0)) f(Number(m.pending) || 0); return; }
    const p = m.id !== undefined ? proxies.get(String(m.id)) : null;
    if (!p) return;
    switch (m.t) {
      case 'pid': if (Number.isSafeInteger(m.pid) && m.pid > 0) p.pid = m.pid; return;
      case 'out': {
        if (!p.alive) return;
        p.lastOutAt = now(); p.seq = m.seq;
        for (const cb of p._dataCbs) { try { cb(m.data); } catch { /* */ } }
        return;
      }
      case 'snapshot': {
        p._snap = typeof m.text === 'string' ? m.text : ''; p._snapSeq = Number(m.seq) || 0; p.seq = m.seq;
        const w = p._snapWaiters.shift(); if (w) w({ text: p._snap, seq: p._snapSeq });
        return;
      }
      case 'exit': {
        const ev = { exitCode: m.exitCode ?? null };
        if (m.error) ev.error = m.error;
        if (m.signal) ev.signal = m.signal;
        finish(p, ev); return;
      }
      default: return;
    }
  });
  let markClosed; const closed = new Promise((r) => { markClosed = r; });
  channel.onClose(() => {
    lost = true; markClosed();
    const lostIds = [...proxies.values()].filter((p) => p.alive).map((p) => p.id); // 崩潰時還活著的終端（R14）
    for (const f of ackWaiters.splice(0)) f();
    for (const f of killedWaiters.splice(0)) f(undefined); // 沒收到 killed 通道就斷了：呼叫端以送出當下的終端數當 pending
    for (const w of listWaiters.splice(0)) w([]);
    for (const p of proxies.values()) for (const w of p._snapWaiters.splice(0)) w({ text: p._snap, seq: p._snapSeq });
    for (const p of proxies.values()) finish(p, { exitCode: null, error: 'host-lost' });
    // 崩潰（R14）：通道非預期 close——沒收到 killed／kill-all-ack，也不是 released（伺服器自己 shutdown({release:true}) 放手）；終端先標成結束再通知
    // 伺服器還沒掛上回呼就斷線（啟動期間）：記下事件，onCrash 登記時補送
    if (!gotKilled && !api.released) { crashEv = { ids: lostIds }; for (const f of crashCbs.slice()) { try { f(crashEv); } catch { /* */ } } }
  });

  const makeProxy = (id) => {
    const p = {
      // _snapSeq：_snap 那份快照的 seq（seq 是最新輸出的）
      id, pid: undefined, alive: true, lastOutAt: 0, seq: 0, _snap: '', _snapSeq: 0, _exit: null, _dataCbs: [], _exitCbs: [], _snapWaiters: [],
      onData: (cb) => { p._dataCbs.push(cb); },
      onExit: (cb) => { p._exitCbs.push(cb); if (p._exit) { try { cb(p._exit); } catch { /* */ } } },
      write: (data) => { if (p.alive) send({ t: 'write', id, data }); },
      resize: (cols, rows) => { if (p.alive) send({ t: 'resize', id, cols, rows }); },
      meta: (patch) => { if (p.alive && patch && typeof patch === 'object') send({ t: 'meta-update', id, patch }); }, // pid／rebind 後更新主機保存的 meta（GAP-1）
      kill: (signal) => { if (p.alive) send(signal ? { t: 'kill', id, signal } : { t: 'kill', id }); },
      // 關閉分頁：主機收掉 PTY（還活著的話）並刪紀錄、釋放鏡像，之後不再被領養；PTY 已自行結束也要送
      // 待回覆的快照先以快取結束：移除後主機的回覆找不到代理，通道關閉時也不會再清到它（replayTo 的 done 才會跑）
      remove: () => {
        p.removed = true;
        for (const w of p._snapWaiters.splice(0)) w({ text: p._snap, seq: p._snapSeq });
        proxies.delete(id); if (!lost) send({ t: 'remove', id });
      },
      // 向主機要目前的鏡像快照（含 seq）；通道斷了就回最近快取。主機模式的 t.screen 代理用它（R6）
      snapshotSeq: () => new Promise((resolve) => {
        if (lost || p.removed) return resolve({ text: p._snap, seq: p._snapSeq }); // 快取退路：文字與序號來自同一份快照
        p._snapWaiters.push(resolve); send({ t: 'snapshot', id });
      }),
    };
    // t.screen 代理：鏡像在主機端，這裡只快取主機最近一次回的 snapshot（TermManager 目前仍自建本地鏡像）
    p.screen = { write() {}, resize() {}, dispose() {}, snapshot: () => p._snap, requestSnapshot: () => send({ t: 'snapshot', id }) };
    return p;
  };

  const spawnFn = (bin, args, opts = {}) => {
    const id = String(opts.id || idGen()); // opts.id：TermManager 帶自己的終端 id，領養回來才對得上（GAP-1）
    const p = makeProxy(id);
    proxies.set(id, p);
    if (lost) { queueMicrotask(() => finish(p, { exitCode: null, error: 'host-lost' })); return p; }
    send(encodeSpawn(id, { bin, args, env: opts.env, cwd: opts.cwd, cols: opts.cols, rows: opts.rows, meta: opts.meta }));
    return p;
  };
  // 領養：把主機 list 回的一筆終端建成代理（不送 attach；快照用 snapshotSeq 隨時要）。已結束的終端代理直接是 exited 狀態
  function adoptTerm(e) {
    const id = String(e.id);
    let p = proxies.get(id);
    if (!p) { p = makeProxy(id); proxies.set(id, p); }
    p.lastOutAt = Number(e.lastOutAt) || 0; p.seq = Number(e.seq) || 0;
    const pid = e.meta && e.meta.pid; if (Number.isSafeInteger(pid) && pid > 0) p.pid = pid;
    if (e.alive === false) { p.alive = false; p._exit = { exitCode: Number.isInteger(e.exitCode) ? e.exitCode : null }; }
    return p;
  }
  // 向主機要名下終端清單（領養用）：回 [{ id, meta, alive, lastOutAt, seq, proxy }]；通道斷了回空陣列
  const list = () => new Promise((resolve) => {
    if (lost) return resolve([]);
    listWaiters.push(resolve); send({ t: 'list' });
  });
  // 領養（舊介面）：對既有終端 id 建代理並要快照
  const adopt = (id) => {
    id = String(id);
    let p = proxies.get(id);
    if (!p) { p = makeProxy(id); proxies.set(id, p); }
    send(encodeAttach(id));
    return p;
  };
  // cc web 收尾（R9）：送 kill-all-and-exit，等 kill-all-ack、通道 close、waitMs（預設 1 秒）三者先到的一個，不等 PTY；回是否在上限內
  const killAllAndExit = (waitMs = 1000) => {
    if (lost) return Promise.resolve(true);
    let timer;
    const p = Promise.race([
      new Promise((r) => { ackWaiters.push(() => r(true)); }),
      closed.then(() => true),
      new Promise((r) => { timer = setTimeout(() => r(false), waitMs); }),
    ]).finally(() => clearTimeout(timer));
    send({ t: 'kill-all-and-exit' });
    return p;
  };
  // Electron 收尾（R9、#69）：送 kill-all-and-wait，等收到 killed 而且通道 close 才 resolve {pending}；
  // 5000 ms 上限到了就以送出當下的活終端數（count）當 pending
  const killAllAndWait = ({ count, waitMs = 5000 } = {}) => {
    const n = count ?? [...proxies.values()].filter((p) => p.alive).length;
    if (lost) return Promise.resolve({ pending: 0 });
    let timer, pending = null;
    const killed = new Promise((r) => { killedWaiters.push((v) => { pending = v === undefined ? n : v; r(); }); });
    const done = Promise.all([killed, closed]).then(() => ({ pending }));
    send({ t: 'kill-all-and-wait' });
    return Promise.race([done, new Promise((r) => { timer = setTimeout(() => r({ pending: n }), waitMs); })]).finally(() => clearTimeout(timer));
  };
  const onRelease = (cb) => { releaseCbs.push(cb); };
  const onCrash = (cb) => { crashCbs.push(cb); if (crashEv) { try { cb(crashEv); } catch { /* */ } } };
  const api = { released: false, onCrash, spawnFn, adopt, adoptTerm, list, proxies, send, killAllAndExit, killAllAndWait, onRelease, closed, close: () => channel.close(), get lost() { return lost; } };
  return api;
}

/**
 * 延遲代理（R14）：spawnFn 要同步回傳，但主機重起是非同步的。代理先把 write／resize／meta／kill 依序排隊，
 * bind(realPty) 後依序送出；fail(error) 則以 error 結束。onData／onExit 的回呼在 bind 時接上真正的 PTY。pid 晚到：讀取時轉給真正的 PTY。
 */
export function createDeferredPty() {
  let real = null, failed = null, exitEv = null;
  const ops = [], dataCbs = [], exitCbs = [];
  // name 可給多個候選（依序取真正的 PTY 有的第一個）：remove 綁到行程內 node-pty 時退回 kill，排隊重播也照這個規則
  const run = (name, args) => {
    if (real) { try { const n = [].concat(name).find((x) => typeof real[x] === 'function'); if (n) real[n](...args); } catch { /* */ } }
    else if (!failed) ops.push([name, args]);
  };
  const d = {
    get pid() { return real ? real.pid : undefined; },
    get alive() { return real ? real.alive !== false : !failed; },
    get seq() { return real?.seq; },
    onData: (cb) => { if (real) real.onData(cb); else dataCbs.push(cb); },
    onExit: (cb) => { if (real) real.onExit(cb); else if (exitEv) { try { cb(exitEv); } catch { /* */ } } else exitCbs.push(cb); },
    write: (x) => run('write', [x]), resize: (c, r) => run('resize', [c, r]), meta: (p) => run('meta', [p]), kill: (s) => run('kill', s ? [s] : []), remove: () => run(['remove', 'kill'], []),
    bind(p) {
      if (real || failed) return;
      real = p;
      for (const cb of dataCbs.splice(0)) p.onData(cb);
      for (const cb of exitCbs.splice(0)) p.onExit(cb);
      for (const [name, args] of ops.splice(0)) run(name, args);
    },
    fail(error) {
      if (real || failed) return;
      failed = error; exitEv = { exitCode: null, error }; ops.length = 0;
      for (const cb of exitCbs.splice(0)) { try { cb(exitEv); } catch { /* */ } }
    },
  };
  d.screen = { write() {}, resize() {}, dispose() {}, snapshot: () => '' };
  return d;
}

/**
 * 連到主機：等連線檔（5 秒）→ 讀秘密檔 → 連通道 → 握手（3 秒）。回 { ok:true, client, reply } 或 { ok:false, reason }。
 * reason：'no-pty'（主機以結束碼 3 結束）、'host-exited'、'ready-timeout'、'handshake-timeout'、'connect-failed'、主機回的拒絕原因。
 */
export async function connectHost({
  hostId, dir = PTYHOST_DIR,
  readConn = async () => { try { return JSON.parse(await fsp.readFile(path.join(dir, `${hostId}.json`), 'utf8')); } catch { return null; } },
  readSecret = async () => (await fsp.readFile(path.join(dir, `${hostId}.secret`), 'utf8')).trim(),
  connect = netChannel, sleep = defaultSleep, now = Date.now, exitInfo = () => null,
  readyMs = READY_TIMEOUT_MS, handshakeMs = HANDSHAKE_TIMEOUT_MS, kind = 'cc', pid = process.pid, idGen, clientNow,
  setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout,
} = {}) {
  const exited = () => { const e = exitInfo(); return e ? (e.code === EXIT_NO_PTY ? 'no-pty' : 'host-exited') : null; };
  const conn = await waitForConn({ read: readConn, sleep, now, timeoutMs: readyMs, exitInfo });
  if (!conn) return { ok: false, reason: exited() || 'ready-timeout' };
  let secret, channel;
  try { secret = await readSecret(); } catch { return { ok: false, reason: exited() || 'secret-missing' }; }
  try { channel = await connect(conn.pipe); } catch { return { ok: false, reason: exited() || 'connect-failed' }; }
  return new Promise((resolve) => {
    const timer = setTimeoutFn(() => { try { channel.close(); } catch { /* */ } resolve({ ok: false, reason: 'handshake-timeout' }); }, handshakeMs);
    const onReply = (m) => {
      clearTimeoutFn(timer);
      if (m.ok) resolve({ ok: true, client, reply: m });
      else { try { channel.close(); } catch { /* */ } resolve({ ok: false, reason: m.reason || 'rejected' }); }
    };
    const client = createHostClient({ channel, onReply, ...(idGen ? { idGen } : {}), ...(clientNow ? { now: clientNow } : {}) });
    channel.write(encodeHandshake({ secret, role: 'server', kind, pid }));
  });
}

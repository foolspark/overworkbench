// PTY 主機行程本體（T-035 R2／R3）：detached 的純 node 行程，持有 node-pty 與終端鏡像。
// 只依賴 node: 內建、node-pty、termmirror、協定模組、paths.js；不 import pty.js／agents／settings／store／applog／feedback
// （applog→feedback 會帶進 agents，所以日誌用本檔的輕量遮罩包裝，沿用 applog 的 PATTERNS）。
// 啟動：node host.js --cc-ptyhost --cc-ptyhost-id=<hostId>；node-pty 載不到就不建任何檔、以結束碼 3 結束。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { DATA_DIR, PTYHOST_DIR } from '../core/paths.js';
import { createMirror } from '../core/termmirror.js';
import { PROTOCOL_VERSION, encode, decode, canSend } from './protocol.js';

export const EXIT_NO_PTY = 3;
export const HANDSHAKE_TIMEOUT_MS = 3000;
export const IDLE_EXIT_MS = 600000; // R10：沒有 server 接回超過 10 分鐘就收掉
export const KILL_WAIT_MS = 2000;   // 收尾時等 PTY onExit 的上限
export const KILL_FORCE_MS = 1000;  // 補 SIGKILL 後再等的上限
const MASK = '[已遮蔽]';
const PATTERNS = [
  [/([?&]token=)[^&\s"']+/gi, `$1${MASK}`],
  [/(x-cc-token["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, `$1${MASK}`],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${MASK}`],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MASK],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, MASK],
];
const PLAIN_ENV = /^(PATH|HOME|USERPROFILE|TERM|LANG|SHELL|PWD|TMP|TEMP)$/i;

// 主機自己的日誌：LOG_DIR/ptyhost/app.log（不和伺服器搶同一份輪替）。寫入前遮罩，寫不進去就丟掉。
function createHostLog(dir) {
  const file = path.join(dir, 'app.log');
  const secrets = new Set();
  let chain = Promise.resolve();
  const mask = (s) => {
    let t = String(s);
    for (const v of secrets) t = t.split(v).join(MASK);
    for (const [re, to] of PATTERNS) t = t.replace(re, to);
    const home = os.homedir();
    if (home && home.length > 3) t = t.split(home).join('~');
    return t;
  };
  const write = (level, ...args) => {
    const msg = mask(args.map((a) => (a instanceof Error ? (a.stack || a.message).split('\n')[0] : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')).replace(/\r?\n/g, ' ⏎ ');
    const line = `${new Date().toISOString()} ${level} ${msg}\n`;
    chain = chain.then(async () => { await fsp.mkdir(dir, { recursive: true }); await fsp.appendFile(file, line, 'utf8'); }).catch(() => {});
  };
  return { file, write, mask, addSecret: (v) => { if (typeof v === 'string' && v.length >= 8) secrets.add(v); }, flush: () => chain };
}

async function atomicWrite(file, text, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text, mode ? { mode } : undefined);
  await fsp.rename(tmp, file);
}

/**
 * 啟動主機。ptySpawn 是 node-pty 的 spawn（測試注入假的）。回傳 { hostId, pipe, secret, connFile, secretFile, terms, close }。
 * 連線檔 <hostId>.json 在 listen 之後才寫，出現就代表就緒。
 */
export async function startHost({
  hostId, ptySpawn, dir = PTYHOST_DIR, logDir = path.join(DATA_DIR, 'logs', 'ptyhost'), now = Date.now,
  setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout, idleMs = IDLE_EXIT_MS, onExited = () => {},
} = {}) {
  if (!/^[0-9a-f]{12}$/.test(String(hostId || ''))) throw new Error('bad hostId');
  if (typeof ptySpawn !== 'function') throw new Error('no pty');
  const log = createHostLog(logDir);
  await fsp.mkdir(dir, { recursive: true });
  const secret = crypto.randomBytes(32).toString('hex');
  log.addSecret(secret);
  const secretFile = path.join(dir, `${hostId}.secret`);
  const connFile = path.join(dir, `${hostId}.json`);
  await atomicWrite(secretFile, secret, 0o600);
  const secretBuf = Buffer.from(secret);

  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\cc-ptyhost-${hostId}` : path.join(dir, `${hostId}.sock`);
  const terms = new Map(); // id -> { id, pty, mirror, meta, alive, lastOutAt, seq, pid }
  const dying = new Set(); // remove 了但 PTY 還沒 onExit 的終端：不再出現在 list，收尾時仍要再收一次、算進 pending
  let server = null; // 目前的 server 連線
  const conns = new Set();
  const controls = new Set(); // 已通過握手的 control 連線
  const info = { hostId, pid: process.pid, pipe, protocol: PROTOCOL_VERSION, serverKind: null, serverPid: null, lastDisconnectAt: now(), exiting: false };
  // 連線檔寫入排成一條佇列（共用同一個暫存檔，重疊會互相 rename 失敗）；回 true／false 表示這次有沒有寫成
  let connChain = Promise.resolve(true);
  const writeConn = () => {
    connChain = connChain.then(() => atomicWrite(connFile, JSON.stringify(info), 0)).then(() => true, (e) => { log.write('ERROR', 'conn file', e); return false; });
    return connChain;
  };

  const send = (c, msg) => { try { if (c && !c.destroyed) c.write(encode(msg) + '\n'); } catch { /* 連線已斷 */ } };
  const emit = (msg) => send(server && server.sock, msg);

  const doSpawn = (m) => {
    const id = String(m.id);
    const old = terms.get(id);
    if (old && old.alive) return;
    if (info.exiting) return emit({ t: 'exit', id, exitCode: -1, error: 'host-exiting' }); // 收尾已擷取 live 清單：之後建的 PTY 不會被收掉
    const cols = m.cols || 80, rows = m.rows || 24;
    if (!m.cwd || !fs.existsSync(m.cwd)) { log.write('WARN', 'spawn cwd-missing', id, m.cwd); return emit({ t: 'exit', id, exitCode: -1, error: 'cwd-missing' }); }
    for (const [k, v] of Object.entries(m.env || {})) if (!PLAIN_ENV.test(k)) log.addSecret(v);
    let pty;
    try { pty = ptySpawn(m.bin, m.args || [], { name: 'xterm-256color', cols, rows, cwd: m.cwd, env: m.env || {} }); }
    catch (e) { log.write('ERROR', 'spawn-failed', id, e); return emit({ t: 'exit', id, exitCode: -1, error: 'spawn-failed' }); }
    const t = { id, pty, mirror: createMirror({ cols, rows }), meta: m.meta && typeof m.meta === 'object' ? { ...m.meta } : { id }, alive: true, lastOutAt: 0, seq: 0, pid: pty.pid };
    terms.set(id, t);
    log.write('INFO', 'spawn', id);
    if (t.pid) emit({ t: 'pid', id, pid: t.pid });
    pty.onData((data) => {
      try {
        if (!t.alive || t.removed) return;
        if (pty.pid && pty.pid !== t.pid) { t.pid = pty.pid; emit({ t: 'pid', id, pid: t.pid }); } // Windows pid 晚到：事件順序 pid、out
        t.seq += 1; t.lastOutAt = now();
        t.mirror.write(data);
        emit({ t: 'out', id, data, seq: t.seq });
      } catch (e) { log.write('ERROR', 'onData', id, e); }
    });
    pty.onExit((ev) => {
      t.alive = false; dying.delete(t);
      if (t.onDead) t.onDead();
      const e = ev || {};
      const msg = { t: 'exit', id, exitCode: e.exitCode ?? null };
      t.exitCode = msg.exitCode; // 領養清單要帶，新伺服器才還原得出結束訊息
      if (e.signal) msg.signal = e.signal;
      emit(msg);
      log.write('INFO', 'exit', id, msg.exitCode);
    });
  };

  const listMsg = () => ({ t: 'list', terms: [...terms.values()].map((x) => ({ id: x.id, meta: x.meta, alive: x.alive, lastOutAt: x.lastOutAt, seq: x.seq, ...(x.alive ? {} : { exitCode: x.exitCode ?? null }) })) });
  const snap = (t) => ({ t: 'snapshot', id: t.id, text: t.mirror.snapshot(), seq: t.seq });
  const handle = (conn, m) => {
    if (conn.role !== 'server') { // control：list 照回；release-request（R11）轉 release 給目前的 server，沒有 server 就直接回 server-gone
      if (m.t === 'list') send(conn.sock, listMsg());
      else if (m.t === 'release-request') { if (server) send(server.sock, { t: 'release' }); else send(conn.sock, { t: 'server-gone' }); }
      return;
    }
    if (m.t === 'kill-all-and-exit') { send(conn.sock, { t: 'kill-all-ack' }); killAllAndExit(); return; } // 立刻 ack：cc web 不等 PTY
    if (m.t === 'kill-all-and-wait') { killAllAndExit({ reportTo: conn.sock }); return; }
    const t = m.id !== undefined ? terms.get(String(m.id)) : null;
    try {
      switch (m.t) {
        case 'spawn': return doSpawn(m);
        case 'attach': return t ? send(conn.sock, snap(t)) : send(conn.sock, { t: 'exit', id: m.id, exitCode: -1, error: 'no-such-term' });
        case 'write': if (t && t.alive && typeof m.data === 'string') t.pty.write(m.data); return;
        case 'resize': if (t && t.alive) { const c = m.cols | 0, r = m.rows | 0; if (c > 0 && r > 0) { t.pty.resize(c, r); t.mirror.resize(c, r); t.meta = { ...t.meta, cols: c, rows: r }; } } return; // meta 同步：領養用它還原尺寸
        case 'kill': if (t && t.alive) t.pty.kill(m.signal); return;
        case 'remove': { // 分頁關了：收掉 PTY（還活著的話）、刪紀錄、釋放鏡像，之後不再出現在 list
          if (!t) return;
          terms.delete(t.id);
          t.removed = true; // 之後的輸出不再寫進已釋放的鏡像；alive 留到 onExit，收尾流程才看得到沒退出的 PTY
          if (t.alive) { dying.add(t); try { t.pty.kill(); } catch (e) { log.write('ERROR', 'kill', t.id, e); } }
          try { t.mirror.dispose(); } catch { /* */ }
          return;
        }
        case 'meta-update': if (t && m.patch && typeof m.patch === 'object') t.meta = { ...t.meta, ...m.patch }; return;
        case 'list': return send(conn.sock, listMsg());
        case 'snapshot': return t ? send(conn.sock, snap(t)) : undefined;
        default: return;
      }
    } catch (e) { log.write('ERROR', 'handle', m.t, e); } // 單一終端出錯不連帶其他終端
  };

  const onConnection = (sock) => {
    if (info.exiting) return sock.destroy();
    const conn = { sock, authed: false, role: null, mismatch: false };
    conns.add(sock);
    sock.setEncoding('utf8'); // 跨 chunk 保存 UTF-8 解碼狀態：被切開的多位元組字元不會變成替代字元
    let buf = '';
    const timer = setTimeout(() => sock.destroy(), HANDSHAKE_TIMEOUT_MS);
    const drop = () => { clearTimeout(timer); conns.delete(sock); };
    const reject = (reason) => { send(sock, { t: 'handshake-reply', ok: false, reason, protocol: PROTOCOL_VERSION }); sock.end(); };
    const first = (m) => {
      clearTimeout(timer);
      if (!m || m.t !== 'handshake') return sock.destroy(); // 第一則不是 handshake：不回應
      const given = typeof m.secret === 'string' ? Buffer.from(m.secret) : Buffer.alloc(0);
      const okSecret = given.length === secretBuf.length && crypto.timingSafeEqual(given, secretBuf);
      if (!okSecret) return reject('bad-secret');
      if (m.role !== 'server' && m.role !== 'control') return sock.destroy();
      if (m.role === 'server' && server) return reject('busy');
      if (m.protocol !== PROTOCOL_VERSION) { // 連線保持開著，之後只收一則 shutdown；不動連線檔
        conn.mismatch = true;
        log.write('WARN', 'protocol-mismatch', m.protocol);
        return send(sock, { t: 'handshake-reply', ok: false, reason: 'protocol-mismatch', protocol: PROTOCOL_VERSION });
      }
      conn.authed = true; conn.role = m.role;
      if (m.role === 'control') controls.add(conn);
      send(sock, { t: 'handshake-reply', ok: true, protocol: PROTOCOL_VERSION, hostId, pid: process.pid });
      if (m.role === 'server') {
        server = conn;
        cancelIdle();
        info.serverKind = m.serverKind || m.kind || null; info.serverPid = Number.isInteger(m.pid) ? m.pid : null;
        writeConn();
      }
    };
    sock.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = decode(line);
        if (conn.mismatch) { // 版本不相容：雙方只允許 shutdown，其他一律丟掉並關閉連線
          if (m && canSend(m.t, { compatible: false })) killAllAndExit(); else sock.destroy();
          return;
        }
        if (!conn.authed) { first(m); if (!conn.authed) return; continue; }
        if (m) handle(conn, m);
      }
    });
    sock.on('close', () => {
      drop(); controls.delete(conn);
      if (server === conn) {
        server = null; info.serverKind = null; info.serverPid = null; info.lastDisconnectAt = now();
        // R9：先寫好連線檔（serverPid null、lastDisconnectAt 現在），之後才通知 control 連線 server-gone
        // 寫入失敗就不送：server-gone 代表連線檔已更新（cc web --restart 等不到會逾時放棄，不會讀到舊的 serverPid）
        if (!info.exiting) { armIdle(); writeConn().then((ok) => { if (ok) for (const c of controls) send(c.sock, { t: 'server-gone' }); }); }
      }
    });
    sock.on('error', () => {});
  };

  // R10：閒置計時。起點是最後一條 server 連線斷開（或主機啟動）；server 握手成功就取消；control 不影響。
  let idleTimer = null;
  const cancelIdle = () => { if (idleTimer) { clearTimeoutFn(idleTimer); idleTimer = null; } };
  const armIdle = () => {
    if (info.exiting) return;
    cancelIdle();
    idleTimer = setTimeoutFn(() => { idleTimer = null; log.write('INFO', 'idle-exit'); killAllAndExit(); }, idleMs);
    if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
  };

  // kill-all-and-exit：先把 exiting 寫進連線檔，再殺光名下 PTY（等 onExit，上限 KILL_WAIT_MS），最後刪檔並結束。冪等。
  // R9：時序照 B3——等 onExit 2000 ms，還沒結束的補 SIGKILL（Windows 只送 SIGHUP）再等 1000 ms。
  // reportTo：kill-all-and-wait 的要求端；收尾前回 {t:'killed', pending:n}（n＝最後仍未 onExit 的終端數）並等寫出
  let exitedFlag = false; let started = false; let resolveExited;
  const exited = new Promise((r) => { resolveExited = r; });
  const waitDead = (list, ms) => Promise.all(list.map((t) => new Promise((res) => {
    if (!t.alive) return res();
    const timer = setTimeout(res, ms); timer.unref();
    t.onDead = () => { clearTimeout(timer); res(); };
  })));
  const killAllAndExit = ({ reportTo = null } = {}) => {
    if (started) return exited;
    started = true;
    (async () => {
      info.exiting = true;
      cancelIdle();
      log.write('INFO', reportTo ? 'kill-all-and-wait' : 'kill-all-and-exit');
      await writeConn();
      const live = [...terms.values(), ...dying].filter((t) => t.alive);
      const first = waitDead(live, KILL_WAIT_MS);
      for (const t of live) { try { t.pty.kill(); } catch (e) { log.write('ERROR', 'kill', t.id, e); } }
      await first;
      const stuck = live.filter((t) => t.alive);
      if (stuck.length && process.platform !== 'win32') {
        const second = waitDead(stuck, KILL_FORCE_MS);
        for (const t of stuck) { try { t.pty.kill('SIGKILL'); } catch { /* */ } }
        await second;
      }
      if (reportTo) {
        const pending = live.filter((t) => t.alive).length;
        await new Promise((r) => { const tm = setTimeout(r, 500); tm.unref(); try { reportTo.write(encode({ t: 'killed', pending }) + '\n', () => r()); } catch { r(); } });
      }
      for (const t of terms.values()) { try { t.mirror.dispose(); } catch { /* */ } }
      for (const s of conns) s.destroy();
      await new Promise((r) => srv.close(() => r()));
      await Promise.all([connFile, secretFile, pipe].map((f) => (process.platform === 'win32' && f === pipe ? null : fsp.rm(f, { force: true }))));
      exitedFlag = true;
      log.write('INFO', 'host exit');
      await log.flush();
      try { onExited(); } catch { /* */ }
    })().catch((e) => log.write('ERROR', 'kill-all-and-exit', e)).finally(() => resolveExited());
    return exited;
  };

  const srv = net.createServer(onConnection);
  if (process.platform !== 'win32') await fsp.rm(pipe, { force: true });
  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(pipe, res); });
  await writeConn(); // listen 之後才寫：連線檔出現＝就緒
  armIdle();
  log.write('INFO', 'host started', hostId);
  return { hostId, pipe, secret, connFile, secretFile, terms, log, info, close: killAllAndExit, killAllAndExit, exited, isExited: () => exitedFlag };
}

async function loadNodePty() {
  try {
    const spec = process.env.CC_PTYHOST_PTY_MODULE; // 測試注入假 PTY 模組
    const m = await import(spec ? pathToFileURL(path.resolve(spec)).href : '@lydell/node-pty');
    return m.spawn || (m.default && m.default.spawn) || null;
  } catch { return null; }
}

export async function main(argv = process.argv.slice(2)) {
  if (!argv.includes('--cc-ptyhost')) return;
  const hostId = (argv.find((a) => a.startsWith('--cc-ptyhost-id=')) || '').slice('--cc-ptyhost-id='.length);
  const ptySpawn = await loadNodePty();
  if (!ptySpawn) process.exit(EXIT_NO_PTY); // 載不到 node-pty：不建任何檔
  // 設防：uncaughtException 只記 log、繼續執行；啟動完成前的例外先暫存，host 建好再補寫
  let host; const early = [];
  const onErr = (tag) => (e) => { if (host) host.log.write('ERROR', tag, e); else early.push([tag, e]); };
  process.on('uncaughtException', onErr('uncaughtException'));
  process.on('unhandledRejection', onErr('unhandledRejection'));
  try { host = await startHost({ hostId, ptySpawn, onExited: () => process.exit(0) }); } catch { process.exit(1); }
  for (const [tag, e] of early) host.log.write('ERROR', tag, e);
}

const self = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (self) main();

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
import { PROTOCOL_VERSION, encode, decode } from './protocol.js';

export const EXIT_NO_PTY = 3;
export const HANDSHAKE_TIMEOUT_MS = 3000;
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
export async function startHost({ hostId, ptySpawn, dir = PTYHOST_DIR, logDir = path.join(DATA_DIR, 'logs', 'ptyhost'), now = Date.now } = {}) {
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
  let server = null; // 目前的 server 連線
  const conns = new Set();
  const info = { hostId, pid: process.pid, pipe, protocol: PROTOCOL_VERSION, serverKind: null, serverPid: null, lastDisconnectAt: now(), exiting: false };
  const writeConn = () => atomicWrite(connFile, JSON.stringify(info), 0).catch((e) => log.write('ERROR', 'conn file', e));

  const send = (c, msg) => { try { if (c && !c.destroyed) c.write(encode(msg) + '\n'); } catch { /* 連線已斷 */ } };
  const emit = (msg) => send(server && server.sock, msg);

  const doSpawn = (m) => {
    const id = String(m.id);
    const old = terms.get(id);
    if (old && old.alive) return;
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
        if (!t.alive) return;
        if (pty.pid && pty.pid !== t.pid) { t.pid = pty.pid; emit({ t: 'pid', id, pid: t.pid }); } // Windows pid 晚到：事件順序 pid、out
        t.seq += 1; t.lastOutAt = now();
        t.mirror.write(data);
        emit({ t: 'out', id, data, seq: t.seq });
      } catch (e) { log.write('ERROR', 'onData', id, e); }
    });
    pty.onExit((ev) => {
      t.alive = false;
      const e = ev || {};
      const msg = { t: 'exit', id, exitCode: e.exitCode ?? null };
      if (e.signal) msg.signal = e.signal;
      emit(msg);
      log.write('INFO', 'exit', id, msg.exitCode);
    });
  };

  const snap = (t) => ({ t: 'snapshot', id: t.id, text: t.mirror.snapshot(), seq: t.seq });
  const handle = (conn, m) => {
    if (conn.role !== 'server') return; // control 的 release-request 由後續切片處理
    const t = m.id !== undefined ? terms.get(String(m.id)) : null;
    try {
      switch (m.t) {
        case 'spawn': return doSpawn(m);
        case 'attach': return t ? send(conn.sock, snap(t)) : send(conn.sock, { t: 'exit', id: m.id, exitCode: -1, error: 'no-such-term' });
        case 'write': if (t && t.alive && typeof m.data === 'string') t.pty.write(m.data); return;
        case 'resize': if (t && t.alive) { const c = m.cols | 0, r = m.rows | 0; if (c > 0 && r > 0) { t.pty.resize(c, r); t.mirror.resize(c, r); } } return;
        case 'kill': if (t && t.alive) t.pty.kill(m.signal); return;
        case 'meta-update': if (t && m.patch && typeof m.patch === 'object') t.meta = { ...t.meta, ...m.patch }; return;
        case 'list': return send(conn.sock, { t: 'list', terms: [...terms.values()].map((x) => ({ id: x.id, meta: x.meta, alive: x.alive, lastOutAt: x.lastOutAt, seq: x.seq })) });
        case 'snapshot': return t ? send(conn.sock, snap(t)) : undefined;
        default: return;
      }
    } catch (e) { log.write('ERROR', 'handle', m.t, e); } // 單一終端出錯不連帶其他終端
  };

  const onConnection = (sock) => {
    const conn = { sock, authed: false, role: null };
    conns.add(sock);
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
      if (m.protocol !== PROTOCOL_VERSION) return reject('protocol-mismatch');
      conn.authed = true; conn.role = m.role;
      send(sock, { t: 'handshake-reply', ok: true, protocol: PROTOCOL_VERSION, hostId, pid: process.pid });
      if (m.role === 'server') {
        server = conn;
        info.serverKind = m.serverKind || m.kind || null; info.serverPid = Number.isInteger(m.pid) ? m.pid : null;
        writeConn();
      }
    };
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = decode(line);
        if (!conn.authed) { first(m); if (!conn.authed) return; continue; }
        if (m) handle(conn, m);
      }
    });
    sock.on('close', () => {
      drop();
      if (server === conn) { server = null; info.serverKind = null; info.serverPid = null; info.lastDisconnectAt = now(); writeConn(); }
    });
    sock.on('error', () => {});
  };

  const srv = net.createServer(onConnection);
  if (process.platform !== 'win32') await fsp.rm(pipe, { force: true });
  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(pipe, res); });
  await writeConn(); // listen 之後才寫：連線檔出現＝就緒

  const close = async () => {
    for (const t of terms.values()) { if (t.alive) { try { t.pty.kill(); } catch { /* 已結束 */ } } try { t.mirror.dispose(); } catch { /* */ } }
    for (const s of conns) s.destroy();
    await new Promise((r) => srv.close(() => r()));
    await Promise.all([connFile, secretFile, pipe].map((f) => (process.platform === 'win32' && f === pipe ? null : fsp.rm(f, { force: true }))));
    await log.flush();
  };
  log.write('INFO', 'host started', hostId);
  return { hostId, pipe, secret, connFile, secretFile, terms, log, close };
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
  let host;
  try { host = await startHost({ hostId, ptySpawn }); } catch { process.exit(1); }
  process.on('uncaughtException', (e) => host.log.write('ERROR', 'uncaughtException', e));
}

const self = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (self) main();

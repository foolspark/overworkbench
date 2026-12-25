// codex 的即時狀態：連本機共用的 app-server daemon（$CODEX_HOME/app-server-control/app-server-control.sock，WebSocket over unix socket），
// 用 thread id（＝分頁的 sessionId）追蹤。codex-cli 0.174.0 實測：不必訂閱就收得到 thread/status/changed（含 waitingOnApproval）；
// app-server 是 experimental。TUI 帶 -c 啟動時用自己內建的 server，daemon 只會回 notLoaded → 沒有狀態、前端照舊依輸出推測。
// 只讀：只送 initialize 與 thread/read，不回應 server request、不啟動 daemon。Windows 經 CLI proxy 連線。
// 細節見 docs/AI/livestatus.md「codex」。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import { Duplex } from 'node:stream';
import { cliCommand } from '../acctkit.js';
import { spawnTracked, killTree } from '../../cliquery.js';
import { codexHome } from './store.js';

const FLAGS = ['waitingOnApproval', 'waitingOnUserInput'];
const MAX_BACKOFF_TICKS = 30; // pollMs 2 秒＝最長約 1 分鐘試一次
export const socketOf = (home = codexHome()) => path.join(home, 'app-server-control', 'app-server-control.sock');

// Node 的 Windows net.connect 使用 named pipe；由 Codex 自己連 AF_UNIX，保留原始 WebSocket bytes。
export function proxyConnection(bin, sock) {
  const c = cliCommand(bin, ['app-server', 'proxy', '--sock', sock]);
  if (!c) throw new Error('沒有可用的 Codex proxy 指令');
  const child = spawnTracked(c.cmd, c.argv, { stdio: ['pipe', 'pipe', 'ignore'], ...(c.verbatim ? { windowsVerbatimArguments: true } : {}) });
  const stream = new Duplex({
    read() { child.stdout.resume(); },
    write(chunk, encoding, done) { child.stdin.write(chunk, encoding, done); },
    final(done) { child.stdin.end(done); },
    destroy(error, done) { killTree(child); child.stdin.destroy(); child.stdout.destroy(); done(error); },
  });
  child.stdout.on('data', (chunk) => { if (!stream.push(chunk)) child.stdout.pause(); });
  child.stdout.on('end', () => stream.push(null));
  child.stdout.on('error', (e) => stream.destroy(e));
  child.stdin.on('error', (e) => stream.destroy(e));
  child.on('error', (e) => stream.destroy(e));
  child.on('exit', () => stream.destroy());
  return stream;
}

/** ThreadStatus → live（四欄由 TermManager.setLive 投影）；null＝不知道（notLoaded、認不出來） */
export function parseStatus(s) {
  const of = (status, raw) => Object.freeze({ status, raw, name: null, nameSource: null });
  if (s?.type === 'idle') return of('idle', 'idle');
  if (s?.type === 'systemError') return of(null, 'systemError');
  if (s?.type !== 'active') return null;
  const flag = FLAGS.find((f) => s.activeFlags?.includes(f));
  return flag ? of('waiting', flag) : of('busy', 'active');
}

/**
 * @param {{ onChange: (threadId: string, v: object|null) => void, socketPath?: () => string, pollMs?: number, timeoutMs?: number }} o
 *   timeoutMs：連線、initialize、thread/read 等回應的上限；超過就當 daemon 卡住，斷線（推 null）等下一輪重連
 *   getBin：Windows proxy 使用的已偵測 CLI；停用期間不呼叫
 */
export function createLiveWatch({ onChange, socketPath = socketOf, pollMs = 2000, timeoutMs = 5000, platform = process.platform, getBin = async () => process.env.CC_CODEX_BIN } = {}) {
  const tracked = new Map(); // thread id → { value, seq, reading }
  let ws = null, ready = false, running = false, timer = null, nextId = 0, openedAt = 0;
  let connecting = null;
  let fails = 0, skip = 0; // Windows 每次嘗試都開行程：連不上時間隔倍增，上限 MAX_BACKOFF_TICKS 輪
  const waiting = new Map(); // request id → { done, at }

  const set = (id, v) => {
    const e = tracked.get(id); if (!e) return;
    e.seq++;
    if (e.value?.raw === v?.raw && e.value?.status === v?.status) return;
    e.value = v; onChange(id, v);
  };
  const send = (method, params, done) => {
    const id = ++nextId;
    waiting.set(id, { done, at: Date.now() });
    ws.send(JSON.stringify({ id, method, params }));
  };
  // 追蹤當下與輪詢時問一次（接上之前的事件收不到）；問的期間有通知進來就丟掉這份舊回應。
  // 同一個 thread 上一次還沒回就不再問（daemon 卡住時不累積），卡太久由 tick 斷線
  const read = (threadId) => {
    const e = tracked.get(threadId); if (!e || !ready || e.reading) return;
    const seq = e.seq;
    e.reading = true;
    send('thread/read', { threadId }, (m) => {
      e.reading = false;
      if (tracked.get(threadId) === e && e.seq === seq) set(threadId, parseStatus(m.result?.thread?.status));
    });
  };
  const onMessage = (data) => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m.method === undefined) { const w = waiting.get(m.id); waiting.delete(m.id); w?.done(m); return; }
    if (m.method === 'thread/status/changed') set(m.params?.threadId, parseStatus(m.params?.status));
    else if (m.method === 'thread/started') set(m.params?.thread?.id, parseStatus(m.params?.thread?.status));
    else if (m.method === 'thread/closed') set(m.params?.threadId, null);
  };
  // 斷線（daemon 結束、卡住、停用、沒有要追蹤的）：所有追蹤中的值變 null，前端退回依輸出推測
  const drop = () => {
    connecting = null;
    const old = ws; ws = null; ready = false; waiting.clear();
    for (const e of tracked.values()) e.reading = false;
    old?.terminate();
    for (const id of tracked.keys()) set(id, null);
  };
  const connect = async () => {
    if (ws || connecting || !running || !tracked.size) return;
    const sock = socketPath();
    let bin;
    if (platform === 'win32') {
      skip = Math.min(2 ** fails++, MAX_BACKOFF_TICKS) - 1;
      const attempt = {}; connecting = attempt;
      try { bin = await getBin(); } catch { /* 下一輪再試 */ }
      if (connecting !== attempt) return;
      connecting = null;
      if (!bin || !running || !tracked.size) return;
    } else if (!fs.existsSync(sock)) return;
    let c;
    try { c = new WebSocket('ws://localhost/', { createConnection: () => platform === 'win32' ? proxyConnection(bin, sock) : net.connect(sock), perMessageDeflate: false, handshakeTimeout: timeoutMs }); }
    catch { return; }
    ws = c; openedAt = Date.now();
    c.on('error', () => { /* close 接著收尾 */ });
    c.on('close', () => { if (ws === c) drop(); });
    c.on('message', (d) => { if (ws === c) onMessage(d); });
    c.on('open', () => {
      if (ws !== c) return;
      send('initialize', { clientInfo: { name: 'overworkbench', version: '1' } }, (m) => {
        if (m.error) return drop();
        c.send(JSON.stringify({ method: 'initialized' }));
        ready = true; fails = 0; skip = 0;
        for (const id of tracked.keys()) read(id);
      });
    });
  };
  // 卡住：連上了但 initialize 遲遲沒好，或有請求等太久 → 斷線，下一輪重連
  const stuck = (now) => (ws && !ready && now - openedAt > timeoutMs) || [...waiting.values()].some((w) => now - w.at > timeoutMs);
  const tick = () => {
    if (stuck(Date.now())) { drop(); return; }
    if (ready) for (const id of tracked.keys()) read(id);
    else if (ws || connecting) return;
    else if (skip > 0) skip--;
    else connect();
  };

  return {
    track(threadId) { if (!threadId) return; tracked.set(threadId, { value: null, seq: 0, reading: false }); if (ready) return read(threadId); fails = 0; skip = 0; connect(); },
    untrack(threadId) { tracked.delete(threadId); if (!tracked.size) drop(); },
    start() {
      if (running) return;
      running = true;
      timer = setInterval(tick, pollMs); timer.unref?.();
      connect();
    },
    stop() { running = false; clearInterval(timer); fails = 0; skip = 0; drop(); },
    get(threadId) { return tracked.get(threadId)?.value || null; },
  };
}

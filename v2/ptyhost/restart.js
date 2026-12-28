// cc web --restart（T-035 R11）：用 control 角色連上 cc-web 主機、要求舊伺服器放手，等主機回 server-gone 後在同一個 CLI 行程起新伺服器，只領養這台主機。
// 純邏輯：連線、起伺服器、計時器、日誌都可注入。失敗回數字 1；成功回 null，起好的 server 經 onServer 交給呼叫端。
// 只依賴 node: 內建、協定模組、client.js 的 netChannel、paths.js；不 import pty.js／agents／settings。
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PTYHOST_DIR } from '../core/paths.js';
import { decode, encode, encodeHandshake } from './protocol.js';
import { netChannel, HANDSHAKE_TIMEOUT_MS } from './client.js';
import { pidAlive } from './adopt.js';

export const RESTART_TIMEOUT_MS = 15000;

/** 找 cc-web 主機：serverKind 是 'cc-web'、exiting 不是 true、pid 還活著。回 [{ hostId, info }]，依 hostId 排序。 */
export async function findCcWebHosts({ dir = PTYHOST_DIR, isAlive = pidAlive } = {}) {
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((f) => f.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const f of names.sort()) {
    let info = null;
    try { info = JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8')); } catch { continue; }
    if (!info || typeof info !== 'object') continue;
    if (info.serverKind !== 'cc-web' || info.exiting === true || !isAlive(info.pid)) continue;
    out.push({ hostId: f.slice(0, -5), info });
  }
  return out;
}

/**
 * 預設的 control 連線：讀連線檔與秘密檔 → 連通道 → 握手（role:'control'）。
 * 回 { ok:true, channel }（channel 已通過握手，介面 { write(line), onLine(cb), onClose(cb), close() }）或 { ok:false, reason }。
 */
export async function connectControl({ hostId, info, dir = PTYHOST_DIR, openChannel = netChannel, handshakeMs = HANDSHAKE_TIMEOUT_MS } = {}) {
  let secret, channel;
  try { secret = (await fsp.readFile(path.join(dir, `${hostId}.secret`), 'utf8')).trim(); } catch { return { ok: false, reason: 'secret-missing' }; }
  try { channel = await openChannel(info.pipe); } catch { return { ok: false, reason: 'connect-failed' }; }
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (done) return; done = true; try { channel.close(); } catch { /* */ } resolve({ ok: false, reason: 'handshake-timeout' }); }, handshakeMs);
    channel.onClose(() => { if (done) return; done = true; clearTimeout(timer); resolve({ ok: false, reason: 'closed' }); });
    channel.onLine((line) => {
      const m = decode(line);
      if (done || !m || m.t !== 'handshake-reply') return;
      done = true; clearTimeout(timer);
      if (m.ok) resolve({ ok: true, channel });
      else { try { channel.close(); } catch { /* */ } resolve({ ok: false, reason: m.reason || 'rejected' }); }
    });
    channel.write(encodeHandshake({ secret, role: 'control', pid: process.pid }));
  });
}

/**
 * 重啟 cc web 的伺服器（PTY 主機與終端留著）。
 * connect({ hostId, info, dir })：回 { ok, channel } 或 { ok:false, reason }（預設 connectControl）；
 * start：伺服器的 start()；timers：{ setTimeout, clearTimeout }（假時鐘用）；log：輸出一行；onServer(server)：成功時拿到 start() 的回傳。
 * 回 1＝失敗（呼叫端 process.exit(1)）；回 null＝成功（呼叫端不 exit、掛訊號處理）。
 */
export async function restartWeb({
  ptyhostDir = PTYHOST_DIR, connect = (a) => connectControl(a), start, timers = { setTimeout, clearTimeout }, log = console.log,
  timeoutMs = RESTART_TIMEOUT_MS, isAlive = pidAlive, onServer = () => {},
} = {}) {
  const hosts = await findCcWebHosts({ dir: ptyhostDir, isAlive });
  if (!hosts.length) {
    log('找不到執行中的 cc web PTY 主機（沒有用 cc web 啟動的伺服器，或主機已結束）。先用「cc web」啟動，再執行 cc web --restart。');
    return 1;
  }
  if (hosts.length > 1) {
    log(`找到 ${hosts.length} 台 cc web PTY 主機，無法判斷要重啟哪一台：`);
    for (const h of hosts) log(`  hostId=${h.hostId}  pid=${h.info.pid}  lastDisconnectAt=${h.info.lastDisconnectAt ?? '-'}`);
    return 1;
  }
  const { hostId, info } = hosts[0];

  const c = await connect({ hostId, info, dir: ptyhostDir }).catch((e) => ({ ok: false, reason: String((e && e.message) || e) }));
  if (!c || !c.ok) { log(`連不上 PTY 主機 ${hostId}（${(c && c.reason) || 'unknown'}）。`); return 1; }
  const channel = c.channel;

  // 先掛好監聽再送 release-request：server-gone 一定在主機寫好連線檔之後才送
  let timer;
  const gone = await new Promise((resolve) => {
    timer = timers.setTimeout(() => resolve(false), timeoutMs);
    channel.onLine((line) => { const m = decode(line); if (m && m.t === 'server-gone') resolve(true); });
    channel.onClose(() => resolve(false));
    try { channel.write(encode({ t: 'release-request' })); } catch { resolve(false); }
  });
  timers.clearTimeout(timer);
  try { channel.close(); } catch { /* */ }
  if (!gone) { log(`舊伺服器沒有在 ${Math.round(timeoutMs / 1000)} 秒內放手，已放棄（沒有啟動新伺服器）。`); return 1; }

  try {
    const server = await start({ adoptHostId: hostId, open: true });
    onServer(server);
    log(`已重啟伺服器並接回 PTY 主機 ${hostId}${server && server.url ? `：${server.url}` : ''}\n  舊頁面的 token 已失效，請重新載入（新頁面已開啟）。\n  (Ctrl+C 結束)`);
    return null;
  } catch (e) {
    log(`啟動新伺服器失敗：${(e && e.message) || e}`);
    return 1;
  }
}

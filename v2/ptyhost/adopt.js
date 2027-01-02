// 伺服器啟動時的領養（T-035 R7）：處理 PTYHOST_DIR 裡既有的主機，完成後才 listen、送 hello。
// 流程：清失效檔 → 沒人連又版本不相容的送凍結 shutdown 並等 close → 其餘相容、沒人連、沒在結束的依 lastDisconnectAt 由大到小逐台握手，
// 第一台成功的就領養（回 list）。連線、時鐘、檔案、行程檢查都可注入；只依賴 node: 內建與協定模組、client.js、paths.js。
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PTYHOST_DIR } from '../core/paths.js';
import { PROTOCOL_VERSION, decode, encodeHandshake, encodeShutdown } from './protocol.js';
import { connectHost, netChannel, HANDSHAKE_TIMEOUT_MS } from './client.js';

export const SHUTDOWN_WAIT_MS = 5000; // 等不相容主機的通道 close 的上限（主機有 3 秒握手計時，正常很快就關）

/** 行程還在不在：kill(pid, 0)；EPERM 代表存在但不是我們的。 */
export function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const defaultIO = (dir) => ({
  async list() { try { return (await fsp.readdir(dir)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch { return []; } },
  async readConn(id) { try { return JSON.parse(await fsp.readFile(path.join(dir, `${id}.json`), 'utf8')); } catch { return null; } },
  async readSecret(id) { return (await fsp.readFile(path.join(dir, `${id}.secret`), 'utf8')).trim(); },
  async remove(id) { await Promise.all([`${id}.json`, `${id}.secret`, `${id}.sock`].map((f) => fsp.rm(path.join(dir, f), { force: true }).catch(() => {}))); },
});

/** 對版本不相容的主機：握手（收 mismatch 回覆）→ 送凍結 shutdown → 等通道 close（上限 SHUTDOWN_WAIT_MS）。回 true＝已 close。 */
export async function shutdownIncompatible(entry, { io, openChannel, setTimeoutFn, clearTimeoutFn, log }) {
  let channel;
  try { channel = await openChannel(entry.info.pipe); } catch { return false; }
  let secret; try { secret = await io.readSecret(entry.hostId); } catch { try { channel.close(); } catch { /* */ } return false; }
  return new Promise((resolve) => {
    let done = false; let timer;
    const end = (v) => { if (done) return; done = true; clearTimeoutFn(timer); resolve(v); };
    timer = setTimeoutFn(() => { try { channel.close(); } catch { /* */ } end(false); }, SHUTDOWN_WAIT_MS);
    channel.onClose(() => end(true));
    channel.onLine((line) => {
      const m = decode(line);
      if (!m || m.t !== 'handshake-reply') return;
      if (m.ok) { try { channel.close(); } catch { /* */ } return; } // 其實相容：不送 shutdown，直接放手
      channel.write(encodeShutdown());
      log(`不相容的 PTY 主機 ${entry.hostId}：已送 shutdown`);
    });
    channel.write(encodeHandshake({ secret, role: 'server', kind: 'cc', pid: process.pid }));
  });
}

/**
 * 找一台主機領養。回 { ok:true, client, hostId, terms:[{id,meta,alive,lastOutAt,seq,proxy}] } 或 { ok:false, reason }。
 * adoptHostId（R11）：只試那一台，跳過「沒人連」判斷，以握手結果為準。
 */
export async function adoptHost({
  dir = PTYHOST_DIR, adoptHostId = null, io = defaultIO(dir), isAlive = pidAlive, openChannel = netChannel, connect = connectHost,
  setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout, handshakeMs = HANDSHAKE_TIMEOUT_MS, log = () => {}, kind, now = Date.now,
} = {}) {
  const ids = await io.list();
  const entries = [];
  for (const hostId of ids) {
    if (adoptHostId && hostId !== adoptHostId) continue;
    const info = await io.readConn(hostId);
    if (!info || typeof info !== 'object') continue;
    if (!isAlive(info.pid)) { await io.remove(hostId); log(`清除失效的 PTY 主機檔 ${hostId}`); continue; }
    entries.push({ hostId, info });
  }
  const free = (e) => e.info.serverPid == null || !isAlive(e.info.serverPid);
  const compat = (e) => e.info.protocol === PROTOCOL_VERSION;

  if (!adoptHostId) { // 版本不相容又沒人連的：送凍結 shutdown、等 close（逐台，之後才挑領養對象）
    for (const e of entries.filter((x) => !compat(x) && free(x))) {
      const closed = await shutdownIncompatible(e, { io, openChannel, setTimeoutFn, clearTimeoutFn, log }).catch(() => false);
      log(`不相容的 PTY 主機 ${e.hostId}：${closed ? '已關閉' : '沒有在時限內關閉'}`);
    }
  }
  const candidates = (adoptHostId ? entries : entries.filter((e) => compat(e) && free(e) && !e.info.exiting))
    .sort((a, b) => (Number(b.info.lastDisconnectAt) || 0) - (Number(a.info.lastDisconnectAt) || 0));

  const skipped = [];
  let lastReason = 'no-candidate';
  for (let i = 0; i < candidates.length; i++) {
    const e = candidates[i];
    const r = await connect({
      hostId: e.hostId, dir, readConn: async () => e.info, readSecret: () => io.readSecret(e.hostId), connect: openChannel,
      handshakeMs, setTimeoutFn, clearTimeoutFn, now, ...(kind ? { kind } : {}),
    });
    if (r.ok) {
      const terms = await new Promise((resolve) => {
        const timer = setTimeoutFn(() => resolve(null), handshakeMs);
        r.client.list().then((v) => { clearTimeoutFn(timer); resolve(v); });
      });
      if (!terms) { try { r.client.close(); } catch { /* */ } skipped.push(e.hostId); lastReason = 'list-timeout'; log(`略過 PTY 主機 ${e.hostId}（list 逾時）`); continue; }
      for (const o of candidates.slice(i + 1)) skipped.push(o.hostId);
      if (skipped.length) log(`領養 PTY 主機 ${e.hostId}；略過 ${skipped.join('、')}`);
      else log(`領養 PTY 主機 ${e.hostId}`);
      return { ok: true, client: r.client, hostId: e.hostId, terms };
    }
    lastReason = r.reason;
    if (r.reason === 'connect-failed') { await io.remove(e.hostId); log(`PTY 主機 ${e.hostId} 連不上（pipe 不存在或被拒），已刪除連線檔`); }
    else { skipped.push(e.hostId); log(`略過 PTY 主機 ${e.hostId}（${r.reason}）`); }
  }
  // 沒領到：只在有被略過、沒試到的相容主機時才記（它們等閒置逾時）
  if (!candidates.length || skipped.length) log(`沒有可領養的 PTY 主機${skipped.length ? `；略過 ${skipped.join('、')}` : ''}`);
  return { ok: false, reason: lastReason };
}

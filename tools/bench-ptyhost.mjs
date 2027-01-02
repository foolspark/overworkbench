// bench-ptyhost.mjs — PTY 主機原型量測（T-035 S4）。由 tools/bench.mjs --ptyhost 以子行程呼叫，不可被 v2/test import。
// 用法：CC_HOME=<拋棄式資料夾> node tools/bench-ptyhost.mjs [--samples=N] [--survival-runs=N] [--mem-samples=N]
// 一律用 node 回聲假腳本（tools/bench-echo.cjs）當 PTY，不開真的 claude／shell。CC_HOME 在 import paths.js 時固定，所以本行程必須由呼叫端設好。
// 量三件事：輸入往返延遲（同一輪裡行程內直連與經主機各量一次）、伺服器重啟後對話是否存活（斷線再領養，比 id／pid／重播）、主機行程樹記憶體。
// 最後一行輸出 RESULT <json>。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { argValue, latencyStats, sumTreeRss, summarizeSamples } from './bench-lib.mjs';

if (!process.env.CC_HOME) { console.error('bench-ptyhost 需要拋棄式 CC_HOME'); process.exit(2); }
const { launchHost, connectHost } = await import('../v2/ptyhost/client.js');
const { adoptHost, pidAlive } = await import('../v2/ptyhost/adopt.js');
const nodePty = await import('@lydell/node-pty');
const ptySpawn = nodePty.spawn || nodePty.default.spawn;

const ECHO = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bench-echo.cjs');
const MB = 1048576;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const intArg = (name, dflt) => { const v = argValue(process.argv.slice(2), name); const n = Number(v); return v !== null && Number.isInteger(n) && n > 0 ? n : dflt; };
const SAMPLES = intArg('samples', 100);
const RUNS = intArg('survival-runs', 5);
const MEM_SAMPLES = intArg('mem-samples', 5);
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'));
const cwd = process.env.CC_HOME;
const termOpts = { name: 'xterm-256color', cols: 80, rows: 24, cwd, env };

/** 把 onData 累積成緩衝，wait(token) 等到緩衝出現 token 為止 */
function probe(onData) {
  let buf = ''; let waiter = null;
  // tok 可以是字串或 RegExp：PTY 輸出可能分段到，要等 pid 完整（後面接到非數字）時用 RegExp
  const hit = (tok) => (tok instanceof RegExp ? tok.test(buf) : buf.includes(tok));
  onData((d) => {
    buf += d;
    if (waiter && hit(waiter.tok)) { const w = waiter; waiter = null; clearTimeout(w.timer); w.resolve(true); }
  });
  return {
    get text() { return buf; },
    reset() { buf = ''; },
    wait: (tok, ms = 8000) => new Promise((resolve) => {
      if (hit(tok)) return resolve(true);
      waiter = { tok, resolve, timer: setTimeout(() => { waiter = null; resolve(false); }, ms) };
    }),
  };
}

/** 往返延遲：暖機 5 次，再量 SAMPLES 次（寫入 token → 收到含 token 的回聲）。回 ms 陣列 */
async function roundTrips(label, write, p) {
  if (!(await p.wait('ECHO-READY'))) throw new Error(`${label}：回聲腳本沒有啟動`);
  const out = [];
  for (let i = -5; i < SAMPLES; i++) {
    const tok = `${label}${i + 5}z`;
    p.reset();
    const t0 = process.hrtime.bigint();
    write(tok);
    if (!(await p.wait(tok))) throw new Error(`${label}：第 ${i + 5} 次沒有收到回聲`);
    if (i >= 0) out.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return out;
}

async function measureLatency() {
  const direct = ptySpawn(process.execPath, [ECHO], termOpts);
  const dp = probe((cb) => direct.onData(cb));
  let inproc;
  try { inproc = latencyStats(await roundTrips('d', (s) => direct.write(s), dp)); } finally { try { direct.kill(); } catch { /* 已結束 */ } }

  const h = await startHost();
  try {
    const px = h.client.spawnFn(process.execPath, [ECHO], { cwd, env, cols: 80, rows: 24 });
    const hp = probe((cb) => px.onData(cb));
    const host = latencyStats(await roundTrips('h', (s) => px.write(s), hp));
    return { inproc, host };
  } finally { await h.stop(); }
}

/** 起一台主機並連上；stop() 送 kill-all-and-exit，等不到就強制收 */
async function startHost() {
  let exitEv = null;
  const { hostId, child } = launchHost({ serverKind: 'cc' });
  child.on('exit', (code, signal) => { exitEv = { code, signal }; });
  const r = await connectHost({ hostId, exitInfo: () => exitEv });
  if (!r.ok) { killPid(child.pid); throw new Error(`主機連不上：${r.reason}`); }
  const self = { hostId, child, client: r.client, hostPid: child.pid };
  self.stop = async () => {
    const ok = await self.client.killAllAndExit(3000).catch(() => false);
    if (!ok || pidAlive(self.hostPid)) { await sleep(300); if (pidAlive(self.hostPid)) killPid(self.hostPid); }
  };
  return self;
}

function killPid(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(pid, 'SIGKILL');
  } catch { /* 已結束 */ }
}

/** 一次重啟存活：開 PTY、輸出一點內容、斷線（模擬伺服器關掉）、重新領養，比 id／pid／重播 */
async function oneSurvival(n) {
  const res = { survived: false, idSame: false, pidSame: false, replaySame: false };
  let h = null; let adopted = null;
  try {
    h = await startHost();
    const px = h.client.spawnFn(process.execPath, [ECHO], { cwd, env, cols: 80, rows: 24 });
    const p1 = probe((cb) => px.onData(cb));
    if (!(await p1.wait(/ECHO-READY pid=\d+\D/))) return res;
    const ptyPid = Number(/ECHO-READY pid=(\d+)/.exec(p1.text)?.[1]);
    const tok = `before${n}z`;
    px.write(tok);
    if (!(await p1.wait(tok))) return res;
    await sleep(200);
    const before = await px.snapshotSeq();
    const id = px.id;
    h.client.close(); // 伺服器結束：通道斷線，主機與 PTY 留著
    for (let i = 0; i < 60 && !adopted; i++) {
      const a = await adoptHost({ adoptHostId: h.hostId, kind: 'cc' });
      if (a.ok) adopted = a; else await sleep(100);
    }
    if (!adopted) return res;
    const term = adopted.terms.find((t) => String(t.id) === String(id));
    res.idSame = !!term && term.alive !== false;
    if (!term) return res;
    const after = await term.proxy.snapshotSeq();
    res.replaySame = after.text === before.text && before.text.includes(tok);
    const p2 = probe((cb) => term.proxy.onData(cb));
    const tok2 = `after${n}z`;
    term.proxy.write(tok2);
    const line2 = new RegExp(`${tok2} pid=(\\d+)\\D`);
    if (await p2.wait(line2)) {
      const line = line2.exec(p2.text);
      res.pidSame = !!line && Number(line[1]) === ptyPid && pidAlive(ptyPid);
    }
    res.survived = res.idSame && res.pidSame && res.replaySame;
    return res;
  } catch (e) {
    console.error(`重啟存活第 ${n} 次失敗：${e && e.message ? e.message : e}`);
    return res;
  } finally {
    if (adopted) { await adopted.client.killAllAndExit(3000).catch(() => {}); }
    if (h) { if (pidAlive(h.hostPid)) { await sleep(300); if (pidAlive(h.hostPid)) killPid(h.hostPid); } }
  }
}

async function measureSurvival() {
  const all = [];
  for (let i = 0; i < RUNS; i++) all.push(await oneSurvival(i));
  return {
    runs: RUNS, survived: all.filter((r) => r.survived).length,
    idSame: all.every((r) => r.idSame), pidSame: all.every((r) => r.pidSame), replaySame: all.every((r) => r.replaySame),
  };
}

/** 行程列表 [{pid, ppid, ws}]：Windows 用 CIM，其他用 ps（rss 為 KB） */
function listProcs() {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      const ps = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress';
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        try { const j = JSON.parse(stdout); resolve((Array.isArray(j) ? j : [j]).map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, ws: Number(p.WorkingSetSize) || 0 }))); } catch (e) { reject(e); }
      });
    } else {
      execFile('ps', ['-A', '-o', 'pid=,ppid=,rss='], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        resolve(String(stdout).split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter((a) => a.length === 3 && a.every(Number.isFinite)).map(([pid, ppid, kb]) => ({ pid, ppid, ws: kb * 1024 })));
      });
    }
  });
}

/** 主機記憶體：主機開 3 個回聲 PTY，取樣主機行程樹（主機＋它名下的 PTY）。同時記本行程（伺服器替身）的 RSS，Electron 量不到時用來算合計 */
async function measureMemory() {
  const h = await startHost();
  try {
    const probes = [];
    for (let i = 0; i < 3; i++) {
      const px = h.client.spawnFn(process.execPath, [ECHO], { cwd, env, cols: 80, rows: 24 });
      const p = probe((cb) => px.onData(cb));
      if (!(await p.wait('ECHO-READY'))) throw new Error('記憶體量測：回聲腳本沒有啟動');
      probes.push(p);
    }
    await sleep(500);
    const host = []; const server = [];
    for (let i = 0; i < MEM_SAMPLES; i++) {
      host.push(Math.round(sumTreeRss(await listProcs(), h.hostPid) / MB * 10) / 10);
      server.push(Math.round(process.memoryUsage().rss / MB * 10) / 10);
      if (i < MEM_SAMPLES - 1) await sleep(500);
    }
    return { host: summarizeSamples(host), server: summarizeSamples(server) };
  } finally { await h.stop(); }
}

const latency = await measureLatency();
const survival = await measureSurvival();
const mem = await measureMemory();
const result = {
  hostStableMB: mem.host.stableMB, hostPeakMB: mem.host.peakMB, serverStableMB: mem.server.stableMB, serverPeakMB: mem.server.peakMB,
  inputLatency: latency, restartSurvival: survival, platform: os.platform(),
};
try { fs.writeSync(1, `RESULT ${JSON.stringify(result)}\n`); } catch { /* */ }
process.exit(0);

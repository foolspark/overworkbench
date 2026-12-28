// bench-lib.mjs — tools/bench.mjs 的可測邏輯（T-034）：解析自檢結果檔、組 Electron 啟動參數、行程樹記憶體取樣、輸出與遮蔽。
// 行程列表、計時、結束訊號、平台都由呼叫端注入，測試（v2/test/bench.test.js）用假的；這裡不寫 electron/ 底下的任何檔。
import path from 'node:path';
import { createRequire } from 'node:module';

const MB = 1048576;
const round1 = (n) => Math.round(n * 10) / 10;

// ---- 結果檔 ----
// CC_BOOT_RESULT 的內容：probe=<JSON>、boot=<JSON>。缺行／缺欄位時對應時點是 null，reason 說明；不拋錯
export function parseBootResult(text, spawnAt) {
  const out = { whenReadyMs: null, listenMs: null, convlistMs: null, reason: '' };
  const why = [];
  const line = (k) => { const m = String(text || '').match(new RegExp(`^${k}=(.*)$`, 'm')); return m ? m[1] : null; };
  const json = (k) => { const s = line(k); if (s == null) return undefined; try { return JSON.parse(s); } catch { return null; } };
  const boot = json('boot');
  if (boot === undefined) why.push('結果檔沒有 boot= 行');
  else if (boot === null || typeof boot !== 'object') why.push('boot= 的 JSON 壞掉');
  else if (Number.isFinite(boot.whenReadyAt)) {
    out.whenReadyMs = boot.whenReadyAt - spawnAt;
    const total = boot.bootTimings && boot.bootTimings.total;
    if (Number.isFinite(total)) out.listenMs = out.whenReadyMs + total;
    else why.push('boot= 缺 bootTimings.total');
  } else why.push('boot= 缺 whenReadyAt');
  const probe = json('probe');
  const at = probe && probe.__ccConvlistAt;
  if (probe === undefined) why.push('結果檔沒有 probe= 行');
  else if (!Number.isFinite(at)) why.push('probe= 缺 __ccConvlistAt');
  else if (at > 1e11) out.convlistMs = at - spawnAt; // Date.now() 形狀（main.js 設的是 timeOrigin+performance.now()）
  else if (Number.isFinite(probe.timeOrigin)) out.convlistMs = probe.timeOrigin + at - spawnAt; // performance.now() 形狀
  else why.push('probe= 的 __ccConvlistAt 換算不了（缺 timeOrigin）');
  out.reason = why.join('；');
  return out;
}

// ---- 啟動 Electron ----
export function buildBootSpawn({ tmpRoot, repo, electronPath, base = process.env }) {
  const cmd = electronPath || createRequire(import.meta.url)('electron');
  return {
    cmd,
    args: [path.join(repo, 'electron', 'main.js'), `--user-data-dir=${path.join(tmpRoot, 'user-data')}`],
    env: {
      ...base,
      CC_HOME: path.join(tmpRoot, 'cc-home'),
      CC_BOOT_TEST: '1',
      CC_BOOT_RESULT: path.join(tmpRoot, 'boot-result.txt'),
      CC_BOOT_PROBE: path.join(repo, 'tools', 'bench-probe.js'),
      CC_NO_FIRST_RUN: '1',
      CC_NO_UPDATE_CHECK: '1',
    },
  };
}

// ---- 記憶體 ----
// list: [{pid, ppid, ws(bytes)}]；回傳根與所有子孫的 ws 加總（bytes）
export function sumTreeRss(list, rootPid) {
  const kids = new Map();
  for (const p of list || []) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
  const byPid = new Map((list || []).map((p) => [p.pid, p]));
  const seen = new Set();
  let sum = 0;
  const walk = (pid) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const me = byPid.get(pid);
    if (me) sum += Number(me.ws) || 0;
    for (const k of kids.get(pid) || []) walk(k.pid);
  };
  walk(rootPid);
  return sum;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// samples: 以 MB 為單位的取樣序列。stableMB＝最後 3 筆（不足用全部）的中位數，peakMB＝最大值
export function summarizeSamples(samples) {
  if (!samples.length) return { peakMB: null, stableMB: null, samples: 0 };
  return { peakMB: round1(Math.max(...samples)), stableMB: round1(median(samples.slice(-3))), samples: samples.length };
}

const withTimeout = (p, ms) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`取樣逾時（${ms} ms）`)), ms);
  Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

// 從呼叫起每 intervalMs 取樣一次（先取一筆再等），到 exited（子行程結束訊號的 promise）為止。
// 非 Windows、取樣拋錯或逾時、一筆都沒取到：回 {na:true, reason}，不拋錯
export async function sampleMemory({ platform = process.platform, rootPid, listProcs, exited, sleep, intervalMs = 500, sampleTimeoutMs = 10000 }) {
  if (platform !== 'win32') return { na: true, reason: `非 Windows（${platform}）不量記憶體` };
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let done = false;
  Promise.resolve(exited).then(() => { done = true; }, () => { done = true; });
  const samples = [];
  try {
    while (!done) {
      const list = await withTimeout(listProcs(), sampleTimeoutMs);
      samples.push(round1(sumTreeRss(list, rootPid) / MB));
      await Promise.race([wait(intervalMs), Promise.resolve(exited).catch(() => {})]);
    }
  } catch (e) {
    return { na: true, reason: `取樣失敗：${e && e.message ? e.message : e}` };
  }
  if (!samples.length) return { na: true, reason: '沒有取到任何樣本' };
  return { na: false, ...summarizeSamples(samples) };
}

// ---- 輸出 ----
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 家目錄兩種斜線都認、不分大小寫；電腦名稱不分大小寫
export function makeRedactor({ home, host }) {
  const subs = [];
  if (home) {
    const norm = String(home).replace(/[\\/]+$/, '');
    subs.push([new RegExp(norm.split(/[\\/]+/).map(reEsc).join('[\\\\/]+'), 'gi'), '<HOME>']);
  }
  if (host) subs.push([new RegExp(reEsc(host), 'gi'), '<HOST>']);
  const red = (v) => {
    if (typeof v === 'string') return subs.reduce((s, [re, to]) => s.replace(re, to), v);
    if (Array.isArray(v)) return v.map(red);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, red(x)]));
    return v;
  };
  return red;
}

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o && o[k] !== undefined ? o[k] : null]));
const fmt = (v, unit) => (v == null ? 'n/a' : `${v} ${unit}`);

// result 先固定鍵序、遞迴遮蔽，再 stringify；文字摘要也從遮蔽後的物件產生
export function formatReport(result, { home, host } = {}) {
  const r = result || {};
  const shaped = {
    schema: 'bench/1',
    mode: r.mode ?? null,
    machine: pick(r.machine, ['platform', 'cpus', 'freememMB', 'totalmemMB', 'node', 'electron']),
    boot: pick(r.boot, ['whenReadyMs', 'listenMs', 'convlistMs', 'fallbackReason']),
    memory: r.memory ?? { na: true, reason: '沒有量測' },
    test: r.test ?? null,
    runs: r.runs ?? { requested: 0, failed: 0, raw: [] },
  };
  const o = makeRedactor({ home, host })(shaped);
  const lines = [
    `schema: ${o.schema}  mode: ${o.mode}`,
    `machine: ${o.machine.platform} cpus=${o.machine.cpus} free=${fmt(o.machine.freememMB, 'MB')} total=${fmt(o.machine.totalmemMB, 'MB')} node=${o.machine.node} electron=${o.machine.electron}`,
    `whenReady: ${fmt(o.boot.whenReadyMs, 'ms')}`,
    `server listen: ${fmt(o.boot.listenMs, 'ms')}`,
    `sidebar first conversation: ${fmt(o.boot.convlistMs, 'ms')}`,
  ];
  if (o.boot.fallbackReason) lines.push(`fallback: ${o.boot.fallbackReason}`);
  if (o.memory.na) lines.push(`memory: n/a (${o.memory.reason})`);
  else lines.push(`memory stable: ${fmt(o.memory.stableMB, 'MB')}`, `memory peak: ${fmt(o.memory.peakMB, 'MB')}  samples=${o.memory.samples}`);
  if (o.test) {
    lines.push(`npm test wall: ${fmt(o.test.wallMs, 'ms')}`, `npm test peak: ${fmt(o.test.peakMB, 'MB')}  exit=${o.test.exitCode}`);
  }
  lines.push(`runs: requested=${o.runs.requested} failed=${o.runs.failed}`);
  return { json: JSON.stringify(o, null, 2), text: lines.join('\n') + '\n' };
}

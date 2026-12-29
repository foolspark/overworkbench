// bench-lib.mjs — tools/bench.mjs 的可測邏輯（T-034）：解析自檢結果檔、組 Electron 啟動參數、行程樹記憶體取樣、輸出與遮蔽。
// 行程列表、計時、結束訊號、平台都由呼叫端注入，測試（v2/test/bench.test.js）用假的；這裡不寫 electron/ 底下的任何檔。
import fs from 'node:fs';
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

// 中位數：null／非數字不參與計算；全部都沒有值回 null
export function median(values) {
  const s = (values || []).filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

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
  if (r.baseline !== undefined) shaped.baseline = r.baseline;
  // T-035 S4：--ptyhost 原型量測的新鍵，只在有量到時才附在最後（既有鍵序與沒帶時的輸出不變）
  const hostKeys = ['hostStableMB', 'hostPeakMB', 'totalStableMB', 'inputLatency', 'restartSurvival', 'forceKillSurvival'];
  const withHost = hostKeys.some((k) => r[k] !== undefined);
  if (withHost) {
    const fin = (v) => (Number.isFinite(v) ? v : null);
    const stable = r.memory && !r.memory.na ? fin(r.memory.stableMB) : null;
    const hostStable = fin(r.hostStableMB);
    const total = r.totalStableMB !== undefined ? fin(r.totalStableMB) : (stable != null && hostStable != null ? round1(stable + hostStable) : null);
    const lat = (s) => ({ medianMs: fin(s && s.medianMs), p95Ms: fin(s && s.p95Ms) });
    const il = r.inputLatency || {};
    const rs = r.restartSurvival;
    Object.assign(shaped, {
      hostStableMB: hostStable,
      hostPeakMB: fin(r.hostPeakMB),
      totalStableMB: total,
      inputLatency: { inproc: lat(il.inproc), host: lat(il.host) },
      restartSurvival: rs ? { runs: rs.runs ?? null, survived: rs.survived ?? null, idSame: rs.idSame ?? null, pidSame: rs.pidSame ?? null, replaySame: rs.replaySame ?? null } : null,
      forceKillSurvival: r.forceKillSurvival ?? null,
    });
  }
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
    if (o.test.phaseMs) lines.push(`npm test phaseMs: unit=${o.test.phaseMs.unit} main=${o.test.phaseMs.main} loadSensitive=${o.test.phaseMs.loadSensitive}`);
    if (o.test.concurrency != null) lines.push(`npm test concurrency: ${o.test.concurrency} (${o.test.concurrencySource})  valid=${o.test.valid}`);
    if (o.test.comparable === false) lines.push(`not comparable: ${o.test.comparableReason}`);
  }
  lines.push(`runs: requested=${o.runs.requested} failed=${o.runs.failed}`);
  if (withHost) {
    lines.push(`host stable: ${fmt(o.hostStableMB, 'MB')}  peak: ${fmt(o.hostPeakMB, 'MB')}`, `total stable (with host): ${fmt(o.totalStableMB, 'MB')}`);
    lines.push(`input latency inproc: median ${fmt(o.inputLatency.inproc.medianMs, 'ms')} p95 ${fmt(o.inputLatency.inproc.p95Ms, 'ms')}`, `input latency host: median ${fmt(o.inputLatency.host.medianMs, 'ms')} p95 ${fmt(o.inputLatency.host.p95Ms, 'ms')}`);
    const s = o.restartSurvival;
    lines.push(s ? `restart survival: ${s.survived}/${s.runs} id=${s.idSame} pid=${s.pidSame} replay=${s.replaySame}` : 'restart survival: n/a');
    lines.push(`force-kill survival: ${o.forceKillSurvival == null ? 'null (未實測)' : JSON.stringify(o.forceKillSurvival)}`);
  }
  return { json: JSON.stringify(o, null, 2), text: lines.join('\n') + '\n' };
}

// ---- 啟動量測與退化（T-034 S3）----
const errMsg = (e) => (e && e.message ? e.message : String(e));

// launch({signal}) → {text, spawnAt, memory}：起 Electron 自檢、讀結果檔（text 為 null＝沒寫出結果檔）；逾時時 signal 會 abort，launch 要收掉子行程。
// startServer() → start() 的結果（bootTimings、shutdown）。Electron 起不來、逾時或結果檔沒有任何時點時退回只量 start()。不拋錯
export async function measureBoot({ launch, startServer, probeTimeoutMs = 60000 }) {
  const ac = new AbortController();
  let timer;
  let why = '';
  let got = null;
  try {
    got = await Promise.race([
      Promise.resolve().then(() => launch({ signal: ac.signal })),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`probe ${probeTimeoutMs} ms 內沒寫出結果檔`)), probeTimeoutMs); }),
    ]);
  } catch (e) {
    why = `Electron 量測失敗：${errMsg(e)}`;
  } finally {
    clearTimeout(timer);
    if (why) ac.abort();
  }
  if (!why) {
    if (!got || typeof got.text !== 'string' || !got.text) why = 'Electron 結束了但沒寫出結果檔';
    else {
      const b = parseBootResult(got.text, got.spawnAt);
      if (b.whenReadyMs == null && b.listenMs == null && b.convlistMs == null) why = `結果檔沒有任何時點：${b.reason}`;
      else {
        const r1 = (v) => (v == null ? null : round1(v));
        return { mode: 'electron', boot: { whenReadyMs: r1(b.whenReadyMs), listenMs: r1(b.listenMs), convlistMs: r1(b.convlistMs), fallbackReason: '' }, memory: got.memory || { na: true, reason: '沒有量測' }, reason: b.reason };
      }
    }
  }
  // server-only 退化：只量 start()
  let listenMs = null;
  try {
    const srv = await startServer();
    const total = srv && srv.bootTimings && srv.bootTimings.total;
    if (Number.isFinite(total)) listenMs = total;
    else why += '；start() 沒有 bootTimings.total';
    try { if (srv && srv.shutdown) await srv.shutdown(); } catch { /* 關不掉也回報量到的值 */ }
  } catch (e) {
    why += `；start() 也失敗：${errMsg(e)}`;
  }
  return { mode: 'server-only', boot: { whenReadyMs: null, listenMs, convlistMs: null, fallbackReason: why }, memory: { na: true, reason: 'server-only 不量 Electron 行程樹' } };
}

// 多次量測 → 各指標取中位數（null 不參與）；失敗的那次是 null，記進 runs.failed
export function summarizeRuns(results) {
  const list = results || [];
  const ok = list.filter(Boolean);
  const med = (get) => { const v = median(ok.map(get)); return v == null ? null : round1(v); };
  const boot = {
    whenReadyMs: med((r) => r.boot && r.boot.whenReadyMs),
    listenMs: med((r) => r.boot && r.boot.listenMs),
    convlistMs: med((r) => r.boot && r.boot.convlistMs),
    fallbackReason: [...new Set(ok.map((r) => (r.boot && r.boot.fallbackReason) || '').filter(Boolean))].join('；'),
  };
  const mems = ok.map((r) => r.memory).filter((m) => m && !m.na);
  const memory = mems.length
    ? { na: false, stableMB: med((r) => (r.memory && !r.memory.na ? r.memory.stableMB : null)), peakMB: med((r) => (r.memory && !r.memory.na ? r.memory.peakMB : null)), samples: Math.round(median(mems.map((m) => m.samples)) ?? 0) }
    : { na: true, reason: (ok.find((r) => r.memory && r.memory.reason) || {}).memory?.reason || '沒有成功的記憶體量測' };
  const tests = ok.map((r) => r.test).filter(Boolean);
  let test = null;
  if (tests.length) {
    test = { ...tests[tests.length - 1], wallMs: median(tests.map((t) => t.wallMs)), peakMB: med((r) => r.test && r.test.peakMB), valid: tests.every((t) => t.valid) };
    test.exitCode = tests.find((t) => t.exitCode !== 0)?.exitCode ?? test.exitCode;
    test.timedOut = tests.some((t) => t.timedOut);
    if (tests.some((t) => t.phaseMs)) {
      const ph = (k) => round1(median(tests.map((t) => (t.phaseMs && isNum(t.phaseMs[k]) ? t.phaseMs[k] : 0))) ?? 0);
      test.phaseMs = { unit: ph('unit'), main: ph('main'), loadSensitive: ph('loadSensitive') };
    }
  }
  const modes = new Set(ok.map((r) => r.mode));
  const mode = modes.has('server-only') || !ok.length ? 'server-only' : 'electron';
  return { mode, boot, memory, test, runs: { requested: list.length, failed: list.length - ok.length, raw: list.map((r) => r ?? null) } };
}

// ---- npm test 量測（T-034 S2）----
export const argValue = (argv, name) => {
  let v = null;
  for (const a of argv || []) if (typeof a === 'string' && a.startsWith(`--${name}=`)) v = a.slice(name.length + 3);
  return v;
};

// D3：--concurrency 優先；否則基準檔的 test.concurrency（但當下 auto 比它小就用 auto）；否則 auto。
// 可比性：有基準平行數、且本次不同時 comparable:false
export function pickConcurrency({ argv = [], baseline = null, auto }) {
  const base = baseline && baseline.test ? Number(baseline.test.concurrency) : NaN;
  const raw = argValue(argv, 'concurrency');
  let n, source;
  if (raw !== null) {
    n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--concurrency 要是 1 以上的整數：${raw}`);
    source = 'cli';
  } else if (Number.isInteger(base) && base >= 1 && base <= auto) {
    n = base; source = 'baseline';
  } else {
    n = auto; source = 'auto';
  }
  const comparable = !(Number.isFinite(base) && base !== n);
  return { n, source, comparable, comparableReason: comparable ? '' : `基準 ${base}、本次 ${n}` };
}

// 量測結果＋平行數選擇 → 輸出的 test 欄位（固定鍵序）
export function composeTestResult(measure, pick) {
  const m = measure || {};
  return {
    wallMs: m.wallMs ?? null, peakMB: m.peakMB ?? null, exitCode: m.exitCode ?? null,
    timedOut: !!m.timedOut, valid: !!m.valid,
    concurrency: pick.n, concurrencySource: pick.source,
    comparable: pick.comparable, comparableReason: pick.comparableReason,
    phaseMs: m.phaseMs ?? { unit: 0, main: 0, loadSensitive: 0 },
  };
}

// machine 欄位；os 可注入
export function machineInfo(os, extra = {}) {
  return {
    platform: os.platform(), cpus: os.availableParallelism?.() ?? os.cpus().length,
    freememMB: round1(os.freemem() / MB), totalmemMB: round1(os.totalmem() / MB),
    node: process.version, electron: extra.electron ?? null,
  };
}

// 子行程跑 npm test：量牆鐘時間、行程樹峰值記憶體（有 listProcs 且 Windows 才量，每 1 秒）、逾時收整棵樹。
// spawn() 回 {pid, once(event, fn)}（child_process 或假的）；killTree(pid) 由呼叫端注入；不拋錯
export async function runTestMeasure({ spawn, onOutput, killTree, timeoutMs = 900000, listProcs, platform = process.platform, now = Date.now, sleep, graceMs = 5000, intervalMs = 1000 }) {
  const t0 = now();
  let timedOut = false, exitCode = null, timer, graceTimer, child, captured = '';
  let settle;
  const exited = new Promise((r) => { settle = r; });
  try {
    child = spawn();
    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (d) => {
        const t = String(d);
        captured += t;
        if (onOutput) { try { onOutput(t); } catch { /* 轉印失敗不影響量測 */ } }
      });
    }
    child.once('exit', (code) => { exitCode = code; settle(); });
    child.once('error', () => { settle(); });
  } catch { child = null; settle(); }
  const mem = child && listProcs
    ? sampleMemory({ platform, rootPid: child.pid, listProcs, exited, sleep, intervalMs })
    : Promise.resolve({ na: true, reason: child ? '沒有行程列表' : 'spawn 失敗' });
  if (child) {
    timer = setTimeout(async () => {
      timedOut = true;
      try { await killTree(child.pid); } catch { /* 收不掉也要回報 */ }
      graceTimer = setTimeout(settle, graceMs);
    }, timeoutMs);
  }
  await exited;
  clearTimeout(timer); clearTimeout(graceTimer);
  const wallMs = now() - t0;
  const m = await mem;
  return { wallMs, peakMB: m.na ? null : m.peakMB, exitCode, timedOut, valid: exitCode === 0 && !timedOut, phaseMs: parsePhaseMs(captured) };
}

// 從 test.mjs 輸出的「# 階段 <名> <ms>ms」行解析各階段耗時；沒出現的階段記 0（T-037 S14）
export function parsePhaseMs(text) {
  const out = { unit: 0, main: 0, loadSensitive: 0 };
  for (const m of String(text || '').matchAll(/^# 階段 (\S+) (\d+(?:\.\d+)?)ms\s*$/gm)) {
    if (Object.prototype.hasOwnProperty.call(out, m[1])) out[m[1]] = Number(m[2]);
  }
  return out;
}

// bench 量 npm test 的子行程參數：只有 tools/test.mjs 加 --concurrency=N，不帶 --tier
export function testSpawnArgs(repo, n) {
  return [path.join(repo, 'tools', 'test.mjs'), `--concurrency=${n}`];
}

// 把 {ms,peak,valid}、{wallMs,peakMB,valid} 或帶 test 欄的 bench.json 統一成 { ms, peak, valid }；認不得回 null
export function normalizeTestNumbers(x) {
  if (!x || typeof x !== 'object') return null;
  const t = x.test && typeof x.test === 'object' ? x.test : x;
  const ms = t.wallMs ?? t.ms, peak = t.peakMB ?? t.peak;
  if (!isNum(ms) && !isNum(peak) && t.valid === undefined) return null;
  return { ms: isNum(ms) ? ms : null, peak: isNum(peak) ? peak : null, valid: t.valid === true };
}

// 達標判定（R15、AC15.4）：牆鐘不劣於本期前（相等算達標）、峰值記憶體不超過本期前 +10%（恰好 +10% 算達標）。
// 期末或本期前 valid 不是 true、或缺數字時不給結論（verdict 'invalid'）。回 { verdict: 'met'|'unmet'|'invalid', reasons, text }
export function judgeAgainstBefore(before, now) {
  const b = normalizeTestNumbers(before), n = normalizeTestNumbers(now);
  if (!b || !n || !b.valid || !n.valid || b.ms == null || n.ms == null || b.peak == null || n.peak == null) {
    const who = !n || !n.valid ? '期末' : '本期前';
    return { verdict: 'invalid', reasons: [], text: `invalid（${who}量測無效，不給達標結論）` };
  }
  const reasons = [];
  if (n.ms > b.ms) reasons.push(`牆鐘劣於本期前（${n.ms} > ${b.ms} ms）`);
  if (n.peak > b.peak * 1.1 + 1e-9) reasons.push(`峰值記憶體超過本期前 +10%（${n.peak} > ${round1(b.peak * 1.1)} MB）`);
  return reasons.length
    ? { verdict: 'unmet', reasons, text: `未達標：${reasons.join('；')}` }
    : { verdict: 'met', reasons, text: `達標（牆鐘 ${n.ms} ≤ ${b.ms} ms、峰值 ${n.peak} ≤ ${round1(b.peak * 1.1)} MB）` };
}

// ---- PTY 主機原型量測與可行判定（T-035 S4）----
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// 延遲樣本（ms）→ 中位數與 p95（nearest-rank）；非數字不參與，沒有樣本回 null
export function latencyStats(samples) {
  const s = (samples || []).filter(isNum).sort((a, b) => a - b);
  if (!s.length) return { medianMs: null, p95Ms: null };
  return { medianMs: round1x(median(s)), p95Ms: round1x(s[Math.max(0, Math.ceil(s.length * 0.95) - 1)]) };
}
const round1x = (n) => Math.round(n * 1000) / 1000;

// D14：硬門檻 survival（重啟後對話 100% 存活且 id／pid／重播一致）、latency（host p95 − inproc p95 ≤ 10 ms，同一輪量測）；
// 軟門檻 sidebar（側欄首筆 +300 ms）、memory（含主機的 totalStableMB − 基準 stableMB > 80 MB）。
// measure 讀 restartSurvival／inputLatency／totalStableMB／sidebarFirstMs（沒有時退回 boot.convlistMs）；baseline 讀 stableMB／sidebarFirstMs（也認 bench/1 基準檔的 memory.stableMB／boot.convlistMs）
export function judgeFeasibility(measure, baseline) {
  const m = measure || {}, b = baseline || {};
  const reasons = [], softWarnings = [];
  const rs = m.restartSurvival;
  const survived = !!rs && isNum(rs.runs) && rs.runs > 0 && rs.survived === rs.runs && rs.idSame === true && rs.pidSame === true && rs.replaySame === true;
  if (!survived) reasons.push('survival');
  const il = m.inputLatency || {};
  const hp = il.host && il.host.p95Ms, ip = il.inproc && il.inproc.p95Ms;
  if (!(isNum(hp) && isNum(ip) && hp - ip <= 10 + 1e-9)) reasons.push('latency');
  const side = m.sidebarFirstMs ?? (m.boot && m.boot.convlistMs);
  const baseSide = b.sidebarFirstMs ?? (b.boot && b.boot.convlistMs);
  if (isNum(side) && isNum(baseSide) && side - baseSide > 300 + 1e-9) softWarnings.push('sidebar');
  const baseStable = b.stableMB ?? (b.memory && b.memory.stableMB);
  if (isNum(m.totalStableMB) && isNum(baseStable) && m.totalStableMB - baseStable > 80 + 1e-9) softWarnings.push('memory');
  return { feasible: reasons.length === 0, reasons, softWarnings };
}

// 本期量測對第 0 期基準檔，逐項列 {key, base, now, delta, note}。基準檔 test.valid=false 的 npm test 兩列 delta 為 null、note 'baseline-invalid'。
// totalStableMB（含主機）對基準的 memory.stableMB（同定義）
export function compareToBaseline(current, baseline) {
  const cur = current || {}, base = baseline || {};
  const get = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
  const val = (o, p) => { const v = get(o, p); return isNum(v) ? v : null; };
  const rows = [];
  const add = (key, basePath, nowPath, invalid) => {
    const b = val(base, basePath), n = val(cur, nowPath);
    let delta = null, note = '';
    if (invalid) note = 'baseline-invalid';
    else if (b == null || n == null) note = 'n/a';
    else delta = Math.round((n - b) * 1e6) / 1e6;
    rows.push({ key, base: b, now: n, delta, note });
  };
  for (const k of ['boot.whenReadyMs', 'boot.listenMs', 'boot.convlistMs', 'memory.stableMB', 'memory.peakMB']) add(k, k, k, false);
  add('totalStableMB', 'memory.stableMB', 'totalStableMB', false);
  const testInvalid = !!(base.test && base.test.valid === false);
  for (const k of ['test.wallMs', 'test.peakMB']) add(k, k, k, testInvalid);
  return rows;
}

// ---- 期末基準重量與回顧（T-035 S15，R21）----
// 找第 0 期基準檔：先 .git/T-034-bench-baseline.json，再 docs/specs/T-034_evidence/ 底下 schema 為 bench/1 且有 memory.stableMB 的 json（檔名排序後第一個）；都沒有回 null
export function findPhase0Baseline(repo) {
  const main = path.join(repo, '.git', 'T-034-bench-baseline.json');
  if (fs.existsSync(main)) return main;
  const dir = path.join(repo, 'docs', 'specs', 'T-034_evidence');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /\.json$/i.test(n)).sort(); } catch { /* 沒有資料夾 */ }
  for (const n of names) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (j && j.schema === 'bench/1' && j.memory && isNum(j.memory.stableMB)) return path.join(dir, n);
    } catch { /* 不是基準檔 */ }
  }
  return null;
}

const fmtN = (v) => (isNum(v) ? String(v) : 'n/a');
// 回顧用文字：{ text, issues }。baseline 為 null 時只列本期含主機的絕對值，不出現任何第 0 期數字或差值，issues 多一條「基準缺失，期末對照無效」。
// issues 一律含 D18 的限制與被略過的主機 10 分鐘後被殺（R21）
export function renderRetro({ report, baseline }) {
  const r = report || {};
  const L = [];
  const issues = [];
  if (!baseline) {
    L.push('第 0 期基準缺失：找不到 .git/T-034-bench-baseline.json，docs/specs/T-034_evidence/ 底下也沒有基準檔；以下只列本期含主機的絕對量測值，不做對照。');
    L.push('', '含主機（本期絕對值）：');
    L.push(`  totalStableMB: ${fmtN(r.totalStableMB)}`, `  hostStableMB: ${fmtN(r.hostStableMB)}`, `  hostPeakMB: ${fmtN(r.hostPeakMB)}`);
    const b = r.boot || {};
    L.push(`  boot.whenReadyMs: ${fmtN(b.whenReadyMs)}`, `  boot.listenMs: ${fmtN(b.listenMs)}`, `  boot.convlistMs: ${fmtN(b.convlistMs)}`);
    issues.push('AC21.2 基準缺失，期末對照無效：找不到第 0 期基準檔（.git/T-034-bench-baseline.json、docs/specs/T-034_evidence/），回顧只列本期含主機的絕對值。要補量請先取得第 0 期基準檔再重跑 npm run bench -- --runs=3 --baseline=<基準檔>。');
  } else {
    const rows = compareToBaseline(r, baseline);
    const line = (x) => `  ${x.key}: base=${fmtN(x.base)} now=${fmtN(x.now)} delta=${fmtN(x.delta)}${x.note ? ` (${x.note})` : ''}`;
    L.push('同定義（Electron 行程樹，不含 detached 主機；對第 0 期逐項）：');
    for (const x of rows.filter((y) => y.key !== 'totalStableMB')) L.push(line(x));
    L.push('', '含主機（Electron 行程樹＋PTY 主機行程樹；totalStableMB 對第 0 期同定義 stableMB）：');
    L.push(line(rows.find((y) => y.key === 'totalStableMB')), `  hostStableMB: ${fmtN(r.hostStableMB)}`, `  hostPeakMB: ${fmtN(r.hostPeakMB)}`);
    if (baseline.test && baseline.test.valid === false) L.push('', '註：第 0 期 npm test 的 valid=false，test.wallMs、test.peakMB 兩列不算差值（baseline-invalid）。');
  }
  issues.push('AC21.1 D18 的限制：領養後只保證 termInfo（id、sessionId、agent、title、cwd、model、kind、specDev、pid）、live 追蹤補掛與重播；綁定監看、/clear 追按鍵、codex／gemini 第一句綁定、spec 開發分頁防重複開，重啟後暫時失效。可接受嗎？（接受／不接受）');
  issues.push('AC21.1 R7 被略過的主機（領養時沒被挑中的相容主機）沒有人接回，10 分鐘後會自己結束並殺掉它名下的 PTY。可接受嗎？（接受／不接受）');
  return { text: L.join('\n') + '\n', issues };
}

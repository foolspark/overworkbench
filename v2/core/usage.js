// 使用計數核心（T-034 R6）：只記「功能入口 id」的次數與最後使用日，不存文字、路徑、對話內容。
// 高頻累加在記憶體（pending＝上次 flush 之後新增的次數），定時批次寫；flush 時重讀檔案合併，不蓋掉別的行程或清除後的檔。
// CC_BOOT_TEST 下是 no-op（不寫檔）。檔案：<dataDir>/usage.json ＝ {v:1, counts:{<id>:{count,last:'YYYY-MM-DD'}}}
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { readJson as defaultReadJson, writeJsonAtomic as defaultWriteJsonAtomic } from './store.js';

// 前後端唯一的 id 來源；id 依「功能」取，不依「入口」取（按鈕、快捷鍵、命令面板記同一個 id）
export const USAGE_IDS = Object.freeze([
  'palette.open', 'tab.next', 'tab.prev', 'tab.close', 'tab.new',
  'settings.open', 'settings.page.general', 'settings.page.looks', 'settings.page.terminal', 'settings.page.agents',
  'settings.page.actions', 'settings.page.plugins', 'settings.page.remote', 'settings.page.about',
  'spec.open', 'vibe.open', 'grill.open', 'kb.open', 'feedback.open', 'notes.open',
  'handoff.open', 'quota.open', 'inspector.toggle', 'sidebar.toggle', 'convlist.search',
  'conv.resume', 'conv.archive', 'git.open', 'remote.open', 'action',
]);

const MAX_COUNT = 1e9;
const ALLOWED = new Set(USAGE_IDS);
const emptyTable = () => ({ v: 1, counts: {} });

function localDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 讀進來的檔不是 {v:1, counts:物件} 就當空表
function normalizeFile(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return emptyTable();
  const c = raw.counts;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return emptyTable();
  const counts = {};
  for (const [id, e] of Object.entries(c)) {
    if (!e || typeof e !== 'object') continue;
    const n = Math.floor(Number(e.count));
    if (!Number.isFinite(n) || n < 0) continue;
    counts[id] = { count: Math.min(n, MAX_COUNT), last: typeof e.last === 'string' ? e.last : '' };
  }
  return { v: 1, counts };
}

// flush 與 snapshot 共用：count 相加（上限 1e9），last 取較新的日期
function mergeCounts(file, pending) {
  const out = normalizeFile(file);
  for (const [id, p] of pending) {
    const cur = out.counts[id];
    if (!cur) { out.counts[id] = { count: Math.min(p.count, MAX_COUNT), last: p.last }; continue; }
    cur.count = Math.min(cur.count + p.count, MAX_COUNT);
    if (p.last > cur.last) cur.last = p.last;
  }
  return out;
}

// 跨行程鎖（App 的讀→合併→寫回、CLI 的清除共用）：<file>.lock 以 wx 建立，拿不到就每 25ms 重試，
// 超過 staleMs 沒更新的鎖視為前一個行程死掉留下的、直接收掉；等超過 waitMs 就 reject（呼叫端保留待寫計數）
export async function withUsageLock(file, fn, { waitMs = 5000, staleMs = 10000 } = {}) {
  const lock = `${file}.lock`;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const t0 = Date.now();
  let fh;
  for (;;) {
    try { fh = await fsp.open(lock, 'wx'); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - (await fsp.stat(lock)).mtimeMs > staleMs) { await fsp.rm(lock, { force: true }); continue; }
      } catch { continue; } // 鎖剛好被放掉
      if (Date.now() - t0 > waitMs) throw new Error('usage.json 被其他行程鎖住');
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try { return await fn(); } finally {
    await fh.close().catch(() => {});
    await fsp.rm(lock, { force: true }).catch(() => {});
  }
}

// CLI（tools/usage-report.mjs --clear）用：拿同一把鎖把檔案寫成空表
export function clearUsageFile(file, writeJsonAtomic = defaultWriteJsonAtomic) {
  return withUsageLock(file, () => writeJsonAtomic(file, emptyTable()));
}

export function createUsage({ dataDir = DATA_DIR, now = () => new Date(), readJson = defaultReadJson, writeJsonAtomic = defaultWriteJsonAtomic, flushMs = 30000 } = {}) {
  if (process.env.CC_BOOT_TEST) {
    return { add: () => 0, flush: async () => {}, snapshot: async () => emptyTable(), clear: async () => {}, stop: () => {} };
  }
  const file = path.join(dataDir, 'usage.json');
  let pending = new Map(); // id -> {count, last}
  let busy = Promise.resolve();

  const load = async () => { try { return normalizeFile(await readJson(file)); } catch { return emptyTable(); } };

  function add(ids) {
    let n = 0;
    const last = localDate(now());
    for (const id of Array.isArray(ids) ? ids : []) {
      if (!ALLOWED.has(id)) continue;
      const cur = pending.get(id);
      if (cur) { cur.count += 1; cur.last = last; } else pending.set(id, { count: 1, last });
      n++;
    }
    return n;
  }

  // 失敗時把拿走的批次併回 pending（寫入期間新增的次數已在新的 pending 裡）
  const restore = (taken) => {
    const back = new Map(taken);
    for (const [id, p] of pending) {
      const cur = back.get(id);
      if (cur) back.set(id, { count: cur.count + p.count, last: p.last > cur.last ? p.last : cur.last }); else back.set(id, p);
    }
    pending = back;
  };
  // 所有讀寫排進同一條佇列；回傳值是這次工作的結果（失敗會 reject），佇列本身吞掉錯誤繼續往下
  const enqueue = (run) => {
    const p = busy.then(run, run);
    busy = p.then(() => {}, () => {});
    return p;
  };

  function flush() {
    return enqueue(async () => {
      if (!pending.size) return;
      // 開始時換出獨立批次：寫入期間新增的次數進新的 pending，成功只丟這一批
      const taken = pending;
      pending = new Map();
      try {
        await withUsageLock(file, async () => { await writeJsonAtomic(file, mergeCounts(await load(), taken)); });
      } catch { restore(taken); /* 寫入失敗：批次併回 pending，下次再試 */ }
    });
  }

  // 重讀檔案後加上 pending（不寫檔）；排進佇列，讀檔期間不會有 flush 把 pending 清掉
  function snapshot() { return enqueue(async () => mergeCounts(await load(), pending)); }

  // 失敗向上 reject 並保留清除前的待寫計數；成功只丟清除開始前的批次
  function clear() {
    return enqueue(async () => {
      const taken = pending;
      pending = new Map();
      try { await withUsageLock(file, () => writeJsonAtomic(file, emptyTable())); } catch (e) { restore(taken); throw e; }
    });
  }

  const timer = setInterval(() => { flush(); }, flushMs);
  if (timer.unref) timer.unref();
  const stop = () => clearInterval(timer);

  return { add, flush, snapshot, clear, stop };
}

// 結束前用：最多等 ms，永遠 resolve
export async function flushWithTimeout(usage, ms = 2000) {
  let t;
  try {
    await Promise.race([
      Promise.resolve().then(() => usage.flush()),
      new Promise((r) => { t = setTimeout(r, ms); }), // 不 unref：flush 卡住又沒有其他 handle 時，事件迴圈會先清空、關機流程跑不到後段
    ]);
  } catch { /* 永遠 resolve */ } finally { clearTimeout(t); }
}

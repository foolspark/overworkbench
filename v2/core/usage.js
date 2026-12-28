// 使用計數核心（T-034 R6）：只記「功能入口 id」的次數與最後使用日，不存文字、路徑、對話內容。
// 高頻累加在記憶體（pending＝上次 flush 之後新增的次數），定時批次寫；flush 時重讀檔案合併，不蓋掉別的行程或清除後的檔。
// CC_BOOT_TEST 下是 no-op（不寫檔）。檔案：<dataDir>/usage.json ＝ {v:1, counts:{<id>:{count,last:'YYYY-MM-DD'}}}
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

  function flush() {
    const run = async () => {
      if (!pending.size) return;
      try {
        const taken = pending;
        const merged = mergeCounts(await load(), taken);
        await writeJsonAtomic(file, merged);
        // 寫入期間新增的次數留在（同一個）pending；成功後只扣掉這次寫出的部分
        for (const [id, p] of taken) {
          const now2 = pending.get(id);
          if (now2 === p) pending.delete(id);
        }
      } catch { /* 寫入失敗：pending 保留，下次再試 */ }
    };
    busy = busy.then(run, run);
    return busy;
  }

  // 重讀檔案後加上 pending（不寫檔）；readJson 是非同步，所以回 Promise
  async function snapshot() { await busy; return mergeCounts(await load(), pending); }

  async function clear() {
    const run = async () => {
      pending = new Map();
      try { await writeJsonAtomic(file, emptyTable()); } catch { /* 吞掉 */ }
    };
    busy = busy.then(run, run);
    return busy;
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
      new Promise((r) => { t = setTimeout(r, ms); if (t.unref) t.unref(); }),
    ]);
  } catch { /* 永遠 resolve */ } finally { clearTimeout(t); }
}

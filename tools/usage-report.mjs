// usage-report.mjs — 查看／匯出／清除使用計數（T-034 R9）。檔案：<DATA_DIR>/usage.json（跟著 CC_HOME 走），只存本機、不外送。
//   node tools/usage-report.mjs            文字表（id／count／last，count 大到小，同次數依 id 字母序）
//   node tools/usage-report.mjs --json     印出 {v:1, counts:{…}}
//   node tools/usage-report.mjs --clear    把檔案寫成空表 {v:1, counts:{}}（不刪檔；App 開著時下次 flush 是重讀合併，舊計數不會寫回）
import path from 'node:path';
import { DATA_DIR } from '../v2/core/paths.js';
import { readJson } from '../v2/core/store.js';
import { clearUsageFile } from '../v2/core/usage.js';

const FILE = path.join(DATA_DIR, 'usage.json');
const USAGE = 'usage: node tools/usage-report.mjs [--json | --clear]';

function normalize(raw) {
  const out = { v: 1, counts: {} };
  if (!raw || typeof raw !== 'object' || raw.v !== 1 || !raw.counts || typeof raw.counts !== 'object' || Array.isArray(raw.counts)) return out;
  for (const [id, e] of Object.entries(raw.counts)) {
    if (!e || typeof e !== 'object') continue;
    const n = Math.floor(Number(e.count));
    if (!Number.isFinite(n) || n < 0) continue;
    out.counts[id] = { count: n, last: typeof e.last === 'string' ? e.last : '' };
  }
  return out;
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--json' && args[0] !== '--clear')) {
  console.error(USAGE);
  process.exit(2);
}

if (args[0] === '--clear') {
  await clearUsageFile(FILE); // 和 App 的 flush 共用同一把跨行程鎖，清除不會落在 App 讀檔與寫回之間
  console.log('usage.json 已清空');
} else {
  let table;
  try { table = normalize(await readJson(FILE)); } catch { table = { v: 1, counts: {} }; }
  if (args[0] === '--json') {
    console.log(JSON.stringify(table));
  } else {
    const rows = Object.entries(table.counts).sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const w = Math.max(2, ...rows.map(([id]) => id.length));
    const line = (id, c, l) => `${id.padEnd(w)}  ${String(c).padStart(5)}  ${l}`.trimEnd();
    console.log(line('id', 'count', 'last'));
    for (const [id, e] of rows) console.log(line(id, e.count, e.last));
  }
}

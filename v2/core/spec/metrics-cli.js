// v2/core/spec/metrics-cli.js — 匯出需求規格的量測 csv 做跨 run 比較（CC-99；彙總算法在 measure.js）。
// 用法：node <工作台>/v2/core/spec/metrics-cli.js [--calls] [--project <專案資料夾>] [--out <csv 路徑>]
//   預設一列一筆 run（整份與每步彙總、回填的規格缺口數與回歸數）；--calls 改成一列一次 AI 呼叫。沒給 --out 印到 stdout。
// 只讀執行紀錄、不呼叫 AI；資料夾跟著 CC_HOME（core/paths.js）。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../paths.js';
import { createStore } from './store.js';
import { runsCsv, callsCsv } from './report/measure.js';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const norm = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const project = opt('--project'), out = opt('--out');

let runs = createStore(path.join(DATA_DIR, 'spec')).listRuns();
if (project) runs = runs.filter((r) => r.input?.project && norm(r.input.project) === norm(project));
const csv = args.includes('--calls') ? callsCsv(runs) : runsCsv(runs);
if (!out) process.stdout.write(csv);
else { fs.writeFileSync(path.resolve(out), csv); console.log(`已匯出 ${runs.length} 筆 run 到 ${path.resolve(out)}`); }

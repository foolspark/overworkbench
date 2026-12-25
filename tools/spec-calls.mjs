// tools/spec-calls.mjs — 開發者用（CC-62）：列出一筆需求規格執行紀錄裡每次 AI 呼叫的用量（steps.*.calls）。
// 用法：node tools/spec-calls.mjs <run id 或 run.json 路徑>　不帶參數＝最新一筆。資料夾跟著 CC_HOME（v2/core/paths.js）。
// 只讀檔、不呼叫 AI；CC-62 之前的紀錄沒有逐次明細，只印步驟合計。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../v2/core/paths.js';

const RUNS = path.join(DATA_DIR, 'spec', 'runs');
const arg = process.argv[2];
let file = arg && fs.existsSync(arg) ? arg : null;
if (!file) {
  const id = arg || fs.readdirSync(RUNS).sort().pop();
  file = path.join(RUNS, String(id), 'run.json');
}
const run = JSON.parse(fs.readFileSync(file, 'utf8'));
const k = (n) => (n == null ? '—' : `${(n / 1000).toFixed(1)}k`);
const usd = (n) => (n == null ? '—' : `$${n.toFixed(2)}`);
const rows = [];
for (const [id, st] of Object.entries(run.steps || {})) {
  for (const c of st.calls || []) rows.push([id, c.kind + (c.agent ? `（${c.agent}）` : ''), c.tools || '', c.turns, k(c.in), k(c.out), usd(c.cost), `${(c.ms / 1000).toFixed(0)}s`]);
  if (st.tokens || st.cost) rows.push([id, st.calls ? '＝步驟合計' : '（無逐次明細）步驟合計', '', st.turns || 0, k(st.tokens?.in), k(st.tokens?.out), usd(st.cost), '']);
}
console.log(`${run.input?.ticketId || ''} ${run.id}  ${run.status}  合計 ${k(run.tokens?.in)}／${k(run.tokens?.out)}  ${usd(run.cost)}`);
console.table(rows.map(([step, kind, tools, turns, tin, tout, cost, time]) => ({ step, kind, tools, turns, in: tin, out: tout, cost, time })));

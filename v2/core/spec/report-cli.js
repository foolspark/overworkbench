// v2/core/spec/report-cli.js — 從切片 JSON 組出 spec 開發報告 html（CC-95 ①）。
// 用法：node <工作台>/v2/core/spec/report-cli.js <報告 html 路徑，例 docs/specs/T-9_報告.html>
// 開發子代理每個切片寫完 docs/specs/<編號>_evidence/slices/S<n>.json 就跑一次，收尾寫完 final.json 再跑一次；html 跟著該切片的 commit 一起提交。
// AC、切片、基準線讀這張單的 spec 執行紀錄（同專案同編號最新的一筆；worktree 用主工作目錄找），找不到就只用切片 JSON 組。
// 報告照樣寫出；資料有問題（未知 AC、證據檔不存在、非自動測試判定符合卻沒有證據圖、JSON 壞掉）時列出來並以結束碼 1 結束，修好 JSON 再跑。
// 路徑由 routes/spec.js 在執行期組出（/api/spec/meta 的 reportCli）；放在 v2/ 底下，安裝版也跑得到。
import path from 'node:path';
import { DATA_DIR } from '../paths.js';
import { createStore } from './store.js';
import { findSpecRun } from './report/measure.js';
import { assemble, rootsOf, writeReport, VERDICTS } from './report/report.js';

const file = process.argv[2];
if (!file || !/_報告\.html$/i.test(file)) { console.error('用法：node report-cli.js <docs/specs/<編號>_報告.html>'); process.exit(1); }
const abs = path.resolve(file), id = path.basename(abs).replace(/_報告\.html$/i, '');
const runs = createStore(path.join(DATA_DIR, 'spec')).listRuns();
const { root, main } = rootsOf(path.dirname(abs));
const run = findSpecRun(runs, id, main) || findSpecRun(runs, id, root) || runs.find((r) => r?.input?.ticketId === id) || null;
const plan = run?.steps?.spec?.out || null;
const r = assemble(abs, plan);
writeReport(abs, r.html);
const s = r.stats;
console.log(`已寫入 ${path.basename(abs)}：${s.total} 條 AC（${Object.keys(VERDICTS).filter((v) => s[v]).map((v) => `${VERDICTS[v]} ${s[v]}`).join('、') || '—'}），切片 JSON ${r.sliceCount} 份${plan ? '' : `；沒有找到 ${id} 的 spec 執行紀錄，AC 與切片只取自切片 JSON`}`);
for (const n of r.notes) console.log(`提醒：${n}`);
if (r.problems.length) {
  console.log(`報告資料有 ${r.problems.length} 個問題，修好 JSON（或補證據檔）再跑一次：`);
  for (const p of r.problems) console.log(`- ${p}`);
  process.exit(1);
}

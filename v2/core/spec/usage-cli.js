// v2/core/spec/usage-cli.js — 把全自動開發這一輪的用量統計寫進報告（CC-93），並回填到這張單的 spec 執行紀錄（CC-99）。
// 用法：node <工作台>/v2/core/spec/usage-cli.js --id <編號> --report <報告 html 路徑（相對目前資料夾或絕對）> [--regressions <回歸數>] [--gaps <規格缺口數>]
// autoDevPrompt 叫收尾子代理在最終 commit 前跑、之後每輪回饋 commit 前再跑；路徑由 features/spec/server/spec.js 在執行期組出（/api/spec/meta 的 usageCli）。
// 回填（run.outcome）：缺口數沒給就數 ISSUES.md 那一行的 GAP- 待確認、回歸數沒給就沿用上次，另記開發這一輪的用量合計；找不到 spec 紀錄只印提示、不算失敗。
// 口徑：收尾與驗收段不含執行 usage-cli 之後的收尾用量（收尾子代理 jsonl 只寫到一半時，已落地的行照算、complete 不因此變 false）。
// 放在 v2/ 底下而不是 tools/：打包帶 v2/** 與 features/**，安裝版也要跑得到。對話存檔位置跟著 CC_HOME（core/paths.js）。
import fs from 'node:fs';
import path from 'node:path';
import { ARCHIVE_CONV_DIR, DATA_DIR } from '../paths.js';
import * as agents from '../agents/index.js';
import { findRun, findRuns, buildDevCost, collectRun, usageSection, writeUsage, cwdOf, mainRootOf } from './report/usage.js';
import { createStore } from './store.js';
import { findSpecRun, gapCount, applyOutcome } from './report/measure.js';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const id = opt('--id'), rep = opt('--report');
const fail = (msg) => { console.error(msg); process.exit(1); };
const count = (k) => { const v = opt(k); if (v === undefined) return undefined; if (!/^\d+$/.test(v)) fail(`${k} 要是 0 以上的整數`); return +v; };

if (!id || !rep) fail('用法：node usage-cli.js --id <編號> --report <報告 html 路徑> [--regressions <回歸數>] [--gaps <規格缺口數>]');
const regressions = count('--regressions'), gapsArg = count('--gaps');
const report = path.resolve(rep);
if (!fs.existsSync(report)) fail(`找不到報告：${report}`);
// T-039 R7：先把驗收違反項寫進 dev-escapes.jsonl（在找對話之前，找不到對話也照寫）；報告在 <專案>/docs/specs/ 底下
const store = createStore(path.join(DATA_DIR, 'spec'));
const projectDir = path.resolve(path.dirname(report), '..', '..');
try {
  const vf = path.join(path.dirname(report), `${id}_evidence`, 'slices', 'verify.json');
  const vio = fs.existsSync(vf) ? JSON.parse(fs.readFileSync(vf, 'utf8')).violations : null;
  if (Array.isArray(vio) && vio.length) {
    // 先照報告所在目錄精確比對；查不到（報告在 worktree、run 屬於主專案）再用 git 主專案目錄找；都沒有就照舊用報告目錄當備援識別
    const runs = store.listRuns();
    let sr0 = findSpecRun(runs, id, projectDir);
    if (!sr0) { const main = mainRootOf(report); if (main) sr0 = findSpecRun(runs, id, main); }
    const runId = sr0?.id || `${projectDir}:${id}`;
    const n = store.appendDevEscapes(vio.filter((v) => v && typeof v === 'object').map((v) => ({ run: runId, project: sr0?.input?.project || projectDir, id, at: '', clause: v.clause, file: v.file, line: v.line, what: v.what, why: v.why, confidence: v.confidence })));
    console.log(`已寫入 dev-escapes.jsonl：${n} 筆新違反項`);
  }
} catch (e) { console.error(`（dev-escapes 沒寫入：${e.message}）`); }
const run = findRun(id, { projectsDir: agents.get('claude').home.projects /* claude 的家（#89） */, archiveDir: ARCHIVE_CONV_DIR, report });
if (!run) fail(`找不到 ${id} 的全自動開發對話（第一句是「請照 … 全自動開發 ${id}：」、有子代理、工作目錄是報告所在專案的對話）`);
const d = collectRun(run);
const where = writeUsage(report, usageSection(d));
console.log(`已寫入 ${path.basename(report)}：主對話 ${d.main.calls} 次呼叫、子代理 ${d.agents.length} 個、合計 ${d.total.total.toLocaleString('en-US')} token${where === 'body' ? '（報告裡沒有 cc-usage 標記，放在 </body> 前；請把標記放進附錄分頁）' : ''}`);

// CC-99 回填：spec 紀錄用對話的工作目錄（主專案）＋編號找
const project = cwdOf(run.file);
const sr =project && findSpecRun(store.listRuns(), id, project);
if (!sr) console.log(`（沒有找到 ${id} 的需求規格執行紀錄，開發結果沒有回填）`);
else {
  const { calls, cacheWrite, cacheRead, output, total, activeMs, wallMs } = d.total;
  const o = applyOutcome(sr, { gaps: gapsArg ?? gapCount(project, id) ?? undefined, regressions, dev: { calls, cacheWrite, cacheRead, output, total, activeMs, wallMs } });
  // T-039 AC3.5：run.devCost 每次由所有輪重算、整個覆寫（可重跑不翻倍）；這裡是 devCost 的寫入者，不呼叫 store 的保留函式
  sr.devCost = buildDevCost(findRuns(project, id, { projectsDir: agents.get('claude').home.projects, archiveDir: ARCHIVE_CONV_DIR }), new Date().toISOString());
  // 只寫 CLI 擁有的欄位（devcost.json），不整份改寫 run.json：引擎可能同時在存同一筆 run；工作台監看這個檔推送更新給開著的面板
  store.saveDevCost(sr.id, { devCost: sr.devCost, outcome: o });
  console.log(`已回填 spec 紀錄 ${sr.id}：規格缺口 ${o.gaps ?? '—'}、回歸 ${o.regressions ?? '—'}`);
}

// bench-retro.mjs — 把 npm run bench 的結果檔轉成回顧段落與 ISSUES.md 待確認（T-035 S15，R21；T-037 S14，R15）。
// 用法：node tools/bench-retro.mjs <bench.json> [--baseline=<第 0 期基準.json>] [--before=<本期前.json>] [--root=<repo 根>]
// 沒帶 --baseline 時自動找第 0 期基準檔，找不到就當基準缺失。
// --before：本期前的 npm test 數字（優先於 bench.json 內的 baseline 欄）；兩者都沒有就印「無本期前基準，不做達標判定」。--root 只給測試換第 0 期基準檔的位置。
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './test.mjs';
import { argValue, findPhase0Baseline, renderRetro, judgeAgainstBefore, normalizeTestNumbers } from './bench-lib.mjs';

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith('--'));
if (!file) { console.error('用法：node tools/bench-retro.mjs <bench.json> [--baseline=<基準.json>] [--before=<本期前.json>]'); process.exit(2); }
const report = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
const root = argValue(argv, 'root') || REPO;
const basePath = argValue(argv, 'baseline') || findPhase0Baseline(root);
const baseline = basePath && fs.existsSync(path.resolve(basePath)) ? JSON.parse(fs.readFileSync(path.resolve(basePath), 'utf8')) : null;
const out = renderRetro({ report, baseline });
console.log(out.text);

// 本期前達標判定（R15）：--before 優先，其次 bench.json 內的 baseline 欄
const beforePath = argValue(argv, 'before');
let before = null;
let beforeFrom = '';
if (beforePath) {
  try { before = JSON.parse(fs.readFileSync(path.resolve(beforePath), 'utf8')); beforeFrom = `--before ${path.basename(beforePath)}`; } catch (e) { console.error(`讀不到本期前基準檔：${e.message}`); }
} else if (report.baseline) { before = report.baseline; beforeFrom = 'bench.json 內的 baseline'; }
console.log('本期前達標判定：');
if (!normalizeTestNumbers(before)) {
  console.log('  無本期前基準，不做達標判定');
} else {
  const b = normalizeTestNumbers(before), n = normalizeTestNumbers(report);
  const v = judgeAgainstBefore(before, report);
  console.log(`  來源：${beforeFrom}`);
  console.log(`  本期前：wallMs=${b.ms} peakMB=${b.peak} valid=${b.valid}`);
  console.log(`  期末：wallMs=${n ? n.ms : 'n/a'} peakMB=${n ? n.peak : 'n/a'} valid=${n ? n.valid : false}`);
  if (!b.valid) {
    console.log('  本期前 invalid，只並排、不做達標判定（D11）');
    out.issues.push('R15 本期前的 npm test 量測 invalid，只並排第 0 期與期末數字、不做達標判定；請補量一份有效的本期前再對照。');
  } else {
    console.log(`  判定：${v.text}`);
  }
}
const ph = (t) => (t && t.phaseMs ? `unit=${t.phaseMs.unit} main=${t.phaseMs.main} loadSensitive=${t.phaseMs.loadSensitive}` : null);
if (ph(report.test)) console.log(`npm test phaseMs（期末）：${ph(report.test)}`);
const beforePh = before && (before.test || before);
if (ph(beforePh)) console.log(`npm test phaseMs（本期前）：${ph(beforePh)}`);
console.log('');
console.log('ISSUES.md 待確認：');
for (const l of out.issues) console.log(`- ${l}`);

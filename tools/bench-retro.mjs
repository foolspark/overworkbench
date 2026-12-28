// bench-retro.mjs — 把 npm run bench 的結果檔轉成回顧段落與 ISSUES.md 待確認（T-035 S15，R21）。
// 用法：node tools/bench-retro.mjs <bench.json> [--baseline=<第 0 期基準.json>]；沒帶 --baseline 時自動找第 0 期基準檔，找不到就當基準缺失。
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './test.mjs';
import { argValue, findPhase0Baseline, renderRetro } from './bench-lib.mjs';

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith('--'));
if (!file) { console.error('用法：node tools/bench-retro.mjs <bench.json> [--baseline=<基準.json>]'); process.exit(2); }
const report = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
const basePath = argValue(argv, 'baseline') || findPhase0Baseline(REPO);
const baseline = basePath && fs.existsSync(path.resolve(basePath)) ? JSON.parse(fs.readFileSync(path.resolve(basePath), 'utf8')) : null;
const out = renderRetro({ report, baseline });
console.log(out.text);
console.log('ISSUES.md 待確認：');
for (const l of out.issues) console.log(`- ${l}`);

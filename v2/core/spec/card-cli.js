// v2/core/spec/card-cli.js — 全自動開發派工卡（CC-95 ②）。
// 用法：node <工作台>/v2/core/spec/card-cli.js <spec md 路徑> <切片編號，例 S3 或 S4b> [--acs AC4.1,AC4.2]
// 主對話每個切片派工前跑一次，印出卡片路徑；派工 prompt 只寫卡片路徑，子代理先讀卡、不整份讀 spec。
// 卡片寫在 repo 的 .git/cc-cards/（不 commit，也不會被 Stop hook 當成 spec 相關檔的未 commit 修改）。
// 路徑由 routes/spec.js 在執行期組出（/api/spec/meta 的 cardCli）；放在 v2/ 底下，安裝版也跑得到。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { writeCard, toolPaths } from './toolchain/card.js';

const args = process.argv.slice(2);
const i = args.indexOf('--acs');
const acs = i >= 0 ? String(args.splice(i, 2)[1] || '').split(/[,，、\s]+/).filter(Boolean) : null;
const [file, sid] = args;
if (!file || !/\.md$/i.test(file) || !/^S\d+[a-z]?$/.test(sid || '')) { console.error('用法：node card-cli.js <docs/specs/<編號>_<標題>.md> <S3> [--acs AC3.1,AC3.2]'); process.exit(1); }
let r;
try {
  const tools = toolPaths(null); // card-cli 自己所在資料夾組出的絕對路徑
  const specDir = path.dirname(path.resolve(file));
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: specDir, encoding: 'utf8' });
  const root = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : path.resolve(specDir, '..', '..');
  const manifestTest = fs.existsSync(path.join(root, 'v2', 'test', 'test-manifest.test.js'));
  r = writeCard(file, sid, { acs, tools, manifestTest });
} catch (e) { console.error(`派工卡產生失敗：${e.message}`); process.exit(1); }
if (r.error) { console.error(r.error); process.exit(1); }
console.log(`派工卡：${r.file.replace(/\\/g, '/')}（${r.lines} 行，程式摘錄 ${r.excerpts} 段）`);
console.log(r.hint.model ? `建議模型：${r.hint.model}（純邏輯切片，照派）` : `建議模型：主對話判斷（碰到 ${[...new Set(r.hint.hits.map((x) => x.text))].slice(0, 5).join('、')}）`);
if (r.unknown.length) console.log(`注意：${r.unknown.join('、')} 不在 spec 的驗收條件裡`);
for (const s of r.skipped) console.log(`沒切摘錄：${s}`);

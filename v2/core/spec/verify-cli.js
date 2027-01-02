// v2/core/spec/verify-cli.js — 收尾驗收卡（CC-97）。
// 用法：node <工作台>/v2/core/spec/verify-cli.js <spec md 路徑>
// 全自動開發全部切片做完、派收尾子代理之前，主對話跑一次，印出卡片路徑；派一個驗收子代理只讀這張卡。
// 卡片內容只有：約束清單（不做什麼全文編成 N1…、必須不變全文含守護欄位）、finish-cli 的機械檢查結果與碰到的基準線、
// 帶 `[<編號> …]` 標記的 commit 改到的檔在「基準 commit..HEAD」的 diff（不含證據、報告、spec）、verify.json 的格式。
// 驗收子代理把違反項寫進 <編號>_evidence/slices/verify.json，report.js 併進報告。卡片寫在 .git/cc-cards/，不 commit。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSpec, guardList, guardHits, cardPath } from './toolchain/card.js';
import { finish } from './finish-cli.js';
import { normPath } from './toolchain/scope.js';

export const VERIFY_FILE = 'verify.json';
// diff 總長上限（字元）：約 3 萬 tokens，讓一次驗收維持在每單 $2 內；超過的檔只列檔名，子代理要看再自己 git diff
export const DIFF_LIMIT = 100000;
const git = (cwd, args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

/** 純函式：組卡片 md。constraints＝{ outOfScope: [bullet 全文], baseline: [{ id, text }] }；mechanical＝{ lines, hits }；diffs＝[{ file, text }] */
export function buildVerifyCard({ id, specRel, base, head, constraints, mechanical, files, diffs, reportCli, limit = DIFF_LIMIT }) {
  const out = `docs/specs/${id}_evidence/slices/${VERIFY_FILE}`;
  const L = [];
  L.push(`# ${id} 收尾驗收卡`, '', `spec：${specRel}｜基準 commit：${base}｜HEAD：${head}`, '');
  L.push('## 你要做的事', '');
  L.push('只做一件事：看下面的 diff 有沒有違反「約束清單」裡的任何一條。');
  L.push('- 只依約束清單判斷；不評 AC 做得對不對、不評程式風格、不提改進建議；spec 沒寫的事不算違反。');
  L.push('- 每個違反項要指出檔案與行號（新版行號；刪掉的寫舊版行號並在 what 註明）、改了什麼、違反哪一條的哪句話。');
  L.push('- 不確定時照樣列出，confidence 寫 low，why 寫還缺什麼才能確定；可以用 Read／Grep 看 diff 以外的程式確認，但不改任何檔。');
  L.push('- 機械檢查（紅綠燈先後、改動範圍）已由程式跑完，結果在「程式機械檢查」，不要重做。');
  L.push(`- 只寫 ${out}，不改其他檔、不 commit；寫完跑 node "${reportCli}" docs/specs/${id}_報告.html，到沒有資料問題為止。`);
  L.push('- 回報只寫「違反 N 件（high a、low b）＋ verify.json 路徑」，不貼過程。');
  L.push('', '## verify.json 格式', '', '```json');
  L.push(JSON.stringify({ model: '模型名', checked: ['N1', 'B1'], violations: [{ clause: 'B1', file: 'src/a.js', line: 12, what: '改了什麼（一句）', why: '違反這條的哪句話', confidence: 'high' }], notes: ['（選填）看不完或判不了的地方'] }, null, 2));
  L.push('```', '', 'checked 列出看過的每一條約束編號；沒有違反時 violations 寫空陣列。', '');
  L.push('## 約束清單', '', '### 不做什麼', '');
  L.push(...(constraints.outOfScope.length ? constraints.outOfScope.map((t, i) => t.replace(/^- /, `- **N${i + 1}** `)) : ['- （無）']));
  L.push('', '### 必須不變', '');
  L.push(...(constraints.baseline.length ? constraints.baseline.map((b) => b.text) : ['- （無）']));
  L.push('', '## 程式機械檢查', '', `finish-cli：${mechanical.lines.length ? mechanical.lines.join('；') : '通過'}`);
  L.push(...(mechanical.hits.length ? mechanical.hits.map((h) => `- ${h.id}：碰到 ${h.files.join('、')}${h.guardTests.length ? `；守護測試 ${h.guardTests.join('、')}` : '；沒有守護測試'}`) : ['- 改動沒碰到任何基準線的守護檔']));
  L.push('', `## 改動檔（${files.length} 個）`, '', ...(files.length ? files.map((f) => `- ${f}`) : ['- （無）']));
  let used = 0;
  const shown = [], skipped = [];
  for (const d of diffs) {
    if (used + d.text.length > limit) { skipped.push(d.file); continue; }
    used += d.text.length; shown.push(d);
  }
  L.push('', '## diff', '');
  if (shown.length) L.push('```diff', ...shown.map((d) => d.text.replace(/\n$/, '')), '```');
  else L.push('（沒有）');
  if (skipped.length) L.push('', `## 沒附 diff 的檔（超過上限，用 git diff ${base} HEAD -- <檔> 自己讀）`, '', ...skipped.map((f) => `- ${f}`));
  return L.join('\n') + '\n';
}

/** 讀 spec 與 git、寫卡片：回 { file, lines, files, skipped } 或 { error } */
export function writeVerifyCard(specFile) {
  // spec 與 toplevel 都解開 symlink／短檔名（macOS 的 /var → /private/var、Windows 的 RUNNER~1），同一套寫法才能算相對路徑
  const realOr = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const abs = realOr(path.resolve(specFile)), specsDir = path.dirname(abs);
  const id = (path.basename(abs).match(/^([A-Za-z]+-\d+)_/) || [])[1];
  if (!id) return { error: 'spec 檔名要以「<編號>_」開頭，取不到編號' };
  let top;
  try { top = normPath(realOr(git(specsDir, ['rev-parse', '--show-toplevel']).trim())); } catch (e) { return { error: `不是 git repo：${String(e.stderr || e.message).trim()}` }; }
  const fin = finish(top, abs);
  if (!fin.files) return { error: fin.err || 'finish 檢查失敗' };
  const spec = parseSpec(fs.readFileSync(abs, 'utf8'));
  fin.files = fin.files.filter((f) => f !== `docs/specs/${id}_回顧.md`); // 回顧文件不是改動，不用驗
  const { hits } = guardHits(guardList(spec), fin.files);
  const diffs = fin.files.map((f) => ({ file: f, text: git(top, ['--literal-pathspecs', 'diff', '--no-color', fin.base, 'HEAD', '--', f]) })).filter((d) => d.text);
  const md = buildVerifyCard({
    id, specRel: normPath(path.relative(top, abs)), base: fin.base, head: git(top, ['rev-parse', '--short', 'HEAD']).trim(),
    constraints: { outOfScope: spec.outOfScope, baseline: spec.baseline }, mechanical: { lines: [...fin.bad, ...fin.unknown], hits },
    files: fin.files, diffs, reportCli: normPath(path.join(path.dirname(fileURLToPath(import.meta.url)), 'report-cli.js')),
  });
  const file = cardPath(specsDir, id, 'verify');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, md);
  return { file, lines: md.split('\n').length, files: fin.files.length, skipped: (md.match(/^## 沒附 diff 的檔[\s\S]*$/m)?.[0].match(/^- /gm) || []).length };
}

function main() {
  const specFile = process.argv[2];
  if (!specFile || !/\.md$/i.test(specFile)) { console.error('用法：node verify-cli.js <docs/specs/<編號>_<標題>.md>'); process.exit(1); }
  let r;
  try { r = writeVerifyCard(specFile); } catch (e) { console.error(`驗收卡產生失敗：${String(e.stderr || e.message).trim()}`); process.exit(1); }
  if (r.error) { console.error(r.error); process.exit(1); }
  console.log(`驗收卡：${r.file.replace(/\\/g, '/')}（${r.lines} 行，改動檔 ${r.files} 個${r.skipped ? `，${r.skipped} 個超過上限沒附 diff` : ''}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

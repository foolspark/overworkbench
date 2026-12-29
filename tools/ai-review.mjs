#!/usr/bin/env node
// 本機 AI 審查：用本機已登入的 claude（訂閱或 API key，憑證不離開本機）審一個 PR，確認後用 gh 留言到 PR，
// 並在 PR head commit 回報 ai-review-local 狀態（通過 success、有阻擋級問題 failure）。
// 它可以代替人工審核：回報者的身份在 REVIEWER_ROLES（目前 admin）時，review-gate（.github/workflows/review-gate.yml）把通過視同核准；它本身不是必過檢查。
// 用法：雙擊根目錄「AI審查.cmd」，或 node tools/ai-review.mjs [PR 編號] [--yes]
//   不帶編號就列出開放中的 PR 讓你選（預設目前分支的 PR）；--yes 審完直接留言並回報，不再詢問
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = ['Bash(gh pr diff:*)', 'Bash(gh pr view:*)', 'Bash(git show:*)', 'Bash(git log:*)', 'Bash(git grep:*)', 'Read', 'Grep', 'Glob'];
const VERDICT_TEXT = { PASS: '✅ 通過（可代替人工審核）', BLOCK: '❌ 有阻擋級問題' };

/** 給 claude 的審查指示；sha 是 PR head，工作目錄可能在別的分支，所以 PR 版本的檔案要用 git show 讀 */
export function buildPrompt(pr, sha) {
  return `審查這個 repo 的 PR #${pr}（head commit ${sha}）。全程用繁體中文。

1. 先讀根目錄 CLAUDE.md，「安全底線」七條是硬限制；改到某個功能就到 docs/AI/features.md 找它的模組宣告，對照「不變量」欄。
2. 用 \`gh pr diff ${pr}\` 看改動。工作目錄不一定是這個 PR 的分支：PR 版本的檔案用 \`git show ${sha}:<路徑>\` 讀，要看呼叫端用 \`git grep <字串> ${sha}\`。陳述行為前先查證，不要猜。
3. 只列有實質影響的問題：錯誤、安全底線或模組不變量被破壞、漏改的呼叫端、該有卻沒有的測試。風格偏好與無關緊要的建議不列。
4. 只輸出審查結果本身（會原樣貼成 PR 留言），格式：
   - 第一行一句結論
   - 「### 阻擋級問題」：違反安全底線、會造成錯誤行為或資料遺失、會讓測試／CI 失敗的問題，每條附 \`檔案:行號\`；沒有就寫「無」
   - 「### 其他建議」：同樣附 \`檔案:行號\`；沒有就寫「無」
   - 最後一行單獨寫判定：沒有阻擋級問題寫「結論代碼：PASS」，有就寫「結論代碼：BLOCK」`;
}

/** 拆出判定：回傳 { verdict: 'PASS'|'BLOCK'|null, review: 去掉判定行的內容 }；找不到判定行就是 null（不回報狀態） */
export function parseVerdict(out) {
  const m = /^\s*結論代碼[:：]\s*(PASS|BLOCK)\s*$/m.exec(out);
  return { verdict: m ? m[1] : null, review: out.replace(/^\s*結論代碼[:：].*$/gm, '').trim() };
}

/** PR 留言內容：標明是本機 AI 審查與判定，附審的是哪個 commit */
export function formatComment(review, sha, verdict) {
  const head = verdict ? `判定：${VERDICT_TEXT[verdict]}\n\n` : '';
  return `## 🤖 本機 AI 審查\n\n${head}${review.trim()}\n\n---\n<sub>審查的 commit：${sha.slice(0, 7)}，由 tools/ai-review.mjs 在本機產生</sub>\n`;
}

const sh = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function pickPr(rl) {
  const list = JSON.parse(sh('gh', ['pr', 'list', '--state', 'open', '--json', 'number,title,headRefName,author']));
  if (!list.length) throw new Error('目前沒有開放中的 PR');
  let cur = '';
  try { cur = sh('git', ['branch', '--show-current']); } catch {}
  const def = list.find(p => p.headRefName === cur) || list[0];
  console.log('開放中的 PR：');
  for (const p of list) console.log(`  ${p.number === def.number ? '*' : ' '} #${p.number}  ${p.title}  (${p.headRefName}, ${p.author.login})`);
  const ans = (await rl.question(`要審哪個 PR？[${def.number}] `)).trim().replace(/^#/, '');
  return ans ? Number(ans) : def.number;
}

/** 跑本機 claude：提示從 stdin 餵（避免命令列長度與引號問題），只准唯讀工具 */
function runClaude(prompt) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const args = ['-p', '--allowedTools', ...TOOLS];
    // Windows 上 claude 可能是 .cmd 包裝，要經 shell；參數都不含雙引號，包起來即可
    const child = spawn('claude', win ? args.map(a => `"${a}"`) : args, { cwd: ROOT, shell: win, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', d => { out += d; });
    child.on('error', e => reject(new Error(`找不到或無法執行 claude：${e.message}`)));
    child.on('close', code => code === 0 && out.trim() ? resolve(out) : reject(new Error(`claude 結束碼 ${code}，沒有產生審查結果`)));
    child.stdin.end(prompt);
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const yes = argv.includes('--yes');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const arg = argv.find(a => /^#?\d+$/.test(a));
    const pr = arg ? Number(arg.replace('#', '')) : await pickPr(rl);
    const info = JSON.parse(sh('gh', ['pr', 'view', String(pr), '--json', 'headRefOid,title,state']));
    if (info.state !== 'OPEN') console.log(`注意：PR #${pr} 狀態是 ${info.state}`);
    // 讓 git show 讀得到 PR head（fork 來的 PR 也行）
    sh('git', ['fetch', '--quiet', 'origin', `pull/${pr}/head`]);
    console.log(`\n審查 #${pr}「${info.title}」(${info.headRefOid.slice(0, 7)})，通常要幾分鐘…\n`);
    const { verdict, review } = parseVerdict(await runClaude(buildPrompt(pr, info.headRefOid)));
    const body = formatComment(review, info.headRefOid, verdict);
    console.log(body);
    if (!verdict) console.log('注意：審查結果沒有判定行，只會留言、不回報 ai-review-local 狀態。');
    const go = yes || /^y/i.test((await rl.question(`留言${verdict ? '並回報判定' : ''}到 PR #${pr}？(y/N) `)).trim());
    if (!go) { console.log('沒有留言。'); return; }
    const f = join(tmpdir(), `ai-review-${pr}-${Date.now()}.md`);
    writeFileSync(f, body, 'utf8');
    try { console.log(sh('gh', ['pr', 'comment', String(pr), '--body-file', f])); } finally { unlinkSync(f); }
    // 狀態綁在審查當下的 head commit：之後再 push，review-gate 就不再採計這次結果
    if (verdict) {
      const ok = verdict === 'PASS';
      sh('gh', ['api', `repos/{owner}/{repo}/statuses/${info.headRefOid}`, '-f', `state=${ok ? 'success' : 'failure'}`,
        '-f', 'context=ai-review-local', '-f', `description=本機 AI 審查${ok ? '通過' : '有阻擋級問題'}`]);
      console.log(`已回報 ai-review-local：${ok ? 'success' : 'failure'}`);
    }
  } finally {
    rl.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(`\n失敗：${e.message}`); process.exitCode = 1; });
}

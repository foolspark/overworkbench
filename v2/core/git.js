// 未 push commit 狀態與「整理未 push」背景 job。只比對本機的遠端參考，不 fetch、不 push。
// 兩個數要分清楚（合併過已發布分支時兩者會差很多）：
//   ahead       領先上游幾筆（僅供參考）
//   unpublished 不在任何遠端分支上的 commit＝唯一可以安全改寫的範圍
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const git = (cwd, args, timeout = 15000) => new Promise((resolve) => {
  execFile('git', args, { cwd, windowsHide: true, timeout, maxBuffer: 4 << 20 }, (e, out, err) =>
    resolve({ ok: !e, out: String(out || '').trim(), err: String(err || '').trim() || (e ? String(e.message || e) : '') }));
});
const lines = (s) => (s ? s.split('\n').map((l) => { const [hash, ...t] = l.split('\t'); return { hash, subject: t.join('\t') }; }) : []);

// 目前所在的分支（資訊欄顯示用，不看遠端）：不是 git repo → null；
// symbolic-ref 在還沒有 commit 的新 repo 也拿得到分支名；detached HEAD（含 rebase 進行中）回短 hash 並標 detached
export async function branchOf(dir) {
  const sym = await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], 5000);
  if (sym.ok && sym.out) return { branch: sym.out, detached: false };
  const head = await git(dir, ['rev-parse', '--short', 'HEAD'], 5000);
  return head.ok && head.out ? { branch: head.out, detached: true } : null;
}

// 遠端網址 → 網頁上的 repo 首頁（純函式）。只認 https／ssh／scp 形式（git@host:owner/repo），
// 本機路徑、file://、其他協定回 null；https 網址裡的帳號密碼（token）一律去掉，絕不放進要開的網址。
export function repoWebUrl(remote) {
  const s = String(remote || '').trim();
  let host, p;
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(s);
  if (scp) [, host, p] = scp;
  else {
    let u; try { u = new URL(s); } catch { return null; }
    if (!/^(https?|ssh|git\+ssh):$/.test(u.protocol) || !u.hostname) return null;
    host = u.hostname; p = u.pathname;
  }
  p = p.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!host || !p || p.split('/').length < 2) return null;
  return `https://${host}/${p}`;
}

// repo 首頁＋分支名 → 分支頁（純函式）。GitHub／GitLab／Bitbucket 有固定格式；其他主機不猜，回 repo 首頁。
export function branchWebUrl(repo, branch) {
  if (!repo) return null;
  if (!branch) return repo;
  const ref = branch.split('/').map(encodeURIComponent).join('/');
  const host = new URL(repo).hostname.toLowerCase();
  if (host === 'github.com') return `${repo}/tree/${ref}`;
  if (host === 'gitlab.com' || host.startsWith('gitlab.')) return `${repo}/-/tree/${ref}`;
  if (host === 'bitbucket.org') return `${repo}/src/${ref}`;
  return repo;
}

// 資訊欄點分支要開的網頁：遠端取該分支的上游 remote → origin → 第一個；上游沒有這個分支（還沒推、detached）就開 repo 首頁。
// 只看本機的遠端參考，不 fetch。沒有能轉成網頁的遠端 → null。
export async function branchPage(dir, b) {
  const remotes = (await git(dir, ['remote'], 5000)).out.split('\n').filter(Boolean);
  if (!remotes.length) return null;
  const name = b && !b.detached ? b.branch : '';
  const upRemote = name ? (await git(dir, ['config', '--get', `branch.${name}.remote`], 5000)).out : '';
  const remote = remotes.includes(upRemote) ? upRemote : remotes.includes('origin') ? 'origin' : remotes[0];
  const repo = repoWebUrl((await git(dir, ['remote', 'get-url', remote], 5000)).out);
  if (!repo) return null;
  if (!name) return repo;
  const merge = (await git(dir, ['config', '--get', `branch.${name}.merge`], 5000)).out.replace(/^refs\/heads\//, '');
  const target = upRemote === remote && merge ? merge : name;
  const pushed = (await git(dir, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${target}`], 5000)).ok;
  return pushed ? branchWebUrl(repo, target) : repo;
}

// 不是 git repo、或完全沒有遠端（整段歷史都會被算成「沒發布」）→ 全 0；
// 沒有上游時 ahead 為 0，但 unpublished 照算（還沒推過的本機新分支也可能需要整理）
export async function unpushed(dir) {
  const none = { upstream: null, branch: null, ahead: 0, behind: 0, unpublished: 0, commits: [] };
  const [inRepo, remotes] = await Promise.all([git(dir, ['rev-parse', '--is-inside-work-tree']), git(dir, ['remote'])]);
  if (!inRepo.ok || inRepo.out !== 'true' || !remotes.out) return none;
  const [branch, up, unpub] = await Promise.all([
    git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
    git(dir, ['rev-list', '--count', 'HEAD', '--not', '--remotes']),
  ]);
  const upstream = up.ok && up.out ? up.out : null;
  const [behind, ahead] = upstream ? (await git(dir, ['rev-list', '--left-right', '--count', '@{u}...HEAD'])).out.split(/\s+/).map((n) => Number(n) || 0) : [0, 0];
  const unpublished = Number(unpub.out) || 0;
  const log = unpublished ? await git(dir, ['log', '--format=%h%x09%s', '-n', '50', 'HEAD', '--not', '--remotes']) : { out: '' };
  return { upstream, branch: branch.out, ahead, behind, unpublished, commits: lines(log.out) };
}

// 詳細接續的備援擷取（T-026 R4）：最近 5 筆 commit（--oneline）與未 commit 的檔名（最多 30 個）。不跑 git diff、不碰遠端。
// 不是 git repo＝都空。dir 由呼叫端先確認是已知專案目錄
export async function recentOf(dir) {
  const inRepo = await git(dir, ['rev-parse', '--is-inside-work-tree']);
  if (!inRepo.ok || inRepo.out !== 'true') return { log: [], status: [] };
  const [log, st] = await Promise.all([git(dir, ['log', '--oneline', '-5']), git(dir, ['-c', 'core.quotepath=false', 'status', '--porcelain'])]);
  return {
    log: log.ok && log.out ? log.out.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5) : [],
    status: st.ok && st.out ? st.out.split('\n').map((l) => l.replace(/^[ MADRCUT?!]{1,2}\s+/, '').trim()).filter(Boolean).slice(0, 30) : [],
  };
}

// 最近 n 筆 commit 的主旨（新的在前，不分有沒有 push；T-031 盤點快照用）。不是 repo、沒有 commit、git 失敗＝空陣列。
export async function recentSubjects(dir, n = 50) {
  const k = Math.max(1, Math.min(200, Math.floor(Number(n)) || 50));
  const r = await git(dir, ['log', '--format=%s', '-n', String(k)]);
  return r.ok && r.out ? r.out.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

// 整理未 push：在拋棄式 worktree（detached HEAD）讓獨立 claude -p 重組，
// app 驗證「tree 相同、只改寫了沒發布的 commit」後才用 update-ref（比對舊值）把分支指過去。
// 工作目錄與未 commit 修改不受影響（tree 相同）；舊 HEAD 留在 refs/cc-backup/ 可還原。
export function buildReorganizePrompt(n) {
  return `請照 commit-reorganize skill 的流程，依主題重新整理目前 HEAD 上「還沒發布到任何遠端」的 commit（共 ${n} 筆，範圍＝\`git log HEAD --not --remotes\`）。

這是 App 開的拋棄式 worktree（detached HEAD），注意：
- 直接在 detached HEAD 上做，不要建立或切換任何分支（包含 skill 說的 backup 分支，App 已自己備份）。
- 已在任何遠端分支上的 commit 一律不要改寫；不要 push、不要動 remote。
- 最終內容必須與開始時的 HEAD 完全相同（\`git diff <開始時的 HEAD> HEAD\` 為空），工作目錄最後要乾淨。
- 不要問問題，分組與訊息自己判斷。

做完只回一句結論（例如「12 筆整理成 4 筆：…」），不要其他文字。`;
}

const listOf = async (dir, rev) => lines((await git(dir, ['log', '--format=%h%x09%s', '-n', '50', rev, '--not', '--remotes'])).out);
const must = async (dir, args, msg) => { const r = await git(dir, args); if (!r.ok) throw new Error(`${msg}：${r.err}`); return r.out; };

// run(prompt, { cwd, signal }) → 文字；預設經 runBackground('reorganize')（旗標、逾時、模型都由 bgjobs.js 決定），測試可換成假的 agent
export async function reorganize(dir, { signal, progress = () => {}, run } = {}) {
  const st = await unpushed(dir);
  if (!st.unpublished) throw new Error('沒有還沒發布的 commit');
  if (!st.branch || st.branch === 'HEAD') throw new Error('目前不在分支上（detached HEAD 或 rebase 進行中）');
  const oldHead = await must(dir, ['rev-parse', 'HEAD'], '讀不到 HEAD');
  const before = await listOf(dir, oldHead);
  // mkdtemp 保證名稱唯一（只用時間戳時，兩個行程同一毫秒整理會撞到同一個資料夾，#98）；git worktree add 接受已存在的空資料夾
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-reorg-'));
  try {
    await must(dir, ['worktree', 'add', '--detach', wt, oldHead], '建立 worktree 失敗');
    progress(`獨立 agent 整理 ${st.unpublished} 筆 commit 中（約 1–5 分鐘）…`);
    if (!run) { const { runBackground } = await import('./bgjobs.js'); run = async (prompt, o) => (await runBackground('reorganize', { prompt, ...o })).text; }
    const said = await run(buildReorganizePrompt(st.unpublished), { cwd: wt, signal });
    progress('驗證整理結果…');
    const newHead = await must(wt, ['rev-parse', 'HEAD'], '讀不到整理後的 HEAD');
    if (newHead === oldHead) return { dir, branch: st.branch, changed: false, before, after: before, summary: String(said || '').trim().slice(0, 300) };
    if ((await git(wt, ['status', '--porcelain', '--untracked-files=no'])).out) throw new Error('agent 留下沒 commit 的修改，已放棄（原分支沒動）');
    const [t0, t1] = await Promise.all([must(dir, ['rev-parse', oldHead + '^{tree}'], 'tree'), must(dir, ['rev-parse', newHead + '^{tree}'], 'tree')]);
    if (t0 !== t1) throw new Error('整理後內容與原本不同，已放棄（原分支沒動）');
    const dropped = (await git(dir, ['rev-list', oldHead, '^' + newHead])).out.split('\n').filter(Boolean);
    const unpub = new Set((await git(dir, ['rev-list', oldHead, '--not', '--remotes'])).out.split('\n').filter(Boolean));
    if (dropped.some((h) => !unpub.has(h))) throw new Error('agent 動到了已發布的 commit，已放棄（原分支沒動）');
    const backup = `refs/cc-backup/${st.branch}-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`;
    await must(dir, ['update-ref', backup, oldHead], '建立備份 ref 失敗');
    await must(dir, ['update-ref', '-m', 'cc: 整理未 push', 'refs/heads/' + st.branch, newHead, oldHead], '分支在整理期間有變動，已放棄');
    return { dir, branch: st.branch, changed: true, before, after: await listOf(dir, newHead), backup, restore: `git update-ref refs/heads/${st.branch} ${oldHead.slice(0, 12)}`, summary: String(said || '').trim().slice(0, 300) };
  } finally {
    await git(dir, ['worktree', 'remove', '--force', wt]);
    try { fs.rmSync(wt, { recursive: true, force: true }); } catch { /* Windows 檔案被鎖住時刪不掉：不蓋掉整理結果，留給系統清 tmp */ } // add 或 remove 失敗時資料夾還在；刪掉後 prune 才清得掉登記
    await git(dir, ['worktree', 'prune']);
  }
}

// ── 使用者插件包的 Git 來源（T-011 R5、D9）：系統 git、https 或本機路徑、選填 branch／tag；run 由 opts 注入（比照 reorganize，測試用假 git）──
// run(args, { cwd, timeout }) → { ok, out, err }；預設＝真的 git。一律帶逾時；url 前面放 '--'，不會被當成選項
const gitRun = (args, { cwd, timeout }) => git(cwd, args, timeout);
export const GIT_TIMEOUT_MS = 120000;
/** clone 到 dest（淺 clone）；失敗或逾時丟錯（訊息帶 git 的 stderr） */
export async function clone(url, { branch = '', dest, timeout = GIT_TIMEOUT_MS, run = gitRun } = {}) {
  if (!dest) throw new Error('clone：dest 必填');
  const args = ['clone', '--depth', '1', ...(branch ? ['--branch', branch] : []), '--', url, dest];
  const r = await run(args, { cwd: path.dirname(dest), timeout });
  if (!r.ok) throw new Error(`git clone 失敗：${r.err || '（沒有訊息）'}`);
}
/** 在 dir 裡 pull（只快轉）；失敗或逾時丟錯 */
export async function pull(dir, { timeout = GIT_TIMEOUT_MS, run = gitRun } = {}) {
  const r = await run(['pull', '--ff-only'], { cwd: dir, timeout });
  if (!r.ok) throw new Error(`git pull 失敗：${r.err || '（沒有訊息）'}`);
}
/** 目前的 commit（比對「預覽的那一版」與「pull 下來的那一版」是不是同一個） */
export async function headOf(dir, { run = gitRun } = {}) {
  const r = await run(['rev-parse', 'HEAD'], { cwd: dir, timeout: 15000 });
  return r.ok ? r.out.trim() : null;
}

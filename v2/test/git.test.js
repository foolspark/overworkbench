// 「整理未 push」後端：用拋棄式 bare repo＋clone 驗證沒發布 commit 的偵測與重組護欄
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-git-'));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
const BARE = path.join(HOME, 'remote.git'), WORK = path.join(HOME, 'work', 'repo'), PLAIN = path.join(HOME, 'work', 'plain'), LOCAL = path.join(HOME, 'work', 'local');
const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
const commit = (msg, dir = WORK) => { fs.writeFileSync(path.join(dir, 'a.txt'), msg + Math.random()); g(dir, 'add', '.'); g(dir, 'commit', '-qm', msg); };
let srv, get, post;

before(async () => {
  fs.mkdirSync(PLAIN, { recursive: true }); fs.mkdirSync(LOCAL, { recursive: true });
  g(HOME, 'init', '-q', '--bare', BARE);
  g(HOME, 'clone', '-q', BARE, WORK);
  commit('init'); g(WORK, 'push', '-q', '-u', 'origin', 'HEAD');
  g(LOCAL, 'init', '-q'); commit('只在本機', LOCAL);
  // 已知專案目錄＝對話的 cwd，造對話讓 server 認得
  for (const [i, cwd] of [WORK, PLAIN].entries()) {
    const sid = `7777777${i}-7777-4777-8777-777777777777`;
    const dir = path.join(HOME, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, sid + '.jsonl'), JSON.stringify({ type: 'user', sessionId: sid, cwd, message: { role: 'user', content: 'x' } }) + '\n');
  }
  // 「整理未 push」屬於「開發流程」插件，全新 CC_HOME 預設不開
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { devflow: true } }));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  // 每次開新連線：測試用 execFileSync 跑 git 會卡住 event loop，git 慢時閒置超過 server 的 keepAliveTimeout（5 秒），
  // 計時器解凍後才關掉舊連線，fetch 剛好重用到它就 ECONNRESET
  const req = (method, p, b) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: H, agent: false }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    r.on('error', reject); r.end(b === undefined ? undefined : JSON.stringify(b));
  });
  get = (p) => req('GET', p);
  post = (p, b) => req('POST', p, b);
});
after(() => { srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('git.unpushed：都已推 → 0；非 repo、沒有任何遠端的本機 repo → 0（不把整段歷史當成要整理）', async () => {
  const git = await import('../core/git.js');
  assert.equal((await git.unpushed(WORK)).unpublished, 0);
  for (const d of [PLAIN, LOCAL]) { const p = await git.unpushed(d); assert.deepEqual([p.upstream, p.ahead, p.unpublished], [null, 0, 0], d); }
});

test('git.branchOf：分支名、detached HEAD 標 detached、非 repo → null；/api/branch 只認已知專案目錄', async () => {
  const git = await import('../core/git.js');
  const cur = g(WORK, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
  assert.deepEqual(await git.branchOf(WORK), { branch: cur, detached: false });
  assert.equal(await git.branchOf(PLAIN), null);
  const d = path.join(HOME, 'work', 'detached'); g(HOME, 'clone', '-q', BARE, d); g(d, 'checkout', '-q', '--detach');
  const b = await git.branchOf(d); assert.equal(b.detached, true); assert.match(b.branch, /^[0-9a-f]{7,}$/);
  const r = await get('/api/branch?dir=' + encodeURIComponent(WORK));
  assert.deepEqual([r.ok, r.branch, r.detached], [true, cur, false]);
  assert.deepEqual([(await get('/api/branch?dir=' + encodeURIComponent(PLAIN))).branch], [null]);
  assert.equal((await get('/api/branch?dir=' + encodeURIComponent(path.join(HOME, 'nope')))).ok, false);
});

test('git.repoWebUrl／branchWebUrl：ssh／scp／https 轉成網頁、去掉帳密；本機路徑回 null；分支頁依主機', async () => {
  const { repoWebUrl, branchWebUrl } = await import('../core/git.js');
  for (const u of ['git@github.com:foolspark/overworkbench.git', 'https://github.com/foolspark/overworkbench.git',
    'https://user:ghp_secret@github.com/foolspark/overworkbench', 'ssh://git@github.com:22/foolspark/overworkbench.git/'])
    assert.equal(repoWebUrl(u), 'https://github.com/foolspark/overworkbench', u);
  for (const u of ['/srv/remote.git', 'file:///srv/r.git', 'C:\\r.git', '', 'https://github.com/only-owner'])
    assert.equal(repoWebUrl(u), null, u);
  const R = 'https://github.com/o/r';
  assert.equal(branchWebUrl(R, 'main'), R + '/tree/main');
  assert.equal(branchWebUrl(R, 'feat/a b#1'), R + '/tree/feat/a%20b%231');
  assert.equal(branchWebUrl('https://gitlab.com/g/r', 'dev'), 'https://gitlab.com/g/r/-/tree/dev');
  assert.equal(branchWebUrl('https://bitbucket.org/o/r', 'dev'), 'https://bitbucket.org/o/r/src/dev');
  assert.equal(branchWebUrl('https://git.example.com/o/r', 'dev'), 'https://git.example.com/o/r');
  assert.equal(branchWebUrl(R, ''), R);
});

test('git.branchPage：已推的分支開分支頁、沒推的開 repo 首頁、detached 開首頁、遠端是本機路徑 → null', async () => {
  const git = await import('../core/git.js');
  assert.equal(await git.branchPage(WORK, await git.branchOf(WORK)), null, '遠端是本機 bare repo');
  assert.equal(await git.branchPage(PLAIN, null), null);
  const d = path.join(HOME, 'work', 'gh'); g(HOME, 'clone', '-q', BARE, d);
  g(d, 'remote', 'set-url', 'origin', 'git@github.com:o/r.git');
  const cur = g(d, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
  assert.equal(await git.branchPage(d, await git.branchOf(d)), `https://github.com/o/r/tree/${cur}`);
  g(d, 'checkout', '-q', '-b', 'feat/new');
  assert.equal(await git.branchPage(d, await git.branchOf(d)), 'https://github.com/o/r', '還沒推的分支');
  g(d, 'checkout', '-q', '--detach');
  assert.equal(await git.branchPage(d, await git.branchOf(d)), 'https://github.com/o/r');
});

test('API：/api/branch 帶 web 與 local；開分支頁、開資料夾都只認已知專案目錄', async () => {
  const r = await get('/api/branch?dir=' + encodeURIComponent(WORK));
  assert.deepEqual([r.web, r.local], [null, true]);
  assert.equal((await post('/api/branch/open', { dir: WORK })).ok, false, '沒有可開的網頁就不開');
  for (const p of ['/api/branch/open', '/api/reveal-dir']) {
    const x = await post(p, { dir: os.tmpdir() });
    assert.equal(x.ok, false, p); assert.match(x.error, /不是已知/);
  }
});

test('API：列出沒發布的 commit（新的在前）；未知目錄被拒；push 端點已移除', async () => {
  commit('feat: 一'); commit('fix: 二');
  const s = await get('/api/git/status?dir=' + encodeURIComponent(WORK));
  assert.equal(s.ok, true); assert.deepEqual([s.ahead, s.unpublished], [2, 2]); assert.match(s.upstream, /^origin\//);
  assert.deepEqual(s.commits.map((c) => c.subject), ['fix: 二', 'feat: 一']);
  const bad = await get('/api/git/status?dir=' + encodeURIComponent(os.tmpdir()));
  assert.equal(bad.ok, false); assert.match(bad.error, /不是已知/);
  const push = await post('/api/git/push', { dir: WORK });
  assert.equal(push.ok, false, 'App 不 push');
  assert.equal(g(BARE, 'log', '-1', '--format=%s').trim(), 'init', '遠端沒有被動到');
});

// 本機分支追蹤名稱不同的上游，且合併過已發布的 feature 分支
test('合併過已發布分支：只有沒發布過的算進可整理範圍', async () => {
  const main = g(WORK, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
  g(WORK, 'push', '-q', 'origin', `${main}:stable`);
  g(WORK, 'checkout', '-q', '-b', 'feature'); commit('feat: 已發布一'); commit('feat: 已發布二'); g(WORK, 'push', '-q', 'origin', 'feature');
  g(WORK, 'checkout', '-q', '-b', 'topic', 'origin/stable');
  g(WORK, 'merge', '-q', '--no-ff', '-m', 'merge feature', 'feature'); commit('feat: 本機專屬');
  const s = await get('/api/git/status?dir=' + encodeURIComponent(WORK));
  assert.equal(s.branch, 'topic'); assert.equal(s.upstream, 'origin/stable');
  assert.deepEqual([s.ahead, s.unpublished], [4, 2], '領先上游 4 筆（含已發布的 2 筆），能整理的只有 merge＋專屬 2 筆');
  assert.deepEqual(s.commits.map((c) => c.subject), ['feat: 本機專屬', 'merge feature']);
});

// 用假的 agent（不叫真的 claude）在 worktree 裡改寫，驗證 app 端的護欄
test('reorganize：在 worktree 壓成一筆、套用到分支；工作目錄的未 commit 修改不動；留備份 ref', async () => {
  const git = await import('../core/git.js');
  fs.writeFileSync(path.join(WORK, 'dirty.txt'), '沒 commit 的修改');
  const head0 = g(WORK, 'rev-parse', 'HEAD').trim();
  const squash = async (prompt, { cwd }) => {
    assert.notEqual(path.resolve(cwd), path.resolve(WORK), '在拋棄式 worktree 裡做');
    const base = g(cwd, 'rev-parse', 'origin/feature').trim(); // 已發布的 feature 是最近的已發布祖先
    g(cwd, 'reset', '-q', '--soft', base); g(cwd, 'commit', '-qm', 'feat: 整理後');
    return '2 筆整理成 1 筆';
  };
  const r = await git.reorganize(WORK, { run: squash });
  assert.equal(r.changed, true); assert.equal(r.summary, '2 筆整理成 1 筆');
  assert.deepEqual(r.after.map((c) => c.subject), ['feat: 整理後']);
  assert.equal(g(WORK, 'rev-parse', r.backup).trim(), head0, '備份 ref 指向舊 HEAD');
  assert.equal(g(WORK, 'diff', head0, 'HEAD', '--stat').trim(), '', '內容相同');
  assert.equal(fs.readFileSync(path.join(WORK, 'dirty.txt'), 'utf8'), '沒 commit 的修改');
  assert.equal(g(WORK, 'worktree', 'list').trim().split('\n').length, 1, 'worktree 已清掉');
  fs.rmSync(path.join(WORK, 'dirty.txt'));
});

test('reorganize：agent 改了內容或動到已發布的 commit → 放棄，原分支不動', async () => {
  const git = await import('../core/git.js');
  commit('fix: 再一筆');
  const head0 = g(WORK, 'rev-parse', 'HEAD').trim();
  const changeContent = async (p, { cwd }) => { fs.writeFileSync(path.join(cwd, 'a.txt'), '改掉'); g(cwd, 'commit', '-qam', 'x'); return 'ok'; };
  await assert.rejects(git.reorganize(WORK, { run: changeContent }), /內容與原本不同/);
  const rewritePublished = async (p, { cwd }) => { g(cwd, 'reset', '-q', '--soft', 'origin/stable~0^'); g(cwd, 'commit', '-qm', 'all'); return 'ok'; };
  await assert.rejects(git.reorganize(WORK, { run: rewritePublished }), /已發布/);
  assert.equal(g(WORK, 'rev-parse', 'HEAD').trim(), head0);
});

// 拋棄式 repo：一筆已推、兩筆沒推（每題自己建，不依賴 WORK 被前面幾題改成什麼樣）
const freshRepo = (name) => {
  const bare = path.join(HOME, name + '.git'), dir = path.join(HOME, 'work', name);
  g(HOME, 'init', '-q', '--bare', bare); g(HOME, 'clone', '-q', bare, dir);
  commit('init', dir); g(dir, 'push', '-q', '-u', 'origin', 'HEAD');
  commit('feat: a', dir); commit('feat: b', dir);
  return dir;
};
const squash2 = (seen) => async (p, { cwd }) => { seen.push(cwd); g(cwd, 'reset', '-q', '--soft', 'HEAD~2'); g(cwd, 'commit', '-qm', 'feat: 整理後'); return 'ok'; };
const wtCount = (dir) => g(dir, 'worktree', 'list').trim().split('\n').length;

test('reorganize：同一毫秒兩次整理各用不同的拋棄式 worktree、兩次都成功（#98）', async (t) => {
  const git = await import('../core/git.js');
  const A = freshRepo('same-ms-a'), B = freshRepo('same-ms-b');
  const seen = [];
  t.mock.method(Date, 'now', () => 1700000000000);
  const rs = await Promise.allSettled([git.reorganize(A, { run: squash2(seen) }), git.reorganize(B, { run: squash2(seen) })]);
  t.mock.restoreAll();
  assert.deepEqual(rs.map((r) => r.status), ['fulfilled', 'fulfilled'], String(rs.find((r) => r.reason)?.reason));
  assert.equal(seen.length, 2); assert.notEqual(seen[0], seen[1], '兩次的 worktree 路徑不同');
  for (const d of [A, B]) assert.equal(wtCount(d), 1, 'worktree 已清掉');
  for (const c of seen) assert.equal(fs.existsSync(c), false, '拋棄式資料夾已刪');
});

test('reorganize：驗證失敗、取消、成功、建不了 worktree，拋棄式 worktree 都不留（#98）', async () => {
  const git = await import('../core/git.js');
  const R = freshRepo('cleanup');
  const tmp = fs.mkdtempSync(path.join(HOME, 'tmp-')); // os.tmpdir() 每次都重讀環境變數（POSIX 看 TMPDIR、Windows 看 TEMP／TMP）：導到這裡才看得出有沒有殘留
  const TMP_ENV = ['TMPDIR', 'TEMP', 'TMP'], old = TMP_ENV.map((k) => process.env[k]);
  for (const k of TMP_ENV) process.env[k] = tmp;
  try {
    const seen = [];
    const changeContent = async (p, { cwd }) => { seen.push(cwd); fs.writeFileSync(path.join(cwd, 'a.txt'), '改掉'); g(cwd, 'commit', '-qam', 'x'); return 'ok'; };
    await assert.rejects(git.reorganize(R, { run: changeContent }), /內容與原本不同/);
    const ac = new AbortController();
    const cancelled = (p, { cwd, signal }) => new Promise((_, reject) => { seen.push(cwd); signal.addEventListener('abort', () => reject(new Error('已取消'))); ac.abort(); });
    await assert.rejects(git.reorganize(R, { signal: ac.signal, run: cancelled }), /已取消/);
    assert.equal((await git.reorganize(R, { run: squash2(seen) })).changed, true);
    assert.equal(seen.length, 3);
    for (const c of seen) { assert.ok(c.startsWith(tmp + path.sep), c); assert.equal(fs.existsSync(c), false, '拋棄式資料夾已刪'); }
    // .git/worktrees 被檔案佔住 → git worktree add 失敗，先建好的空資料夾也要收掉
    const wtAdmin = path.join(R, '.git', 'worktrees');
    fs.rmSync(wtAdmin, { recursive: true, force: true }); fs.writeFileSync(wtAdmin, '');
    commit('feat: c', R);
    await assert.rejects(git.reorganize(R, { run: squash2(seen) }), /建立 worktree 失敗/);
    fs.rmSync(wtAdmin);
    assert.deepEqual(fs.readdirSync(tmp), [], 'TMPDIR 底下沒有殘留');
    assert.equal(wtCount(R), 1, 'worktree list 只剩主工作樹');
  } finally {
    TMP_ENV.forEach((k, i) => { if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i]; });
  }
});

// ── T-031 S3：盤點快照的 git 部分（R4）──────────────────────────
// buildSnapshot 在 S4 才有；這裡照 R4 用同樣的取法（unpushed／recentSubjects／gitInfo，各自 try/catch）組出 git 部分，鎖住 S4 會依賴的函式行為
const snapGit = async (dir) => {
  const git = await import('../core/git.js');
  const { gitInfo } = await import('../core/spec/git.js');
  const out = { unpushed: 0, unpublished: false, commits: [], subjects: [], changes: [], changedCount: 0 };
  try { const u = await git.unpushed(dir); out.unpushed = u.ahead; out.unpublished = u.unpublished > 0; out.commits = u.commits; } catch { /* 留空 */ }
  try { out.subjects = await git.recentSubjects(dir, 50); } catch { /* 留空 */ }
  try { const i = await gitInfo(dir); out.changes = (i.changes || []).map((l) => l.replace(/^[ MADRCUT?!]{1,2}\s+/, '').trim()); out.changedCount = out.changes.length; } catch { /* 留空 */ }
  return out;
};

test('AC4.1 快照 git 部分含未 push 清單、最近 50 筆主旨與未 commit 檔名', async () => {
  const git = await import('../core/git.js');
  const bare = path.join(HOME, 's3-remote.git'), w = path.join(HOME, 'work', 's3-repo');
  g(HOME, 'init', '-q', '--bare', bare); g(HOME, 'clone', '-q', bare, w);
  for (const m of ['p1', 'p2', 'p3']) commit(m, w);
  g(w, 'push', '-q', '-u', 'origin', 'HEAD');
  for (const m of ['u1', 'u2']) commit(m, w);
  fs.writeFileSync(path.join(w, 'a.txt'), '改過'); fs.writeFileSync(path.join(w, 'new.txt'), '新');
  assert.deepEqual(await git.recentSubjects(w, 50), ['u2', 'u1', 'p3', 'p2', 'p1']);
  assert.deepEqual(await git.recentSubjects(w, 2), ['u2', 'u1']);
  const s = await snapGit(w);
  assert.equal(s.unpushed, 2); assert.equal(s.commits.length, 2);
  assert.deepEqual(s.commits.map((c) => c.subject), ['u2', 'u1']);
  assert.equal(s.subjects.length, 5);
  assert.deepEqual([...s.changes].sort(), ['a.txt', 'new.txt']); assert.equal(s.changedCount, 2);
  // B7：形狀與上限不變
  const u = await git.unpushed(w);
  assert.deepEqual(Object.keys(u).sort(), ['ahead', 'behind', 'branch', 'commits', 'unpublished', 'upstream']);
  assert.equal(u.ahead, 2); assert.equal(u.unpublished, 2);
  const r = await git.recentOf(w);
  assert.equal(r.log.length, 5); assert.equal(r.status.length, 2);
  for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(w, `f${i}.txt`), 'x');
  assert.equal((await git.recentOf(w)).status.length, 30, 'status 截 30 筆');
  for (let i = 0; i < 52; i++) commit('b' + i, w);
  assert.equal((await git.unpushed(w)).commits.length, 50, 'commits 上限 50');
  assert.equal((await git.recentSubjects(w, 50)).length, 50);
  assert.equal((await git.recentOf(w)).log.length, 5, 'log 5 筆');
});

test('AC4.2 非 repo 回空不丟例外、無遠端 repo 照常取主旨與未 commit 檔', async () => {
  const git = await import('../core/git.js');
  const plain = fs.mkdtempSync(path.join(HOME, 's3-plain-'));
  assert.deepEqual(await git.recentSubjects(plain, 50), []);
  assert.deepEqual(await snapGit(plain), { unpushed: 0, unpublished: false, commits: [], subjects: [], changes: [], changedCount: 0 });
  const loc = fs.mkdtempSync(path.join(HOME, 's3-local-'));
  g(loc, 'init', '-q'); commit('l1', loc); commit('l2', loc);
  fs.writeFileSync(path.join(loc, 'dirty.txt'), '未追蹤');
  const s = await snapGit(loc), u = await git.unpushed(loc);
  assert.equal(s.unpushed, u.ahead); assert.equal(s.unpublished, u.unpublished > 0); assert.deepEqual(s.commits, u.commits);
  assert.deepEqual(s.subjects, ['l2', 'l1']);
  assert.equal(s.changedCount, 1);
});

// ── T-036 S5：git 狀態脫離 devflow 閘門（D8）──────────────────────
test('AC4.1 devflow 升到 1.0.4、關閉時 git 狀態仍回資料、只有 reorganize 回 off', async () => {
  const man = JSON.parse(fs.readFileSync(new URL('../../features/devflow/plugin.json', import.meta.url), 'utf8'));
  const [a, b, c] = man.version.split('.').map(Number); // T-038 S8 因 tier 升到 1.1.0：只守「至少 1.0.4」且 1.0.4 的紀錄還在
  assert.ok(a > 1 || (a === 1 && (b > 0 || c >= 4)), `devflow 至少 1.0.4，現在 ${man.version}`); assert.deepEqual(man.contributes.api, ['^/api/git/reorganize']);
  assert.match(fs.readFileSync(new URL('../../features/devflow/CHANGELOG.md', import.meta.url), 'utf8'), /### 1\.0\.4 /);
  await post('/api/plugins/toggle', { id: 'devflow', on: false });
  try {
    const s = await get('/api/git/status?dir=' + encodeURIComponent(WORK));
    assert.equal(s.ok, true); assert.equal('off' in s, false);
    for (const k of ['upstream', 'branch', 'ahead', 'behind', 'unpublished', 'commits']) assert.ok(k in s, k);
    assert.equal((await post('/api/git/reorganize', { dir: WORK })).off, true);
  } finally { await post('/api/plugins/toggle', { id: 'devflow', on: true }); }
});

test('AC4.3 git 狀態未知目錄、push 不存在、branch 不受 devflow 影響', async () => {
  const rounds = [];
  for (const on of [true, false]) {
    await post('/api/plugins/toggle', { id: 'devflow', on });
    const bad = await get('/api/git/status?dir=' + encodeURIComponent(os.tmpdir()));
    assert.equal(bad.ok, false); assert.match(bad.error, /不是已知/);
    assert.equal((await post('/api/git/push', { dir: WORK })).ok, false);
    rounds.push(await get('/api/branch?dir=' + encodeURIComponent(WORK)));
  }
  await post('/api/plugins/toggle', { id: 'devflow', on: true });
  assert.equal(rounds[0].ok, true); assert.deepEqual(rounds[0], rounds[1]);
});

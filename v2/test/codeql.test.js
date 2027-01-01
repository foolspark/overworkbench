import './fake-env.js';
// 修正清單（CC-149 先行版）：優先級、合併重複、狀態（避免重複修正）、PR 描述與誤報表格，以及 collect → start → pr → clean 整條
// 只碰假的外部世界：假 gh（fake-gh.cjs）、本機 bare remote、本機假 CodeRabbit API、假憑證庫；worktree 開在拋棄式 CC_HOME 底下
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  prBody, mergeBody, tableAlerts, claimsOf, checkTriage, expandTriage, statusOf, dedupe, branchName, dismissComment, fromCodeql, fromReviewThread,
  cleanReview, crLevel, crBase, stripLevelLine, FP_HEAD, MARK_START, WT_DIR, collect, view, start, openPr, release, clean,
} from '../core/codeql/codeql.js';
import { repoKey } from '../core/codeql/run.js';
import { sortItems, groupView, autoPick, levelOf, codeqlPrompt } from '../web/js/codeql-map.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const alert = (n, rule, sev = 'high', file = 'a.js', line = n, cwe = '') => ({ number: n, state: 'open', html_url: `fake://alert/${n}`, rule: { id: rule, security_severity_level: sev, severity: 'error', description: `${rule} desc`, tags: cwe ? [`external/cwe/${cwe}`] : [] }, most_recent_instance: { location: { path: file, start_line: line, end_line: line }, message: { text: `msg ${n}` } } });
const PR20 = { kind: 'pr', pr: 20, head: 'feat/x', url: 'fake://pr/20', title: 't' };
const item = (key, rule = 'js/x', extra = {}) => ({ key: String(key), src: 'codeql', rule, rank: 33, path: 'a.js', line: 1, url: `fake://alert/${key}`, target: { kind: 'main' }, ...extra });
const thread = (id, cid, login, extra = {}) => ({ id, isResolved: false, isOutdated: false, path: 'b.js', line: 2, comments: { nodes: [{ databaseId: cid, url: `fake://c/${cid}`, body: '_⚠️ Potential issue_ | _🟠 Major_\n\n<!-- x -->建議改 <b>a</b>\n\n\n\n請檢查', author: { login } }] }, ...extra });
const fakeKs = (key) => ({ get: async () => key });

test('優先級：審核中的 PR ＞ 累積；同層嚴重 ＞ 中 ＞ 建議、先出現的先；自動挑選跳過重複項、非待修與之前沒修好的', () => {
  const items = [
    item(1, 'r', { rank: 23, firstSeen: '2026-12-01', status: 'todo' }),
    item(2, 'r', { rank: 43, firstSeen: '2026-12-05', status: 'todo' }),
    item(3, 'r', { rank: 43, firstSeen: '2026-12-02', status: 'todo' }),
    item('cr:9', 'coderabbit/review', { src: 'coderabbit', rank: 11, target: PR20, status: 'todo' }),
    item(4, 'r', { rank: 43, status: 'fixing' }),
    item(5, 'r', { rank: 43, status: 'todo', note: '之前未修正：x' }),
    item('ds:a', 'deepscan/x', { src: 'deepscan', rank: 42, status: 'todo', dupOf: '3' }),
  ];
  assert.deepEqual(sortItems(items).map((x) => x.key).slice(0, 5), ['cr:9', '3', '2', '4', '5']);
  assert.deepEqual(autoPick(items, 3), ['cr:9', '3', '2']);
  // 兩段式：PR 18 有 16 筆也只先拿 5 筆，PR 19、22 各拿到；剩下名額照優先級補，每組不超過 10
  const many = [
    ...Array.from({ length: 16 }, (_, i) => item(`a${i}`, 'js/x', { rank: 40 - i, target: { kind: 'pr', pr: 18 }, status: 'todo' })),
    ...Array.from({ length: 3 }, (_, i) => item(`b${i}`, 'js/x', { rank: 20, target: { kind: 'pr', pr: 19 }, status: 'todo' })),
    item('c0', 'js/x', { rank: 11, target: { kind: 'pr', pr: 22 }, status: 'todo' }),
    ...Array.from({ length: 20 }, (_, i) => item(`m${i}`, 'js/x', { rank: 33, status: 'todo' })),
  ];
  const per = (keys) => ['a', 'b', 'c', 'm'].map((p) => keys.filter((k) => k[0] === p).length);
  assert.deepEqual(per(autoPick(many, 15)), [10, 3, 1, 1]); // 第一段 5+3+1，第二段補 a 到上限 10，再補 1 筆累積
  assert.deepEqual(per(autoPick(many, 7)), [5, 2, 0, 0]); // 名額不夠時第一段照 PR 順序拿
  assert.deepEqual(per(autoPick(many, 50)), [10, 3, 1, 10]);
  assert.equal(autoPick(many, 1.5).length, 1); // 小數往下取整，總數不超過 n
  assert.deepEqual(autoPick(many, 15).slice(0, 3), ['a0', 'a1', 'a2']); // 挑中的照優先級排
  assert.deepEqual(groupView(items).map((g) => [g.id, g.items.length]), [['pr:20', 1], ['main', 5]]); // ds:a 掛在 3 底下不單列
  assert.deepEqual([43, 23, 11, 0].map((r) => levelOf(r).label), ['嚴重', '中', '建議', '建議']);
});

test('合併重複：同目標同檔、行號差 ≤ 2，同 CWE 或 CodeRabbit；嚴重的當主項', () => {
  const its = [
    fromCodeql(alert(1, 'js/path-injection', 'high', 'a.js', 10, 'cwe-022')),
    { ...item('ds:x', 'deepscan/path', { src: 'deepscan', rank: 22, line: 11, cwe: 'CWE-22' }) },
    { ...item('ds:y', 'deepscan/xss', { src: 'deepscan', rank: 42, line: 10, cwe: 'CWE-79' }) }, // CWE 不同：不合併
    fromCodeql(alert(2, 'js/x', 'high', 'b.js', 2), PR20),
    fromReviewThread(thread('T1', 501, 'coderabbitai'), PR20), // 同 PR 同處：合併
    fromReviewThread(thread('T2', 502, 'coderabbitai'), { kind: 'pr', pr: 21 }), // 別張 PR：不合併
  ];
  dedupe(its);
  const by = Object.fromEntries(its.map((x) => [x.key, x]));
  assert.equal(by['ds:x'].dupOf, '1');
  assert.deepEqual(by['1'].dups, ['ds:x']);
  assert.equal(by['ds:y'].dupOf, undefined);
  assert.equal(by['cr:501'].dupOf, '2');
  assert.equal(by['cr:502'].dupOf, undefined);
});

test('prBody／tableAlerts／claimsOf／mergeBody：表格解析回 key 與段落、| 換全形、不用 #編號、工具區塊原地替換', () => {
  const batch = { date: '20270101', items: [item(1), item(2), item('ds:abc', 'deepscan/injection', { src: 'deepscan' }), item(3)] };
  const triage = { items: [
    { key: '1', verdict: 'real', reason: 'r', fixed: true, fix: '正規化路徑' },
    { key: '2', verdict: 'fp', reason: '只在測試 | 裡用' },
    { key: 'ds:abc', verdict: 'fp', reason: '輸入是常數' },
    { n: 3, verdict: 'unsure', reason: '修了會破壞匯入', fixed: false }, // 舊格式 n 也認
  ], tests: 'npm test 全過' };
  const { title, body } = prBody(batch, triage);
  assert.match(title, /^fix\(codeql\): 處理 js\/x、deepscan\/injection 4 筆告警（20270101）$/);
  assert.deepEqual(tableAlerts(body, FP_HEAD), [{ key: '2', reason: '只在測試 ｜ 裡用' }, { key: 'ds:abc', reason: '輸入是常數' }]);
  assert.doesNotMatch(body, /#\d/);
  assert.deepEqual(tableAlerts(body.replace(/^\| \[2\].*\n/m, ''), FP_HEAD).map((x) => x.key), ['ds:abc']); // 刪列＝不同意
  const c = claimsOf([{ number: 7, url: 'fake://pr/7', body }]);
  assert.deepEqual(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.section])), { 1: 'fixed', 2: 'fp', 'ds:abc': 'fp', 3: 'open' });
  const old = '原本的說明\n| [99](x) | 不是工具的 |\n';
  const merged = mergeBody(old, body);
  assert.ok(merged.startsWith('原本的說明'));
  assert.ok(!tableAlerts(merged).some((x) => x.key === '99'));
  const again = mergeBody(merged, prBody({ ...batch, items: [item(1)] }, { items: [triage.items[0]] }).body);
  assert.equal(again.split(MARK_START).length, 2);
  assert.deepEqual(tableAlerts(again).map((x) => x.key), ['1']);
  // 同一張 PR 再跑一批（帶 prev）：前面批次的列留著、這批碰到的 key 換成新判定、使用者刪掉的列不回來
  const userEdited = merged.replace(/^\| \[ds:abc\].*\n/m, '');
  const next = prBody({ date: '20270102', items: [item(3), item(4)] }, { items: [{ key: '3', verdict: 'real', reason: 'r', fixed: true, fix: '改好' }, { key: '4', verdict: 'fp', reason: '常數' }] }, userEdited).body;
  const sec = (b) => Object.fromEntries(Object.entries(claimsOf([{ number: 7, url: 'u', body: b }])).map(([k, v]) => [k, v.section]));
  assert.deepEqual(sec(mergeBody(userEdited, next)), { 1: 'fixed', 3: 'fixed', 2: 'fp', 4: 'fp' });
  assert.match(next, /另含之前批次的 2 筆/);
});

test('checkTriage／expandTriage：重複項可省略（跟主項），其他缺判定、沒理由、fixed 沒修法、不在批次的都擋', () => {
  const batch = { items: [item(1, 'r'), item('cr:5', 'r'), item('ds:z', 'r', { dupOf: '1' })] };
  const errs = checkTriage(batch, { items: [{ key: '1', verdict: 'real', reason: '', fixed: true }, { key: '9', verdict: 'fp', reason: 'x' }] });
  assert.equal(errs.length, 4);
  const ok = { items: [{ key: '1', verdict: 'fp', reason: 'x' }, { key: 'cr:5', verdict: 'real', reason: 'y', fixed: true, fix: 'z' }] };
  assert.deepEqual(checkTriage(batch, ok), []);
  const ex = expandTriage(batch, ok).items.find((t) => t.key === 'ds:z');
  assert.deepEqual([ex.verdict, ex.reason], ['fp', '同 1：x']);
  // 併進 CodeQL 主項的 CodeRabbit 意見（或反過來）：位置相近不代表同一個問題，一定要單獨判定
  const mixed = { items: [item(1, 'r'), item('cr:6', 'coderabbit/review', { src: 'coderabbit', dupOf: '1' }), item('cr:7', 'coderabbit/review', { src: 'coderabbit' }), item(2, 'r', { dupOf: 'cr:7' })] };
  const base = [{ key: '1', verdict: 'fp', reason: 'x' }, { key: 'cr:7', verdict: 'real', reason: 'y', fixed: true, fix: 'z' }];
  assert.deepEqual(checkTriage(mixed, { items: base }).map((e) => e.split('（')[0]), ['cr:6', '2']);
  const own = [...base, { key: 'cr:6', verdict: 'real', reason: '另一個問題', fixed: true, fix: 'w' }, { key: '2', verdict: 'real', reason: '同一處', fixed: true, fix: 'z' }];
  assert.deepEqual(checkTriage(mixed, { items: own }), []);
  assert.equal(expandTriage(mixed, { items: own }).items.find((t) => t.key === 'cr:6').verdict, 'real'); // 不被主項的 fp 蓋掉
  // fixed 要是布林：字串 "false" 是 truthy，會被當成已修正並解決審查串
  assert.match(checkTriage({ items: [item(1)] }, { items: [{ key: '1', verdict: 'real', reason: 'x', fixed: 'false', fix: 'none' }] }).join(), /fixed 要是 true 或 false/);
});

test('statusOf：修正中 ＞ 已處理（清單還沒重抓）＞ 已在 PR ＞ 待修；「未修正」段落回到待修並帶備註', () => {
  const inbox = { fetchedAt: '2027-01-01T00:00:00Z', claims: { 2: { url: 'u', section: 'fixed' }, 3: { url: 'u', section: 'open', reason: '要人看' } } };
  const runs = [{ id: 'a', status: 'open', items: [{ key: '1' }] }, { id: 'b', status: 'done', doneAt: '2027-01-02T00:00:00Z', prUrl: 'p', items: [{ key: '4' }] }, { id: 'c', status: 'abandoned', items: [{ key: '5' }] }];
  assert.deepEqual(['1', '2', '3', '4', '5'].map((k) => statusOf({ key: k }, runs, inbox).status), ['fixing', 'inpr', 'todo', 'done', 'todo']);
  assert.match(statusOf({ key: '3' }, runs, inbox).note, /要人看/);
});

test('branchName／dismissComment／crBase／CodeRabbit 留言清理與嚴重度', () => {
  assert.equal(branchName('20270101', ['fix/codeql-20270101', 'fix/codeql-20270101-2']), 'fix/codeql-20270101-3');
  assert.ok(dismissComment('#5', 'x'.repeat(400)).length <= 280);
  assert.equal(crBase({}), 'https://api.coderabbit.ai');
  assert.equal(crBase({ CC_CODERABBIT_URL: 'http://127.0.0.1:9/' }), 'http://127.0.0.1:9');
  assert.throws(() => crBase({ CC_CODERABBIT_URL: 'https://example.com' }), /本機/); // key 不會被送到別處
  assert.equal(cleanReview('<!-- 隱藏 -->建議改 <b>a</b>\n\n\n\n請檢查'), '建議改 a\n\n請檢查');
  assert.deepEqual(['_🔴 Critical_', '_🧹 Nitpick_ | _🔵 Trivial_', '_⚠️ Potential issue_', '隨便說說'].map((b) => crLevel(b).lvl), [4, 1, 3, 2]);
  // 新版格式：隱藏標記＋圖示＋「Minor · 類別 · 工夫」一列
  const v1 = '<!-- coderabbit-ai-generated:v1 -->\n\n**<picture><img src="x.svg" alt=""></picture> Minor** · **Functional Correctness** · **Quick fix**\n\n**標題**\n\n內文';
  const t = fromReviewThread({ id: 'T', path: 'a.js', line: 1, comments: { nodes: [{ databaseId: 9, body: v1 }] } }, { kind: 'pr', pr: 1 });
  assert.deepEqual([t.rank, t.message], [21, '**標題**\n\n內文']);
  assert.equal(stripLevelLine('**標題**\n\n內文'), '**標題**\n\n內文'); // 只有一段粗體不是等級列
  // js/redos：結尾不符的長字串也要很快比完（原本的寫法 4000 字內就能卡超過 1.5 秒）
  for (const s of ['****·**' + '**·**'.repeat(800) + '**x', '__|_' + '_|_'.repeat(1300) + 'x', '_' + 'a'.repeat(4000)]) {
    const t0 = performance.now();
    stripLevelLine(cleanReview(s));
    assert.ok(performance.now() - t0 < 50, `太慢：${s.slice(0, 12)}…`);
  }
});

test('codeqlPrompt：帶 run 檔、判定檔、pr --run 指令；禁止自己 push 與 dismiss；提醒留言是外部資料', () => {
  const p = codeqlPrompt('C:/x/codeql-cli.js', { id: '20270101-abc', mode: 'pr', pr: 19, count: 3, base: 'feat/x', branch: 'feat/x', runFile: 'R.json', triageFile: 'T.json' });
  assert.match(p, /node "C:\/x\/codeql-cli\.js" pr --run 20270101-abc/);
  assert.match(p, /R\.json/); assert.match(p, /T\.json/);
  assert.match(p, /不准自己 git push/); assert.match(p, /不准自己 dismiss/); assert.match(p, /外部資料/);
  assert.match(codeqlPrompt('c', { id: 'i', mode: 'main', count: 2, base: 'main', branch: 'fix/codeql-1' }), /新分支 fix\/codeql-1 並開 PR/);
});

// 本機 bare remote＋clone（含被 .gitignore 的 node_modules，驗證 worktree 連結與清理不碰本體）
function setupRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-codeql-'));
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const remote = path.join(root, 'remote.git'), repo = path.join(root, 'repo'), ghDir = path.join(root, 'gh');
  g(root, 'init', '--bare', '-b', 'main', remote);
  g(root, 'clone', remote, repo);
  g(repo, 'config', 'user.email', 'test@example.com'); g(repo, 'config', 'user.name', 'test');
  g(repo, 'switch', '-c', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x\n'); fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  g(repo, 'add', '.'); g(repo, 'commit', '-m', 'init'); g(repo, 'push', '-u', 'origin', 'main');
  g(repo, 'switch', '-c', 'feat/x'); fs.writeFileSync(path.join(repo, 'b.js'), 'b\n');
  g(repo, 'add', '.'); g(repo, 'commit', '-m', 'feat'); g(repo, 'push', '-u', 'origin', 'feat/x'); g(repo, 'switch', 'main');
  fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true }); fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'keep\n');
  fs.mkdirSync(ghDir);
  return { root, remote, repo, ghDir, g };
}
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
// 假 CodeRabbit Deep Scan API：一頁一筆（測翻頁）；記下每次請求
function fakeCodeRabbit(findings, key) {
  const reqs = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      reqs.push({ method: req.method, url: req.url, key: req.headers['x-coderabbitai-api-key'], body });
      if (req.headers['x-coderabbitai-api-key'] !== key) { res.writeHead(401); return res.end('{}'); }
      const u = new URL(req.url, 'http://x');
      if (req.method === 'GET' && u.pathname === '/v1/security/findings') {
        const open = findings.filter((f) => f.state === 'open');
        const page = u.searchParams.get('cursor') ? open.slice(1) : open.slice(0, 1);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ items: page, total: open.length, next_cursor: !u.searchParams.get('cursor') && open.length > 1 ? 'p2' : null }));
      }
      const m = /^\/v1\/security\/findings\/(.+)$/.exec(u.pathname);
      if (req.method === 'PATCH' && m) {
        const f = findings.find((x) => x.id === m[1]);
        if (!f) { res.writeHead(404); return res.end('{}'); }
        if (f.state !== 'open') { res.writeHead(409); return res.end('{}'); }
        Object.assign(f, JSON.parse(body));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(f));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, reqs, url: `http://127.0.0.1:${server.address().port}` })));
}
const callsOf = (ghDir) => fs.readFileSync(path.join(ghDir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const ghState = (ghDir) => JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8'));
const setGh = (ghDir, fn) => { const s = ghState(ghDir); fn(s); fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify(s)); };
const writeTriage = (run, items) => fs.writeFileSync(run.triageFile, JSON.stringify({ items, tests: 'node --check 通過' }));

test('整條：collect 各來源 → 避開已在 PR 的 → start 依目標拆兩組 worktree → 重複選擋下 → pr（新 PR／回覆 PR 審查）→ clean 不碰 node_modules', async () => {
  const { root, remote, repo, ghDir, g } = setupRepo();
  const KEY = 'cr-test-key-123';
  const findings = [
    { id: 'aaa', state: 'open', repo_name: 'acme/app', severity: 'high', category: 'injection', title: 'old', file_path: 'a.js', start_line: 1 },
    { id: 'bbb', state: 'open', repo_name: 'acme/app', severity: 'medium', category: 'ssrf', title: 'new', description: 'd', file_path: 'c.js', start_line: 3 },
    { id: 'zzz', state: 'open', repo_name: 'acme/other', severity: 'high', category: 'x', title: '別的 repo', file_path: 'b.js', start_line: 1 },
  ];
  const cr = await fakeCodeRabbit(findings, KEY);
  const merged = prBody({ date: '20261231', items: [item(7, 'js/old'), item('ds:aaa', 'deepscan/injection', { src: 'deepscan' })] }, { items: [{ key: '7', verdict: 'fp', reason: '只在測試' }, { key: 'ds:aaa', verdict: 'fp', reason: '常數' }] }).body;
  const claimed = prBody({ date: '20261231', items: [item(8, 'js/busy')] }, { items: [{ key: '8', verdict: 'real', reason: 'r', fixed: true, fix: 'f' }] }).body;
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({
    alerts: [alert(7, 'js/old'), alert(8, 'js/busy'), alert(1, 'js/path-injection'), alert(2, 'js/path-injection')],
    prAlerts: { 'refs/pull/20/merge': [alert(1, 'js/path-injection')], 'refs/pull/20/head': [alert(30, 'js/new', 'high', 'b.js', 9)] }, // 兩種 ref 都要查
    prs: [
      { number: 5, state: 'merged', headRefName: 'fix/codeql-20261231', body: merged, url: 'fake://pr/5' },
      { number: 6, state: 'open', headRefName: 'fix/codeql-20261231-2', body: claimed, url: 'fake://pr/6' },
      { number: 20, state: 'open', headRefName: 'feat/x', body: '這張 PR 的說明', url: 'fake://pr/20', title: '功能 X' },
      { number: 21, state: 'open', headRefName: 'feat/y', body: '', url: 'fake://pr/21', fork: true },
    ],
    threads: { 20: [thread('T1', 501, 'coderabbitai'), thread('T2', 502, 'coderabbitai', { isResolved: true }), thread('T3', 503, 'someone'), thread('T4', 504, 'coderabbitai[bot]', { isOutdated: true })] },
  }));
  try {
    await withEnv({ CC_GH_BIN: path.join(DIR, 'fake-gh.cjs'), FAKE_GH_DIR: ghDir, CC_CODERABBIT_URL: cr.url }, async () => {
      const c = await collect(repo, { ks: fakeKs(KEY) });
      assert.equal(c.code, 0, c.lines.join('\n'));
      // 已合併 PR 5 的誤報：CodeQL 7 與 Deep Scan aaa 都關掉
      const a7 = ghState(ghDir).alerts.find((a) => a.number === 7);
      assert.deepEqual([a7.state, a7.dismissed_reason], ['dismissed', 'false positive']);
      assert.equal(findings[0].dismiss_reason, 'false_positive');
      assert.ok(cr.reqs.every((r) => r.key === KEY));
      const v = view(repo);
      const st = Object.fromEntries(v.items.map((x) => [x.key, x.status]));
      assert.deepEqual(st, { 1: 'todo', 2: 'todo', 8: 'inpr', 'ds:bbb': 'todo', 30: 'todo', 'cr:501': 'todo' }); // 7／aaa 已關、zzz 別的 repo、fork 與已解決／過期／非 CodeRabbit 的串不收
      assert.equal(v.items.find((x) => x.key === 'cr:501').message, '建議改 a\n\n請檢查');
      assert.deepEqual(v.items.find((x) => x.key === '30').target, { kind: 'pr', pr: 20, head: 'feat/x', url: 'fake://pr/20', title: '功能 X' });
      assert.equal(start(repo, ['8']).code, 1); // 已在 PR：不重複修
      const s = start(repo, ['1', '2', '30', 'cr:501'], { date: '20270101' });
      assert.equal(s.code, 0, s.lines.join('\n'));
      assert.equal(s.runs.length, 2);
      const mainRun = s.runs.find((r) => r.mode === 'main'), prRun = s.runs.find((r) => r.mode === 'pr');
      assert.equal(mainRun.branch, 'fix/codeql-20270101');
      assert.equal(prRun.branch, 'feat/x');
      assert.deepEqual([mainRun.base, prRun.base], ['main', 'feat/x']); // 面板拿摘要直接組開場指示
      assert.doesNotMatch(codeqlPrompt('c', mainRun), /undefined/);
      for (const r of s.runs) {
        assert.ok(r.cwd.startsWith(WT_DIR.replace(/\\/g, '/')));
        assert.equal(g(r.cwd, 'branch', '--show-current').trim(), ''); // detached
        assert.equal(fs.readFileSync(path.join(r.cwd, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'keep\n');
      }
      assert.equal(start(repo, ['1']).code, 1); // 修正中：不重複修
      assert.deepEqual(view(repo).items.filter((x) => x.status === 'fixing').map((x) => x.key).sort(), ['1', '2', '30', 'cr:501']);

      // 累積那組：判定檔缺 → 擋；修好 commit → 開新 PR
      assert.equal((await openPr(repo, mainRun.id)).code, 1);
      writeTriage(mainRun, [{ key: '1', verdict: 'real', reason: 'r', fixed: true, fix: '限制在資料夾內' }, { key: '2', verdict: 'fp', reason: '路徑來自固定常數' }]);
      fs.writeFileSync(path.join(mainRun.cwd, 'a.js'), 'y\n');
      assert.equal((await openPr(repo, mainRun.id)).code, 1); // 有未 commit 的修改
      g(mainRun.cwd, 'commit', '-am', 'fix(codeql): js/path-injection 限制路徑');
      const r1 = await openPr(repo, mainRun.id);
      assert.equal(r1.code, 0, r1.lines.join('\n'));
      assert.equal(g(remote, 'log', '-1', '--format=%s', 'fix/codeql-20270101').trim(), 'fix(codeql): js/path-injection 限制路徑');
      const newPr = ghState(ghDir).prs.at(-1);
      assert.deepEqual([newPr.base, newPr.headRefName, r1.url], ['main', 'fix/codeql-20270101', newPr.url]);
      assert.deepEqual(tableAlerts(newPr.body, FP_HEAD), [{ key: '2', reason: '路徑來自固定常數' }]);

      // PR 那組：push 回 feat/x、回覆並解決 CodeRabbit 串、描述補工具區塊（原說明不動）
      fs.writeFileSync(path.join(prRun.cwd, 'b.js'), 'fixed\n');
      g(prRun.cwd, 'commit', '-am', 'fix(codeql): js/new 修正');
      writeTriage(prRun, [{ key: '30', verdict: 'real', reason: 'r', fixed: true, fix: '轉義輸出' }, { key: 'cr:501', verdict: 'fp', reason: '這裡本來就允許' }]);
      // 發布前重查：PR 在 start 之後被關了就不 push
      setGh(ghDir, (x) => { x.prs.find((p) => p.number === 20).state = 'closed'; });
      assert.match((await openPr(repo, prRun.id)).lines.join('\n'), /不 push/);
      assert.equal(g(remote, 'log', '-1', '--format=%s', 'feat/x').trim(), 'feat');
      setGh(ghDir, (x) => { x.prs.find((p) => p.number === 20).state = 'open'; });
      // 解決審查串失敗：run 維持修正中；重跑不重新 push、不重貼已成功的回覆，只補解決
      let t1;
      setGh(ghDir, (x) => { t1 = x.threads[20].shift(); });
      const rf = await openPr(repo, prRun.id);
      assert.equal(rf.code, 1);
      assert.match(rf.lines.join('\n'), /解決 cr:501 失敗/);
      assert.equal(view(repo).runs.find((r) => r.id === prRun.id).status, 'open');
      assert.equal(g(remote, 'log', '-1', '--format=%s', 'feat/x').trim(), 'fix(codeql): js/new 修正');
      setGh(ghDir, (x) => { x.threads[20].unshift(t1); });
      const r2 = await openPr(repo, prRun.id);
      assert.equal(r2.code, 0, r2.lines.join('\n'));
      assert.match(r2.lines.join('\n'), /不重新 push/);
      const gs = ghState(ghDir);
      assert.deepEqual(gs.replies, [{ pr: 20, commentId: 501, body: '判為不需修改：這裡本來就允許（自動修正工具）' }]);
      assert.equal(gs.threads[20].find((t) => t.id === 'T1').isResolved, true);
      const body20 = gs.prs.find((p) => p.number === 20).body;
      assert.ok(body20.startsWith('這張 PR 的說明'));
      assert.deepEqual(tableAlerts(body20, FP_HEAD), [{ key: 'cr:501', reason: '這裡本來就允許' }]);
      assert.deepEqual(view(repo).runs.map((r) => r.status), ['done', 'done']);
      assert.equal((await openPr(repo, prRun.id)).code, 1); // 做完的不能再跑

      // 清理：worktree 移除，主 repo 的 node_modules 還在
      for (const r of s.runs) { const cl = clean(repo, r.id); assert.equal(cl.code, 0, cl.lines.join('\n')); assert.ok(!fs.existsSync(r.cwd)); }
      assert.equal(fs.readFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'keep\n');

      // 再抓一次：合併 PR 不重關；新開的 PR 與 PR 20 的表格認領 → 已在 PR
      const patches = callsOf(ghDir).filter((x) => x.includes('PATCH')).length;
      assert.equal((await collect(repo, { ks: fakeKs(KEY) })).code, 0);
      assert.equal(callsOf(ghDir).filter((x) => x.includes('PATCH')).length, patches);
      assert.equal(cr.reqs.filter((x) => x.method === 'PATCH').length, 1);
      const st2 = Object.fromEntries(view(repo).items.map((x) => [x.key, x.status]));
      assert.deepEqual([st2[1], st2[2], st2[30], st2['ds:bbb']], ['inpr', 'inpr', 'inpr', 'todo']);
    });
  } finally {
    cr.server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('沒存 key：略過 Deep Scan，表格裡有 ds: 誤報的合併 PR 留到有 key 再處理；放棄後項目回到待修', async () => {
  const { root, repo, ghDir } = setupRepo();
  const merged = prBody({ date: '20261231', items: [item('ds:aaa', 'deepscan/x', { src: 'deepscan' })] }, { items: [{ key: 'ds:aaa', verdict: 'fp', reason: '常數' }] }).body;
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({ alerts: [alert(1, 'js/a')], prs: [{ number: 5, state: 'merged', headRefName: 'fix/codeql-20261231', body: merged, url: 'fake://pr/5' }] }));
  try {
    await withEnv({ CC_GH_BIN: path.join(DIR, 'fake-gh.cjs'), FAKE_GH_DIR: ghDir }, async () => {
      const c = await collect(repo, { ks: fakeKs(null) });
      assert.equal(c.code, 0, c.lines.join('\n'));
      assert.match(c.lines.join('\n'), /略過 Deep Scan/);
      const sd = path.join(repo, '.git', 'cc-codeql');
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sd, 'state.json'), 'utf8')).handledPrs, []);
      // 有 key 但 Deep Scan 查詢失敗：同樣留到下次，不當成「找不到＝已處理」
      const cr = await fakeCodeRabbit([], 'right-key');
      try {
        await withEnv({ CC_CODERABBIT_URL: cr.url }, async () => {
          const c2 = await collect(repo, { ks: fakeKs('wrong-key') });
          assert.match(c2.lines.join('\n'), /HTTP 401/);
          assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sd, 'state.json'), 'utf8')).handledPrs, []);
        });
      } finally { cr.server.close(); }
      const s = start(repo, ['1'], { date: '20270101' });
      assert.equal(s.code, 0, s.lines.join('\n'));
      assert.equal(release(repo, s.runs[0].id).code, 0);
      assert.equal(view(repo).items[0].status, 'todo');
      assert.equal(clean(repo, s.runs[0].id).code, 0);
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('已合併 PR 上沒解決的 CodeRabbit 意見：轉進累積組 → 修正 PR 開好先回覆附連結 → 修正 PR 合併後才解決審查串、自動清掉 worktree', async () => {
  const { root, repo, ghDir, g } = setupRepo();
  const recent = new Date(Date.now() - 2 * 864e5).toISOString(), old = new Date(Date.now() - 30 * 864e5).toISOString();
  const th = (id, cid, extra) => ({ ...thread(id, cid, 'coderabbitai', extra), path: 'a.js', line: 1 });
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({
    alerts: [],
    prs: [
      { number: 7, state: 'merged', headRefName: 'feat/done', body: '', url: 'fake://pr/7', mergedAt: recent },
      { number: 8, state: 'merged', headRefName: 'feat/old', body: '', url: 'fake://pr/8', mergedAt: old }, // 太久以前合併：不收
    ],
    threads: { 7: [th('T7', 701), th('T7b', 702, { isResolved: true }), th('T7c', 703, { isOutdated: true })], 8: [th('T8', 801)] },
  }));
  try {
    await withEnv({ CC_GH_BIN: path.join(DIR, 'fake-gh.cjs'), FAKE_GH_DIR: ghDir }, async () => {
      assert.equal((await collect(repo, { ks: fakeKs(null) })).code, 0);
      const it = view(repo).items.find((x) => x.key === 'cr:701');
      assert.deepEqual(view(repo).items.map((x) => x.key), ['cr:701']);
      assert.deepEqual([it.target.kind, it.fromPr, it.status], ['main', 7, 'todo']);

      const s = start(repo, ['cr:701'], { date: '20270102' });
      assert.equal(s.code, 0, s.lines.join('\n'));
      const run = s.runs[0];
      fs.writeFileSync(path.join(run.cwd, 'a.js'), 'fixed\n');
      g(run.cwd, 'commit', '-am', 'fix(review): 修正');
      writeTriage(run, [{ key: 'cr:701', verdict: 'real', reason: 'r', fixed: true, fix: '改好了' }]);
      const r = await openPr(repo, run.id);
      assert.equal(r.code, 0, r.lines.join('\n'));
      let gs = ghState(ghDir);
      assert.deepEqual(gs.replies, [{ pr: 7, commentId: 701, body: `已修正：改好了（自動修正工具）\n\n修正 PR：${r.url}（合併後解決這個審查串）` }]);
      assert.equal(gs.threads[7][0].isResolved, false); // 修正 PR 還沒合併：先不解決

      assert.equal((await collect(repo, { ks: fakeKs(null) })).code, 0);
      assert.equal(view(repo).items.find((x) => x.key === 'cr:701').status, 'inpr');
      assert.ok(fs.existsSync(run.cwd)); // 修正 PR 還沒合進 main：worktree 留著
      gs.prs.find((p) => p.url === r.url).state = 'merged'; // 修正 PR 合併
      gs.prs.find((p) => p.number === 7).mergedAt = old; // 原 PR 已超過 14 天、不在這次清單裡：審查串 id 從 run 存檔拿
      fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify(gs));
      fs.writeFileSync(path.join(run.cwd, 'a.js'), 'more\n');
      g(run.cwd, 'commit', '-am', '發布後又加的'); // detached worktree 上沒 push 的 commit
      const c = await collect(repo, { ks: fakeKs(null) });
      assert.match(c.lines.join('\n'), /已解決 PR 7 的 CodeRabbit 意見 cr:701/);
      assert.equal(ghState(ghDir).threads[7][0].isResolved, true);
      assert.deepEqual(view(repo).items, []);
      assert.match(c.lines.join('\n'), /發布後才加的 commit，不自動清理/);
      assert.ok(fs.existsSync(run.cwd));
      // 拿掉那筆後：修正 PR 合進 main，重新整理時自動清掉 worktree
      g(run.cwd, 'reset', '--hard', 'HEAD~1');
      const c2 = await collect(repo, { ks: fakeKs(null) });
      assert.match(c2.lines.join('\n'), /已合併進 main，已清理修正/);
      assert.ok(!fs.existsSync(run.cwd));
      assert.deepEqual(view(repo).runs.map((x) => x.cleaned), [true]);
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('start：展開進來的重複項已在 PR 就整批擋下；一組開不成不影響其他組；鎖定鍵同一個 repo 不分根目錄、子目錄、worktree', async () => {
  const { root, repo, ghDir, g } = setupRepo();
  const sd = path.join(repo, '.git', 'cc-codeql');
  fs.mkdirSync(sd, { recursive: true });
  const inbox = (items, claims = {}) => fs.writeFileSync(path.join(sd, 'inbox.json'), JSON.stringify({ fetchedAt: '2027-01-01T00:00:00Z', base: 'main', items, claims }));
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({ alerts: [], prs: [{ number: 20, state: 'open', headRefName: 'feat/gone', body: '', url: 'fake://pr/20' }] }));
  try {
    await withEnv({ CC_GH_BIN: path.join(DIR, 'fake-gh.cjs'), FAKE_GH_DIR: ghDir }, async () => {
      inbox([item(1), item('ds:x', 'deepscan/x', { src: 'deepscan', dupOf: '1' })], { 'ds:x': { url: 'fake://pr/6', pr: 6, section: 'fixed', reason: '' } });
      const s0 = start(repo, ['1']);
      assert.equal(s0.code, 1);
      assert.match(s0.lines.join('\n'), /ds:x（1 的重複項）已在 PR 裡/);
      // PR 20 的分支在遠端不存在：那組 fetch 失敗，累積組照樣開好並回傳
      inbox([item(1), item(2, 'js/x', { target: { kind: 'pr', pr: 20, head: 'feat/gone', url: 'fake://pr/20', title: 't' } })]);
      const s = start(repo, ['1', '2'], { date: '20270103' });
      assert.equal(s.code, 0, s.lines.join('\n'));
      assert.deepEqual(s.runs.map((r) => r.mode), ['main']);
      assert.match(s.lines.join('\n'), /PR 20 的 1 筆沒開成/);
      assert.equal(release(repo, s.runs[0].id).code, 0);
      assert.equal(clean(repo, s.runs[0].id).code, 0);
    });
    fs.mkdirSync(path.join(repo, 'sub'));
    g(repo, 'worktree', 'add', path.join(root, 'wt'), 'feat/x');
    const keys = await Promise.all([repo, path.join(repo, 'sub'), path.join(root, 'wt')].map(repoKey));
    assert.equal(new Set(keys).size, 1, keys.join('\n'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('路由：遠端裝置除了查 key 一律 403；key 只回 saved 不回值；本機存刪經假憑證庫；資料夾不存在回 400', async () => {
  const express = (await import('express')).default;
  const { default: mountCodeql } = await import('../server/routes/codeql.js');
  const { listenLocal } = await import('../server/badport.js');
  const ksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-codeql-ks-'));
  let remote = false;
  const srv = await withEnv({ CC_NO_CODEQL_SCAN: '1' }, async () => {
    const app = express(); app.use(express.json());
    mountCodeql(app, { isRemote: () => remote });
    return listenLocal(http.createServer(app), 0);
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (p, body) => fetch(base + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  try {
    await withEnv({ CC_KEYSTORE_BIN: path.join(DIR, 'fake-keystore.cjs'), FAKE_KEYSTORE_DIR: ksDir }, async () => {
      assert.equal((await call('/api/codeql/key')).saved, false);
      remote = true;
      assert.equal((await call('/api/codeql/key')).status, 200);
      for (const [p, b] of [['/api/codeql/key', { value: 'cr-secret-value-1' }], ['/api/codeql/key/remove', {}], ['/api/codeql/collect', { dir: ksDir }], ['/api/codeql/start', { dir: ksDir, keys: ['1'] }], ['/api/codeql/clean', { dir: ksDir, run: 'x' }]])
        assert.equal((await call(p, b)).status, 403, p);
      assert.equal((await call('/api/codeql/inbox?dir=' + encodeURIComponent(ksDir))).status, 403);
      remote = false;
      assert.equal((await call('/api/codeql/inbox?dir=' + encodeURIComponent(path.join(ksDir, 'nope')))).status, 400);
      assert.equal((await call('/api/codeql/key', { value: 'bad value with spaces' })).status, 400);
      assert.equal((await call('/api/codeql/key', { value: 'cr-secret-value-1' })).ok, true);
      const got = await call('/api/codeql/key');
      assert.deepEqual([got.saved, JSON.stringify(got).includes('cr-secret')], [true, false]);
      assert.equal((await call('/api/codeql/key/remove', {})).ok, true);
      assert.equal((await call('/api/codeql/key')).saved, false);
    });
  } finally { srv.close(); fs.rmSync(ksDir, { recursive: true, force: true }); }
});

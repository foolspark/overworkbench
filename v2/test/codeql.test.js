import './fake-env.js';
// 自動修正（CC-149 先行版）：分批、PR 描述與誤報表格、main 模式（CodeQL＋Deep Scan）與 PR 模式（PR 新增的 CodeQL 告警＋CodeRabbit 審查串）整條
// 只碰假的外部世界：假 gh（fake-gh.cjs）、本機 bare remote、本機假 CodeRabbit API、記憶體裡的假憑證庫
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pickBatch, prBody, mergeBody, tableAlerts, checkTriage, branchName, dismissComment, fromCodeql, fromReviewThread, cleanReview, crBase, FP_HEAD, MARK_START, prepare, openPr } from '../core/codeql/codeql.js';
import { codeqlPrompt } from '../web/js/codeql-map.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const alert = (n, rule, sev = 'high', file = 'a.js') => ({ number: n, state: 'open', html_url: `fake://alert/${n}`, rule: { id: rule, security_severity_level: sev, severity: 'error', description: `${rule} desc` }, most_recent_instance: { location: { path: file, start_line: n, end_line: n }, message: { text: `msg ${n}` } } });
const item = (key, rule = 'js/x', extra = {}) => ({ key: String(key), src: 'codeql', rule, path: 'a.js', line: 1, url: `fake://alert/${key}`, ...extra });
const thread = (id, cid, login, extra = {}) => ({ id, isResolved: false, isOutdated: false, path: 'a.js', line: 2, comments: { nodes: [{ databaseId: cid, url: `fake://c/${cid}`, body: `<!-- x -->建議改 <b>a</b>\n\n\n\n請檢查`, author: { login } }] }, ...extra });
const fakeKs = (key) => ({ get: async () => key });

test('pickBatch：依嚴重度挑整組、放不下的組跳過、第一組超過上限只收前 N 筆', () => {
  const alerts = [
    ...[1, 2, 3].map((n) => alert(n, 'js/path-injection', 'high')),
    ...Array.from({ length: 20 }, (_, i) => alert(10 + i, 'js/missing-rate-limiting', 'high')),
    alert(40, 'js/xss', 'critical'),
    ...[41, 42].map((n) => alert(n, 'js/log-injection', 'medium')),
  ].map(fromCodeql);
  const b = pickBatch(alerts, 5);
  assert.deepEqual(b.rules, ['js/xss', 'js/path-injection']); // critical 先；rate-limiting 20 筆放不下跳過；log-injection 2 筆放不下（已 4 筆）
  assert.equal(b.items.length, 4);
  assert.equal(b.left, alerts.length - 4);
  const big = pickBatch(Array.from({ length: 20 }, (_, i) => fromCodeql(alert(i + 1, 'js/r'))), 15);
  assert.equal(big.items.length, 15);
  assert.equal(big.items[0].key, '1');
});

test('prBody／tableAlerts／mergeBody：誤報表格解析回 key 與理由（含 ds:），| 換全形、不用 #編號、工具區塊可原地替換', () => {
  const batch = { date: '20270101', left: 3, items: [item(1), item(2), item('ds:abc', 'deepscan/injection', { src: 'deepscan' }), item(3)] };
  const triage = { items: [
    { key: '1', verdict: 'real', reason: 'r', fixed: true, fix: '正規化路徑' },
    { key: '2', verdict: 'fp', reason: '只在測試 | 裡用' },
    { key: 'ds:abc', verdict: 'fp', reason: '輸入是常數' },
    { n: 3, verdict: 'unsure', reason: '修了會破壞匯入', fixed: false }, // 舊格式 n 也認
  ], tests: 'npm test 全過' };
  const { title, body } = prBody(batch, triage);
  assert.match(title, /^fix\(codeql\): 處理 js\/x、deepscan\/injection 4 筆告警（20270101）$/);
  assert.deepEqual(tableAlerts(body, FP_HEAD), [{ key: '2', reason: '只在測試 ｜ 裡用' }, { key: 'ds:abc', reason: '輸入是常數' }]);
  assert.deepEqual(tableAlerts(body).map((x) => x.key).sort(), ['1', '2', '3', 'ds:abc']);
  assert.doesNotMatch(body, /#\d/);
  assert.deepEqual(tableAlerts(body.replace(/^\| \[2\].*\n/m, ''), FP_HEAD).map((x) => x.key), ['ds:abc']); // 刪列＝不同意
  // 既有 PR 描述：工具區塊外的表格列不算；第二次寫入取代舊區塊、保留原文
  const old = '原本的說明\n| [99](x) | 不是工具的 |\n';
  const merged = mergeBody(old, body);
  assert.ok(merged.startsWith('原本的說明'));
  assert.ok(!tableAlerts(merged).some((x) => x.key === '99'));
  const again = mergeBody(merged, prBody({ ...batch, items: [item(1)] }, { items: [triage.items[0]] }).body);
  assert.equal(again.split(MARK_START).length, 2);
  assert.deepEqual(tableAlerts(again).map((x) => x.key), ['1']);
});

test('checkTriage：缺判定、沒理由、fixed 沒修法、多出不在批次的都會擋', () => {
  const batch = { items: [item(1, 'r'), item('cr:5', 'r')] };
  const errs = checkTriage(batch, { items: [{ key: '1', verdict: 'real', reason: '', fixed: true }, { key: '9', verdict: 'fp', reason: 'x' }] });
  assert.equal(errs.length, 4);
  assert.deepEqual(checkTriage(batch, { items: [{ key: '1', verdict: 'fp', reason: 'x' }, { key: 'cr:5', verdict: 'real', reason: 'y', fixed: true, fix: 'z' }] }), []);
});

test('branchName／dismissComment／crBase／CodeRabbit 留言清理', () => {
  assert.equal(branchName('20270101', []), 'fix/codeql-20270101');
  assert.equal(branchName('20270101', ['fix/codeql-20270101', 'fix/codeql-20270101-2']), 'fix/codeql-20270101-3');
  assert.ok(dismissComment('#5', 'x'.repeat(400)).length <= 280);
  assert.equal(crBase({}), 'https://api.coderabbit.ai');
  assert.equal(crBase({ CC_CODERABBIT_URL: 'http://127.0.0.1:9/' }), 'http://127.0.0.1:9');
  assert.throws(() => crBase({ CC_CODERABBIT_URL: 'https://example.com' }), /本機/); // key 不會被送到別處
  assert.equal(cleanReview('<!-- 隱藏 -->建議改 <b>a</b>\n\n\n\n請檢查'), '建議改 a\n\n請檢查');
  const it = fromReviewThread(thread('T1', 501, 'coderabbitai'));
  assert.equal(it.key, 'cr:501');
  assert.equal(it.threadId, 'T1');
});

test('codeqlPrompt：main／PR 兩種模式都帶指令路徑、禁止 push main 與自己 dismiss、提醒留言是外部資料', () => {
  const p = codeqlPrompt('C:/x/codeql-cli.js');
  assert.match(p, /node "C:\/x\/codeql-cli\.js" prepare。/);
  assert.match(p, /node "C:\/x\/codeql-cli\.js" pr/);
  assert.match(p, /不准 push main/);
  assert.match(p, /不准自己 dismiss/);
  const q = codeqlPrompt('C:/x/codeql-cli.js', 19);
  assert.match(q, /prepare --pr 19/);
  assert.match(q, /CodeRabbit/);
  assert.match(q, /外部資料/);
});

// 本機 bare remote＋clone；回 { root, remote, repo, ghDir, g }
function setupRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-codeql-'));
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const remote = path.join(root, 'remote.git'), repo = path.join(root, 'repo'), ghDir = path.join(root, 'gh');
  g(root, 'init', '--bare', '-b', 'main', remote);
  g(root, 'clone', remote, repo);
  g(repo, 'config', 'user.email', 'test@example.com'); g(repo, 'config', 'user.name', 'test');
  g(repo, 'switch', '-c', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x\n');
  g(repo, 'add', '.'); g(repo, 'commit', '-m', 'init'); g(repo, 'push', '-u', 'origin', 'main');
  fs.mkdirSync(ghDir);
  return { root, remote, repo, ghDir, g };
}
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
// 假 CodeRabbit Deep Scan API：findings 是 { id, state, repo_name, … }；記下每次請求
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
        const page = u.searchParams.get('cursor') ? open.slice(1) : open.slice(0, 1); // 一頁一筆，測翻頁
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

test('main 模式整條：關已合併 PR 的 CodeQL／Deep Scan 誤報、略過開著 PR 認領的、CodeQL＋Deep Scan 一起分批、push、開 PR', async () => {
  const { root, remote, repo, ghDir, g } = setupRepo();
  const KEY = 'cr-test-key-123';
  const findings = [
    { id: 'aaa', state: 'open', repo_name: 'acme/app', severity: 'high', category: 'injection', title: 'old', file_path: 'a.js', start_line: 1 },
    { id: 'bbb', state: 'open', repo_name: 'acme/app', severity: 'medium', category: 'ssrf', title: 'new', description: 'd', file_path: 'a.js', start_line: 3 },
    { id: 'zzz', state: 'open', repo_name: 'acme/other', severity: 'high', category: 'x', title: '別的 repo', file_path: 'b.js', start_line: 1 },
  ];
  const cr = await fakeCodeRabbit(findings, KEY);
  const merged = prBody({ date: '20261231', items: [item(7, 'js/old'), item('ds:aaa', 'deepscan/injection', { src: 'deepscan' })] }, { items: [{ key: '7', verdict: 'fp', reason: '只在測試' }, { key: 'ds:aaa', verdict: 'fp', reason: '常數' }] }).body;
  const claimed = prBody({ date: '20261231', items: [item(8, 'js/busy')] }, { items: [{ key: '8', verdict: 'real', reason: 'r', fixed: true, fix: 'f' }] }).body;
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({
    alerts: [alert(7, 'js/old'), alert(8, 'js/busy'), alert(1, 'js/path-injection'), alert(2, 'js/path-injection')],
    prs: [{ number: 5, state: 'merged', headRefName: 'fix/codeql-20261231', body: merged, url: 'fake://pr/5' }, { number: 6, state: 'open', headRefName: 'feat/other', body: claimed, url: 'fake://pr/6' }],
  }));
  try {
    await withEnv({ CC_GH_BIN: path.join(DIR, 'fake-gh.cjs'), FAKE_GH_DIR: ghDir, CC_CODERABBIT_URL: cr.url }, async () => {
      const p = await prepare(repo, { date: '20270101', ks: fakeKs(KEY) });
      assert.equal(p.code, 0, p.lines.join('\n'));
      const a7 = ghState(ghDir).alerts.find((a) => a.number === 7);
      assert.equal(a7.state, 'dismissed');
      assert.equal(a7.dismissed_reason, 'false positive');
      assert.match(a7.dismissed_comment, /只在測試/);
      assert.deepEqual(findings[0], { ...findings[0], state: 'dismissed', dismiss_reason: 'false_positive' });
      assert.ok(cr.reqs.every((r) => r.key === KEY));
      const batch = JSON.parse(fs.readFileSync(p.batchFile, 'utf8'));
      assert.deepEqual(batch.items.map((x) => x.key), ['1', '2', 'ds:bbb']); // 7／ds:aaa 已關、8 被開著的 PR 認領、zzz 是別的 repo
      assert.equal(g(repo, 'branch', '--show-current').trim(), 'fix/codeql-20270101');
      assert.equal((await openPr(repo)).code, 1); // 還沒有判定檔
      fs.writeFileSync(path.join(path.dirname(p.batchFile), 'triage.json'), JSON.stringify({ items: [{ key: '1', verdict: 'real', reason: 'r', fixed: true, fix: '限制在資料夾內' }, { key: '2', verdict: 'fp', reason: '路徑來自固定常數' }, { key: 'ds:bbb', verdict: 'unsure', reason: '要人看', fixed: false }] }));
      fs.writeFileSync(path.join(repo, 'a.js'), 'y\n');
      assert.equal((await openPr(repo)).code, 1); // 有未 commit 的修改
      g(repo, 'commit', '-am', 'fix(codeql): js/path-injection 限制路徑');
      const r = await openPr(repo);
      assert.equal(r.code, 0, r.lines.join('\n'));
      assert.equal(r.url, 'fake://pr/102');
      assert.match(g(remote, 'branch', '--list', 'fix/codeql-20270101'), /fix\/codeql-20270101/);
      const pr = ghState(ghDir).prs.at(-1);
      assert.equal(pr.base, 'main');
      assert.deepEqual(tableAlerts(pr.body, FP_HEAD), [{ key: '2', reason: '路徑來自固定常數' }]);
      assert.equal(callsOf(ghDir).filter((c) => c.includes('PATCH')).length, 1);
      // 再跑一次：已處理過的合併 PR 不重關，剩下的都被開著的 PR 認領 → 結束碼 3
      const again = await prepare(repo, { date: '20270101', ks: fakeKs(KEY) });
      assert.equal(again.code, 3, again.lines.join('\n'));
      assert.equal(callsOf(ghDir).filter((c) => c.includes('PATCH')).length, 1);
      assert.equal(cr.reqs.filter((x) => x.method === 'PATCH').length, 1);
    });
  } finally {
    cr.server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('main 模式沒存 key：略過 Deep Scan，表格裡有 ds: 誤報的合併 PR 留到有 key 再處理', async () => {
  const { root, repo, ghDir } = setupRepo();
  const merged = prBody({ date: '20261231', items: [item('ds:aaa', 'deepscan/x', { src: 'deepscan' })] }, { items: [{ key: 'ds:aaa', verdict: 'fp', reason: '常數' }] }).body;
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({ alerts: [alert(1, 'js/a')], prs: [{ number: 5, state: 'merged', headRefName: 'fix/codeql-20261231', body: merged, url: 'fake://pr/5' }] }));
  try {
    await withEnv({ CC_GH_BIN: path.join(DIR, 'fake-gh.cjs'), FAKE_GH_DIR: ghDir }, async () => {
      const p = await prepare(repo, { date: '20270101', ks: fakeKs(null) });
      assert.equal(p.code, 0, p.lines.join('\n'));
      assert.match(p.lines.join('\n'), /略過 Deep Scan/);
      const st = JSON.parse(fs.readFileSync(path.join(path.dirname(p.batchFile), 'state.json'), 'utf8'));
      assert.deepEqual(st.handledPrs, []);
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('PR 模式整條：只挑 PR 新增的 CodeQL 告警＋CodeRabbit 未解決串、push 回 PR 分支、回覆並解決、PR 描述補工具區塊', async () => {
  const { root, remote, repo, ghDir, g } = setupRepo();
  g(repo, 'switch', '-c', 'feat/x');
  fs.writeFileSync(path.join(repo, 'b.js'), 'b\n');
  g(repo, 'add', '.'); g(repo, 'commit', '-m', 'feat'); g(repo, 'push', '-u', 'origin', 'feat/x');
  g(repo, 'switch', 'main'); g(repo, 'branch', '-D', 'feat/x'); // 本機沒有 PR 分支：prepare 要從 origin 建
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({
    alerts: [alert(1, 'js/a')],
    prAlerts: { 'refs/pull/20/merge': [alert(1, 'js/a'), alert(30, 'js/new', 'high', 'b.js')] },
    prs: [{ number: 20, state: 'open', headRefName: 'feat/x', body: '這張 PR 的說明', url: 'fake://pr/20' }, { number: 21, state: 'open', headRefName: 'feat/y', body: '', url: 'fake://pr/21', fork: true }],
    threads: [thread('T1', 501, 'coderabbitai'), thread('T2', 502, 'coderabbitai', { isResolved: true }), thread('T3', 503, 'someone'), thread('T4', 504, 'coderabbitai[bot]', { isOutdated: true })],
  }));
  try {
    await withEnv({ CC_GH_BIN: path.join(DIR, 'fake-gh.cjs'), FAKE_GH_DIR: ghDir }, async () => {
      assert.equal((await prepare(repo, { pr: 21, ks: fakeKs(null) })).code, 1); // fork 不處理
      const p = await prepare(repo, { pr: 20, date: '20270101', ks: fakeKs(null) });
      assert.equal(p.code, 0, p.lines.join('\n'));
      const batch = JSON.parse(fs.readFileSync(p.batchFile, 'utf8'));
      assert.deepEqual(batch.items.map((x) => x.key), ['30', 'cr:501']); // 1 在 main 也有、T2 已解決、T3 不是 CodeRabbit、T4 過期
      assert.equal(batch.items[1].message, '建議改 a\n\n請檢查');
      assert.equal(g(repo, 'branch', '--show-current').trim(), 'feat/x');
      fs.writeFileSync(path.join(repo, 'b.js'), 'fixed\n');
      g(repo, 'commit', '-am', 'fix(codeql): js/new 修正');
      fs.writeFileSync(path.join(path.dirname(p.batchFile), 'triage.json'), JSON.stringify({ items: [{ key: '30', verdict: 'real', reason: 'r', fixed: true, fix: '轉義輸出' }, { key: 'cr:501', verdict: 'fp', reason: '這裡本來就允許' }] }));
      const r = await openPr(repo);
      assert.equal(r.code, 0, r.lines.join('\n'));
      assert.equal(r.url, 'fake://pr/20');
      assert.equal(g(remote, 'log', '-1', '--format=%s', 'feat/x').trim(), 'fix(codeql): js/new 修正');
      const st = ghState(ghDir);
      assert.deepEqual(st.replies, [{ pr: 20, commentId: 501, body: '判為不需修改：這裡本來就允許（自動修正工具）' }]);
      assert.equal(st.threads.find((t) => t.id === 'T1').isResolved, true);
      const body = st.prs[0].body;
      assert.ok(body.startsWith('這張 PR 的說明'));
      assert.deepEqual(tableAlerts(body, FP_HEAD), [{ key: 'cr:501', reason: '這裡本來就允許' }]);
      assert.equal(callsOf(ghDir).filter((c) => c[0] === 'pr' && c[1] === 'create').length, 0);
      assert.equal(callsOf(ghDir).filter((c) => c.includes('PATCH')).length, 0); // PR 模式不 dismiss，合併後下次 prepare 才處理
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('key 路由：只回 saved 不回值、遠端裝置存刪一律 403、本機存刪經系統憑證庫（假的）', async () => {
  const express = (await import('express')).default;
  const { default: mountCodeql } = await import('../server/routes/codeql.js');
  const { listenLocal } = await import('../server/badport.js');
  const ksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-codeql-ks-'));
  let remote = false;
  const app = express(); app.use(express.json());
  mountCodeql(app, { isRemote: () => remote });
  const srv = await listenLocal(http.createServer(app), 0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (p, body) => fetch(base + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  try {
    await withEnv({ CC_KEYSTORE_BIN: path.join(DIR, 'fake-keystore.cjs'), FAKE_KEYSTORE_DIR: ksDir }, async () => {
      assert.equal((await call('/api/codeql/key')).saved, false);
      remote = true;
      assert.equal((await call('/api/codeql/key', { value: 'cr-secret-value-1' })).status, 403);
      assert.equal((await call('/api/codeql/key/remove', {})).status, 403);
      remote = false;
      assert.equal((await call('/api/codeql/key', { value: 'bad value with spaces' })).status, 400);
      assert.equal((await call('/api/codeql/key', { value: 'cr-secret-value-1' })).ok, true);
      const got = await call('/api/codeql/key');
      assert.deepEqual([got.saved, JSON.stringify(got).includes('cr-secret')], [true, false]);
      assert.equal((await call('/api/codeql/key/remove', {})).ok, true);
      assert.equal((await call('/api/codeql/key')).saved, false);
    });
  } finally { srv.close(); fs.rmSync(ksDir, { recursive: true, force: true }); }
});

import './fake-env.js';
// CodeQL 自動修正（CC-149 先行版）：分批、PR 描述與誤報表格、prepare／pr 整條（假 gh＋本機 bare remote，不碰真的 GitHub）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pickBatch, prBody, tableAlerts, checkTriage, branchName, dismissComment, FP_HEAD, prepare, openPr } from '../core/codeql/codeql.js';
import { codeqlPrompt } from '../web/js/codeql-map.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const alert = (n, rule, sev = 'high', file = 'a.js') => ({ number: n, state: 'open', html_url: `fake://alert/${n}`, rule: { id: rule, security_severity_level: sev, severity: 'error', description: `${rule} desc` }, most_recent_instance: { location: { path: file, start_line: n, end_line: n }, message: { text: `msg ${n}` } } });

test('pickBatch：依嚴重度挑整組、放不下的組跳過、第一組超過上限只收前 N 筆', () => {
  const alerts = [
    ...[1, 2, 3].map((n) => alert(n, 'js/path-injection', 'high')),
    ...Array.from({ length: 20 }, (_, i) => alert(10 + i, 'js/missing-rate-limiting', 'high')),
    alert(40, 'js/xss', 'critical'),
    ...[41, 42].map((n) => alert(n, 'js/log-injection', 'medium')),
  ];
  const b = pickBatch(alerts, 5);
  assert.deepEqual(b.rules, ['js/xss', 'js/path-injection']); // critical 先；rate-limiting 20 筆放不下跳過；log-injection 2 筆放不下（已 4 筆）
  assert.equal(b.items.length, 4);
  assert.equal(b.left, alerts.length - 4);
  const big = pickBatch(Array.from({ length: 20 }, (_, i) => alert(i + 1, 'js/r')), 15);
  assert.equal(big.items.length, 15);
  assert.equal(big.items[0].path, 'a.js');
});

test('prBody／tableAlerts：誤報表格可解析回編號與理由，| 換成全形不會切錯；不用 #編號', () => {
  const batch = { date: '20270101', left: 3, items: [1, 2, 3].map((n) => ({ n, rule: 'js/x', path: 'a.js', line: n, url: `fake://alert/${n}` })) };
  const triage = { items: [
    { n: 1, verdict: 'real', reason: 'r', fixed: true, fix: '正規化路徑' },
    { n: 2, verdict: 'fp', reason: '只在測試 | 裡用' },
    { n: 3, verdict: 'unsure', reason: '修了會破壞匯入', fixed: false },
  ], tests: 'npm test 全過' };
  const { title, body } = prBody(batch, triage);
  assert.match(title, /^fix\(codeql\): 處理 js\/x 3 筆告警（20270101）$/);
  assert.deepEqual(tableAlerts(body, FP_HEAD), [{ n: 2, reason: '只在測試 ｜ 裡用' }]);
  assert.deepEqual(tableAlerts(body).map((x) => x.n).sort(), [1, 2, 3]);
  assert.doesNotMatch(body, /#\d/);
  // 使用者刪掉誤報那一列＝不同意，不會被關
  assert.deepEqual(tableAlerts(body.replace(/^\| \[2\].*\n/m, ''), FP_HEAD), []);
});

test('checkTriage：缺判定、沒理由、fixed 沒修法、多出不在批次的都會擋', () => {
  const batch = { items: [{ n: 1, rule: 'r' }, { n: 2, rule: 'r' }] };
  const errs = checkTriage(batch, { items: [{ n: 1, verdict: 'real', reason: '', fixed: true }, { n: 9, verdict: 'fp', reason: 'x' }] });
  assert.equal(errs.length, 4);
  assert.deepEqual(checkTriage(batch, { items: [{ n: 1, verdict: 'fp', reason: 'x' }, { n: 2, verdict: 'real', reason: 'y', fixed: true, fix: 'z' }] }), []);
});

test('branchName／dismissComment', () => {
  assert.equal(branchName('20270101', []), 'fix/codeql-20270101');
  assert.equal(branchName('20270101', ['fix/codeql-20270101', 'fix/codeql-20270101-2']), 'fix/codeql-20270101-3');
  assert.ok(dismissComment('#5', 'x'.repeat(400)).length <= 280);
});

test('codeqlPrompt：帶指令路徑、prepare 與 pr 兩步、禁止 push main 與自己 dismiss', () => {
  const p = codeqlPrompt('C:/x/codeql-cli.js');
  assert.match(p, /node "C:\/x\/codeql-cli\.js" prepare/);
  assert.match(p, /node "C:\/x\/codeql-cli\.js" pr/);
  assert.match(p, /不准 push main/);
  assert.match(p, /不准自己 dismiss/);
});

test('prepare → pr 整條：先關已合併 PR 的誤報、略過開著 PR 認領的、開分支、push、開 PR', () => {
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
  const merged = prBody({ date: '20261231', items: [{ n: 7, rule: 'js/old', path: 'a.js', line: 1, url: 'fake://alert/7' }] }, { items: [{ n: 7, verdict: 'fp', reason: '只在測試' }] }).body;
  const claimed = prBody({ date: '20261231', items: [{ n: 8, rule: 'js/busy', path: 'a.js', line: 1 }] }, { items: [{ n: 8, verdict: 'real', reason: 'r', fixed: true, fix: 'f' }] }).body;
  fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify({
    alerts: [alert(7, 'js/old'), alert(8, 'js/busy'), alert(1, 'js/path-injection'), alert(2, 'js/path-injection')],
    prs: [{ number: 5, state: 'merged', headRefName: 'fix/codeql-20261231', body: merged, url: 'fake://pr/5' }, { number: 6, state: 'open', headRefName: 'fix/codeql-20261231-2', body: claimed, url: 'fake://pr/6' }],
  }));
  const env = { CC_GH_BIN: process.env.CC_GH_BIN, FAKE_GH_DIR: process.env.FAKE_GH_DIR };
  process.env.CC_GH_BIN = path.join(DIR, 'fake-gh.cjs'); process.env.FAKE_GH_DIR = ghDir;
  try {
    const p = prepare(repo, { date: '20270101' });
    assert.equal(p.code, 0, p.lines.join('\n'));
    const st = JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8'));
    const a7 = st.alerts.find((a) => a.number === 7);
    assert.equal(a7.state, 'dismissed');
    assert.equal(a7.dismissed_reason, 'false positive');
    assert.match(a7.dismissed_comment, /只在測試/);
    const batch = JSON.parse(fs.readFileSync(p.batchFile, 'utf8'));
    assert.deepEqual(batch.items.map((x) => x.n), [1, 2]); // 7 已關、8 被開著的 PR 認領
    assert.equal(g(repo, 'branch', '--show-current').trim(), 'fix/codeql-20270101');
    assert.equal(openPr(repo).code, 1); // 還沒有判定檔
    fs.writeFileSync(path.join(path.dirname(p.batchFile), 'triage.json'), JSON.stringify({ items: [{ n: 1, verdict: 'real', reason: 'r', fixed: true, fix: '限制在資料夾內' }, { n: 2, verdict: 'fp', reason: '路徑來自固定常數' }] }));
    fs.writeFileSync(path.join(repo, 'a.js'), 'y\n');
    assert.equal(openPr(repo).code, 1); // 有未 commit 的修改
    g(repo, 'commit', '-am', 'fix(codeql): js/path-injection 限制路徑');
    const r = openPr(repo);
    assert.equal(r.code, 0, r.lines.join('\n'));
    assert.equal(r.url, 'fake://pr/102');
    assert.match(g(remote, 'branch', '--list', 'fix/codeql-20270101'), /fix\/codeql-20270101/);
    const pr = JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8')).prs.at(-1);
    assert.equal(pr.base, 'main');
    assert.deepEqual(tableAlerts(pr.body, FP_HEAD), [{ n: 2, reason: '路徑來自固定常數' }]);
    const calls = fs.readFileSync(path.join(ghDir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.filter((c) => c.includes('PATCH')).length, 1);
    // 再跑一次：已處理過的合併 PR 不重關，剩下的都被開著的 PR 認領 → 結束碼 3
    const again = prepare(repo, { date: '20270101' });
    assert.equal(again.code, 3, again.lines.join('\n'));
    const calls2 = fs.readFileSync(path.join(ghDir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls2.filter((c) => c.includes('PATCH')).length, 1);
  } finally {
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

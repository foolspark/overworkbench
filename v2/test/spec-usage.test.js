// node --test v2/test/spec-usage.test.js — CC-93：全自動開發報告的用量統計（core/spec/report/usage.js＋usage-cli.js）。
// 假的對話存檔放在拋棄式 CC_HOME：projects/<專案>/<session>.jsonl＋<session>/subagents，另一份放在歸檔區。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { measure, findRun, collectRun, usageSection, writeUsage, MARK_START, MARK_END } from '../core/spec/report/usage.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'usage-cli.js');
let tmp, home, projects, archive, project;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const asst = (min, id, u, model = 'claude-opus-5-5', extra = {}) => ({ type: 'assistant', timestamp: at(min), message: { id, model, usage: u }, ...extra });
const usage = (cw, cr, out, input = 1) => ({ input_tokens: input, cache_creation_input_tokens: cw, cache_read_input_tokens: cr, output_tokens: out });
const jsonl = (f, recs) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, recs.map((r) => JSON.stringify(r)).join('\n') + '\n'); };
const prefill = (id) => `請照 docs/specs/${id}_x.md 全自動開發 ${id}：不要停下等我`;

// 一輪全自動開發：主對話 + 兩個子代理（一個 sonnet、一個沿用主對話模型）
function makeRun(dir, sid, id, { mainStart = 0, cwd = project } = {}) {
  jsonl(path.join(dir, sid + '.jsonl'), [
    { type: 'user', timestamp: at(mainStart), cwd, message: { role: 'user', content: prefill(id) } },
    asst(mainStart + 1, `m-${sid}-1`, usage(100, 1000, 10)),
    asst(mainStart + 1, `m-${sid}-1`, usage(100, 1000, 10)), // 同一個 message.id 的第二筆（串流分段）不重算
    { type: 'assistant', isSidechain: true, timestamp: at(mainStart + 2), message: { id: 'side', usage: usage(9999, 9999, 9999) } }, // sidechain 不算主對話
    asst(mainStart + 40, `m-${sid}-2`, usage(200, 2000, 20)), // 和上一筆隔 39 分鐘：實際耗時只算 10 分鐘
  ]);
  const sub = path.join(dir, sid, 'subagents');
  jsonl(path.join(sub, 'agent-a1.jsonl'), [
    { type: 'user', timestamp: at(mainStart + 2), isSidechain: true },
    asst(mainStart + 3, `a1-${sid}-1`, usage(300, 3000, 30), 'claude-sonnet-5-5', { isSidechain: true }),
    asst(mainStart + 5, `a1-${sid}-2`, usage(0, 4000, 40), 'claude-sonnet-5-5', { isSidechain: true }),
  ]);
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ description: `${id} S1 <核心> & 測試`, model: 'sonnet' }));
  jsonl(path.join(sub, 'agent-a2.jsonl'), [
    { type: 'user', timestamp: at(mainStart + 6), isSidechain: true },
    asst(mainStart + 8, `a2-${sid}-1`, usage(500, 5000, 50), 'claude-opus-5-5', { isSidechain: true }),
  ]);
  fs.writeFileSync(path.join(sub, 'agent-a2.meta.json'), JSON.stringify({ description: '收尾與最終報告' }));
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-usage-'));
  home = path.join(tmp, 'home');
  projects = path.join(home, 'projects');
  archive = path.join(home, 'cc-client', 'archive', 'conversations');
  project = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(project, 'docs', 'specs'), { recursive: true });
  makeRun(path.join(projects, 'C--proj'), 'sess-t9', 'T-9');
  makeRun(path.join(projects, 'C--proj'), 'sess-t8', 'T-8'); // 別的編號不算
  // 一般開發（不是全自動）同編號也不算
  jsonl(path.join(projects, 'C--proj', 'sess-dev.jsonl'), [{ type: 'user', timestamp: at(0), message: { content: '請照 docs/specs/T-9_x.md 開發 T-9：' } }]);
  fs.mkdirSync(path.join(projects, 'C--proj', 'sess-dev', 'subagents'), { recursive: true });
  // 歸檔區：<id>.jsonl＋<id>.files/subagents；content 是區塊陣列
  makeRun(archive, 'sess-t7', 'T-7');
  fs.renameSync(path.join(archive, 'sess-t7'), path.join(archive, 'sess-t7.files'));
  const f = path.join(archive, 'sess-t7.jsonl');
  const recs = fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  recs[0].message.content = [{ type: 'text', text: prefill('T-7') }];
  jsonl(f, recs);
});
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const dirs = (report = path.join(project, 'docs', 'specs', 'r.html')) => ({ projectsDir: projects, archiveDir: archive, report });

test('measure：同一個 message.id 只算一次，相鄰間隔超過 10 分鐘只算 10 分鐘', () => {
  const m = measure([asst(0, 'x', usage(1, 2, 3)), asst(0, 'x', usage(1, 2, 3)), asst(30, 'y', usage(4, 5, 6))]);
  assert.equal(m.calls, 2);
  assert.deepEqual([m.cacheWrite, m.cacheRead, m.output, m.input], [5, 7, 9, 2]);
  assert.equal(m.total, 23);
  assert.equal(m.wallMs, 30 * 60000);
  assert.equal(m.activeMs, 10 * 60000);
});

test('measure：串流分段的同一個 message.id 取各欄最大值，後面那筆的 output 才是完整的（CC-75）', () => {
  const m = measure([asst(0, 'x', usage(1, 2, 3)), asst(0, 'x', usage(1, 2, 300)), asst(1, 'y', usage(4, 5, 6))]);
  assert.equal(m.calls, 2);
  assert.deepEqual([m.cacheWrite, m.cacheRead, m.output], [5, 7, 306]);
});

test('findRun：用第一句「全自動開發 <id>：」認對話，不認一般開發與別的編號；也掃歸檔區', () => {
  const r = findRun('T-9', dirs());
  assert.equal(path.basename(r.file), 'sess-t9.jsonl');
  assert.equal(r.subDir, path.join(projects, 'C--proj', 'sess-t9', 'subagents'));
  const a = findRun('T-7', dirs());
  assert.equal(a.subDir, path.join(archive, 'sess-t7.files', 'subagents'));
  assert.equal(findRun('T-6', dirs()), null);
});

test('findRun：同編號有好幾輪時取最後有紀錄的那一輪', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-t5a', 'T-5');
  makeRun(d, 'sess-t5b', 'T-5', { mainStart: 600 });
  const r = findRun('T-5', dirs());
  assert.equal(path.basename(r.file), 'sess-t5b.jsonl');
});

test('findRun：編號是各專案各自編的，只認對話 cwd 就是報告所在專案的那一輪', () => {
  const other = path.join(tmp, 'other');
  makeRun(path.join(projects, 'C--other'), 'sess-other-t9', 'T-9', { mainStart: 900, cwd: other }); // 較新，但是別的專案
  assert.equal(path.basename(findRun('T-9', dirs()).file), 'sess-t9.jsonl');
  assert.equal(path.basename(findRun('T-9', dirs(path.join(other, 'docs', 'specs', 'T-9_報告.html'))).file), 'sess-other-t9.jsonl');
  assert.equal(findRun('T-9', dirs(path.join(tmp, 'third', 'r.html'))), null);
});

test('findRun：報告在 worktree 裡時，用 worktree 的主專案比對對話 cwd', () => {
  const repo = path.join(tmp, 'wt-main'), wt = path.join(tmp, 'wt-T4');
  fs.mkdirSync(repo);
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
  git('worktree', 'add', '-q', '-b', 't4', wt);
  makeRun(path.join(projects, 'C--wt-main'), 'sess-t4', 'T-4', { cwd: repo });
  assert.equal(path.basename(findRun('T-4', dirs(path.join(wt, 'docs', 'specs', 'T-4_報告.html'))).file), 'sess-t4.jsonl');
});

test('collectRun：各子代理與主對話分開算，整輪加總、opus 佔子代理比例', () => {
  const d = collectRun(findRun('T-9', dirs()));
  assert.equal(d.agents.length, 2);
  const [a1, a2] = d.agents; // 依開始時間排
  assert.equal(a1.name, 'T-9 S1 <核心> & 測試');
  assert.equal(a1.model, 'sonnet');
  assert.equal(a2.model, 'opus', 'meta 沒寫模型時用紀錄裡的實際模型');
  assert.deepEqual([a1.calls, a1.cacheWrite, a1.cacheRead, a1.output], [2, 300, 7000, 70]);
  assert.equal(a1.wallMs, 3 * 60000);
  assert.deepEqual([d.main.calls, d.main.cacheWrite, d.main.cacheRead, d.main.output], [2, 300, 3000, 30]);
  assert.equal(d.main.activeMs, (1 + 10) * 60000);
  assert.equal(d.total.total, d.main.total + a1.total + a2.total);
  assert.equal(d.total.wallMs, 40 * 60000);
  assert.equal(d.opusPct, Math.round((a2.total / (a1.total + a2.total)) * 100));
});

test('usageSection：帶標記、統計時間、子代理名稱經過跳脫', () => {
  const html = usageSection(collectRun(findRun('T-9', dirs())), new Date(T0 + 90 * 60000));
  assert.ok(html.startsWith(MARK_START) && html.endsWith(MARK_END));
  assert.match(html, /統計至 2026-12-01 \d\d:30/);
  assert.ok(html.includes('T-9 S1 &lt;核心&gt; &amp; 測試'));
  assert.ok(!html.includes('<核心>'));
  for (const k of ['主對話', '子代理', '合計', '模型', '牆鐘', '實際耗時', '快取寫入', '快取讀取', '輸出', 'opus 佔子代理']) assert.ok(html.includes(k), k);
});

test('writeUsage：有標記就換掉標記之間，重跑只留一份；沒有標記就放在 </body> 前', () => {
  const f = path.join(tmp, 'r1.html');
  fs.writeFileSync(f, `<html><body><section id="appendix"><h2>附錄</h2>${MARK_START}${MARK_END}</section></body></html>`);
  assert.equal(writeUsage(f, `${MARK_START}A${MARK_END}`), 'marker');
  assert.equal(writeUsage(f, `${MARK_START}B${MARK_END}`), 'marker');
  const t = fs.readFileSync(f, 'utf8');
  assert.equal(t, `<html><body><section id="appendix"><h2>附錄</h2>${MARK_START}B${MARK_END}</section></body></html>`);
  const g = path.join(tmp, 'r2.html');
  fs.writeFileSync(g, '<html><body><p>x</p></body></html>');
  assert.equal(writeUsage(g, `${MARK_START}A${MARK_END}`), 'body');
  assert.equal(fs.readFileSync(g, 'utf8'), `<html><body><p>x</p>${MARK_START}A${MARK_END}</body></html>`);
});

const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: { ...process.env, CC_HOME: home } });

test('CLI：--id 與 --report（相對 cwd）寫進報告，成功結束碼 0', () => {
  const f = path.join(project, 'docs', 'specs', 'T-9_報告.html');
  fs.writeFileSync(f, `<html><body>${MARK_START}${MARK_END}</body></html>`);
  const r = cli(['--id', 'T-9', '--report', 'docs/specs/T-9_報告.html']);
  assert.equal(r.status, 0, r.stderr);
  const t = fs.readFileSync(f, 'utf8');
  assert.ok(t.includes('收尾與最終報告') && t.includes('統計至'));
  assert.match(r.stdout, /子代理 2 個/);
});

test('CLI（CC-99）：同時把規格缺口數（ISSUES.md 的 GAP- 待確認）、回歸數與開發用量回填到同專案同編號的 spec 紀錄；metrics-cli 匯出 csv', () => {
  const runDir = path.join(home, 'cc-client', 'spec', 'runs', 'r-t9');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ id: 'r-t9', createdAt: '2026-12-01', status: 'done', input: { ticketId: 'T-9', project }, steps: {} }));
  fs.writeFileSync(path.join(project, 'ISSUES.md'), '- [?] T-9 〔Claude〕〔執行〕x｜優先：中\n  - 待確認：\n    1. GAP-1〔切片 S1〕spec 沒寫（A 甲／B 乙）\n');
  const f = path.join(project, 'docs', 'specs', 'T-9_報告.html');
  fs.writeFileSync(f, `<html><body>${MARK_START}${MARK_END}</body></html>`);
  const r = cli(['--id', 'T-9', '--report', f, '--regressions', '2']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /已回填 spec 紀錄 r-t9：規格缺口 1、回歸 2/);
  const o = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8')).outcome;
  assert.deepEqual([o.gaps, o.regressions, o.dev.calls], [1, 2, 5]);
  assert.equal(cli(['--id', 'T-9', '--report', f, '--regressions', 'x']).status, 1, '回歸數要是整數');
  const m = spawnSync(process.execPath, [path.join(path.dirname(CLI), 'metrics-cli.js'), '--project', project], { encoding: 'utf8', env: { ...process.env, CC_HOME: home } });
  assert.equal(m.status, 0, m.stderr);
  const [h, row] = m.stdout.replace(/^﻿/, '').split('\r\n');
  const col = (k) => row.split(',')[h.split(',').indexOf(k)];
  assert.deepEqual([col('ticket'), col('gaps'), col('regressions'), col('devCalls')], ['T-9', '1', '2', '5']);
});

test('CLI：找不到這一輪或報告不存在時結束碼 1，報告不動', () => {
  const f = path.join(project, 'docs', 'specs', 'T-6_報告.html');
  fs.writeFileSync(f, '<html><body></body></html>');
  const r = cli(['--id', 'T-6', '--report', f]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /找不到/);
  assert.equal(fs.readFileSync(f, 'utf8'), '<html><body></body></html>');
  assert.equal(cli(['--id', 'T-9', '--report', path.join(project, 'nope.html')]).status, 1);
  assert.equal(cli(['--id', 'T-9']).status, 1, '缺參數');
});

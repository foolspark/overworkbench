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
import { measure, findRun, findRuns, collectRun, sliceKey, groupBySlice, buildDevCost, usageSection, writeUsage, MARK_START, MARK_END } from '../core/spec/report/usage.js';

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
  const o = JSON.parse(fs.readFileSync(path.join(runDir, 'devcost.json'), 'utf8')).outcome; // CLI 只寫 devcost.json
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

// T-039 AC3.2：多輪彙總的前置——列出同專案同編號的所有輪，不是只回最後一輪
const linesOf = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
test('AC3.2 findRuns 回傳所有輪並以 session 去重', () => {
  const d = path.join(projects, 'C--proj');
  const noTs = [{ type: 'summary', summary: '前情摘要' }, { type: 'file-history-snapshot', snapshot: {} }, { type: 'queue-operation', operation: 'enqueue' }];
  // 第 1 輪（較舊）：開頭有不帶 timestamp 的非訊息行；主檔區與歸檔區都有
  makeRun(d, 'sess-m1', 'T-31', { mainStart: 0 });
  const f1 = path.join(d, 'sess-m1.jsonl');
  const recs1 = linesOf(f1);
  jsonl(f1, [...noTs, ...recs1]);
  fs.mkdirSync(path.join(archive, 'sess-m1.files'), { recursive: true });
  fs.cpSync(path.join(d, 'sess-m1'), path.join(archive, 'sess-m1.files'), { recursive: true });
  jsonl(path.join(archive, 'sess-m1.jsonl'), [...noTs, ...recs1.map((r) => ({ ...r, timestamp: at(-5000) }))]); // 副本的時間不同：要取主檔區
  // 第 2 輪（較新）
  makeRun(d, 'sess-m2', 'T-31', { mainStart: 300 });
  const runs = findRuns(project, 'T-31', { projectsDir: projects, archiveDir: archive });
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.map((r) => r.sessionId), ['sess-m1', 'sess-m2'], '依 startedAt 由舊到新');
  const [a, b] = runs;
  assert.equal(a.mainFile, path.join(d, 'sess-m1.jsonl'), '主檔區與歸檔區都有時取主檔區');
  assert.equal(a.subagentDir, path.join(d, 'sess-m1', 'subagents'));
  assert.equal(a.startedAt, at(0), '開頭不帶 timestamp 的行不影響，取開場 user 行');
  assert.equal(a.startedAtSource, 'message');
  assert.equal(b.startedAt, at(300));
  assert.equal(new Set(runs.map((r) => r.sessionId)).size, 2, '同一個 sessionId 只出現一次');
  assert.deepEqual(Object.keys(a).sort(), ['mainFile', 'sessionId', 'startedAt', 'startedAtSource', 'subagentDir']);
  // 既有的 findRun 仍回最後一輪，collectRun 形狀不變
  const last = findRun('T-31', dirs());
  assert.equal(path.basename(last.file), 'sess-m2.jsonl');
  assert.deepEqual(Object.keys(collectRun(last)).sort(), ['agents', 'main', 'opusPct', 'subTotal', 'total']);
});

test('AC3.2 邊界：一輪都沒有回 []；只在歸檔區的仍列入；第一句不是全自動開發的不列', () => {
  const o = { projectsDir: projects, archiveDir: archive };
  assert.deepEqual(findRuns(project, 'T-30', o), []);
  makeRun(archive, 'sess-only-arc', 'T-32');
  fs.renameSync(path.join(archive, 'sess-only-arc'), path.join(archive, 'sess-only-arc.files'));
  const arc = findRuns(project, 'T-32', o);
  assert.equal(arc.length, 1);
  assert.equal(arc[0].mainFile, path.join(archive, 'sess-only-arc.jsonl'));
  assert.equal(arc[0].subagentDir, path.join(archive, 'sess-only-arc.files', 'subagents'));
  // 一般開發（不是「全自動開發」）、別的專案：不列入
  const d = path.join(projects, 'C--proj');
  jsonl(path.join(d, 'sess-plain.jsonl'), [{ type: 'user', timestamp: at(0), cwd: project, message: { content: '請照 docs/specs/T-33_x.md 開發 T-33：' } }]);
  fs.mkdirSync(path.join(d, 'sess-plain', 'subagents'), { recursive: true });
  assert.deepEqual(findRuns(project, 'T-33', o), []);
  makeRun(path.join(projects, 'C--other'), 'sess-oth', 'T-34', { cwd: path.join(tmp, 'other') });
  assert.deepEqual(findRuns(project, 'T-34', o), []);
});

test('AC3.2 邊界：開場 user 行沒有 timestamp → startedAt 取檔案 mtime，source=mtime', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-nots', 'T-35');
  const f = path.join(d, 'sess-nots.jsonl');
  const recs = linesOf(f);
  delete recs[0].timestamp;
  jsonl(f, recs);
  const when = new Date('2026-12-05T08:00:00Z');
  fs.utimesSync(f, when, when);
  const [r] = findRuns(project, 'T-35', { projectsDir: projects, archiveDir: archive });
  assert.equal(r.startedAtSource, 'mtime');
  assert.equal(r.startedAt, fs.statSync(f).mtime.toISOString());
  assert.notEqual(r.startedAt, undefined);
});

// T-039 AC3.3：子代理 description → 切片歸屬（容許單號前綴）
test('AC3.3 sliceKey 依 description 歸屬切片、收尾與驗收、主對話、未歸屬', () => {
  const cases = [
    ['T-9 S2 核心 & 測試', 'S2'], ['S4a 修正', 'S4'], ['S4b', 'S4'], ['S12 面板', 'S12'], ['CC-130 S1 x', 'S1'],
    ['收尾與最終報告', 'finish'], ['T-9 驗收 AC', 'finish'], ['驗收', 'finish'], ['Setup 工具', 'unassigned'],
    ['S10 x', 'S10'], ['S1 x', 'S1'], ['', 'unassigned'], [undefined, 'unassigned'], [null, 'unassigned'],
  ];
  for (const [d, want] of cases) assert.equal(sliceKey(d), want, String(d));
  assert.equal(sliceKey('任意', true), 'main');
  assert.equal(sliceKey(undefined, true), 'main');
  assert.equal(sliceKey('S10 x'), 'S10', '不是 S1');
  assert.equal(sliceKey('T-9 S2 核心 & 測試'), sliceKey('S2 核心 & 測試'), '帶不帶單號同一切片');
});

test('AC3.3 groupBySlice 用 sliceKey 分組並加總', () => {
  const z = { calls: 1, input: 1, cacheWrite: 2, cacheRead: 3, output: 4, total: 10 };
  const g = groupBySlice([{ name: 'T-9 S2 a', ...z }, { name: 'S2 修正', ...z }, { name: 'S10 x', ...z }, { name: '收尾', ...z }, { name: 'Setup', ...z }, { name: 'main', isMain: true, ...z }]);
  assert.equal(g.slices.S2.total, 20);
  assert.equal(g.slices.S2.calls, 2);
  assert.equal(g.slices.S10.total, 10);
  assert.equal(g.finish.total, 10);
  assert.equal(g.unassigned.total, 10);
  assert.equal(g.main.total, 10);
});

// T-039 AC3.4：buildDevCost
const ZERO = { calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0 };
const pick = (x) => ({ calls: x.calls, input: x.input, cacheWrite: x.cacheWrite, cacheRead: x.cacheRead, output: x.output, total: x.total });
const NOW = '2026-12-31T00:00:00.000Z';
const runsOf = (id) => findRuns(project, id, { projectsDir: projects, archiveDir: archive });
test('AC3.4 buildDevCost 多輪加總與 complete 判定', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-T-40-a', 'T-40', { mainStart: 0 });
  makeRun(d, 'sess-T-40-b', 'T-40', { mainStart: 300 });
  const rounds = runsOf('T-40');
  assert.equal(rounds.length, 2);
  const c = buildDevCost(rounds, NOW);
  assert.equal(c.at, NOW);
  assert.equal(c.rounds, 2);
  assert.deepEqual(c.sessions, ['sess-T-40-a', 'sess-T-40-b']);
  assert.equal(c.agent, 'claude');
  assert.equal(c.complete, true);
  assert.deepEqual(c.slices.map((s) => s.id), ['S1']);
  const s1 = c.slices[0];
  assert.deepEqual(pick(s1), { calls: 4, input: 4, cacheWrite: 600, cacheRead: 14000, output: 140, total: 14744 }, 'S1 兩輪加總');
  assert.deepEqual(pick(c.main), { calls: 4, input: 4, cacheWrite: 600, cacheRead: 6000, output: 60, total: 6664 });
  assert.deepEqual(pick(c.finish), { calls: 2, input: 2, cacheWrite: 1000, cacheRead: 10000, output: 100, total: 11102 });
  assert.deepEqual(c.unassigned, ZERO, '沒有未歸屬仍存在、全 0');
  for (const x of [s1, c.main, c.finish, c.unassigned]) {
    assert.equal(x.total, x.input + x.cacheWrite + x.cacheRead + x.output);
    for (const k of Object.keys(ZERO)) assert.ok(Number.isInteger(x[k]));
  }
});

test('AC3.4 邊界：切片依數字遞增排序（S2 在 S10 前）；沒有 finish 也有零值鍵；串流重複 id 取最大值', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-ord', 'T-41');
  const sub = path.join(d, 'sess-ord', 'subagents');
  fs.rmSync(path.join(sub, 'agent-a2.jsonl')); fs.rmSync(path.join(sub, 'agent-a2.meta.json'));
  for (const [n, desc] of [['b10', 'T-41 S10 x'], ['b2', 'S2 y']]) {
    jsonl(path.join(sub, `agent-${n}.jsonl`), [asst(1, `${n}-1`, usage(0, 0, 5), 'm', { isSidechain: true }), asst(2, `${n}-1`, usage(0, 0, 9), 'm', { isSidechain: true })]);
    fs.writeFileSync(path.join(sub, `agent-${n}.meta.json`), JSON.stringify({ description: desc }));
  }
  const c = buildDevCost(runsOf('T-41'), NOW);
  assert.deepEqual(c.slices.map((s) => s.id), ['S1', 'S2', 'S10']);
  assert.equal(c.slices[1].output, 9, '重複 message.id 取最大值');
  assert.equal(c.slices[1].calls, 1);
  assert.deepEqual(c.finish, ZERO);
  assert.equal(c.complete, true);
});

test('AC3.4 失敗：子代理 jsonl 缺檔、meta 讀不懂、某輪沒有 subagents 資料夾 → complete=false，其餘照算', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-miss', 'T-42');
  fs.rmSync(path.join(d, 'sess-miss', 'subagents', 'agent-a2.jsonl'));
  let c = buildDevCost(runsOf('T-42'), NOW);
  assert.equal(c.complete, false);
  assert.equal(c.slices[0].total, 7372, '其餘照算');
  assert.deepEqual(c.finish, ZERO);
  makeRun(d, 'sess-badmeta', 'T-43');
  fs.writeFileSync(path.join(d, 'sess-badmeta', 'subagents', 'agent-a2.meta.json'), '{壞掉');
  c = buildDevCost(runsOf('T-43'), NOW);
  assert.equal(c.complete, false);
  assert.equal(c.slices[0].total, 7372);
  makeRun(d, 'sess-nosub', 'T-44');
  const [r] = runsOf('T-44');
  fs.rmSync(r.subagentDir, { recursive: true, force: true });
  c = buildDevCost([r], NOW);
  assert.equal(c.complete, false);
  assert.equal(c.main.calls, 2, '主對話照算');
  assert.deepEqual(c.slices, []);
});

test('AC3.4 失敗：舊輪連 session 子目錄都沒有仍列入彙總，主對話照算、complete=false', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-T-46-a', 'T-46', { mainStart: 0 });
  makeRun(d, 'sess-T-46-b', 'T-46', { mainStart: 300 });
  fs.rmSync(path.join(d, 'sess-T-46-a'), { recursive: true, force: true }); // 舊輪的 session 子目錄整個沒了
  const rounds = runsOf('T-46');
  assert.deepEqual(rounds.map((r) => r.sessionId), ['sess-T-46-a', 'sess-T-46-b']);
  const c = buildDevCost(rounds, NOW);
  assert.equal(c.rounds, 2);
  assert.equal(c.complete, false);
  assert.equal(c.main.calls, 4, '兩輪主對話都算');
});

test('AC3.4 失敗：子代理 jsonl 讀不了（有 meta、沒有 meta 兩條路）→ complete=false，其餘照算、不丟例外', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-T-47', 'T-47');
  const sub = path.join(d, 'sess-T-47', 'subagents');
  fs.rmSync(path.join(sub, 'agent-a2.jsonl'));
  fs.mkdirSync(path.join(sub, 'agent-a2.jsonl')); // 有 meta，但 jsonl 讀檔失敗（EISDIR）
  fs.mkdirSync(path.join(sub, 'agent-x9.jsonl')); // 沒有 meta，jsonl 也讀檔失敗
  let c;
  assert.doesNotThrow(() => { c = buildDevCost(runsOf('T-47'), NOW); });
  assert.equal(c.complete, false);
  assert.equal(c.slices[0].total, 7372, '其餘照算');
  assert.equal(c.main.calls, 2);
});

test('AC3.4 邊界：收尾子代理 jsonl 只寫到一半 → 已落地的照算進 finish，complete 不變 false', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-half', 'T-45');
  fs.appendFileSync(path.join(d, 'sess-half', 'subagents', 'agent-a2.jsonl'), '{"type":"assistant","message":{"id":"cut","usage":{"input_tok'); // 最後一行寫到一半
  const c = buildDevCost(runsOf('T-45'), NOW);
  assert.equal(c.complete, true);
  assert.equal(c.finish.calls, 1);
  assert.equal(c.finish.total, 5551);
});

test('AC3.5 引擎與 usage-cli 各寫各的檔：交錯的整份存檔不會蓋掉對方的欄位', async () => {
  const { createStore } = await import('../core/spec/store.js');
  const st = createStore(path.join(tmp, 'store-race'));
  st.saveRun({ id: 'race-1', status: 'running', steps: {}, input: { ticketId: 'T-1', project } });
  // 引擎先讀進記憶體（沒有 devCost）→ CLI 回填 → 引擎用舊物件整份存檔
  const engineCopy = st.loadRun('race-1');
  st.saveDevCost('race-1', { devCost: { rounds: 1, agent: 'claude' }, outcome: { gaps: 2 } });
  engineCopy.status = 'done';
  st.saveRun(engineCopy);
  let r = st.loadRun('race-1');
  assert.equal(r.status, 'done');
  assert.deepEqual(r.devCost, { rounds: 1, agent: 'claude' }, '引擎的舊副本沒蓋掉 CLI 的成本');
  assert.deepEqual(r.outcome, { gaps: 2 });
  // 反向：CLI 讀完後引擎更新 run，CLI 再回填 → 引擎的更新還在
  const cliCopy = st.loadRun('race-1');
  const eng = st.loadRun('race-1'); eng.status = 'error'; st.saveRun(eng);
  st.saveDevCost(cliCopy.id, { devCost: { rounds: 2, agent: 'claude' } });
  r = st.loadRun('race-1');
  assert.equal(r.status, 'error', 'CLI 回填沒蓋掉引擎的更新');
  assert.equal(r.devCost.rounds, 2);
  assert.deepEqual(r.outcome, { gaps: 2 }, '只給 devCost 時 outcome 保留');
  // mergeDevCost：有 devcost.json 就用它（也帶 outcome）
  const mem = { id: 'race-1', steps: {} };
  assert.equal(st.mergeDevCost(mem).devCost.rounds, 2);
  assert.deepEqual(mem.outcome, { gaps: 2 });
  assert.throws(() => st.saveDevCost('../x', { devCost: {} }));
});

test('AC3.5 usage-cli 回填 run.devCost 可重跑且不動其他鍵', () => {
  const d = path.join(projects, 'C--proj');
  makeRun(d, 'sess-T-50-a', 'T-50', { mainStart: 0 });
  const sub = path.join(d, 'sess-T-50-a', 'subagents');
  jsonl(path.join(sub, 'agent-a3.jsonl'), [{ type: 'user', timestamp: at(9), isSidechain: true }, asst(10, 'a3-1', usage(10, 20, 30), 'claude-sonnet-5-5', { isSidechain: true })]);
  fs.writeFileSync(path.join(sub, 'agent-a3.meta.json'), JSON.stringify({ description: 'T-50 S2 第二片' }));
  const runDir = path.join(home, 'cc-client', 'spec', 'runs', 'r-t50');
  fs.mkdirSync(runDir, { recursive: true });
  const outcome = { at: '2026-11-30T00:00:00.000Z', gaps: 4, regressions: 1, dev: { calls: 1, cacheWrite: 0, cacheRead: 0, output: 0, total: 1, activeMs: 0, wallMs: 0 } };
  const rf = path.join(runDir, 'run.json');
  fs.writeFileSync(rf, JSON.stringify({ id: 'r-t50', createdAt: '2026-12-01', status: 'done', input: { ticketId: 'T-50', project }, steps: {}, outcome, foo: { keep: [1, 2] } }));
  const rep = path.join(project, 'docs', 'specs', 'T-50_報告.html');
  fs.writeFileSync(rep, `<html><body>${MARK_START}${MARK_END}</body></html>`);
  // usage-cli 只寫 devcost.json（不整份改寫 run.json，免得蓋掉引擎同時的更新）；讀的時候兩份疊起來（同 store.loadRun）
  const rawRun = fs.readFileSync(rf, 'utf8');
  const cf = path.join(runDir, 'devcost.json');
  const read = () => ({ ...JSON.parse(fs.readFileSync(rf, 'utf8')), ...JSON.parse(fs.readFileSync(cf, 'utf8')) });
  const noAt = (c) => { const { at: _a, ...rest } = c; return rest; };

  const r1 = cli(['--id', 'T-50', '--report', rep, '--regressions', '1']);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(fs.readFileSync(rf, 'utf8'), rawRun, 'run.json 不被 CLI 改寫');
  const a = read();
  assert.ok(a.devCost, '寫入 run.devCost');
  assert.deepEqual(a.devCost.slices.map((s) => s.id), ['S1', 'S2']);
  assert.equal(a.devCost.rounds, 1);
  assert.equal(a.devCost.complete, true);
  assert.ok(a.devCost.finish.calls > 0 && a.devCost.main.calls > 0);
  assert.deepEqual(a.foo, { keep: [1, 2] }, '未知頂層鍵保留');
  const calls1 = collectRun(findRun('T-50', dirs(rep)));
  for (const k of ['at', 'gaps', 'regressions', 'dev']) assert.ok(k in a.outcome, `outcome 有 ${k}`);
  assert.equal(a.outcome.regressions, 1);
  assert.equal(a.outcome.dev.calls, calls1.total.calls, 'outcome.dev 仍照 applyOutcome 回填（只算最後一輪）');
  assert.match(r1.stdout, new RegExp(`主對話 ${calls1.main.calls} 次呼叫`));

  const r2 = cli(['--id', 'T-50', '--report', rep, '--regressions', '1']);
  assert.equal(r2.status, 0, r2.stderr);
  const b = read();
  assert.deepStrictEqual(noAt(b.devCost), noAt(a.devCost), '覆寫不累加：拿掉 at 後兩次相同');
  assert.ok(!Number.isNaN(Date.parse(b.devCost.at)) && new Date(b.devCost.at).toISOString() === b.devCost.at, 'at 是 ISO 8601');
  assert.ok(Date.parse(b.devCost.at) >= Date.parse(a.devCost.at), '第二次的 at 不早於第一次');
  assert.deepEqual(b.foo, { keep: [1, 2] });

  // 邊界：新增第二輪後再跑 → rounds=2；報告 cc-usage 區塊仍只算最後一輪
  makeRun(d, 'sess-T-50-b', 'T-50', { mainStart: 300 });
  const r3 = cli(['--id', 'T-50', '--report', rep]);
  assert.equal(r3.status, 0, r3.stderr);
  const c = read();
  assert.equal(c.devCost.rounds, 2);
  assert.deepEqual(c.devCost.sessions, ['sess-T-50-a', 'sess-T-50-b']);
  assert.match(r3.stdout, /主對話 2 次呼叫/, '報告只算最後一輪（主對話 2 次，不是兩輪相加）');

  // usage-cli 寫 devCost 時不呼叫 mergeDevCost（原始碼斷言）
  assert.ok(!/mergeDevCost/.test(fs.readFileSync(CLI, 'utf8').replace(/\/\/.*$/gm, '')));
});

test('AC3.5 檢查點：找不到對話 → 結束碼 1、不寫 devCost；找不到 spec run → 結束碼 0、不寫 devCost', () => {
  const runDir = path.join(home, 'cc-client', 'spec', 'runs', 'r-t51x');
  fs.mkdirSync(runDir, { recursive: true });
  const rf = path.join(runDir, 'run.json');
  const body = JSON.stringify({ id: 'r-t51x', createdAt: '2026-12-01', status: 'done', input: { ticketId: 'T-51X', project }, steps: {} });
  fs.writeFileSync(rf, body);
  const rep = path.join(project, 'docs', 'specs', 'T-51X_報告.html');
  fs.writeFileSync(rep, `<html><body>${MARK_START}${MARK_END}</body></html>`);
  const r = cli(['--id', 'T-51X', '--report', rep]);
  assert.equal(r.status, 1);
  assert.equal(fs.readFileSync(rf, 'utf8'), body, '找不到對話：run 不動');
  assert.ok(!fs.readFileSync(rep, 'utf8').includes('統計至'), '不寫報告');
  // 有對話、沒有 spec run
  makeRun(path.join(projects, 'C--proj'), 'sess-T-51', 'T-51');
  const rep2 = path.join(project, 'docs', 'specs', 'T-51_報告.html');
  fs.writeFileSync(rep2, `<html><body>${MARK_START}${MARK_END}</body></html>`);
  const before = fs.readdirSync(path.join(home, 'cc-client', 'spec', 'runs')).sort();
  const r2 = cli(['--id', 'T-51', '--report', rep2]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /沒有找到 T-51 的需求規格執行紀錄/);
  assert.deepEqual(fs.readdirSync(path.join(home, 'cc-client', 'spec', 'runs')).sort(), before);
  assert.equal(fs.readFileSync(rf, 'utf8'), body, '找不到 spec run：別的 run 不動、沒有 devCost');
  assert.ok(!fs.existsSync(path.join(runDir, 'devcost.json')), '也沒有寫 devcost.json');
});

test('AC3.4 usage-cli 檔頭註解記下收尾用量口徑', () => {
  const head = fs.readFileSync(CLI, 'utf8').split('\n').slice(0, 15).join('\n');
  assert.match(head, /收尾與驗收段不含執行 usage-cli 之後的收尾用量/);
});

// ---- T-039 S17：收尾把 verify.json 違反項寫進 dev-escapes.jsonl ----
const vio = (n, extra = {}) => ({ clause: `B${n}`, file: `src/f${n}.js`, line: n, what: `改了 ${n}`, why: `違反 ${n}`, confidence: 'high', ...extra });
const writeVerify = (id, violations) => {
  const dir = path.join(project, 'docs', 'specs', `${id}_evidence`, 'slices');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'verify.json'), JSON.stringify({ model: 'opus', checked: ['B1'], violations, notes: [] }));
};
const devEsc = () => path.join(home, 'cc-client', 'spec', 'dev-escapes.jsonl');
const escF = () => path.join(home, 'cc-client', 'spec', 'escapes.jsonl');
const readRows = () => (fs.existsSync(devEsc()) ? fs.readFileSync(devEsc(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const mkRep = (id) => { const f = path.join(project, 'docs', 'specs', `${id}_報告.html`); fs.writeFileSync(f, `<html><body>${MARK_START}${MARK_END}</body></html>`); return f; };

test('AC7.1 usage-cli 收尾把 verify.json 違反項寫進 dev-escapes.jsonl', () => {
  makeRun(path.join(projects, 'C--proj'), 'sess-T-70', 'T-70');
  const runDir = path.join(home, 'cc-client', 'spec', 'runs', 'r-t70');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ id: 'r-t70', createdAt: '2026-12-01', status: 'done', input: { ticketId: 'T-70', project }, steps: {} }));
  writeVerify('T-70', [vio(1), vio(2)]);
  const rep = mkRep('T-70');
  const escBefore = fs.existsSync(escF()) ? fs.readFileSync(escF(), 'utf8') : null;
  const before = readRows().length;
  const r = cli(['--id', 'T-70', '--report', rep]);
  assert.equal(r.status, 0, r.stderr);
  const rows = readRows().slice(before);
  assert.equal(rows.length, 2);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.run, 'r-t70');
    assert.equal(row.project, project);
    assert.equal(row.id, 'T-70');
    assert.ok(!Number.isNaN(Date.parse(row.at)));
    for (const k of ['clause', 'file', 'line', 'what', 'why', 'confidence']) assert.equal(row[k], vio(i + 1)[k], k);
  }
  assert.equal(fs.existsSync(escF()) ? fs.readFileSync(escF(), 'utf8') : null, escBefore, 'escapes.jsonl 不變');
});

test('AC7.1 檢查點：找不到對話 → 結束碼 1，dev-escapes 照寫；找不到 spec run → run＝<專案>:<編號>', () => {
  writeVerify('T-71X', [vio(3)]);
  const rep = mkRep('T-71X');
  const before = readRows().length;
  const r = cli(['--id', 'T-71X', '--report', rep]);
  assert.equal(r.status, 1);
  const rows = readRows().slice(before);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].run, `${project}:T-71X`);
  assert.equal(rows[0].id, 'T-71X');
});

test('AC7.1 報告在 worktree、spec run 屬於主專案：違反項記到主專案的 run', () => {
  const main = path.join(tmp, 'wtmain');
  fs.mkdirSync(main, { recursive: true });
  const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
  git(main, 'init', '-q');
  fs.writeFileSync(path.join(main, 'a.txt'), 'a\n');
  git(main, 'add', '.'); git(main, 'commit', '-qm', 'init');
  const wt = path.join(tmp, 'wtmain-wt');
  assert.equal(git(main, 'worktree', 'add', '-q', wt).status, 0);
  const mainReal = fs.realpathSync(main);
  makeRun(path.join(projects, 'C--wtmain'), 'sess-T-74', 'T-74', { cwd: mainReal });
  const runDir = path.join(home, 'cc-client', 'spec', 'runs', 'r-t74');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ id: 'r-t74', createdAt: '2026-12-01', status: 'done', input: { ticketId: 'T-74', project: mainReal }, steps: {} }));
  const specs = path.join(wt, 'docs', 'specs');
  fs.mkdirSync(path.join(specs, 'T-74_evidence', 'slices'), { recursive: true });
  fs.writeFileSync(path.join(specs, 'T-74_evidence', 'slices', 'verify.json'), JSON.stringify({ violations: [vio(1)] }));
  const rep = path.join(specs, 'T-74_報告.html');
  fs.writeFileSync(rep, `<html><body>${MARK_START}${MARK_END}</body></html>`);
  const before = readRows().length;
  const r = cli(['--id', 'T-74', '--report', rep]);
  assert.equal(r.status, 0, r.stderr);
  const rows = readRows().slice(before);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].run, 'r-t74', '找到主專案的 spec run');
  assert.equal(rows[0].project, mainReal);
});

test('AC7.1 檢查點：沒有 verify.json 或 violations 是空的 → 不寫、不報錯', () => {
  makeRun(path.join(projects, 'C--proj'), 'sess-T-72', 'T-72');
  const rep = mkRep('T-72');
  const before = readRows().length;
  const r = cli(['--id', 'T-72', '--report', rep]);
  assert.equal(r.status, 0, r.stderr);
  writeVerify('T-72', []);
  const r2 = cli(['--id', 'T-72', '--report', rep]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(readRows().length, before);
});

test('AC7.2 dev-escapes 重跑不重複寫入', async () => {
  makeRun(path.join(projects, 'C--proj'), 'sess-T-73', 'T-73');
  writeVerify('T-73', [vio(1), vio(2)]);
  const rep = mkRep('T-73');
  const base = readRows().length;
  assert.equal(cli(['--id', 'T-73', '--report', rep]).status, 0);
  assert.equal(readRows().length - base, 2);
  assert.equal(cli(['--id', 'T-73', '--report', rep]).status, 0);
  assert.equal(readRows().length - base, 2, '重跑不增加');
  writeVerify('T-73', [vio(1), vio(2), vio(3)]);
  assert.equal(cli(['--id', 'T-73', '--report', rep]).status, 0);
  assert.equal(readRows().length - base, 3, '新增一筆才多一行');

  // appendDevEscapes 直接呼叫：回傳實際寫入筆數；只換 why 視為同一筆
  const { createStore } = await import('../core/spec/store.js');
  const st = createStore(path.join(home, 'cc-client', 'spec'));
  const row = { run: 'R', project: 'P', id: 'T-1', ...vio(9) };
  assert.equal(st.appendDevEscapes([row, row]), 1, '同批內重複也只寫一筆');
  assert.equal(st.appendDevEscapes([{ ...row, why: '換說法' }]), 0);
  assert.equal(st.appendDevEscapes([{ ...row, line: 10 }]), 1);
  assert.ok(!Number.isNaN(Date.parse(readRows().at(-1).at)));
  // recentEscapes 不讀 dev-escapes
  assert.deepEqual(st.recentEscapes('P'), []);
});

test('AC7.2 dev-escapes 檔尾是沒換行的壞行（上次寫到一半）：新紀錄另起一行、仍可解析', async () => {
  const { createStore } = await import('../core/spec/store.js');
  const dir = path.join(tmp, 'store-broken-tail');
  const st = createStore(dir);
  const f = path.join(dir, 'dev-escapes.jsonl');
  fs.writeFileSync(f, '{broken');
  assert.equal(st.appendDevEscapes([{ run: 'R', project: 'P', id: 'T-1', ...vio(1) }]), 1);
  const good = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  assert.equal(good.length, 1, '新紀錄沒有接在壞行後面');
  assert.equal(st.appendDevEscapes([{ run: 'R', project: 'P', id: 'T-1', ...vio(2) }]), 1);
  assert.equal(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length, 3, '正常檔尾不多補空行');
});

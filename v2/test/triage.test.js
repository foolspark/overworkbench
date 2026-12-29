// T-031 盤點快照（v2/core/triage.js 的 buildSnapshot）：拋棄式 CC_HOME＋假專案目錄＋假 terms＋注入讀檔 spy，不碰真的 ~/.claude
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-triage-'));
process.env.CC_HOME = HOME;
const NOW = Date.parse('2026-12-18T10:00:00Z');
const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
const mkdir = (...p) => { const d = path.join(HOME, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const sid = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

const rec = (id, projectCwd, state = 'recent', extra = {}) => ({
  id, agent: 'claude', title: 't-' + id, preview: 'p-' + id, projectCwd, state, activeAt: NOW - 3600_000,
  apiTs: new Date(NOW - 600_000).toISOString(), compact: null, handoff: null, ...extra,
});

// 假 terms：bySession 回開著的終端（帶 live）；busy() 回最近有輸出的終端
const fakeTerms = (open = {}, busyIds = []) => ({
  bySession: (id) => (id && open[id]) || null,
  busy: () => Object.values(open).filter((t) => busyIds.includes(t.sessionId)),
});

const deadPid = () => { for (let p = 4_000_004; ; p += 4) { try { process.kill(p, 0); } catch (e) { if (e.code === 'ESRCH') return p; } } };

test('AC2.1 快照只收目標目錄 recent 對話並帶齊欄位（路徑正規化比對）', async () => {
  const { buildSnapshot, triageKey } = await import('../../features/handoff/lib/triage.js');
  const dir = mkdir('work', 'ProjA'), other = mkdir('work', 'ProjB');
  const a = sid(1), b = sid(2), arch = sid(3), o = sid(4);
  const weird = dir.replace(/\\/g, '/').toUpperCase() + '/'; // 大小寫與斜線都和 dir 不同
  const ho = { topic: '主題', next: '〔我〕確認（是／否）', step: { owner: 'me', ask: true }, issueIds: ['T-002'], done: '', todo: '' };
  const convs = [rec(a, dir), rec(b, weird, 'recent', { handoff: ho }), rec(arch, dir, 'archived'), rec(o, other)];
  const terms = fakeTerms({ [a]: { id: 'term1', sessionId: a, alive: true, live: { status: 'waiting', raw: 'waiting' } } }, [a]);
  const s = await buildSnapshot(dir, { convs, terms, now: NOW, claudeHome: mkdir('ch-empty') });
  assert.equal(s.dir, dir); assert.equal(s.key, triageKey(dir)); assert.equal(s.key, path.resolve(dir).toLowerCase());
  assert.equal(s.at, new Date(NOW).toISOString());
  assert.deepEqual(s.conversations.map((c) => c.id).sort(), [a, b].sort(), '只收同目錄 recent（含大小寫不同那筆）');
  for (const c of s.conversations) {
    for (const k of ['id', 'agent', 'title', 'preview', 'activeAt', 'canArchive', 'tabOpen', 'live', 'busy', 'cache', 'inSession', 'sessionStatus', 'handoff']) assert.ok(k in c, `缺欄位 ${k}`);
    assert.equal(typeof c.activeAt, 'string'); assert.ok(!Number.isNaN(Date.parse(c.activeAt)));
    assert.equal(c.canArchive, true); assert.equal(c.inSession, false); assert.equal(c.sessionStatus, null);
    assert.equal(c.cache.kind, 'live', 'cache 是 cacheState 的回傳');
  }
  const ca = s.conversations.find((c) => c.id === a), cb = s.conversations.find((c) => c.id === b);
  assert.equal(ca.tabOpen, true); assert.deepEqual(ca.live, { status: 'waiting' }); assert.equal(ca.busy, true);
  assert.equal(cb.tabOpen, false); assert.equal(cb.live, null); assert.equal(cb.busy, false);
  assert.deepEqual(cb.handoff, { topic: '主題', next: '〔我〕確認（是／否）', owner: 'me', ask: true, issueIds: ['T-002'] });
  assert.equal(ca.handoff, null);
  // convs 也可以是 ctx.convs 那種 async 函式；唯讀 agent 的 canArchive=false
  const s2 = await buildSnapshot(dir, { convs: async () => [rec(o, dir, 'recent', { agent: 'codex' })], terms: fakeTerms(), now: NOW, claudeHome: mkdir('ch-empty') });
  assert.equal(s2.conversations.length, 1); assert.equal(s2.conversations[0].canArchive, false);
  // 非 repo：git 部分回空形狀（R4）
  assert.deepEqual(s.git, { unpushed: 0, unpublished: false, commits: [], subjects: [], changes: [], changedCount: 0 });
});

test('AC2.2 快照只讀活著的 sessions/<pid>.json、從不開 .key、讀不到 sessionId 的檔不對應', async () => {
  const { buildSnapshot } = await import('../../features/handoff/lib/triage.js');
  const dir = mkdir('work', 'ProjS'), ch = mkdir('ch-sessions'), ses = mkdir('ch-sessions', 'sessions');
  const a = sid(5), b = sid(6), c = sid(7), dead = deadPid();
  fs.writeFileSync(path.join(ses, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: a, cwd: dir, startedAt: NOW, status: 'busy' }));
  fs.writeFileSync(path.join(ses, `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, cwd: dir, startedAt: NOW, status: 'idle' }));
  fs.writeFileSync(path.join(ses, `${process.pid}.abc.key`), 'SECRET');
  fs.writeFileSync(path.join(ses, `${dead}.json`), JSON.stringify({ pid: dead, sessionId: b, status: 'busy' }));
  const opened = [];
  const readFile = async (p) => { opened.push(path.resolve(p)); return fsp.readFile(p, 'utf8'); };
  const convs = [rec(a, dir), rec(b, dir), rec(c, dir)];
  const s = await buildSnapshot(dir, { convs, terms: fakeTerms(), now: NOW, claudeHome: ch, readFile });
  assert.deepEqual(opened.sort(), [path.join(ses, `${process.pid}.json`), path.join(ses, `${process.ppid}.json`)].map((p) => path.resolve(p)).sort());
  assert.ok(!opened.some((p) => p.endsWith('.key')), '從不開 .key');
  const by = Object.fromEntries(s.conversations.map((x) => [x.id, x]));
  assert.equal(by[a].inSession, true); assert.equal(by[a].sessionStatus, 'busy');
  for (const id of [b, c]) { assert.equal(by[id].inSession, false); assert.equal(by[id].sessionStatus, null); }
});

const ISSUES = [
  '# 待辦',
  '- [ ] T-001 〔Claude〕〔執行〕做 A｜優先：高｜下一步：寫測試',
  '- [~] T-003 〔我〕〔決策〕做 B｜優先：中｜下一步：決定',
  '- [?] T-004 〔外部：廠商〕〔回報〕等回覆｜優先：低｜下一步：追｜等待：T-002、CC-5',
  '- [x] T-005 〔Claude〕〔執行〕做完了｜結論：好',
  '',
].join('\n');

test('AC3.1 快照待辦含 OPEN 欄位與 ID_RE 拆出的等待鏈、已結案只給 id 狀態、不改 readDir 快取', async () => {
  const { buildSnapshot } = await import('../../features/handoff/lib/triage.js');
  const issues = await import('../core/issues.js');
  const dir = mkdir('work', 'ProjI');
  fs.writeFileSync(path.join(dir, 'ISSUES.md'), ISSUES);
  fs.writeFileSync(path.join(dir, 'ISSUES-archive.md'), '- [x] T-000 〔我〕舊的｜結論：結案\n');
  const before = structuredClone(await issues.readDir(dir));
  const s = await buildSnapshot(dir, { convs: [], terms: fakeTerms(), now: NOW, claudeHome: mkdir('ch-empty') });
  const after = await issues.readDir(dir);
  assert.deepEqual(after, before, 'readDir 快取本體沒被改');
  assert.deepEqual(s.issues.open.map((x) => x.id), ['T-001', 'T-003', 'T-004']);
  for (const it of s.issues.open) assert.deepEqual(Object.keys(it).sort(), ['asks', 'doneWhen', 'id', 'kind', 'next', 'owner', 'priority', 'status', 'title', 'verify', 'waits']);
  const w = s.issues.open.find((x) => x.id === 'T-004');
  assert.equal(w.status, 'wait'); assert.deepEqual(w.waits, ['T-002', 'CC-5']);
  assert.deepEqual(s.issues.open.find((x) => x.id === 'T-001'), { id: 'T-001', status: 'todo', owner: 'claude', priority: '高', next: '寫測試', waits: [], title: '做 A', kind: '執行', doneWhen: '', asks: [], verify: false });
  assert.deepEqual(s.issues.closed.map((x) => x.id).sort(), ['T-000', 'T-005']);
  for (const it of s.issues.closed) assert.deepEqual(Object.keys(it).sort(), ['id', 'status']);
});

// ===== T-032 S2：驗收候選 verify、11 欄位、asks 挑法 =====
const ASK = (...qs) => ['  - 待確認：', ...qs.map((q, i) => `    ${i + 1}. ${q}`)];
const OPT = '（A 是／B 否）';
const writeIssues = (name, lines) => { const d = mkdir('work', name); fs.writeFileSync(path.join(d, 'ISSUES.md'), lines.join('\n') + '\n'); return d; };
const BASE = [
  '- [ ] T-101 〔Claude〕〔驗證〕驗 A｜優先：高｜下一步：做',
  '- [ ] T-102 〔Claude〕〔執行〕做 B｜優先：中｜下一步：回覆', ...ASK('問題一' + OPT),
  '- [?] T-103 〔我〕〔執行〕做 C｜優先：中｜下一步：等跑完 Unity 實測',
  '- [?] T-104 〔我〕〔決策〕做 D｜優先：中｜下一步：回覆下方 2 個待確認', ...ASK('問題一' + OPT + ' → A', '問題二' + OPT + ' → B'),
  '- [ ] T-105 〔Claude〕〔執行〕做 E｜優先：低｜下一步：寫',
];

test('AC4.1 snapIssues 依 D6 標出驗收候選', async () => {
  const { snapIssues } = await import('../../features/handoff/lib/triage.js');
  const s = await snapIssues(writeIssues('V41', BASE));
  assert.deepEqual(s.open.map((x) => [x.id, x.verify]), [['T-101', true], ['T-102', true], ['T-103', true], ['T-104', false], ['T-105', false]]);
  for (const it of s.open) assert.equal(typeof it.verify, 'boolean');
});

test('AC4.2 已結案、已回覆、非 wait 的關鍵字都不算候選', async () => {
  const { snapIssues } = await import('../../features/handoff/lib/triage.js');
  const s = await snapIssues(writeIssues('V42', [
    '- [x] T-111 〔Claude〕〔驗證〕已驗｜結論：好',
    '- [ ] T-112 〔Claude〕〔執行〕做 G｜下一步：寫', ...ASK('問題一' + OPT + ' → A', '問題二' + OPT + ' 預設：B｜已自動套用'),
    '- [~] T-113 〔Claude〕〔執行〕做 H｜下一步：實測',
    '- [?] T-114 〔外部：廠商〕〔回報〕做 I｜下一步：等外部回填',
  ]));
  assert.deepEqual(s.closed, [{ id: 'T-111', status: 'done' }]);
  assert.ok(!('verify' in s.closed[0]));
  assert.deepEqual(s.open.map((x) => [x.id, x.verify]), [['T-112', false], ['T-113', false], ['T-114', false]]);
});

test('AC5.1 未結案待辦快照與 prompt 固定 11 個欄位、缺值填空字串', async () => {
  const { snapIssues, buildTriagePrompt } = await import('../../features/handoff/lib/triage.js');
  const s = await snapIssues(writeIssues('V51', [...BASE, '- [x] T-106 〔Claude〕〔執行〕完成｜結論：好']));
  const KEYS = ['asks', 'doneWhen', 'id', 'kind', 'next', 'owner', 'priority', 'status', 'title', 'verify', 'waits'];
  for (const it of s.open) assert.deepEqual(Object.keys(it).sort(), KEYS);
  const e = s.open.find((x) => x.id === 'T-105');
  assert.equal(e.doneWhen, ''); assert.deepEqual(e.asks, []);
  for (const c of s.closed) assert.deepEqual(Object.keys(c).sort(), ['id', 'status']);
  const { prompt } = buildTriagePrompt({ issues: s, conversations: [], git: {} }, []);
  const rows = prompt.split('\n').filter((l) => l.startsWith('- {')).map((l) => JSON.parse(l.slice(2)));
  assert.equal(rows.length, 5);
  for (const r of rows) assert.deepEqual(Object.keys(r).sort(), KEYS);
  assert.equal(rows.find((r) => r.id === 'T-105').doneWhen, '');
});

test('AC5.2 asks 未回覆優先、最多 3 題、每題 120 字截斷', async () => {
  const { snapIssues } = await import('../../features/handoff/lib/triage.js');
  const long = '長'.repeat(200);
  const s = await snapIssues(writeIssues('V52', [
    '- [ ] T-121 〔Claude〕〔執行〕P｜下一步：x', ...ASK('已答一' + OPT + ' → A', '已答二' + OPT + ' → A', '未答一' + OPT, long + OPT, '未答三' + OPT),
    '- [ ] T-122 〔Claude〕〔執行〕Q｜下一步：x', ...ASK('Q 已答一' + OPT + ' → A', 'Q 已答二' + OPT + ' → B', 'Q 未答' + OPT, 'Q 已答三' + OPT + ' → A'),
  ]));
  const p = s.open.find((x) => x.id === 'T-121'), q = s.open.find((x) => x.id === 'T-122');
  assert.deepEqual(p.asks, ['未答一', '長'.repeat(120) + '…', '未答三']);
  assert.equal(p.asks[1].length, 121);
  assert.deepEqual(q.asks, ['Q 未答', 'Q 已答一', 'Q 已答二']);
  for (const a of [...p.asks, ...q.asks]) assert.equal(typeof a, 'string');
});

test('AC3.2 沒有 ISSUES.md 時待辦回空、等待鏈沒有編號時 waits 為空陣列', async () => {
  const { buildSnapshot } = await import('../../features/handoff/lib/triage.js');
  const empty = mkdir('work', 'ProjEmpty');
  const s1 = await buildSnapshot(empty, { convs: [], terms: fakeTerms(), now: NOW, claudeHome: mkdir('ch-empty') });
  assert.deepEqual(s1.issues, { open: [], closed: [] });
  const one = mkdir('work', 'ProjOne');
  fs.writeFileSync(path.join(one, 'ISSUES.md'), '- [?] T-009 〔我〕等人｜等待：使用者回覆\n');
  const s2 = await buildSnapshot(one, { convs: [], terms: fakeTerms(), now: NOW, claudeHome: mkdir('ch-empty') });
  assert.equal(s2.issues.open.length, 1); assert.deepEqual(s2.issues.open[0].waits, []);
  assert.deepEqual(s2.issues.closed, []);
});

test('S3 建議：buildSnapshot 的 git 部分直接取 unpushed／recentSubjects／gitInfo（無遠端 repo）', async () => {
  const { buildSnapshot } = await import('../../features/handoff/lib/triage.js');
  const w = mkdir('work', 'ProjGit');
  g(w, 'init', '-q');
  for (const m of ['c1', 'c2']) { fs.writeFileSync(path.join(w, 'a.txt'), m); g(w, 'add', '.'); g(w, 'commit', '-qm', m); }
  fs.writeFileSync(path.join(w, 'new.txt'), 'x');
  const s = await buildSnapshot(w, { convs: [], terms: fakeTerms(), now: NOW, claudeHome: mkdir('ch-empty') });
  assert.deepEqual(s.git, { unpushed: 0, unpublished: false, commits: [], subjects: ['c2', 'c1'], changes: ['new.txt'], changedCount: 1 });
});

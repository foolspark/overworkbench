// node --test v2/test/spec-version.test.js — T-010 R2：基準 commit 的版號表、lint 檢查 AC／基準線／影響地圖裡寫死的版號。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { versionTable, gitInfo } from '../core/spec/git.js';
import { lintSpec } from '../core/spec/flow/render.js';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-ver-')); });
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const write = (dir, rel, obj) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), JSON.stringify(obj, null, 2)); };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
const repo = (name, files) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  for (const [rel, obj] of Object.entries(files)) write(dir, rel, obj);
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
};
const ITEM = '寫死的版號符合基準 commit';
const APP = 'v2/plugins/x/plugin.json', CL = 'v2/plugins/x/claude/.claude-plugin/plugin.json';

test('AC2.1 versionTable 讀出基準 commit 的版號表', async () => {
  const dir = repo('vt', { 'package.json': { name: 'root', version: '1.2.3' }, [APP]: { name: '範例', version: '1.0.2' }, [CL]: { name: 'cc-x', version: '1.0.7' }, 'src/a.json': { version: '9.9.9' } });
  const head = (await gitInfo(dir)).head;
  const t = (await versionTable(dir, head));
  assert.deepEqual([...t].sort((a, b) => a.file.localeCompare(b.file)), [
    { file: 'package.json', version: '1.2.3' },
    { file: CL, version: '1.0.7', name: 'cc-x' },
    { file: APP, version: '1.0.2' },
  ].sort((a, b) => a.file.localeCompare(b.file)));
  // 讀的是 commit 裡的內容，不是工作目錄
  write(dir, 'package.json', { version: '5.0.0' });
  assert.equal((await versionTable(dir, head)).find((x) => x.file === 'package.json').version, '1.2.3');
  // 非 git 目錄、head 不存在：回 []，不丟錯
  const plain = path.join(tmp, 'plain'); fs.mkdirSync(plain, { recursive: true });
  assert.deepEqual((await versionTable(plain, 'abc1234')), []);
  assert.deepEqual((await versionTable(dir, 'deadbee')), []);
});

// 最小可過 lint 的 spec：測試只在要檢查的地方塞文字
const spec = ({ then = '可以', contact = '', where = 'src/a.js', base = '舊行為不變' } = {}) => ({
  requirements: [{ id: 'R1', text: 'x' }],
  acceptance: [{ id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then, test: 't' }, { id: 'AC1.2', req: 'R1', kind: '邊界', given: 'g', when: 'w', then: 'x', test: 't' }],
  outOfScope: [{ text: 'x', why: 'y' }], baseline: [{ id: 'B1', text: base, where: 'src/a.js', verify: 'v' }],
  impactMap: [{ req: 'R1', where, contact, risk: '低', evidence: 'e' }],
  slices: [{ id: 'S1', title: 's', acs: ['AC1.1', 'AC1.2'], blockedBy: [] }], assumptions: [],
});
const item = (l) => l.find((x) => x.item === ITEM);

test('AC2.2 寫死的舊版號判失敗', () => {
  const versions = [{ file: CL, version: '1.0.6', name: 'cc-x' }];
  const a = item(lintSpec(spec({ then: 'cc-x 版號不是 1.0.5' }), { versions }));
  assert.equal(a.ok, false);
  assert.match(a.note, /AC1\.1/); assert.match(a.note, /1\.0\.5/); assert.match(a.note, /1\.0\.6/);
  const b = item(lintSpec(spec({ where: CL, contact: '從 1.0.5 升版' }), { versions }));
  assert.equal(b.ok, false);
  assert.match(b.note, /影響地圖第 1 列（R1）/); assert.match(b.note, /1\.0\.5/); assert.match(b.note, /1\.0\.6/);
  const c = item(lintSpec(spec({ base: `${CL} 維持 1.0.5` }), { versions }));
  assert.equal(c.ok, false); assert.match(c.note, /B1/);
});

test('AC2.3 升版目標、子字串、同一行多檔的判定', () => {
  const versions = [{ file: 'package.json', version: '1.2.3' }, { file: APP, version: '1.0.2' }, { file: CL, version: '1.0.7', name: 'cc-x' }];
  const judge = (then) => { const x = item(lintSpec(spec({ then }), { versions })); return [x.ok, x.warn]; };
  assert.deepEqual(judge(`${CL} 從 1.0.7 升到 1.0.8`), [true, false], '(a) 升版目標');
  assert.deepEqual(judge('只寫 v2/plugins/x/package.json 1.0.0'), [true, false], '(b) root 的 package.json 不當子字串');
  assert.deepEqual(judge(`${APP} 1.0.2、${CL} 1.0.7`), [true, false], '(c) 每個版號都等於其中一檔');
  assert.deepEqual(judge(`${APP} 和 ${CL} 都是 1.0.1`), [true, true], '(d) 比兩檔都舊');
  assert.deepEqual(judge(`${APP} 和 ${CL} 升到 1.0.8`), [true, false], '(e) 比全部都新');
  assert.deepEqual(judge(`${APP} 和 ${CL} 寫 1.0.5`), [true, true], '(f) 介於兩檔之間');
});

test('AC2.4 沒有版號表時不加這一項', () => {
  const s = spec({ then: `${CL} 版號不是 1.0.5` });
  const base = lintSpec(s, {});
  for (const opts of [{}, { versions: [] }, { versions: undefined }]) {
    const l = lintSpec(s, opts);
    assert.ok(!item(l), JSON.stringify(opts));
    assert.deepEqual(l, base);
  }
  assert.deepEqual(base.map((x) => x.item), ['編號格式正確、不重複', '每條需求都有驗收條件', '每條驗收條件都對得到需求', '每條驗收條件都被切片涵蓋', '切片引用的 AC 與擋住關係都存在、沒有循環', '每條需求都有正向和邊界（或失敗）案例', '「不做什麼」每條都有理由', '有接觸舊行為的地方就有基準線', '會擋住進度的問題都有答案', '沒有低信心的假設']);
});

test('AC2.7 name 別名只認 Claude 端且有邊界、版號擷取規則', () => {
  const versions = [{ file: APP, version: '1.0.2' }, { file: CL, version: '1.0.7', name: 'cc-x' }];
  const judge = (then) => { const x = item(lintSpec(spec({ then }), { versions })); return [x.ok, x.warn]; };
  assert.deepEqual(judge('範例 插件 1.0.0'), [true, false], '(a) App 端 name 不當別名');
  assert.deepEqual(judge('cc-xy 1.0.0'), [true, false], '(b) cc-x 不是 cc-xy 的子字串');
  assert.deepEqual(judge('cc-x 需要 Node 18.0.0 以上，參考 v1.1'), [true, false], '(c) 18.0.0 比 1.0.7 新、v1.1 不算');
  assert.deepEqual(judge('cc-x 是 1.0.6'), [false, false], '對照：cc-x 別名有效');
});

// ── 引擎：掃描 HEAD 和寫檔 HEAD 不同 ─────────────────────────────
test('AC2.6 掃描與寫檔 HEAD 不同只警告', async () => {
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  for (const k of ['FAKE_FAIL', 'FAKE_GAPS', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_ADJ_GAPS', 'FAKE_GAPS_EVERY', 'FAKE_ARGS_LOG', 'FAKE_PROMPT_LOG']) delete process.env[k];
  const store = createStore(path.join(tmp, 'data'));
  const engine = createEngine({ store, runClaude });
  const settle = async (id) => { for (;;) { const r = store.loadRun(id); if (r && r.status !== 'running' && !engine.active.has(id)) return r; await new Promise((s) => setTimeout(s, 20)); } };
  const go = async (dir, moveHead) => {
    const run = engine.start({ raw: 'x', source: {}, project: dir, ticketId: 'T-1', mode: 'gate', model: 'haiku', owner: '' });
    const w = await settle(run.id);
    assert.equal(w.waiting.step, 'ask');
    if (moveHead) { write(dir, CL, { name: 'cc-x', version: '1.0.6' }); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'bump'); }
    engine.answer(run.id, { answers: { Q1: { choice: 'A' }, Q2: { choice: 'B' } } });
    const p = await settle(run.id);
    assert.deepEqual(p.waiting, { kind: 'continue', step: 'plan' });
    engine.cont(run.id, {});
    return settle(run.id);
  };
  const dir = repo('heads', { 'src/a.json': { a: 1 } });
  const scanHead = (await gitInfo(dir)).head;
  const r = await go(dir, true);
  assert.equal(r.status, 'done', r.error);
  const writeHead = (await gitInfo(dir)).head;
  assert.notEqual(scanHead, writeHead);
  assert.equal(r.git.head, scanHead);
  const w = r.steps.spec.lint.filter((x) => x.warn && x.ok && x.note.includes(scanHead) && x.note.includes(writeHead));
  assert.equal(w.length, 1, JSON.stringify(r.steps.spec.lint));
  assert.ok(item(r.steps.spec.lint), '版號表取自寫檔 HEAD（掃描 HEAD 沒有 plugin.json，表會是空的）');
  assert.match(fs.readFileSync(r.result.file, 'utf8'), new RegExp(`基準 commit：\`${writeHead}\``));
  // 兩個 HEAD 相同時沒有這一項
  const same = await go(repo('heads2', { 'src/a.json': { a: 1 } }), false);
  assert.equal(same.status, 'done', same.error);
  assert.ok(!same.steps.spec.lint.some((x) => x.note.includes(same.git.head) && x.warn), JSON.stringify(same.steps.spec.lint));
});

// ── S5：版號表注入提示詞、版號不符觸發修訂（T-016：改在第 5 步的審查迴圈觸發，同 AC3.5）──
test('AC3.5 版號不符在第 1 輪審查前先修（CC-107）', async () => {
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '10';
  for (const k of ['FAKE_FAIL', 'FAKE_GAPS', 'FAKE_EASY', 'FAKE_ADJ_NONE', 'FAKE_ADJ_GAPS', 'FAKE_GAPS_EVERY', 'FAKE_ARGS_LOG', 'FAKE_FIX5']) delete process.env[k];
  const promptLog = path.join(tmp, 'prompt-ac35.log');
  process.env.FAKE_PROMPT_LOG = promptLog;
  process.env.FAKE_STALE_VER = '1';
  try {
    const dir = repo('stale', { [CL]: { name: 'cc-x', version: '1.0.6' } });
    const store = createStore(path.join(tmp, 'data-ac35'));
    const engine = createEngine({ store, runClaude });
    const settle = async (id) => { for (;;) { const r = store.loadRun(id); if (r && r.status !== 'running' && !engine.active.has(id)) return r; await new Promise((s) => setTimeout(s, 20)); } };
    const run = engine.start({ raw: 'x', source: {}, project: dir, ticketId: 'T-1', mode: 'gate', model: 'haiku', owner: '' });
    const w = await settle(run.id);
    assert.equal(w.waiting.step, 'ask');
    engine.answer(run.id, { answers: { Q1: { choice: 'A' }, Q2: { choice: 'B' } } });
    await settle(run.id);
    engine.cont(run.id, {});
    const r = await settle(run.id);
    assert.equal(r.status, 'done', r.error);
    // 細分寫死 1.0.5 → 程式檢查沒過 → 第 1 輪審查前「［步驟 5／檢查修補］」改成 1.0.6 → 第 1 輪就通過（CC-107）
    const prompts = fs.readFileSync(promptLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const lp = prompts.find((x) => x.step === '5' && x.name === '檢查修補');
    assert.ok(lp && lp.prompt.includes('寫死的版號符合基準 commit'), '觸發［步驟 5／檢查修補］並帶版號不符項');
    const r0 = item(r.steps.spec.rounds[0].lint);
    assert.ok(r0 && r0.ok === true, '第 1 輪送審前版號已修好');
    assert.equal(r.steps.spec.rounds.length, 1);
    const fin = item(r.steps.spec.lint);
    assert.ok(fin && fin.ok === true, JSON.stringify(fin));
    const md = fs.readFileSync(r.result.file, 'utf8');
    assert.match(md, /- ✅ （程式檢查）寫死的版號符合基準 commit/);
    assert.ok(md.includes('是 1.0.6') && !md.includes('是 1.0.5'), '定稿檔用新版號');
    for (const name of ['細分', '檢查修補', '自我審查']) {
      const p = prompts.find((x) => x.step === '5' && x.name === name)?.prompt || '';
      assert.ok(p.includes(CL) && p.includes('1.0.6') && p.includes('基準 commit 版號表'), `步驟 5／${name} 的提示詞有版號表`);
    }
  } finally { delete process.env.FAKE_STALE_VER; delete process.env.FAKE_PROMPT_LOG; }
});

test('CC-141 CI 有 version-guard 時根目錄 package.json 標 releaseOnly，AC 寫升它的版號就擋', async () => {
  const files = { 'package.json': { name: 'root', version: '0.19.0' }, [CL]: { name: 'cc-x', version: '1.0.7' } };
  const plain = repo('rel-no', files);
  assert.ok(!(await versionTable(plain, (await gitInfo(plain)).head)).some((v) => v.releaseOnly), '沒有 version-guard 不標');
  const dir = path.join(tmp, 'rel-yes');
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'jobs:\n  version-guard:\n    runs-on: x\n');
  repo('rel-yes', files);
  const versions = await versionTable(dir, (await gitInfo(dir)).head);
  assert.deepEqual(versions.filter((v) => v.releaseOnly).map((v) => v.file), ['package.json']);

  const REL = '沒有要功能 PR 升版號的 AC';
  const judge = (then) => lintSpec(spec({ then }), { versions }).find((x) => x.item === REL);
  const bad = judge('package.json、package-lock.json 三處 version 都是 0.20.0');
  assert.equal(bad.ok, false);
  assert.match(bad.note, /AC1\.1：package\.json 寫到 0\.20\.0（基準 commit 是 0\.19\.0）.*release PR/);
  assert.equal(judge('package.json 的 version 仍是 0.19.0').ok, true, '驗版號不變');
  assert.equal(judge(`package.json 不動、${CL} 升到 1.0.8`).ok, true, '同一筆的其他版號檔升版不算');
  assert.ok(!lintSpec(spec({ then: 'package.json 是 0.20.0' }), { versions: [{ file: 'package.json', version: '0.19.0' }] }).some((x) => x.item === REL), '沒有 releaseOnly 不加這一項');
});

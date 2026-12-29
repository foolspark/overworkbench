// T-009 S4：spec-report-guard.cjs（cc-handoff 的第二支 Stop hook）——spec 開發分頁沒更新 docs/specs/<id>_報告.html 時擋一次。
// 仿照 plugins.test.js 的 runGuard：假 transcript＋execFileSync。env 一律先 delete CC_WB_SPEC_DEV（在 spec 開發分頁裡跑測試時行程本身就帶），
// 只有需要的案例才設回去。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { positiveCases, negativeCases, loadPrompt } from './devmark-cases.js';
import { FEATURES_ROOT, MARKETPLACE_ROOT } from '../core/plugin-roots.js';

const PLUG = path.join(FEATURES_ROOT, 'handoff'); // plugin.json、CHANGELOG
const PLUGC = path.join(MARKETPLACE_ROOT, 'handoff'); // claude/
const SCRIPT = path.join(PLUGC, 'claude', 'scripts', 'spec-report-guard.cjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-reportguard-'));
const REPORT = 'docs/specs/T-9_報告.html';
const TAIL = '\n結尾也要附 📌 接續。';
const WITH_MARK = '完成\n\n📌 接續\n- 目前狀態：x';
const HTML_KEYS = ['報告不要手寫 html', '_evidence/slices/S<n>.json', 'final.json', 'report-cli.js docs/specs/', '修好 JSON 再跑', '詳細規格在 spec 檔的開發指示'];

const user = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const tool = (name, input) => ({ type: 'tool_use', id: 'tu' + Math.random().toString(36).slice(2), name, input });
const asst = (...blocks) => ({ type: 'assistant', message: { role: 'assistant', content: blocks } });
const result = () => user([{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }]);
const autoPrompt = (id = 'T-9') => loadPrompt('autoDevPrompt', () => 'docs/specs/T-9_x.md')({ input: { ticketId: id, project: 'C:/p' }, result: { file: 'C:/p/x.md' } });
const devPromptText = (id = 'T-9') => loadPrompt('devPrompt', () => 'docs/specs/T-9_x.md')({ input: { ticketId: id, project: 'C:/p' }, result: { file: 'C:/p/x.md' } });

let n = 0;
// entries：transcript 各行；spec：CC_WB_SPEC_DEV 的值（undefined＝不設）；raw：直接當 stdin
function run({ entries = [], spec, active = false, raw, cwd = TMP, noFile = false, lam } = {}) {
  const tp = path.join(TMP, `t${++n}.jsonl`);
  if (!noFile) fs.writeFileSync(tp, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const env = { ...process.env };
  delete env.CC_WB_SPEC_DEV;
  if (spec !== undefined) env.CC_WB_SPEC_DEV = spec;
  const input = raw ?? JSON.stringify({ transcript_path: tp, session_id: 's1', cwd, stop_hook_active: active, hook_event_name: 'Stop', ...(lam === undefined ? {} : { last_assistant_message: lam }) });
  const r = spawnSync(process.execPath, [SCRIPT], { input, env, encoding: 'utf8' });
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}
// 一輪：真實使用者訊息＋助理的工具呼叫（每個後面接 tool_result）
const turn = (...uses) => [user('繼續'), ...uses.flatMap((u) => [asst(u), result()]), asst({ type: 'text', text: '好了。' })];

test('AC1.8 全自動分頁動手卻沒寫報告時擋一次', () => {
  const r = run({ spec: 'auto:T-9', entries: turn(tool('Edit', { file_path: 'C:\\p\\src\\a.js', old_string: 'a', new_string: 'b' })) });
  assert.equal(r.status, 0);
  assert.equal(r.out?.decision, 'block');
  assert.ok(r.out.reason.includes(REPORT), r.out.reason);
  assert.ok(r.out.reason.includes('跟 spec 無關'), '允許說明這一輪跟 spec 無關');
});

test('AC1.9 全自動分頁用 Write/Edit/MultiEdit 寫報告（含 worktree 路徑）就放行', () => {
  const paths = ['C:\\Users\\x\\proj-wt\\T-9\\docs\\specs\\T-9_報告.html', '/home/x/worktrees/t-9/docs/specs/T-9_報告.html', REPORT];
  const other = tool('Edit', { file_path: 'C:\\p\\src\\a.js', old_string: 'a', new_string: 'b' });
  for (const p of paths) {
    for (const t of [tool('Write', { file_path: p, content: '<html>' }), tool('Edit', { file_path: p, old_string: 'a', new_string: 'b' }), tool('MultiEdit', { file_path: p, edits: [] })]) {
      const r = run({ spec: 'auto:T-9', entries: turn(other, t) });
      assert.equal(r.out, null, `${t.name} ${p}`);
      assert.equal(r.status, 0);
    }
  }
});

// CC-89：切片由子代理開發、更新報告並 commit，主對話的派工與驗收輪不該被擋（T-017 實測每輪都被誤擋，約多 16 次呼叫）
test('CC-89 全自動分頁派工、驗收、改 ISSUES.md 不擋', () => {
  const quiet = [
    ['派工', turn(tool('Agent', { description: 'S1', prompt: 'x' }), tool('Agent', { description: '骨架', prompt: 'y' }))],
    ['驗收', turn(tool('Bash', { command: 'git show --numstat abc1234' }), tool('PowerShell', { command: 'Get-Content docs/specs/T-9_evidence/S1-green.txt -Tail 12' }), tool('Grep', { pattern: 'S2' }), tool('Read', { file_path: 'docs/specs/T-9_x.md' }))],
    ['改 ISSUES.md', turn(tool('Edit', { file_path: 'C:\\p\\ISSUES.md', old_string: 'a', new_string: 'b' }), tool('SendMessage', { to: 'x', message: 'y' }))],
  ];
  for (const [name, entries] of quiet) assert.equal(run({ spec: 'auto:T-9', entries }).out, null, name);
});

test('CC-89 全自動分頁主對話自己 commit 沒帶報告就擋，指令帶到報告檔名放行', () => {
  const bare = run({ spec: 'auto:T-9', entries: turn(tool('Bash', { command: 'git commit -m "fix [T-9 AC1.1]"' })) });
  assert.equal(bare.out?.decision, 'block');
  for (const cmd of ['git add docs/specs/T-9_報告.html src/a.js && git commit -m x', 'node .shots/report-update.mjs docs/specs/T-9_報告.html upd.json']) {
    assert.equal(run({ spec: 'auto:T-9', entries: turn(tool('Edit', { file_path: 'src/a.js', old_string: 'a', new_string: 'b' }), tool('Bash', { command: cmd })) }).out, null, cmd);
  }
});

test('AC1.10 一般分頁 commit 後沒更新報告時擋一次（Bash 與 PowerShell）', () => {
  for (const t of [tool('Bash', { command: 'git add -A && git commit -m "feat: x [T-9 AC1.1]"' }), tool('PowerShell', { command: "git commit -m @'\nfeat: x\n'@" })]) {
    const r = run({ spec: 'dev:T-9', entries: turn(t) });
    assert.equal(r.out?.decision, 'block', t.name);
    assert.ok(r.out.reason.includes(REPORT), t.name);
    assert.ok(r.out.reason.includes('這次 commit 跟 spec 無關'), t.name);
  }
});

test('AC1.11 一般分頁沒 commit 或已更新報告就放行', () => {
  const noCommit = run({ spec: 'dev:T-9', entries: turn(tool('Edit', { file_path: 'src/a.js', old_string: 'a', new_string: 'b' }), tool('Bash', { command: 'npm test' }), tool('Bash', { command: 'git status --porcelain' })) });
  assert.equal(noCommit.out, null, '有動手但沒 commit');
  const updated = run({ spec: 'dev:T-9', entries: turn(tool('Edit', { file_path: 'C:\\p\\docs\\specs\\T-9_報告.html', old_string: 'a', new_string: 'b' }), tool('Bash', { command: 'git commit -am x' })) });
  assert.equal(updated.out, null, 'commit 也更新了報告');
});

test('AC1.12 補寫後那輪、非 spec 對話與壞輸入一律放行', () => {
  const work = turn(tool('Edit', { file_path: 'src/a.js', old_string: 'a', new_string: 'b' }));
  const cases = [
    ['stop_hook_active', run({ spec: 'auto:T-9', active: true, entries: work })],
    ['非 spec 對話', run({ entries: [user('幫我看 README'), ...work] })],
    ['stdin 不是 JSON', run({ spec: 'auto:T-9', raw: 'not json{' })],
    ['transcript 不存在', run({ spec: 'auto:T-9', noFile: true })],
  ];
  for (const [name, r] of cases) {
    assert.equal(r.out, null, name);
    assert.equal(r.status, 0, name);
  }
});

test('AC1.13 讀不到環境變數時退回 transcript 第一則真實使用者訊息判定模式', () => {
  const entries = [
    { type: 'summary', summary: 'x' },
    user(devPromptText('X-1'), { isMeta: true }),
    user([{ type: 'tool_result', tool_use_id: 'x', content: devPromptText('X-2') }]),
    user(devPromptText('X-3'), { isSidechain: true }),
    user([{ type: 'text', text: autoPrompt('T-9') }]),
    asst({ type: 'text', text: '開始。' }),
    ...turn(tool('Edit', { file_path: 'src/a.js', old_string: 'a', new_string: 'b' })),
  ];
  const r = run({ entries });
  assert.equal(r.out?.decision, 'block', '跳過 isMeta／tool_result／isSidechain，當成全自動模式');
  assert.ok(r.out.reason.includes(REPORT));
  assert.ok(!r.out.reason.includes('X-'), '不能誤用前面被跳過那幾行的編號');
});

test('AC1.14 hook 與 devmark 的判定一致', async () => {
  const { parse: hook } = createRequire(import.meta.url)(SCRIPT);
  const { parse: core } = await import('../core/spec/devmark.js');
  const cases = [...positiveCases(), ...negativeCases()];
  for (const c of cases) assert.deepEqual(hook(c.text), core(c.text), c.name);
});

test('AC1.15 cc-handoff 掛上報告守門並升版，既有接續檢查不變', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGC, 'claude', 'hooks', 'hooks.json'), 'utf8')).hooks;
  const stop = hooks.Stop.flatMap((g) => g.hooks.map((h) => h.command));
  assert.equal(stop.length, 2);
  assert.match(stop[0], /handoff-guard\.cjs/);
  assert.match(stop[1], /spec-report-guard\.cjs/);
  const ver = JSON.parse(fs.readFileSync(path.join(PLUGC, 'claude', '.claude-plugin', 'plugin.json'), 'utf8')).version;
  // GAP-11（已自動套用）：基準 commit dc56958 已是 1.0.6（CC-49 升過），spec 寫的「不是 1.0.5」改成「比基準版新」
  for (const old of ['1.0.5', '1.0.6']) assert.notEqual(ver, old);
  assert.match(fs.readFileSync(path.join(PLUG, 'CHANGELOG.md'), 'utf8'), new RegExp(`### ${ver.replace(/\./g, '[.]')} — `));
  const app = JSON.parse(fs.readFileSync(path.join(PLUG, 'plugin.json'), 'utf8'));
  assert.ok(app.claude.provides.some((p) => p.includes('spec 報告')), app.claude.provides.join('｜'));
  // B8：handoff-guard 不動，只匯出 verifyAsks（它的接續檢查由 plugins.test.js AC4.1–AC4.4 鎖住）
  assert.deepEqual(Object.keys(createRequire(import.meta.url)(path.join(PLUGC, 'claude', 'scripts', 'handoff-guard.cjs'))), ['verifyAsks']);
});

test('AC1.17 擋下時 reason 帶 html 規格關鍵要求', () => {
  const auto = run({ spec: 'auto:T-9', entries: turn(tool('Write', { file_path: 'src/b.js', content: 'x' })) });
  const dev = run({ spec: 'dev:T-9', entries: turn(tool('Bash', { command: 'git commit -m x' })) });
  for (const [name, r] of [['auto', auto], ['dev', dev]]) {
    assert.equal(r.out?.decision, 'block', name);
    for (const k of [REPORT, ...HTML_KEYS]) assert.ok(r.out.reason.includes(k), `${name}：少了「${k}」`);
  }
});

test('AC2.1 報告守門不依賴目標專案 CLAUDE.md', () => {
  const proj = path.join(TMP, 'no-claude-md'); fs.mkdirSync(proj, { recursive: true });
  assert.ok(!fs.existsSync(path.join(proj, 'CLAUDE.md')));
  const r = run({ spec: 'auto:T-9', cwd: proj, entries: turn(tool('Edit', { file_path: path.join(proj, 'a.js'), old_string: 'a', new_string: 'b' })) });
  assert.equal(r.out?.decision, 'block');
  assert.ok(!r.out.reason.includes('CLAUDE.md'), r.out.reason);
});

// AC1.18：真機實測因 claude 登入過期做不了（GAP-12，已自動套用）；Claude Code 本體會把每支 Stop hook 的 block 各自送給 Claude
// （證據 docs/specs/T-009_evidence/AC1.18-two-stop-hooks.txt），所以 D15 的「也要附 📌 接續」不加。這裡鎖住兩支在同一次 Stop 各自擋、互不依賴。
test('AC1.18 兩支 Stop hook 同時擋時兩邊要求都送到 Claude', () => {
  const tp = path.join(TMP, 'both.jsonl');
  fs.writeFileSync(tp, turn(tool('Edit', { file_path: 'src/a.js', old_string: 'a', new_string: 'b' })).map((e) => JSON.stringify(e)).join('\n') + '\n');
  const env = { ...process.env, CC_WB_SPEC_DEV: 'auto:T-9', HOME: TMP, USERPROFILE: TMP, CLAUDE_PROJECT_DIR: TMP };
  const input = JSON.stringify({ transcript_path: tp, session_id: 's-both', cwd: TMP, stop_hook_active: false, last_assistant_message: '完成' });
  const outs = ['handoff-guard.cjs', 'spec-report-guard.cjs'].map((f) => {
    const r = spawnSync(process.execPath, [path.join(PLUGC, 'claude', 'scripts', f)], { input, env, encoding: 'utf8' });
    return r.stdout ? JSON.parse(r.stdout) : null;
  });
  assert.equal(outs[0]?.decision, 'block', 'handoff-guard 要求接續');
  assert.match(outs[0].reason, /📌 接續/);
  assert.equal(outs[1]?.decision, 'block', 'spec-report-guard 要求報告');
  assert.ok(outs[1].reason.includes(REPORT));
  assert.ok(outs[1].reason.endsWith(TAIL), 'T-028 AC3.1：回覆沒附接續時報告守門也提醒（取代原本「一律不含 📌」）');
  // 補寫後那一輪（stop_hook_active=true）兩支都放行
  const again = JSON.stringify({ ...JSON.parse(input), stop_hook_active: true });
  for (const f of ['handoff-guard.cjs', 'spec-report-guard.cjs']) assert.equal(spawnSync(process.execPath, [path.join(PLUGC, 'claude', 'scripts', f)], { input: again, env, encoding: 'utf8' }).stdout, '', f);
});

const edit = () => turn(tool('Edit', { file_path: 'C:\\p\\src\\a.js', old_string: 'a', new_string: 'b' }));

test('AC3.1 報告守門擋下且沒附接續時，reason 尾端提醒附 📌 接續', () => {
  const marked = run({ spec: 'auto:T-9', entries: edit(), lam: WITH_MARK });
  for (const lam of [undefined, '完成了，提到 📌 接續 但不是獨立成行']) {
    const r = run({ spec: 'auto:T-9', entries: edit(), lam });
    assert.equal(r.out?.decision, 'block');
    assert.ok(r.out.reason.endsWith(TAIL), r.out.reason.slice(-60));
    assert.equal(r.out.reason.slice(0, -TAIL.length), marked.out.reason, '去掉尾巴後與改版前逐字相同');
  }
});

test('AC3.2 回覆已附接續時報告守門不提醒', () => {
  const r = run({ spec: 'auto:T-9', entries: edit(), lam: WITH_MARK });
  assert.equal(r.out?.decision, 'block');
  assert.ok(!r.out.reason.includes('📌'), r.out.reason);
  const again = run({ spec: 'auto:T-9', entries: edit(), lam: '完成', active: true });
  assert.equal(again.out, null);
});

// ── 結案時的證據鏈檢查：這一輪碰了 ISSUES.md、那一行是 [x]，就查 AC commit、報告卡片、證據檔、回顧、未 commit 的修改 ──
const git = (dir, ...args) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
let repoN = 0;
function chainRepo({ commits = ['AC1.1', 'AC1.2'], cards = ['AC1.1', 'AC1.2'], retro = true, ref = 'T-9_evidence/a.txt', evidence = true, status = 'x', asks = '', after } = {}) {
  const dir = path.join(TMP, `chain${++repoN}`), specs = path.join(dir, 'docs', 'specs');
  fs.mkdirSync(path.join(specs, 'T-9_evidence'), { recursive: true });
  fs.writeFileSync(path.join(specs, 'T-9_x.md'), '# T-9\n| R1 | AC1.1 | S1 | `[T-9 AC1.1]` |\n| R1 | AC1.2 | S1 | `[T-9 AC1.2]` |\n');
  fs.writeFileSync(path.join(specs, 'T-9_報告.html'), `<html>${cards.map((a) => `<section id="${a}">${a}</section>`).join('')}<img src="${ref}"></html>`);
  if (retro) fs.writeFileSync(path.join(specs, 'T-9_回顧.md'), '# 回顧\n');
  if (evidence) fs.writeFileSync(path.join(specs, 'T-9_evidence', 'a.txt'), 'ok\n');
  fs.writeFileSync(path.join(dir, 'ISSUES.md'), `# ISSUES\n- [${status}] T-9 〔Claude〕〔執行〕x｜完成：AC 都有 commit｜spec：docs/specs/T-9_x.md｜結論：ok\n${asks}`);
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  for (const a of commits) git(dir, 'commit', '-q', '--allow-empty', '-m', `feat: ${a} [T-9 ${a}]`);
  if (after) after(dir);
  return dir;
}
const closeTurn = (dir, t) => turn(t || tool('Edit', { file_path: path.join(dir, 'ISSUES.md'), old_string: '[?]', new_string: '[x]' }));
const chain = (dir, opts = {}) => run({ spec: 'dev:T-9', cwd: dir, entries: closeTurn(dir, opts.tool) });

test('證據鏈完整時結案放行', () => {
  assert.equal(chain(chainRepo()).out, null);
});

test('結案時缺 AC 的 commit、報告卡片、證據檔或回顧會擋下並點名', () => {
  const cases = [
    [{ commits: ['AC1.1'] }, ['AC1.2', 'commit']],
    [{ cards: ['AC1.1'] }, ['AC1.2', '卡片']],
    [{ evidence: false }, ['T-9_evidence/a.txt']],
    [{ retro: false }, ['T-9_回顧.md']],
  ];
  for (const [o, keys] of cases) {
    const r = chain(chainRepo(o));
    assert.equal(r.out?.decision, 'block', JSON.stringify(o));
    for (const k of ['證據鏈', ...keys]) assert.ok(r.out.reason.includes(k), `${JSON.stringify(o)}：少了「${k}」\n${r.out.reason}`);
  }
});

// CC-120：收尾的完整測試比對有新增失敗時不准結案；沒有比對結果（舊單、一般開發）不擋
test('CC-120 結案時完整測試比對有新增失敗會擋下並點名，沒有比對結果不擋', () => {
  const put = (added) => (d) => {
    fs.writeFileSync(path.join(d, 'docs', 'specs', 'T-9_evidence', 'fulltest-compare.json'), JSON.stringify({ added, existing: ['t/x › 舊壞的'], fixed: [] }));
    git(d, 'add', '-A'); git(d, 'commit', '-qm', 'compare');
  };
  const r = chain(chainRepo({ after: put(['t/b.test.js › 新壞的']) }));
  assert.equal(r.out?.decision, 'block');
  assert.ok(r.out.reason.includes('新增失敗') && r.out.reason.includes('t/b.test.js › 新壞的'), r.out.reason);
  assert.equal(chain(chainRepo({ after: put([]) })).out, null);
});

test('結案時 spec 相關檔有未 commit 的修改會擋下', () => {
  const r = chain(chainRepo({ after: (d) => fs.writeFileSync(path.join(d, 'docs', 'specs', 'T-9_evidence', 'b.jpg'), 'x') }));
  assert.equal(r.out?.decision, 'block');
  assert.ok(r.out.reason.includes('未 commit') && r.out.reason.includes('T-9_evidence/b.jpg'), r.out.reason);
});

test('結案時實測題沒回「符合」會擋下', () => {
  const asks = '  - 待確認：\n    1. AC1.1 看得到\n      - 步驟 1：打開（驗證預期 1）\n      - 預期 1：看得到（符合／不符合／沒測到） → 不符合\n    2. 要用哪個？（A x／B y）預設：A｜理由：z｜已自動套用\n';
  const r = chain(chainRepo({ asks }));
  assert.equal(r.out?.decision, 'block');
  assert.ok(r.out.reason.includes('實測') && r.out.reason.includes('第 1 題'), r.out.reason);
  assert.ok(!r.out.reason.includes('第 2 題'), '已自動套用的缺口題不擋結案');
  const ok = chain(chainRepo({ asks: asks.replace('→ 不符合', '→ 符合') }));
  assert.equal(ok.out, null);
});

test('沒結案或這一輪沒碰 ISSUES.md 時不檢查證據鏈', () => {
  assert.equal(chain(chainRepo({ status: '?', commits: [] })).out, null, '[?] 不查');
  const dir = chainRepo({ commits: [] });
  assert.equal(chain(dir, { tool: tool('Edit', { file_path: path.join(dir, 'src.js'), old_string: 'a', new_string: 'b' }) }).out, null, '沒碰 ISSUES.md 不查');
  const r = chain(dir, { tool: tool('Bash', { command: "node tools/close.mjs T-9 ISSUES.md" }) });
  assert.equal(r.out?.decision, 'block', '用指令改 ISSUES.md 也算');
});

// ── AI 自驗通過卻沒填答案：報告卡片 data-verdict="pass"＋data-q 的題，ISSUES.md 那一題沒有「→」就擋（結案前、這一輪有動手）──
test('報告判定符合的題沒在 ISSUES.md 填答案時擋下並點名題號', () => {
  const verifyQ = (n, ac, tail = '') => `    ${n}. ${ac} 看得到\n      - 步驟 1：打開（驗證預期 1）\n      - 預期 1：看得到（符合／不符合／沒測到）${tail}\n`;
  const asks = '  - 待確認：\n' + verifyQ(1, 'AC1.1') + verifyQ(2, 'AC1.2', ' → 符合（AI 自驗：T-9_evidence/a.txt）') + verifyQ(3, 'AC1.3');
  const cards = (v1) => `<html><section data-ac="AC1.1" data-q="1" data-verdict="${v1}"></section><section data-verdict="pass" data-ac="AC1.2" data-q="2"></section><section data-ac="AC1.3" data-q="3" data-verdict="wait"></section></html>`;
  const repo = (html, a = asks) => chainRepo({ status: '?', asks: a, after: (d) => fs.writeFileSync(path.join(d, 'docs', 'specs', 'T-9_報告.html'), html) });
  const agentTurn = turn(tool('Agent', { prompt: '派工 S2' }));
  const r = run({ spec: 'auto:T-9', cwd: repo(cards('pass')), entries: agentTurn });
  assert.equal(r.out?.decision, 'block');
  assert.ok(r.out.reason.includes('第 1 題') && r.out.reason.includes('→ 符合（AI 自驗：'), r.out.reason);
  assert.ok(!r.out.reason.includes('第 2 題') && !r.out.reason.includes('第 3 題'), '已填答案、待實測的題不點名');
  assert.equal(run({ spec: 'auto:T-9', cwd: repo(cards('wait')), entries: agentTurn }).out, null, '判定不是 pass 不查');
  assert.equal(run({ spec: 'auto:T-9', cwd: repo('<html><section id="AC1.1">AC1.1</section></html>'), entries: agentTurn }).out, null, '舊報告沒有 data 屬性不查');
  assert.equal(run({ spec: 'auto:T-9', cwd: repo(cards('pass')), entries: [user('進度如何？'), asst({ type: 'text', text: '還在做。' })] }).out, null, '沒動手的輪不查');
  assert.equal(run({ spec: 'auto:T-9', cwd: repo(cards('pass'), asks.replace('    1. AC1.1 看得到\n      - 步驟 1：打開（驗證預期 1）\n      - 預期 1：看得到（符合／不符合／沒測到）', '$& → 符合（AI 自驗：T-9_evidence/a.txt）')), entries: agentTurn }).out, null, '填了答案放行');
  // CC-116：缺口題掛在判定符合的卡片上（T-020 的「AC4.2|GAP-1」），已自動套用就不是 AI 自驗題
  const gapAsks = '  - 待確認：\n    1. 這兩行怎麼改？（A 改成協議 7 相容／B 改成協議 6 不相容）預設：A｜理由：維持原測試語意｜已自動套用\n' + verifyQ(2, 'AC1.2', ' → 符合（AI 自驗：T-9_evidence/a.txt）') + verifyQ(3, 'AC1.3');
  assert.equal(run({ spec: 'auto:T-9', cwd: repo(cards('pass'), gapAsks), entries: agentTurn }).out, null, '已自動套用的缺口題不擋');
});

// ── T-019 S1：結案往回 trace，列出範圍蔓延（不擋）──────────────────────
const { scopeCreep } = createRequire(import.meta.url)(SCRIPT);
// spec 的影響地圖寫 where，之後帶 [T-9 AC1.1] 的 commit 改 files
const creepRepo = (where, files) => chainRepo({ after: (dir) => {
  const specs = path.join(dir, 'docs', 'specs');
  fs.appendFileSync(path.join(specs, 'T-9_x.md'), `\n## 影響地圖\n| 需求 | 碰到的地方 | 與舊行為的接觸面 | 風險 | 證據／信心 |\n|---|---|---|---|---|\n${where.map((w) => `| R1 | ${w} | — | 低 | — |`).join('\n')}\n`);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'spec 影響地圖');
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x\n'); }
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'feat: 改 [T-9 AC1.1]');
} });

test('AC1.1 往回 trace 找出對不到影響地圖的檔', () => {
  const dir = creepRepo(['src/a.js:12'], ['src/a.js', 'src/b.js', 'docs/specs/T-9_evidence/x.txt']);
  assert.deepEqual(scopeCreep(dir, 'T-9', 'docs/specs/T-9_x.md'), ['src/b.js']);
});

test('AC1.2 範圍蔓延只列出、不擋結案', () => {
  const r = chain(creepRepo(['src/a.js'], ['src/a.js', 'src/b.js']));
  assert.ok(r.out, '有輸出');
  assert.equal(r.out.decision, undefined, '不擋');
  assert.match(r.out.systemMessage, /src\/b\.js/);
  assert.match(r.out.systemMessage, /對不到影響地圖/);
});

test('AC1.3 資料夾與帶行號的路徑都算對得到', () => {
  const dir = creepRepo(['v2/core/spec/', 'src/a.js:12-20'], ['v2/core/spec/x.js', 'src/a.js']);
  assert.deepEqual(scopeCreep(dir, 'T-9', 'docs/specs/T-9_x.md'), []);
  assert.equal(chain(dir).out, null, '全部對得到時不出 systemMessage');
});

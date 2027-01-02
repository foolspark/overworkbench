// 插件：manifest、開關規則、Claude 端狀態判定（不跑 claude）、Claude 端 hook 腳本
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-plug-'));
process.env.CC_HOME = HOME;
const plugins = await import('../core/plugins.js');
const { normalizeSettings } = await import('../core/settings.js');
const SCRIPTS = path.join(plugins.MARKETPLACE_ROOT, 'handoff', 'claude', 'scripts');

test('manifest：handoff 插件讀得到，Claude 端 id 與 plugin.json 版本一致', () => {
  const m = plugins.get('handoff');
  assert.ok(m, '有 handoff 插件');
  assert.equal(m.claude.pluginId, 'cc-handoff@overworkbench');
  assert.match(m.claude.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(m.claude.manualHooks, ['handoff-guard.js', 'issues-hint.js']);
  const mk = JSON.parse(fs.readFileSync(path.join(plugins.MARKETPLACE_ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.equal(mk.name, plugins.MARKETPLACE);
  assert.ok(mk.plugins.some((p) => p.name === m.claude.plugin), 'marketplace 有列這個 Claude 端 plugin');
});

test('manifest：每一包都在，有 Claude 端的都列在 marketplace，api 範圍是合法 regex', () => {
  const all = plugins.list();
  assert.deepEqual(all.map((m) => m.id).sort(), ['devflow', 'feedback', 'grill', 'handoff', 'knowledge', 'notes', 'quota', 'remote', 'spec', 'tabcolor', 'themes', 'vibe']);
  assert.deepEqual(all.filter((m) => m.tier === 'optional').map((m) => m.id), ['quota', 'remote'], '只有用量額度與遠端存取是選用級（必須明確打開）');
  assert.ok(all.every((m) => m.explicit === (m.tier === 'optional')), 'explicit 由 tier 推導');
  assert.ok(!all.some((m) => m.tier === 'core'), '本期沒有核心級插件');
  // 前端的 explicit 從 GET /api/plugins/registry 拿（T-011 D11）：registry.info() 的 explicit 與 manifest 一致
  assert.deepEqual(plugins.registry.info().filter((m) => m.explicit).map((m) => m.id), all.filter((m) => m.explicit).map((m) => m.id));
  assert.deepEqual(all.filter((m) => m.defaultOn).map((m) => m.id), ['feedback'], '只有意見回報在全新安裝時預設打開（由 LEGACY_DEFAULT_ON 推導）');
  const mk = JSON.parse(fs.readFileSync(path.join(plugins.MARKETPLACE_ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'));
  for (const m of all) {
    for (const re of m.api) assert.doesNotThrow(() => new RegExp(re), `${m.id} 的 api：${re}`);
    if (!m.claude) continue;
    const entry = mk.plugins.find((p) => p.name === m.claude.plugin);
    assert.ok(entry, `${m.id} 的 Claude 端 ${m.claude.plugin} 有列在 marketplace`);
    assert.ok(fs.existsSync(path.join(plugins.MARKETPLACE_ROOT, entry.source, '.claude-plugin', 'plugin.json')), `${entry.source} 有 plugin.json`);
    for (const n of m.claude.manualSkills) assert.ok(fs.existsSync(path.join(plugins.MARKETPLACE_ROOT, m.id, 'claude', 'skills', n, 'SKILL.md')), `${m.id} 帶了 skill ${n}`);
  }
});

test('apiGate：關閉的插件 API 回未啟用、開著或不屬於任何插件就放行', async () => {
  let se = { plugins: { knowledge: false, notes: true }, pluginBase: 'full', agents: { claude: { enabled: true } } }; // claude 專屬的 notes 要 claude 啟用才放行（#115）
  const gate = plugins.apiGate(async () => se);
  const call = (url) => new Promise((resolve) => gate({ originalUrl: url }, { json: (b) => resolve(b) }, () => resolve('next')));
  assert.match((await call('/api/knowledge/related?text=x')).error, /知識庫/);
  assert.equal((await call('/api/conversations/abc/harvest')).off, true);
  assert.equal(await call('/api/conversations/abc/notes/open'), 'next');
  assert.equal(await call('/api/conversations/abc/rename'), 'next');
  assert.equal(await call('/api/git/status?dir=x'), 'next', 'devflow 沒開關過、跟著 full');
  se = { plugins: {}, pluginBase: 'minimal' };
  assert.equal((await call('/api/vibe')).off, true);
  assert.equal((await call('/api/themes/ai')).off, true);
  assert.equal(await call('/api/settings'), 'next');
});

test('isOn：明確開關優先，沒開關過的跟著 pluginBase；settings 正規化丟掉不合法的鍵', () => {
  assert.equal(plugins.isOn({ plugins: {}, pluginBase: 'full' }, 'handoff'), true);
  assert.equal(plugins.isOn({ plugins: {}, pluginBase: 'minimal' }, 'handoff'), false);
  assert.equal(plugins.isOn({ plugins: { handoff: false }, pluginBase: 'full' }, 'handoff'), false);
  assert.equal(plugins.isOn({ plugins: { handoff: true }, pluginBase: 'minimal' }, 'handoff'), true);
  const s = normalizeSettings({ plugins: { handoff: true, 'Bad Id': true, kb: 'yes' }, pluginBase: 'weird' });
  assert.deepEqual(s.plugins, { handoff: true });
  assert.equal(s.pluginBase, null);
});

test('claudeStatus：plugin／手動／部分手動／未安裝／查不到', async () => {
  const st = (installed, commands) => plugins.claudeStatus({ listInstalled: async () => installed, commands }).then((r) => r.handoff);
  const v = plugins.get('handoff').claude.version;
  assert.equal((await st([{ id: 'cc-handoff@overworkbench', version: v, enabled: true }], [])).state, 'plugin');
  assert.equal((await st([{ id: 'cc-handoff@overworkbench', version: '0.0.1', enabled: true }], [])).outdated, true);
  // 舊版登記的 @cc-workbench 也算已安裝，pluginId 回實際 id（移除、更新用它）
  const legacy = await st([{ id: 'cc-handoff@cc-workbench', version: v, enabled: true }], []);
  assert.deepEqual([legacy.state, legacy.pluginId], ['plugin', 'cc-handoff@cc-workbench']);
  assert.equal((await st([], [])).pluginId, 'cc-handoff@overworkbench', '沒裝＝新 id');
  const manual = await st([], ['node "$HOME/.claude/hooks/issues-hint.js"', 'node "$HOME/.claude/hooks/handoff-guard.js"']);
  assert.equal(manual.state, 'manual');
  assert.equal((await st([], ['node "$HOME/.claude/hooks/handoff-guard.js"'])).state, 'partial');
  assert.equal((await st([], [])).state, 'none');
  assert.equal((await st(null, [])).state, 'unknown');
  // skill 也算手動安裝：知識庫要 hook＋skill 都在才是「手動」
  const skillsDir = path.join(HOME, 'skills-fake');
  const kb = (cmds) => plugins.claudeStatus({ listInstalled: async () => [], commands: cmds, skillsDir }).then((r) => r.knowledge);
  assert.equal((await kb(['node "$HOME/.claude/hooks/tech-kb-hint.js"'])).state, 'partial');
  fs.mkdirSync(path.join(skillsDir, 'tech-kb'), { recursive: true }); fs.writeFileSync(path.join(skillsDir, 'tech-kb', 'SKILL.md'), '---\nname: tech-kb\n---\n');
  const full = await kb(['node "$HOME/.claude/hooks/tech-kb-hint.js"']);
  assert.equal(full.state, 'manual'); assert.deepEqual(full.manualFound, ['tech-kb-hint.js', 'skills/tech-kb']);
});

test('claudeOp：用實際登記的 marketplace 名稱——全新登記＝overworkbench，舊機器沿用 cc-workbench', async () => {
  const { fakeClaude } = await import('./t011-helpers.js');
  const none = async () => ({ handoff: { state: 'none', pluginId: 'cc-handoff@overworkbench', manualFound: [] } });
  const run = async (rows, op, status = none, addAs = 'overworkbench') => {
    const fc = fakeClaude([{ when: ['plugin', 'marketplace', 'list'], reply: { out: rows } }, { when: ['plugin', 'marketplace', 'add'], reply: { out: { outcome: 'ok', marketplace: addAs } } }]);
    plugins.useFakeCli(fc);
    try { await plugins.claudeOp('handoff', op, { status }); } finally { plugins.useFakeCli(null); }
    return fc.seq().map((x) => x.split(' --json')[0]);
  };
  const here = (name) => [{ name, path: plugins.MARKETPLACE_ROOT }];
  assert.deepEqual(await run([], 'install'), ['plugin marketplace list', `plugin marketplace add ${plugins.MARKETPLACE_ROOT}`, 'plugin install cc-handoff@overworkbench --scope user']);
  // 同一資料夾已登記成舊名：Claude Code 以登記名為準，不重新登記，直接裝 @cc-workbench
  assert.deepEqual(await run(here('cc-workbench'), 'install'), ['plugin marketplace list', 'plugin install cc-handoff@cc-workbench --scope user']);
  // add 回報沿用舊名（同一資料夾再 add 的真實行為）：照它回的名稱裝
  assert.deepEqual((await run([], 'install', none, 'cc-workbench')).at(-1), 'plugin install cc-handoff@cc-workbench --scope user');
  // 舊名登記在別的路徑：remove 舊名後重新登記
  assert.deepEqual((await run([{ name: 'cc-workbench', path: '/elsewhere' }], 'install')).slice(0, 2), ['plugin marketplace list', 'plugin marketplace remove cc-workbench']);
  // 已裝的舊 id：更新與移除用實際 id
  const old = async () => ({ handoff: { state: 'plugin', pluginId: 'cc-handoff@cc-workbench', manualFound: [] } });
  assert.deepEqual(await run(here('cc-workbench'), 'update', old), ['plugin marketplace list', 'plugin marketplace update cc-workbench', 'plugin update cc-handoff@cc-workbench']);
  assert.deepEqual(await run(here('cc-workbench'), 'uninstall', old), ['plugin uninstall cc-handoff@cc-workbench']);
  assert.ok(plugins.OWN_MARKETPLACES.includes('cc-workbench') && plugins.OWN_MARKETPLACES.includes('overworkbench-user'), '新舊名都不能從清單移除');
});

test('claudeOp：已手動安裝時拒絕再裝 plugin（避免同一組 hook 跑兩次）', async () => {
  const status = async () => ({ handoff: { state: 'manual', manualFound: ['handoff-guard.js', 'issues-hint.js'] } });
  await assert.rejects(plugins.claudeOp('handoff', 'install', { status }), /手動/);
});

test('hookCommands：從 settings.json 收集所有 hook 指令', async () => {
  const f = path.join(HOME, 'settings.json');
  fs.writeFileSync(f, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node a.js' }] }], SessionStart: [{ matcher: 'x', hooks: [{ type: 'command', command: 'node b.js' }] }] } }));
  assert.deepEqual((await plugins.hookCommands(f)).sort(), ['node a.js', 'node b.js']);
  assert.deepEqual(await plugins.hookCommands(path.join(HOME, 'nope.json')), []);
});

test('handoff-rule.cjs：CLAUDE.md 沒寫接續規則才注入；resume 也注入（T-028 AC8.1）', () => {
  const cfg = path.join(HOME, 'cfg'), proj = path.join(HOME, 'proj');
  fs.mkdirSync(cfg, { recursive: true }); fs.mkdirSync(proj, { recursive: true });
  const runRule = (input) => execFileSync(process.execPath, [path.join(SCRIPTS, 'handoff-rule.cjs')], { input: JSON.stringify(input), env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PROJECT_DIR: proj }, encoding: 'utf8' });
  assert.match(runRule({ source: 'startup' }), /📌 接續\r?\n- 主題：[^\n]*\r?\n- 目前：/);
  assert.match(runRule({ source: 'resume' }), /📌 接續\r?\n- 主題：/);
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), '結尾附 📌 接續 小報告');
  assert.equal(runRule({ source: 'startup' }), '', '專案 CLAUDE.md 已有規則');
  fs.rmSync(path.join(proj, 'CLAUDE.md'));
  fs.writeFileSync(path.join(cfg, 'CLAUDE.md'), '- **結尾接續小報告**：📌 接續');
  assert.equal(runRule({ source: 'clear' }), '', '全域 CLAUDE.md 已有規則');
});

test('issues-hint.cjs：plugin 副本照樣注入未完成待辦與下一個編號', () => {
  const proj = path.join(HOME, 'proj2'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), '- [ ] AB-01 〔我〕〔執行〕甲\n- [x] AB-02 〔Claude〕〔bug〕乙\n');
  const out = execFileSync(process.execPath, [path.join(SCRIPTS, 'issues-hint.cjs')], { input: JSON.stringify({ cwd: proj }), env: { ...process.env, CLAUDE_PROJECT_DIR: '' }, encoding: 'utf8' });
  assert.match(out, /未完成 1／共 2；新開項目從 AB-03 編起/);
});

test('issues-hint.cjs：已結案達 20 條時連同子行搬到 ISSUES-archive.md，編號與統計照兩份合算；resume 不搬', () => {
  const proj = path.join(HOME, 'proj-arch'); fs.mkdirSync(proj, { recursive: true });
  const f = path.join(proj, 'ISSUES.md'), a = path.join(proj, 'ISSUES-archive.md');
  const closed = Array.from({ length: 20 }, (_, i) => `- [${i % 2 ? '-' : 'x'}] AC-${String(i + 1).padStart(2, '0')} 〔Claude〕〔執行〕舊${i + 1}｜結論：好\n  - 待確認：\n    1. 題（是／否）→ 是`);
  const src = ['# ISSUES', '', ...closed.slice(0, 10), '- [ ] AC-21 〔我〕〔執行〕還開著', '  - 待確認：', '    1. 要嗎（是／否）', ...closed.slice(10), '- [ ] AC-22 〔Claude〕〔執行〕也開著', ''].join('\n');
  fs.writeFileSync(f, src.replace(/\n/g, '\r\n'));
  assert.doesNotMatch(hint(proj, { source: 'resume' }), /搬到/);
  assert.ok(!fs.existsSync(a), 'resume 不搬');
  const out = hint(proj, { source: 'startup' });
  assert.match(out, /未完成 2／共 22；新開項目從 AC-23 編起/);
  assert.match(out, /這次把 20 條已結案的搬到 ISSUES-archive\.md/);
  const left = fs.readFileSync(f, 'utf8');
  assert.equal(left, ['# ISSUES', '', '- [ ] AC-21 〔我〕〔執行〕還開著', '  - 待確認：', '    1. 要嗎（是／否）', '- [ ] AC-22 〔Claude〕〔執行〕也開著', ''].join('\r\n'), '只留未完成，CRLF 原樣');
  const arch = fs.readFileSync(a, 'utf8');
  assert.match(arch, /^# ISSUES 歸檔/);
  assert.equal((arch.match(/^- \[[x-]\] AC-\d+/gm) || []).length, 20);
  assert.equal((arch.match(/1\. 題（是／否）→ 是/g) || []).length, 20, '子行跟著搬');
  const again = hint(proj, { source: 'startup' });
  assert.match(again, /未完成 2／共 22；新開項目從 AC-23 編起/);
  assert.doesNotMatch(again, /這次把/, '不到門檻不再搬');
  assert.match(again, /舊條目在同目錄 ISSUES-archive\.md/);
});

// T-005 S4：handoff-guard 對這一輪待辦 issue 底下的子行驗證題檢查格式
const VOPT = '（符合／不符合／沒測到）';
const GOOD = ['- 前置：切到分支 x', '- 步驟 1：打開設定頁', '- 步驟 2：按 RB 切頁（驗證預期 1）', `- 預期 1：三頁都切得到${VOPT}`];
const vq = (n, title, subs) => [`    ${n}. ${title}`, ...subs.map((s) => `      ${s}`)];
const BAD5 = [
  vq(1, 'AC3.2＋B11 切頁', GOOD),
  vq(2, 'AC3.2 切頁', ['- 前置：切到分支 x']),
  vq(3, 'AC3.2 切頁', ['- 步驟 1：打開設定頁']),
  vq(4, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', '- 預期 1：三頁都切得到']),
  vq(5, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', `- 預期 1：${'很長'.repeat(41)}${VOPT}`]),
];
const OKS = [
  vq(1, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', `- 預期 1：B11 不變${VOPT}`]),
  vq(2, 'AC3.2 切頁', GOOD),
  ['    3. 要不要合併？（A 合併／B 不合併）預設：A'], [`    4. 看框架變細${VOPT}`], [`    5. AC3.2＋B11（手把切頁）：先切到分支 x，按 RB 往右切${VOPT}`],
];
const issueDoc = (blocks) => blocks.flatMap(([id, qs]) => [`- [?] ${id} 〔Claude〕〔執行〕x｜下一步：回覆下方待確認`, '  - 待確認：', ...qs.flat()]).join('\n');
function runGuard(proj, todoIds) {
  const tp = path.join(proj, 't.jsonl'); fs.writeFileSync(tp, '');
  const msg = ['完成。', '', '📌 接續', '- 目前狀態：做完了。', '- 下一步：〔我〕回覆待確認（是／否）', '- 待辦：',
    ...todoIds.map((id) => `  - [?] ${id} 〔Claude〕〔執行〕x｜下一步：回覆下方待確認`)].join('\n');
  const out = execFileSync(process.execPath, [path.join(SCRIPTS, 'handoff-guard.cjs')], {
    input: JSON.stringify({ transcript_path: tp, session_id: 's1', cwd: proj, last_assistant_message: msg }),
    env: { ...process.env, HOME, USERPROFILE: HOME, CLAUDE_PROJECT_DIR: proj }, encoding: 'utf8' });
  return out ? JSON.parse(out) : null;
}

test('AC4.1 hook 對不合格的子行驗證題 block 並列出缺什麼', () => {
  const want = ['一題放了多個 AC', '缺步驟、缺預期', '缺預期', '缺選項', '子行超過 80 字'];
  BAD5.forEach((q, i) => {
    const proj = path.join(HOME, `vg-bad${i}`); fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, 'ISSUES.md'), issueDoc([['T-9', [q]]]));
    const r = runGuard(proj, ['T-9']);
    assert.equal(r?.decision, 'block', `第 ${i + 1} 種應該擋`);
    assert.match(r.reason, /驗證題格式不合，請照規則改寫/);
    assert.ok(r.reason.includes(`T-9 第 1 題`) && r.reason.includes(want[i]), r.reason);
  });
});

test('AC4.2 hook 放過合格題、舊題與這一輪沒列的 issue', () => {
  const proj = path.join(HOME, 'vg-ok'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), issueDoc([['T-9', OKS], ['T-8', BAD5]]));
  assert.equal(runGuard(proj, ['T-9']), null);
});

test('AC4.3 hook 與 parseIssues 對同一組案例的格式判定一致', async () => {
  const { verifyAsks } = (await import('node:module')).createRequire(import.meta.url)(path.join(SCRIPTS, 'handoff-guard.cjs'));
  const { parseIssues } = await import('../core/issues.js');
  const cases = [...BAD5, ...OKS,
    vq(8, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', `- 預期：三頁都切得到${VOPT}`]),
    vq(9, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1、3）', '- 預期 1：a', `- 預期 2：b${VOPT}`]),
    vq(10, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', '- 預期 1：a', `- 預期 2：b${VOPT} → 符合`]),
    vq(11, 'AC1.1 切分支', ['- 步驟 1：先切到分支', '  再按 F5（驗證預期 1）', `- 預期 1：看到首頁${VOPT}`])];
  // T-037：hook 內嵌段與共用解析器（v2/web/js/issue-line.js）一致，判定才會一致
  const G = await import('../../tools/gen-hook-parser.mjs');
  for (const h of ['handoff-guard.cjs', 'issues-hint.cjs']) assert.equal(G.compareBlock(fs.readFileSync(path.join(SCRIPTS, h), 'utf8')), null, `${h} 內嵌段與共用解析器一致`);
  const doc = issueDoc([['T-9', cases]]);
  const core = parseIssues(doc)[0].asks.map((q) => q.bad);
  const hook = verifyAsks(doc).get('T-9').map((q) => q.bad);
  assert.equal(core.length, cases.length);
  assert.deepEqual(hook, core);
});

test('AC4.4 handoff 插件升版號、既有檢查不變', () => {
  const ver = JSON.parse(fs.readFileSync(path.join(plugins.MARKETPLACE_ROOT, 'handoff', 'claude', '.claude-plugin', 'plugin.json'), 'utf8')).version;
  assert.notEqual(ver, '1.0.4');
  assert.match(fs.readFileSync(path.join(plugins.FEATURES_ROOT, 'handoff', 'CHANGELOG.md'), 'utf8'), new RegExp(`### ${ver.replace(/\./g, '[.]')} — `));
  // 既有檢查：要回覆待確認卻沒有區塊，照樣擋
  const proj = path.join(HOME, 'vg-old'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), '- [?] T-9 〔Claude〕〔執行〕x｜下一步：回覆下方待確認\n');
  assert.match(runGuard(proj, ['T-9'])?.reason || '', /該行底下沒有「待確認：」區塊/);
});

// ~/.claude 有同名的手動安裝版時，必須與插件內的副本一致
const REAL = path.join(os.homedir(), '.claude');
test('plugin 的 hook／skill 副本與 ~/.claude 原檔一致（有原檔時）', () => {
  const norm = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  const pairs = [
    ...['handoff-guard', 'issues-hint'].map((n) => [path.join(SCRIPTS, n + '.cjs'), path.join(REAL, 'hooks', n + '.js')]),
    [path.join(plugins.MARKETPLACE_ROOT, 'knowledge', 'claude', 'scripts', 'tech-kb-hint.cjs'), path.join(REAL, 'hooks', 'tech-kb-hint.js')],
  ];
  for (const m of plugins.list()) for (const n of m.claude?.manualSkills || []) pairs.push([path.join(plugins.MARKETPLACE_ROOT, m.id, 'claude', 'skills', n, 'SKILL.md'), path.join(REAL, 'skills', n, 'SKILL.md')]);
  for (const [copy, orig] of pairs) if (fs.existsSync(orig)) assert.equal(norm(copy), norm(orig), `${path.relative(plugins.MARKETPLACE_ROOT, copy)} 與 ${orig} 不同步`);
});

test('externalArgs：依 scope 組參數，移除保留資料、更新不帶 -y，擋掉不合法 id／自家插件／skills-dir 移除', () => {
  const p = { id: 'postman@claude-plugins-official', scope: 'user' };
  assert.deepEqual(plugins.externalArgs(p, 'disable'), ['plugin', 'disable', p.id, '--scope', 'user', '--json']);
  assert.deepEqual(plugins.externalArgs({ ...p, scope: 'project' }, 'enable'), ['plugin', 'enable', p.id, '--scope', 'project', '--json']);
  assert.deepEqual(plugins.externalArgs({ ...p, scope: '奇怪' }, 'enable').slice(3, 5), ['--scope', 'user']);
  assert.ok(plugins.externalArgs(p, 'uninstall').includes('--keep-data'));
  assert.ok(!plugins.externalArgs(p, 'update').includes('-y'), '不代為接受 marketplace 宣告的指令');
  assert.throws(() => plugins.externalArgs(p, 'install'), /未知操作/);
  assert.throws(() => plugins.externalArgs({ id: 'x; rm -rf', scope: 'user' }, 'enable'), /不合法/);
  assert.throws(() => plugins.externalArgs({ id: 'cc-handoff@overworkbench', scope: 'user' }, 'disable'), /自家/);
  assert.throws(() => plugins.externalArgs({ id: 'cc-handoff@cc-workbench', scope: 'user' }, 'disable'), /自家/, '舊名也算自家');
  const sd = { id: 'heptabase@skills-dir', scope: 'user', skillsDir: true };
  assert.equal(plugins.externalArgs(sd, 'disable')[1], 'disable');
  assert.throws(() => plugins.externalArgs(sd, 'uninstall'), /只能開關/);
});

// ── CC-49：專案編號前綴（docs/specs/.ticket-prefix）與 SessionStart hook 的下一號 ──
const hint = (proj, input = {}) => execFileSync(process.execPath, [path.join(SCRIPTS, 'issues-hint.cjs')], { input: JSON.stringify({ cwd: proj, ...input }), env: { ...process.env, CLAUDE_PROJECT_DIR: '' }, encoding: 'utf8' });
const cc49Proj = (name, { prefix, specs = [], issues }) => {
  const proj = path.join(HOME, name); fs.mkdirSync(path.join(proj, 'docs', 'specs'), { recursive: true });
  if (prefix !== undefined) fs.writeFileSync(path.join(proj, 'docs', 'specs', '.ticket-prefix'), prefix);
  for (const f of specs) fs.writeFileSync(path.join(proj, 'docs', 'specs', f), '# x');
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), issues);
  return proj;
};
const CC49_ISSUES = '- [ ] CC-1 〔我〕〔執行〕甲\n- [x] CC-2 〔Claude〕〔bug〕乙\n- [ ] CC-3 〔Claude〕〔執行〕丙\n- [ ] CC-4 〔Claude〕〔執行〕丁\n- [ ] CC-5 〔Claude〕〔執行〕戊\n- [ ] WB-002 〔Claude〕〔執行〕己\n';

test('CC-49 AC4.3 沒設定前綴時 hook 輸出不變', () => {
  // 錄下改動前的輸出（取出現最多的前綴 CC；docs/specs 有別的前綴檔也不影響），改動後必須逐字相同
  for (const [name, prefix] of [['cc49-43a', undefined], ['cc49-43b', ''], ['cc49-43c', '1AB']]) {
    const proj = cc49Proj(name, { prefix, specs: ['WB-009_x.md'], issues: CC49_ISSUES });
    const head = `[ISSUES] 這個目錄的跨對話待辦 ${path.join(proj, 'ISSUES.md')}：未完成 5／共 6；新開項目從 CC-6 編起。改檔前先重讀最新版（App 或其他對話可能改過），只改相關行。`;
    const open = CC49_ISSUES.split('\n').filter((l) => l && !l.startsWith('- [x]'));
    assert.equal(hint(proj), [head, ...open].join('\n') + '\n', name);
    assert.equal(hint(proj, { source: 'resume' }), head + '需要細節時直接讀檔。\n', name);
  }
});

test('CC-49 AC4.1 hook 有前綴設定時用設定的前綴往下編', () => {
  const proj = cc49Proj('cc49-41', { prefix: 'wb\n', issues: CC49_ISSUES });
  assert.match(hint(proj), /未完成 5／共 6；新開項目從 WB-003 編起/);
  assert.match(hint(proj, { source: 'resume' }), /新開項目從 WB-003 編起/);
});

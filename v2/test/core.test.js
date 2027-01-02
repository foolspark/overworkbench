// 核心層測試：全部在拋棄式 CC_HOME 裡跑，不碰真實 ~/.claude
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-test-'));
process.env.CC_HOME = HOME;
// TermManager 開的 claude 會掛 statusline relay（讀 ~/.claude/settings.json）：家目錄也指到拋棄式目錄
process.env.HOME = process.env.USERPROFILE = path.join(HOME, 'userhome'); fs.mkdirSync(process.env.HOME); delete process.env.CLAUDE_CONFIG_DIR;
const P = await import('../core/paths.js');
const { Store, writeJsonAtomic, readJson } = await import('../core/store.js');
const conv = await import('../core/conversations.js');
const fm = await import('../core/frontmatter.js');
const kb = await import('../core/knowledge.js');
const { normalizeSettings, normalizeState, state, settings } = await import('../core/settings.js');
const { TermManager } = await import('../core/pty.js');
const { JobManager } = await import('../core/jobs.js');

const CWD = path.join(HOME, 'work', '專案 A');
const FOLDER = P.folderOf(CWD);
function writeSession(id, { cwd = CWD, title = '測試對話', lines = [] } = {}) {
  const dir = path.join(P.PROJECTS_DIR, P.folderOf(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    { type: 'mode', sessionId: id },
    { type: 'user', sessionId: id, cwd, timestamp: '2026-10-01T00:00:00Z', message: { role: 'user', content: '你好，幫我看 SQLite 資料庫的問題' } },
    { type: 'assistant', sessionId: id, cwd, timestamp: '2026-10-01T00:00:05Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: '好的' }], usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 } } },
    { type: 'ai-title', aiTitle: title, sessionId: id },
    ...lines,
  ];
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return f;
}
const find = async (id) => (await conv.scanAll()).find((s) => s.id === id);

before(() => { fs.mkdirSync(P.PROJECTS_DIR, { recursive: true }); fs.mkdirSync(CWD, { recursive: true }); });
after(() => { fs.rmSync(HOME, { recursive: true, force: true }); });

test('store：並發 100 次更新不丟欄位，壞檔從 .bak 復原', async () => {
  const f = path.join(HOME, 'st.json');
  const s = new Store(f, (v) => ({ keep: 'yes', n: 0, ...(v || {}) }));
  await Promise.all(Array.from({ length: 100 }, (_, i) => s.update((d) => { d.n += 1; d['k' + (i % 5)] = i; })));
  const disk = await readJson(f);
  assert.equal(disk.n, 100); assert.equal(disk.keep, 'yes');
  fs.writeFileSync(f, '{ 半截');
  const s2 = new Store(f, (v) => v || { empty: true });
  const got = await s2.get();
  assert.equal(got.keep, 'yes', '應從 .bak 讀回');
  await writeJsonAtomic(f, { a: 1 }); assert.deepEqual(await readJson(f), { a: 1 });
});

test('settings／state normalize：夾範圍、拒絕壞值、佔位動作預設不送出', () => {
  const s = normalizeSettings({ uiScale: 999, theme: 'neon', newConvModel: '--evil', termFontSize: 3 });
  assert.equal(s.uiScale, 150); assert.equal(s.theme, 'dark'); assert.equal(s.agents.claude.model, 'opus'); assert.equal('newConvModel' in s, false); assert.equal(s.termFontSize, 8);
  const st = normalizeState({ actions: [{ name: 'x', text: 'gh issue view <票號>' }, { name: '', text: 'y' }] });
  assert.equal(st.actions.length, 1); assert.equal(st.actions[0].submit, false);
  assert.equal(st.layout, null);
  const lay = normalizeState({ layout: { side: false, insp: 'x', w: { side: 320.6, tab: -5, tabs: 'abc', evil: 9 } } }).layout;
  assert.deepEqual(lay, { side: false, insp: true, w: { side: 321 } });
  // 手機特殊鍵列順序（#55）：沒存過／還原預設（null）／壞值＝null；陣列只留非空字串
  for (const v of [undefined, null, 'esc', { a: 1 }]) assert.equal(normalizeState({ softkeyOrder: v }).softkeyOrder, null, JSON.stringify(v));
  assert.deepEqual(normalizeState({ softkeyOrder: ['enter', ' esc ', 3, '', null] }).softkeyOrder, ['enter', 'esc']);
  // 隱藏的鍵（#55 追加）：同 softkeyOrder——不是陣列＝null（全部顯示）、只留非空字串；認不認得 id 由前端 normalizeSoftKeyHidden 判斷（伺服器不知道有哪些鍵）
  for (const v of [undefined, null, 'esc', { a: 1 }, 7]) assert.equal(normalizeState({ softkeyHidden: v }).softkeyHidden, null, JSON.stringify(v));
  assert.deepEqual(normalizeState({ softkeyHidden: ['home', ' esc ', 3, '', null, {}] }).softkeyHidden, ['home', 'esc']);
});

test('配色模板：內建 key 與自訂 id 才收；自訂模板缺色／壞色沿用底稿、壞 id 丟棄', () => {
  assert.equal(normalizeSettings({ theme: 'graphite' }).theme, 'graphite');
  assert.equal(normalizeSettings({ theme: 'light' }).theme, 'light');
  assert.equal(normalizeSettings({ theme: 'custom-zz' }).theme, 'dark', '不存在的自訂模板退回預設');
  const s = normalizeSettings({ theme: 'custom-a1', customThemes: [
    { id: 'custom-a1', name: ' 我的 ', base: 'unity', c: { bg: '#ABCDEF', fg: 'red', accent: '#123' } },
    { id: 'custom-a1', name: '重複', c: {} }, { id: '../evil', name: 'x' }, { id: 'custom-b2', name: '' },
  ] });
  assert.equal(s.theme, 'custom-a1'); assert.equal(s.customThemes.length, 1);
  const t = s.customThemes[0];
  assert.equal(t.name, '我的'); assert.equal(t.c.bg, '#abcdef'); assert.equal(t.c.fg, '#d2d2d2'); assert.equal(t.c.accent, '#6aa6ec');
  assert.equal(Object.keys(t.c).length, 20);
});

test('AI 配色：對比不足的字色自動推到 ≥4.5、底色不動；提示詞帶齊 20 個變數與內建模板 key', async () => {
  const { THEMES, TEXT_PAIRS, fixContrast, contrastRatio } = await import('../core/themes.js');
  const { buildThemePrompt } = await import('../core/aitheme.js');
  for (const base of [THEMES.find((x) => x.key === 'dark'), THEMES.find((x) => x.key === 'github-light')]) {
    const bad = { ...base.c, dim: base.c.panel, danger: base.c.bg2, 'on-accent': base.c.accent };
    const { c, fixed } = fixContrast(bad);
    assert.ok(TEXT_PAIRS.every(([f, b]) => contrastRatio(c[f], c[b]) >= 4.5), base.key);
    assert.ok(fixed.some((x) => x.key === 'dim') && fixed.every((x) => !['bg', 'bg2', 'panel', 'panel2', 'term-bg'].includes(x.key)));
  }
  assert.deepEqual(fixContrast(THEMES[0].c).fixed, [], '內建模板本來就達標，不該被改');
  const p = buildThemePrompt('Monokai');
  assert.ok(p.includes('Monokai') && p.includes('c-teal') && p.includes('github-light'));
});

test('conversations：掃描、標題、同資料夾專案名統一、handoff', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  writeSession(id, { title: '修 SQLite 資料庫檔' });
  // 剛開的新對話：檔頭還沒 cwd，也要歸到同一專案名
  const fresh = '22222222-2222-4222-8222-222222222222';
  fs.writeFileSync(path.join(P.PROJECTS_DIR, FOLDER, `${fresh}.jsonl`), JSON.stringify({ type: 'mode', sessionId: fresh }) + '\n');
  fs.mkdirSync(P.HANDOFF_DIR, { recursive: true });
  fs.writeFileSync(path.join(P.HANDOFF_DIR, `${id}.md`), '---\nx: 1\n---\n📌 接續\n- 這輪做了：A\n- 下一步：改 B 檔\n- 本對話待辦：C\n');
  const a = await find(id), b = await find(fresh);
  assert.equal(a.title, '修 SQLite 資料庫檔'); assert.equal(a.state, 'recent'); assert.equal(a.project, '專案 A');
  assert.equal(b.project, '專案 A', '無 cwd 的新對話沿用同資料夾的專案名');
  assert.equal(a.handoff.next, '改 B 檔');
});

test('conversations：/color 顏色以最後一次指令為準，退回 agent-color，沒設就是 null', async () => {
  const { parseSession } = await import('../core/agents/claude/jsonl.js');
  const none = writeSession('c0c0c0c0-0000-4000-8000-000000000000');
  assert.equal((await parseSession(none)).color, null);
  const f = writeSession('c0c0c0c0-0000-4000-8000-000000000001', { lines: [
    { type: 'agent-color', agentColor: 'red', sessionId: 'x' },
    { type: 'user', sessionId: 'x', timestamp: '2026-10-01T00:01:00Z', message: { role: 'user', content: '繼續' } },
    { type: 'agent-color', agentColor: 'blue', sessionId: 'x' },
  ] });
  assert.equal((await parseSession(f)).color, 'blue');
  // 指令輸出優先：/color green 之後 claude 補寫的 metadata 又帶回舊的 red
  const g = writeSession('c0c0c0c0-0000-4000-8000-000000000002', { lines: [
    { type: 'agent-color', agentColor: 'red', sessionId: 'x' },
    { type: 'agent-color', agentColor: 'green', sessionId: 'x' },
    { type: 'system', subtype: 'local_command', content: '<local-command-stdout>Session color set to: green</local-command-stdout>', commandRun: { command: 'color', args: 'green' } },
    { type: 'user', sessionId: 'x', timestamp: '2026-10-01T00:02:00Z', message: { role: 'user', content: '下一則' } },
    { type: 'agent-color', agentColor: 'red', sessionId: 'x' },
  ] });
  const pg = await parseSession(g);
  assert.equal(pg.color, 'green'); assert.equal(pg.colorSrc, 'cmd');
  // 指令被大段內容（例：貼圖的 base64）擠出檔尾 128KB：整檔往回找到指令，不採用之後帶舊色的 metadata
  const big = writeSession('c0c0c0c0-0000-4000-8000-000000000003', { lines: [
    { type: 'agent-color', agentColor: 'red', sessionId: 'x' },
    { type: 'system', subtype: 'local_command', content: '<local-command-stdout>Session color set to: cyan</local-command-stdout>', commandRun: { command: 'color', args: 'cyan' } },
    { type: 'user', sessionId: 'x', timestamp: '2026-10-01T00:03:00Z', message: { role: 'user', content: [{ type: 'text', text: '看圖' }, { type: 'image', source: { type: 'base64', data: 'A'.repeat(200 * 1024) } }] } },
    { type: 'agent-color', agentColor: 'red', sessionId: 'x' },
  ] });
  const pb = await parseSession(big);
  assert.equal(pb.color, 'cyan');
  assert.equal((await parseSession(big, pb)).color, 'cyan'); // 之後沿用，不必再整檔找
  // /color default 重設：之後補寫的舊色 metadata 不算
  const reset = writeSession('c0c0c0c0-0000-4000-8000-000000000004', { lines: [
    { type: 'system', subtype: 'local_command', content: '<local-command-stdout>Session color set to: pink</local-command-stdout>', commandRun: { command: 'color', args: 'pink' } },
    { type: 'system', subtype: 'local_command', content: '<local-command-stdout>Session color reset to default</local-command-stdout>', commandRun: { command: 'color', args: 'default' } },
    { type: 'agent-color', agentColor: 'pink', sessionId: 'x' },
  ] });
  assert.equal((await parseSession(reset)).color, 'default');
});

test('conversations：歸檔→還原，附屬資料夾跟著搬；刪除把 jsonl 與附屬資料夾送進資源回收筒', async () => {
  const id = '33333333-3333-4333-8333-333333333333';
  const f = writeSession(id);
  const side = path.join(path.dirname(f), id, 'subagents'); fs.mkdirSync(side, { recursive: true }); fs.writeFileSync(path.join(side, 'a.jsonl'), '{}\n');
  let c = await find(id);
  const r1 = await conv.archive(c); assert.equal(r1.sidecar, 'moved');
  c = await find(id); assert.equal(c.state, 'archived'); assert.ok(fs.existsSync(path.join(P.ARCHIVE_CONV_DIR, `${id}.files`, 'subagents', 'a.jsonl')));
  await conv.restore(c);
  c = await find(id); assert.equal(c.state, 'recent'); assert.ok(fs.existsSync(path.join(P.PROJECTS_DIR, FOLDER, id, 'subagents', 'a.jsonl')));
  // 原位置已有同 id → 拒絕覆蓋
  fs.mkdirSync(P.ARCHIVE_CONV_DIR, { recursive: true });
  const dup = path.join(P.ARCHIVE_CONV_DIR, `${id}.jsonl`); fs.copyFileSync(c.file, dup);
  await assert.rejects(conv.restore({ ...c, state: 'archived', file: dup }), /未覆蓋/);
  fs.rmSync(dup);
  // 注入假的資源回收筒（用刪檔模擬）
  const sent = [];
  const r2 = await conv.remove(c, { recycle: async (p) => { sent.push(p); fs.rmSync(p, { recursive: true, force: true }); } });
  assert.deepEqual(sent, [c.file, path.join(P.PROJECTS_DIR, FOLDER, id)]);
  assert.equal(r2.sidecar, 'removed');
  assert.equal(await find(id), undefined, '刪除後 App 不再列出');
});

test('conversations：v1 回收區當已歸檔列出，absorbTrash 收進歸檔（保留帶資料夾名的檔名），可還原到原專案', async () => {
  const id = '77777777-7777-4777-8777-777777777777';
  fs.mkdirSync(P.TRASH_DIR, { recursive: true });
  const src = path.join(P.TRASH_DIR, `${FOLDER}__${id}.jsonl`);
  fs.writeFileSync(src, JSON.stringify({ type: 'ai-title', aiTitle: '沒有 cwd 的舊對話', sessionId: id }) + '\n'); // 沒有 cwd：還原只能靠檔名
  fs.mkdirSync(src.replace(/\.jsonl$/, '.files'), { recursive: true });
  let c = await find(id); assert.equal(c.state, 'archived'); assert.equal(c.folder, FOLDER);
  assert.equal(await conv.absorbTrash(), 1);
  const dst = path.join(P.ARCHIVE_CONV_DIR, `${FOLDER}__${id}.jsonl`);
  assert.ok(fs.existsSync(dst) && fs.existsSync(dst.replace(/\.jsonl$/, '.files')) && !fs.existsSync(src));
  c = await find(id); assert.equal(c.state, 'archived'); assert.equal(c.folder, FOLDER);
  await conv.restore(c);
  c = await find(id); assert.equal(c.state, 'recent'); assert.equal(c.file, path.join(P.PROJECTS_DIR, FOLDER, `${id}.jsonl`));
});

test('conversations：sendToRecycleBin 依平台分流（macOS 用 /usr/bin/trash，沒有就退回 Finder；其他平台拒絕、絕不真刪）', async () => {
  const f = path.join(HOME, '分流測試.txt'); fs.writeFileSync(f, 'x');
  const calls = []; const run = async (cmd, args) => { calls.push([cmd, args]); };
  // 本機有沒有 /usr/bin/trash 不能看真的檔案系統（只有 macOS 15 起才有），一律注入
  await conv.sendToRecycleBin(f, { platform: 'darwin', run, hasBin: async () => true });
  assert.deepEqual(calls.at(-1), [conv.MAC_TRASH_BIN, [f]]);
  await conv.sendToRecycleBin(f, { platform: 'darwin', run, hasBin: async (p) => p !== conv.MAC_TRASH_BIN });
  assert.equal(calls.at(-1)[0], '/usr/bin/osascript');
  assert.equal(calls.at(-1)[1].at(-1), f, '路徑當參數傳，不拼進 AppleScript');
  await assert.rejects(conv.sendToRecycleBin(path.join(HOME, '沒有這個檔.txt'), { platform: 'darwin', run }), /不存在/);
  await assert.rejects(conv.sendToRecycleBin(f, { platform: 'darwin', run: async () => { throw new Error('boom'); } }), /垃圾桶失敗/);
  await conv.sendToRecycleBin(f, { platform: 'win32', run });
  assert.equal(calls.at(-1)[0], 'powershell.exe');
  const n = calls.length;
  await assert.rejects(conv.sendToRecycleBin(f, { platform: 'linux', run }), new RegExp(conv.RECYCLE_UNSUPPORTED));
  assert.equal(calls.length, n); assert.ok(fs.existsSync(f), '不支援的平台不動檔案');
  fs.rmSync(f);
});

// 會在真的資源回收筒／垃圾桶留下一個測試檔，預設略過；要驗時帶 CC_TEST_RECYCLE=1
test('conversations：sendToRecycleBin 真的送進系統回收區（檔案消失）', { skip: !['win32', 'darwin'].includes(process.platform) || !process.env.CC_TEST_RECYCLE }, async () => {
  const f = path.join(HOME, '資源回收筒測試 可刪.txt'); fs.writeFileSync(f, 'x');
  await conv.sendToRecycleBin(f);
  assert.equal(fs.existsSync(f), false);
  await assert.rejects(conv.sendToRecycleBin(f), /不存在/);
});

test('conversations：改名 append custom-title 且不改 mtime', async () => {
  const id = '44444444-4444-4444-8444-444444444444';
  const f = writeSession(id);
  const before = fs.statSync(f).mtimeMs;
  await conv.rename(await find(id), '新名字\n含換行');
  assert.equal((await find(id)).title, '新名字 含換行');
  assert.ok(Math.abs(fs.statSync(f).mtimeMs - before) < 5);
});

test('scanAll：排序與「幾分鐘前」看最後一次送出訊息；claude 補寫的記錄、通知、工具結果不會把舊對話頂上去', async () => {
  const cwd = path.join(HOME, 'work', '排序');
  const say = (id, ts, content) => ({ type: 'user', sessionId: id, cwd, timestamp: ts, message: { role: 'user', content } });
  const ts5 = '2026-10-05T00:00:00Z';
  const a = 'aaaaaaaa-0000-4000-8000-00000000000a', b = 'bbbbbbbb-0000-4000-8000-00000000000b', c = 'cccccccc-0000-4000-8000-00000000000c';
  writeSession(b, { cwd, lines: [say(b, '2026-10-02T00:00:00Z', '第二個對話的問題')] });
  // a：檔案最後寫、mtime 最新，但 10-01 之後使用者沒再說話
  writeSession(a, { cwd, lines: [
    { type: 'system', subtype: 'away_summary', sessionId: a, timestamp: ts5, content: '離開期間的摘要' },
    say(a, ts5, '<task-notification><task-id>x</task-id></task-notification>'),
    { ...say(a, ts5, [{ type: 'text', text: '技能內容' }]), isMeta: true },
    { ...say(a, ts5, [{ type: 'tool_result', tool_use_id: 't0', content: 'ok' }]), toolUseResult: {} },
    { type: 'assistant', sessionId: a, timestamp: ts5, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't0', name: 'Bash', input: {} }] } },
    { type: 'cost-state', sessionId: a }, { type: 'last-prompt', lastPrompt: '舊', sessionId: a },
  ] });
  const mine = async () => (await conv.scanAll()).filter((s) => s.projectCwd === cwd);
  let list = await mine();
  assert.deepEqual(list.map((s) => s.id), [b, a]);
  assert.equal(list[1].activeAt, Date.parse('2026-10-01T00:00:00Z'));
  assert.equal(list[1].preview, '好的', '預覽略過 [tool_use: …]，取最後一句話');
  // c：工具輸出塞滿檔尾讀取範圍 → 冷快取時要整檔往回找到真正的提問
  const work = (n, ts) => Array.from({ length: n }, (_, i) => [
    { type: 'assistant', sessionId: c, timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w' + i, name: 'Bash', input: {} }] } },
    { ...say(c, ts, [{ type: 'tool_result', tool_use_id: 'w' + i, content: 'x'.repeat(4000) }]), toolUseResult: {} },
  ]).flat().map((r) => JSON.stringify(r) + '\n').join('');
  const fc = writeSession(c, { cwd, lines: [say(c, '2026-10-03T00:00:00Z', '長回合的問題')] });
  fs.appendFileSync(fc, work(40, '2026-10-03T00:30:00Z'));
  const at = async () => (await mine()).find((s) => s.id === c).activeAt;
  assert.equal(await at(), Date.parse('2026-10-03T00:00:00Z'));
  fs.appendFileSync(fc, JSON.stringify({ type: 'cost-state', sessionId: c }) + '\n');
  assert.equal(await at(), Date.parse('2026-10-03T00:00:00Z'), '只長了一點：沿用上次找到的');
  fs.appendFileSync(fc, JSON.stringify(say(c, '2026-10-06T00:00:00Z', '再問一次')) + '\n' + work(40, '2026-10-06T00:30:00Z'));
  assert.equal(await at(), Date.parse('2026-10-06T00:00:00Z'), '一次長超過檔尾範圍：重新整檔找，不能沿用舊值');
  list = await mine();
  assert.deepEqual(list.map((s) => s.id), [c, b, a]);
});

test('paths.safePath：擋穿越、允許根內', () => {
  const root = path.join(HOME, 'kb'); fs.mkdirSync(root, { recursive: true });
  assert.ok(P.safePath(path.join(root, 'a.md'), [root]));
  assert.equal(P.safePath(path.join(root, '..', 'x.md'), [root]), null);
  assert.equal(P.safePath('C:\\Windows\\win.ini', [root]), null);
});

test('frontmatter：換行無法偽造欄位，往返一致', () => {
  const out = fm.serialize({ title: '壞標題\nsessionId: hacked', keywords: ['a, b', 'c'] }, '# 本文\n');
  const { data, body } = fm.parse(out);
  assert.equal(data.sessionId, undefined); assert.equal(data.title, '壞標題 sessionId: hacked');
  assert.deepEqual(data.keywords, ['a， b', 'c']); assert.equal(body, '# 本文\n');
});

test('knowledge：INDEX、相關、重複、save 會備份並限制範圍', async () => {
  fs.mkdirSync(P.TECH_KB_DIR, { recursive: true });
  fs.writeFileSync(path.join(P.TECH_KB_DIR, 'SQLite 資料庫檔損壞診斷與修復_技術筆記.md'), fm.serialize({ title: 'SQLite 資料庫檔損壞診斷', keywords: ['SQLite', 'WAL', 'corrupt'], summary: '資料庫檔壞掉怎麼修' }, '# x\n'));
  fs.writeFileSync(path.join(P.TECH_KB_DIR, 'CSS Grid 版面對齊與欄寬分配_技術筆記.md'), '# CSS Grid 版面對齊與欄寬分配\n');
  fs.writeFileSync(path.join(P.TECH_KB_DIR, 'CSS Grid 版面對齊與列高分配_技術筆記.md'), '# CSS Grid 版面對齊與列高分配\n');
  const n = await kb.rebuildIndex(); assert.equal(n, 3);
  const idx = fs.readFileSync(path.join(P.TECH_KB_DIR, 'INDEX.md'), 'utf8');
  assert.match(idx, /SQLite, WAL, corrupt ｜ 資料庫檔壞掉怎麼修/);
  const items = await kb.list(['tech']);
  const rel = kb.related(items, 'SQLite WAL 資料庫檔壞掉');
  assert.match(rel[0].title, /SQLite/);
  assert.equal(kb.duplicates(items).length, 1);
  const f = items[0].file;
  await kb.save(f, '# 改過\n');
  assert.equal(fs.readdirSync(P.BACKUP_DIR).length, 1);
  await assert.rejects(kb.save(path.join(HOME, 'outside.md'), 'x'), /範圍/);
});

test('knowledge.enrich：只補缺欄位的筆記、筆記本身不動、寫旁存檔並更新 INDEX', async () => {
  const f = path.join(P.TECH_KB_DIR, 'Node 原生模組免編譯_技術筆記.md');
  const original = '# Node 原生模組免編譯\n\n本文內容\n';
  fs.writeFileSync(f, original);
  const prompts = [];
  const r = await kb.enrich({ run: async (p) => { prompts.push(p); return '```json\n{"keywords":["node-pty","N-API","prebuilt"],"summary":"免編譯選型"}\n```'; } });
  assert.ok(r.total >= 1); assert.equal(r.failed, 0);
  assert.equal(fs.readFileSync(f, 'utf8'), original, '筆記內容不變');
  const it = (await kb.list(['tech'])).find((x) => x.file === f);
  assert.deepEqual(it.keywords, ['node-pty', 'N-API', 'prebuilt']); assert.equal(it.summary, '免編譯選型');
  const idx = fs.readFileSync(path.join(P.TECH_KB_DIR, 'INDEX.md'), 'utf8');
  assert.match(idx, /\(<Node 原生模組免編譯_技術筆記\.md>\) ｜ node-pty, N-API, prebuilt ｜ 免編譯選型/);
  assert.ok(!prompts.some((p) => p.includes('資料庫檔壞掉怎麼修')), '已有 keywords+summary 的筆記不重跑');
  // hook：用同一份 INDEX 實跑，命中才輸出
  const { execFileSync } = await import('node:child_process');
  const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'knowledge', 'claude', 'scripts', 'tech-kb-hint.cjs');
  if (fs.existsSync(hook)) {
    const runHook = (prompt) => execFileSync(process.execPath, [hook], { input: JSON.stringify({ prompt }), env: { ...process.env, CC_HOME: HOME }, encoding: 'utf8' });
    assert.match(runHook('node-pty 在 Windows 要怎麼裝才不用編譯'), /Node 原生模組免編譯/);
    assert.equal(runHook('今天天氣如何'), '');
    assert.equal(runHook('/compact'), '');
  }
});

test('pty：--session-id 預先指定、resume 帶 -r、/clear 偵測後重綁新檔', async () => {
  const calls = []; const events = [];
  const fake = (bin, args, opts) => { calls.push({ args, opts }); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; };
  const tm = new TermManager({ spawnFn: fake, onEvent: (t, ev) => events.push(ev) });
  const t = tm.start({ cwd: CWD, model: 'opus', effort: 'high', prefill: 'hi' });
  // argv 細節在 agents.test.js（launch()）；這裡只確認 TermManager 原樣交出 adapter 給的 bin／args，cwd 是退回後的那個
  const claude = (await import('../core/agents/index.js')).get('claude');
  const want = (o) => claude.launch(o);
  assert.deepEqual(calls[0].args, want({ mode: 'new', sessionId: t.sessionId, cwd: CWD, model: 'opus', effort: 'high', prefill: 'hi' }).args);
  const r = tm.start({ sessionId: 'abc', cwd: path.join(HOME, 'nope') });
  assert.deepEqual(calls[1].args, want({ mode: 'resume', sessionId: 'abc', cwd: os.homedir() }).args); assert.equal(r.cwd, os.homedir(), '不存在的 cwd 退回家目錄');
  assert.equal(calls[1].opts.cwd, os.homedir());
  // 方向鍵序列不應觸發；完整 /clear + Enter 才觸發
  tm.write(t.id, '/cl\x1b[Dear\r'); assert.equal(t.clearedFrom, null);
  // 動作按鈕送 /clear 後終端會插入焦點回報 ESC[I 再送 Enter；焦點回報不能清掉這行
  tm.write(t.id, '/clear'); tm.write(t.id, '\x1b[I'); tm.write(t.id, '\r'); assert.equal(t.clearedFrom, t.sessionId);
  const old = t.sessionId; const newId = '55555555-5555-4555-8555-555555555555';
  await new Promise((res) => setTimeout(res, 50));
  writeSession(newId);
  await new Promise((res) => setTimeout(res, 2000));
  assert.equal(t.sessionId, newId);
  const ev = events.find((e) => e.t === 'rebind'); assert.equal(ev.from, old);
  tm.killAll();
});

test('pty：claude 在舊檔尾寫 continued-in → 分頁跟到最後一筆新 session；沒有標記不動', async () => {
  const events = [];
  const fake = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  const tm = new TermManager({ spawnFn: fake, onEvent: (t, ev) => events.push(ev) });
  const a = '66666666-6666-4666-8666-666666666661', b = '66666666-6666-4666-8666-666666666662', c = '66666666-6666-4666-8666-666666666663';
  writeSession(a); writeSession(b); writeSession(c);
  const t = tm.start({ sessionId: a, cwd: CWD });
  tm.noteFileChange(a); await new Promise((res) => setTimeout(res, 600));
  assert.equal(t.sessionId, a, '沒有 continued-in 不重綁');
  // a → b → c 連續接續，收尾記錄（cost-state）可能寫在 continued-in 之後
  writeSession(a, { lines: [{ type: 'continued-in', sessionId: a, continuedInSessionId: b }, { type: 'cost-state', sessionId: a }] });
  writeSession(b, { lines: [{ type: 'continued-in', sessionId: b, continuedInSessionId: c }] });
  tm.noteFileChange(a); await new Promise((res) => setTimeout(res, 600));
  assert.equal(t.sessionId, c);
  assert.deepEqual(events.filter((e) => e.t === 'rebind').map((e) => [e.from, e.sessionId, e.reason]), [[a, c, 'continued']]);
  tm.killAll();
});

// /clear 開出的新檔（照實際檔案）：mode、session-owner、derived-from（via clear），之後才有訊息。head:false＝derived-from 在訊息之後（compact 那種）
function writeClearChild(id, from, { via = 'clear', head = true, extra = [], cwd = CWD } = {}) {
  const dir = path.join(P.PROJECTS_DIR, P.folderOf(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const derived = { type: 'derived-from', v: 1, sessionId: id, sessions: [{ type: 'claude_code_session', id: from, via }, ...extra] };
  const user = { type: 'user', sessionId: id, cwd, timestamp: '2026-10-02T00:00:00Z', message: { role: 'user', content: '新的開始' } };
  const rows = [{ type: 'mode', sessionId: id }, { type: 'session-owner', sessionId: id }, ...(head ? [derived, user] : [user, derived])];
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return f;
}
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

test('claude store.clearedFrom：只認檔頭、訊息之前的 derived-from via clear；剛建的檔未定', async () => {
  const store = (await import('../core/agents/index.js')).get('claude').store;
  const old = '77777777-7777-4777-8777-777777777770';
  assert.deepEqual(await store.clearedFrom(writeClearChild('77777777-7777-4777-8777-777777777771', old)), { from: old, settled: true });
  // 實際檔案：sessions 可能另帶 compact 祖先，取 via clear 那個
  assert.deepEqual(await store.clearedFrom(writeClearChild('77777777-7777-4777-8777-777777777776', old, { extra: [{ type: 'claude_code_session', id: old, via: 'compact' }] })), { from: old, settled: true });
  assert.deepEqual(await store.clearedFrom(writeClearChild('77777777-7777-4777-8777-777777777772', old, { via: 'compact' })), { from: null, settled: true });
  assert.deepEqual(await store.clearedFrom(writeClearChild('77777777-7777-4777-8777-777777777773', old, { head: false })), { from: null, settled: true }, '訊息之後才出現的不算');
  assert.deepEqual(await store.clearedFrom(writeSession('77777777-7777-4777-8777-777777777774')), { from: null, settled: true });
  // 剛建、最後一行還沒寫完：未定
  const f = path.join(P.PROJECTS_DIR, FOLDER, '77777777-7777-4777-8777-777777777775.jsonl');
  fs.writeFileSync(f, '{"type":"mode"}\n{"type":"derived-fr');
  assert.deepEqual(await store.clearedFrom(f), { from: null, settled: false });
  assert.equal(await store.clearedFrom(path.join(P.PROJECTS_DIR, FOLDER, 'nope.jsonl')), null);
});

test('pty：/clear 沒追到按鍵（補全選單選的）→ 新檔 derived-from 指向舊 id 就重綁；別人的、還沒寫完的不誤綁', async () => {
  const events = [];
  const fake = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  const tm = new TermManager({ spawnFn: fake, onEvent: (t, ev) => events.push(ev) });
  const a = '88888888-8888-4888-8888-888888888881', b = '88888888-8888-4888-8888-888888888882';
  const other = '88888888-8888-4888-8888-888888888883', x = '88888888-8888-4888-8888-888888888884';
  writeSession(a); writeSession(b);
  const ta = tm.start({ sessionId: a, cwd: CWD }); const tb = tm.start({ sessionId: b, cwd: CWD });
  // 補全選單選 /clear：行緩衝只有 "/cl"，按鍵偵測不會觸發
  tm.write(ta.id, '/cl\r'); assert.equal(ta.clearedFrom, null);
  // 不相干的新檔（從沒開著的 x 清出來）：不動任何分頁
  writeClearChild(other, x); tm.noteFileChange(other); await sleep(500);
  assert.equal(ta.sessionId, a); assert.equal(tb.sessionId, b);
  // 剛建、還沒寫到 derived-from：先不判定，下一次寫入再看
  const child = '88888888-8888-4888-8888-888888888885';
  fs.writeFileSync(path.join(P.PROJECTS_DIR, FOLDER, `${child}.jsonl`), JSON.stringify({ type: 'mode', sessionId: child }) + '\n');
  tm.noteFileChange(child); await sleep(500);
  assert.equal(ta.sessionId, a);
  writeClearChild(child, a); tm.noteFileChange(child); await sleep(500);
  assert.equal(ta.sessionId, child, 'a 的分頁跟到 /clear 開的新檔'); assert.equal(tb.sessionId, b);
  // 與追按鍵的 /clear 重綁同一種事件（不帶 reason：前端提示、自動歸檔照舊）
  assert.deepEqual(events.filter((e) => e.t === 'rebind').map((e) => [e.from, e.sessionId, e.reason]), [[a, child, undefined]]);
  tm.noteFileChange(child); await sleep(500);
  assert.equal(events.filter((e) => e.t === 'rebind').length, 1, '同一檔再寫入不重複重綁');
  tm.killAll();
});

test('pty：追按鍵的 /clear 監看不搶別的分頁 /clear 出來的新檔；兩條路同時到只重綁一次', async () => {
  const events = [];
  const fake = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  const tm = new TermManager({ spawnFn: fake, onEvent: (t, ev) => events.push(ev) });
  const a = '99999999-9999-4999-8999-999999999991', stranger = '99999999-9999-4999-8999-999999999992';
  const theirs = '99999999-9999-4999-8999-999999999993', mine = '99999999-9999-4999-8999-999999999994';
  writeSession(a);
  const t = tm.start({ sessionId: a, cwd: CWD });
  tm.write(t.id, '/clear\r'); assert.equal(t.clearedFrom, a);
  await sleep(50);
  writeClearChild(theirs, stranger); // 先出現、但寫明是別的 session 清出來的
  await sleep(1500);
  assert.equal(t.sessionId, a, '不綁到別人的新檔');
  writeClearChild(mine, a); tm.noteFileChange(mine); // 監看與檔頭兩條路都會找到它
  await sleep(1500);
  assert.equal(t.sessionId, mine); assert.equal(t.clearedFrom, null);
  assert.deepEqual(events.filter((e) => e.t === 'rebind').map((e) => [e.from, e.sessionId]), [[a, mine]]);
  tm.killAll();
});

test('pty：分頁啟動前就有的 clear-child 被寫入（另一個分頁關掉時補寫收尾）→ 不重綁開著舊對話的分頁；別家 agent 的檔不讀', async () => {
  const events = [];
  const fake = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
  const tm = new TermManager({ spawnFn: fake, onEvent: (t, ev) => events.push(ev) });
  const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', child = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  writeSession(a); writeClearChild(child, a);
  await sleep(20);
  const t = tm.start({ sessionId: a, cwd: CWD }); // 重開 App 後開舊對話；child 是之前 /clear 出來的
  // 別家 agent 的檔變動：不讀 claude 的存檔、不排檢查
  tm.noteFileChange(child, 'codex'); assert.equal(tm.clearChecks.size, 0);
  fs.appendFileSync(path.join(P.PROJECTS_DIR, FOLDER, `${child}.jsonl`), JSON.stringify({ type: 'cost-state', sessionId: child }) + '\n');
  tm.noteFileChange(child, 'claude'); await sleep(500);
  assert.equal(t.sessionId, a, '不是這個分頁 /clear 的');
  assert.equal(events.filter((e) => e.t === 'rebind').length, 0);
  tm.killAll();
});

test('claude 標題退路：/clear 後還沒打字＝不拿 <local-command-caveat>、<command-name>、背景通知當標題；打了第一句就用它', async () => {
  const store = (await import('../core/agents/index.js')).get('claude').store;
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  const u = (content, extra = {}) => ({ type: 'user', sessionId: id, cwd: CWD, timestamp: '2026-10-02T00:00:00Z', message: { role: 'user', content }, ...extra });
  const f = path.join(P.PROJECTS_DIR, FOLDER, `${id}.jsonl`);
  const rows = [
    { type: 'mode', sessionId: id },
    { type: 'derived-from', v: 1, sessionId: id, sessions: [{ type: 'claude_code_session', id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb0', via: 'clear' }] },
    u('<local-command-caveat>The command below was run directly in Claude Code</local-command-caveat>', { isMeta: true }),
    u('<command-name>/clear</command-name>\n            <command-message>clear</command-message>'),
    u('<task-notification>\n<task-id>x</task-id>\n<summary>Monitor event</summary>'),
  ];
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const r1 = await store.parse(f);
  assert.equal(r1.title, '新對話'); assert.equal(r1.titleSource, 'id');
  fs.appendFileSync(f, JSON.stringify(u('幫我看分頁名稱')) + '\n');
  const r2 = await store.parse(f);
  assert.equal(r2.title, '幫我看分頁名稱');
  // claude 寫出 ai-title 後以它為準（分頁與側欄跟著清單更新）
  fs.appendFileSync(f, JSON.stringify({ type: 'ai-title', aiTitle: '分頁名稱更新', sessionId: id }) + '\n');
  assert.equal((await store.parse(f)).title, '分頁名稱更新');
});

test('jobs：進度、互斥、取消', async () => {
  const seen = [];
  const jm = new JobManager({ onEvent: (j) => seen.push(j.status) });
  const j1 = jm.start({ kind: 'x', label: 'L', key: 'k' }, ({ signal, progress }) => new Promise((res, rej) => { progress('a', 10); signal.addEventListener('abort', () => rej(Object.assign(new Error('c'), { code: 'ABORTED' }))); }));
  const j2 = jm.start({ kind: 'x', label: 'L', key: 'k' }, async () => 1);
  assert.equal(j1.id, j2.id, '同 key 互斥');
  assert.ok(jm.cancel(j1.id)); assert.equal(jm.get(j1.id).status, 'cancelled');
  const j3 = jm.start({ kind: 'y', label: 'L' }, async () => 42);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(jm.get(j3.id).result, 42);
});

test('按鍵型動作 b-mode（#66）：只送 Shift+Tab、沒有文字、預設釘選；使用者自訂動作不能帶 key', async () => {
  const { BUILTIN_ACTIONS, DEFAULT_PINS } = await import('../core/actions.js');
  const m = BUILTIN_ACTIONS.find((a) => a.id === 'b-mode');
  assert.ok(m, '有內建動作 b-mode');
  // #77：key 改成 canonical 按鍵名，序列在 agent 的 TuiProfile（claude：Shift+Tab＝\x1b[Z，位元組不變）
  assert.deepEqual([m.name, m.group, m.key, m.text], ['切換模式', '對話', 'cycleMode', undefined]);
  assert.equal((await import('../core/agents/claude/tui.js')).TUI.keys.cycleMode, '\x1b[Z');
  assert.ok(m.icon, '有圖示');
  assert.ok(DEFAULT_PINS.includes('b-mode'), '還沒存過 pins 的人預設釘選');
  assert.ok(BUILTIN_ACTIONS.filter((a) => a.key).every((a) => !a.text), '按鍵型動作不帶文字');
  const st = normalizeState({ actions: [{ name: 'k', text: 'hi', key: '\x1b[Z' }, { name: 'only-key', key: '\x1b[Z' }] });
  assert.equal(st.actions.length, 1, '只有 key 沒有文字的自訂動作丟掉');
  assert.ok(!('key' in st.actions[0]), '自訂動作的 key 不保留');
});

test('migrate：v1 模板與小技巧轉成動作、只跑一次', async () => {
  fs.mkdirSync(P.DATA_DIR, { recursive: true });
  fs.writeFileSync(P.LEGACY_PREFS, JSON.stringify({ templates: [{ name: '建置版本', prompt: '請幫我建置' }], favCwds: ['C:\\x'], theme: 'light', model: 'opus' }));
  fs.writeFileSync(P.TIPS_FILE, JSON.stringify({ tips: [{ id: 't1', cat: '指令', when: '看 issue', copy: 'gh issue view <票號>' }] }));
  const { migrateV1 } = await import('../core/migrate.js');
  const r = await migrateV1(); assert.equal(r.actions, 2);
  const st = await state.get(); const se = await settings.get();
  assert.ok(st.actions.find((a) => a.name === '建置版本'));
  assert.equal(st.actions.find((a) => a.name === '看 issue').submit, false);
  assert.deepEqual(st.favCwds, ['C:\\x']); assert.equal(se.theme, 'light'); assert.equal(se.agents.claude.toolModel, 'opus'); // v1 的 model＝AI 工具模型（#116 起在 agents.claude）
  assert.equal((await migrateV1()).skipped, true);
});

// ── 待辦（ISSUES.md）與「📌 接續」──
const { ISSUES_14, TABLE_14 } = await import('./fixtures.js');

test('issues：14 條示範待辦逐列與表格一致、統計分三類', async () => {
  const iss = await import('../core/issues.js');
  const items = iss.parseIssues(ISSUES_14);
  assert.deepEqual(items.map((x) => [x.id.slice(5), x.owner, x.kind, x.status]), TABLE_14);
  const s = iss.stats(items);
  assert.deepEqual([s.total, s.open, s.me, s.claude, s.ext], [14, 14, 5, 4, 5]);
  const d9 = items.find((x) => x.id === 'DEMO-09');
  assert.equal(d9.ownerName, '設計師'); assert.equal(d9.doneWhen, '設計師回覆已交付');
  assert.equal(items.find((x) => x.id === 'DEMO-02').blockedBy, 'DEMO-01');
  assert.equal(items.find((x) => x.id === 'DEMO-01').next, '`git push origin main`');
});

test('issues：同 id 多行以後面為準、缺欄位沿用前面；非 issue 行不誤判', async () => {
  const iss = await import('../core/issues.js');
  const items = iss.parseIssues('- [ ] ab-1 〔我〕〔bug〕閃退｜優先：高\n- [x] AB-1\n- [ ] 沒有編號的一般清單\n- [ ] AB-12x 不是編號\n* [~] AB-2 〔審稿者〕回報｜備註文字');
  assert.equal(items.length, 2);
  assert.deepEqual([items[0].id, items[0].status, items[0].title, items[0].priority, items[0].owner], ['AB-1', 'done', '閃退', '高', 'me']);
  assert.deepEqual([items[1].status, items[1].owner, items[1].ownerName, items[1].note], ['doing', 'ext', '審稿者', '備註文字']);
});

test('issues：「結論」欄解析成 result，不併進 note', async () => {
  const iss = await import('../core/issues.js');
  const [it] = iss.parseIssues('- [x] AB-1 〔Claude〕〔bug〕閃退｜優先：高｜結論：改用原子寫入，見 commit 訊息｜其他');
  assert.deepEqual([it.result, it.note], ['改用原子寫入，見 commit 訊息', '其他']);
});

test('issues：行底下的「待確認」縮排區塊解析成 asks，縮排回退或下一條 issue 就結束', async () => {
  const iss = await import('../core/issues.js');
  const items = iss.parseIssues([
    '- [?] AB-3 〔我〕〔決策〕要不要合併｜下一步：回覆下方 2 個待確認',
    '  - 一般備註不算題目',
    '  - 待確認：',
    '    1. 比較對象是 A × B 嗎？',
    '       （續行併進上一題）',
    '    2) 要照步驟合併嗎？（要／先不要）',
    '- [ ] AB-4 〔Claude〕〔執行〕別的事',
    '    1. 不屬於任何待確認',
    '- [ ] AB-5 〔我〕〔決策〕縮排回退',
    '  待確認',
    '',
    '    1. 隔空行仍屬 AB-5',
    '一般段落（縮排回退）',
    '    1. 區塊已結束',
  ].join('\r\n'));
  assert.deepEqual(items.map((i) => [i.id, i.asks.map(({ text, options }) => ({ text, options }))]), [
    ['AB-3', [{ text: '比較對象是 A × B 嗎？ （續行併進上一題）', options: [] }, { text: '要照步驟合併嗎？', options: ['要', '先不要'] }]],
    ['AB-4', []],
    ['AB-5', [{ text: '隔空行仍屬 AB-5', options: [] }]],
  ]);
  assert.equal(iss.parseIssues('- [ ] AB-1 x\n  - 待確認：\n    1. Q\n- [x] AB-1')[0].asks[0].text, 'Q', '同 id 後行沒有區塊時沿用前面的待確認');
});

test('issues：待確認的代號方案、預設、已回覆；驗證中的 issue 每題補 符合／不符合／沒測到', async () => {
  const iss = await import('../core/issues.js');
  const [a, b] = iss.parseIssues([
    '- [?] T-003 〔Claude〕〔執行〕框架減半｜下一步：實測後回覆下方第 3～4 題',
    '  - 待確認：',
    '    1. 〔GAP-1／S1〕舊測試怎麼處理（A 改用 4-2 的 Line_5V5 複本跑同一組斷言／B 4-1、4-2 兩個都跑／C 刪掉這條測試）→ B 4-1、4-2 兩個都跑（spec D12）',
    '    2. 〔GAP-2〕失去參照時（A 當成放棄／B 停在原地／C 照你另外指定）預設：A｜理由：最單純（不用新狀態）',
    '    3. 看框架變細（符合／不符合／沒測到）',
    '    4. 路徑是什麼？ 預設：工作目錄下的 ISSUES.md',
    '- [?] AB-1 〔我〕〔決策〕要不要｜下一步：回覆下方 1 個待確認',
    '  - 待確認：',
    '    1. 照流程 A → B 走嗎？（是／否）',
  ].join('\n'));
  const V = ['符合', '不符合', '沒測到'];
  assert.deepEqual(a.asks[0].options, ['A 改用 4-2 的 Line_5V5 複本跑同一組斷言', 'B 4-1、4-2 兩個都跑', 'C 刪掉這條測試'], '決策題不補驗證三選項');
  assert.deepEqual([a.asks[0].answerOpt, a.asks[0].defOpt], ['B', '']); // T-006 D25：answerOpt 只回代號
  assert.deepEqual([a.asks[1].text, a.asks[1].defOpt, a.asks[1].def], ['〔GAP-2〕失去參照時', 'A 當成放棄', 'A｜理由：最單純（不用新狀態）']);
  assert.deepEqual(a.asks[2].options, V);
  assert.deepEqual([a.asks[3].text, a.asks[3].def, a.asks[3].options], ['路徑是什麼？', '工作目錄下的 ISSUES.md', []]);
  assert.deepEqual([b.asks[0].text, b.asks[0].options, b.asks[0].answer], ['照流程 A → B 走嗎？', ['是', '否'], ''], '句中的 → 不當成已回覆');
});

test('issues：選項有巢狀括號或很長、拆不出選項仍認得「→」、一次回多題會分到各題', async () => {
  const iss = await import('../core/issues.js');
  const long = 'A ' + '我先掃出所有關卡'.repeat(9);
  const [it] = iss.parseIssues([
    '- [?] T-1 〔Claude〕〔執行〕x',
    '  - 待確認：',
    '    1. 做法（A 整關關掉／B 只在讀秒時暫停（要改關卡邏輯，範圍較大）／C 拿掉）',
    `    2. 哪些關（${long}／B 你寫編號）→ A（先逐一列出）`,
    '    3. 範圍（這是說明，不是選項）→ 照舊',
    '    4. 另一題（A 甲／B 乙）',
    '    5. 合併（A 維持／B 改）→ 4 B／5 A（spec D19）',
    '    6. 缺口（A 只改敘述、B6／B12 一併修正文字／B 補呼叫）預設：A｜理由：走不到',
  ].join('\n'));
  assert.deepEqual(it.asks[0].options, ['A 整關關掉', 'B 只在讀秒時暫停（要改關卡邏輯，範圍較大）', 'C 拿掉']);
  assert.deepEqual([it.asks[1].options.length, it.asks[1].answerOpt], [2, 'A']);
  assert.deepEqual([it.asks[2].text, it.asks[2].answer], ['範圍（這是說明，不是選項）', '照舊']);
  assert.deepEqual([it.asks[3].answer, it.asks[3].answerOpt], ['B（見第 5 題）', 'B']);
  assert.deepEqual([it.asks[4].answer, it.asks[4].answerOpt], ['A', 'A']);
  assert.deepEqual([it.asks[5].options, it.asks[5].defOpt], [['A 只改敘述、B6／B12 一併修正文字', 'B 補呼叫'], 'A 只改敘述、B6／B12 一併修正文字'], '方案說明裡的斜線不拆開');
});

test('issues.setStatus：重讀後只換那一行的符號，CRLF 與其他內容原樣、會備份', async () => {
  const iss = await import('../core/issues.js');
  const dir = path.join(HOME, 'proj-issues'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'ISSUES.md'); fs.writeFileSync(f, ISSUES_14);
  assert.equal((await iss.readDir(dir)).stats.open, 14);
  fs.appendFileSync(f, '- [ ] DEMO-15 〔Claude〕〔文件〕別的對話剛加的\r\n'); // 模擬 Claude 在 App 讀過之後又改了檔
  const r = await iss.setStatus(dir, 'demo-05', 'done');
  assert.equal(r.stats.open, 14); assert.equal(r.items.find((x) => x.id === 'DEMO-05').status, 'done');
  const before = (ISSUES_14 + '- [ ] DEMO-15 〔Claude〕〔文件〕別的對話剛加的\r\n').split('\r\n'), after = fs.readFileSync(f, 'utf8').split('\r\n');
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((l, i) => (l === before[i] ? null : l)).filter(Boolean), ['- [x] DEMO-05 〔我〕〔決策〕是否預設開啟自動更新檢查｜優先：中｜下一步：回答 是／否｜完成：有答案']);
  assert.ok(fs.readdirSync(P.BACKUP_DIR).some((n) => n.endsWith('__ISSUES.md')));
  await assert.rejects(iss.setStatus(dir, 'DEMO-99', 'done'), /找不到/);
  await assert.rejects(iss.setStatus(dir, 'DEMO-01', 'bogus'), /未知的狀態/);
  assert.equal(await iss.readDir(path.join(HOME, 'no-such-dir')), null);
});

test('issues：ISSUES-archive.md 的已結案條目併進 readDir（標 archived），改回未完成就整組搬回 ISSUES.md', async () => {
  const iss = await import('../core/issues.js');
  const dir = path.join(HOME, 'proj-archive'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'ISSUES.md'), a = path.join(dir, 'ISSUES-archive.md');
  fs.writeFileSync(f, '- [ ] AR-03 〔我〕〔執行〕還開著\n- [ ] AR-02 〔我〕〔執行〕兩邊都有時以這裡為準\n');
  fs.writeFileSync(a, '# ISSUES 歸檔\n\n- [x] AR-01 〔Claude〕〔bug〕舊的｜結論：修好了\n  - 待確認：\n    1. 看過了嗎（是／否）→ 是\n- [x] AR-02 〔Claude〕〔bug〕舊版\n');
  let r = await iss.readDir(dir);
  assert.deepEqual(r.items.map((x) => [x.id, x.status, !!x.archived]), [['AR-01', 'done', true], ['AR-03', 'todo', false], ['AR-02', 'todo', false]]);
  assert.equal(r.items[0].result, '修好了');
  assert.equal(r.stats.open, 2); assert.equal(r.stats.closed, 1);
  assert.match(iss.readAllText(dir), /AR-01[\s\S]*AR-03/, '歸檔在前、ISSUES.md 在後');
  r = await iss.setStatus(dir, 'AR-01', 'cancel');
  assert.match(fs.readFileSync(a, 'utf8'), /- \[-\] AR-01/, '結案狀態之間切換就地改');
  r = await iss.setStatus(dir, 'AR-01', 'todo');
  assert.ok(!/AR-01/.test(fs.readFileSync(a, 'utf8')), '改回未完成就從歸檔拿掉');
  assert.match(fs.readFileSync(f, 'utf8'), /- \[ \] AR-01 〔Claude〕〔bug〕舊的｜結論：修好了\n  - 待確認：\n    1\. 看過了嗎（是／否）→ 是\n$/, '整組附加在 ISSUES.md 檔尾');
  assert.equal(r.items.find((x) => x.id === 'AR-01').archived, undefined);
  fs.rmSync(a);
  assert.equal((await iss.readDir(dir)).items.length, 3, '歸檔刪掉後快取跟著更新');
});

test('issues.upsertSpecTicket：沒檔就建、待確認區塊、同編號只換 spec 欄、CRLF 原樣', async () => {
  const iss = await import('../core/issues.js');
  const dir = path.join(HOME, 'proj-spec'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'ISSUES.md');
  const a = await iss.upsertSpecTicket(dir, { id: 'T-001', title: '匯出｜整年', spec: 'docs\\specs\\T-001_匯出.md', acCount: 4, asks: ['要背景處理嗎：目前先照 AI 建議「要」（維持／要改）'] });
  assert.equal(a.created, true);
  let items = (await iss.readDir(dir)).items;
  assert.equal(items.length, 1);
  const it = items[0];
  assert.deepEqual([it.id, it.status, it.owner, it.kind, it.title, it.spec], ['T-001', 'wait', 'claude', '執行', '匯出 整年', 'docs/specs/T-001_匯出.md']);
  assert.match(it.next, /回覆下方 1 個待確認/); assert.match(it.doneWhen, /4 條 AC/);
  assert.deepEqual(it.asks[0].options, ['維持', '要改']);
  // 規格階段已照 AI 建議定案的題（帶「→」）不算要回覆：全都定案時狀態不是 [?]、下一步不叫人回覆，題目仍留著可推翻
  const dir2 = path.join(HOME, 'proj-spec-settled'); fs.mkdirSync(dir2, { recursive: true });
  await iss.upsertSpecTicket(dir2, { id: 'T-002', title: 'x', spec: 'docs/specs/T-002_x.md', asks: ['D1 匯出格式（A csv／B xlsx）→ B（規格階段照 AI 建議定案）', 'D2 要背景處理嗎：照 AI 建議「要」（維持／要改）→ 維持（規格階段照 AI 建議定案）'] });
  const t2 = (await iss.readDir(dir2)).items[0];
  assert.equal(t2.status, 'todo'); assert.doesNotMatch(t2.next, /待確認/);
  assert.deepEqual(t2.asks.map((q) => [q.answerOpt, iss.askPending(q)]), [['B', false], ['維持', false]]);
  await iss.upsertSpecTicket(dir2, { id: 'T-003', title: 'y', spec: 'docs/specs/T-003_y.md', asks: ['D1 匯出格式（A csv／B xlsx）→ B（規格階段照 AI 建議定案）', '還沒定的（是／否）'] });
  const t3 = (await iss.readDir(dir2)).items[1];
  assert.equal(t3.status, 'wait'); assert.match(t3.next, /回覆下方 1 個待確認/);
  // 全自動開發先套用的缺口題：answer 仍為空、標 settled，不算要回覆
  const g = iss.askOf('GAP-1 x（A 甲／B 乙）預設：A｜理由：一句話｜已自動套用');
  assert.deepEqual([g.answer, g.settled, iss.askPending(g)], ['', true, false]);
  // 已有同編號（CRLF 檔）：不另開，只補／換 spec 欄
  fs.writeFileSync(f, '# ISSUES\r\n- [ ] CC-18 〔我〕〔驗證〕舊的｜優先：高\r\n- [x] CC-19 〔Claude〕〔執行〕別的\r\n');
  const b = await iss.upsertSpecTicket(dir, { id: 'cc-18', title: 'x', spec: 'docs/specs/CC-18_a.md' });
  assert.equal(b.created, false);
  await iss.upsertSpecTicket(dir, { id: 'CC-18', title: 'x', spec: 'docs/specs/CC-18_b.md' });
  assert.equal(fs.readFileSync(f, 'utf8'), '# ISSUES\r\n- [ ] CC-18 〔我〕〔驗證〕舊的｜優先：高｜spec：docs/specs/CC-18_b.md\r\n- [x] CC-19 〔Claude〕〔執行〕別的\r\n');
  assert.ok((await iss.upsertSpecTicket(dir, { id: '../x', spec: 'a.md' })).skipped);
  // 開發的 Claude 在路徑後面補註：路徑只取到 .md，補註進 note
  const p = iss.parseIssueLine('- [ ] T-001 〔Claude〕〔執行〕x｜spec：Docs/specs/T-001_匯出整年報表 v2.md（v1.1）｜11-11 已答');
  assert.equal(p.spec, 'Docs/specs/T-001_匯出整年報表 v2.md');
  assert.match(p.note, /（v1\.1）/);
});

test('issues.acProgress：spec 追溯表的標記＝總數，git log 出現過的＝已 commit（一筆可帶多個）', async () => {
  const iss = await import('../core/issues.js');
  const { execFileSync } = await import('node:child_process');
  const dir = path.join(HOME, 'proj-ac'); fs.mkdirSync(path.join(dir, 'docs', 'specs'), { recursive: true });
  const spec = 'docs/specs/T-002_x.md';
  fs.writeFileSync(path.join(dir, spec), '## 驗收條件\n- **AC1.1**（正向）Given 開首頁　When 縮放　Then 不變形\n  - 測試：`x`\n- **AC2.1**（邊界）Given A　When B　Then C\n\n| R1 | AC1.1 | S1 | `[T-002 AC1.1]` |\n| R1 | AC1.2 | S1 | `[T-002 AC1.2]` |\n| R2 | AC2.1 | S2 | `[T-002 AC2.1]` |\n');
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  g('init', '-q'); g('add', '.'); g('commit', '-qm', 'init');
  const it = { id: 'T-002', spec };
  const strip = ({ items, ...r }) => r;
  assert.deepEqual(strip(await iss.acProgress(dir, it)), { total: 3, done: 0, doneIds: [] });
  g('commit', '--allow-empty', '-qm', 'feat: a [T-002 AC1.1, AC1.2]');
  g('commit', '--allow-empty', '-qm', 'feat: other [T-020 AC2.1]'); // 別張 ticket 不算
  const p = await iss.acProgress(dir, it);
  assert.deepEqual(strip(p), { total: 3, done: 2, doneIds: ['AC1.1', 'AC1.2'] });
  // 每條 AC 的內容（驗收條件段有寫的才有）
  assert.deepEqual(p.items, [{ id: 'AC1.1', kind: '正向', text: 'Given 開首頁　When 縮放　Then 不變形', done: true }, { id: 'AC2.1', kind: '邊界', text: 'Given A　When B　Then C', done: false }]);
  assert.deepEqual(await iss.acProgress(dir, { id: 'T-002', spec: 'docs/specs/none.md' }), { missing: true });
  assert.equal(await iss.acProgress(dir, { id: 'T-002', spec: '../../etc.md' }), null);
  // CC-141：證據只留本機時只有證據的切片沒有 commit，本機切片 JSON 回報過、不是 fail 的 AC 也算完成
  const sl = path.join(dir, 'docs', 'specs', 'T-002_evidence', 'slices'); fs.mkdirSync(sl, { recursive: true });
  fs.writeFileSync(path.join(sl, 'final.json'), JSON.stringify({ acs: [{ id: 'AC2.1', verdict: 'pass' }] }));
  assert.equal((await iss.acProgress(dir, it)).done, 2, '只看 S*.json');
  fs.writeFileSync(path.join(sl, 'S2.json'), JSON.stringify({ acs: [{ id: 'AC2.1', verdict: 'pass' }, { id: 'AC9.9', verdict: 'pass' }] }));
  assert.deepEqual(strip(await iss.acProgress(dir, it)), { total: 3, done: 3, doneIds: ['AC1.1', 'AC1.2', 'AC2.1'] });
  fs.writeFileSync(path.join(sl, 'S2.json'), JSON.stringify({ acs: [{ id: 'AC2.1', verdict: 'fail' }] }));
  fs.utimesSync(path.join(sl, 'S2.json'), new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(strip(await iss.acProgress(dir, it)), { total: 3, done: 2, doneIds: ['AC1.1', 'AC1.2'] }, '切片 JSON 改了就不吃快取；fail 不算');
});

test('parseHandoff：新格式（編號步驟＋issue 行）、只取最後一個標記、舊三行相容', () => {
  const body = ['正文提到 📌 接續 的寫法', '📌 接續', '- 這輪做了：（範例）', '', '📌 接續', '- 這輪做了：改 `a.js`',
    '- 下一步：', '  1. [x] 〔Claude〕先跑 `npm test`｜完成：全綠', '  2. 〔我〕在 App 開設定頁 → 關閉自動歸檔', '     再按「重新整理」｜完成：開關仍是關的',
    '- 待辦：', '  - [x] DEMO-03 〔Claude〕〔文件〕README 改成新版安裝步驟', '  - [?] DEMO-11 〔我〕〔決策〕是否預設開啟自動更新檢查｜優先：中'].join('\n');
  const ho = conv.parseHandoff(body);
  assert.equal(ho.done, '改 `a.js`'); assert.equal(ho.structured, true);
  assert.deepEqual(ho.steps.map((s) => [s.n, s.owner, s.done, s.doneWhen]), [[1, 'claude', true, '全綠'], [2, 'me', false, '開關仍是關的']]);
  assert.equal(ho.steps[1].text, '在 App 開設定頁 → 關閉自動歸檔 再按「重新整理」');
  assert.equal(ho.next, '〔我〕在 App 開設定頁 → 關閉自動歸檔 再按「重新整理」', 'next＝第 1 個未完成步驟');
  assert.deepEqual(ho.issues.map((i) => [i.id, i.status]), [['DEMO-03', 'done'], ['DEMO-11', 'wait']]);
  const inline = conv.parseHandoff('📌 接續\n- 下一步：1. 〔我〕看側欄計數｜完成：等於 12 2. 〔我〕另開視窗｜完成：回到首頁 3. 〔我〕說「看一下」');
  assert.deepEqual(inline.steps.map((s) => [s.n, s.text, s.doneWhen]), [[1, '看側欄計數', '等於 12'], [2, '另開視窗', '回到首頁'], [3, '說「看一下」', '']]);
  const old = conv.parseHandoff('📌 接續\n- 這輪做了：A\n- 下一步：改 B 檔\n- 本對話待辦：C');
  assert.deepEqual([old.done, old.next, old.todo, old.structured, old.issues.length], ['A', '改 B 檔', 'C', false, 0]);
  assert.equal(conv.parseHandoff(''), null);
});

test('parseHandoff 現行格式：目前狀態、單一下一步（Claude 動作／要我確認的選項）、issueIds', () => {
  const ask = conv.parseHandoff('📌 接續\n- 目前狀態：閃退修好了，等你確認。\n- 下一步：〔我〕重開後還會閃退嗎？（會／不會）\n- 待辦：\n  - [x] DEMO-03 〔Claude〕〔bug〕閃退');
  assert.equal(ask.done, '閃退修好了，等你確認。');
  assert.deepEqual([ask.step.owner, ask.step.text, ask.step.options, ask.step.ask], ['me', '重開後還會閃退嗎？', ['會', '不會'], true]);
  assert.equal(ask.next, '〔我〕重開後還會閃退嗎？（會／不會）'); assert.deepEqual(ask.issueIds, ['DEMO-03']); assert.equal(ask.structured, true);
  const act = conv.parseHandoff('📌 接續\n- 目前狀態：好了。\n- 下一步：〔Claude〕跑完整測試後 commit｜完成：全綠');
  assert.deepEqual([act.step.owner, act.step.text, act.step.doneWhen, act.step.options, act.step.ask], ['claude', '跑完整測試後 commit', '全綠', [], false]);
  // 括號不是選項（沒有斜線）就留在本文
  const plain = conv.parseHandoff('📌 接續\n- 下一步：〔我〕重新登入（用 v2 設定頁）');
  assert.deepEqual([plain.step.text, plain.step.options, plain.step.ask], ['重新登入（用 v2 設定頁）', [], false]);
});

// T-002：接續下一步「問句（長選項／…）」
const T002_OPTS = ['是，我暫時在 main 處理別的事，晚點叫你', '不是，幫我切回線上分支，還原進度並補上修正'];
const T002_NEXT = `〔我〕我切到 main 是刻意的嗎？（${T002_OPTS.join('／')}）`;
const nextOf = (s) => conv.parseHandoff(`📌 接續\n- 目前狀態：x\n- 下一步：${s}\n- 待辦：無變動`).step;

test('AC1.1 parseHandoff：問句後超過 20 字的選項能拆出，問句不含括號', () => {
  assert.ok(T002_OPTS.every((o) => o.length > 20));
  const st = nextOf(T002_NEXT);
  assert.equal(st.text, '我切到 main 是刻意的嗎？');
  assert.deepEqual(st.options, T002_OPTS);
});

test('AC1.2 parseHandoff：非問句的句尾括號不放寬長度、不拆成選項', () => {
  const s = '〔Claude〕調整縮放（125%／150%／多螢幕都要測，包含外接螢幕與筆電內建螢幕的各種情況）';
  assert.ok('多螢幕都要測，包含外接螢幕與筆電內建螢幕的各種情況'.length > 20);
  const st = nextOf(s);
  assert.deepEqual(st.options, []);
  assert.equal(st.text, '調整縮放（125%／150%／多螢幕都要測，包含外接螢幕與筆電內建螢幕的各種情況）');
});

test('AC1.3 askOf：待確認題問句後的長一般選項仍不拆', async () => {
  const iss = await import('../core/issues.js');
  const s = '要切回線上分支嗎？（是，我暫時在 main 處理別的事，晚點叫你／不是，幫我切回線上分支，還原進度）';
  const a = iss.askOf(s);
  assert.deepEqual([a.text, a.options], [s, []]);
  // B6：optionsOf 不傳參數時 text、options 與改之前相同
  assert.deepEqual([iss.optionsOf(s).text, iss.optionsOf(s).options], [s, []]);
  assert.deepEqual([iss.optionsOf('重開後還會閃退嗎？（會／不會）').text, iss.optionsOf('重開後還會閃退嗎？（會／不會）').options], ['重開後還會閃退嗎？', ['會', '不會']]);
});

test('AC1.4 parseHandoff：問句後超過 60 字的選項也拆成選項', () => {
  const long = '很'.repeat(80);
  assert.ok(long.length > 60);
  const st = nextOf(`〔我〕要怎麼處理？（${long}／短選項）`);
  assert.deepEqual([st.options, st.text], [[long, '短選項'], '要怎麼處理？']);
});

test('AC2.1 parseHandoff：長選項問句 ask=true 且 next 帶回選項', () => {
  const ho = conv.parseHandoff(`📌 接續\n- 目前狀態：x\n- 下一步：${T002_NEXT}`);
  assert.deepEqual([ho.step.ask, ho.step.options.length], [true, 2]);
  assert.equal(ho.next, T002_NEXT);
});

test('AC2.2 parseHandoff：問句後的括號拆不出選項仍判定 ask', () => {
  const st = nextOf('〔我〕要選哪個？（一／二／三／四／五／六／七）');
  assert.deepEqual([st.options, st.ask], [[], true]);
});

test('AC2.3 parseHandoff：問號不在句尾括號正前方時不判定 ask', () => {
  assert.equal(nextOf('〔我〕要改嗎？先到設定頁（用 v2 設定頁）').ask, false);
  // B4：owner=me、不是問句、沒有選項 → ask=false；owner 不是 me 一律 false
  assert.equal(nextOf('〔我〕到設定頁按儲存').ask, false);
  assert.equal(nextOf('〔Claude〕要切回去嗎？（是，我暫時在 main 處理別的事，晚點叫你／不是）').ask, false);
});

test('AC3.1 parseHandoff：〔我〕前綴辨識成 owner=me 且不影響選項拆分', () => {
  const st = nextOf(T002_NEXT);
  assert.equal(st.owner, 'me');
  assert.ok(!st.text.includes('〔我〕'));
  assert.equal(st.options.length, 2);
});

test('scanAll：handoff frontmatter 的 issues 與本文 issue 合併成 issueIds', async () => {
  const id = '66666666-6666-4666-8666-666666666666';
  writeSession(id);
  fs.writeFileSync(path.join(P.HANDOFF_DIR, `${id}.md`), '---\nsession: x\nissues: DEMO-01, bad id, DEMO-02\n---\n📌 接續\n- 目前狀態：A\n- 下一步：〔Claude〕B\n- 待辦：\n  - [ ] DEMO-09 〔我〕〔執行〕C\n');
  assert.deepEqual((await find(id)).handoff.issueIds, ['DEMO-01', 'DEMO-02', 'DEMO-09']);
});

test('vibe：prompt 夾帶原文；空白／過長在呼叫 claude 前就擋下', async () => {
  const { buildVibePrompt, makeVibe, VIBE_MAX } = await import('../core/vibe.js');
  const p = buildVibePrompt('想加一個按鈕');
  assert.match(p, /<<<\n想加一個按鈕\n>>>/);
  // T-007 GAP-26（已自動套用 A）：改成產出 brief（結構化輸出），提示詞不再帶 Markdown 範本；改檢查固定標記與待確認的兩類
  assert.ok(p.startsWith('［需求簡報］'));
  assert.match(p, /resolveBy/);
  assert.match(p, /lookup/); assert.match(p, /human/);
  await assert.rejects(makeVibe('   '), /空的/);
  await assert.rejects(makeVibe('x'.repeat(VIBE_MAX + 1)), /太長/);
});

test('feedback：遮掉家目錄與使用者名稱、組 issue（前綴、環境資訊、原文）、網址太長改成提示貼上', async () => {
  const fb = await import('../core/feedback.js');
  const o = { home: 'C:\\Users\\Alice', user: 'Alice' };
  assert.equal(fb.scrub('開 C:\\Users\\alice\\Documents\\x.md 與 c:/Users/Alice/y 失敗，alice 帳號', o), '開 ~\\Documents\\x.md 與 ~/y 失敗，<user> 帳號');
  assert.equal(fb.scrub('Malice 不算', o), 'Malice 不算');
  const env = [['App', 'v2 · 1.0.0'], ['系統', 'Windows_NT 10']];
  const is = fb.composeIssue({ type: 'idea', title: '想要匯出', body: '## 想要什麼\n匯出', original: '可以匯出嗎', env });
  assert.equal(is.title, '[意見] 想要匯出'); assert.equal(is.label, 'enhancement');
  assert.match(is.body, /<summary>環境資訊<\/summary>\n\n- App：v2 · 1\.0\.0/);
  assert.match(is.body, /<summary>回報原文<\/summary>\n\n可以匯出嗎/);
  const raw = fb.composeIssue({ type: 'weird', title: '', body: '', original: '第一行壞了\n細節' });
  assert.equal(raw.title, '[Bug] 第一行壞了'); assert.doesNotMatch(raw.body, /回報原文|環境資訊/);
  const u = fb.issueUrl(is, 'o/r');
  assert.ok(u.url.startsWith('https://github.com/o/r/issues/new?') && !u.truncated);
  assert.equal(new URL(u.url).searchParams.get('title'), '[意見] 想要匯出');
  const big = fb.issueUrl({ ...is, body: '字'.repeat(5000) }, 'o/r');
  assert.ok(big.truncated && big.url.length < 7000 && /Ctrl%2BV/.test(big.url));
  const p = fb.buildFeedbackPrompt('按了沒反應', 'auto');
  assert.match(p, /<<<\n按了沒反應\n>>>/); assert.match(p, /可以補充的資訊/);
  await assert.rejects(fb.draftFeedback('  '), /空的/);
  await assert.rejects(fb.draftFeedback('x'.repeat(fb.FB_MAX + 1)), /太長/);
  const dir = path.join(HOME, 'fb-test');
  const file = await fb.saveLocal(is, { dir, now: new Date(2026, 10, 5, 9, 8, 7) });
  assert.equal(path.basename(file), '20261105-090807-idea.md');
  assert.match(fs.readFileSync(file, 'utf8'), /^# \[意見\] 想要匯出\n/);
});

test('settings.editBeforeSend：預設 true（送出前跳輸入框），可關閉', () => {
  assert.equal(normalizeSettings({}).editBeforeSend, true);
  assert.equal(normalizeSettings({ editBeforeSend: false }).editBeforeSend, false);
});

test('ctxwin：statusline 轉接記下上限並轉交原本的 statusline；分母三層退路', async () => {
  const cw = await import('../core/ctxwin.js');
  const { execFileSync } = await import('node:child_process');
  const home = path.join(HOME, 'ctxhome'), cwd = path.join(HOME, 'ctxproj'), dir = path.join(HOME, 'ctxrec');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  // 沒有任何 statusLine：只掛轉接、不帶原指令
  let s = JSON.parse(cw.relayArgs(cwd, { dir, home })[1]).statusLine;
  assert.equal(s.type, 'command'); assert.match(s.command, /statusline-relay\.cjs" "[^"]+"$/);
  // 優先序 local > project > user；其他欄位（padding）沿用
  const orig = `node -e "process.stdin.on('data',d=>{process.stdout.write('USER:'+JSON.parse(d).session_id)})"`;
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo user' } }));
  fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: orig, padding: 2 } }));
  assert.equal(cw.userStatusLine(cwd, home).command, orig);
  assert.equal(cw.userStatusLine(path.join(HOME, 'nowhere'), home).command, 'echo user');
  s = JSON.parse(cw.relayArgs(cwd, { dir, home })[1]).statusLine;
  assert.equal(s.padding, 2);
  // 實際跑轉接腳本（不經 shell 解析 command，直接拆出參數）
  const [, relay, d, b64] = s.command.match(/^node "([^"]+)" "([^"]+)" (\S+)$/);
  const input = JSON.stringify({ session_id: 'sess-1', model: { id: 'claude-opus-5-5' }, context_window: { context_window_size: 1000000 } });
  const out = execFileSync('node', [relay, d, b64], { input, encoding: 'utf8', env: { ...process.env, SHELL: '' } });
  assert.equal(out, 'USER:sess-1', '原本的 statusline 輸出原樣轉交');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'sess-1.json'), 'utf8')), { size: 1000000, model: 'claude-opus-5-5' });
  // 分母：claude 回報 → 用量超過設定值當 1M → 設定值
  assert.deepEqual(await cw.contextWindowOf('sess-1', 10, 200000, dir), { contextWindow: 1000000, windowSource: 'claude' });
  assert.deepEqual(await cw.contextWindowOf('sess-2', 250000, 200000, dir), { contextWindow: 1000000, windowSource: 'guess' });
  assert.deepEqual(await cw.contextWindowOf('sess-2', 1000, 200000, dir), { contextWindow: 200000, windowSource: 'setting' });
  assert.equal(await cw.reportedSize('../x', dir), null, '擋路徑穿越');
});

test('ConversationIndex：快照共用、touch 才重掃、查不到補掃一次、掃描中被 touch 的結果不算新', async () => {
  const { ConversationIndex } = await import('../core/convindex.js');
  let n = 0, clock = 0, rows = [{ id: 'a' }], gate = null;
  const ix = new ConversationIndex({ scan: async () => { n++; const r = rows.slice(); if (gate) await gate; return r; }, trustMs: 1000, now: () => clock });
  await ix.list(); await ix.list(); assert.equal((await ix.get('a')).id, 'a');
  assert.equal(n, 1, '沒變動時共用快照');
  rows = [{ id: 'a' }, { id: 'b' }];
  assert.equal((await ix.get('b')).id, 'b'); assert.equal(n, 2, '快照沒有 → 補掃');
  assert.equal(await ix.get('zz'), null); assert.equal(n, 3);
  ix.touch(); await ix.list(); assert.equal(n, 4, 'touch 後重掃');
  await ix.list({ fresh: true }); assert.equal(n, 5);
  clock = 2000; await ix.list(); assert.equal(n, 6, '超過信任時間重掃');
  // 掃描進行中檔案又變了：這次結果可能是舊的，下一次查詢要再掃
  let open; gate = new Promise((r) => { open = r; });
  ix.touch(); const p1 = ix.list(); const p2 = ix.list(); ix.touch(); const p3 = ix.list();
  open(); gate = null; await Promise.all([p1, p2, p3]);
  assert.equal(n, 8, '同一輪共用一次掃描；touch 之後另起一次');
});

// ── 開瀏覽器（cc web）：指令依平台選，失敗不能讓行程當掉（#37） ──
const { browserCommand, openBrowser } = await import('../core/browser.js');
const URL37 = 'http://127.0.0.1:4848/';

test('browserCommand：Windows 維持 cmd.exe /c start（有 ComSpec 用 ComSpec）', () => {
  assert.deepEqual(browserCommand(URL37, 'win32', {}), { cmd: 'cmd.exe', args: ['/c', 'start', '', URL37] });
  assert.deepEqual(browserCommand(URL37, 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }),
    { cmd: 'C:\\Windows\\System32\\cmd.exe', args: ['/c', 'start', '', URL37] });
});

test('browserCommand：macOS 用 open、Linux 與其他平台用 xdg-open', () => {
  assert.deepEqual(browserCommand(URL37, 'darwin', { ComSpec: 'x' }), { cmd: 'open', args: [URL37] });
  assert.deepEqual(browserCommand(URL37, 'linux', {}), { cmd: 'xdg-open', args: [URL37] });
  assert.deepEqual(browserCommand(URL37, 'freebsd', {}), { cmd: 'xdg-open', args: [URL37] });
});

test('browserCommand：CC_BROWSER_BIN 蓋過平台預設，只帶網址', () => {
  for (const p of ['win32', 'darwin', 'linux'])
    assert.deepEqual(browserCommand(URL37, p, { CC_BROWSER_BIN: '/x/fake', ComSpec: 'y' }), { cmd: '/x/fake', args: [URL37] });
});

test('openBrowser：指令不存在時不拋錯、不留未處理的 error 事件', async () => {
  const child = openBrowser(URL37, { platform: 'darwin', env: { CC_BROWSER_BIN: path.join(HOME, '沒有這支指令') } });
  assert.ok(child, '要回傳 child 讓呼叫端可觀察');
  assert.ok(child.listenerCount('error') >= 1, 'openBrowser 自己要掛 error 監聽（測試下面掛的不算）');
  const err = await new Promise((r) => child.once('error', r));
  assert.equal(err.code, 'ENOENT');
  await new Promise((r) => setImmediate(r)); // 行程還活著才走得到這裡
});

test('openBrowser：指令結束碼非 0 也不影響行程；有把網址帶給指令', { skip: process.platform === 'win32' }, async () => {
  const out = path.join(HOME, 'browser-args.txt');
  const bin = path.join(HOME, 'fake-browser.sh');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" > "${out}"\nexit 1\n`, { mode: 0o755 });
  const child = openBrowser(URL37, { platform: process.platform, env: { CC_BROWSER_BIN: bin } });
  child.ref(); // openBrowser 會 unref；測試要等它結束
  const code = await new Promise((r) => child.once('exit', r));
  assert.equal(code, 1);
  assert.equal(fs.readFileSync(out, 'utf8').trim(), URL37);
});

// ── 檔案總管／外部終端：Windows 指令不變；別的平台不 spawn、失敗不能讓行程當掉（#40） ──
const { explorerCommand, explorer, spawnDetached, WIN_ONLY } = await import('../core/reveal.js');

test('explorerCommand：Windows 的指令與參數逐字不變（開資料夾／選取檔案）', () => {
  assert.deepEqual(explorerCommand('C:\\work\\專案 B'),
    { cmd: 'explorer.exe', args: ['C:\\work\\專案 B'], opts: { detached: true, stdio: 'ignore' } });
  assert.deepEqual(explorerCommand('C:\\kb\\a b.md', { select: true }),
    { cmd: 'explorer.exe', args: ['/select,"C:\\kb\\a b.md"'], opts: { detached: true, stdio: 'ignore', windowsVerbatimArguments: true } });
});

test('explorer：非 Windows 不 spawn，回白話的「只支援 Windows」；Windows 照 explorerCommand 的結果 spawn', () => {
  const calls = []; const run = (...a) => { calls.push(a); return {}; };
  for (const p of ['darwin', 'linux']) {
    const r = explorer('/tmp/x', { platform: p, run });
    assert.equal(r.ok, false); assert.equal(r.error, WIN_ONLY); assert.match(r.error, /只支援 Windows/);
  }
  assert.equal(calls.length, 0, '非 Windows 不可以嘗試 spawn');
  assert.deepEqual(explorer('C:\\a', { platform: 'win32', run }), { ok: true });
  assert.deepEqual(explorer('C:\\a\\b.md', { platform: 'win32', select: true, run }), { ok: true });
  assert.deepEqual(calls, [
    ['explorer.exe', ['C:\\a'], { detached: true, stdio: 'ignore' }],
    ['explorer.exe', ['/select,"C:\\a\\b.md"'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }],
  ]);
});

test('openDir：Windows 走檔案總管（同 explorerCommand）、macOS 用 open、其他 xdg-open；只帶資料夾一個參數', async () => {
  const { openDir, openDirCommand } = await import('../core/reveal.js');
  assert.deepEqual(openDirCommand('C:\\a b', 'win32'), explorerCommand('C:\\a b'));
  const calls = []; const run = (...a) => { calls.push(a); return {}; };
  assert.deepEqual(openDir('/x/專案 B', { platform: 'darwin', run }), { ok: true });
  assert.deepEqual(openDir('/x/y', { platform: 'linux', run }), { ok: true });
  assert.deepEqual(calls, [['open', ['/x/專案 B'], { detached: true, stdio: 'ignore' }], ['xdg-open', ['/x/y'], { detached: true, stdio: 'ignore' }]]);
});

test('spawnDetached：指令不存在時不拋錯、不留未處理的 error 事件', async () => {
  const child = spawnDetached(path.join(HOME, '沒有這支指令.exe'), ['x'], { detached: true, stdio: 'ignore' });
  assert.ok(child, '要回傳 child 讓呼叫端可觀察');
  assert.ok(child.listenerCount('error') >= 1, 'spawnDetached 自己要掛 error 監聽（測試下面掛的不算）');
  const err = await new Promise((r) => child.once('error', r));
  assert.equal(err.code, 'ENOENT');
  await new Promise((r) => setImmediate(r)); // 行程還活著才走得到這裡
});

// 路由檔集合：v2/server/routes/*.js ∪ features/*/server/*.js（不含 features/*/lib）
const routeScanFiles = () => {
  const v2 = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const fdir = path.join(v2, '..', 'features');
  const own = fs.readdirSync(path.join(v2, 'server', 'routes')).map((f) => path.join(v2, 'server', 'routes', f));
  const feat = fs.existsSync(fdir) ? fs.readdirSync(fdir, { withFileTypes: true }).filter((d) => d.isDirectory())
    .flatMap((d) => (fs.existsSync(path.join(fdir, d.name, 'server')) ? fs.readdirSync(path.join(fdir, d.name, 'server')).filter((f) => f.endsWith('.js')).map((f) => path.join(fdir, d.name, 'server', f)) : [])) : [];
  return { own, feat };
};
test('路由不直接 spawn；core/notes.js、core/claude.js 的 explorer.exe／wt.exe 走 spawnDetached', () => {
  const v2 = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { own, feat } = routeScanFiles();
  for (const f of [...own, ...feat]) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/\bspawn\(/.test(src), `${path.relative(path.join(v2, '..'), f)} 不可以直接 spawn（error 沒人聽會讓整個行程結束）`);
  }
  for (const f of ['notes.js', 'claude.js']) {
    const src = fs.readFileSync(path.join(v2, 'core', f), 'utf8');
    assert.ok(!/\bspawn\(\s*'(explorer|wt)\.exe'/.test(src), `core/${f} 的 explorer.exe／wt.exe 要走 spawnDetached`);
  }
});

test('AC4.3 路由不可 spawn 掃描擴到 features/*/server 且未放寬', () => {
  const { own, feat } = routeScanFiles();
  const rel = (f) => path.relative(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), f).split(path.sep).join('/');
  assert.ok(feat.length > 0, 'features/*/server/*.js 一個都沒有：掃描會變盲');
  assert.ok(own.length > 0 && own.every((f) => rel(f).startsWith('v2/server/routes/')));
  assert.ok(feat.every((f) => /^features\/[^/]+\/server\/[^/]+\.js$/.test(rel(f))), '只收 features/<id>/server/*.js，不含 lib');
  assert.ok(feat.some((f) => rel(f) === 'features/quota/server/quota.js'), '集合含搬過去的路由檔');
  // 偵測正規式與 7855689 相同（/\bspawn\(/），也沒有新增例外名單
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const a = self.indexOf('test(\'路由不直接 spawn'), b = self.indexOf('test(\'AC4.3 路由不可 spawn');
  const block = self.slice(a, b);
  assert.ok(block.includes('!/\\bspawn\\(/.test(src)'), 'spawn 偵測正規式不變');
  assert.ok(!/allow|except|skip|ignore|whitelist|白名單|例外/i.test(block), '掃描沒有例外名單');
  const bad = [...own, ...feat].filter((f) => /\bspawn\(/.test(fs.readFileSync(f, 'utf8'))).map(rel);
  assert.deepEqual(bad, []);
});

test('revealNote／openTerminal：非 Windows 不 spawn、行程不當掉', { skip: process.platform === 'win32' }, async () => {
  const { revealNote } = await import('../core/notes.js');
  const { openTerminal } = await import('../core/reveal.js');
  assert.deepEqual(revealNote(path.join(HOME, 'a.md')), { ok: false, error: WIN_ONLY });
  assert.equal(await openTerminal(HOME, () => { throw new Error('測試環境（CC_HOME）不該找指令'); }), false); // macOS 回 Promise（#122）；CC_HOME 下 fail-closed
  await new Promise((r) => setTimeout(r, 50)); // 若有裸 spawn，ENOENT 會在這段時間內讓行程結束
});

test('account.openExternal：wt.exe 與 cmd.exe 都不存在時 resolve false，不讓行程當掉', { skip: process.platform === 'win32' }, async () => {
  const account = await import('../core/account.js');
  assert.equal(await account.openExternal('login', { platform: 'win32' }), false); // 真的 spawn：這台沒有 wt.exe／cmd.exe
  // macOS 的 Terminal.app（D31）：設了 CC_HOME（測試）而沒有注入 run＝不開真的終端
  assert.equal(await account.openExternal('login', { platform: 'darwin' }), false);
  await new Promise((r) => setTimeout(r, 50));
});

test('account.openExternal：wt.exe 起不來時退回 cmd /c start，指令與參數不變（未指定登入方式）；退路自己掛 error，失敗 resolve false', async () => {
  const { EventEmitter } = await import('node:events');
  const account = await import('../core/account.js');
  const calls = [];
  const run = (cmd, args, opts) => { const c = new EventEmitter(); c.unref = () => {}; calls.push({ cmd, args, opts, c }); return c; };
  const saved = process.env.ComSpec; delete process.env.ComSpec;
  try {
    const p = account.openExternal('setup-token', { run, platform: 'win32' });
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    calls[0].c.emit('error', enoent());
    assert.equal(calls.length, 2);
    assert.ok(calls[1].c.listenerCount('error') >= 1, '退路的 spawn 也要掛 error 監聽');
    calls[1].c.emit('error', enoent());
    assert.equal(await p, false);
    const tail = calls[0].args.slice(2); // cmd /k <claude> setup-token
    assert.equal(calls[0].cmd, 'wt.exe');
    assert.deepEqual(calls[0].args.slice(0, 2), ['-d', os.homedir()]);
    assert.deepEqual([tail[0], tail[1], tail[3]], ['cmd', '/k', 'setup-token']);
    assert.deepEqual(calls[0].opts, { detached: true, stdio: 'ignore' });
    assert.equal(calls[1].cmd, 'cmd.exe');
    assert.deepEqual(calls[1].args, ['/c', 'start', '', ...tail]);
    assert.deepEqual(calls[1].opts, { detached: true, stdio: 'ignore', cwd: os.homedir() });
    // 退路起得來 → true
    const p2 = account.openExternal('login', { run, platform: 'win32' });
    calls[2].c.emit('error', enoent()); calls[3].c.emit('spawn');
    assert.equal(await p2, true);
    assert.deepEqual(calls[3].args.slice(-3), ['auth', 'login', '--claudeai']);
  } finally { if (saved !== undefined) process.env.ComSpec = saved; }
});

// T-005：待確認驗證題的前置／步驟／預期子行
const VOPT = '（符合／不符合／沒測到）';
const askDoc = (...qs) => ['- [?] T-9 〔Claude〕〔執行〕x｜下一步：回覆下方待確認', '  - 待確認：', ...qs.flat()].join('\n');
const vq = (n, title, subs) => [`    ${n}. ${title}`, ...subs.map((s) => `      ${s}`)];
const asksOf = async (...qs) => (await import('../core/issues.js')).parseIssues(askDoc(...qs))[0].asks;
const GOOD = ['- 前置：切到分支 x', '- 步驟 1：打開設定頁', '- 步驟 2：按 RB 切頁（驗證預期 1）', `- 預期 1：三頁都切得到${VOPT}`];

test('AC2.2 parseIssues 保留驗證題的前置／步驟／預期子行', async () => {
  const [q] = await asksOf(vq(1, 'AC3.2 手把切頁不干擾 HUD', ['- 前置：切到分支 x', '- 步驟 1：打開設定頁', '- 步驟 2：按 RB 切頁（驗證預期 1）', `- 預期 1：HUD 不被改到${VOPT}`]));
  assert.equal(q.text, 'AC3.2 手把切頁不干擾 HUD');
  assert.deepEqual(q.lines, [
    { label: '前置', text: '切到分支 x' }, { label: '步驟 1', text: '打開設定頁' },
    { label: '步驟 2', text: '按 RB 切頁（驗證預期 1）' }, { label: '預期 1', text: 'HUD 不被改到' },
  ]);
  assert.deepEqual(q.options, ['符合', '不符合', '沒測到']);
  assert.deepEqual(q.bad, []);
});

test('AC2.3 不帶標籤的續行照舊併行、子行題的已回覆仍解析得到', async () => {
  const [a, b] = await asksOf(['    1. 比較對象是 A × B 嗎？', '       （續行併進上一題）'], vq(2, 'AC1.1 x', [...GOOD.slice(0, 3), `- 預期 1：三頁都切得到${VOPT} → 符合`]));
  assert.equal(a.text, '比較對象是 A × B 嗎？ （續行併進上一題）');
  assert.deepEqual(a.lines, []);
  assert.equal(b.answer, '符合');
  assert.equal(b.answerOpt, '符合');
  assert.deepEqual(b.lines.at(-1), { label: '預期 1', text: '三頁都切得到' });
});

test('AC2.5 子行題的不帶標籤續行併進目前最後一行子行', async () => {
  const [q] = await asksOf(vq(1, 'AC1.1 切分支', ['- 步驟 1：先切到分支', '  再按 F5', `- 預期 1：看到首頁${VOPT}`]));
  assert.equal(q.text, 'AC1.1 切分支');
  assert.equal(q.lines.length, 2);
  assert.equal(q.lines[0].text, '先切到分支 再按 F5');
});

test('AC2.6 子行標籤寬鬆認定並正規化，沒有列點前綴不算子行', async () => {
  const [a, b, c] = await asksOf(
    vq(1, 'AC1.1 開 App', ['* 步驟1: 開 App（驗證預期 1）', `- 預期1: 看到首頁${VOPT}`]),
    vq(2, 'AC1.2 開 App', ['步驟 1：開 App']),
    vq(3, 'AC1.3 開 App', ['- 步驟１：開 App']),
  );
  assert.deepEqual(a.lines.map((l) => l.label), ['步驟 1', '預期 1']);
  assert.deepEqual(b.lines, []);
  assert.equal(b.text, 'AC1.2 開 App 步驟 1：開 App');
  assert.deepEqual(c.lines, []);
});

test('AC3.2 parseIssues 標出不合格式的驗證題', async () => {
  const qs = await asksOf(
    vq(1, 'AC3.2＋B11 切頁', GOOD),
    vq(2, 'AC3.2 切頁', ['- 前置：切到分支 x']),
    vq(3, 'AC3.2 切頁', ['- 步驟 1：打開設定頁']),
    vq(4, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', '- 預期 1：三頁都切得到']),
    vq(5, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', `- 預期 1：${'很長'.repeat(41)}${VOPT}`]),
    vq(6, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', `- 預期 1：B11 不變${VOPT}`]),
    vq(7, 'AC3.2 切頁', GOOD),
    vq(8, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', `- 預期：三頁都切得到${VOPT}`]),
    vq(9, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1、3）', '- 預期 1：a', `- 預期 2：b${VOPT}`]),
    vq(10, 'AC3.2 切頁', ['- 步驟 1：打開設定頁（驗證預期 1）', '- 預期 1：a', `- 預期 2：b${VOPT}`]),
  );
  const has = (i, s) => assert.ok(qs[i].bad.includes(s), `第 ${i + 1} 題應含「${s}」，實際 ${JSON.stringify(qs[i].bad)}`);
  has(0, '一題放了多個 AC');
  has(1, '缺步驟'); has(1, '缺預期');
  has(2, '缺預期');
  has(3, '缺選項');
  has(4, '子行超過 80 字');
  assert.deepEqual(qs[5].bad, []);
  assert.deepEqual(qs[6].bad, []);
  has(7, '預期沒編號或編號不連續');
  assert.deepEqual(await asksOf(vq(1, 'AC1.1 x', ['- 步驟 1：a（驗證預期 1、3）', '- 預期 1：a', `- 預期 3：b${VOPT}`])).then((q) => q[0].bad), ['預期沒編號或編號不連續']);
  has(8, '步驟指到不存在的預期');
  has(9, '有預期沒有步驟驗證');
});

test('AC3.3 沒有子行的舊題與非 AC 題不做格式檢查', async () => {
  const iss = await import('../core/issues.js');
  const raws = ['要不要合併？（A 合併／B 不合併）預設：A', `看框架變細${VOPT}`, `AC3.2＋B11（手把切頁）：先切到分支 x，按 RB 往右切${VOPT}`];
  const qs = await asksOf(...raws.map((r, i) => [`    ${i + 1}. ${r}`]));
  qs.forEach((q, i) => {
    const old = iss.askOf(raws[i]);
    assert.deepEqual(q.bad, []);
    assert.deepEqual(q.lines, []);
    for (const k of ['text', 'options', 'def', 'defOpt', 'answer', 'answerOpt']) assert.deepEqual(q[k], old[k], `${raws[i]} 的 ${k}`);
  });
});

test('AC3.5 子行 80 字界線只算標籤後的內文', async () => {
  const qs = await asksOf(
    vq(1, 'AC1.1 x', ['- 步驟 1：a（驗證預期 1）', `- 預期 1：😀${'中'.repeat(79)}${VOPT}`]),
    vq(2, 'AC1.1 x', ['- 步驟 1：a（驗證預期 1）', `- 預期 1：😀${'中'.repeat(80)}${VOPT}`]),
    vq(3, 'AC1.1 x', ['- 步驟 1：a（驗證預期 1）', `- 預期 1：${'中'.repeat(78)}${VOPT} → 符合`]),
    vq(4, 'AC1.1 x', [`- 步驟 1：${'中'.repeat(78)}（驗證預期 1、2）`, '- 預期 1：a', `- 預期 2：b${VOPT}`]),
  );
  assert.deepEqual(qs.map((q) => q.bad.includes('子行超過 80 字')), [false, true, false, false]);
});

test('CC-58 同編號已對應另一份還存在的 spec 時不覆蓋 spec 欄，回報撞號', async () => {
  const iss = await import('../core/issues.js');
  const dir = path.join(HOME, 'proj-collide'); fs.mkdirSync(path.join(dir, 'docs', 'specs'), { recursive: true });
  const f = path.join(dir, 'ISSUES.md');
  fs.writeFileSync(path.join(dir, 'docs', 'specs', 'T-014_交叉審查.md'), '# SPEC T-014\n');
  const before = '# ISSUES\n- [ ] T-014 〔Claude〕〔執行〕交叉審查｜spec：docs/specs/T-014_交叉審查.md\n';
  fs.writeFileSync(f, before);
  const r = await iss.upsertSpecTicket(dir, { id: 'T-014', title: '隱私', spec: 'docs/specs/T-014_隱私.md' });
  assert.match(String(r.skipped || ''), /T-014.*T-014_交叉審查\.md/, '要回報撞到哪一份');
  assert.equal(fs.readFileSync(f, 'utf8'), before, '原本那一行不能被改');
  // 同一份 spec 再寫一次（例如調整後重寫同檔）照常沒事
  const same = await iss.upsertSpecTicket(dir, { id: 'T-014', title: '交叉審查', spec: 'docs/specs/T-014_交叉審查.md' });
  assert.equal(same.skipped, undefined);
});

test('AC7.2 ticket 完成條件包含回顧文件', async () => {
  const iss = await import('../core/issues.js');
  const dir = path.join(HOME, 'proj-retro'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'ISSUES.md');
  await iss.upsertSpecTicket(dir, { id: 'T-001', title: '匯出', spec: 'docs/specs/T-001_匯出.md', acCount: 4 });
  const line = fs.readFileSync(f, 'utf8').split('\n').find((l) => l.includes('T-001'));
  assert.ok(line.includes('｜完成：spec 的 4 條 AC 都有 commit 與驗證證據，回顧文件已寫（docs/specs/T-001_回顧.md）｜spec：docs/specs/T-001_匯出.md'), line);
  assert.ok(!line.includes('<編號>'));
  const it = (await iss.readDir(dir)).items[0];
  assert.deepEqual([it.id, it.status, it.spec], ['T-001', 'todo', 'docs/specs/T-001_匯出.md']);
  assert.equal(it.doneWhen, 'spec 的 4 條 AC 都有 commit 與驗證證據，回顧文件已寫（docs/specs/T-001_回顧.md）');
  // 同編號已存在：只換 spec 欄，完成欄不動
  fs.writeFileSync(f, '# ISSUES\n- [ ] T-001 〔Claude〕〔執行〕x｜完成：舊的完成條件\n');
  await iss.upsertSpecTicket(dir, { id: 'T-001', title: 'x', spec: 'docs/specs/T-001_b.md', acCount: 4 });
  assert.equal(fs.readFileSync(f, 'utf8'), '# ISSUES\n- [ ] T-001 〔Claude〕〔執行〕x｜完成：舊的完成條件｜spec：docs/specs/T-001_b.md\n');
});

test('AC4.7 「已自動套用」的待確認被解析成未回答的推薦，人回覆後照常對到選項', async () => {
  const iss = await import('../core/issues.js');
  const { isAnsweredOpt } = await import('../web/js/handoff-map.js');
  const line = '要用哪種格式？（A jpg／B png）預設：A｜理由：檔案小｜已自動套用';
  const a = iss.askOf(line);
  assert.equal(a.answer, '');
  assert.ok(a.def.startsWith('A'));
  assert.equal(a.defOpt, 'A jpg', 'D27：defOpt 照舊回完整選項');
  const b = iss.askOf(line + ' → B');
  assert.deepEqual([b.answer, b.answerOpt], ['B', 'B'], 'D25：answerOpt 只回代號');
  // D26：沒有代號的選項照舊回完整文字
  assert.equal(iss.askOf('看得清楚嗎（符合／不符合／沒測到） → 不符合').answerOpt, '不符合');
  // D28：面板用代號比對，「已答」標記照舊落在 B 那顆
  assert.deepEqual(b.options.filter((o) => isAnsweredOpt(o, b.answerOpt)), ['B png']);
  assert.deepEqual(['符合', '不符合', '沒測到'].filter((o) => isAnsweredOpt(o, '不符合')), ['不符合']);
  assert.deepEqual(b.options.filter((o) => isAnsweredOpt(o, '')), []);
  const ui = fs.readFileSync(new URL('../web/js/ui/issues.js', import.meta.url), 'utf8');
  assert.ok(!ui.includes('o === q.answerOpt'), '面板不再用完整文字比對 answerOpt');
  assert.match(ui, /isAnsweredOpt\(o, q\.answerOpt\)/);
});

test('account.openExternal：選定登入方式後（unset）指令前面清掉 claude 的憑證變數（T-002 R17、AC13.7）；退路的 & 寫成 ^&', async () => {
  const { EventEmitter } = await import('node:events');
  const account = await import('../core/account.js');
  const calls = [];
  const run = (cmd, args, opts) => { const c = new EventEmitter(); c.unref = () => {}; calls.push({ cmd, args, opts, c }); return c; };
  const saved = process.env.ComSpec; delete process.env.ComSpec;
  const savedKey = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = 'sk-test-env-key-0000';
  try {
    const p = account.openExternal('setup-token', { run, platform: 'win32', unset: account.AUTH_VARS });
    calls[0].c.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    calls[1].c.emit('spawn');
    assert.equal(await p, true);
    const PRE = ['set', '"ANTHROPIC_AUTH_TOKEN="', '&', 'set', '"ANTHROPIC_API_KEY="', '&', 'set', '"CLAUDE_CODE_OAUTH_TOKEN="', '&'];
    const tail = calls[0].args.slice(2);
    assert.deepEqual(tail.slice(0, 2 + PRE.length), ['cmd', '/k', ...PRE]);
    assert.equal(tail.at(-1), 'setup-token');
    assert.equal(calls[0].opts.windowsVerbatimArguments, true);
    assert.equal(calls[0].opts.env.ANTHROPIC_API_KEY, undefined, 'spawn 的 env 也拿掉憑證變數');
    assert.ok(!JSON.stringify(calls[0].args).includes('sk-test-env-key-0000'), '值不上命令列');
    assert.deepEqual(calls[1].args, ['/c', 'start', '""', ...tail.map((x) => (x === '&' ? '^&' : x))], '外層 cmd /c 不會先吃掉 &');
    assert.equal(calls[1].opts.windowsVerbatimArguments, true);
  } finally {
    if (saved !== undefined) process.env.ComSpec = saved;
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = savedKey;
  }
});

// ── T-029 S5：addAsk ──
const ASK_DIR = (name, files) => { const d = path.join(HOME, name); fs.mkdirSync(d, { recursive: true }); for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(d, k), v); return d; };

test('AC5.1 addAsk 題號取最大加一、保留 CRLF 與子行', async () => {
  const iss = await import('../core/issues.js');
  const head = '- [?] T-9 〔Claude〕〔執行〕標題｜優先：中｜版本：v2';
  const src = ['# ISSUES', head, '  - 待確認：', '    1. 第一題（A 甲／B 乙）', '    3. 第三題（是／否）', '- [ ] T-10 〔我〕〔執行〕別張', ''].join('\r\n');
  const dir = ASK_DIR('ask-crlf', { 'ISSUES.md': src });
  const before = fs.readdirSync(P.BACKUP_DIR).length;
  const n = await iss.addAsk(dir, 'T-9', { text: 'AC2.1 白話（符合／不符合／沒測到）', sub: ['- 步驟 1：…', '- 預期 1：…'] });
  assert.equal(n, 4);
  const out = fs.readFileSync(path.join(dir, 'ISSUES.md'), 'utf8');
  assert.equal(out, src.replace('    3. 第三題（是／否）', '    3. 第三題（是／否）\r\n    4. AC2.1 白話（符合／不符合／沒測到）\r\n      - 步驟 1：…\r\n      - 預期 1：…'));
  assert.ok(!/(^|[^\r])\n/.test(out), '整份仍是 \r\n');
  assert.ok(out.includes('｜版本：v2'));
  assert.ok(fs.readdirSync(P.BACKUP_DIR).length > before, 'edit-backups 有備份');
  const it = iss.parseIssues(out).find((x) => x.id === 'T-9');
  assert.equal(it.asks.length, 3);
  assert.deepEqual(it.asks[2].lines.map((l) => l.label), ['步驟 1', '預期 1']);
});

test('AC5.2 addAsk 沒有區塊時先建、同題重送不重複', async () => {
  const iss = await import('../core/issues.js');
  const src = '# ISSUES\n- [ ] T-8 〔我〕〔執行〕前一張\n- [ ] T-9 〔Claude〕〔執行〕標題\n  - 備註：x\n- [ ] T-10 〔我〕〔執行〕後一張\n';
  const dir = ASK_DIR('ask-lf', { 'ISSUES.md': src });
  const arg = { text: 'GAP-1 缺口（A 甲／B 乙）', sub: ['- 前置：…'] };
  assert.equal(await iss.addAsk(dir, 'T-9', arg), 1);
  const f = path.join(dir, 'ISSUES.md');
  const one = fs.readFileSync(f, 'utf8');
  assert.equal(one, '# ISSUES\n- [ ] T-8 〔我〕〔執行〕前一張\n- [ ] T-9 〔Claude〕〔執行〕標題\n  - 備註：x\n  - 待確認：\n    1. GAP-1 缺口（A 甲／B 乙）\n      - 前置：…\n- [ ] T-10 〔我〕〔執行〕後一張\n');
  assert.equal(await iss.addAsk(dir, 'T-9', { text: '  GAP-1 缺口（A 甲／B 乙） ', sub: ['- 前置：…'] }), 1);
  assert.equal(fs.readFileSync(f, 'utf8'), one);
  assert.equal(await iss.addAsk(dir, 'T-9', { text: 'GAP-1 缺口（A 甲／B 乙）' }), 2, '子行不同算另一題');
});

test('AC5.3 addAsk 拒絕歸檔票與含換行或｜的題文', async () => {
  const iss = await import('../core/issues.js');
  const dir1 = ASK_DIR('ask-arch', { 'ISSUES.md': '- [ ] T-1 〔我〕〔執行〕a\n', 'ISSUES-archive.md': '- [x] T-9 〔我〕〔執行〕舊\n' });
  const dir2 = ASK_DIR('ask-bad', { 'ISSUES.md': '- [ ] T-9 〔我〕〔執行〕a\n' });
  const snap = (d) => ['ISSUES.md', 'ISSUES-archive.md'].map((n) => { try { return fs.readFileSync(path.join(d, n), 'utf8'); } catch { return null; } });
  const s1 = snap(dir1), s2 = snap(dir2);
  await assert.rejects(iss.addAsk(dir1, 'T-9', { text: 'AC1.1 x' }), (e) => e.code === 'ARCHIVED' && /先把該票改回未完成/.test(e.message));
  await assert.rejects(iss.addAsk(dir1, 'T-77', { text: 'AC1.1 x' }), (e) => e.code === 'NOT_FOUND');
  await assert.rejects(iss.addAsk(dir2, 'T-9', { text: 'AC1.1 a\nb' }), (e) => e.code === 'BAD_TEXT');
  await assert.rejects(iss.addAsk(dir2, 'T-9', { text: 'AC1.1 a', sub: ['- 前置：x\ny'] }), (e) => e.code === 'BAD_TEXT');
  await assert.rejects(iss.addAsk(dir2, 'T-9', { text: '   ' }), (e) => e.code === 'BAD_TEXT');
  assert.deepEqual(snap(dir1), s1); assert.deepEqual(snap(dir2), s2);
  // CC-132：「｜」改成照收（缺口題句尾格式就用它），測試名稱沿用 T-029 追溯表
  assert.equal(await iss.addAsk(dir2, 'T-9', { text: 'GAP-1 x（A 甲／B 乙）預設：A｜理由：一句話｜已自動套用', sub: ['- 前置：x｜y'] }), 1);
  const src = fs.readFileSync(path.join(dir2, 'ISSUES.md'), 'utf8'), a = iss.parseIssues(src)[0].asks[0];
  assert.deepEqual([a.text, a.defOpt, a.settled], ['GAP-1 x', 'A 甲', true]);
  assert.ok(src.includes('\n      - 前置：x｜y\n'), src);
});

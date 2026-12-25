// 相關筆記支援 codex 與 gemini：各家 store 的 noteTouches（從存檔抓出碰過的 .md／.html／圖片／pdf）＋ core/notes.js 的 touchesOf 換 collector。
// codex：寫檔＝apply_patch 的 `*** Add File:`／`*** Update File:`／`*** Move to:`（可靠）；讀檔＝工具呼叫指令裡的路徑（cat／sed／head…，
//   只收當下存在的檔、略過 glob 與 -g／--glob 這類旗標後面的樣式）。gemini：toolCalls 的 read_file／write_file／replace（status:error 不算）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-notes-agents-'));
process.env.CC_HOME = path.join(ROOT, 'cc');
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

const agents = await import('../core/agents/index.js');
const { touchesOf, buildNotes } = await import('../core/notes.js');
const codex = agents.get('codex').store, gemini = agents.get('gemini').store;

const PROJ = path.join(ROOT, 'proj');
fs.mkdirSync(path.join(PROJ, 'docs'), { recursive: true });
for (const f of ['docs/PRD_v1.0_懶人日記.md', 'AGENTS.md', 'README.md', 'docs/plan.html', 'docs/shot.png']) fs.writeFileSync(path.join(PROJ, f), 'x');

const TS = '2026-11-22T10:00:00.000Z';
const L = (type, payload, ts = TS) => JSON.stringify({ timestamp: ts, type, payload });
const paths = (touches) => touches.map((t) => path.relative(PROJ, t.path).split(path.sep).join('/')).sort(); // Windows 的 \ 也統一成 /
const JS_PROJ = PROJ.replace(/\\/g, '\\\\'); // 嵌進 JS 字串的路徑：反斜線要跳脫（真的 codex 寫出的 JS 字串就是這樣）
const ckey = (rows) => rows.map((r) => r.path);

test('codex：0.171 的 exec 包裝——apply_patch 的新增／修改（JS 字串裡的 \\n）、指令讀的檔；glob、-g 樣式、不存在的檔、刪除都不算', () => {
  const lines = [
    L('response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'text(await tools.exec_command({cmd:"cat docs/PRD_v1.0_懶人日記.md","max_output_tokens":18000}));' }),
    L('response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'c2', input: 'text(await tools.exec_command({cmd:"pwd; rg --files -g \'AGENTS.md\' -g \'*.md\' -g \'!node_modules\'; ls docs/*.html; cat docs/missing.md"}));' }),
    L('response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'c3', input: `text(await tools.apply_patch("*** Begin Patch\\n*** Add File: ${JS_PROJ}/docs/new.md\\n+# 新\\n+見 README.md\\n*** Update File: docs/plan.html\\n@@\\n-a\\n+b\\n*** Delete File: docs/old.md\\n*** End Patch"));` }),
  ];
  const acc = codex.noteTouches(lines.join('\n') + '\n', PROJ, { failed: new Set(), uses: [] }, { isNote: (p) => /\.(md|html|png)$/i.test(p) });
  assert.deepEqual(paths(acc.uses), ['docs/PRD_v1.0_懶人日記.md', 'docs/missing.md', 'docs/new.md', 'docs/plan.html'].sort(),
    'AGENTS.md 只是 rg -g 的樣式、README.md 只出現在 patch 內文、old.md 是刪除');
  assert.deepEqual(acc.uses.filter((u) => u.maybe).map((u) => path.basename(u.path)).sort(), ['PRD_v1.0_懶人日記.md', 'missing.md'], '讀檔指令的參數是候選（存不存在由 touchesOf 判斷）；patch 寫的不是');
  assert.ok(acc.uses.every((u) => u.ts === Date.parse(TS)));
});

test('codex：舊格式也認——function_call 的 shell／exec_command 參數、custom_tool_call apply_patch 的原始 patch、Move to', () => {
  const lines = [
    L('response_item', { type: 'function_call', name: 'shell', call_id: 'a', arguments: JSON.stringify({ command: ['bash', '-lc', "sed -n '1,80p' README.md"] }) }),
    L('response_item', { type: 'function_call', name: 'exec_command', call_id: 'b', arguments: JSON.stringify({ cmd: 'head -50 docs/plan.html' }) }),
    L('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c', input: '*** Begin Patch\n*** Update File: docs/a.md\n*** Move to: docs/b.md\n@@\n-x\n+y\n*** End Patch' }),
    L('event_msg', { type: 'agent_message', message: '我看了 AGENTS.md' }), // 對話文字不算
  ];
  const acc = codex.noteTouches(lines.join('\n') + '\n', PROJ, { failed: new Set(), uses: [] }, { isNote: (p) => /\.(md|html)$/i.test(p) });
  assert.deepEqual(paths(acc.uses), ['README.md', 'docs/a.md', 'docs/b.md', 'docs/plan.html']);
});

test('codex：只收讀檔指令的參數（echo、程式註解提到的不算）；相對路徑以那次呼叫的 workdir 為準；原始 patch 的 Windows 路徑不被當成跳脫', () => {
  const isNote = (p) => /\.(md|html|pdf)$/i.test(p);
  const lines = [
    L('response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'e1', input: '// see ~/Documents/private/plan.md\ntext(await tools.exec_command({cmd:"echo ~/Desktop/scan.pdf; cat a.md", workdir:"sub"}));\ntext(await tools.exec_command({cmd:"head -5 b.md"}));' }),
    L('response_item', { type: 'function_call', name: 'shell', call_id: 'e2', arguments: JSON.stringify({ command: ['bash', '-lc', 'cat c.md'], workdir: '/abs/dir' }) }),
    L('response_item', { type: 'local_shell_call', call_id: 'e3', action: { type: 'exec', command: ['cat', 'd.md'], working_directory: '/abs/w' } }),
    L('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'e4', input: '*** Begin Patch\n*** Add File: C:\\Users\\rex\\notes\\new.md\n+x\n*** End Patch' }),
  ];
  const acc = codex.noteTouches(lines.join('\n') + '\n', PROJ, { failed: new Set(), uses: [] }, { isNote });
  const got = acc.uses.map((u) => u.path);
  assert.ok(got.includes(path.join(PROJ, 'sub', 'a.md')), 'workdir:"sub"');
  assert.ok(got.includes(path.join(PROJ, 'b.md')), '沒有 workdir 的那次用對話的 cwd');
  // resolve：Windows 上絕對路徑會補磁碟代號（POSIX 上與 normalize 相同）
  assert.ok(got.includes(path.resolve('/abs/dir/c.md')) && got.includes(path.resolve('/abs/w/d.md')), 'JSON 參數與 local_shell_call 的工作目錄');
  assert.ok(!got.some((p) => /plan\.md$|scan\.pdf$/.test(p)), 'echo 與註解提到的不算');
  assert.ok(got.some((p) => p.includes('C:\\Users\\rex\\notes\\new.md')), `原始 patch 的反斜線原樣保留：${got.join(' | ')}`);
});

test('gemini：同一個 id 先記成執行中、之後變成 error／cancelled＝整個拿掉（touchesOf 的 settle）', async () => {
  const file = path.join(ROOT, 'gemini-progress.jsonl');
  const call = (status) => JSON.stringify({ id: 'm1', timestamp: TS, type: 'gemini', content: '', toolCalls: [{ id: 'tp', name: 'read_file', args: { file_path: 'README.md' }, status, timestamp: TS }] });
  fs.writeFileSync(file, call('executing') + '\n');
  assert.deepEqual(paths(await touchesOf(file, PROJ, gemini.noteTouches)), ['README.md']);
  fs.appendFileSync(file, call('error') + '\n');
  assert.deepEqual(await touchesOf(file, PROJ, gemini.noteTouches), []);
});

test('touchesOf：讀檔指令的候選每次才看存不存在——指令建出的檔（cat > x.md）之後出現也會列', async () => {
  const file = path.join(ROOT, 'rollout-later.jsonl'), later = path.join(PROJ, 'later.md');
  fs.writeFileSync(file, L('response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'w', input: 'tools.exec_command({cmd:"cat > later.md <<EOF"})' }) + '\n');
  assert.deepEqual(await touchesOf(file, PROJ, codex.noteTouches), [], '還沒建出來');
  fs.writeFileSync(later, '# later');
  assert.deepEqual(paths(await touchesOf(file, PROJ, codex.noteTouches)), ['later.md'], '檔案沒變（快取命中）也重新看存在');
});

test('gemini：toolCalls 的 read_file／write_file／replace（相對路徑以 cwd 為準）＋ run_shell_command 讀的檔；status:error、其他工具、非筆記副檔名不算', () => {
  const msg = (toolCalls) => JSON.stringify({ id: 'm' + Math.random(), timestamp: TS, type: 'gemini', content: '', toolCalls });
  const lines = [
    JSON.stringify({ sessionId: 's', projectHash: 'h', startTime: TS, kind: 'main' }),
    msg([{ id: 't1', name: 'read_file', args: { file_path: 'docs/PRD_v1.0_懶人日記.md' }, status: 'success', timestamp: TS }]),
    msg([{ id: 't2', name: 'write_file', args: { file_path: path.join(PROJ, 'docs/out.md'), content: '…' }, status: 'success', timestamp: TS }]),
    msg([{ id: 't3', name: 'replace', args: { file_path: 'docs/plan.html', old_string: 'a', new_string: 'b' }, status: 'success', timestamp: TS }]),
    msg([{ id: 't4', name: 'read_file', args: { file_path: 'docs/nope.md' }, status: 'error', timestamp: TS }]),
    msg([{ id: 't5', name: 'read_file', args: { file_path: 'v2/core/paths.js' }, status: 'success', timestamp: TS }]),
    msg([{ id: 't6', name: 'list_directory', args: { dir_path: 'docs' }, status: 'success', timestamp: TS }]),
    msg([{ id: 't7', name: 'run_shell_command', args: { command: 'cat README.md; rg -g "AGENTS.md" x', description: '看說明' }, status: 'success', timestamp: TS }]),
    msg([{ id: 't8', name: 'run_shell_command', args: { command: 'cat AGENTS.md' }, status: 'error', timestamp: TS }]),
  ];
  const acc = gemini.noteTouches(lines.join('\n') + '\n', PROJ, { failed: new Set(), uses: [] }, { isNote: (p) => /\.(md|html)$/i.test(p) });
  const kept = acc.uses.filter((u) => !acc.failed.has(u.id));
  assert.deepEqual(paths(kept), ['README.md', 'docs/PRD_v1.0_懶人日記.md', 'docs/out.md', 'docs/plan.html'], 'run_shell_command 的 cat 也算（-g 樣式、失敗的不算）');
  assert.ok(acc.failed.has('t4') && acc.failed.has('t8'), 'error 的 id 記進 failed');
});

test('touchesOf 帶 collector：codex rollout 一路 append 也增量讀到新的；buildNotes 照常併檔與去重', async () => {
  const file = path.join(ROOT, 'rollout.jsonl');
  fs.writeFileSync(file, L('session_meta', { id: 'x', cwd: PROJ }) + '\n' + L('response_item', { type: 'custom_tool_call', name: 'exec', call_id: '1', input: 'tools.exec_command({cmd:"cat README.md"})' }) + '\n');
  assert.deepEqual(paths(await touchesOf(file, PROJ, codex.noteTouches)), ['README.md']);
  fs.appendFileSync(file, L('response_item', { type: 'custom_tool_call', name: 'exec', call_id: '2', input: 'tools.apply_patch("*** Begin Patch\\n*** Update File: docs/plan.html\\n*** End Patch")' }, '2026-11-22T11:00:00.000Z') + '\n');
  const t = await touchesOf(file, PROJ, codex.noteTouches);
  assert.deepEqual(paths(t), ['README.md', 'docs/plan.html']);
  assert.deepEqual(ckey(buildNotes(t)).map((p) => path.basename(p)).sort(), ['README.md', 'plan.html']);
});

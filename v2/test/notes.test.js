// 相關筆記：jsonl 解析、清單規則、重新命名、開啟方式（dry run，不真的開程式）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractTouches, buildNotes, renameNote, openNote, keyOf } from '../core/notes.js';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-notes-'));
const P = (n) => path.join(DIR, n);
const use = (id, name, file, ts) => ({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', id, name, input: { file_path: file } }] } });
const result = (id, err) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: err, content: 'x' }] } });
const jsonl = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n');

test('extractTouches：只收 Read/Write/Edit 的 .md/.html，失敗的不算，相對路徑以 cwd 解析', () => {
  const t = extractTouches(jsonl(
    use('a', 'Read', P('規格.md'), '2026-10-28T00:00:01Z'), result('a', false),
    use('b', 'Read', P('main.cs'), '2026-10-28T00:00:02Z'),
    use('c', 'Read', P('不存在.md'), '2026-10-28T00:00:03Z'), result('c', true),
    use('d', 'Write', P('圖.html'), '2026-10-28T00:00:04Z'),
    use('e', 'Edit', 'docs/x.md', '2026-10-28T00:00:05Z'),
    use('f', 'Grep', P('y.md'), '2026-10-28T00:00:06Z'),
    use('g', 'Edit', P('ISSUES.md'), '2026-10-28T00:00:07Z'),
  ), DIR);
  assert.deepEqual(t.map((x) => path.basename(x.path)), ['規格.md', '圖.html', 'x.md']);
  assert.equal(t[2].path, path.join(DIR, 'docs', 'x.md'));
});

test('buildNotes：去重取首次位置、同名 md/html 只留 html、移除後再碰到才回來、改名跟著走', () => {
  const ts = (n) => n * 1000;
  const touches = [
    { path: P('a.md'), ts: ts(1) }, { path: P('b.md'), ts: ts(2) }, { path: P('a.md'), ts: ts(3) },
    { path: P('c.md'), ts: ts(4) }, { path: P('a.html'), ts: ts(5) },
  ];
  const none = () => false;
  assert.deepEqual(buildNotes(touches, { exists: none }).map((x) => x.name), ['a.html', 'b.md', 'c.md']);
  // c.html 只在磁碟上存在也併成 html
  assert.deepEqual(buildNotes(touches, { exists: (p) => p === P('c.html') }).map((x) => x.name), ['a.html', 'b.md', 'c.html']);
  // 移除 b（時間 2.5 之後沒再碰）→ 消失；移除 a.html 在 4 → 5 又碰到 → 回來
  const hidden = { [keyOf(P('b.md'))]: ts(2.5), [keyOf(P('a.html'))]: ts(4) };
  assert.deepEqual(buildNotes(touches, { hidden, exists: none }).map((x) => x.name), ['a.html', 'c.md']);
  assert.deepEqual(buildNotes(touches, { renamed: { [keyOf(P('b.md'))]: P('d.md') }, exists: none }).map((x) => x.name), ['a.html', 'd.md', 'c.md']);
});

test('renameNote：同名 md/html 一起改；目標已存在就取消、不覆寫', async () => {
  fs.writeFileSync(P('r.md'), 'm'); fs.writeFileSync(P('r.html'), 'h'); fs.writeFileSync(P('taken.html'), 't');
  await assert.rejects(renameNote(P('r.md'), 'taken'), /已有同名檔案/);
  assert.ok(fs.existsSync(P('r.md')) && fs.existsSync(P('r.html')));
  await assert.rejects(renameNote(P('r.md'), 'a/b'), /檔名不合法/);
  const done = await renameNote(P('r.html'), '新名稱.html');
  assert.deepEqual(done.map(([, d]) => path.basename(d)).sort(), ['新名稱.html', '新名稱.md']);
  assert.ok(!fs.existsSync(P('r.md')) && fs.existsSync(P('新名稱.md')));
});

test('openNote（dry run）：.html 走瀏覽器、.md 走系統預設', { skip: process.platform !== 'win32' }, async () => {
  const html = (await openNote(P('中文 圖.html'), { dry: true })).split(/\r?\n/);
  assert.ok(html[0] === 'Invoke-Item' || /\.exe$/i.test(html[0]), html.join(' | '));
  if (html[0] !== 'Invoke-Item') assert.match(html[1], /(^|\s)file:\/\/\/\S+%20\S+\.html$/);
  assert.equal(await openNote(P('x.md'), { dry: true }), 'Invoke-Item');
  const web = (await openNote('https://github.com/o/r/issues/new?title=a&body=b', { dry: true })).split(/\r?\n/);
  assert.ok(web[0] === 'Start-Process' || /\.exe$/i.test(web[0]), web.join(' | '));
  if (web[0] !== 'Start-Process') assert.match(web[1], /https:\/\/github\.com\/o\/r\/issues\/new\?title=a&body=b/);
});

test('視覺化 html：從回應挖出完整 HTML，容忍 code fence 與前後說明', async () => {
  const { extractHtml, buildVisualizePrompt } = await import('../../features/notes/lib/visualize.js');
  assert.equal(extractHtml('好的：\n```html\n<!DOCTYPE html><html><body>x</body></html>\n```\n完成'), '<!DOCTYPE html><html><body>x</body></html>\n');
  assert.equal(extractHtml('<html lang="zh"><p>a</p></HTML>'), '<html lang="zh"><p>a</p></HTML>\n');
  assert.equal(extractHtml('沒有 html'), null);
  assert.equal(extractHtml('<html><body>被截斷'), null);
  assert.match(buildVisualizePrompt('a.md', '# 標題'), /「a\.md」[\s\S]*# 標題/);
});

test('touchesOf：只讀新增的部分，結果與整檔解析一致；檔案被改短就整檔重讀', async () => {
  const { touchesOf } = await import('../core/notes.js');
  const f = P('s.jsonl');
  const rows = [use('a', 'Read', P('一.md'), '2026-10-28T00:00:01Z'), use('b', 'Read', P('二.md'), '2026-10-28T00:00:02Z')];
  const names = (t) => t.map((x) => path.basename(x.path));
  fs.writeFileSync(f, jsonl(...rows) + '\n');
  assert.deepEqual(names(await touchesOf(f, DIR)), ['一.md', '二.md']);
  // 之後才出現的失敗結果要回頭剔掉先前收進來的；最後一行還沒換行也要算
  rows.push(result('b', true), use('c', 'Write', P('三.html'), '2026-10-28T00:00:03Z'));
  fs.writeFileSync(f, jsonl(...rows));
  assert.deepEqual(names(await touchesOf(f, DIR)), ['一.md', '三.html']);
  rows.push(use('d', 'Edit', P('四.md'), '2026-10-28T00:00:04Z'));
  fs.writeFileSync(f, jsonl(...rows) + '\n');
  assert.deepEqual(await touchesOf(f, DIR), extractTouches(jsonl(...rows), DIR));
  fs.writeFileSync(f, jsonl(use('z', 'Read', P('五.md'), '2026-10-28T00:00:05Z')) + '\n');
  assert.deepEqual(names(await touchesOf(f, DIR)), ['五.md']);
});

// ── CC-51：spec 開發對話自動列出 _報告.html；docs/specs/*_evidence/ 底下的證據不列 ─────────────
const ask = (text, ts) => ({ type: 'user', timestamp: ts, message: { role: 'user', content: text } });

test('CC-51 spec 開發對話自動列出同一份 spec 的 _報告.html（檔案存在才列）', async () => {
  const { touchesOf } = await import('../core/notes.js');
  const proj = P('proj51'), other = P('別處的 specs');
  fs.mkdirSync(path.join(proj, 'docs', 'specs'), { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  const f = P('s51.jsonl');
  const names = (t) => t.map((x) => path.relative(DIR, x.path).replace(/\\/g, '/'));
  // 相對路徑的 spec（全自動）：報告還沒寫出來時不列，寫出來後就列
  fs.writeFileSync(f, jsonl(ask('請照 docs/specs/T-9_匯出.md 全自動開發 T-9：不要停下等我', '2026-11-26T00:00:01Z'), use('a', 'Read', path.join(proj, 'README.md'), '2026-11-26T00:00:02Z')) + '\n');
  assert.deepEqual(names(await touchesOf(f, proj)), ['proj51/README.md'], '報告還不存在');
  fs.writeFileSync(path.join(proj, 'docs', 'specs', 'T-9_報告.html'), '<html></html>');
  fs.appendFileSync(f, jsonl(use('b', 'Read', path.join(proj, 'a.md'), '2026-11-26T00:00:03Z')) + '\n');
  assert.deepEqual(names(await touchesOf(f, proj)), ['proj51/docs/specs/T-9_報告.html', 'proj51/README.md', 'proj51/a.md'], 'Claude 沒碰過也列出');
  // 絕對路徑、含空白的 spec（一般開發）：報告在 spec 同一個資料夾
  fs.writeFileSync(path.join(other, 'X-2_報告.html'), '<html></html>');
  const g = P('s51b.jsonl');
  fs.writeFileSync(g, jsonl(ask(`請照 ${path.join(other, 'X-2_y.md')} 開發 X-2：一次做一個切片`, '2026-11-26T00:00:01Z')) + '\n');
  assert.deepEqual(names(await touchesOf(g, proj)), ['別處的 specs/X-2_報告.html']);
  // 不是開發指示的第一句：不加
  const h = P('s51c.jsonl');
  fs.writeFileSync(h, jsonl(ask('先等一下。請照 docs/specs/T-9_匯出.md 全自動開發 T-9：', '2026-11-26T00:00:01Z')) + '\n');
  assert.deepEqual(await touchesOf(h, proj), []);
  // spec 標題帶全形冒號（例「T-003_T-001 v3：UI….md」）：仍認得是開發指示、照樣列報告
  fs.writeFileSync(path.join(proj, 'docs', 'specs', 'T-3_報告.html'), '<html></html>');
  const k = P('s51d.jsonl');
  fs.writeFileSync(k, jsonl(ask('請照 docs/specs/T-3_T-1 v3：UI 支援.md 全自動開發 T-3：不要停下等我', '2026-11-26T00:00:01Z')) + '\n');
  assert.deepEqual(names(await touchesOf(k, proj)), ['proj51/docs/specs/T-3_報告.html']);
});

test('Windows：Bash 指令裡 git-bash 寫法的 /c/Users/… 路徑轉回磁碟代號', { skip: process.platform !== 'win32' }, async () => {
  const { resolvePath } = await import('../core/agents/notescan.js');
  assert.equal(resolvePath('/c/Users/x/docs/a.md', 'D:\\p'), 'c:\\Users\\x\\docs\\a.md');
  assert.equal(resolvePath('/d', 'C:\\p'), 'd:\\');
  assert.equal(resolvePath('/cc/a.md', 'C:\\p'), '\\cc\\a.md', '不是單一字母的不轉');
});

test('CC-51 docs/specs/*_evidence/ 底下的截圖與文字證據不列進相關筆記', () => {
  const ev = (n) => path.join(DIR, 'docs', 'specs', 'T-9_evidence', n);
  const t = extractTouches(jsonl(
    use('a', 'Read', ev('AC1.1_畫面.jpg'), '2026-11-26T00:00:01Z'),
    use('b', 'Write', ev('notes.md'), '2026-11-26T00:00:02Z'),
    use('c', 'Read', path.join(DIR, 'docs', 'specs', 'T-9_evidence', 'sub', 'x.png'), '2026-11-26T00:00:03Z'),
    use('d', 'Write', path.join(DIR, 'docs', 'specs', 'T-9_報告.html'), '2026-11-26T00:00:04Z'),
    use('e', 'Read', path.join(DIR, 'docs', 'specs', 'T-9_匯出.md'), '2026-11-26T00:00:05Z'),
    use('f', 'Read', path.join(DIR, 'shots', 'my_evidence.png'), '2026-11-26T00:00:06Z'),
  ), DIR);
  assert.deepEqual(t.map((x) => path.basename(x.path)), ['T-9_報告.html', 'T-9_匯出.md', 'my_evidence.png']);
});

test('claude 的 Bash：讀寫檔指令的參數是候選（maybe）；認 cd 換目錄與 f=路徑 之後的 $f／${f}；失敗的不算', async () => {
  const { touchesOf } = await import('../core/notes.js');
  const sub = path.join(DIR, 'bash'); fs.mkdirSync(path.join(sub, 'docs', 'prototypes'), { recursive: true });
  for (const f of ['docs/prototypes/demo.html', 'docs/plan.md', 'docs/x.md', 'docs/err.md', 'docs/echo.md']) fs.writeFileSync(path.join(sub, f), 'x');
  const bash = (id, command, ts = '2026-10-28T00:00:01Z') => ({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const f = P('bash.jsonl');
  fs.writeFileSync(f, jsonl(
    bash('a', `cd ${sub}; f=docs/prototypes/demo.html; grep -n 'id=' $f | head; python3 - "\${f}" <<'PY'\nimport sys;p=sys.argv[1]\nPY`),
    bash('b', `cd ${sub} && sed -n 1,5p docs/plan.md`),
    bash('c', `cd ${sub}; echo cd elsewhere; cat docs/*.md docs/x.md docs/missing.md`),
    bash('d', `cd ${sub}; cat docs/err.md`), result('d', true),
    bash('e', `cd ${sub}; echo docs/echo.md; g=docs/echo.md; ls $g; cat $unknown`),
  ) + '\n');
  const t = await touchesOf(f, DIR);
  assert.deepEqual([...new Set(t.map((x) => path.relative(sub, x.path)))].sort(), ['docs/plan.md', 'docs/prototypes/demo.html', 'docs/x.md'].map(path.normalize));
});

test('pathsInText：絕對路徑（/、~/、C:\\、file://、反引號內可含空白）；網址、相對路徑、.md.bak 不算；#片段與全形標點切掉', async () => {
  const { pathsInText } = await import('../core/notes.js');
  const at = (t) => pathsInText(t, '/H');
  assert.deepEqual(at('用瀏覽器開 /U/p/app-v3.2.html#ws-foil，在手機畫面上推光。'), [path.normalize('/U/p/app-v3.2.html')]);
  assert.deepEqual(at('`~/n/計畫.md`。'), [path.normalize('/H/n/計畫.md')]);
  assert.deepEqual(at('[規格](/p/T-001.md) 與 /x/shot.png、/y/z.pdf'), ['/p/T-001.md', '/x/shot.png', '/y/z.pdf'].map(path.normalize));
  assert.deepEqual(at('`/Users/x/My Notes/a.md`'), [path.normalize('/Users/x/My Notes/a.md')]);
  assert.deepEqual(at('file:///C:/U/%E4%B8%AD.html'), [path.normalize('C:/U/中.html')]);
  for (const t of ['https://github.com/o/r/blob/main/README.md', 'docs/a.md', '/a/b.md.bak', '/a/b.mdx', '開 /Users/rex/a b/x.html', '/a/b.txt']) assert.deepEqual(at(t), [], t);
});

test('回覆文字提到的路徑：檔案存在才列、之後建出來就出現；只靠提到的標 mention，被工具碰過就不是', async () => {
  const { touchesOf } = await import('../core/notes.js');
  const say = (text, ts = '2026-12-08T00:00:01Z') => ({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text }] } });
  const userSay = (text) => ({ type: 'user', timestamp: '2026-12-08T00:00:00Z', message: { content: [{ type: 'text', text }] } });
  const m = path.join(DIR, 'mention'); fs.mkdirSync(m, { recursive: true });
  const proto = path.join(m, 'proto.html'), later = path.join(m, 'later.md'), touched = path.join(m, 'touched.md');
  fs.writeFileSync(proto, 'x'); fs.writeFileSync(touched, 'x');
  const f = P('mention.jsonl');
  fs.writeFileSync(f, jsonl(
    userSay(`使用者自己貼的 ${path.join(m, 'user.md')}`),
    say(`請開 ${proto}#ws 確認；之後會寫 ${later}`),
    say(`也看 ${touched}`), use('t', 'Read', touched, '2026-12-08T00:00:02Z'),
  ) + '\n');
  fs.writeFileSync(path.join(m, 'user.md'), 'x');
  const list = async () => buildNotes(await touchesOf(f, DIR)).map((x) => [x.name, !!x.mention]);
  assert.deepEqual(await list(), [['proto.html', true], ['touched.md', false]]);
  fs.writeFileSync(later, 'x');
  assert.deepEqual(await list(), [['proto.html', true], ['later.md', true], ['touched.md', false]]);
});

test('subagent：subagents/*.jsonl 的 Write／Edit 列進來（相對路徑依該行 cwd），Read 與文字提到的不收，失敗的不算', async () => {
  const { touchesOf } = await import('../core/notes.js');
  const f = P('main-sa.jsonl'), sa = path.join(DIR, 'main-sa', 'subagents'); fs.mkdirSync(sa, { recursive: true });
  const wt = path.join(DIR, 'wt'); fs.mkdirSync(path.join(wt, 'docs'), { recursive: true });
  fs.writeFileSync(f, jsonl(use('m', 'Read', P('主對話.md'), '2026-12-08T00:00:01Z')) + '\n');
  const row = (o) => ({ ...o, cwd: wt });
  fs.writeFileSync(path.join(sa, 'agent-a1.jsonl'), jsonl(
    row(use('r', 'Read', P('參考.md'), '2026-12-08T00:00:02Z')),
    row(use('w', 'Write', 'docs/原型.html', '2026-12-08T00:00:03Z')),
    row(use('e', 'Edit', P('改過.md'), '2026-12-08T00:00:04Z')),
    row(use('x', 'Edit', P('失敗.md'), '2026-12-08T00:00:05Z')), result('x', true),
    row({ type: 'assistant', timestamp: '2026-12-08T00:00:06Z', message: { content: [{ type: 'text', text: `看 ${P('主對話.md')} 與 ${P('提到.md')}` }] } }),
  ) + '\n');
  fs.writeFileSync(path.join(sa, 'agent-a1.meta.json'), '{}');
  const t = await touchesOf(f, DIR);
  assert.deepEqual(t.map((x) => x.path), [P('主對話.md'), path.join(wt, 'docs', '原型.html'), P('改過.md')]);
  // 沒有 subagents 資料夾的對話照舊
  const g = P('plain.jsonl'); fs.writeFileSync(g, jsonl(use('p', 'Read', P('甲.md'), '2026-12-08T00:00:01Z')) + '\n');
  assert.deepEqual((await touchesOf(g, DIR)).map((x) => x.path), [P('甲.md')]);
});

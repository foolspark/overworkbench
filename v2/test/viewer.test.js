// 檔案檢視頁（#71）：簽章網址、路徑解析、能看的範圍、回應標頭；拋棄式 CC_HOME 起真的 server 打 /view。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-view-')));
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_HOME = HOME;
const PROJ = path.join(HOME, 'work', '專案 V');
const OUT = path.join(PROJ, 'out');
const SID = '55555555-5555-4555-8555-555555555555';
const { createViewKeys, parseViewPath, resolveTarget, within, headersFor, mdPage, TYPES } = await import('../core/viewer.js');
const { renameNote } = await import('../core/notes.js');

const use = (id, name, file) => ({ type: 'assistant', sessionId: SID, cwd: PROJ, timestamp: '2020-01-01T00:00:01Z', message: { content: [{ type: 'tool_use', id, name, input: { file_path: file } }] } });
let srv, base, H, items;
// fetch 會先把網址裡的 ../ 正規化掉：要送原樣的路徑得用 http.request
const raw = (p) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: new URL(base).port, path: encodeURI(p).replace(/%25/g, '%'), agent: false }, (res) => { res.resume(); resolve(res.statusCode); });
  r.on('error', reject); r.end();
});

before(async () => {
  fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'mock.html'), '<!doctype html><title>m</title><img src="img/a.png"><script>parent</script>');
  fs.writeFileSync(path.join(OUT, 'img', 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(OUT, 'style.css'), 'body{}');
  fs.writeFileSync(path.join(OUT, 'secret.env'), 'TOKEN=x');
  fs.writeFileSync(path.join(OUT, '.hidden.css'), 'x');
  fs.writeFileSync(path.join(PROJ, '規格.md'), '# 標題\n\n中文內容 <script>alert(1)</script>\n');
  fs.writeFileSync(path.join(PROJ, 'shot.png'), Buffer.from([0x89, 0x50]));
  fs.writeFileSync(path.join(PROJ, 'other.css'), 'x'); // md 所在目錄：沒有 html，不放行資源
  const dir = path.join(HOME, 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SID + '.jsonl'), [
    { type: 'user', sessionId: SID, cwd: PROJ, timestamp: '2026-11-18T00:00:00Z', message: { role: 'user', content: '測試' } },
    use('a', 'Write', path.join(OUT, 'mock.html')), use('b', 'Write', path.join(PROJ, '規格.md')), use('c', 'Read', path.join(PROJ, 'shot.png')),
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.mkdirSync(path.join(HOME, 'cc-client'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'cc-client', 'v2-settings.json'), JSON.stringify({ plugins: { notes: true } }));
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0 });
  base = srv.url.replace(/\/$/, ''); H = { 'x-cc-token': srv.token };
  const r = await fetch(`${base}/api/conversations/${SID}/notes`, { headers: H }).then((x) => x.json());
  assert.equal(r.ok, true, JSON.stringify(r));
  items = Object.fromEntries(r.items.map((x) => [x.name, x]));
});
after(() => { srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

test('簽章網址：同一把金鑰驗得過；換金鑰、改對話 id、改簽章都不行', () => {
  const k = createViewKeys();
  const u = k.url(SID, path.join(OUT, 'mock.html'));
  const v = k.verify(u);
  assert.equal(v.convId, SID); assert.equal(v.dir, OUT); assert.deepEqual(v.rel, ['mock.html']);
  assert.equal(createViewKeys().verify(u), null, '別的行程（重啟後）發的不算');
  assert.equal(k.verify(u.replace(SID, SID.replace(/5$/, '6'))), null);
  const parts = u.split('/'); parts[3] = parts[3].replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
  assert.equal(k.verify(parts.join('/')), null);
  k.rotate();
  assert.equal(k.verify(u), null, 'rotate 後舊網址失效');
});

test('parseViewPath：擋 ..、. 開頭、編碼過的分隔符、相對目錄、格式不完整', () => {
  const k = createViewKeys();
  const u = k.url(SID, path.join(OUT, 'mock.html'));
  const head = u.slice(0, u.lastIndexOf('/') + 1);
  assert.ok(parseViewPath(head + 'img/a.png'));
  assert.ok(parseViewPath(head + '%E4%B8%AD.png?x=1'), '中文檔名、query 忽略');
  for (const bad of ['../x.png', 'img/../../x', '.git/config', '.hidden.css', '..%2F..%2Fx', 'a%5Cb.png', 'c%3A.png', '%00.png', 'img//a.png', '%E0%A4%A.png', ''])
    assert.equal(parseViewPath(head + bad), null, bad);
  assert.equal(parseViewPath('/view/x'), null);
  assert.equal(parseViewPath('/api/x'), null);
  const rel = `/view/${SID}/${'a'.repeat(32)}/${Buffer.from('rel/dir').toString('base64url')}/x.png`;
  assert.equal(parseViewPath(rel), null, '目錄必須是絕對路徑');
});

test('resolveTarget：清單上的檔案本身，或清單上 html 的目錄底下、已知類型的資源；其他不給', () => {
  const notes = [{ path: path.join(OUT, 'mock.html'), ext: 'html' }, { path: path.join(PROJ, '規格.md'), ext: 'md' }];
  const at = (dir, ...rel) => resolveTarget({ dir, rel }, notes);
  assert.equal(at(OUT, 'mock.html').ext, '.html');
  assert.equal(at(OUT, 'img', 'a.png').ext, '.png', 'html 的子目錄資源');
  assert.equal(at(OUT, 'secret.env'), null, '不認得的副檔名');
  assert.equal(at(OUT, 'data.json'), null, 'json／md／pdf／html 不當資源放行（要本身在清單上）');
  assert.equal(at(OUT, 'other.md'), null);
  assert.equal(resolveTarget({ dir: OUT, rel: ['img', 'a.png'] }, [{ path: path.join(OUT, 'mock.html'), ext: 'html', exists: false }]), null, 'html 已刪除：不再放行它的目錄');
  const said = [{ path: path.join(OUT, 'mock.html'), ext: 'html', mention: true }];
  assert.equal(resolveTarget({ dir: OUT, rel: ['mock.html'] }, said).ext, '.html', '只靠回覆提到的 html：本身看得到');
  assert.equal(resolveTarget({ dir: OUT, rel: ['img', 'a.png'] }, said), null, '只靠回覆提到的 html：不放行它的目錄');
  if (process.platform !== 'win32') assert.equal(resolveTarget({ dir: OUT.toUpperCase(), rel: ['a.png'] }, notes), null, '大小寫敏感的平台照字面比');
  assert.equal(at(PROJ, '規格.md').ext, '.md');
  assert.equal(at(PROJ, 'other.css'), null, 'md 所在目錄沒有 html：不放行資源');
  assert.equal(at(path.dirname(PROJ), 'x.png'), null);
});

test('within：realpath 後要在目錄底下、任何一段都不能以 . 開頭（8.3 短檔名解開後的 .claude 也擋）', () => {
  const fake = (m) => (p) => { if (!(p in m)) throw new Error('ENOENT'); return m[p]; };
  const D = path.join(path.sep, 'h', 'u');
  const rp = fake({ [D]: D, [path.join(D, 'CLAUDE~1', 's.css')]: path.join(D, '.claude', 's.css'), [path.join(D, 'a', 'b.png')]: path.join(D, 'a', 'b.png'), [path.join(D, 'ln.png')]: path.join(path.sep, 'etc', 'x.png') });
  assert.equal(within(path.join(D, 'CLAUDE~1', 's.css'), D, { realpath: rp }), null);
  assert.equal(within(path.join(D, 'a', 'b.png'), D, { realpath: rp }), path.join(D, 'a', 'b.png'));
  assert.equal(within(path.join(D, 'ln.png'), D, { realpath: rp }), null, 'symlink 逃出目錄');
  assert.equal(within(path.join(D, 'nope.png'), D, { realpath: rp }), null);
});

test('headersFor：一律 nosniff／no-store／no-referrer；html、svg 是 sandbox（沒有 allow-same-origin）；md 連 script 都不給', () => {
  for (const ext of Object.keys(TYPES)) {
    const h = headersFor(ext);
    assert.equal(h['X-Content-Type-Options'], 'nosniff'); assert.equal(h['Cache-Control'], 'no-store'); assert.equal(h['Referrer-Policy'], 'no-referrer');
    assert.ok(!/allow-same-origin/.test(h['Content-Security-Policy'] || ''), ext);
  }
  for (const ext of ['.html', '.htm', '.svg']) assert.match(headersFor(ext)['Content-Security-Policy'], /^sandbox allow-scripts /);
  const md = headersFor('.md')['Content-Security-Policy'];
  assert.match(md, /^sandbox /); assert.ok(!/allow-scripts/.test(md)); assert.match(md, /default-src 'none'/);
  assert.equal(headersFor('.png')['Content-Security-Policy'], undefined);
  assert.match(headersFor('.md')['Content-Type'], /charset=utf-8/);
});

test('mdPage：用 md.js 渲染、內容裡的 HTML 被跳脫、有 viewport 與 charset', () => {
  const html = mdPage('a<b>.md', '# 標題\n\n<script>alert(1)</script>');
  assert.match(html, /<meta charset="utf-8">/); assert.match(html, /name="viewport"/);
  assert.match(html, /<h1[^>]*>標題<\/h1>/);
  assert.ok(!html.includes('<script>'), '沒有任何 script');
  assert.match(html, /<title>a&lt;b&gt;\.md<\/title>/);
});

test('GET notes：每一項帶 view 網址；圖片也列出；viewer 依平台（本機 Windows 才由電腦開）', async () => {
  assert.deepEqual(Object.keys(items).sort(), ['mock.html', 'shot.png', '規格.md'].sort());
  const r = await fetch(`${base}/api/conversations/${SID}/notes`, { headers: H }).then((x) => x.json());
  assert.equal(r.viewer, process.platform !== 'win32');
  for (const it of r.items) assert.match(it.view, /^\/view\//);
});

test('GET /view：html 帶 sandbox；相對資源載得到；md 渲染成頁面；圖片原樣', async () => {
  const page = await fetch(base + items['mock.html'].view);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await page.text(), /img\/a\.png/);
  const dirUrl = items['mock.html'].view.replace(/[^/]+$/, '');
  const img = await fetch(base + dirUrl + 'img/a.png');
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(await img.arrayBuffer().then((b) => b.byteLength), 4, '內容完整（沒有 Content-Length 也一樣）');
  assert.equal((await fetch(base + dirUrl + 'style.css')).status, 200);
  const md = await fetch(base + items['規格.md'].view);
  assert.equal(md.status, 200); assert.match(md.headers.get('content-type'), /text\/html; charset=utf-8/);
  const body = await md.text();
  assert.match(body, /<h1[^>]*>標題<\/h1>/); assert.ok(!body.includes('<script>'));
  const png = await fetch(base + items['shot.png'].view);
  assert.equal(png.status, 200); assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(base + items['shot.png'].view, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(base + items['規格.md'].view, { method: 'HEAD' })).status, 200);
});

test('GET /view?shell=1：standalone 用的外殼頁——零腳本、不帶 token、有返回工作台；圖片用 img、其他用 iframe 載原網址（#72）', async () => {
  for (const [name, tag] of [['mock.html', 'iframe'], ['規格.md', 'iframe'], ['shot.png', 'img']]) {
    const u = items[name].view;
    const r = await fetch(base + u + '?shell=1');
    assert.equal(r.status, 200, name);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/); assert.match(csp, /frame-ancestors 'none'/); assert.ok(!/script-src/.test(csp) && !/sandbox/.test(csp), csp);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    const body = await r.text();
    assert.ok(!body.includes('<script'), name); assert.ok(!body.includes(srv.token), '外殼不含 token');
    assert.match(body, /<a href="\/">/);
    assert.ok(body.includes(`<${tag} src="${u}"`), `${name} 用 ${tag} 載原網址`);
  }
  assert.equal((await fetch(base + items['mock.html'].view.replace(/[^/]+$/, '') + 'nope.html?shell=1')).status, 404, '範圍外的不給外殼');
  const bad = items['mock.html'].view.replace(/\/view\/([^/]+)\/([^/]+)\//, (m, a) => `/view/${a}/${'A'.repeat(32)}/`);
  assert.equal((await fetch(base + bad + '?shell=1')).status, 404, '壞簽章不給外殼');
});

test('GET /view：範圍外、壞簽章、點開頭、POST、外掛關閉一律 404／405，而且不會掉到靜態檔', async () => {
  const dirUrl = items['mock.html'].view.replace(/[^/]+$/, '');
  for (const p of ['secret.env', '.hidden.css', '../規格.md', '..%2F規格.md', 'img/../../規格.md', 'nope.png'])
    assert.equal(await raw(dirUrl + p), 404, p);
  const mdDir = items['規格.md'].view.replace(/[^/]+$/, '');
  assert.equal((await fetch(base + mdDir + 'other.css')).status, 404, 'md 的目錄不放行資源');
  const bad = items['mock.html'].view.replace(/\/view\/([^/]+)\/([^/]+)\//, (m, a) => `/view/${a}/${'A'.repeat(32)}/`);
  assert.equal((await fetch(base + bad)).status, 404);
  assert.equal((await fetch(base + '/view/style.css')).status, 404, '/view 底下不會落到 express.static');
  assert.equal((await fetch(base + items['mock.html'].view, { method: 'POST' })).status, 405);
  await fetch(`${base}/api/plugins/toggle`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'notes', on: false }) });
  assert.equal((await fetch(base + items['mock.html'].view)).status, 404, '相關筆記插件關著不給看');
  await fetch(`${base}/api/plugins/toggle`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'notes', on: true }) });
  assert.equal((await fetch(base + items['mock.html'].view)).status, 200);
});

test('GET /view：從清單移除後就看不到；symlink 逃出目錄的不給', async () => {
  const link = path.join(OUT, 'img', 'escape.png');
  try { fs.symlinkSync(path.join(PROJ, 'shot.png'), link); } catch { /* Windows 沒權限建 symlink：只測移除 */ }
  if (fs.existsSync(link)) assert.equal((await fetch(base + items['mock.html'].view.replace(/[^/]+$/, '') + 'img/escape.png')).status, 404);
  const r = await fetch(`${base}/api/conversations/${SID}/notes/hide`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ path: items['shot.png'].path }) }).then((x) => x.json());
  assert.equal(r.ok, true);
  await new Promise((r) => setTimeout(r, 3100)); // 清單有 3 秒快取
  assert.equal((await fetch(base + items['shot.png'].view)).status, 404);
});

test('renameNote：圖片只改自己，不會拉著同名的 md／html', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-view-rn-'));
  fs.writeFileSync(path.join(d, 'a.png'), 'p'); fs.writeFileSync(path.join(d, 'a.md'), 'm');
  const done = await renameNote(path.join(d, 'a.png'), 'b.png');
  assert.deepEqual(done.map(([, x]) => path.basename(x)), ['b.png']);
  assert.ok(fs.existsSync(path.join(d, 'a.md')) && fs.existsSync(path.join(d, 'b.png')));
  fs.rmSync(d, { recursive: true, force: true });
});

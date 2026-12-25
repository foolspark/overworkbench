// T-013 R9／S6：靜態檔與 vendor 改用 etag＋Cache-Control: no-cache（每次都驗證，改了檔照樣拿到新內容）；首頁維持 no-store 與 token 注入
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-static-'));
process.env.CC_HOME = HOME;
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_SHELL_PATH = '1';
const { start } = await import('../server/index.js');
const fakePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
const servers = [];
after(async () => { for (const s of servers) await s.shutdown().catch(() => {}); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });
const boot = async (o = {}) => { const s = await start({ port: 0, ptySpawn: fakePty, ...o }); servers.push(s); return s; };

test('AC9.6 靜態檔與 vendor 改用 etag 驗證快取並回 304', async () => {
  const srv = await boot();
  for (const p of ['js/app.js', 'vendor/xterm/lib/xterm.js']) {
    const a = await fetch(srv.url + p);
    assert.equal(a.status, 200, `${p} 第一次 200`);
    const etag = a.headers.get('etag'), cc = a.headers.get('cache-control') || '';
    await a.arrayBuffer();
    assert.ok(etag, `${p} 有 ETag`);
    assert.match(cc, /no-cache/, `${p} 的 Cache-Control 含 no-cache（${cc}）`);
    assert.doesNotMatch(cc, /no-store/, `${p} 不含 no-store`);
    const b = await fetch(srv.url + p, { headers: { 'If-None-Match': etag, 'Cache-Control': 'max-age=0' } }); // 像瀏覽器重新整理時的驗證請求；只帶 If-None-Match 時 fetch 會自己補 Cache-Control: no-cache（強制不用快取）
    assert.equal(b.status, 304, `${p} 帶 If-None-Match 第二次 304`);
  }
});

test('AC9.7 靜態檔與延後載入模組內容變更後舊 etag 取得新內容', async () => {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-web-'));
  fs.mkdirSync(path.join(web, 'js', 'ui'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><meta name="cc-token" content="__CC_TOKEN__"><!--ICONS-->');
  fs.writeFileSync(path.join(web, 'icons.svg'), '<svg></svg>');
  fs.writeFileSync(path.join(web, 'js', 'app.js'), 'export const v = 1;\n');
  fs.writeFileSync(path.join(web, 'js', 'ui', 'spec.js'), 'export const v = 1;\n');
  const srv = await boot({ webDir: web });
  const cases = [
    ['js/app.js', () => fs.writeFileSync(path.join(web, 'js', 'app.js'), 'export const v = 22;\n'), 'v = 22'], // 長度變了
    ['js/ui/spec.js', () => { fs.writeFileSync(path.join(web, 'js', 'ui', 'spec.js'), 'export const v = 2;\n'); const t = new Date(Date.now() + 60000); fs.utimesSync(path.join(web, 'js', 'ui', 'spec.js'), t, t); }, 'v = 2'], // 同長度：mtime 設晚
  ];
  for (const [p, change, want] of cases) {
    const a = await fetch(srv.url + p); const etag = a.headers.get('etag'); await a.text();
    assert.ok(etag, `${p} 有 ETag`);
    change();
    const b = await fetch(srv.url + p, { headers: { 'If-None-Match': etag, 'Cache-Control': 'max-age=0' } }); // 像瀏覽器重新整理時的驗證請求；只帶 If-None-Match 時 fetch 會自己補 Cache-Control: no-cache（強制不用快取）
    assert.equal(b.status, 200, `${p} 改過後帶舊 etag 回 200（存檔後 Ctrl+R 生效）`);
    assert.ok((await b.text()).includes(want), `${p} 拿到新內容`);
  }
  try { fs.rmSync(web, { recursive: true, force: true }); } catch { /* */ }
});

test('AC9.8 首頁維持 no-store 與 token 注入', async () => {
  const srv = await boot();
  const r = await fetch(srv.url);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control') || '', /no-store/, '首頁 Cache-Control 仍是 no-store');
  const html = await r.text();
  assert.ok(html.includes(srv.token), 'html 有這次行程的 token');
  assert.ok(!html.includes('__CC_TOKEN__'), 'token 佔位字已換掉');
  assert.ok(!html.includes('<!--ICONS-->') && /<symbol[^>]+id="i-/.test(html), 'icons sprite 內嵌');
});

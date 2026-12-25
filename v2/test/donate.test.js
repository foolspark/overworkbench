// 贊助白名單：只放行 https、前端拿不到網址、未知 id 開不了
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DONATE_LINKS, isSafeUrl, donateList, donateUrl } from '../core/donate.js';

test('isSafeUrl：只放行 https', () => {
  assert.equal(isSafeUrl('https://example.com/x'), true);
  for (const u of ['http://example.com/x', 'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-settings:', 'example.com/x', '']) assert.equal(isSafeUrl(u), false, u);
});

test('DONATE_LINKS：每筆都是 https、id 不重複', () => {
  for (const d of DONATE_LINKS) assert.ok(isSafeUrl(d.url), d.id);
  assert.equal(new Set(DONATE_LINKS.map((d) => d.id)).size, DONATE_LINKS.length);
});

test('donateList 不帶網址；donateUrl 擋未知 id 與非 https', () => {
  const links = [{ id: 'tw', label: '台灣', url: 'https://example.com/tw' }, { id: 'bad', label: '壞', url: 'file:///etc/passwd' }];
  assert.deepEqual(donateList(links), [{ id: 'tw', label: '台灣' }, { id: 'bad', label: '壞' }]);
  assert.equal(donateUrl('tw', links), 'https://example.com/tw');
  assert.equal(donateUrl('bad', links), null);
  assert.equal(donateUrl('nope', links), null);
});

describeApi();
function describeApi() {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-donate-'));
  let srv, get, post;
  before(async () => {
    process.env.CC_HOME = HOME;
    process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
    process.env.CC_NO_UPDATE_CHECK = '1'; // 不排更新檢查：否則會對這個 repo 的 origin 跑 git fetch（T-013 AC3.5）
    const { start } = await import('../server/index.js');
    srv = await start({ port: 0 });
    const base = srv.url.replace(/\/$/, ''), H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
    get = (p) => fetch(base + p, { headers: H }).then((r) => r.json());
    post = (p, b) => fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(b) }).then((r) => r.json());
  });
  after(() => { srv?.shutdown(); try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* */ } });

  test('GET /api/about 帶 donate 清單（沒有 url）', async () => {
    const r = await get('/api/about');
    assert.ok(Array.isArray(r.donate));
    for (const d of r.donate) assert.equal('url' in d, false);
  });
  test('POST /api/donate/open：未知 id 與直接傳網址都不開', async () => {
    assert.equal((await post('/api/donate/open', { id: 'nope' })).ok, false);
    assert.equal((await post('/api/donate/open', { url: 'https://evil.example' })).ok, false);
  });
}

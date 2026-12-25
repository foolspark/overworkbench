// T-011 C 段：Discover（claude plugin list --available 的快取搜尋、依 scope 安裝、accept-command 確認）、marketplace 增刪、plugin details 解析。
// 一律在拋棄式 CC_HOME；claude 經 plugins.useFakeCli 注入（形狀照 v2/test/fixtures 抓下的真實輸出），不碰真的世界。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v2-disc-'));
const CCH = path.join(ROOT, 'cc');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CCH;
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude');
const REAL = path.join(os.homedir(), '.claude', 'cc-client');
const realList = () => Object.fromEntries(['packs', 'cache'].map((d) => [d, fs.existsSync(path.join(REAL, d)) ? fs.readdirSync(path.join(REAL, d)).sort() : null]));
const REAL_BEFORE = realList();

const plugins = await import('../core/plugins.js');
const { fakeClaude, miniApp } = await import('./t011-helpers.js');
const mountPlugins = (await import('../server/routes/plugins.js')).default;
const FIX = (f) => fileURLToPath(new URL('./fixtures/' + f, import.meta.url));
const SAMPLE = JSON.parse(fs.readFileSync(FIX('plugins-available.sample.json'), 'utf8'));
// 照真實輸出的欄位形狀複製成 4000 筆（另外夾自家的新名 @overworkbench、@overworkbench-user 與舊名 @cc-workbench、@cc-workbench-user 各一筆）
const BIG = (() => {
  const base = SAMPLE.available.filter((x) => x.marketplaceName !== 'cc-workbench');
  const out = [];
  for (let i = 0; out.length < 4000; i++) { const x = base[i % base.length]; out.push({ ...x, pluginId: `${x.name}-${i}@${x.marketplaceName}`, name: `${x.name}-${i}` }); }
  out.push(SAMPLE.available.find((x) => x.marketplaceName === 'cc-workbench'));
  out.push({ pluginId: 'my-pack@cc-workbench-user', name: 'my-pack', description: '使用者包', marketplaceName: 'cc-workbench-user', source: { source: 'local' } });
  out.push({ pluginId: 'cc-grill@overworkbench', name: 'cc-grill', description: '自家', marketplaceName: 'overworkbench', source: { source: 'local' } });
  out.push({ pluginId: 'my-pack2@overworkbench-user', name: 'my-pack2', description: '使用者包', marketplaceName: 'overworkbench-user', source: { source: 'local' } });
  return { installed: SAMPLE.installed, available: out };
})();
const AVAIL = ['plugin', 'list', '--available', '--json'];
const CACHE = path.join(CCH, 'cc-client', 'cache', 'plugins-available.json');
const PROJ = path.join(ROOT, 'work', 'proj'); fs.mkdirSync(PROJ, { recursive: true });

after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* */ } });

test('AC9.1 Discover 快取清單並分頁搜尋', async () => {
  const fc = fakeClaude([{ when: AVAIL, reply: { out: BIG } }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    for (const q of ['security', 'adobe', '']) {
      const t0 = performance.now();
      const r = await app.get('/api/plugins/available?q=' + encodeURIComponent(q));
      const ms = performance.now() - t0;
      assert.equal(r.ok, true, r.error);
      assert.ok(ms < 300, `搜尋「${q}」${ms.toFixed(0)}ms（要在 300ms 內）`);
      assert.ok(r.items.length <= 50, '一頁最多 50 筆'); assert.equal(r.pageSize, 50);
      assert.ok(r.total >= r.items.length && typeof r.total === 'number', '有總筆數');
      if (q) assert.ok(r.items.every((x) => `${x.id} ${x.name} ${x.description}`.toLowerCase().includes(q)), q);
    }
    assert.equal((await app.get('/api/plugins/available?q=&page=2')).items.length, 50, '第二頁');
    assert.equal(fc.calls.filter((c) => c.args.join(' ') === AVAIL.join(' ')).length, 1, '24 小時內只呼叫一次 --available');
    assert.ok(fs.existsSync(CACHE), '寫出 cc-client/cache/plugins-available.json');
    assert.equal(JSON.parse(fs.readFileSync(CACHE, 'utf8')).list.length, 4000);
    // 重新整理＝再呼叫一次
    await app.get('/api/plugins/available?q=x&fresh=1');
    assert.equal(fc.calls.filter((c) => c.args.join(' ') === AVAIL.join(' ')).length, 2);
    // 超過 24 小時的快取不用（重新抓）
    const c = JSON.parse(fs.readFileSync(CACHE, 'utf8')); c.at = Date.now() - 25 * 3600e3; fs.writeFileSync(CACHE, JSON.stringify(c));
    plugins.dropAvailable(); // 模擬重啟：記憶體裡的那份丟掉，只剩檔案
    await app.get('/api/plugins/available?q=x');
    assert.equal(fc.calls.filter((c) => c.args.join(' ') === AVAIL.join(' ')).length, 3, '過期就重抓');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC9.5 Discover 排除自家 marketplace', async () => {
  const fc = fakeClaude([{ when: AVAIL, reply: { out: BIG } }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    for (const q of ['cc-', 'workbench', 'my-pack', 'overworkbench', '']) {
      for (let page = 1; page <= 3; page++) {
        const r = await app.get(`/api/plugins/available?fresh=${page === 1 && q === 'cc-' ? 1 : ''}&q=${encodeURIComponent(q)}&page=${page}`);
        assert.ok(!r.items.some((x) => /@(cc-workbench|overworkbench)(-user)?$/.test(x.id)), `${q} 第 ${page} 頁`);
      }
    }
    assert.equal((await app.get('/api/plugins/available?q=my-pack')).total, 0);
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC9.2 依選定的 scope 安裝插件', async () => {
  let installed = false;
  const fc = fakeClaude([
    { when: ['plugin', 'install'], reply: () => { installed = true; return { out: { ok: true, message: '已安裝' } }; } },
    { when: ['plugin', 'list', '--json'], reply: () => ({ out: installed ? [{ id: 'adobe-for-creativity@claude-plugins-official', version: '1.0.0', scope: 'project', projectPath: PROJ, enabled: true }] : [] }) },
  ]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    assert.equal((await app.get('/api/plugins/external')).list.length, 0);
    const r = await app.post('/api/plugins/discover/install', { id: 'adobe-for-creativity@claude-plugins-official', scope: 'project', projectPath: PROJ });
    assert.equal(r.ok, true, r.error);
    const j = await app.waitJob(r.job.id);
    assert.equal(j.status, 'done', j.error);
    const call = fc.calls.find((c) => c.args[1] === 'install');
    assert.deepEqual(call.args.slice(0, 5), ['plugin', 'install', 'adobe-for-creativity@claude-plugins-official', '--scope', 'project']);
    assert.equal(call.cwd, PROJ, 'cwd＝選到的專案路徑');
    assert.deepEqual((await app.get('/api/plugins/external')).list.map((x) => x.id), ['adobe-for-creativity@claude-plugins-official'], '完成後已安裝清單會更新');
    // project scope 的專案路徑不存在＝拒絕、不呼叫 claude
    fc.calls.length = 0;
    const bad = await app.post('/api/plugins/discover/install', { id: 'x@y', scope: 'project', projectPath: path.join(ROOT, 'nope') });
    const jb = bad.job ? await app.waitJob(bad.job.id) : null;
    assert.ok(!bad.ok || jb.status === 'error');
    assert.equal(fc.calls.length, 0);
  } finally { await app.close(); plugins.useFakeCli(null); }
});

// marketplace 宣告了安裝指令：CLI 第一次回 shownCommand（不安裝），確認後帶 --accept-command <shownCommand.sha256>。
// shownCommand 的欄位形狀是暫代 fixture：claude 2.1.294 的 install --help 寫明 --accept-command 收「前一次 --json 回報的 shownCommand.sha256」，
// 但沒有可以不真的安裝就觸發的 marketplace，指令全文的欄位名稱沒實測（轉人工實測，見最終報告）
const SHA = 'a'.repeat(40) + '0123456789abcdef01234567';
const SHOWN = { ok: false, outcome: 'needs-confirmation', shownCommand: { command: 'npx -y @example/installer@1.2.3 --target ~/.claude/plugins/example', sha256: SHA } };
test('AC9.3 宣告安裝指令時先顯示、確認後才轉傳 accept-command', async () => {
  const fc = fakeClaude([{ when: (a) => a[1] === 'install' && !a.includes('--accept-command'), reply: { code: 1, out: SHOWN } }, { when: (a) => a[1] === 'install', reply: { out: { ok: true } } }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    const id = 'example-cmd@some-market';
    const j1 = await app.waitJob((await app.post('/api/plugins/discover/install', { id, scope: 'user' })).job.id);
    assert.equal(j1.status, 'done', j1.error);
    assert.deepEqual({ ...j1.result, note: undefined }, { needsConfirm: true, id, command: SHOWN.shownCommand.command, sha256: SHA, note: undefined }, '第一次不安裝，回指令全文與 CLI 給的雜湊');
    assert.match(j1.result.note, /還沒安裝/, '工作列不會顯示「完成」');
    assert.equal(fc.calls.length, 1);
    // 取消：前端不再送任何東西 → 不再呼叫 claude
    assert.equal(fc.calls.length, 1);
    // 確認：第二次帶 --accept-command <同一個值>
    const j2 = await app.waitJob((await app.post('/api/plugins/discover/install', { id, scope: 'user', acceptCommand: SHA })).job.id);
    assert.equal(j2.status, 'done', j2.error);
    assert.equal(fc.calls.length, 2);
    const a2 = fc.calls[1].args;
    assert.equal(a2[a2.indexOf('--accept-command') + 1], SHA);
    // 前端的確認框照 discover-map.js 的 confirmText 畫：指令全文不截斷、附雜湊
    const fe = await import('../web/js/discover-map.js');
    const t = fe.confirmText(j1.result);
    assert.ok(t.includes(SHOWN.shownCommand.command) && t.includes(SHA));
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC9.4 遠端裝置不能從 Discover 安裝或操作其他插件', async () => {
  const fc = fakeClaude([]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    const reqs = [['/api/plugins/discover/install', { id: 'x@y', scope: 'user' }], ['/api/plugins/claude', { id: 'handoff', op: 'install' }],
      ...['uninstall', 'update', 'enable', 'disable'].map((op) => ['/api/plugins/external', { id: 'postman@claude-plugins-official', scope: 'user', op }])];
    for (const [p, b] of reqs) {
      const r = await app.post(p, b, { remote: true });
      assert.equal(r.status, 403, `${p} ${b.op || ''}`); assert.equal(r.ok, false);
    }
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fc.calls.length, 0, '假 claude 沒收到呼叫');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

const V2 = fileURLToPath(new URL('..', import.meta.url));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(m?js|cjs)$/.test(e.name) ? [path.join(d, e.name)] : []));
test('AC12.1 這次不含 MCP 管理', async () => {
  const hits = [];
  for (const f of ['core', 'server', 'web'].flatMap((d) => walk(path.join(V2, d)))) {
    const s = fs.readFileSync(f, 'utf8');
    if (/['"]mcp['"]\s*,\s*['"](list|get|login|logout|add|remove)['"]/.test(s) || /\bmcp (list|get|login|logout)\b/.test(s.replace(/\/\/.*$/gm, '')) || /\/api\/mcp\b/.test(s)) hits.push(path.relative(V2, f));
  }
  assert.deepEqual(hits, [], '沒有任何 claude mcp list／get／login／logout 呼叫，也沒有 MCP 管理入口');
  // externalList 照舊只列 mcpServers 的鍵
  plugins.useFakeCli(fakeClaude([{ when: ['plugin', 'list', '--json'], reply: { out: [{ id: 'm@x', scope: 'user', enabled: true, mcpServers: { a: { command: 'x' }, b: {} } }] } }]));
  try { assert.deepEqual((await plugins.externalList()).map((r) => r.mcp), [['a', 'b']]); } finally { plugins.useFakeCli(null); }
});

test('AC12.2 external 不接受 MCP 類操作', async () => {
  const fc = fakeClaude([]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    for (const op of ['mcp-login', 'mcp-logout', 'mcp-list', 'install', 'whatever']) {
      const r = await app.post('/api/plugins/external', { id: 'm@x', scope: 'user', op });
      assert.equal(r.ok, false); assert.match(r.error, /未知操作/, op);
    }
    assert.equal(fc.calls.length, 0, JSON.stringify(fc.calls));
  } finally { await app.close(); plugins.useFakeCli(null); }
});

// ── S11：marketplace add／remove ──
test('AC10.1 新增與移除 marketplace', async () => {
  const fc = fakeClaude([{ when: AVAIL, reply: { out: BIG } }, { when: ['plugin', 'marketplace', 'list', '--json'], reply: { out: [{ name: 'cc-workbench', source: 'directory', path: '/x' }, { name: 'foo', source: 'github', repo: 'owner/foo' }] } }, { when: ['plugin', 'marketplace'], reply: { out: { ok: true } } }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    await app.get('/api/plugins/available?fresh=1');
    assert.ok(fs.existsSync(CACHE));
    const lst = await app.get('/api/plugins/marketplaces');
    assert.equal(lst.ok, true, lst.error);
    assert.deepEqual(lst.list.map((m) => [m.name, m.own, m.source]), [['cc-workbench', true, '/x'], ['foo', false, 'owner/foo']], '列出 marketplace（照真實形狀取 repo／path），自家的標出來');
    fc.calls.length = 0;
    const a = await app.waitJob((await app.post('/api/plugins/marketplaces/add', { source: 'owner/repo' })).job.id);
    assert.equal(a.status, 'done', a.error);
    assert.ok(!fs.existsSync(CACHE), '新增後 Discover 快取檔被清掉');
    await app.get('/api/plugins/available'); // 重抓一次，快取檔又出現
    assert.ok(fs.existsSync(CACHE));
    const r = await app.waitJob((await app.post('/api/plugins/marketplaces/remove', { name: 'foo' })).job.id);
    assert.equal(r.status, 'done', r.error);
    const seq = fc.seq().filter((x) => !x.startsWith('plugin list'));
    assert.deepEqual(seq.map((x) => x.split(' --json')[0]), ['plugin marketplace add owner/repo', 'plugin marketplace remove foo'], '依序收到 add 與 remove');
    assert.ok(!fs.existsSync(CACHE), '移除後 Discover 快取檔被清掉');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC10.2 自家 marketplace 與遠端請求不能移除', async () => {
  const fc = fakeClaude([{ when: () => true, reply: { out: { ok: true } } }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    for (const name of ['overworkbench', 'overworkbench-user', 'cc-workbench', 'cc-workbench-user']) {
      const r = await app.post('/api/plugins/marketplaces/remove', { name });
      assert.equal(r.ok, false, name); assert.match(r.error, /工作台自己的/);
    }
    for (const [p, b] of [['/api/plugins/marketplaces/remove', { name: 'foo' }], ['/api/plugins/marketplaces/add', { source: 'owner/repo' }]]) {
      const r = await app.post(p, b, { remote: true });
      assert.equal(r.status, 403, p);
    }
    // 來源不能像選項
    assert.equal((await app.post('/api/plugins/marketplaces/add', { source: '--evil' })).ok, false);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!fc.seq().some((x) => x.includes('marketplace remove') || x.includes('marketplace add')), '假 claude 沒有收到任何 remove（也沒有 add）');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

// ── S12：plugin details 的文字解析（fixture＝claude 2.1.294 的真實輸出，D10：輸出裡有 token 數）──
const txt = (f) => fs.readFileSync(FIX(f), 'utf8');
test('AC11.1 解析 plugin details 的元件與 token 數', async () => {
  const { parseDetails } = await import('../core/plugin-details.js');
  const a = parseDetails(txt('plugin-details-skills.txt'));
  assert.equal(a.parsed, true);
  assert.equal(a.name, 'mattpocock-skills'); assert.equal(a.version, '1.3.1');
  assert.equal(a.components.skills.count, 27);
  assert.equal(a.components.skills.items.length, 27);
  assert.deepEqual(a.components.skills.items.slice(0, 3), ['ask-matt', 'code-review', 'codebase-design']);
  for (const k of ['agents', 'hooks', 'mcp', 'lsp']) assert.equal(a.components[k].count, 0, k);
  assert.equal(a.tokens.alwaysOn, 1169, '每個對話都會多的 token 數');
  assert.equal(a.tokens.perComponent.length, 27);
  assert.deepEqual(a.tokens.perComponent.find((c) => c.name === 'ask-matt'), { name: 'ask-matt', alwaysOn: { text: '~30', value: 30 }, onInvoke: { text: '~3.1k', value: 3100 } });
  assert.deepEqual(a.tokens.perComponent.find((c) => c.name === 'pr').alwaysOn, { text: '< 20', value: 20, lt: true });
  const k = parseDetails(txt('plugin-details-knowledge.txt'));
  assert.deepEqual([k.components.skills.count, k.components.skills.items, k.components.hooks.count, k.components.hooks.items], [1, ['tech-kb'], 1, ['UserPromptSubmit']]);
  assert.equal(k.tokens.alwaysOn, 73);
  const h = parseDetails(txt('plugin-details-hooks.txt'));
  assert.deepEqual([h.components.hooks.count, h.components.hooks.items, h.components.skills.count], [2, ['SessionStart', 'Stop'], 0]);
  assert.equal(h.tokens.alwaysOn, 0); assert.deepEqual(h.tokens.perComponent, []);
  // 路由：代跑 claude plugin details <name>（沒有 --json），回解析結果
  const fc = fakeClaude([{ when: ['plugin', 'details'], reply: { out: txt('plugin-details-knowledge.txt') } }]);
  plugins.useFakeCli(fc);
  const app = await miniApp([mountPlugins]);
  try {
    const r = await app.get('/api/plugins/details?name=' + encodeURIComponent('cc-knowledge@cc-workbench'));
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(fc.calls[0].args, ['plugin', 'details', 'cc-knowledge@cc-workbench']);
    assert.equal(r.details.parsed, true); assert.equal(r.details.components.skills.count, 1);
    assert.equal((await app.get('/api/plugins/details?name=' + encodeURIComponent('--x'))).ok, false, '名稱不能像選項');
  } finally { await app.close(); plugins.useFakeCli(null); }
});

test('AC11.2 details 解析失敗時顯示原文', async () => {
  const { parseDetails } = await import('../core/plugin-details.js');
  for (const raw of ['', 'Error: plugin not found', 'something\ncompletely\ndifferent', 'cc-x 1.0\n  Description: x\n']) {
    let d;
    assert.doesNotThrow(() => { d = parseDetails(raw); });
    assert.deepEqual(d, { parsed: false, raw }, JSON.stringify(raw));
  }
  // 畫面：解析不了就整段原文（discover-map.js 的 detailsView）
  const fe = await import('../web/js/discover-map.js');
  assert.deepEqual(fe.detailsView({ parsed: false, raw: 'Error: plugin not found' }), { raw: 'Error: plugin not found' });
  const v = fe.detailsView(parseDetails(txt('plugin-details-skills.txt')));
  assert.ok(v.lines.some((l) => l.includes('Skills 27')) && v.lines.some((l) => l.includes('1,169')), JSON.stringify(v.lines));
});

test('AC13.1 新測試只碰假世界（Discover）', () => {
  assert.ok(CACHE.startsWith(CCH));
  assert.deepEqual(realList(), REAL_BEFORE, '真的 ~/.claude/cc-client/packs 與 cache/ 沒有新增項目');
});

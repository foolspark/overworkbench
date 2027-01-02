// 設定頁背後代跑 claude 的查詢（plugin list、auth status、模型清單）卡住時：同一時間只跑一份、請求取消／逾時／伺服器結束時整組收掉。
// 一律用假 claude（fake-claude-cli.cjs），不執行真的 claude。計時都等條件成立，不靠固定 sleep。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cliq-'));
const UH = path.join(ROOT, 'home'); fs.mkdirSync(UH, { recursive: true });
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude-cli.cjs');
process.env.CC_HOME = path.join(ROOT, 'cc');
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1'; // 不跑首次啟動偵測（D19）：拋棄式 CC_HOME 沒有設定檔，否則會被當成全新安裝去找本機的 claude／codex／gemini
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_CLAUDE_BIN = FAKE;
process.env.FAKE_CLI_MODE = 'hang';
// 帳號路由的 codex 那一半（T-036 S9 AC7.5）：假 codex（.cjs 由 node 執行，Windows 也跑得起來）、拋棄式 CODEX_HOME、假憑證庫
const TESTDIR = path.dirname(fileURLToPath(import.meta.url));
process.env.CC_CODEX_BIN = path.join(TESTDIR, 'fake-codex.cjs');
process.env.CODEX_HOME = path.join(ROOT, 'codex-home'); fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
process.env.FAKE_CODEX_AUTH_LOG = path.join(ROOT, 'codex-auth.jsonl');
process.env.CC_KEYSTORE_BIN = path.join(TESTDIR, 'fake-keystore.cjs');
process.env.FAKE_KEYSTORE_DIR = path.join(ROOT, 'keystore'); fs.mkdirSync(process.env.FAKE_KEYSTORE_DIR, { recursive: true });

const cq = await import('../core/cliquery.js');
const plugins = await import('../core/plugins.js');
const account = await import('../core/account.js');
const { fetchModels, createModelCache } = await import('../core/claude.js');
const { start } = await import('../server/index.js');

let srv = null;
after(async () => { if (srv) await srv.shutdown(); cq.killAll(); fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }); // 伺服器收尾還在寫檔時（AC7.5 在 Windows 也會起 server）重試幾次

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(cond, ms = 5000, what = '條件') {
  const t0 = Date.now();
  while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error(`等不到${what}`); await new Promise((r) => setTimeout(r, 20)); }
}
let logN = 0;
const newLog = () => { const f = path.join(ROOT, `log-${++logN}.jsonl`); process.env.FAKE_CLI_LOG = f; return f; };
const readLog = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const runs = (f, ...words) => readLog(f).filter((x) => x.args && words.every((w) => x.args.includes(w)));
const allDead = (f) => readLog(f).every((x) => !alive(x.pid));
// 子行程測試靠 shebang 直接執行 .cjs、process group 的 kill(-pid)：只在 POSIX 跑（Windows 走 taskkill，待實機）
const posix = { skip: process.platform === 'win32' ? 'POSIX 專用' : false };
const settle = () => new Promise((r) => setTimeout(r, 300)); // 給「不該出現的第二份」出現的機會

test('createFlights：同一個 key 進行中只跑一份，結果共用', async () => {
  const fl = cq.createFlights();
  let n = 0, release;
  const fn = () => { n++; return new Promise((r) => { release = r; }); };
  const a = fl.get('k', fn), b = fl.get('k', fn);
  await until(() => release, 1000, 'fn 開始');
  release(42);
  assert.deepEqual(await Promise.all([a, b]), [42, 42]);
  assert.equal(n, 1);
  assert.equal(fl.size(), 0, 'ttl 0：完成就移出');
});

test('createFlights：帶 signal 的呼叫者全部取消才中止底下那份；沒帶 signal 的會釘住', async () => {
  const fl = cq.createFlights();
  let inner = null;
  const fn = (sig) => { inner = sig; return new Promise(() => {}); };
  const c1 = new AbortController(), c2 = new AbortController();
  const p1 = fl.get('k', fn, { signal: c1.signal }), p2 = fl.get('k', fn, { signal: c2.signal });
  await until(() => inner, 1000, 'fn 開始');
  c1.abort();
  await assert.rejects(p1, { code: 'ABORTED' });
  assert.equal(inner.aborted, false, '還有人在等');
  c2.abort();
  await assert.rejects(p2, { code: 'ABORTED' });
  assert.equal(inner.aborted, true);
  assert.equal(fl.size(), 0, '取消的不留');

  inner = null;
  const c3 = new AbortController();
  const p3 = fl.get('j', fn, { signal: c3.signal });
  fl.get('j', fn); // 背景工作：不帶 signal
  await until(() => inner, 1000, 'fn 開始');
  c3.abort();
  await assert.rejects(p3, { code: 'ABORTED' });
  assert.equal(inner.aborted, false, '背景工作還在等，不能中止');

  let ran = 0;
  const gone = new AbortController(); gone.abort();
  await assert.rejects(fl.get('z', () => { ran++; return Promise.resolve(1); }, { signal: gone.signal }), { code: 'ABORTED' });
  assert.equal(ran, 0, '已取消的呼叫者不開新的一份');
});

test('createFlights：成功且 keep 為真才留 ttl；失敗與 keep 為假的不留；drop 讓下一次重跑', async () => {
  const fl = cq.createFlights();
  let n = 0;
  assert.equal(await fl.get('a', async () => ++n, { ttl: 60000 }), 1);
  assert.equal(await fl.get('a', async () => ++n, { ttl: 60000 }), 1, '還在 ttl 內');
  fl.drop();
  assert.equal(await fl.get('a', async () => ++n, { ttl: 60000 }), 2);
  assert.equal(await fl.get('b', async () => null, { ttl: 60000, keep: (v) => v !== null }), null);
  assert.equal(await fl.get('b', async () => 'x', { ttl: 60000, keep: (v) => v !== null }), 'x', 'null 不留');
  await assert.rejects(fl.get('c', async () => { throw new Error('壞'); }, { ttl: 60000 }));
  assert.equal(await fl.get('c', async () => 'ok', { ttl: 60000 }), 'ok', '失敗不留');
});

test('runTracked：逾時整組終止（連握著 pipe 的孫行程），不等 close 就回', posix, async () => {
  const f = newLog(); process.env.FAKE_CLI_CHILD = '1';
  try {
    const t0 = Date.now();
    // 逾時要留夠讓兩個行程都起來並記下 pid（負載下 node 冷啟動可能數百毫秒），才驗得到孫行程也被收掉
    const r = await cq.runTracked(FAKE, ['plugin', 'list', '--json'], { timeout: 2000 });
    assert.equal(r.code, -1); assert.equal(r.err, '逾時');
    assert.ok(Date.now() - t0 < 5000);
    await until(() => readLog(f).length === 2, 3000, '兩個行程都記了');
    await until(() => allDead(f), 3000, '整組都結束');
    await until(() => cq.liveCount() === 0, 3000, '登記清空');
  } finally { delete process.env.FAKE_CLI_CHILD; }
});

test('runTracked：signal 取消＝整組終止、回 aborted', posix, async () => {
  const f = newLog(); process.env.FAKE_CLI_CHILD = '1';
  try {
    const ac = new AbortController();
    const p = cq.runTracked(FAKE, ['auth', 'status', '--json'], { timeout: 60000, signal: ac.signal });
    await until(() => readLog(f).length === 2, 3000, '行程啟動');
    ac.abort();
    const r = await p;
    assert.equal(r.aborted, true); assert.equal(r.err, '已取消');
    await until(() => allDead(f), 3000, '整組都結束');
  } finally { delete process.env.FAKE_CLI_CHILD; }
});

// runTree：remote.js 的 tailscale 指令用的同一份（#110）。回 { code, out, err, timedOut?, aborted?, notFound? }，out／err 一律 trim
test('runTree track:false：不登記、killAll 不收；逾時照樣整組終止並回 timedOut', posix, async () => {
  const f = newLog(); process.env.FAKE_CLI_CHILD = '1';
  try {
    const p = cq.runTree(FAKE, ['plugin', 'list', '--json'], { timeout: 10000, track: false }); // 逾時要晚於下面的等待＋settle，免得先被逾時收掉
    await until(() => readLog(f).length === 2, 3000, '兩個行程都記了');
    assert.equal(cq.liveCount(), 0, 'track:false 不進登記');
    cq.killAll();
    await settle();
    assert.ok(readLog(f).every((x) => alive(x.pid)), 'killAll 不碰 track:false 的行程');
    const r = await p;
    assert.deepEqual(r, { code: -1, out: '', err: '', timedOut: true });
    await until(() => allDead(f), 3000, '整組都結束');
  } finally { delete process.env.FAKE_CLI_CHILD; }
});

test('runTree：取消回 aborted（err 是收到的 stderr，不是「已取消」）、找不到指令回 notFound、結束碼與輸出 trim', posix, async () => {
  const f = newLog(); process.env.FAKE_CLI_CHILD = '1';
  try {
    const ac = new AbortController();
    const p = cq.runTree(FAKE, ['auth', 'status', '--json'], { timeout: 60000, signal: ac.signal, track: false });
    await until(() => readLog(f).length === 2, 3000, '行程啟動');
    ac.abort();
    assert.deepEqual(await p, { code: -1, out: '', err: '', aborted: true });
    await until(() => allDead(f), 3000, '整組都結束');
  } finally { delete process.env.FAKE_CLI_CHILD; }
  const nf = await cq.runTree(path.join(ROOT, 'no-such-dir', 'tool'), [], { track: false });
  assert.equal(nf.notFound, true); assert.equal(nf.code, -1); assert.equal(nf.out, ''); assert.ok(nf.err);
  const ok = await cq.runTree(process.execPath, ['-e', 'process.stdout.write(" hi \\n"); process.stderr.write(" e \\n"); process.exit(3)'], { track: false });
  assert.deepEqual(ok, { code: 3, out: 'hi', err: 'e' });
  // stdin 不接（ignore）：讀 stdin 的指令立刻讀到結尾，不會卡住
  const sin = await cq.runTree(process.execPath, ['-e', 'process.stdin.on("data",()=>{}).on("end",()=>process.exit(0))'], { timeout: 5000, track: false });
  assert.equal(sin.code, 0);
});

// ── 經伺服器：瀏覽器那端的請求 ──
async function server() {
  if (!srv) srv = await start({ port: 0 });
  return { url: srv.url.replace(/\/$/, ''), headers: { 'x-cc-token': srv.token } };
}
async function hold(paths) { // 同時送出、先不等回應；回 abort 全部的函式
  const { url, headers } = await server();
  const acs = paths.map(() => new AbortController());
  const ps = paths.map((p, i) => fetch(url + p, { headers, signal: acs[i].signal }).then((r) => r.json()).catch((e) => ({ fetchError: e.name })));
  return { ps, abort: () => acs.forEach((a) => a.abort()) };
}

test('設定 → 插件頁連開兩次：claude plugin list 同一時間只跑一份；請求全取消後收掉子行程', posix, async () => {
  const f = newLog();
  const h = await hold(['/api/plugins', '/api/plugins/external', '/api/plugins', '/api/plugins/external']);
  await until(() => runs(f, 'plugin', 'list').length >= 1, 5000, 'plugin list 啟動');
  await settle();
  assert.equal(runs(f, 'plugin', 'list').length, 1);
  h.abort();
  assert.deepEqual((await Promise.all(h.ps)).map((x) => x.fetchError), ['AbortError', 'AbortError', 'AbortError', 'AbortError']);
  await until(() => allDead(f), 5000, 'plugin list 被收掉');
  await until(() => cq.liveCount() === 0, 3000, '登記清空');
});

test('模型清單與帳號：同時兩個請求只跑一份；取消後收掉', posix, async () => {
  const f = newLog();
  const h = await hold(['/api/models', '/api/models', '/api/account', '/api/account']);
  await until(() => runs(f, '-p').length >= 1 && runs(f, 'auth', 'status').length >= 2, 5000, '查詢啟動');
  await settle();
  assert.equal(runs(f, '-p', 'stream-json').length, 1, '模型清單一份');
  assert.equal(runs(f, 'auth', 'status', '--json').length, 1, 'auth status --json 一份');
  assert.equal(runs(f, 'auth', 'status', '--text').length, 1, 'auth status --text 一份');
  h.abort();
  await Promise.all(h.ps);
  await until(() => allDead(f), 5000, '子行程被收掉');
});

test('AC7.5 新路徑斷線會收掉子行程，金鑰不外洩', async () => {
  const { settings } = await import('../core/settings.js');
  await settings.update((d) => { d.agents.codex = { ...d.agents.codex, enabled: true }; });
  const PIDS = path.join(ROOT, 'login-pids.json'); fs.rmSync(PIDS, { force: true });
  process.env.FAKE_CODEX_LOGIN = 'hang'; process.env.FAKE_CODEX_LOGIN_PIDS = PIDS;
  const rejections = []; const onRej = (e) => rejections.push(e); process.on('unhandledRejection', onRej);
  const logs = []; const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => { logs.push(a.map(String).join(' ')); };
  const f = newLog();
  try {
    // claude 的假指令是 shebang 腳本，Windows 跑不了：那一半只在 POSIX 驗（待 CI 驗）
    const paths = ['/api/agents/codex/account', '/api/agents/codex/account', ...(posix.skip ? [] : ['/api/agents/claude/account', '/api/agents/claude/account'])];
    const h = await hold(paths);
    await until(() => fs.existsSync(PIDS), 8000, 'codex login status 啟動');
    if (!posix.skip) await until(() => runs(f, 'auth', 'status').length >= 1, 8000, 'claude auth status 啟動');
    await settle();
    h.abort();
    assert.ok((await Promise.all(h.ps)).every((x) => x.fetchError === 'AbortError'));
    const pids = JSON.parse(fs.readFileSync(PIDS, 'utf8'));
    await until(() => pids.every((p) => !alive(p)), 8000, 'codex 整組被收掉');
    if (!posix.skip) await until(() => allDead(f), 8000, 'claude 整組被收掉');
    await until(() => cq.liveCount() === 0, 3000, '登記清空');
    delete process.env.FAKE_CODEX_LOGIN;
    // 金鑰：POST 到 /key，回應、server log、子行程 argv 都沒有原文
    const KEY = 'sk-proj-' + 'Zz'.repeat(16) + 'zz09';
    const { url, headers } = await server();
    const r = await fetch(url + '/api/agents/codex/account/key', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ key: KEY }) });
    const text = await r.text();
    assert.equal(JSON.parse(text).ok, true); assert.ok(!text.includes(KEY), '回應沒有金鑰');
    assert.ok(!logs.join('\n').includes(KEY), 'server log 沒有金鑰');
    const argvs = [fs.readFileSync(process.env.FAKE_CODEX_AUTH_LOG, 'utf8'), fs.readFileSync(path.join(process.env.FAKE_KEYSTORE_DIR, 'calls.log'), 'utf8')];
    for (const a of argvs) assert.ok(!a.includes(KEY), '子行程 argv 沒有金鑰');
    await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(rejections, [], '沒有未處理的 Promise 拒絕');
  } finally {
    Object.assign(console, orig); process.off('unhandledRejection', onRej);
    delete process.env.FAKE_CODEX_LOGIN; delete process.env.FAKE_CODEX_LOGIN_PIDS;
    await settings.update((d) => { d.agents.codex = { ...d.agents.codex, enabled: false }; });
  }
});

test('claude 不回應：逾時後回可讀錯誤並收掉子行程（CC_CLI_TIMEOUT_MS 縮短等待）', posix, async () => {
  const f = newLog(); process.env.CC_CLI_TIMEOUT_MS = '500';
  try {
    const h = await hold(['/api/plugins/external', '/api/plugins', '/api/models']);
    const [ext, pl, models] = await Promise.all(h.ps);
    assert.equal(ext.ok, false); assert.match(ext.error, /claude plugin list/);
    assert.equal(pl.ok, true);
    assert.ok(pl.list.filter((m) => m.claudeStatus).every((m) => m.claudeStatus.state !== 'plugin'), '查不到＝不是 plugin 狀態');
    assert.deepEqual(models, { ok: false, error: '逾時' });
    await until(() => allDead(f), 5000, '子行程被收掉');
    assert.ok(runs(f, 'plugin', 'list').length <= 1, '同時三個請求也只跑一份（負載下可能來不及記 pid 就被收掉）');
  } finally { delete process.env.CC_CLI_TIMEOUT_MS; }
});

test('claude 正常回應：解析結果與改動前的形狀相同；模型清單回完就收掉子行程', posix, async () => {
  const f = newLog(); process.env.FAKE_CLI_MODE = 'reply';
  try {
    assert.deepEqual(await plugins.installedPlugins({ fresh: true }), [{ id: 'demo@example-market', version: '1.2.3', scope: 'user', enabled: true }]);
    assert.deepEqual(await plugins.externalList(), [{ id: 'demo@example-market', name: 'demo', marketplace: 'example-market', version: '1.2.3', scope: 'user', enabled: true, projectPath: '', mcp: [], skillsDir: false }]);
    assert.equal(runs(f, 'plugin', 'list').length, 1, '10 秒內共用結果');
    assert.deepEqual(await account.authStatus(account.envFor('login', { User: {}, Machine: {} })),
      { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', method: 'Claude Max account', org: 'Example Org', email: 'user@example.com' });
    assert.deepEqual(await fetchModels({ refresh: true }), [{ value: 'default', resolved: 'fake-model-1', name: 'Default', desc: '假模型' }]);
    await until(() => allDead(f), 5000, '回完的子行程都結束');
  } finally { process.env.FAKE_CLI_MODE = 'hang'; }
});

test('伺服器 shutdown：還在等的唯讀查詢整組收掉、不留孤兒行程；會改東西的（安裝、更新）不在此列', posix, async () => {
  const f = newLog(); process.env.FAKE_CLI_CHILD = '1';
  try {
    const h = await hold(['/api/plugins?fresh=1']); // fresh：上一個測試留下的 10 秒結果不算
    await until(() => readLog(f).length >= 2, 5000, 'plugin list 與子行程啟動');
    const g = newLog();
    const op = account.run(FAKE, ['plugin', 'install', 'x@y', '--json'], { timeout: 60000 }); // 安裝走 account.run，不歸 cliquery 管
    await until(() => readLog(g).length >= 2, 5000, 'install 啟動');
    await srv.shutdown(); srv = null;
    await until(() => allDead(f), 5000, '整組都結束');
    assert.ok(readLog(g).every((x) => alive(x.pid)), '安裝不被 shutdown 中途殺掉');
    for (const x of readLog(g)) process.kill(x.pid, 'SIGKILL');
    await op;
    h.abort(); await Promise.all(h.ps);
  } finally { delete process.env.FAKE_CLI_CHILD; }
});

function modelCache() {
  const st = { stamp: 'v1', asks: 0, answer: () => [st.stamp] };
  const get = createModelCache({ binReady: async () => 'claude', stampOf: () => st.stamp, ask: async () => { st.asks++; return st.answer(); } });
  return { st, get };
}

test('模型清單快取：執行檔沒變用快取，變了自動重問，refresh 一律重問', async () => {
  const { st, get } = modelCache();
  assert.deepEqual(await get(), ['v1']);
  assert.deepEqual(await get(), ['v1']);
  assert.equal(st.asks, 1);
  st.stamp = 'v2';
  assert.deepEqual(await get(), ['v2']);
  assert.deepEqual(await get(), ['v2']);
  assert.equal(st.asks, 2);
  await get({ refresh: true });
  assert.equal(st.asks, 3);
});

test('模型清單快取：查詢途中 claude 被更新，下次會再問', async () => {
  const { st, get } = modelCache();
  st.answer = () => { st.stamp = 'v2'; return ['舊']; };
  assert.deepEqual(await get(), ['舊']);
  st.answer = () => ['新'];
  assert.deepEqual(await get(), ['新']);
});

test('模型清單快取：讀不到執行檔當沒變；自動重問失敗回舊清單、下次再試；refresh 失敗與已取消照樣 reject', async () => {
  const { st, get } = modelCache();
  await get();
  st.stamp = null;
  assert.deepEqual(await get(), ['v1']);
  assert.equal(st.asks, 1);
  st.stamp = 'v2';
  st.answer = () => { throw new Error('壞了'); };
  assert.deepEqual(await get(), ['v1']);
  await assert.rejects(get({ refresh: true }), /壞了/);
  await assert.rejects(get({ signal: AbortSignal.abort() }));
  st.answer = () => ['v2'];
  assert.deepEqual(await get(), ['v2']);
});

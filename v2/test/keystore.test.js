// 系統憑證庫（T-002 S20：AC14.1～AC14.4）：三平台後端一律用注入的假 run（攔 spawn）斷言 argv／stdin／env 的形狀，
// 真的 security／powershell／secret-tool 一次都不跑；整合測試只走 v2/test/fake-keystore.cjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 先把行程設成測試模式：就算哪裡漏了注入，落到的也是 fail-closed，不是這台機器真的鑰匙圈
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-keystore-'));
process.env.CC_HOME = TMP;
delete process.env.CC_KEYSTORE_BIN;
delete process.env.FAKE_KEYSTORE_DIR;
const ksm = await import('../core/keystore.js');
const { createKeystore, KeystoreError, WIN_SCRIPTS, SERVICE, LEGACY_SERVICE, saveCred, removeCred, forgetCred, credsView } = ksm;
const { Store } = await import('../core/store.js');
const { normalizeSettings, applySettingsPatch } = await import('../core/settings.js');

const FAKE_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-keystore.cjs');
const V = 'fakeVal-0123456789._~+/=-abcXYZ'; // 明顯的假值，涵蓋白名單的每一種符號
const V2 = 'otherFakeValue-9876';

// 假 run：記下每次呼叫，依序回 results（最後一個重複用）
function spy(results = [{ code: 0, out: '', err: '' }]) {
  const calls = [];
  const run = async (bin, args, opts) => { calls.push({ bin, args, stdin: opts.stdin, env: opts.env }); return results[Math.min(calls.length - 1, results.length - 1)]; };
  return { calls, run };
}
const ks = (platform, s, extra = {}) => createKeystore({ platform, env: {}, run: s.run, exists: () => true, ...extra });
const noValue = (calls, v = V) => {
  for (const c of calls) {
    assert.ok(!c.args.some((a) => a.includes(v)), `argv 不含值：${JSON.stringify(c.args)}`);
    assert.ok(!c.bin.includes(v));
  }
};
const errNoValue = async (p, v = V) => {
  const e = await p.then(() => null, (x) => x);
  assert.ok(e instanceof KeystoreError, '丟 KeystoreError');
  assert.ok(!String(e.message).includes(v) && !String(e.stack).includes(v) && !JSON.stringify(e).includes(v) && !('cause' in e), '錯誤不含值');
  return e;
};

test('AC14.1 macOS：set 經 security -i 從 stdin 送一行；get／del 直接 argv；任何 argv 都不含值', async () => {
  const s = spy([{ code: 0, out: '', err: '' }, { code: 0, out: V + '\n', err: '' }, { code: 0, out: '', err: '' }]);
  const k = ks('darwin', s);
  assert.equal(k.status().backend, 'macos');
  await k.set('claude:token', V);
  assert.equal(await k.get('claude:token'), V);
  await k.del('claude:token');
  assert.deepEqual(s.calls.map((c) => [c.bin, c.args]), [
    ['/usr/bin/security', ['-i']],
    ['/usr/bin/security', ['find-generic-password', '-s', 'overworkbench', '-a', 'claude:token', '-w']],
    ['/usr/bin/security', ['delete-generic-password', '-s', 'overworkbench', '-a', 'claude:token']],
    ['/usr/bin/security', ['delete-generic-password', '-s', 'cc-workbench', '-a', 'claude:token']], // 舊版服務名那份也刪
  ]);
  assert.equal(s.calls[0].stdin, `add-generic-password -U -s overworkbench -a claude:token -l "overworkbench (claude:token)" -w "${V}"\n`);
  assert.equal(s.calls[1].stdin, '');
  noValue(s.calls);
  for (const c of s.calls) assert.ok(!Object.values(c.env || {}).some((x) => String(x).includes(V)), 'env 不含值');
});

test('AC14.1 值含引號、空白、反斜線、換行、非 ASCII 或長度不對：拒收、不 spawn，錯誤不含值', async () => {
  const s = spy();
  const k = ks('darwin', s);
  for (const bad of ['abc"defgh12', 'abc defgh12', 'abc\\defgh12', 'abcdefgh12\n', 'abcdefgh12\nquit', 'abc\'defgh1', 'abcdéfgh12', 'short7_', 'a'.repeat(4097), '', null, 123]) {
    const e = await errNoValue(k.set('claude:token', bad), typeof bad === 'string' && bad ? bad : '\u0000never');
    assert.equal(e.code, 'invalid');
  }
  for (const acct of ['claude', 'claude:pw', 'Claude:key', 'cl aude:key', 'x" -w "y:key', ':key', 'claude:key\n']) {
    assert.equal((await errNoValue(k.set(acct, V))).code, 'invalid', acct);
    assert.equal((await errNoValue(k.get(acct))).code, 'invalid', acct);
  }
  assert.equal(s.calls.length, 0);
  await k.set('codex:key', 'a'.repeat(4096)); // 上限剛好可收
  assert.equal(s.calls.length, 1);
});

test('AC14.1 後端失敗：stderr（回顯了值）不往外帶，只回固定文字＋結束碼', async () => {
  const echo = { code: 1, out: `security> add-generic-password ... -w "${V}"`, err: `security: unknown option in: -w "${V}"` };
  const k = ks('darwin', spy([echo]));
  const e = await errNoValue(k.set('claude:key', V));
  assert.equal(e.code, 'backend');
  assert.match(e.message, /寫入失敗（結束碼 1）/);
  const e2 = await errNoValue(ks('darwin', spy([{ code: -1, out: V.slice(0, 10), err: '逾時' }])).get('claude:key'));
  assert.match(e2.message, /讀取失敗（結束碼 -1）/, '逾時的半截輸出不當成值');
  // security -i 結束碼 0 但 stderr 有字（子指令失敗時整體結束碼待 Q15a）：寧可當失敗，不把沒寫進去的金鑰記成已存
  const e4 = await errNoValue(ks('darwin', spy([{ code: 0, out: '', err: `security: SecKeychainItemCreateFromContent: "${V}"` }])).set('claude:key', V));
  assert.match(e4.message, /寫入失敗（結束碼 0）/);
  // run 本身丟例外（spawn 失敗）也只回固定文字
  const k3 = ks('darwin', { run: async () => { throw new Error('spawn ENOENT ' + V); } });
  assert.match((await errNoValue(k3.set('claude:key', V))).message, /寫入失敗（結束碼 -1）/);
});

test('AC14.1 找不到（44）＝get 回 null、del 照樣成功；鎖住／拒絕（其他非 0）＝丟錯，不可當成沒有', async () => {
  assert.equal(await ks('darwin', spy([{ code: 44, out: '', err: 'could not be found' }])).get('claude:key'), null);
  await ks('darwin', spy([{ code: 44, out: '', err: '' }])).del('claude:key');
  const e = await errNoValue(ks('darwin', spy([{ code: 51, out: '', err: 'User interaction is not allowed.' }])).get('claude:key'));
  assert.equal(e.code, 'backend');
  await errNoValue(ks('darwin', spy([{ code: 51, out: '', err: '' }])).del('claude:key'));
  // 讀回的不是合格的金鑰（例：被別的工具改過）＝丟錯，不回原文
  const e2 = await errNoValue(ks('darwin', spy([{ code: 0, out: 'has space inside', err: '' }])).get('claude:key'), 'has space inside');
  assert.match(e2.message, /不是有效的金鑰/);
});

test('AC14.2 Windows：powershell.exe -NoProfile -NonInteractive -Command <固定純 ASCII 腳本>，值只在 env CC_V、讀出只在 stdout', async () => {
  const s = spy([{ code: 0, out: '', err: '' }, { code: 0, out: V, err: '' }, { code: 0, out: '', err: '' }]);
  const k = ks('win32', s);
  assert.equal(k.status().backend, 'windows');
  await k.set('gemini:key', V);
  assert.equal(await k.get('gemini:key'), V);
  await k.del('gemini:key');
  assert.deepEqual(s.calls.map((c) => c.bin), ['powershell.exe', 'powershell.exe', 'powershell.exe', 'powershell.exe']);
  for (const [i, op] of ['set', 'get', 'del', 'del'].entries()) {
    const c = s.calls[i];
    assert.deepEqual(c.args, ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPTS[op]]);
    assert.match(c.args[3], /^[\x20-\x7e]*$/, '腳本純 ASCII、可列印');
    assert.match(c.args[3], /Windows\.Security\.Credentials\.PasswordVault/);
    assert.ok(!c.args[3].includes(SERVICE) && !c.args[3].includes(LEGACY_SERVICE) && !c.args[3].includes('gemini'), '服務名與帳號也不拼進腳本');
    assert.equal(c.env.CC_S, i === 3 ? LEGACY_SERVICE : SERVICE); assert.equal(c.env.CC_A, 'gemini:key');
    assert.equal(c.stdin, '');
    if (op === 'set') assert.equal(c.env.CC_V, V); else assert.ok(!('CC_V' in c.env), 'get／del 不帶 CC_V');
  }
  noValue(s.calls);
  assert.match(WIN_SCRIPTS.get, /exit 44/, '找不到＝44');
  assert.equal(await ks('win32', spy([{ code: 44, out: '', err: '' }])).get('gemini:key'), null);
  await ks('win32', spy([{ code: 44, out: '', err: '' }])).del('gemini:key');
  await errNoValue(ks('win32', spy([{ code: 1, out: '', err: 'failed ' + V }])).set('gemini:key', V));
});

test('AC14.3 Linux：secret-tool store --label=… service overworkbench account <帳號>，值只在 stdin（不加換行）', async () => {
  const s = spy([{ code: 0, out: '', err: '' }, { code: 0, out: V, err: '' }, { code: 0, out: '', err: '' }]);
  const k = createKeystore({ platform: 'linux', env: { PATH: '/opt/x:/usr/bin', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1/bus' }, run: s.run, exists: (f) => f === '/usr/bin/secret-tool' });
  assert.equal(k.status().backend, 'linux');
  await k.set('codex:key', V);
  assert.equal(await k.get('codex:key'), V);
  await k.del('codex:key');
  assert.deepEqual(s.calls.map((c) => [c.bin, c.args]), [
    ['secret-tool', ['store', '--label=overworkbench (codex:key)', 'service', 'overworkbench', 'account', 'codex:key']],
    ['secret-tool', ['lookup', 'service', 'overworkbench', 'account', 'codex:key']],
    ['secret-tool', ['clear', 'service', 'overworkbench', 'account', 'codex:key']],
    ['secret-tool', ['clear', 'service', 'cc-workbench', 'account', 'codex:key']],
  ]);
  assert.equal(s.calls[0].stdin, V);
  noValue(s.calls);
  // lookup 找不到：結束碼 1、沒有任何輸出 → null；有錯誤訊息的非 0 → 丟錯
  const lk = (r) => createKeystore({ platform: 'linux', env: { PATH: '/usr/bin', DBUS_SESSION_BUS_ADDRESS: 'x' }, run: spy([r]).run, exists: () => true });
  assert.equal(await lk({ code: 1, out: '', err: '' }).get('codex:key'), null);
  await errNoValue(lk({ code: 1, out: '', err: 'Cannot create an item in a locked collection' }).get('codex:key'));
});

test('AC14.3 Linux 不可用：找不到 secret-tool、沒有 D-Bus session → available() false、不 spawn', async () => {
  const s = spy();
  const noTool = createKeystore({ platform: 'linux', env: { PATH: '/usr/bin:/bin', DBUS_SESSION_BUS_ADDRESS: 'x' }, run: s.run, exists: () => false });
  assert.equal(await noTool.available(), false);
  assert.equal(noTool.status().reason, 'no-secret-tool');
  assert.equal((await errNoValue(noTool.set('codex:key', V))).code, 'unavailable');
  const noBus = createKeystore({ platform: 'linux', env: { PATH: '/usr/bin' }, run: s.run, exists: (f) => f === '/usr/bin/secret-tool' });
  assert.equal(await noBus.available(), false);
  assert.equal(noBus.status().reason, 'no-dbus');
  const busFile = createKeystore({ platform: 'linux', env: { PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1' }, run: s.run, exists: (f) => f === '/usr/bin/secret-tool' || f === '/run/user/1/bus' });
  assert.equal(await busFile.available(), true, 'XDG_RUNTIME_DIR/bus 也算有 session bus');
  const other = createKeystore({ platform: 'freebsd', env: {}, run: s.run, exists: () => true });
  assert.equal(await other.available(), false);
  const noSecurity = createKeystore({ platform: 'darwin', env: {}, run: s.run, exists: () => false });
  assert.equal(await noSecurity.available(), false);
  assert.equal(s.calls.length, 0, 'available() 本身也不 spawn');
});

test('AC14.4 設了 CC_HOME（或 CC_BOOT_TEST）而沒設 CC_KEYSTORE_BIN：available false，三平台 set／get／del 都 0 次 spawn', async () => {
  for (const env of [{ CC_HOME: '/tmp/x' }, { CC_BOOT_TEST: '1' }]) {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const s = spy();
      const k = createKeystore({ platform, env: { ...env, PATH: '/usr/bin', DBUS_SESSION_BUS_ADDRESS: 'x' }, run: s.run, exists: () => true });
      assert.equal(await k.available(), false);
      assert.equal(k.status().reason, 'test-mode');
      for (const p of [k.set('claude:token', V), k.get('claude:token'), k.del('claude:token')]) assert.equal((await errNoValue(p)).code, 'unavailable');
      assert.equal(s.calls.length, 0, `${platform} ${JSON.stringify(env)}`);
    }
  }
  // 模組預設的 instance 讀這個行程的 process.env（本檔開頭設了 CC_HOME）：同樣 fail-closed
  assert.equal(await ksm.available(), false);
  assert.equal((await errNoValue(ksm.get('claude:key'))).code, 'unavailable');
});

test('AC14.4 CC_KEYSTORE_BIN＋FAKE_KEYSTORE_DIR：真的 runTracked 跑假指令，存取都走它、argv 紀錄裡沒有值', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'fake-'));
  const env = { ...process.env, CC_KEYSTORE_BIN: FAKE_BIN, FAKE_KEYSTORE_DIR: dir };
  const k = createKeystore({ env: () => env }); // 預設的 run（cliquery.runTracked）與平台
  assert.equal(k.status().backend, 'fake');
  assert.equal(await k.available(), true);
  assert.equal(await k.get('claude:key'), null, '沒存過＝null');
  await k.set('claude:key', V);
  assert.equal(await k.get('claude:key'), V);
  await k.set('claude:key', V2); // 同名覆蓋
  assert.equal(await k.get('claude:key'), V2);
  await k.del('claude:key');
  assert.equal(await k.get('claude:key'), null);
  await k.del('claude:key'); // 本來就沒有也算成功
  const log = fs.readFileSync(path.join(dir, 'calls.log'), 'utf8');
  const calls = log.trim().split('\n').map((l) => JSON.parse(l));
  // 新的沒有就再查舊服務名（get 兩次）；del 新舊各一次
  assert.deepEqual(calls.map((a) => a[0]), ['get', 'get', 'set', 'get', 'set', 'get', 'del', 'del', 'get', 'get', 'del', 'del']);
  assert.deepEqual(calls.map((a) => a[1]), ['overworkbench', 'cc-workbench', 'overworkbench', 'overworkbench', 'overworkbench', 'overworkbench', 'overworkbench', 'cc-workbench', 'overworkbench', 'cc-workbench', 'overworkbench', 'cc-workbench']);
  assert.ok(calls.every((a) => a[2] === 'claude:key' && a.length === 3));
  assert.ok(!log.includes(V) && !log.includes(V2), 'argv 紀錄裡沒有值');
  // 後端失敗（假指令把 stdin 回顯到 stderr）：錯誤只有固定文字
  fs.writeFileSync(path.join(dir, 'mode'), 'fail');
  const e = await errNoValue(k.set('claude:key', V));
  assert.match(e.message, /結束碼 1/);
  fs.writeFileSync(path.join(dir, 'mode'), 'hang');
  const kt = createKeystore({ env: () => env, timeout: 300 });
  const t0 = Date.now();
  assert.match((await errNoValue(kt.get('claude:key'))).message, /讀取失敗（結束碼 -1）/);
  assert.ok(Date.now() - t0 < 5000, '逾時整組終止、不卡住');
});

test('舊版服務名 cc-workbench：新的沒有才退回讀舊的；寫入只寫新的；刪除新舊都刪；讀舊的失敗照樣丟錯', async () => {
  // 假 run：新的找不到（44）→ 讀舊的
  const s = spy([{ code: 44, out: '', err: '' }, { code: 0, out: V, err: '' }]);
  assert.equal(await ks('win32', s).get('claude:key'), V);
  assert.deepEqual(s.calls.map((c) => c.env.CC_S), [SERVICE, LEGACY_SERVICE]);
  // 新的有就不碰舊的
  const s2 = spy([{ code: 0, out: V2, err: '' }]);
  assert.equal(await ks('win32', s2).get('claude:key'), V2);
  assert.equal(s2.calls.length, 1);
  // 新的沒有、讀舊的時鎖住／拒絕：丟錯，不可當成沒有
  assert.equal((await errNoValue(ks('win32', spy([{ code: 44, out: '', err: '' }, { code: 51, out: '', err: '' }])).get('claude:key'))).code, 'backend');
  // 刪新的失敗就停，不往下刪舊的
  const s3 = spy([{ code: 51, out: '', err: '' }]);
  await errNoValue(ks('win32', s3).del('claude:key'));
  assert.equal(s3.calls.length, 1);
  // 整合：舊版留下的項目（假指令的檔名＝服務__帳號）讀得到；重新存只寫新的；刪除兩份都清掉
  const dir = fs.mkdtempSync(path.join(TMP, 'legacy-'));
  fs.mkdirSync(path.join(dir, 'items'));
  fs.writeFileSync(path.join(dir, 'items', 'cc-workbench__claude_key'), V);
  const k = createKeystore({ env: () => ({ ...process.env, CC_KEYSTORE_BIN: FAKE_BIN, FAKE_KEYSTORE_DIR: dir }) });
  assert.equal(await k.get('claude:key'), V, '升級後舊金鑰照用');
  await k.set('claude:key', V2);
  assert.equal(await k.get('claude:key'), V2, '新的優先');
  assert.ok(fs.existsSync(path.join(dir, 'items', 'overworkbench__claude_key')));
  await k.del('claude:key');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'items')), [], '新舊都刪');
  assert.equal(await k.get('claude:key'), null);
});

test('creds：saveCred 先寫憑證庫、成功才記末 4 碼與日期；失敗＝舊值與舊紀錄照用；removeCred／forgetCred', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'creds-'));
  const store = new Store(path.join(dir, 'v2-settings.json'), normalizeSettings);
  const fakeDir = fs.mkdtempSync(path.join(TMP, 'fake-'));
  const keystore = createKeystore({ env: () => ({ ...process.env, CC_KEYSTORE_BIN: FAKE_BIN, FAKE_KEYSTORE_DIR: fakeDir }) });
  assert.deepEqual(credsView(await store.get(), 'claude'), { token: { set: false }, key: { set: false } });
  const r = await saveCred({ store, keystore, agent: 'claude', kind: 'token', value: V, savedAt: '2026-01-02T03:04:05.000Z' });
  assert.deepEqual(r, { set: true, tail: V.slice(-4), savedAt: '2026-01-02T03:04:05.000Z' });
  assert.equal(await keystore.get('claude:token'), V);
  const se = await store.get();
  assert.deepEqual(se.agents.claude.creds, { token: { tail: V.slice(-4), savedAt: '2026-01-02T03:04:05.000Z' } });
  assert.deepEqual(credsView(se, 'claude'), { token: { set: true, tail: V.slice(-4), savedAt: '2026-01-02T03:04:05.000Z' }, key: { set: false } });
  const file = fs.readFileSync(store.file, 'utf8');
  assert.ok(!file.includes(V), '設定檔只有末 4 碼');
  // 更換失敗：憑證庫與紀錄都還是舊的
  fs.writeFileSync(path.join(fakeDir, 'mode'), 'fail');
  await errNoValue(saveCred({ store, keystore, agent: 'claude', kind: 'token', value: V2 }), V2);
  fs.rmSync(path.join(fakeDir, 'mode'));
  assert.equal(await keystore.get('claude:token'), V);
  assert.equal((await store.get()).agents.claude.creds.token.tail, V.slice(-4));
  // 不合格的值：不碰憑證庫、不寫紀錄
  await errNoValue(saveCred({ store, keystore, agent: 'claude', kind: 'token', value: 'has space x' }), 'has space x');
  await errNoValue(saveCred({ store, keystore, agent: 'claude', kind: 'pw', value: V2 }), V2);
  // 沒給 savedAt＝現在
  const r2 = await saveCred({ store, keystore, agent: 'codex', kind: 'key', value: V2 });
  assert.ok(Math.abs(Date.parse(r2.savedAt) - Date.now()) < 60000);
  assert.equal((await store.get()).agents.codex.enabled, false, '其他欄位不動');
  // forgetCred：只清紀錄，不碰憑證庫（AC14.9 的「紀錄說有、憑證庫讀不到」）
  const before = fs.readFileSync(path.join(fakeDir, 'calls.log'), 'utf8').split('\n').length;
  await forgetCred({ store, agent: 'codex', kind: 'key' });
  assert.equal(fs.readFileSync(path.join(fakeDir, 'calls.log'), 'utf8').split('\n').length, before, 'forgetCred 不 spawn');
  assert.ok(!('creds' in (await store.get()).agents.codex), '清空後不留 creds 鍵');
  await removeCred({ store, keystore, agent: 'claude', kind: 'token' });
  assert.equal(await keystore.get('claude:token'), null);
  assert.ok(!('creds' in (await store.get()).agents.claude));
  // 憑證庫不可用（測試模式）：saveCred 丟 unavailable、不寫紀錄
  await errNoValue(saveCred({ store, agent: 'claude', kind: 'key', value: V }));
  assert.ok(!('creds' in (await store.get()).agents.claude));
});

test('settings：creds 嚴格正規化、空的不產生鍵；POST /api/settings 的 patch 不能塞或清 creds', () => {
  const plain = normalizeSettings({});
  for (const id of Object.keys(plain.agents)) assert.ok(!('creds' in plain.agents[id]), '舊設定零差異：沒有 creds 鍵');
  const ok = { tail: 'abcd', savedAt: '2026-01-02T03:04:05.000Z' };
  const n = normalizeSettings({ agents: { claude: { creds: { token: ok, key: { tail: 'ab', savedAt: ok.savedAt }, pw: ok } }, codex: { creds: { key: { tail: 'wxyz', savedAt: 'not a date' } } }, gemini: { creds: 'x' } } });
  assert.deepEqual(n.agents.claude.creds, { token: ok }, 'tail 要恰好 4 個白名單字元、kind 只收 token／key');
  assert.ok(!('creds' in n.agents.codex) && !('creds' in n.agents.gemini));
  assert.deepEqual(normalizeSettings({ agents: { claude: { creds: { token: { ...ok, value: 'secret-leak' } } } } }).agents.claude.creds.token, ok, '多的欄位不收');
  const d = structuredClone(n);
  applySettingsPatch(d, { agents: { claude: { model: 'haiku', creds: { key: ok } }, codex: { creds: { key: ok } } } });
  assert.deepEqual(d.agents.claude.creds, { token: ok }, 'patch 帶的 creds 被忽略、原紀錄保留');
  assert.equal(d.agents.claude.model, 'haiku', '其他欄位照常合併');
  assert.ok(!('creds' in d.agents.codex));
  applySettingsPatch(d, { agents: { claude: { creds: null } } });
  assert.deepEqual(d.agents.claude.creds, { token: ok }, 'patch 也不能清掉');
});

// 對話裡再跑 claude 時補登入方式（CC-126，core/agents/claude/childauth.js）：
// 嘗試順序、轉接檔內容、PTY 環境（PATH 最前面＋提示）、轉接程式的環境解析，與端到端「經 PATH 叫 claude → 真的 claude 拿到 token」。
// 憑證庫一律走假的（注入物件或 CC_KEYSTORE_BIN＝fake-keystore.cjs）；暫存檔放拋棄式資料夾。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-childauth-'));
process.env.CC_HOME = path.join(ROOT, 'cch');
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const ca = await import('../core/agents/claude/childauth.js');
const { AUTH } = await import('../core/agents/claude/index.js');
const T = 'sk-ant-oat01-' + 'Tt'.repeat(16) + 'tk01';
const K = 'sk-ant-api03-' + 'Kk'.repeat(16) + 'ky03';
const ks = (items, { boom = [] } = {}) => ({ calls: [], async get(a) { this.calls.push(a); if (boom.includes(a)) throw new Error('locked'); return items[a] ?? null; } });

test('變數表與 adapter 的 AUTH 同一份', () => {
  assert.deepEqual([...ca.AUTH_VARS], [...AUTH.vars]);
  for (const m of AUTH.methods) if (m.set.length) assert.deepEqual([ca.METHOD_VARS[m.id]], [...m.set], m.id);
});

test('childOrder：選定的先、另一種有存才接後；account／未指定＝[]', () => {
  const se = (authMethod, creds) => ({ agents: { claude: { authMethod, creds } } });
  assert.deepEqual(ca.childOrder(se('token')), ['token']);
  assert.deepEqual(ca.childOrder(se('token', { key: { tail: 'x' } })), ['token', 'key']);
  assert.deepEqual(ca.childOrder(se('key', { token: { tail: 'x' }, key: { tail: 'y' } })), ['key', 'token']);
  assert.deepEqual(ca.childOrder(se('account', { token: { tail: 'x' } })), []);
  assert.deepEqual(ca.childOrder(se(undefined, { token: { tail: 'x' } })), []);
  assert.deepEqual(ca.childOrder({}), []);
});

test('shimFiles：Windows 兩支（cmd 雙寫 %、sh 用正斜線），其他平台一支；Electron 帶 ELECTRON_RUN_AS_NODE；不含金鑰', () => {
  const w = ca.shimFiles({ real: 'C:\\x\\claude.exe', node: 'C:\\n 1\\node.exe', script: 'C:\\s\\run.mjs', electron: true, platform: 'win32' });
  assert.deepEqual(Object.keys(w).sort(), ['claude', 'claude.cmd']);
  assert.match(w['claude.cmd'], /set ELECTRON_RUN_AS_NODE=1\r\n"C:\\n 1\\node\.exe" "C:\\s\\run\.mjs" "C:\\x\\claude\.exe" %\*\r\n/);
  assert.match(w.claude, /ELECTRON_RUN_AS_NODE=1 exec 'C:\/n 1\/node\.exe' 'C:\/s\/run\.mjs' 'C:\/x\/claude\.exe' "\$@"/);
  assert.match(ca.shimFiles({ real: 'C:\\a%b\\c.exe', node: 'n', script: 's', electron: false, platform: 'win32' })['claude.cmd'], /"C:\\a%%b\\c\.exe"/);
  const p = ca.shimFiles({ real: "/o/it's/claude", node: '/usr/bin/node', script: '/s/run.mjs', electron: false, platform: 'linux' });
  assert.deepEqual(Object.keys(p), ['claude']);
  assert.match(p.claude, /^#!\/bin\/sh\n/);
  assert.match(p.claude, /exec '\/usr\/bin\/node' '\/s\/run\.mjs' '\/o\/it'\\''s\/claude' "\$@"/);
  assert.doesNotMatch(p.claude, /ELECTRON/);
});

test('childAuthEnv：PATH 最前面＋提示、win32 沿用原本的 Path 鍵且不重複；順序空／找不到 claude＝同一個物件', () => {
  const dir = path.join(ROOT, 'shim-a');
  const env = { Path: `C:\\w;${dir.toUpperCase()};C:\\y`, KEEP: '1' };
  const out = ca.childAuthEnv(env, ['token', 'key'], { real: path.join(ROOT, 'claude.exe'), dir, platform: 'win32', node: 'node', electron: false });
  assert.notEqual(out, env);
  assert.equal(out.Path, `${dir};C:\\w;C:\\y`);
  assert.equal('PATH' in out, false);
  assert.equal(out[ca.HINT_VAR], 'token,key');
  assert.equal(out.KEEP, '1');
  assert.ok(fs.existsSync(path.join(dir, 'claude.cmd')) && fs.existsSync(path.join(dir, 'claude')));
  const lin = ca.childAuthEnv({ PATH: '/bin' }, ['key'], { real: '/opt/claude', dir: path.join(ROOT, 'shim-b'), platform: 'linux', node: 'node', electron: false });
  assert.equal(lin.PATH, `${path.join(ROOT, 'shim-b')}:/bin`);
  assert.equal(env, ca.childAuthEnv(env, [], { real: '/opt/claude', dir }));
  assert.equal(env, ca.childAuthEnv(env, ['token'], { real: 'claude', dir }), 'PATH 上找不到 claude（不是絕對路徑）：不裝，免得轉接找到自己');
  // CC-128：不裝轉接時拿掉繼承來的提示（win32 不分大小寫），其他照舊
  assert.deepEqual(ca.childAuthEnv({ cc_wb_claude_auth: 'token', KEEP: '1' }, [], { real: '/opt/claude', dir, platform: 'win32' }), { KEEP: '1' });
  assert.deepEqual(ca.childAuthEnv({ [ca.HINT_VAR]: 'token' }, ['token'], { real: 'claude', dir, platform: 'linux' }), {});
});

test('resolveChildEnv：照提示順序讀憑證庫、第一個讀到的帶進去；讀不到或拋錯換下一種；已有憑證變數或沒有提示＝不讀', async () => {
  const H = ca.HINT_VAR;
  let k = ks({ 'claude:token': T, 'claude:key': K });
  assert.deepEqual(await ca.resolveChildEnv({ [H]: 'token,key', ELECTRON_RUN_AS_NODE: '1' }, { keystore: k }), { [H]: 'token,key', CLAUDE_CODE_OAUTH_TOKEN: T });
  assert.deepEqual(k.calls, ['claude:token']);
  k = ks({ 'claude:key': K });
  assert.equal((await ca.resolveChildEnv({ [H]: 'token,key' }, { keystore: k })).ANTHROPIC_API_KEY, K);
  assert.deepEqual(k.calls, ['claude:token', 'claude:key']);
  k = ks({ 'claude:key': K }, { boom: ['claude:token'] });
  assert.equal((await ca.resolveChildEnv({ [H]: 'token,key' }, { keystore: k })).ANTHROPIC_API_KEY, K, '鎖住的那種略過');
  k = ks({});
  const none = await ca.resolveChildEnv({ [H]: 'token' }, { keystore: k });
  assert.deepEqual(none, { [H]: 'token' }, '都沒有＝原樣（退回 /login）');
  k = ks({ 'claude:token': T });
  assert.deepEqual(await ca.resolveChildEnv({ [H]: 'token', anthropic_api_key: 'mine-0000' }, { keystore: k, platform: 'win32' }), { [H]: 'token', anthropic_api_key: 'mine-0000' });
  assert.deepEqual(await ca.resolveChildEnv({ X: '1' }, { keystore: k }), { X: '1' });
  assert.deepEqual(k.calls, [], '已有憑證變數或沒有提示：不讀憑證庫');
  assert.equal((await ca.resolveChildEnv({ ELECTRON_RUN_AS_NODE: '1' }, { real: '/f/claude.mjs', keystore: k })).ELECTRON_RUN_AS_NODE, '1', '真的 claude 是 node 腳本時保留');
});

test('端到端：經 PATH 叫 claude → 轉接讀假憑證庫 → 真的 claude 環境裡有 token、argv 與輸出沒有金鑰；結束碼照傳', () => {
  const dir = path.join(ROOT, 'shim-e2e'), ksdir = path.join(ROOT, 'ks'), log = path.join(ROOT, 'fake-claude.log');
  const fake = path.join(ROOT, 'fake-claude.cjs');
  fs.writeFileSync(fake, `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), token: process.env.CLAUDE_CODE_OAUTH_TOKEN || null, key: process.env.ANTHROPIC_API_KEY || null }));
process.stdout.write('fake claude ran\\n'); process.exit(7);\n`);
  fs.mkdirSync(path.join(ksdir, 'items'), { recursive: true });
  fs.writeFileSync(path.join(ksdir, 'items', 'cc-workbench__claude_token'), T);
  const base = { ...process.env, CC_KEYSTORE_BIN: fileURLToPath(new URL('./fake-keystore.cjs', import.meta.url)), FAKE_KEYSTORE_DIR: ksdir };
  for (const k of ca.AUTH_VARS) for (const x of Object.keys(base)) if (x.toUpperCase() === k) delete base[x];
  const env = ca.childAuthEnv(base, ['token'], { real: fake, dir, node: process.execPath, electron: false });
  const r = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'claude -p hello'], { env, encoding: 'utf8' })
    : spawnSync('/bin/sh', ['-c', 'claude -p hello'], { env, encoding: 'utf8' });
  assert.equal(r.status, 7, r.stderr);
  assert.match(r.stdout, /fake claude ran/);
  const got = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual(got, { args: ['-p', 'hello'], token: T, key: null });
  assert.ok(!r.stdout.includes(T) && !r.stderr.includes(T), '輸出沒有金鑰');
  for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes(T), '轉接檔沒有金鑰：' + f);
  const calls = fs.readFileSync(path.join(ksdir, 'calls.log'), 'utf8');
  assert.ok(!calls.includes(T), '憑證庫 argv 沒有金鑰');
});

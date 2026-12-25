// T-002 #126：背景工作 runner 收 stdout／stderr 時，多位元組字（中文）落在兩個 pipe chunk 的交界不能切壞成 U+FFFD。
// 假 CLI 把整段輸出在某個中文字的第一個位元組之後切開、分兩次 write、中間停一下（讓父行程分兩個 chunk 收到）。
// claude 的純文字（CC_CLAUDE_BIN）、結構化（SP_CLAUDE_BIN）與 gemini（CC_GEMINI_BIN）三條路都驗；codex 由 codex-runner.test.js 守。
// 一律用拋棄式 CC_HOME／HOME／GEMINI_CLI_HOME 與假 CLI，不執行使用者機器上的 claude／gemini。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bg-utf8-')));
const CC = path.join(ROOT, 'cc'), UH = path.join(ROOT, 'home'), GH = path.join(ROOT, 'gemini-home'), WORK = path.join(ROOT, 'work');
for (const d of [path.join(CC, 'cc-client'), UH, GH, WORK]) fs.mkdirSync(d, { recursive: true });
const FAKE = path.join(ROOT, 'fake-cli.cjs');
// 同一支假 CLI 扮三種角色：gemini（argv 有 --approval-mode）、claude stream-json（有 --verbose）、claude 純文字（其他）
fs.writeFileSync(FAKE, `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv[0] === '--version') { process.stdout.write('0.68.0\\n'); process.exit(0); }
const TEXT = process.env.FAKE_U8_TEXT;
const line = (o) => JSON.stringify(o) + '\\n';
let out;
if (argv.includes('--approval-mode')) {
  out = line({ type: 'init', session_id: 'fa4e0126-0000-4000-8000-000000000001', model: 'gemini-fake' })
    + line({ type: 'message', role: 'assistant', content: TEXT, delta: true }) + line({ type: 'result', status: 'success', stats: {} });
} else if (argv.includes('--verbose')) {
  out = line({ type: 'result', is_error: false, result: TEXT, structured_output: { answer: TEXT } });
} else out = line({ type: 'result', is_error: false, result: TEXT });
const toErr = process.env.FAKE_U8_STDERR === '1';
const buf = Buffer.from(toErr ? TEXT : out, 'utf8');
const cut = buf.indexOf(Buffer.from('中', 'utf8')) + 1; // 切在「中」的第一個位元組之後
const s = toErr ? process.stderr : process.stdout;
process.stdin.resume();
process.stdin.on('end', () => {
  s.write(buf.subarray(0, cut));
  setTimeout(() => s.write(buf.subarray(cut), () => process.exit(toErr ? 1 : 0)), 150);
});
`, { mode: 0o755 });

process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.CC_CLAUDE_BIN = FAKE;
process.env.SP_CLAUDE_BIN = FAKE;
process.env.CC_GEMINI_BIN = FAKE; // 設了就不掃 PATH：不會碰到使用者真的 gemini
process.env.GEMINI_CLI_HOME = GH;
// 長一點、前後都有中文；「中」在中間，切點落在它的位元組中間
const TEXT = '背景工作的長回應：' + '測試文字'.repeat(50) + '中文切在兩個 chunk 之間' + '結尾'.repeat(20);
process.env.FAKE_U8_TEXT = TEXT;

await import('../core/agents/index.js'); // 先載 registry（runner 與 adapter 互相 import，直接載 runner 會撞 TDZ）
const claude = await import('../core/agents/claude/runner.js');
const gemini = await import('../core/agents/gemini/runner.js');
const cq = await import('../core/cliquery.js');
after(() => { cq.killAll(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const posix = { skip: process.platform === 'win32' ? '假 CLI 靠 shebang 直接執行' : false };
const noFFFD = (s) => assert.ok(!s.includes('�'), '不應出現 U+FFFD：' + s.slice(0, 80));

test('claude 純文字（-p --output-format json）：stdout 的中文落在 chunk 交界不切壞', posix, async () => {
  const r = await claude.run({ prompt: 'hi', cwd: WORK, timeoutMs: 20000 });
  noFFFD(r.text);
  assert.equal(r.text, TEXT);
});

test('claude 純文字：stderr 的中文落在 chunk 交界不切壞（沒有輸出時的錯誤訊息）', posix, async () => {
  process.env.FAKE_U8_STDERR = '1';
  try {
    await assert.rejects(claude.run({ prompt: 'hi', cwd: WORK, timeoutMs: 20000 }), (e) => {
      noFFFD(e.message);
      assert.ok(e.message.includes(TEXT), e.message.slice(0, 120));
      return true;
    });
  } finally { delete process.env.FAKE_U8_STDERR; }
});

test('claude 結構化（stream-json＋schema）：逐行收的中文落在 chunk 交界不切壞', posix, async () => {
  const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
  const r = await claude.run({ prompt: 'hi', cwd: WORK, schema, timeoutMs: 20000 });
  noFFFD(r.text);
  assert.equal(r.text, TEXT);
  assert.deepEqual(r.data, { answer: TEXT });
});

test('gemini（-p --output-format stream-json）：逐行收的中文落在 chunk 交界不切壞', posix, async () => {
  const r = await gemini.run({ prompt: 'hi', cwd: WORK, timeoutMs: 20000 });
  noFFFD(r.text);
  assert.equal(r.text, TEXT);
});

test('gemini：stderr 的中文落在 chunk 交界不切壞（沒有 result、非 0 結束的錯誤訊息）', posix, async () => {
  process.env.FAKE_U8_STDERR = '1';
  try {
    await assert.rejects(gemini.run({ prompt: 'hi', cwd: WORK, timeoutMs: 20000 }), (e) => {
      noFFFD(e.message);
      assert.ok(e.message.includes(TEXT), e.message.slice(0, 120));
      return true;
    });
  } finally { delete process.env.FAKE_U8_STDERR; }
});

#!/usr/bin/env node
// 假的 gemini CLI（T-002 #87；測試與 Electron 自檢用：CC_GEMINI_BIN=<絕對路徑>/v2/test/fake-gemini.cjs＋拋棄式 GEMINI_CLI_HOME）。
// 不連網、不讀寫 $GEMINI_CLI_HOME/.gemini 以外的任何地方；沒設 GEMINI_CLI_HOME 時什麼檔都不寫（絕不碰真的 ~/.gemini）。
// --version／-v：印 `<FAKE_GEMINI_VERSION 或 0.68.0>`；FAKE_GEMINI_VERSION_FAIL=1 時結束碼 1、不印版本。
// 互動模式（模擬 gemini 0.68 的存檔行為，spec Q2／Q10）：
//   啟動：把 cwd（FAKE_GEMINI_CWD，預設 process.cwd()）登記進 .gemini/projects.json（{ projects: { <cwd>: <slug> } }），
//         建 .gemini/tmp/<slug>/.project_root；印 `FAKE-GEMINI pid=… args=… home=set|unset`，之後把輸入原樣回顯。
//   --session-id <id>：這個 session 用給定的 id；沒給就隨機。session 檔在**第一句送出時**才建立：
//         .gemini/tmp/<slug>/chats/session-<UTC YYYY-MM-DDTHH-MM>-<id 前 8 碼>.jsonl，第一行 metadata，之後每句 append user＋gemini 兩則；建立時印 `SESSION <id>`。
//   -i <提示>：啟動就送出那句。-m <model>：記在 gemini 訊息的 model。
//   --resume <uuid>：只認這個專案裡有可接續內容的 session（user 訊息非空、或 gemini 訊息有內容）；找不到印
//         `Error resuming session: Invalid session identifier "<id>"` 並以結束碼 1 結束。找到就接著寫同一個檔（resume 的 session 結束時不刪）。
//   /clear（整行）：結束目前的 session（見下），換一個隨機 id、印 `CLEARED`；下一句送出才建立新檔。
//   結束（/quit、/exit、Ctrl+C、Ctrl+D、SIGHUP、SIGTERM）：不是 resume 的 session、檔案在但沒有可接續內容 → 刪掉那個檔（印 `DELETED <id>`）。
//   FAKE_GEMINI_API_ERROR=1：送出時只記一則 error 訊息（像 429），不記 user／gemini → 這個 session 沒有可接續內容，結束時被刪。
//   ESC+CR（Alt+Enter）、Ctrl+J：在這一行裡換行（不送出）；bracketed paste 標記不算字。
// FAKE_GEMINI_LOG=<檔案>：PTY 收到的位元組逐塊記成 JSON lines {"d":…}（raw mode，比對送進 PTY 的內容用）。
// 非互動模式（-p／--prompt，#119 背景工作的 gemini runner；模擬官方 headless 文件寫的行為，真 gemini 的形狀待 Q12 實測）：
//   讀完 stdin，prompt＝stdin＋空行＋-p 的值。照互動模式一樣登記專案；有 GEMINI_CLI_HOME 時把這次寫成一個 chat 檔
//   （kind:'main'、user＋gemini 兩則，可接續＝沒有黑名單就會出現在清單）。-o／--output-format：text（預設）｜json｜stream-json。
//   stream-json：init{session_id,model} → message(user) → [tool_use／tool_result] → message(assistant, delta) ×2 → result{status,stats}。
//   json：{ session_id, response, stats }。
//   FAKE_GEMINI_EXEC_LOG=<檔案>：每次執行 append 一行 {argv, stdin, cwd}。
//   回覆：FAKE_GEMINI_REPLIES=<JSON 陣列檔>（第 n 次執行用第 n 個，用完一直用最後一個；計數在 <檔>.n）＞ FAKE_GEMINI_REPLY ＞ `echo: <stdin 前 40 字>`。
//   FAKE_GEMINI_TOOLS=<JSON 陣列>：[{ name, parameters }] 逐一送 tool_use／tool_result。
//   FAKE_GEMINI_FAIL=auth：stderr 印未登入訊息、結束碼 41、不送 result；=echo：把收到的 GEMINI_API_KEY 印進 stderr、結束碼 1（#122）；=result：result{status:'error'}（FAKE_GEMINI_FAIL_MSG）、結束碼 1。
//   FAKE_GEMINI_HANG=1：送完 init、寫好 chat 檔後再開一個孫行程、永遠不結束（取消／逾時用）；FAKE_GEMINI_PID_FILE=<檔>：寫 {pid, child}。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const argv = process.argv.slice(2);
if (argv[0] === '--version' || argv[0] === '-v') {
  if (process.env.FAKE_GEMINI_VERSION_FAIL) process.exit(1);
  process.stdout.write(`${process.env.FAKE_GEMINI_VERSION || '0.68.0'}\n`);
  process.exit(0);
}
const flag = (...names) => { for (const n of names) { const i = argv.indexOf(n); if (i >= 0) return argv[i + 1]; } return null; };
const resumeId = flag('--resume', '-r');
const model = flag('-m', '--model') || 'gemini-fake';
const prompt = flag('-i', '--prompt-interactive');
const home = process.env.GEMINI_CLI_HOME ? path.join(process.env.GEMINI_CLI_HOME, '.gemini') : null;
const cwd = process.env.FAKE_GEMINI_CWD || process.cwd();
if (home) { try { fs.mkdirSync(home, { recursive: true }); fs.appendFileSync(path.join(home, 'fake-gemini-touched'), JSON.stringify({ argv, pid: process.pid }) + '\n'); } catch { /* */ } }
// FAKE_GEMINI_AUTH_LOG=<檔案>（#122）：每次執行（--version 以外）append 一行 {argv, env:{GEMINI_API_KEY?, GOOGLE_API_KEY?, GOOGLE_GENAI_USE_VERTEXAI?}}（R17 的斷言用）
if (process.env.FAKE_GEMINI_AUTH_LOG) {
  const env = {}; for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI']) if (k in process.env) env[k] = process.env[k];
  fs.appendFileSync(process.env.FAKE_GEMINI_AUTH_LOG, JSON.stringify({ argv, env }) + '\n');
}

// 專案登記（gemini 0.68 第一次在這個 cwd 執行時做的事）
let chats = null;
if (home) {
  const pf = path.join(home, 'projects.json');
  let reg = { projects: {} }; try { reg = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch { /* 第一次 */ }
  if (!reg.projects || typeof reg.projects !== 'object') reg.projects = {};
  let slug = reg.projects[cwd];
  if (!slug) {
    const base = (path.basename(cwd) || 'root').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    const used = new Set(Object.values(reg.projects));
    slug = base; for (let i = 1; used.has(slug); i++) slug = `${base}-${i}`;
    reg.projects[cwd] = slug;
    fs.writeFileSync(pf, JSON.stringify(reg, null, 2));
  }
  const dir = path.join(home, 'tmp', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.project_root'), cwd);
  chats = path.join(dir, 'chats');
}

const J = (o) => JSON.stringify(o) + '\n';
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p && p.text) || '').join('') : '');
const resumable = (f) => readLines(f).slice(1).some((m) => (m.type === 'user' && textOf(m.content).trim()) || (m.type === 'gemini' && (textOf(m.content).trim() || (m.toolCalls || []).length)));
function findSession(id) {
  if (!chats) return null;
  let names = []; try { names = fs.readdirSync(chats); } catch { return null; }
  for (const n of names) {
    if (!n.endsWith(`-${String(id).slice(0, 8)}.jsonl`)) continue;
    const f = path.join(chats, n);
    if (readLines(f)[0]?.sessionId === id && resumable(f)) return f;
  }
  return null;
}

if (argv.includes('-p') || argv.includes('--prompt')) { headless(); return; } // CommonJS 的頂層 return：不跑下面的互動模式

function headless() {
  const p = flag('-p', '--prompt') || '';
  const fmt = flag('-o', '--output-format') || 'text';
  const E = (o) => { if (fmt === 'stream-json') process.stdout.write(J({ timestamp: new Date().toISOString(), ...o })); };
  const go = (input) => {
    if (process.env.FAKE_GEMINI_EXEC_LOG) fs.appendFileSync(process.env.FAKE_GEMINI_EXEC_LOG, J({ argv, stdin: input, cwd: process.cwd() }));
    const pidFile = process.env.FAKE_GEMINI_PID_FILE;
    if (process.env.FAKE_GEMINI_FAIL === 'echo') { process.stderr.write('API key not valid: ' + (process.env.GEMINI_API_KEY || '') + '\n'); process.exit(1); } // 測遮值（#122）
    if (process.env.FAKE_GEMINI_FAIL === 'auth') { process.stderr.write('Please set an Auth method in your settings.json or specify GEMINI_API_KEY\n'); process.exit(41); }
    const id = randomUUID(), full = input ? `${input}\n\n${p}` : p;
    E({ type: 'init', session_id: id, model });
    E({ type: 'message', role: 'user', content: full });
    let f = null;
    if (chats) {
      fs.mkdirSync(chats, { recursive: true });
      const d = new Date(), q = (n) => String(n).padStart(2, '0');
      f = path.join(chats, `session-${d.getUTCFullYear()}-${q(d.getUTCMonth() + 1)}-${q(d.getUTCDate())}T${q(d.getUTCHours())}-${q(d.getUTCMinutes())}-${id.slice(0, 8)}.jsonl`);
      fs.writeFileSync(f, J({ sessionId: id, projectHash: 'fake-project-hash', startTime: d.toISOString(), lastUpdated: d.toISOString(), kind: 'main' })
        + J({ id: randomUUID(), timestamp: d.toISOString(), type: 'user', content: [{ text: full }] }));
    }
    if (process.env.FAKE_GEMINI_HANG) {
      const kid = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
      if (pidFile) fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, child: kid.pid }));
      setInterval(() => {}, 1 << 30);
      return;
    }
    if (pidFile) fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid }));
    let tools = []; try { tools = JSON.parse(process.env.FAKE_GEMINI_TOOLS || '[]'); } catch { /* */ }
    tools.forEach((t, i) => { E({ type: 'tool_use', tool_name: t.name, tool_id: `t${i}`, parameters: t.parameters || {} }); E({ type: 'tool_result', tool_id: `t${i}`, status: 'success', output: '' }); });
    if (process.env.FAKE_GEMINI_FAIL === 'result') {
      E({ type: 'result', status: 'error', error: { type: 'api', message: process.env.FAKE_GEMINI_FAIL_MSG || 'quota exceeded' }, stats: {} });
      if (fmt === 'json') process.stdout.write(J({ session_id: id, error: { type: 'api', message: process.env.FAKE_GEMINI_FAIL_MSG || 'quota exceeded' } }));
      process.exit(1);
    }
    let reply = process.env.FAKE_GEMINI_REPLY ?? `echo: ${input.slice(0, 40)}`;
    const rf = process.env.FAKE_GEMINI_REPLIES;
    if (rf) {
      const list = JSON.parse(fs.readFileSync(rf, 'utf8'));
      let n = 0; try { n = Number(fs.readFileSync(rf + '.n', 'utf8')) || 0; } catch { /* 第一次 */ }
      fs.writeFileSync(rf + '.n', String(n + 1));
      reply = list[Math.min(n, list.length - 1)];
    }
    if (f) fs.appendFileSync(f, J({ id: randomUUID(), timestamp: new Date().toISOString(), type: 'gemini', content: reply, model, tokens: { input: 100, output: 10, cached: 0, thoughts: 0, tool: 0, total: 110 } }));
    const half = Math.ceil(reply.length / 2);
    for (const part of [reply.slice(0, half), reply.slice(half)]) if (part) E({ type: 'message', role: 'assistant', content: part, delta: true });
    const stats = { total_tokens: 110, input_tokens: 100, output_tokens: 10, duration_ms: 5, tool_calls: tools.length };
    E({ type: 'result', status: 'success', stats });
    if (fmt === 'json') process.stdout.write(J({ session_id: id, response: reply, stats: {} }));
    if (fmt === 'text') process.stdout.write(reply + '\n');
    process.stdout.write('', () => process.exit(0)); // macOS 的 pipe 輸出是非同步的：寫完再結束，長 prompt 的回應才不會被截斷
  };
  if (process.stdin.isTTY) return go('');
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { input += d; });
  process.stdin.on('end', () => go(input));
}

let sessionId = flag('--session-id') || resumeId || randomUUID();
let file = null, resumed = false;
if (resumeId) {
  file = findSession(resumeId);
  if (!file) { process.stdout.write(`Error resuming session: Invalid session identifier "${resumeId}".\r\n`); setTimeout(() => process.exit(1), 50); }
  else resumed = true;
}
const p2 = (n) => String(n).padStart(2, '0');
function createFile() {
  if (!chats) return;
  fs.mkdirSync(chats, { recursive: true });
  const d = new Date();
  const stamp = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}-${p2(d.getUTCMinutes())}`;
  file = path.join(chats, `session-${stamp}-${sessionId.slice(0, 8)}.jsonl`);
  fs.writeFileSync(file, J({ sessionId, projectHash: 'fake-project-hash', startTime: d.toISOString(), lastUpdated: d.toISOString(), kind: 'main' }));
  process.stdout.write(`SESSION ${sessionId}\r\n`);
}
function say(text) {
  if (!file) createFile();
  if (!file) return;
  const ts = () => new Date().toISOString();
  if (process.env.FAKE_GEMINI_API_ERROR) { fs.appendFileSync(file, J({ id: randomUUID(), timestamp: ts(), type: 'error', content: '[API Error: 429 Too Many Requests]' })); return; }
  fs.appendFileSync(file, J({ id: randomUUID(), timestamp: ts(), type: 'user', content: [{ text }] })
    + J({ id: randomUUID(), timestamp: ts(), type: 'gemini', content: `echo: ${text}`, model, tokens: { input: 1200, output: 34, cached: 0, thoughts: 0, tool: 0, total: 1234 } }));
}
// session 結束：不是 resume 的、沒有可接續內容 → gemini 自己刪檔（Q10）
function endSession() {
  if (file && !resumed && fs.existsSync(file) && !resumable(file)) { try { fs.unlinkSync(file); process.stdout.write(`DELETED ${sessionId}\r\n`); } catch { /* */ } }
}
const quit = (code = 0) => { endSession(); process.exit(code); };

if (!resumeId || resumed) {
  if (prompt) say(prompt);
}
const log = process.stdin.isTTY ? process.env.FAKE_GEMINI_LOG : null;
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdout.write(`FAKE-GEMINI pid=${process.pid} args=${argv.join(' ')} home=${home ? 'set' : 'unset'}\r\n`);
let cur = '';
process.stdin.on('data', (d) => {
  const s = d.toString('utf8');
  if (log) fs.appendFileSync(log, JSON.stringify({ d: s }) + '\n');
  process.stdout.write(s);
  const x = s.replace(/\x1b\[20[01]~/g, '');
  for (let i = 0; i < x.length; i++) {
    const ch = x[i];
    if (ch === '\x03' || ch === '\x04') quit(0);
    if (ch === '\x1b' && x[i + 1] === '\r') { cur += '\n'; i++; continue; } // Alt+Enter：換行
    if (ch === '\n') { cur += '\n'; continue; }                          // Ctrl+J：換行
    if (ch === '\r') {
      const l = cur.trim(); cur = '';
      if (/^\/(quit|exit)$/.test(l)) { process.stdout.write('\r\nbye\r\n'); quit(0); }
      if (l === '/clear') { endSession(); sessionId = randomUUID(); file = null; resumed = false; process.stdout.write('\r\nCLEARED\r\n'); continue; }
      if (l) say(l);
    } else if (ch >= ' ') cur += ch;
  }
});
process.stdin.on('end', () => quit(0));
setInterval(() => {}, 1 << 30);
process.on('SIGHUP', () => quit(0));
process.on('SIGTERM', () => quit(0));

#!/usr/bin/env node
// 假的 codex CLI（T-002 #81；測試與 Electron 自檢用：CC_CODEX_BIN=<絕對路徑>/v2/test/fake-codex.cjs＋拋棄式 CODEX_HOME）。
// 不連網、不讀寫 CODEX_HOME 以外的任何地方。
// --version：印 `codex-cli <FAKE_CODEX_VERSION 或 0.170.0>`；FAKE_CODEX_VERSION_FAIL=1 時結束碼 1、不印版本。
// 互動模式（其他參數）：啟動時印一次自己的 pid、參數與 CODEX_HOME，之後把輸入原樣回顯；
// 收到一整行 `/quit`（或 `/exit`）、Ctrl+C、Ctrl+D 就結束（結束碼 0）。
// FAKE_CODEX_LOG=<檔案>：PTY 收到的位元組逐塊記成 JSON lines {"d":…}（raw mode，比對送進 PTY 的內容用）。
// 有 CODEX_HOME 時在裡面寫 fake-codex-touched（記下 argv），測試用它證明讀寫都在拋棄式 CODEX_HOME 裡。
// rollout（#83，模擬 codex 0.170：第一句送出後才建立）：CODEX_HOME/sessions/YYYY/MM/DD/rollout-<本地時間>-<uuid>.jsonl。
//   新對話：第一次在非空的一行按 Enter（\r）才建立；帶 positional 提示（prefill）時啟動就建立（codex 會自己送出那句）。
//   resume <id> [提示]：找到同 id 的 rollout 接著寫，不開新檔。之後每一句 append user_message／agent_message／task_complete／token_count。
//   FAKE_CODEX_CWD＝session_meta 記的 cwd（預設 process.cwd()）、FAKE_CODEX_ORIGINATOR（預設 codex_cli_rs）、
//   FAKE_CODEX_NO_ROLLOUT=1＝永遠不寫（測逾時）、FAKE_CODEX_ROLLOUT_DELAY_MS＝送出後隔多久才建立檔案。建立後印一行 `ROLLOUT <id>`。
// /clear（可帶名稱）、/new（#84，模擬 0.170）：開新 thread——不寫進目前的 rollout、印 `CLEARED`，下一句送出才建立新的 rollout。
//   bracketed paste 標記（工作台的 inject 對 codex 單行也包）不算進這一行。
// exec（#118，背景工作 runner；模擬官方文件的 codex exec，旗標與事件形狀待 Q11 實測）：`exec [旗標] -` 從 stdin 讀 prompt。
//   --json＝JSONL 事件（thread.started、turn.started、item.started／item.completed、turn.completed／turn.failed、error），
//   最後一則 item.completed 的 agent_message.text 是回答；沒有 --json 時只印回答。--output-schema <檔>＝讀那個檔（不存在＝報錯），
//   回答是依 schema 產生的 JSON；沒有 --skip-git-repo-check 而 cwd 不在 git repo 裡＝報錯（同真的 codex）；
//   沒有 --ephemeral 時在 CODEX_HOME/sessions 寫一份 rollout（source:'exec'），有就不寫。
//   FAKE_CODEX_EXEC_LOG=<檔案>：每次 exec 記一行 {argv, stdin, cwd, schemaPath, schema, pid}。
//   FAKE_CODEX_REPLY_FILE＝回答改用這個檔的內容。FAKE_CODEX_STRICT=1＝schema 不是嚴格形式（每個 object 都要 additionalProperties:false、
//   required 列出全部 properties）就像 API 一樣回錯。FAKE_CODEX_EXEC_MODE：ok（預設）｜auth（未登入：error＋turn.failed、結束碼 1）｜
//   noreply（沒有 agent_message、stderr 有訊息、結束碼 1）｜hang（先回報一個指令 item，叫出一個孫行程後永遠不結束；
//   孫行程的 pid 寫進 FAKE_CODEX_EXEC_PIDS，測試用它證明整組被終止）。
//   FAKE_CODEX_EXEC_MODE=echo：把收到的 OPENAI_API_KEY／CODEX_API_KEY 印進 stderr、結束碼 1（測遮值，#122）。
// 帳號（#122；模擬 codex login 系列，輸出與結束碼待 Q13a 實測——這裡照 codex-rs 原始碼印在 stderr）：狀態存在 CODEX_HOME/fake-login
//   （chatgpt｜apikey；沒有檔＝未登入）。FAKE_CODEX_LOGIN 有設時蓋過狀態檔：chatgpt｜apikey｜none｜garbage（認不出來的輸出、結束碼 0）｜
//   hang（叫出一個孫行程後永遠不結束；pid 寫進 FAKE_CODEX_LOGIN_PIDS）。
//   `login status`：Logged in using ChatGPT（0）／Logged in using an API key - sk-…abcd（0）／Not logged in（1）。
//   `login`（外部終端裡跑的那個）：寫 chatgpt 進狀態檔、印 Successfully logged in。`logout`：刪狀態檔、印 Successfully logged out（0）。
// `debug models`（#130；模擬 codex 0.171 的模型目錄 JSON）：FAKE_CODEX_MODELS 有設時——JSON 字串＝原樣印出（結束碼 0）｜fail（stderr、結束碼 1）｜
//   garbage（印非 JSON、結束碼 0）｜hang（永遠不結束）；沒設＝印一份兩個模型的目錄。
// FAKE_CODEX_AUTH_LOG=<檔案>：每次執行（--version 以外）append 一行 {argv, env:{OPENAI_API_KEY?, CODEX_API_KEY?}}（R17 的斷言用）。
const fs = require('node:fs');
const path = require('node:path');
const argv = process.argv.slice(2);
if (argv[0] === '--version' || argv[0] === '-V') {
  if (process.env.FAKE_CODEX_VERSION_FAIL) process.exit(1);
  process.stdout.write(`codex-cli ${process.env.FAKE_CODEX_VERSION || '0.170.0'}\n`);
  process.exit(0);
}
const home = process.env.CODEX_HOME;
if (home) { try { fs.appendFileSync(path.join(home, 'fake-codex-touched'), JSON.stringify({ argv, pid: process.pid }) + '\n'); } catch { /* CODEX_HOME 不存在：真的 codex 會拒絕啟動，這裡只是不記 */ } }
const { randomUUID } = require('node:crypto');
authLog();
if (argv[0] === 'login' || argv[0] === 'logout') { runLogin(); return; } // eslint-disable-line no-unreachable -- 同 exec：不進互動模式
if (argv[0] === 'debug' && argv[1] === 'models') { runDebugModels(); return; } // eslint-disable-line no-unreachable -- 同 exec
if (argv[0] === 'exec') { runExec(); return; } // eslint-disable-line no-unreachable -- CommonJS 允許頂層 return：exec 模式不進互動模式
const VALUE_FLAGS = new Set(['-m', '--model', '-c', '--config', '-s', '--sandbox', '-a', '--ask-for-approval', '-p', '--profile', '-i', '--image']);
const resumeId = argv[0] === 'resume' ? argv[1] : null;
const positional = (() => { const a = resumeId ? argv.slice(2) : argv; const out = []; for (let i = 0; i < a.length; i++) { if (VALUE_FLAGS.has(a[i])) i++; else if (!a[i].startsWith('-')) out.push(a[i]); } return out; })();
const modelArg = (() => { const i = argv.indexOf('-m'); return i >= 0 ? argv[i + 1] : 'gpt-fake'; })();
const sessionsDir = home ? path.join(home, 'sessions') : null;
let rollout = null; // 目前寫的檔
function findRollout(id) {
  const walk = (d, depth) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return null; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory() && depth < 3) { const r = walk(p, depth + 1); if (r) return r; } else if (e.isFile() && e.name.endsWith(`-${id}.jsonl`)) return p; } return null; };
  return sessionsDir ? walk(sessionsDir, 0) : null;
}
const p2 = (n) => String(n).padStart(2, '0');
const line = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n';
function createRollout() {
  if (!sessionsDir || process.env.FAKE_CODEX_NO_ROLLOUT) return;
  const d = new Date(), id = randomUUID();
  const dir = path.join(sessionsDir, String(d.getFullYear()), p2(d.getMonth() + 1), p2(d.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  rollout = path.join(dir, `rollout-${stamp}-${id}.jsonl`);
  const cwd = process.env.FAKE_CODEX_CWD || process.cwd();
  fs.writeFileSync(rollout, line('session_meta', { id, timestamp: d.toISOString(), cwd, originator: process.env.FAKE_CODEX_ORIGINATOR || 'codex_cli_rs', cli_version: process.env.FAKE_CODEX_VERSION || '0.170.0', source: 'cli', model_provider: 'openai' })
    + line('turn_context', { cwd, model: modelArg, effort: 'medium' })
    + line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>` }] }));
  process.stdout.write(`ROLLOUT ${id}\r\n`);
}
function append(text) {
  if (!rollout) createRollout();
  if (!rollout) return;
  fs.appendFileSync(rollout, line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
    + line('event_msg', { type: 'user_message', message: text, images: [] })
    + line('event_msg', { type: 'agent_message', message: `echo: ${text}` })
    + line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `echo: ${text}` }] })
    + line('event_msg', { type: 'task_complete', last_agent_message: `echo: ${text}` })
    + line('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 1200, cached_input_tokens: 0, output_tokens: 34, reasoning_output_tokens: 0, total_tokens: 1234 }, model_context_window: 272000 }, rate_limits: null }));
}
// 送出一句：還沒有檔而且設了延遲時，排隊等延遲到了再一起寫
let queue = null;
function say(text) {
  const delay = Number(process.env.FAKE_CODEX_ROLLOUT_DELAY_MS || 0);
  if (rollout || !(delay > 0)) return append(text);
  if (queue) return queue.push(text);
  queue = [text];
  setTimeout(() => { const q = queue; queue = null; for (const x of q) append(x); }, delay);
}
if (resumeId) rollout = findRollout(resumeId);
if (positional[0]) say(positional[0]);
const log = process.stdin.isTTY ? process.env.FAKE_CODEX_LOG : null;
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdout.write(`FAKE-CODEX pid=${process.pid} args=${argv.join(' ')} home=${home ? 'set' : 'unset'}\r\n`);
let cur = '';
process.stdin.on('data', (d) => {
  const s = d.toString('utf8');
  if (log) fs.appendFileSync(log, JSON.stringify({ d: s }) + '\n');
  process.stdout.write(s);
  for (const ch of s.replace(/\x1b\[20[01]~/g, '')) {
    if (ch === '\x03' || ch === '\x04') process.exit(0);
    if (ch === '\r' || ch === '\n') {
      const l = cur.trim(); cur = '';
      if (/^\/(quit|exit)$/.test(l)) { process.stdout.write('\r\nbye\r\n'); process.exit(0); }
      if (ch === '\r' && /^\/clear(\s|$)|^\/new$/.test(l)) { rollout = null; process.stdout.write('\r\nCLEARED\r\n'); continue; }
      if (ch === '\r' && l) say(l);
    } else if (ch >= ' ') cur += ch;
  }
});
process.stdin.on('end', () => process.exit(0));
setInterval(() => {}, 1 << 30);
process.on('SIGHUP', () => process.exit(0));

function authLog() {
  const f = process.env.FAKE_CODEX_AUTH_LOG; if (!f) return;
  const env = {}; for (const k of ['OPENAI_API_KEY', 'CODEX_API_KEY']) if (k in process.env) env[k] = process.env[k];
  fs.appendFileSync(f, JSON.stringify({ argv, env }) + '\n');
}
// ── 帳號（#122）──────────────────────────────────────────────────────────────
function runDebugModels() {
  const m = process.env.FAKE_CODEX_MODELS;
  if (m === 'fail') { process.stderr.write('error: unknown subcommand\n'); process.exit(1); }
  if (m === 'garbage') { process.stdout.write('not json\n'); process.exit(0); }
  if (m === 'hang') { setInterval(() => {}, 1000); return; }
  const lvl = (...e) => e.map((effort) => ({ effort, description: effort }));
  const def = { models: [
    { slug: 'gpt-fake-2', display_name: 'GPT-Fake-2', description: 'fake second', visibility: 'list', priority: 2, supported_reasoning_levels: lvl('low', 'medium', 'high') },
    { slug: 'gpt-fake-1', display_name: 'GPT-Fake-1', description: 'fake first', visibility: 'list', priority: 1, supported_reasoning_levels: lvl('low', 'high', 'xhigh') },
    { slug: 'gpt-fake-hidden', display_name: 'Hidden', visibility: 'hide', priority: 0 },
  ] };
  process.stdout.write((m || JSON.stringify(def)) + '\n'); process.exit(0);
}
function runLogin() {
  const state = home ? path.join(home, 'fake-login') : null;
  const read = () => { try { return fs.readFileSync(state, 'utf8').trim(); } catch { return ''; } };
  const say = (msg, code) => { process.stderr.write(msg + '\n'); process.exit(code); };
  if (argv[0] === 'logout') { if (state) try { fs.rmSync(state, { force: true }); } catch { /* */ } return say('Successfully logged out', 0); }
  if (argv[1] !== 'status') { if (state) fs.writeFileSync(state, 'chatgpt'); return say('Successfully logged in', 0); }
  const mode = process.env.FAKE_CODEX_LOGIN || read() || 'none';
  if (mode === 'hang') {
    const g = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
    if (process.env.FAKE_CODEX_LOGIN_PIDS) fs.writeFileSync(process.env.FAKE_CODEX_LOGIN_PIDS, JSON.stringify([process.pid, g.pid]));
    setInterval(() => {}, 1 << 30);
    return;
  }
  if (mode === 'chatgpt') return say('Logged in using ChatGPT', 0);
  if (mode === 'apikey') return say('Logged in using an API key - sk-proj-***abcd', 0);
  if (mode === 'garbage') return say('something new from a future codex', 0);
  say('Not logged in', 1);
}

// ── exec 模式（#118）────────────────────────────────────────────────────────
function runExec() {
  const a = argv.slice(1), flags = new Set(), vals = {}, cfg = [];
  const TAKES = new Set(['-m', '--model', '-c', '--config', '-s', '--sandbox', '--output-schema', '-o', '--output-last-message', '-C', '--cd', '-p', '--profile', '-i', '--image', '--color']);
  const pos = [];
  for (let i = 0; i < a.length; i++) {
    if (TAKES.has(a[i])) { const v = a[++i]; if (a[i - 1] === '-c' || a[i - 1] === '--config') cfg.push(v); else vals[a[i - 1]] = v; }
    else if (a[i] !== '-' && a[i].startsWith('-')) flags.add(a[i]);
    else pos.push(a[i]);
  }
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const json = flags.has('--json');
  const die = (msg, code = 1) => { if (json) { out({ type: 'error', message: msg }); out({ type: 'turn.failed', error: { message: msg } }); } process.stderr.write(msg + '\n'); process.exit(code); };
  let stdin = '';
  const readAll = (cb) => { if (pos[0] && pos[0] !== '-') return cb(); process.stdin.setEncoding('utf8'); process.stdin.on('data', (d) => { stdin += d; }); process.stdin.on('end', cb); };
  readAll(() => {
    const schemaPath = vals['--output-schema'] || null;
    let schema = null;
    if (schemaPath) { try { schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')); } catch (e) { die(`Failed to read output schema file ${schemaPath}: ${e.code || e.message}`); } }
    if (process.env.FAKE_CODEX_EXEC_LOG) fs.appendFileSync(process.env.FAKE_CODEX_EXEC_LOG, JSON.stringify({ argv, stdin, cwd: process.cwd(), schemaPath, schema, cfg, pid: process.pid }) + '\n');
    if (!flags.has('--skip-git-repo-check')) {
      let d = process.cwd(), inRepo = false;
      for (;;) { if (fs.existsSync(path.join(d, '.git'))) { inRepo = true; break; } const up = path.dirname(d); if (up === d) break; d = up; }
      if (!inRepo) { process.stderr.write('Not inside a trusted directory and --skip-git-repo-check was not specified.\n'); process.exit(1); }
    }
    const mode = process.env.FAKE_CODEX_EXEC_MODE || 'ok';
    const threadId = randomUUID();
    if (json) { out({ type: 'thread.started', thread_id: threadId }); out({ type: 'turn.started' }); }
    if (mode === 'auth') die('unexpected status 401 Unauthorized: Missing bearer or basic authentication in header');
    if (mode === 'echo') die('invalid api key: ' + (process.env.OPENAI_API_KEY || '') + ' / ' + (process.env.CODEX_API_KEY || ''));
    if (schema && process.env.FAKE_CODEX_STRICT) { const bad = notStrict(schema, '$'); if (bad) die(`Invalid schema for response_format 'codex_output_schema': ${bad}`); }
    if (json) {
      out({ type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: '**Reading the request**' } });
      out({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: "bash -lc 'cat README.md'", aggregated_output: '', exit_code: null, status: 'in_progress' } });
    }
    if (mode === 'hang') {
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
      if (process.env.FAKE_CODEX_EXEC_PIDS) fs.writeFileSync(process.env.FAKE_CODEX_EXEC_PIDS, JSON.stringify([process.pid, g.pid]));
      setInterval(() => {}, 1 << 30);
      return;
    }
    if (json) out({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: "bash -lc 'cat README.md'", aggregated_output: 'hi\n', exit_code: 0, status: 'completed' } });
    if (mode === 'noreply') { process.stderr.write('stream disconnected before completion\n'); process.exit(1); }
    const reply = process.env.FAKE_CODEX_REPLY_FILE ? fs.readFileSync(process.env.FAKE_CODEX_REPLY_FILE, 'utf8') : schema ? JSON.stringify(sample(schema)) : `fake codex: ${stdin.trim().split('\n').pop().slice(0, 40)}`;
    if (!flags.has('--ephemeral') && home) writeExecRollout(threadId, stdin, reply);
    if (json) { out({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: reply } }); out({ type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 0, output_tokens: 34, reasoning_output_tokens: 0 } }); }
    else process.stdout.write(reply + '\n');
    process.stdout.write('', () => process.exit(0)); // 輸出到 pipe 是非同步的：寫完再結束，長回答才不會被截斷
  });
}
// 依 schema 產生一個合格的值（enum 取第一個、陣列給 minItems 個、物件給全部 properties）
function sample(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.anyOf) return sample(s.anyOf.find((x) => x && x.type !== 'null') || s.anyOf[0]);
  if (Array.isArray(s.enum)) return s.enum[0];
  const t = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
  if (t === 'object') return Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, sample(v)]));
  if (t === 'array') return Array.from({ length: s.minItems || 0 }, () => sample(s.items));
  if (t === 'boolean') return true;
  if (t === 'number' || t === 'integer') return 1;
  if (t === 'string') return '假的';
  return null;
}
// 嚴格形式的要求（OpenAI structured outputs 的 strict；真的 codex 是否如此待 Q11d）：回第一個不合的位置，合格回 null
function notStrict(s, at) {
  if (!s || typeof s !== 'object') return null;
  if (s.type === 'object') {
    if (s.additionalProperties !== false) return `${at}: additionalProperties must be false`;
    const keys = Object.keys(s.properties || {}), req = new Set(s.required || []);
    const miss = keys.find((k) => !req.has(k));
    if (miss) return `${at}: required must include every property (missing '${miss}')`;
    for (const k of keys) { const r = notStrict(s.properties[k], `${at}.${k}`); if (r) return r; }
  }
  if (s.items) return notStrict(s.items, `${at}[]`);
  if (Array.isArray(s.anyOf)) for (const x of s.anyOf) { const r = notStrict(x, at); if (r) return r; }
  return null;
}
function writeExecRollout(id, prompt, reply) {
  // exec 在頂層 return 之前就分流：互動模式的 p2／line（const）還沒初始化，這裡自己定義
  const p2 = (n) => String(n).padStart(2, '0');
  const line = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n';
  const d = new Date();
  const dir = path.join(home, 'sessions', String(d.getFullYear()), p2(d.getMonth() + 1), p2(d.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  fs.writeFileSync(path.join(dir, `rollout-${stamp}-${id}.jsonl`), line('session_meta', { id, timestamp: d.toISOString(), cwd: process.cwd(), originator: 'codex_exec', cli_version: process.env.FAKE_CODEX_VERSION || '0.170.0', source: 'exec', model_provider: 'openai' })
    + line('event_msg', { type: 'user_message', message: prompt, images: [] })
    + line('event_msg', { type: 'agent_message', message: reply }));
}

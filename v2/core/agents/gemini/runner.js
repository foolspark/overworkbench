// gemini 的背景工作 runner（spec T-002 R14、D21、D22、D24、D25；Q12 待實測）：非互動跑一次 `gemini -p`。
// 工作台其他程式不直接 import 這裡，一律經 core/bgjobs.js 的 runBackground（它挑 runner、換好模型、套 BG_JOBS 的宣告）。
//   argv：-p <固定一句> --output-format stream-json --approval-mode plan [-m <model>]
//   stdin：[系統規則區塊（D25）]＋prompt＋[JSON Schema 與輸出要求（D22）]；gemini 把 -p 接在 stdin 後面（官方 headless 文件）
// - 一律 stream-json：init 事件帶 session id（開頭就拿到，chat 檔還沒寫完就能記進 bg-sessions.json，D24）、tool_use 當進度、result 收尾。
//   事件形狀依官方文件、沒在真 gemini 上驗過（Q12b）：解析集中在 readEvent 一處。
// - --approval-mode plan＝唯讀（Q12d 待實測）：所有工作都帶（含 tools:'web'——google_web_search 在 plan 下能不能用是 Q12f），
//   不給任何會寫檔或執行指令的模式；claudeArgs、effort 不看（沒有對應旗標）。
// - schema:'prompt'：回應經 extractJson＋只驗第一層，不合格重試一次（附原因）；兩次都不合格 → 「Gemini CLI 的回應不是預期的 JSON：…」。
// - 找指令：#81 的偵測結果（launchable：CC_GEMINI_BIN > settings.agents.gemini.bin > PATH，版本 ≥ 0.68）；偵測不過直接報錯、不退回別的 runner（D22）。
// 子行程走 agents/runchild.js 的 runChild（spawnTracked：取消、逾時整組終止，App 結束時一併收掉）。env：runBackground 依登入方式給（T-002 R17；沒給＝原樣繼承）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abortedError } from '../../cliquery.js';
import { runChild, isNodeScript } from '../runchild.js';
import { ensureShellPath } from '../../shellpath.js';
import { settings as settingsStore } from '../../settings.js';
import { bgSessions } from '../../bgsessions.js';
import { launchable } from '../launchable.js';
import { CMD_META } from '../detect.js';
import { withSystem, withSchema, parseAgainst } from '../schema-prompt.js';

const LABEL = 'Gemini CLI';
/** 能力（D21、R14）：沒有結構化輸出與附加系統提示的旗標 → 都嵌進 prompt；整理 commit（repo-write）、萃取知識（claude-session）不支援（D27）。 */
export const SUPPORTS = Object.freeze({ text: true, web: true, repoWrite: false, claudeSession: false, readonly: true, stream: true, effort: false, schema: 'prompt', system: 'prompt' });
/** -p 的固定指示（純 ASCII、沒有 cmd 特殊字元：Windows 的 .cmd 要經 cmd.exe 轉交） */
export const PROMPT_FLAG = 'Follow the instructions in the input above and reply.';

/** 這次的 argv（純函式，測試直接比對）。model 只有有值才帶（bgjobs.modelFor 已把 'default' 換成不帶） */
export function argsFor({ model } = {}) {
  return ['-p', PROMPT_FLAG, '--output-format', 'stream-json', '--approval-mode', 'plan', ...(model ? ['-m', model] : [])];
}

/**
 * 跑一次背景工作。有 schema 時最多跑兩次（第二次附上第一次不合格的原因），兩次共用同一份逾時。
 * @param {{ prompt: string, system?: string, cwd?: string, model?: string, schema?: object, tools?: string, stream?: boolean,
 *   onEvent?: (e: { kind: 'tool'|'text', text: string }) => void, signal?: AbortSignal, timeoutMs?: number }} o
 * @returns {Promise<{ text: string, data?: object, cost: null, turns: number, ms: number, sessionId: string|null }>}
 */
export async function run(o) {
  const { signal, schema } = o;
  const timeoutMs = o.timeoutMs || 300000, deadline = Date.now() + timeoutMs;
  const cwd = o.cwd || os.tmpdir();
  const command = await commandFor(o.model);
  if (signal?.aborted) throw abortedError();
  if (!fs.existsSync(cwd)) throw new Error(`${LABEL} 無法啟動：工作目錄不存在（${cwd}）`);
  const base = withSystem(o.prompt, o.system);
  const t0 = Date.now();
  let reason = '', r = null;
  for (let attempt = 0; attempt < (schema ? 2 : 1); attempt++) {
    if (attempt && signal?.aborted) throw abortedError();
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`逾時（${Math.round(timeoutMs / 60000)} 分鐘）`);
    r = await once(command, argsFor(o), { cwd, signal, timeoutMs: left, totalMs: timeoutMs, onEvent: o.onEvent, env: o.env, stdin: schema ? withSchema(base, schema, reason) : base });
    if (!schema) return { text: r.text, cost: null, turns: 0, ms: Date.now() - t0, sessionId: r.sessionId };
    const got = parseAgainst(schema, r.text);
    if (got.data) return { text: r.text, data: got.data, cost: null, turns: 0, ms: Date.now() - t0, sessionId: r.sessionId };
    reason = got.reason;
    o.onEvent?.({ kind: 'text', text: attempt ? `回應仍不合格：${reason}` : `回應不合格（${reason}），重試一次` });
  }
  throw new Error(`${LABEL} 的回應不是預期的 JSON：${reason}${r.text.trim() ? `（${r.text.trim().slice(0, 200)}）` : ''}`);
}

// 偵測到的指令 → [執行檔, ...前置參數]。.js／.cjs／.mjs（假 gemini、直接指到 npm 套件的入口）用目前的 node 跑；
// Windows 的 npm shim（.cmd／.bat）經 cmd.exe 轉交（argv 含 cmd 特殊字元就不跑，同 agents/detect.js 的規則）
async function commandFor(model) {
  await ensureShellPath(); // gemini 是 `#!/usr/bin/env node` 腳本：GUI 啟動時 node 也要在 PATH 上
  let r;
  try { r = await launchable('gemini', await settingsStore.get()); } catch (e) { throw new Error(`${LABEL} 無法啟動：${e?.message || e}`); }
  if (!r.bin) throw new Error(`${LABEL} 無法啟動：${r.unavailable || '找不到 gemini 指令'}`);
  if (isNodeScript(r.bin)) return [process.execPath, r.bin];
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(r.bin)) {
    if ([r.bin, model || ''].some((s) => CMD_META.test(s) || /[\r\n]/.test(s))) throw new Error(`${LABEL} 無法啟動：指令路徑或模型名稱含 cmd 特殊字元，不執行`);
    return [process.env.ComSpec || 'cmd.exe', '/d', '/c', r.bin];
  }
  return [r.bin];
}

// stream-json 的一行 → 這個 runner 關心的事件（欄位名依官方 headless 文件，Q12b 待實測；不認得的回 null）
export function readEvent(j) {
  if (!j || typeof j !== 'object') return null;
  switch (j.type) {
    case 'init': return typeof j.session_id === 'string' ? { kind: 'session', id: j.session_id } : null;
    case 'message': return j.role === 'assistant' && typeof j.content === 'string' ? { kind: 'text', text: j.content, delta: j.delta === true } : null;
    case 'tool_use': return { kind: 'tool', name: String(j.tool_name || ''), input: j.parameters && typeof j.parameters === 'object' ? j.parameters : {} };
    case 'error': return j.severity === 'warning' ? null : { kind: 'error', text: String(j.message || 'gemini 回報錯誤') };
    case 'result': return { kind: 'result', ok: j.status !== 'error', error: j.error ? String(j.error.message || j.error.type || 'gemini 回報錯誤') : '', response: typeof j.response === 'string' ? j.response : null };
    default: return null;
  }
}

// gemini 的工具呼叫 → 一行進度（AC10.9：「讀 …／執行 …」）
export function describeTool(name, input = {}, cwd = '') {
  const rel = (p) => { const s = String(p || ''); try { const r = cwd ? path.relative(cwd, s) : s; return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : s; } catch { return s; } };
  const f = input.file_path || input.absolute_path || input.path || input.dir_path || '';
  switch (name) {
    case 'read_file': return `讀 ${rel(f)}`;
    case 'read_many_files': return `讀 ${(Array.isArray(input.paths) ? input.paths : [input.paths]).filter(Boolean).join('、')}`;
    case 'list_directory': return `列出 ${rel(f) || '.'}`;
    case 'glob': return `找檔 ${input.pattern || ''}`;
    case 'search_file_content': case 'grep_search': case 'grep': return `搜尋 ${input.pattern || ''}`;
    case 'google_web_search': return `搜尋網路 ${input.query || ''}`;
    case 'web_fetch': return '讀取網頁';
    case 'run_shell_command': return `執行 ${input.command || ''}`;
    default: return name || '工具';
  }
}

const authLike = (s) => /auth|log ?in|credential|GEMINI_API_KEY|API key/i.test(s);
const failText = (msg) => (authLike(msg) ? `${LABEL} 尚未登入：到「設定 → Agent」登入（${msg}）` : `${LABEL} 執行失敗：${msg}`);

// 跑一次 gemini -p：回 { text, sessionId }。session id 一拿到就記進 bg-sessions（D24：這次 spawn 留下的 chat 檔不進清單；
// 取消、逾時、失敗、重試的那幾次也要記）
function once([cmd, ...pre], args, { cwd, signal, timeoutMs, totalMs, onEvent, stdin, env }) {
  let text = '', response = null, sessionId = null, failure = '', ended = false;
  const handleLine = (line) => {
    let j; try { j = JSON.parse(line); } catch { return; }
    const ev = readEvent(j);
    if (!ev) return;
    if (ev.kind === 'session') { sessionId = ev.id; bgSessions.add('gemini', ev.id); }
    else if (ev.kind === 'text') { text += ev.text; }
    else if (ev.kind === 'tool') onEvent?.({ kind: 'tool', text: describeTool(ev.name, ev.input, cwd) });
    else if (ev.kind === 'error') failure = failure || ev.text;
    else if (ev.kind === 'result') { ended = true; failure = ev.ok ? '' : ev.error || failure || 'gemini 回報錯誤'; if (ev.response != null) response = ev.response; } // 成功的 result 為準：中途的 error 事件不算失敗
  };
  return runChild({
    cmd, args: [...pre, ...args], cwd, stdin, signal, timeoutMs, onLine: handleLine,
    spawnOpts: env ? { env } : undefined, // 登入方式的注入（T-002 R17，只由 runBackground 給）；沒給＝原樣繼承
    timeoutError: () => new Error(`逾時（${Math.round(totalMs / 60000)} 分鐘）`),
    onSpawnThrow: (e) => new Error(`${LABEL} 無法啟動：${e?.message || e}`),
    onSpawnError: (e) => new Error(`${LABEL} 無法啟動：${e?.code === 'ENOENT' ? '找不到 gemini 指令' : e?.message || e}`),
    onClose: (code, _out, err) => {
      const stderr = err.trim().slice(0, 300);
      if (failure) throw new Error(failText(failure));
      if (!ended && code !== 0) throw new Error(failText(`結束碼 ${code}${stderr ? '：' + stderr : ''}`));
      const out = response ?? text;
      if (!ended && !out.trim()) throw new Error(`${LABEL} 沒有回傳結果${stderr ? '：' + stderr : ''}`);
      if (text.trim() && onEvent) onEvent({ kind: 'text', text: text.trim().slice(0, 160) });
      return { text: out, sessionId };
    },
  });
}

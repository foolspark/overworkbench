// claude 的背景工作 runner（spec T-002 R14、D21）：非互動跑一次 `claude -p`，拿回文字或結構化結果。
// 工作台其他程式不直接 import 這裡，一律經 core/bgjobs.js 的 runBackground（它挑 runner、套 BG_JOBS 的宣告）。
// 兩種 argv（逐字沿用改動前的兩支 runClaude，v2/test/bg-runner.snap.json 守著）：
// - 純文字（沒有 schema、沒有 stream）：-p --output-format json …＋[--model]＋claudeArgs（各工作的旗標，BG_JOBS 原樣交來）；
//   指令＝CC_CLAUDE_BIN 或 PATH 上的 claude。
// - 結構化＋即時進度（有 schema 或 stream；spec 與一次問完）：-p --output-format stream-json --verbose … --restricted
//   --tools <空或 Read,Glob,Grep> --append-system-prompt <system> [--json-schema] [--model] [--effort] [--max-turns]；
//   指令＝SP_CLAUDE_BIN（指向 .js／.cjs／.mjs 時用目前的 node 執行，測試用假 claude）或 PATH 上的 claude。
// 子行程走 agents/runchild.js 的 runChild（spawnTracked：取消、逾時整組終止，App 結束時一併收掉）。
import os from 'node:os';
import path from 'node:path';
import { claudeBinReady } from './launch.js';
import { abortedError } from '../../cliquery.js';
import { runChild, isNodeScript } from '../runchild.js';
import { extractJson } from '../schema-prompt.js';

export { extractJson }; // 舊的匯入點（core/spec/flow/claude.js）照舊可用

/** 能力（D21）：claude 做得到 BG_JOBS 的每一種需求。 */
export const SUPPORTS = Object.freeze({ text: true, web: true, repoWrite: true, claudeSession: true, readonly: true, stream: true, effort: true, schema: 'native', system: 'flag' });

/**
 * 跑一次 claude -p。PATH 還在補就先等（claude adapter 的 binReady，#109；等的期間取消了就不 spawn）。
 * @param {{ prompt: string, system?: string, cwd?: string, model?: string, effort?: string, schema?: object,
 *   tools?: 'none'|'readonly'|'web'|'repo-write', stream?: boolean, onEvent?: (e: { kind: 'tool'|'text', text: string }) => void,
 *   signal?: AbortSignal, timeoutMs?: number, claudeArgs?: string[] }} o
 * @returns {Promise<{ text: string, data?: object, cost?: number, tokens?: { in: number, out: number }|null, usage?: { input: number, cacheRead: number, cacheWrite: number, output: number }|null, model?: string|null, toolCalls?: number, turns?: number, ms?: number }>}
 */
export async function run(o) {
  const structured = !!(o.schema || o.stream);
  const command = structured ? await streamCommand() : commandOf(await claudeBinReady());
  if (o.signal?.aborted) throw abortedError();
  return structured ? runStream(command, o) : runText(command, o);
}

// env：登入方式的注入（T-002 R17，只由 core/bgjobs.js 的 runBackground 給；沒給＝原樣繼承 process.env，spawn 選項與改動前相同）
const envOpts = (env) => (env ? { env } : undefined);

// 指向 .js／.cjs／.mjs（SP_CLAUDE_BIN 或 CC_CLAUDE_BIN 的假 claude）一律用目前的 node 跑：Windows 不能直接執行腳本（EFTYPE），同 codex／gemini runner
const commandOf = (bin) => (isNodeScript(bin) ? [process.execPath, bin] : [bin]);
async function streamCommand() {
  return commandOf(await claudeBinReady({ envVar: 'SP_CLAUDE_BIN' }));
}

// 純文字：--output-format json，回 result 字串
// tools 不看：純文字版的工具範圍全在 claudeArgs（D21）；effort 也不帶（改動前就沒有，現在沒有工作需要）
function runText(command, { prompt, model, claudeArgs = [], cwd, timeoutMs = 300000, signal, env }) {
  const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', ...(model ? ['--model', model] : []), ...claudeArgs];
  const [cmd, ...pre] = command;
  return runChild({
    cmd, args: [...pre, ...args], cwd: cwd || os.tmpdir(), stdin: prompt, signal, timeoutMs, timeoutError: () => new Error('逾時'), spawnOpts: envOpts(env),
    onClose: (code, out, err) => {
      let j = null;
      try { j = JSON.parse(out); } catch { for (const l of out.trim().split('\n').reverse()) { try { j = JSON.parse(l); break; } catch { /* */ } } }
      const result = j && typeof j.result === 'string' ? j.result : '';
      if (j && j.is_error) throw new Error(result || 'claude 回報錯誤');
      if (!result.trim()) throw new Error('claude 無輸出' + (code ? ` (code=${code})` : '') + (err ? '：' + err.slice(0, 300) : ''));
      return { text: result };
    },
  });
}

// 結構化＋即時進度：stream-json 逐行回報工具動作，result 的 structured_output（缺席時從文字挖 JSON）當 data
function runStream(command, { prompt, schema, cwd, model, effort, maxTurns, tools = 'none', system = '', claudeArgs = [], signal, onEvent = () => {}, timeoutMs = 10 * 60 * 1000, env }) {
  const workdir = cwd || os.tmpdir();
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--strict-mcp-config', '--restricted',
    '--tools', tools === 'readonly' ? 'Read,Glob,Grep' : '',
    '--append-system-prompt', system,
    ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
    ...(model && model !== 'default' ? ['--model', model] : []),
    ...(effort && effort !== 'default' ? ['--effort', effort] : []),
    ...(maxTurns ? ['--max-turns', String(maxTurns)] : []),
    ...claudeArgs,
  ];
  let final = null, initModel = null, toolCalls = 0;
  const handleLine = (line) => {
    let j; try { j = JSON.parse(line); } catch { return; }
    if (j.type === 'system' && j.subtype === 'init' && typeof j.model === 'string') initModel = j.model;
    if (j.type === 'assistant' && j.message && Array.isArray(j.message.content)) {
      for (const c of j.message.content) {
        if (c.type === 'tool_use' && c.name !== 'StructuredOutput') toolCalls++; // 量測（CC-99）：結構化輸出本身不算工具呼叫
        if (c.type === 'tool_use') onEvent({ kind: 'tool', text: describeTool(c.name, c.input, workdir) });
        else if (c.type === 'text' && c.text && c.text.trim()) onEvent({ kind: 'text', text: c.text.trim().slice(0, 160) });
      }
    } else if (j.type === 'result') final = j;
  };
  const [cmd, ...pre] = command;
  return runChild({
    cmd, args: [...pre, ...args], cwd: workdir, stdin: prompt, signal, timeoutMs, onLine: handleLine, spawnOpts: envOpts(env),
    onSpawnError: (e) => (e.code === 'ENOENT' ? new Error('找不到 claude 指令，請先安裝 Claude Code') : e),
    timeoutError: () => new Error(`逾時（${Math.round(timeoutMs / 60000)} 分鐘）`),
    onClose: (code, _out, err) => {
      if (!final) throw new Error('claude 沒有回傳結果' + (code ? `（code=${code}）` : '') + (err ? '：' + err.trim().slice(0, 300) : ''));
      // --max-turns 用完：result 的 subtype 是 error_max_turns、沒有結構化輸出；給 code 讓呼叫端決定略過還是失敗
      if (final.subtype === 'error_max_turns') throw Object.assign(new Error(`回合用完（${final.num_turns ?? maxTurns} 回合）`), { code: 'MAX_TURNS', cost: final.total_cost_usd || 0, tokens: tokensOf(final.usage), usage: usageOf(final.usage), turns: final.num_turns || 0 });
      if (final.is_error) {
        const msg = String(final.result || final.subtype || 'claude 回報錯誤');
        throw new Error(/authenticat|OAuth|log ?in/i.test(msg) ? `claude 尚未登入或登入已過期：請在終端機執行 claude auth login（${msg}）` : msg);
      }
      const data = final.structured_output && typeof final.structured_output === 'object' ? final.structured_output : extractJson(final.result);
      if (!data) throw new Error('claude 的回應不是預期的 JSON：' + String(final.result || '').slice(0, 300));
      const model = Object.keys(final.modelUsage || {})[0] || initModel || null;
      return { text: String(final.result || ''), data, cost: final.total_cost_usd || 0, tokens: tokensOf(final.usage), usage: usageOf(final.usage), model, toolCalls, turns: final.num_turns || 0, ms: final.duration_ms || 0 };
    },
  });
}

// result.usage → 分項（CC-99 量測）：input＝未快取輸入、cacheRead／cacheWrite＝快取讀取／寫入、output＝輸出；沒有 usage＝null
export function usageOf(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (k) => (Number.isFinite(u[k]) ? u[k] : 0);
  return { input: n('input_tokens'), cacheRead: n('cache_read_input_tokens'), cacheWrite: n('cache_creation_input_tokens'), output: n('output_tokens') };
}

// result.usage → { in, out }：in＝輸入＋快取寫入＋快取讀取；沒有 usage＝null（不知道）
export function tokensOf(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (k) => (Number.isFinite(u[k]) ? u[k] : 0);
  return { in: n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens'), out: n('output_tokens') };
}

// 把工具呼叫轉成一行人看得懂的進度
function describeTool(name, input = {}, cwd) {
  const rel = (p) => { try { const r = path.relative(cwd, p); return r && !r.startsWith('..') ? r : p; } catch { return p; } };
  if (name === 'Read') return `讀 ${rel(input.file_path || '')}`;
  if (name === 'Grep') return `搜尋 ${input.pattern || ''}${input.path ? `（${rel(input.path)}）` : ''}`;
  if (name === 'Glob') return `找檔 ${input.pattern || ''}`;
  if (name === 'StructuredOutput') return '整理結果';
  return name;
}

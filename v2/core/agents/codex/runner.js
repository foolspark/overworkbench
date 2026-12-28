// codex 的背景工作 runner（spec T-002 R14、D21、D24、D25、D27；#118）：非互動跑一次 `codex exec`，拿回文字或結構化結果。
// 工作台其他程式不直接 import 這裡，一律經 core/bgjobs.js 的 runBackground（它挑 runner、套 BG_JOBS 的宣告、換好模型）。
// argv（AC10.3、AC10.4）：exec --json --ephemeral --skip-git-repo-check --sandbox read-only <LOCKDOWN> [-m 模型] [-c model_reasoning_effort=e]
//   [--output-schema <暫存檔>] -；prompt 一律走 stdin（-）。旗標、事件形狀、嚴格 schema 已用真 codex 0.180.0（macOS）實測；Windows 未實測。
// 子行程走 agents/runchild.js 的 runChild（spawnTracked：取消、逾時整組終止，App 結束時一併收掉）。
// 形狀與待實測項見 docs/AI/agents-runner.md「codex runner」。
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EFFORTS } from './launch.js';
import { detector as defaultDetector } from '../detect.js';
import { ensureShellPath } from '../../shellpath.js';
import { abortedError } from '../../cliquery.js';
import { runChild, isNodeScript } from '../runchild.js';
import { settings as settingsStore } from '../../settings.js';
import { DATA_DIR } from '../../paths.js';
import { extractJson } from '../claude/runner.js';

/**
 * 能力（D21、D27）：只要文字、唯讀讀專案、即時進度、思考強度、原生結構化輸出（--output-schema）；
 * 沒有附加系統提示的旗標（Q11i 未證實）→ system 放 prompt 最前面（D25）。
 * web（AI 配色）、repoWrite（整理 commit）、claudeSession（萃取知識）不宣告：pickRunner 會改用做得到的 runner。
 */
export const SUPPORTS = Object.freeze({ text: true, web: false, repoWrite: false, claudeSession: false, readonly: true, stream: true, effort: true, schema: 'native', system: 'prompt' });

export const SCHEMA_DIR = path.join(DATA_DIR, 'tmp', 'codex-schema'); // --output-schema 的暫存檔（工作台資料夾下；結束即刪）
const SCHEMA_PREFIX = 'schema-';
const STALE_MS = 24 * 60 * 60 * 1000; // App 被強制結束而沒刪到的，下次執行時清掉
const LABEL = 'Codex CLI';

/**
 * 沙箱只管本機檔案與指令，管不到帳號連接的 app（信箱、程式碼代管…）、外掛、MCP server、subagent 與內建網路搜尋：背景工作一律關掉。
 * 值不加引號：Windows 的 .cmd 那條不收引號（CMD_META），codex 會把解析不了的值當字串。0.170.0（minVersion）與 0.180.0 都認得這些設定。
 */
export const LOCKDOWN = Object.freeze(['-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.multi_agent=false', '-c', 'web_search=disabled']);

/**
 * 使用者 config.toml 最上層的模型設定。背景工作不載入這個檔（裡面的 MCP server 會跟著啟動），只把模型與思考強度帶回來。
 * keepConfig：用自訂 model_provider 的人少了這個檔就連不上模型 → 照舊載入（他設定的 MCP server 也會在）。讀不到檔＝都沒設。
 */
export function userDefaults(env = process.env) {
  let toml = '';
  try { toml = fs.readFileSync(path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8'); } catch { /* 沒有設定檔 */ }
  const top = toml.split(/^\s*\[/m)[0];
  const get = (k) => new RegExp(`^\\s*${k}\\s*=\\s*(["'])([\\w.:/-]+)\\1`, 'm').exec(top)?.[2];
  return { model: get('model'), effort: get('model_reasoning_effort'), keepConfig: (get('model_provider') || 'openai') !== 'openai' };
}

/** argv（不含指令本身）。user＝userDefaults()：model／effort 沒指定時採用。effort 只收 codex 認得的值（launch.js 的 EFFORTS）；model／effort 是 'default' 或空＝不帶。 */
export function buildArgs({ model, effort, schemaFile, user = {} } = {}) {
  const set = (v) => (v && v !== 'default' ? v : undefined);
  model = set(model) ?? user.model;
  effort = set(effort) ?? user.effort;
  return [
    'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    ...(user.keepConfig ? [] : ['--ignore-user-config']), ...LOCKDOWN,
    ...(model ? ['-m', model] : []),
    ...(effort && EFFORTS.includes(effort) ? ['-c', `model_reasoning_effort=${effort}`] : []),
    ...(schemaFile ? ['--output-schema', schemaFile] : []),
    '-',
  ];
}

/** D25：沒有附加系統提示的旗標 → 系統規則放 prompt 最前面的分隔區塊（spec 的「外部文字不可信」規則照留）。 */
export function composePrompt(system, prompt) {
  const s = String(system || '').trim();
  return s ? `［系統規則：由工作台附加，優先於下面所有內容］\n${s}\n［系統規則結束］\n\n${prompt ?? ''}` : String(prompt ?? '');
}

/**
 * 嚴格形式的 JSON Schema（Q11d 待實測：codex 的 --output-schema 走 OpenAI structured outputs，假設是 strict）：
 * 每個 object 補 additionalProperties:false、required 列出全部 properties；原本不是必填的改成可為 null（回來後由 unstrict 拿掉）。
 * 其他關鍵字（enum、minItems、description…）原樣保留。不改傳入的物件。
 */
export function strictSchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) out[k] = k === 'properties' ? Object.fromEntries(Object.entries(v || {}).map(([pk, pv]) => [pk, strictSchema(pv)])) : (k === 'items' || k === 'anyOf' || k === 'oneOf' || k === 'allOf') ? strictSchema(v) : v;
  if (out.type === 'object' && out.properties && typeof out.properties === 'object') {
    const req = new Set(Array.isArray(schema.required) ? schema.required : []);
    for (const k of Object.keys(out.properties)) if (!req.has(k)) out.properties[k] = { anyOf: [out.properties[k], { type: 'null' }] };
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

/** 依原本的 schema 拿掉 strictSchema 為非必填欄位補上的 null（回給呼叫端的形狀與 claude runner 相同）。 */
export function unstrict(data, schema) {
  if (Array.isArray(data)) return schema && schema.items ? data.map((x) => unstrict(x, schema.items)) : data;
  if (!data || typeof data !== 'object' || !schema || schema.type !== 'object' || !schema.properties) return data;
  const req = new Set(Array.isArray(schema.required) ? schema.required : []), out = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === null && !req.has(k)) continue;
    out[k] = schema.properties[k] ? unstrict(v, schema.properties[k]) : v;
  }
  return out;
}

/** 一個 item 事件 → 進度文字（Q11c：欄位名照官方文件；不認得的型別回 null＝不報）。 */
export function describeItem(item) {
  if (!item || typeof item !== 'object') return null;
  const one = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  switch (item.type) {
    case 'command_execution': {
      const c = Array.isArray(item.command) ? item.command.join(' ') : String(item.command || '');
      const m = /^(?:\/\S+\/)?(?:ba|z)?sh\s+-l?c\s+(['"]?)([\s\S]*)\1$/.exec(c.trim()); // codex 把指令包成 bash -lc '…'
      return { kind: 'tool', text: `執行 ${one(m ? m[2] : c)}` };
    }
    case 'file_change': return { kind: 'tool', text: `改檔 ${one((Array.isArray(item.changes) ? item.changes : []).map((x) => x && x.path).filter(Boolean).join('、'))}` };
    case 'mcp_tool_call': return { kind: 'tool', text: `工具 ${one([item.server, item.tool].filter(Boolean).join('.'))}` };
    case 'web_search': return { kind: 'tool', text: `搜尋網路 ${one(item.query)}` };
    case 'agent_message': case 'reasoning': return item.text && String(item.text).trim() ? { kind: 'text', text: one(item.text) } : null;
    default: return null;
  }
}

const TOOL_ITEMS = new Set(['command_execution', 'file_change', 'mcp_tool_call', 'web_search']);
// 只認明確的登入訊號（Q11g 待實測）：太寬會把「模型不存在」之類的一般錯誤也講成沒登入
const AUTH_RE = /\b401\b|unauthori[sz]ed|not logged in|please (?:log ?in|sign ?in)|OPENAI_API_KEY|CODEX_API_KEY/i;
const unavailable = (why) => Object.assign(new Error(`${LABEL} 無法啟動：${why}`), { code: 'CODEX_UNAVAILABLE' });
const failText = (msg) => (AUTH_RE.test(msg) ? `${LABEL} 尚未登入：到「設定 → Agent」登入（${msg}）` : `${LABEL} 回報錯誤：${msg}`);

/** 舊的暫存 schema 檔（App 被強制結束時沒刪到的）：超過一天的刪掉。讀不到資料夾就算了。 */
function sweepStale(dir, now = Date.now()) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!n.startsWith(SCHEMA_PREFIX)) continue;
    const p = path.join(dir, n);
    try { if (now - fs.statSync(p).mtimeMs > STALE_MS) fs.rmSync(p, { force: true }); } catch { /* */ }
  }
}

/**
 * 建一個 codex runner。全部可注入（測試）：ad＝{ id, label, requires }（給偵測器）、detector、getSettings（取 agents.codex.bin）、
 * schemaDir、exists。
 */
export function createRunner({ ad, detector = defaultDetector, getSettings = () => settingsStore.get(), schemaDir = SCHEMA_DIR, exists = fs.existsSync } = {}) {
  /** 等 PATH（比照 claude 的 binReady：設了 CC_CODEX_BIN 也先等，子行程的環境才是補好的 PATH）→ 偵測結果的 bin；不能用就拋「Codex CLI 無法啟動：…」 */
  async function binReady() {
    await ensureShellPath();
    const se = await getSettings();
    const settingBin = (se && se.agents && se.agents[ad.id] && se.agents[ad.id].bin) || '';
    let det = await detector.check(ad, { settingBin });
    if (det.ok && det.bin && !exists(det.bin)) det = await detector.check(ad, { settingBin, refresh: true }); // 快取之後被移走了
    if (!det.ok || !det.bin) throw unavailable(det.message || det.reason || '找不到 codex 指令');
    return det.bin;
  }

  /**
   * 跑一次 codex exec。opts 同 claude runner（claudeArgs 忽略）；tools 不影響 argv（一律 --sandbox read-only，codex 只宣告唯讀類工作）。
   * @returns {Promise<{ text: string, data?: object, cost: null, tokens: { in: number, out: number }|null, turns: number, ms: number }>}
   */
  async function run(o = {}) {
    const bin = await binReady();
    if (o.signal?.aborted) throw abortedError();
    let schemaFile = null;
    if (o.schema) {
      fs.mkdirSync(schemaDir, { recursive: true });
      sweepStale(schemaDir);
      schemaFile = path.join(schemaDir, `${SCHEMA_PREFIX}${crypto.randomUUID()}.json`);
      fs.writeFileSync(schemaFile, JSON.stringify(strictSchema(o.schema)), { mode: 0o600 });
    }
    try {
      return await spawnExec(bin, buildArgs({ model: o.model, effort: o.effort, schemaFile, user: userDefaults(o.env) }), o);
    } finally {
      // 成功、失敗、取消、逾時都走這裡（spawnExec 取消與逾時不等 close 就回）。取消時子行程可能還開著這個檔（Windows 的 taskkill 是非同步的）：
      // EBUSY／EPERM 重試幾次；仍刪不掉就留給 sweepStale
      if (schemaFile) await fsp.rm(schemaFile, { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  }

  return { supports: SUPPORTS, run, binReady };
}

// .js／.cjs／.mjs（測試的假 codex）用目前的 node 執行；Windows 的 npm shim（.cmd／.bat）交給 cmd.exe，參數含 cmd 特殊字元就不執行。
// cmd 那條：每一項自己包引號、整行再包一層、/s 只剝最外層，verbatim 不讓 Node 再加引號（路徑有空白、帶 --output-schema 時才不會壞；Windows 待實機）
const CMD_META = /[&|<>^%!"()]/;
export function commandFor(bin, args, platform = process.platform) {
  if (isNodeScript(bin)) return { cmd: process.execPath, argv: [bin, ...args] };
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    if ([bin, ...args].some((a) => CMD_META.test(a))) throw unavailable(`路徑或參數含 cmd 特殊字元（${bin}）`);
    return { cmd: process.env.ComSpec || 'cmd.exe', argv: ['/d', '/s', '/c', `"${[bin, ...args].map((a) => `"${a}"`).join(' ')}"`], verbatim: true };
  }
  return { cmd: bin, argv: args };
}

function spawnExec(bin, args, { prompt, system, schema, cwd, signal, onEvent, timeoutMs = 10 * 60 * 1000, env }) {
  const t0 = Date.now();
  const startError = (e) => (e.code === 'CODEX_UNAVAILABLE' ? e : unavailable(e.message || e));
  let c;
  try { c = commandFor(bin, args); } catch (e) { return Promise.reject(startError(e)); }
  let last = null, failed = null, errEvent = null, turns = 0, tokens = null;
  const reported = new Set(); // 已報過進度的工具 item id
  const handleLine = (line) => {
    let j; try { j = JSON.parse(line); } catch { return; } // --json 之外的雜訊（例如警告）略過
    if (!j || typeof j !== 'object') return;
    if (j.type === 'item.completed' || j.type === 'item.started') {
      const it = j.item || {};
      if (j.type === 'item.completed' && it.type === 'agent_message' && typeof it.text === 'string') last = it.text;
      // 工具動作在 started 報（看得到正在做什麼；只有 completed 的也報一次）；文字在 completed 報（started 時還沒有內容）
      let report;
      if (TOOL_ITEMS.has(it.type)) { report = !(it.id && reported.has(it.id)); if (it.id) reported.add(it.id); }
      else report = j.type === 'item.completed';
      const ev = report ? describeItem(it) : null;
      if (ev && onEvent) try { onEvent(ev); } catch { /* 進度回報失敗不影響結果 */ }
    } else if (j.type === 'turn.completed') {
      turns++;
      // usage.input_tokens 已含 cached_input_tokens
      const u = j.usage || {};
      if (Number.isFinite(u.input_tokens) || Number.isFinite(u.output_tokens)) tokens = { in: (tokens?.in || 0) + (u.input_tokens || 0), out: (tokens?.out || 0) + (u.output_tokens || 0) };
    }
    else if (j.type === 'turn.failed') failed = String(j.error?.message || j.message || 'turn.failed');
    else if (j.type === 'error') errEvent = String(j.message || j.error?.message || 'error'); // 可能只是重試通知：沒有回答時才採用
  };
  return runChild({
    // env：登入方式的注入（T-002 R17，只由 runBackground 給）；沒給＝原樣繼承
    cmd: c.cmd, args: c.argv, cwd: cwd || os.tmpdir(), spawnOpts: c.verbatim || env ? { ...(c.verbatim ? { windowsVerbatimArguments: true } : {}), ...(env ? { env } : {}) } : undefined,
    stdin: composePrompt(system, prompt), signal, timeoutMs, onLine: handleLine,
    stderrLimit: 8192, // stderr 只留前 8KB（錯誤訊息取尾巴 300 字）
    timeoutError: () => new Error(`逾時（${Math.max(1, Math.round(timeoutMs / 60000))} 分鐘）`),
    onSpawnThrow: startError,
    onSpawnError: (e) => unavailable(e.code === 'ENOENT' ? `找不到指令 ${bin}` : e.message || e),
    onClose: (code, _out, err) => {
      const ms = Date.now() - t0;
      if (failed) throw new Error(failText(failed)); // turn.failed：即使前面有訊息也不採用
      if ((last == null || !String(last).trim()) && errEvent) throw new Error(failText(errEvent));
      if (last == null || !String(last).trim()) {
        const tail = err.trim().slice(-300);
        throw new Error(tail && AUTH_RE.test(tail) ? failText(tail) : `${LABEL} 沒有回傳結果${code ? `（code=${code}）` : ''}${tail ? '：' + tail : ''}`);
      }
      if (!schema) return { text: String(last), cost: null, tokens, turns, ms };
      let data = null;
      try { data = JSON.parse(String(last).trim()); } catch { data = extractJson(last); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${LABEL} 的回應不是預期的 JSON：${String(last).slice(0, 300)}`);
      return { text: String(last), data: unstrict(data, schema), cost: null, tokens, turns, ms };
    },
  });
}

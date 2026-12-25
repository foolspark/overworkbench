// codex rollout → 「相關筆記」碰過的檔（store.noteTouches；core/notes.js 的 touchesOf 逐段餵進來，介面見 docs/AI/agents-session.md）。
// 只看工具呼叫（response_item 的 custom_tool_call／function_call／local_shell_call），對話文字不算。外層包裝各版不同：
//   0.171 是 `exec`／`js` 的 JS 程式碼（tools.exec_command({cmd, workdir})、tools.apply_patch("…")，字串帶 JS 跳脫）；
//   舊版是 shell／exec_command 的 JSON 參數（command／cmd＋workdir）、local_shell_call 的 action（command＋working_directory）、
//   apply_patch 的原始 patch（不跳脫：Windows 路徑的反斜線原樣保留）。
// - 寫檔（可靠）：patch 的 `*** Add File:`／`*** Update File:`／`*** Move to:`
// - 讀檔（盡量）：讀檔指令（cat／sed／head…）的參數，回成候選（maybe:true），存在與否由 core/notes.js 每次列清單時判斷
// 兩者的規則在 ../notescan.js（gemini 的 run_shell_command 共用）。相對路徑以那次呼叫自己的工作目錄（workdir）為準，沒有才用對話的 cwd。
// 抓不到執行結果的成敗（codex 的輸出沒有固定格式），所以 acc.failed 不用。唯讀：只解析傳進來的文字。
import { safeParse } from '../fsread.js';
import { patchWrites, commandReads, resolvePath } from '../notescan.js';

const CALLS = new Set(['custom_tool_call', 'function_call', 'local_shell_call']);
const JS_TOOLS = new Set(['exec', 'js']);
const WORKDIR_RE = /\b(?:workdir|working_directory|cwd)\s*:\s*"((?:[^"\\]|\\.)*)"/;

const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
const unescapeJs = (s) => s.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '' : c));
const dirOf = (d, cwd) => (typeof d === 'string' && d ? resolvePath(d, cwd) : cwd);

// 一次工具呼叫 → [{ text, dir }]：dir＝這段指令的工作目錄
function partsOf(p, cwd) {
  if (p.type === 'local_shell_call') return [{ text: strings(p.action?.command).join(' '), dir: dirOf(p.action?.working_directory, cwd) }];
  const raw = typeof p.input === 'string' ? p.input : typeof p.arguments === 'string' ? p.arguments : '';
  const j = p.type === 'function_call' ? safeParse(raw) : null;
  if (j && typeof j === 'object' && !JS_TOOLS.has(p.name)) return [{ text: strings(j).join('\n'), dir: dirOf(j.workdir ?? j.working_directory ?? j.cwd, cwd) }];
  if (!JS_TOOLS.has(p.name) && !/\btools\.\w+\(/.test(raw)) return [{ text: raw, dir: cwd }]; // 原始 patch 等：不跳脫
  // JS 程式碼：每個 tools.xxx( 呼叫各自一段，各看自己的 workdir
  return raw.split(/(?=\btools\.\w+\()/).map((seg) => {
    const m = WORKDIR_RE.exec(seg);
    return { text: unescapeJs(seg), dir: dirOf(m ? unescapeJs(m[1]) : null, cwd) };
  });
}

/**
 * @param {string} text 整行整行的 rollout（JSON lines）
 * @param {string} cwd 相對路徑的基準（對話的工作目錄）
 * @param {{ failed: Set<string>, uses: { id, path, ts, maybe? }[] }} acc 累加（就地 push，回傳同一個）
 * @param {{ isNote: (p: string) => boolean }} o
 */
export function noteTouches(text, cwd, acc, { isNote } = {}) {
  for (const l of String(text).split('\n')) {
    if (!l.includes('_call"')) continue;
    const o = safeParse(l); const p = o && o.type === 'response_item' && o.payload;
    if (!p || !CALLS.has(p.type)) continue;
    const id = p.call_id || p.id || null, ts = Date.parse(o.timestamp) || 0;
    for (const { text: t, dir } of partsOf(p, cwd)) {
      for (const f of patchWrites(t, dir, isNote)) acc.uses.push({ id, path: f, ts });
      for (const f of commandReads(t, dir, isNote)) acc.uses.push({ id, path: f, ts, maybe: true });
    }
  }
  return acc;
}

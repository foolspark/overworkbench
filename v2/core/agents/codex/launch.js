// codex adapter 的啟動部分：組 argv（spec T-002 R1、附錄 A3、Q0「Codex 啟動旗標」）。
// 找指令與版本檢查不在這裡：launch() 是同步的，指令路徑由呼叫端從 agents/detect.js 的偵測結果傳進來（bin）。

// 思考強度：codex 用 `-c model_reasoning_effort=<值>`（spec Q0：main 的可用值）。不在清單裡的值不帶（設定只驗形狀）
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

/**
 * 互動式 codex 的啟動參數。同步、不 spawn、不檢查 cwd（呼叫端先解好）。
 * - 新對話：[-m model] [-c model_reasoning_effort=e] [prefill]；codex 沒有預先指定 session id 的旗標（caps.preassignSessionId=false）
 * - resume：resume <id> [prefill]（忽略 model／effort，與 claude 同規則）
 * - target 'external'（沒有 PTY 時開外部終端）：resume＝[resume, id]、新對話＝[]
 * @param {{ mode?: 'new'|'resume', sessionId?: string|null, cwd?: string, model?: string|null, effort?: string|null, prefill?: string, target?: 'pty'|'external', bin?: string }} o
 * @returns {{ bin: string, args: string[], env: Record<string, string> }}
 */
export function launch({ mode = 'new', sessionId, model, effort, prefill, target = 'pty', bin } = {}) {
  if (mode !== 'new' && mode !== 'resume') throw new Error(`未知的啟動模式：${mode}`);
  const resume = mode === 'resume';
  if (resume && !sessionId) throw new Error('resume 需要 sessionId');
  if (target !== 'pty' && target !== 'external') throw new Error(`未知的啟動目標：${target}`);
  if (!bin) throw new Error('找不到 codex 指令（沒有偵測到可用的 codex）');
  const env = { ...process.env }; // CODEX_HOME 等照原樣帶（測試用拋棄式 CODEX_HOME）
  const args = resume ? ['resume', sessionId] : [];
  if (target === 'external') return { bin, args, env };
  if (!resume && model) args.push('-m', model);
  if (!resume && effort && EFFORTS.includes(effort)) args.push('-c', `model_reasoning_effort=${effort}`);
  if (prefill) args.push(prefill);
  return { bin, args, env };
}

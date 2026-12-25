// gemini adapter 的啟動部分：組 argv（spec T-002 R1、Q0「Gemini 啟動旗標」、Q10）。
// 找指令與版本檢查不在這裡：launch() 是同步的，指令路徑由呼叫端從 agents/detect.js 的偵測結果傳進來（bin）。

/**
 * 互動式 gemini 的啟動參數。同步、不 spawn、不檢查 cwd（呼叫端先解好）。
 * - 新對話：--session-id <id> [-m model] [-i prefill]（0.68 才有 --session-id；caps.preassignSessionId=true，id 由 TermManager 先產生）
 * - resume：--resume <完整 uuid> [-i prefill]（忽略 model；不用 TUI 的 /resume，那是互動選單、不認參數，Q10）
 * - 第一句話用 -i/--prompt-interactive（Q0 的旗標清單）：positional 提示在 gemini 是非互動的一次性執行（依 gemini-cli 的說明，沒在真 gemini 上驗過，實機項目）
 * - 沒有思考強度旗標（caps.effort=false）；沒有 --settings，不掛任何 hook／statusline、不設 GEMINI_CLI_HOME（Q8）
 * - target 'external'（沒有 PTY 時開外部終端）：resume＝[--resume, id]、新對話＝[]
 * @param {{ mode?: 'new'|'resume', sessionId?: string|null, cwd?: string, model?: string|null, effort?: string|null, prefill?: string, target?: 'pty'|'external', bin?: string }} o
 * @returns {{ bin: string, args: string[], env: Record<string, string> }}
 */
export function launch({ mode = 'new', sessionId, model, prefill, target = 'pty', bin } = {}) {
  if (mode !== 'new' && mode !== 'resume') throw new Error(`未知的啟動模式：${mode}`);
  const resume = mode === 'resume';
  if (target !== 'pty' && target !== 'external') throw new Error(`未知的啟動目標：${target}`);
  if (!bin) throw new Error('找不到 gemini 指令（沒有偵測到可用的 gemini）');
  const env = { ...process.env }; // 使用者自己設的 GEMINI_CLI_HOME 照帶（測試用拋棄式的）；工作台不另外設任何變數
  if (target === 'external') return { bin, args: resume ? ['--resume', need(sessionId, 'resume')] : [], env };
  const args = resume ? ['--resume', need(sessionId, 'resume')] : ['--session-id', need(sessionId, '新對話')];
  if (!resume && model) args.push('-m', model);
  if (prefill) args.push('-i', prefill);
  return { bin, args, env };
}
const need = (id, what) => { if (!id) throw new Error(`${what}需要 sessionId`); return id; };

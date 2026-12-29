// 背景工作（spec T-002 R14、D21、附錄 B1）：App 自己發起、不注入分頁的一次性 AI 呼叫，一律經 runBackground(jobId, …)。
// BG_JOBS 宣告每項工作要什麼（needs）、用哪一級模型（tier，D23）、claude 的旗標（claudeArgs，原樣交給 claude runner、
// 不從 needs 反推）與預設逾時；runner 是 adapter 的選用成員 { supports, run }（形狀見 docs/AI/agents-runner.md）。
// 誰來跑：pickRunner（settings.backgroundAgent＋能力退路，D22）；用哪個模型：tier → 該 agent 的 toolModel／fastModel（D23，#116）。
import * as agents from './agents/index.js';
import { settings as settingsStore } from './settings.js';
import { authEnv, applyAuthEnv, planEmpty, maskSecrets, maskDeep } from './agents/auth.js';
import { ensureShellPath } from './shellpath.js';

const MIN = 60 * 1000;

/**
 * needs：第一個是類別（text｜web｜repo-write｜claude-session），其後是修飾（schema｜readonly｜stream｜system）。
 * tier：fast｜main（D23 的兩級模型）｜caller（呼叫端每次自己選：前端選的 haiku／sonnet、spec 與一次問完的執行設定）。
 * tools：交給 runner 的工具範圍（D21 的 'none'｜'readonly'｜'web'｜'repo-write'）；spec 與一次問完每一步由呼叫端決定。
 *   claude runner 只在結構化版看它；純文字版的工具限制全在 claudeArgs（給之後不吃 claude 旗標的 runner 用）。
 * claudeArgs：接在共同旗標與 --model 之後的 claude 旗標；陣列，或 (opts) => 陣列（要帶呼叫當下的值時）。
 * @type {Readonly<Record<string, { id: string, needs: string[], tier: 'fast'|'main'|'caller', tools: string, claudeArgs: string[]|((o: object) => string[]), timeoutMs: number }>>}
 */
export const BG_JOBS = Object.freeze(Object.fromEntries([
  // 1 AI 命名：右鍵＝fast；自動命名由呼叫端帶 tier:'main'（D23：自動命名算 main）
  { id: 'title', needs: ['text'], tier: 'fast', tools: 'none', claudeArgs: [], timeoutMs: 1 * MIN },
  // 2 補技術筆記關鍵字（knowledge 插件）
  { id: 'enrich', needs: ['text'], tier: 'fast', tools: 'none', claudeArgs: [], timeoutMs: 2 * MIN },
  // 3 意見回報草稿、4 白話需求：模型由前端選
  { id: 'feedback', needs: ['text'], tier: 'caller', tools: 'none', claudeArgs: [], timeoutMs: 2 * MIN },
  // 4 需求簡報：結構化輸出 brief（T-007 R7、D5、D13：只支援 text 的 runner 不能再跑它）
  { id: 'vibe', needs: ['text', 'schema'], tier: 'caller', tools: 'none', claudeArgs: [], timeoutMs: 2 * MIN },
  // 5 視覺化 html：只要文字（prompt 最大約 200KB，走 stdin）
  { id: 'visualize', needs: ['text'], tier: 'main', tools: 'none', claudeArgs: ['--disallowed-tools=Bash,Read,Write,Edit,NotebookEdit,Glob,Grep,WebFetch,WebSearch'], timeoutMs: 8 * MIN },
  // 6 AI 配色：要上網查色票
  { id: 'aitheme', needs: ['web'], tier: 'main', tools: 'web', claudeArgs: ['--allowed-tools=WebSearch,WebFetch', '--disallowed-tools=Bash,Read,Write,Edit,NotebookEdit,Glob,Grep'], timeoutMs: 6 * MIN },
  // 7 整理 commit：在拋棄式 worktree 跑 git 改寫歷史（cwd 由呼叫端給）
  { id: 'reorganize', needs: ['repo-write'], tier: 'main', tools: 'repo-write', timeoutMs: 15 * MIN,
    claudeArgs: ['--disallowed-tools', 'Bash(git push:*)', 'Bash(git remote:*)', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch',
      '--allowed-tools', 'Bash(git:*)', 'Skill', 'Read', 'Glob', 'Grep'] },
  // 8 萃取知識：fork 既有的 claude 對話（session＝對話 id、addDir＝tech-kb，可讀既有筆記）
  { id: 'harvest', needs: ['claude-session'], tier: 'main', tools: 'readonly', timeoutMs: 15 * MIN,
    claudeArgs: ({ session, addDir }) => ['--resume', session, '--fork-session', `--add-dir=${addDir}`, '--allowed-tools=Read,Glob,Grep', '--disallowed-tools=Bash,Write,Edit,NotebookEdit,WebFetch,WebSearch'] },
  // 9 需求 → Spec、10 一次問完（面板版）：結構化輸出＋唯讀讀專案＋即時進度＋附加系統規則；每一步的 tools、逾時由呼叫端給
  { id: 'spec', needs: ['text', 'schema', 'readonly', 'stream', 'system'], tier: 'caller', tools: 'none', claudeArgs: [], timeoutMs: 10 * MIN },
  { id: 'grill', needs: ['text', 'schema', 'readonly', 'stream', 'system'], tier: 'caller', tools: 'none', claudeArgs: [], timeoutMs: 10 * MIN },
  // 11 工作台盤點（T-031 R9）：輸入只有程式組的快照，結構化輸出建議順序／不確定判定／不一致清單；唯讀、不改檔（features/handoff/lib/triage.js 的 runTriage）
  { id: 'triage', needs: ['text', 'schema', 'readonly'], tier: 'main', tools: 'readonly', claudeArgs: [], timeoutMs: 10 * MIN },
].map((j) => [j.id, Object.freeze(j)])));

// needs 的名稱 → runner.supports 的鍵。值為 true 或非空字串（schema:'native'｜'prompt'、system:'flag'｜'prompt'）才算做得到
const NEED_KEY = { text: 'text', web: 'web', 'repo-write': 'repoWrite', 'claude-session': 'claudeSession', schema: 'schema', readonly: 'readonly', stream: 'stream', system: 'system' };
/** runner 的 supports 涵不涵蓋這項工作的每一個 needs（類別＋修飾）。前端 agents-map.js 的 bgFits 同一條規則（bg-pick.test.js 逐格比）。 */
export const bgFits = (needs, supports) => !!supports && typeof supports === 'object' && needs.every((n) => { const v = supports[NEED_KEY[n]]; return v === true || (typeof v === 'string' && v !== ''); });
const hasRunner = (a) => !!a && !!a.runner && typeof a.runner.run === 'function';
export const BG_UNSUPPORTED_TEXT = '沒有已啟用的 agent 做得到這項背景工作：到「設定 → Agent」打開一個做得到的'; // 前端 agents-map.js 有同一句
/** 路由的統一回應（入口本來就不該出現；前端照讀取失敗處理） */
export const bgUnsupported = () => ({ ok: false, unsupported: true, error: BG_UNSUPPORTED_TEXT });
const unsupportedError = () => Object.assign(new Error(BG_UNSUPPORTED_TEXT), { code: 'UNSUPPORTED', unsupported: true });
/** 沒有 runner 做得到就拋 unsupported 錯誤（spec／一次問完的路由：wrap 接到後回 bgUnsupported()）；有就回 pickRunner 的結果（要 note）。設定在呼叫當下讀 */
export async function assertBgRunner(jobId) { const p = pickRunner(jobId, await settingsStore.get()); if (!p) throw unsupportedError(); return p; }

/**
 * 這項背景工作由誰跑（D22）。只看「已啟用且有 runner」的 agent（claude 關閉＝沒有 claude runner）：
 * 有效背景 agent＝backgroundAgent → 預設 agent（defaultAgentOf）→ 第一個 → 無；它做不到這項的 needs → 依 ADAPTERS 順序改用其他做得到的，
 * note＝「由 X 執行（Y 不支援這項）」；都做不到（含零啟用）→ null＝unsupported。claude-session（萃取知識）本來就只屬於 claude 對話，換人不標 note（AC10.10）。
 * runner 偵測不過（未安裝、版本太舊）不在這裡判斷：照選定的跑、由 runner 報錯，不退（D22）。adapters 可注入（測試）。
 * @returns {{ agent: string, runner: { supports: object, run: Function }, from: string|null, note: string|null } | null}
 */
/** 有效背景 agent（D22）：啟用且有 runner 的裡面，backgroundAgent → 預設 agent → 第一個 → null。前端 agents-map.js 的 bgAgentOf 同一條 */
export function bgAgentOf(se, adapters = agents.list()) {
  const byId = new Map(adapters.map((a) => [a.id, a]));
  const on = agents.enabledIds(se, adapters).filter((id) => hasRunner(byId.get(id)));
  const d = agents.defaultAgentOf(se, adapters);
  return on.includes(se?.backgroundAgent) ? se.backgroundAgent : on.includes(d) ? d : on[0] ?? null;
}
export function pickRunner(jobId, se, adapters = agents.list()) {
  const job = BG_JOBS[jobId]; if (!job) return null;
  const byId = new Map(adapters.map((a) => [a.id, a]));
  const on = agents.enabledIds(se, adapters).filter((id) => hasRunner(byId.get(id)));
  const pref = bgAgentOf(se, adapters);
  if (!pref) return null;
  const can = (id) => bgFits(job.needs, byId.get(id).runner.supports);
  const agent = can(pref) ? pref : on.find(can);
  if (!agent) return null;
  const from = agent !== pref && job.needs[0] !== 'claude-session' ? pref : null;
  const label = (id) => byId.get(id)?.label || id;
  return { agent, runner: byId.get(agent).runner, from, note: from ? `由 ${label(agent)} 執行（${label(from)} 不支援這項）` : null };
}

/** 指定只用某一家（T-014 R4，交叉審查的第二家）：要已啟用、有 runner、做得到這項的 needs；任何一項不成立回 null（呼叫端拋 unsupported），不經 pickRunner 的退路 */
export function pickOnly(jobId, se, id, adapters = agents.list()) {
  const job = BG_JOBS[jobId], a = adapters.find((x) => x.id === id);
  if (!job || !a || !hasRunner(a) || !agents.enabledIds(se, adapters).includes(id) || !bgFits(job.needs, a.runner.supports)) return null;
  return { agent: id, runner: a.runner, from: null, note: null };
}

/**
 * 這次要帶的模型（D23）：fast／main＝執行的那個 agent 的 fastModel／toolModel（opts.model 不看；自動命名用 opts.tier:'main' 覆寫 title 的 fast）；
 * caller＝呼叫端每次選的：claude 收字面值（'default' 照舊由呼叫端／runner 處理），其他 agent 把 'haiku' 對到 fastModel、其餘對到 toolModel。
 * 'default'＝不帶（CLI 預設）→ undefined。
 */
export function modelFor(jobId, agent, se, opts = {}) {
  const job = BG_JOBS[jobId], a = (se?.agents && Object.hasOwn(se.agents, agent) && se.agents[agent]) || {};
  let tier = job.tier, m;
  if (tier !== 'caller' && (opts.tier === 'fast' || opts.tier === 'main')) tier = opts.tier;
  if (tier === 'fast') m = a.fastModel;
  else if (tier === 'main') m = a.toolModel;
  else if (agent === 'claude') return opts.model;
  else m = opts.model === 'haiku' ? a.fastModel : a.toolModel;
  return typeof m === 'string' && m && m !== 'default' ? m : undefined;
}

/**
 * 開一個背景 job（jobs.start）前先挑 runner：沒有做得到的 → bgUnsupported()，不開 job；有退路 → 標籤接「 · 由 X 執行（Y 不支援這項）」、
 * 結果（物件）多一個 note。沒有退路時標籤與結果逐字不變。回 { ok:true, job } 或 bgUnsupported()（路由直接 res.json）。
 * 實際執行時 runBackground 依當下設定再挑一次（中間改了設定以當下為準；標籤是開 job 那一刻的）。
 */
export function startBgJob(jobs, jobId, se, { kind, label, key }, fn) {
  const p = pickRunner(jobId, se);
  if (!p) return bgUnsupported();
  return { ok: true, job: jobs.start({ kind, label: noteLabel(label, p.note), key }, async (ctx) => noteResult(await fn(ctx), p.note)) };
}
/** 有退路時標籤接「 · <note>」、物件結果多一個 note；note 是 null 時原樣（只用 claude 時逐字不變）。不是 job 的入口（vibe、回報、spec、一次問完）回應也用 noteResult */
export const noteLabel = (label, note) => (note ? `${label} · ${note}` : label);
export const noteResult = (r, note) => (note && r && typeof r === 'object' && !Array.isArray(r) ? { ...r, note } : r);

/**
 * 跑一項背景工作。opts 照 runner.run 的形狀（prompt、cwd、model、signal、schema、system、onEvent、timeoutMs…），
 * 另收 claudeArgs 函式要的值（harvest：session、addDir）與 tier（只有 'fast'／'main'，覆寫宣告；自動命名用）。沒給的 tools、timeoutMs 用 BG_JOBS 的宣告。
 * 誰跑＝pickRunner（設定當下讀）；沒有做得到的 → 拒絕（code:'UNSUPPORTED'），不 spawn。模型見 modelFor。
 * 回 runner 的結果 { text, data?, cost?, turns?, ms? }。
 * inject（測試）：runner＋agent（直接用這個 runner，agent 預設 'claude'，只用來取模型設定）、settings、adapters（給 pickRunner）。
 * @param {string} jobId BG_JOBS 的 id
 * @param {object} [opts]
 * @param {{ runner?: { supports: object, run: Function }, agent?: string, settings?: object, adapters?: object[] }} [inject]
 */
export async function runBackground(jobId, opts = {}, { runner, agent, settings: se, adapters, only } = {}) {
  const job = BG_JOBS[jobId];
  if (!job) throw new Error('不認得的背景工作：' + jobId);
  se = se ?? await settingsStore.get();
  const p = runner ? { agent: agent || 'claude', runner } : only ? pickOnly(jobId, se, only, adapters) : pickRunner(jobId, se, adapters);
  if (!p) throw unsupportedError();
  const { session, addDir, tier: _tier, model: _model, ...rest } = opts;
  const claudeArgs = typeof job.claudeArgs === 'function' ? job.claudeArgs({ session, addDir }) : [...job.claudeArgs];
  const model = modelFor(jobId, p.agent, se, opts);
  const o = { ...rest, tools: rest.tools ?? job.tools, timeoutMs: rest.timeoutMs ?? job.timeoutMs, claudeArgs };
  if (model !== undefined) o.model = model;
  // 登入方式（T-002 R17）：所有 runner 共用這一處。p.agent＝退路之後真正執行的那個。未指定＝空計畫，opts 不多 env（spawn 與改動前相同）；
  // 選定的 token／key 未就緒＝不 spawn、job error 是同一句（AC13.4）。子行程的錯誤與回覆回流前遮掉注入的金鑰
  const plan = await authEnv(p.agent, se, { store: settingsStore });
  if (plan.error) throw new Error(plan.error);
  if (planEmpty(plan)) return p.runner.run(o);
  await ensureShellPath(); // env 是這裡複製的：PATH 要是補好之後的（runner 自己等 PATH 時，複本已經拿走了）
  o.env = applyAuthEnv(process.env, plan);
  if (typeof o.onEvent === 'function') { const on = o.onEvent; o.onEvent = (ev) => on(maskDeep(ev, plan)); } // 進度事件會經 WS job 推出去
  try {
    const r = await p.runner.run(o);
    return r && typeof r === 'object' ? { ...r, ...(typeof r.text === 'string' ? { text: maskSecrets(r.text, plan) } : {}), ...(r.data !== undefined ? { data: maskDeep(r.data, plan) } : {}) } : r;
  } catch (e) {
    if (e && typeof e.message === 'string') e.message = maskSecrets(e.message, plan);
    throw e;
  }
}

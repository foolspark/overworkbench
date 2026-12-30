// v2/core/spec/report/measure.js — 需求規格的量測彙總（CC-99，純函式＋回填）：每次 AI 呼叫（run.calls，pipeline 的 ai() 記）→ 每步彙總 → 整份 run 彙總，
// 加上開發結束後回填的結果（run.outcome：規格缺口數、回歸數），匯出 csv 做跨 run 比較（metrics-cli.js）。給日後省 token、提升品質、降低耗時的優化用。
// CC-99 之前的紀錄沒有 run.calls：退回各步的 steps.*.calls（只有 in／out，快取分項、模型等記 null），被重跑清掉的呼叫找不回來。
import path from 'node:path';
import { parseIssues, readAllText } from '../../issues.js';

const list = (a) => (Array.isArray(a) ? a : []);
const STEP_IDS = ['classify', 'scan', 'ask', 'plan', 'spec'];
const TOKEN_KEYS = ['input', 'cacheRead', 'cacheWrite', 'output'];

/** 這筆 run 的每次呼叫；舊紀錄從 steps.*.calls 轉成同形 */
export function callsOf(run) {
  if (Array.isArray(run?.calls)) return run.calls;
  return Object.entries(run?.steps || {}).flatMap(([step, st]) => list(st?.calls).map((c) => ({
    at: c.at, ms: c.ms, step, kind: c.kind, ...(c.agent ? { agent: c.agent } : {}), tools: c.tools, model: null, effort: null, promptChars: null,
    input: null, cacheRead: null, cacheWrite: null, output: c.out ?? null, turns: c.turns ?? null, toolCalls: null, cost: c.cost ?? null, attempt: 0,
  })));
}

// 一組呼叫 → 合計；數字是 null（runner 沒回報）的不加、另記 unknown 次數
function sumCalls(cs) {
  const s = { calls: cs.length, failed: 0, ms: 0, wallMs: 0, cost: 0, turns: 0, toolCalls: 0, promptChars: 0, unknown: 0 };
  for (const k of TOKEN_KEYS) s[k] = 0;
  let start = Infinity, end = -Infinity;
  for (const c of cs) {
    if (c.error) s.failed++;
    s.ms += c.ms || 0;
    const t = Date.parse(c.at);
    if (Number.isFinite(t)) { start = Math.min(start, t); end = Math.max(end, t + (c.ms || 0)); }
    if (Number.isFinite(c.cost)) s.cost += c.cost;
    for (const k of ['turns', 'toolCalls', 'promptChars', ...TOKEN_KEYS]) if (Number.isFinite(c[k])) s[k] += c[k];
    if (!c.error && !Number.isFinite(c.cacheRead)) s.unknown++;
  }
  s.wallMs = Number.isFinite(start) ? end - start : 0;
  s.cost = Math.round(s.cost * 10000) / 10000;
  return s;
}

/** 每步彙總：呼叫數、失敗、重試、耗時（呼叫加總與牆鐘）、花費、token 分項、回合、工具呼叫、提示詞長度 */
export function stepSummaries(run) {
  const cs = callsOf(run);
  return Object.fromEntries(STEP_IDS.map((id) => [id, { ...sumCalls(cs.filter((c) => c.step === id)), retries: run?.retries?.[id] || 0 }]));
}

const fixesOf = (rv) => list(rv?.fixes);
/** 整份 run 彙總：合計＋流程指標（輪數、AC 數、題數、補問與補掃、審查找到的 fix／escape）＋回填的開發結果 */
export function runSummary(run) {
  const cs = callsOf(run), steps = stepSummaries(run);
  const plan = run?.steps?.plan || {}, spec = run?.steps?.spec || {}, rounds = list(spec.rounds);
  const specFixes = rounds.flatMap((x) => fixesOf(x.review));
  const o = run?.outcome || {};
  return {
    id: run?.id, ticket: run?.input?.ticketId || '', project: run?.input?.project || '', createdAt: run?.createdAt || '', status: run?.status || '',
    mode: run?.input?.mode || '', review: run?.input?.review || 'standard', cross: run?.input?.cross?.agent || '',
    models: [...new Set(cs.map((c) => c.model).filter(Boolean))].join('+'),
    ...sumCalls(cs), retries: Object.values(run?.retries || {}).reduce((a, b) => a + b, 0),
    askRounds: run?.askRound || 0, questions: list(run?.questions).length, decisions: list(run?.decisions).length,
    assumed: list(run?.decisions).filter((d) => d?.assumed).length,
    backfills: run?.backfills || 0, gapScans: cs.filter((c) => c.kind === '2／補掃' && !c.error).length,
    planFixes: fixesOf(plan.review).length, planEscapes: list(plan.out?.escapes).length,
    specRounds: rounds.length, specBlockers: specFixes.filter((f) => f?.severity !== 'minor').length, specMinor: specFixes.filter((f) => f?.severity === 'minor').length,
    specEscapes: list(spec.escapes).length, passed: typeof spec.passed === 'boolean' ? spec.passed : null,
    reqs: list(spec.out?.requirements).length, acs: list(spec.out?.acceptance).length, slices: list(spec.out?.slices).length,
    adjustments: list(run?.adjustments).length,
    gaps: Number.isFinite(o.gaps) ? o.gaps : null, regressions: Number.isFinite(o.regressions) ? o.regressions : null,
    devCalls: o.dev?.calls ?? null, devCacheWrite: o.dev?.cacheWrite ?? null, devOutput: o.dev?.output ?? null, devTotal: o.dev?.total ?? null, devActiveMs: o.dev?.activeMs ?? null,
    steps,
  };
}

// ── csv（跨 run 比較）──────────────────────────────
const cell = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (cols, rows) => '﻿' + [cols.join(','), ...rows.map((r) => cols.map((k) => cell(r[k])).join(','))].join('\r\n') + '\r\n'; // BOM：Excel 才認得中文

export const RUN_COLS = ['id', 'ticket', 'project', 'createdAt', 'status', 'mode', 'review', 'cross', 'models', 'calls', 'failed', 'retries', 'ms', 'wallMs', 'cost',
  'input', 'cacheRead', 'cacheWrite', 'output', 'turns', 'toolCalls', 'promptChars', 'unknown', 'askRounds', 'questions', 'decisions', 'assumed', 'backfills', 'gapScans',
  'planFixes', 'planEscapes', 'specRounds', 'specBlockers', 'specMinor', 'specEscapes', 'passed', 'reqs', 'acs', 'slices', 'adjustments', 'gaps', 'regressions',
  'devCalls', 'devCacheWrite', 'devOutput', 'devTotal', 'devActiveMs'];
const STEP_COLS = ['calls', 'retries', 'ms', 'cost', 'cacheWrite', 'output'];
/** 一列一筆 run；每步再展開 <步驟>_calls／_retries／_ms／_cost／_cacheWrite／_output */
export function runsCsv(runs) {
  const cols = [...RUN_COLS, ...STEP_IDS.flatMap((s) => STEP_COLS.map((k) => `${s}_${k}`))];
  return toCsv(cols, list(runs).map((run) => {
    const s = runSummary(run);
    for (const id of STEP_IDS) for (const k of STEP_COLS) s[`${id}_${k}`] = s.steps[id][k];
    return s;
  }));
}
export const CALL_COLS = ['run', 'ticket', 'at', 'step', 'kind', 'agent', 'adj', 'attempt', 'model', 'effort', 'tools', 'promptChars', 'input', 'cacheRead', 'cacheWrite', 'output', 'turns', 'toolCalls', 'ms', 'cost', 'error'];
/** 一列一次呼叫 */
export const callsCsv = (runs) => toCsv(CALL_COLS, list(runs).flatMap((run) => callsOf(run).map((c) => ({ ...c, run: run.id, ticket: run.input?.ticketId || '' }))));

// ── 開發結束後回填（usage-cli.js 在全自動開發收尾時呼叫）──────────
const norm = (p) => { const r = path.resolve(String(p || '')); return process.platform === 'win32' ? r.toLowerCase() : r; };
/** 同專案同編號最新的一筆 run（runs 由 store.listRuns 給，新的在前）；報告在 worktree 裡時 project 傳主專案 */
export const findSpecRun = (runs, ticket, project) => list(runs).find((r) => r?.input?.ticketId === ticket && norm(r.input.project) === norm(project)) || null;

/** ISSUES.md 裡該編號那一行「待確認」中 GAP-<n> 開頭的題數＝開發時回報的規格缺口數；沒有檔或沒有那一行回 null */
export function gapCount(project, ticket) {
  const text = readAllText(project); // 結案後可能已搬進 ISSUES-archive.md
  if (text === null) return null;
  const it = parseIssues(text).find((x) => x.id === ticket);
  return it ? list(it.asks).filter((a) => /^GAP-\d+/.test(String(a?.text || ''))).length : null;
}

/** 回填 run.outcome：gaps 沒給就用 gapCount、regressions 沒給就沿用上次；dev 是開發那一輪的用量合計（usage.js collectRun 的 total） */
export function applyOutcome(run, { gaps, regressions, dev } = {}, now = new Date()) {
  const prev = run.outcome || {};
  run.outcome = {
    at: now.toISOString(),
    gaps: Number.isFinite(gaps) ? gaps : (prev.gaps ?? null),
    regressions: Number.isFinite(regressions) ? regressions : (prev.regressions ?? null),
    ...(dev ? { dev } : prev.dev ? { dev: prev.dev } : {}),
  };
  return run.outcome;
}

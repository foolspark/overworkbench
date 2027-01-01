// v2/core/spec/flow/pipeline.js — 流程引擎：依教學報告的個人版流程自動串接五步，依模式決定在哪裡停下來等人（T-015）。
//   classify「分類」（AI，無工具）→ scan「詳細掃描」（AI：影響分析〔T-033：4 角度平行＋合併〕、事實查核、how／why；程式撈路徑歷史）
//   → ask「一次問完」（掃描的題＋和舊決策衝突的題為第 1 輪，之後 AI 依答案追問，直到 done 或到輪數上限）
//   → plan「草案與審查」（AI：草案 → 全新提示詞自我審查 → 必要時修訂）→ spec「寫出規格」（程式檢查、寫 Markdown）
// 第 4、5 步自己不出題：自我審查找到的漏問（escapes）與 spec 裡信心「低」的假設，退回第 3 步補問（題目都是必答），
// 答完接回原步驟照答案修訂；漏問照樣記成流程缺陷（escapes.jsonl）。auto 沒人可問、或補問用完 MAX_BACKFILL 次，才照建議寫成低信心假設。
// 模式（第 3 步）：step＝每輪有題就停，可以回頭的題先選好預設；gate＝只停不能回頭／會擋住需求的題；auto＝不停，不能回頭的題照建議標未確認。
// 第 4 步：step 與 gate 停一次給人看文件（continue；帶補充重跑以目前草案為底修訂），auto 不停。
import fs from 'node:fs';
import path from 'node:path';
import * as S from './schemas.js';
import * as P from './prompts.js';
import { lintSpec, baseFiles, lintOutline, renderSpec, renderOutline, confirmMessage, changelogLines, stripDigest } from './render.js';
import { mustAnswer, normalizeQuestions, decide, renumber, orderDecisions, goalDecision } from '../../brief.js';
import { gitInfo, recentLog, traceSource, versionTable, pathHistory, resolveCommit, shortHash } from '../git.js';
import { resolveBase, rewriteBase, judgeOutcome, judgeSummary } from './rebase.js';
import { randomUUID } from 'node:crypto';
import { addCost, addTokens } from '../cost.js';
import { readPrefix } from './prefix.js';
import { readAllText } from '../../issues.js';
import { recallOf } from './recall.js';
import { mergeReviews, mergeQuestions, tagBy } from './cross.js';
import { withTempIds, applyPatch, restoreLost, xrefSpec } from './patch.js';

// sub＝這一步在做什麼（步驟列副標）；stage＝對應原版流程的階段；asks＝這一步可能停下來問人（沒有的＝完全由 AI 跑，卡片標色）
export const STEPS = [
  { id: 'classify', label: '分類', sub: '重述、拆成需求條目', stage: '0–1 Ticket／分類' },
  { id: 'scan', label: '詳細掃描', sub: '影響地圖、現在怎麼運作、為什麼長這樣', stage: '2 影響分析' },
  { id: 'ask', label: '一次問完', sub: '依答案追問，直到沒有要人決定的事', stage: '3 問答迴圈', asks: true },
  { id: 'plan', label: '草案與審查', sub: '企劃大綱、自我審查、修訂（要人決定的事退回第 3 步補問）', stage: '4–5 Plan 草案與定案' },
  { id: 'spec', label: '寫出規格', sub: '細分 AC 與切片、檢查與審查迴圈、寫出 Markdown', stage: '6 Specs & Trace' },
];
export const DEFAULT_ASK_ROUNDS = 8; // 追問輪數上限的預設（T-015 D16：建議 5～15，可填 1～30）
export const askRoundsOf = (v) => (Number.isInteger(v) && v >= 1 && v <= 30 ? v : DEFAULT_ASK_ROUNDS);
const MINUTES = { classify: 4, scan: 25, ask: 12, plan: 30, spec: 30, judge: 10 }; // 每次呼叫的逾時（分鐘）；judge＝重審判讀（T-027）
export const JUDGE_INTERRUPTED = '判讀中斷（伺服器重啟）';
export const MAX_SPEC_REVIEWS = 3; // 第 5 步自我審查最多幾次（T-016 D10：修訂最多 2 次，最後一次一定是審查）
// 第 5 步一輪算通過（T-016 R3、T-020 R1、T-024 R3）：沒有 blocker 的 fix、程式檢查沒有 ok:false；
// minor、warn、漏問、清單沒過、canStart:false 不算不過；沒有 severity 的舊紀錄當 blocker
// 邊界審查只找真實輸入會出錯的地方（CC-66）：用 haiku 同時跑幾次再合併，次數看審查深度（CC-69，依據 docs/specs/T-024_evidence/CC-68c-haiku-15runs.md）
export const EDGE_MODEL = 'haiku';
// 第 2 步的事實查核、補掃照表單的模型、不設回合上限（CC-119：CC-106 改 Sonnet 後 T-022 事實查核只查 4 條、spec 邊界覆蓋變窄；
// 掃描品質決定整份 spec，省下的錢不值得）。影響分析（T-033）改成 4 個角度平行唯讀掃描再合併：表單選 haiku 以外時角度與合併固定
// Sonnet、effort high（D1、D2、D5）；表單選 haiku（試跑）時角度照表單、不帶 effort，合併仍是 Sonnet high（D11）；都不設回合上限
export const SCAN_ANGLE_MODEL = 'sonnet';
export const SCAN_ANGLE_EFFORT = 'high';
export const MAX_BACKFILL = 3; // 每筆最多退回第 3 步補問幾次（同一件事只問一次）
export const EDGE_RUNS = { simple: 1, standard: 5, detail: 10 };
const edgeRunsOf = (run) => EDGE_RUNS[run.input.review] || EDGE_RUNS.standard;
export const isBlocker = (f) => f?.severity !== 'minor';
// T-024 R3、D1：清單與 canStart 只顯示、不擋（同一個問題常同時讓 blocker、清單、canStart 都沒過）
export const roundPass = (review, lint) => !list(review?.fixes).some(isBlocker) && !list(lint).some((l) => !l.ok);
// 掃描產物段落（T-020 R2、D3）：修訂改不到，審查不准針對；target 寫到這些段落名的 fix 一律降成 minor 並標 scanSection
export const SCAN_SECTIONS = ['收件', '現在怎麼運作', '為什麼長這樣', '和舊決策的衝突', '結構事實', '專案管線連帶', '測試可行性', '相關測試', '文件和程式不一致'];
export const downgradeScan = (fixes) => list(fixes).map((f) => (SCAN_SECTIONS.some((s) => String(f?.target ?? '').includes(s)) ? { ...f, severity: 'minor', scanSection: true } : f));
// CC-107：第 5 步要在 3 輪內收斂。12-08～12-17 的 8 筆全在第 3 輪沒過：第 1 輪 blocker 26～108 件、約八成是邊界審查重複報同一件事，
// 第 2、3 輪又一直挑新問題。target 裡的編號（需求 R、驗收 AC、切片 S、基準線 B、決策 D）用來去重與判斷範圍
const ID_RE = /(?<![A-Za-z0-9])(?:AC\d+(?:\.\d+)?|[RSBD]\d+)(?![0-9])/g;
export const refIds = (t) => [...new Set(String(t ?? '').match(ID_RE) || [])];
export const EDGE_MAX = 8; // 邊界審查併進第 1 輪的 blocker 最多幾條
// 邊界審查的 blocker 以 target 第一個編號（沒有編號用 target 原文）分組：主審查已列過的組不收、一組留一條，
// 越多次邊界審查報到的組排越前面，最多 EDGE_MAX 條。回傳 { kept, dropped }
export function trimEdges(mainFixes, edgeFixes, max = EDGE_MAX) {
  const keyOf = (f) => refIds(f?.target)[0] || String(f?.target ?? '').trim() || String(f?.problem ?? '').trim().slice(0, 40);
  const taken = new Set(list(mainFixes).filter(isBlocker).map(keyOf));
  const groups = new Map();
  for (const f of list(edgeFixes)) {
    const k = keyOf(f);
    if (taken.has(k)) continue;
    if (!groups.has(k)) groups.set(k, { f, n: 0 });
    groups.get(k).n++;
  }
  const kept = [...groups.values()].sort((a, b) => b.n - a.n).slice(0, max).map((g) => g.f);
  return { kept, dropped: list(edgeFixes).length - kept.length };
}
// 第 2 輪起（touched 是陣列）的 blocker 只留三種：again 有寫（上一輪的沒修好）、target 碰到上一輪 blocker 的條目、碰到這次改到的條目；
// 其他新發現降成 minor 並標 late（列成 💡、不交修訂、不擋通過）。改到的暫時編號與文字欄對到段落名
const TOUCH_WORD = { X: '不做什麼', M: '影響地圖', H: '假設', title: '標題', summary: '摘要', commitExample: 'commit' };
export function scopeLate(fixes, { prior, touched } = {}) {
  if (!Array.isArray(touched)) return list(fixes);
  const ids = new Set([...touched, ...list(prior).flatMap((p) => refIds(p?.target))]);
  const words = touched.map((t) => TOUCH_WORD[t] || (/^[XMH]\d+$/.test(t) ? TOUCH_WORD[t[0]] : '')).filter(Boolean);
  const texts = list(prior).map((p) => String(p?.target ?? '').trim()).filter((s) => s.length >= 2);
  const inScope = (f) => {
    const t = String(f?.target ?? '').trim();
    return !!String(f?.again ?? '').trim() || refIds(t).some((id) => ids.has(id)) || (t && (words.some((w) => t.includes(w)) || texts.some((p) => t.includes(p) || p.includes(t))));
  };
  return list(fixes).map((f) => (isBlocker(f) && !inScope(f) ? { ...f, severity: 'minor', late: true } : f));
}
const ADJUST_STEPS = ['ask', 'plan', 'spec']; // 調整時重跑的步驟（分類、掃描保留）
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const idx = (id) => STEPS.findIndex((s) => s.id === id);
// 一步總共花的時間（毫秒）：重跑、修訂前累加的 spentMs，加上目前這次跑過的那段；沒有 endedAt（停在等回覆、被取消）算到最後一筆 log
export const spentMs = (st) => {
  const a = Date.parse(st?.startedAt || '');
  if (!a) return st?.spentMs || 0;
  const b = Date.parse(st.endedAt || '') || st.log?.at(-1)?.t || a;
  return (st.spentMs || 0) + Math.max(0, b - a);
};
// 外部 CLI 的錯誤輸出會帶終端色碼（例如 gemini 的 \x1b[31m），進 log 前去掉，否則畫面上是「[31m」這類亂碼
export const stripAnsi = (s) => String(s ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '');
const carryMs = (st) => { const ms = spentMs(st); return ms ? { spentMs: ms } : {}; };
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const md = (d = new Date()) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const list = (a) => (Array.isArray(a) ? a : []);
// 事實查核的結果套回掃描：錯或不確定、有寫正確內容的才取代原文；index 超出範圍或欄位不對的丟掉。回收下來的查核清單
const FC_FIELD = { fact: 'facts', impact: 'impacts', question: 'questions', test: 'tests', structure: 'structure', sync: 'projectSync', testability: 'testability' };
// CC-102 四類必查事實（掃描欄位）與事實查核 correct 取代的欄位
const SCAN_MUST = ['tests', 'structure', 'projectSync', 'testability'];
const FC_TEXT = { test: 'guards', structure: 'fact', sync: 'files', testability: 'precedent' };
export function applyFactChecks(out, checks) {
  const kept = [];
  for (const c of list(checks)) {
    const arr = list(out[FC_FIELD[c?.target]]), x = arr[c?.index];
    if (!x || typeof x !== 'object' || !['對', '錯', '不確定'].includes(c.verdict)) continue;
    const correct = String(c.correct ?? '').trim(), evidence = String(c.evidence ?? '').trim();
    kept.push({ target: c.target, index: c.index, claim: String(c.claim ?? ''), verdict: c.verdict, correct, evidence });
    if (c.verdict === '對' || !correct) continue;
    if (c.target === 'fact') Object.assign(x, { answer: correct, ...(evidence ? { evidence } : {}) });
    else if (c.target === 'impact') Object.assign(x, { finding: correct, confidence: c.verdict === '錯' ? '高' : '低' });
    else if (FC_TEXT[c.target]) x[FC_TEXT[c.target]] = correct;
    else {
      x.background = correct;
      const opts = list(c.options).filter((o) => o && String(o.key ?? '').trim() && String(o.text ?? '').trim());
      if (opts.length) x.options = opts.map((o) => ({ key: String(o.key).trim(), text: String(o.text).trim(), recommended: !!o.recommended }));
    }
  }
  return kept;
}
// 取消＝外部 signal 已 abort 而且錯誤是 ABORTED；ABORTED 但 signal 沒 abort（runner 自己逾時）算失敗（角度與合併共用）
const isCancel = (e, signal) => signal?.aborted === true && e?.code === 'ABORTED';
// T-033：4 角度掃描的合併、串接備援與單一角度標記（都是純函式，不改輸入）
const SCAN_ARRAYS = Object.keys(S.SCAN.properties).filter((k) => S.SCAN.properties[k].type === 'array');
// 合併、只有 1 個角度成功、程式串接備援三條路徑共用：補齊陣列鍵、singleAngle 轉布林、questions 依最終順序重編 id、每題 recommended 只留第一個
export function normalizeMerged(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = { ...r };
  for (const k of SCAN_ARRAYS) out[k] = list(r[k]).map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? { ...x } : x));
  for (const k of ['impacts', 'facts']) out[k] = out[k].map((x) => ({ ...(x && typeof x === 'object' ? x : {}), singleAngle: x?.singleAngle === true }));
  out.questions = out.questions.map((qn, i) => {
    let seen = false;
    const options = list(qn?.options).map((o) => { const rec = o?.recommended === true && !seen; if (rec) seen = true; return { ...o, recommended: rec }; });
    return { ...qn, id: `Q${i + 1}`, options };
  });
  return out;
}
// 合併失敗的備援：各角度結果照順序串接，重複的保留第一筆；非陣列欄位取第一個成功角度的值
export function concatScans(outs) {
  const os = list(outs).filter((o) => o && typeof o === 'object');
  const t = (v) => String(v ?? '').trim();
  const keyOf = { impacts: (x) => `${t(x?.where)}\u0000${t(x?.finding)}`, facts: (x) => (x?.where !== undefined || x?.finding !== undefined ? `${t(x.where)}\u0000${t(x.finding)}` : `${t(x?.q)}\u0000${t(x?.answer)}`), questions: (x) => t(x?.question) };
  const res = {};
  for (const k of SCAN_ARRAYS) {
    const seen = new Set(), kf = keyOf[k] || ((x) => JSON.stringify(x));
    res[k] = [];
    for (const o of os) for (const x of list(o[k])) { const key = kf(x); if (!seen.has(key)) { seen.add(key); res[k].push(x); } }
  }
  for (const o of os.slice(0, 1)) for (const k of Object.keys(o)) if (!SCAN_ARRAYS.includes(k)) res[k] = o[k];
  return res;
}
// 事實查核前：singleAngle 為 true 的項目穩定排到前面
export function orderSingleAngle(out) {
  const o = { ...(out || {}) };
  for (const k of ['facts', 'impacts']) { const a = list(o[k]); o[k] = [...a.filter((x) => x?.singleAngle === true), ...a.filter((x) => x?.singleAngle !== true)]; }
  return o;
}
// 事實查核後：拿掉項目上的 singleAngle，回傳它們在最終陣列的位置
export function stripSingleAngle(out) {
  const o = { ...(out || {}) }, singleAngle = { facts: [], impacts: [] };
  for (const k of ['facts', 'impacts']) o[k] = list(o[k]).map((x, i) => { const { singleAngle: s, ...rest } = x || {}; if (s === true) singleAngle[k].push(i); return rest; });
  return { out: o, singleAngle };
}
// 交叉審查（T-014）：run.input.cross＝{ agent: 第二家, primary: 送出當下的主 AI }；停用（off）後回 null
const crossOf = (run) => (run.input.cross?.agent && !run.input.cross.off ? { primary: run.input.cross.primary || 'main', agent: run.input.cross.agent } : null);
const trimQ = (q) => String(q?.question ?? '').trim();
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, '-').replace(/\s+/g, ' ').replace(/^[.\s-]+|[.\s]+$/g, '').slice(0, 40);

export function newRun(store, input) {
  return {
    id: store.newId(), createdAt: new Date().toISOString(),
    input: {
      raw: String(input.raw || ''), source: input.source || {}, project: input.project,
      ticketId: input.ticketId, mode: input.mode, model: input.model || 'default', owner: input.owner || '',
      maxAskRounds: askRoundsOf(input.maxAskRounds), // 追問輪數上限（T-015 R2b）
      // 從上一段（需求簡報／需求問答）帶來的 brief（T-007 R9）；沒帶就沒有這個欄位，和改動前同形
      ...(input.brief ? { brief: input.brief } : {}),
      // 交叉審查（T-014 R2）：沒勾＝沒有這個欄位，和改動前同形
      // 審查深度（CC-69）：simple｜detail 才記；沒帶或 standard＝沒有這個欄位（照標準跑），和改動前同形
      ...(input.review === 'simple' || input.review === 'detail' ? { review: input.review } : {}),
      ...(input.cross?.agent ? { cross: { agent: String(input.cross.agent), primary: String(input.cross.primary || '') } } : {}),
    },
    status: 'running', waiting: null, error: null,
    steps: Object.fromEntries(STEPS.map((s) => [s.id, { status: 'pending', log: [] }])),
    questions: [], decisions: [], reply: '', notes: [], result: null, cost: 0,
  };
}

// 前綴：專案有設定（docs/specs/.ticket-prefix，CC-49）就用它，沒有就是 T-。只認同前綴的號：docs/specs/ 的 <前綴>-<數字>_*.md、
// ISSUES.md 的 <前綴>- 待辦、taken（同專案還沒移除的 run 編號）取最大號往下編；都沒有就從 <前綴>-001 開始
export function suggestTicketId(project, { taken = [] } = {}) {
  const pre = readPrefix(project) || 'T';
  let names = [];
  try { names = fs.readdirSync(path.join(project, 'docs', 'specs')); } catch { /* */ }
  let max = 0;
  for (const n of names) { const m = n.match(new RegExp(`^${pre}-(\\d+)[_.-]`)); if (m) max = Math.max(max, +m[1]); }
  // ISSUES.md 的同前綴待辦也算：hook 會叫 Claude 照前綴往下編，不看的話新 spec 會撞到不相干的待辦
  const issues = readAllText(project) || ''; // 含 ISSUES-archive.md 的已結案條目，編號才不會撞
  for (const m of issues.matchAll(new RegExp(`^\\s*-\\s*\\[.\\]\\s*${pre}-(\\d+)\\b`, 'gim'))) max = Math.max(max, +m[1]);
  // 還在跑、在等回答的 run 還沒寫出 spec 檔和 ISSUES.md 那一行，不算的話同專案並行時會拿到同一號
  for (const t of taken) { const m = String(t || '').match(new RegExp(`^${pre}-(\\d+)$`, 'i')); if (m) max = Math.max(max, +m[1]); }
  return `${pre}-${String(max + 1).padStart(3, '0')}`;
}

// 題目正規化、一題 → 一筆決策、重編 D 編號：搬到 core/brief.js 與需求問答面板版共用（T-007），這裡重新匯出
export { normalizeQuestions, decide, renumber };

// 和舊決策衝突（T-015 R1b）→ 第 1 輪一定要問的題（不能回頭、擋住那條需求）
// 有 after 時題卡上下對照舊決策與新設計（diff），題目只問選哪一版；有 merge 時多一個融合選項。舊紀錄沒有 after 照舊寫成一句
// 建議由掃描的 AI 依優劣挑（recommend＋recommendWhy，CC-117）；沒給、或選了不存在的融合，就照實不標建議（以前寫死 A，32% 被改選）
export const conflictQuestions = (conflicts) => list(conflicts).filter((c) => c && (c.decision || c.change)).map((c) => {
  const t = (v) => String(v || '').trim();
  const decision = t(c.decision), source = t(c.source) || '出處不明', change = t(c.change), after = t(c.after), merge = t(c.merge);
  const pick = t(c.recommend), why = t(c.recommendWhy);
  return {
    kind: '判斷', askWho: '自己',
    question: after ? `這次的需求和舊決策衝突（${source}），要照哪一版？` : `這次的需求和舊決策衝突：「${decision}」（${source}）。${change}——舊決策的部分要保留嗎？`,
    background: `詳細掃描從紀錄找到的衝突；影響 ${c.req || '—'}${after && change ? `。${change}` : ''}`,
    ...(after ? { diff: { before: decision, after, source, req: t(c.req) } } : {}),
    blocks: [String(c.req || 'spec')], reversible: false, cost: '默默推翻舊決策，之後找不到為什麼改',
    options: [
      { key: 'A', text: '照這次的需求改，舊決策作廢', recommended: pick === 'after' },
      { key: 'B', text: '保留舊決策，這次的需求配合調整', recommended: pick === 'keep' },
      ...(merge ? [{ key: 'C', text: `融合：${merge}`, recommended: pick === 'merge' }] : []),
    ],
    recommendWhy: why,
    default: '',
  };
});

// ── 基準 commit 與版號（T-027 S1）──────────────────────────────
// 下一個調整版號 v1.<n>：n＝不是 rebaseOnly 的 adjustments 筆數＋1（只換基準不佔版號，R21）
const minorOf = (run) => list(run?.adjustments).filter((a) => !a?.rebaseOnly).length + 1;
export const nextMinor = (run) => `v1.${minorOf(run)}`;
// 取消調整時要不要刪掉 versions（R21）：快照的 hadVersions===false 才刪；升級前的舊快照沒有 hadVersions，照舊判斷（versions 只有一筆、adjustments 是空的）
export const dropVersionsOnCancel = (base, run) => (base?.hadVersions === undefined ? list(run.versions).length === 1 && !list(run.adjustments).length : base.hadVersions === false);

// 寫檔用的基準（R2、D11）→ { head: 檔頭用短碼（非 git 是 ''）, full: 完整 hash|null, dirty, baseLost? }。依序：
// (1) 重審（adjusting.kind==='重審'）→ adjusting.rebase.to；(2) 其他調整 full===true → 當下 HEAD；
// (3) 其他（一般調整、寫回、新寫出的 spec）→ resolveBase 的原基準，dirty 記 false。原基準解析不到時 git 專案退回當下 HEAD 並標 baseLost。
// 調整進行中 steps.spec 已重置，markdown 備援改看調整前快照的 steps.spec。出問題時讓這裡一律回 current() 就回到舊行為
export async function baseFor(run, project = run?.input?.project) {
  const a = run.adjusting;
  const current = async () => {
    const g = await gitInfo(project);
    if (!g.isRepo) return { head: '', full: null, dirty: false };
    const full = await resolveCommit(project, 'HEAD');
    return { head: g.head, full, dirty: g.dirty };
  };
  const at = async (rev) => {
    const full = await resolveCommit(project, rev);
    return full ? { head: (await shortHash(project, full)) || full.slice(0, 7), full, dirty: false } : null;
  };
  const lost = async () => { const c = await current(); return c.full ? { ...c, baseLost: true } : c; };
  if (a?.kind === '重審') return (await at(a.rebase?.to)) || lost();
  if (a?.full === true) return current();
  // 新寫出的 spec 沒有 result 也沒有 markdown → resolveBase 找不到基準 → 當下 HEAD（和改動前相同）
  const view = a?.base?.steps?.spec ? { ...run, steps: { ...run.steps, spec: a.base.steps.spec } } : run;
  const r = await resolveBase(view, project);
  return (r.hash && (await at(r.hash))) || lost();
}

export function createEngine({ store, runClaude, emit = () => {} }) {
  const active = new Map(); // runId → AbortController

  // 引擎唯一的存檔出口（T-039 AC3.6）：整份存檔前先保留磁碟上的 devCost（usage-cli 會在引擎之外寫它）；opts.noSync＝推播帶 noSync，opts.silent＝只存不推播
  const save = (run, opts = {}) => {
    store.mergeDevCost?.(run);
    store.saveRun(run);
    if (!opts.silent) emit({ type: 'run', run, ...(opts.noSync ? { noSync: true } : {}) });
  };
  const log = (run, stepId, e) => {
    const st = run.steps[stepId];
    st.log.push({ t: Date.now(), ...e, ...(typeof e.text === 'string' ? { text: stripAnsi(e.text) } : {}) });
    if (st.log.length > 300) st.log.splice(0, st.log.length - 300);
    emit({ type: 'log', runId: run.id, step: stepId, line: st.log[st.log.length - 1] });
  };
  // 簡易版本（T-022 R4）：存檔失敗只記一次 log，不擋流程
  const verFailed = new Set();
  const snap = (run, step, label, data, patch) => {
    if (!data || !store.saveVersion) return;
    try { store.saveVersion(run, { step, label, data, ...(patch ? { patch } : {}) }); } catch (e) {
      if (verFailed.has(run.id)) return;
      verFailed.add(run.id);
      log(run, step, { kind: 'info', text: `存版本失敗：${String(e?.message || e)}` });
    }
  };
  // 重試次數（CC-99 量測）：按重試、重跑某一步、重試第二家各算一次；不隨重跑清掉，之後的呼叫記成第幾次重試（attempt）
  const bumpRetry = (run, step) => { run.retries = { ...run.retries, [step]: (run.retries?.[step] || 0) + 1 }; };
  const pause = (run, kind, step) => { run.status = 'waiting'; run.waiting = { kind, step }; run.steps[step].status = 'waiting'; };
  // 交叉審查的第二家失敗（T-014 R8）：不論模式都停在當下，等人選停用第二家或重試；錯誤文字已由 runBackground 遮過金鑰
  const PAUSE = Symbol('cross-pause');
  const GAP = Symbol('gap-scan'); // 第 3 步缺事實、退回第 2 步補掃（CC-94）
  const pauseCross = (run, step, e) => {
    pause(run, 'cross', step);
    run.waiting.error = stripAnsi(e?.message || e).slice(0, 500);
    log(run, step, { kind: 'info', text: `第二家（${run.input.cross?.agent}）失敗，停下來等你選：${run.waiting.error}` });
  };

  // agent（T-014）：交叉審查的第二家；沒給＝照舊由背景設定挑，呼叫參數和改動前相同
  async function ai(run, stepId, prompt, schema, { tools, signal, agent, model, maxTurns, effort }) {
    log(run, stepId, { kind: 'info', text: `${agent ? `第二家（${agent}）` : ''}${tools === 'readonly' ? '呼叫 claude（唯讀：Read／Glob／Grep）…' : '呼叫 claude（不給工具）…'}` });
    const t0 = Date.now();
    const kind = (String(prompt).match(/^［步驟 (\d)／([^］]*)］/) || []).slice(1).join('／') || stepId;
    const asked = model || run.input.model;
    // CC-99 量測：每次呼叫（含失敗、取消）記進 run.calls；它不隨重跑清掉，重做的花費與重試次數才看得到（彙總在 core/spec/report/measure.js）
    const measure = (r, err) => (run.calls ||= []).push({
      at: new Date(t0).toISOString(), ms: Date.now() - t0, step: stepId, kind, ...(agent ? { agent } : {}), tools,
      model: r?.model || asked || 'default', effort: effort || 'default', promptChars: String(prompt).length,
      input: r?.usage?.input ?? null, cacheRead: r?.usage?.cacheRead ?? null, cacheWrite: r?.usage?.cacheWrite ?? null, output: r?.usage?.output ?? r?.tokens?.out ?? null,
      tokensIn: r?.tokens?.in ?? null, // 輸入總數（含快取）：沒有 usage 分項的 runner（codex）靠它算合計（spec-cost-map flowCost）
      turns: r?.turns ?? null, toolCalls: r?.toolCalls ?? null, cost: r?.cost ?? null, attempt: run.retries?.[stepId] || 0, ...(run.adjusting ? { adj: curAdj(run) } : {}),
      ...(err ? { error: err.code === 'ABORTED' ? 'aborted' : stripAnsi(err.message || err).slice(0, 200) } : {}),
    });
    let r;
    try {
      r = await runClaude({
        prompt, schema, cwd: run.input.project, model: asked, tools, signal, ...(maxTurns ? { maxTurns } : {}), ...(effort ? { effort } : {}),
        timeoutMs: MINUTES[stepId] * 60000, onEvent: (e) => log(run, stepId, e),
        ...(agent ? { agent } : {}),
      });
    } catch (e) {
      measure(e?.code === 'MAX_TURNS' ? e : null, e);
      if (e?.code === 'MAX_TURNS') {
        addCost(run.steps[stepId], e.cost); addCost(run, e.cost); // 回合用完也花了錢
        if (e.tokens) { addTokens(run.steps[stepId], e.tokens); addTokens(run, e.tokens); } // token 也要記（T-039 AC3.1）；沒回報（null）就不動
      }
      throw e;
    }
    measure(r);
    const st = run.steps[stepId];
    // cost:null（codex／gemini）＝不知道費用：記 costUnknown、不加成 0（#124）
    addCost(st, r.cost); st.turns = (st.turns || 0) + (r.turns || 0);
    addCost(run, r.cost);
    addTokens(st, r.tokens); addTokens(run, r.tokens); // gemini 沒回報 token（tokens 缺席）＝記 tokensUnknown
    // CC-62：每次呼叫各記一筆給開發者查用量（tools/spec-calls.mjs 讀），不進一般介面；種類取提示詞開頭的「步驟號／名稱」
    (st.calls ||= []).push({ at: new Date(t0).toISOString(), ms: Date.now() - t0, kind, ...(agent ? { agent } : {}), tools, turns: r.turns || 0, in: r.tokens?.in ?? null, out: r.tokens?.out ?? null, cost: r.cost ?? null });
    return r.data;
  }

  // T-033：影響分析＝4 個角度平行唯讀掃描（各記一筆量測）→ 2 個以上成功就合併一次（不給工具；失敗改程式串接）、只有 1 個就直接用；
  // 全部失敗丟第一個角度的原始錯誤（B5），取消照樣中止（B12）。回傳 normalizeMerged 後的 SCAN 物件（impacts／facts 項目帶 singleAngle 布林）
  async function scanAngles(run, signal) {
    const g = run.git || {};
    const ctx = { gitLog: g.isRepo ? await recentLog(run.input.project) : '', head: g.head, recall: recallOf(store, run.input.project) };
    const trial = run.input.model === 'haiku'; // D11：表單選 haiku（試跑）時角度照表單、不帶 effort
    const opts = trial ? { tools: 'readonly', signal } : { tools: 'readonly', signal, model: SCAN_ANGLE_MODEL, effort: SCAN_ANGLE_EFFORT };
    const settled = await Promise.allSettled(P.SCAN_ANGLES.map((angle) => ai(run, 'scan', P.scanPrompt(run, ctx, S.SCAN, angle), S.SCAN, opts)));
    const cancelled = settled.find((x) => x.status === 'rejected' && isCancel(x.reason, signal));
    if (cancelled || signal?.aborted) throw cancelled?.reason ?? Object.assign(new Error('已取消'), { code: 'ABORTED' });
    const ok = [];
    settled.forEach((x, i) => {
      const name = P.SCAN_ANGLES[i].name;
      if (x.status === 'fulfilled') ok.push({ angle: name, out: x.value || {} });
      else log(run, 'scan', { kind: 'info', text: `影響分析角度「${name}」失敗：${stripAnsi(x.reason?.message || x.reason)}` });
    });
    if (!ok.length) { const errs = settled.map((x) => x.reason); throw errs.find((e) => e?.code !== 'ABORTED') ?? new Error(errs[0]?.message); } // 全部失敗：第一個非 ABORTED 的原始錯誤；全是逾時則算失敗不算取消
    if (ok.length === 1) {
      log(run, 'scan', { kind: 'info', text: `只有 1 個角度成功（${ok[0].angle}），跳過合併` });
      return normalizeMerged(ok[0].out);
    }
    log(run, 'scan', { kind: 'info', text: `${ok.length} 個角度完成，合併中…` });
    try {
      return normalizeMerged(await ai(run, 'scan', P.mergeScanPrompt(run, ok, S.SCAN_MERGE), S.SCAN_MERGE, { tools: 'none', signal, model: SCAN_ANGLE_MODEL, effort: SCAN_ANGLE_EFFORT }));
    } catch (e) {
      if (isCancel(e, signal) || signal?.aborted) throw e;
      log(run, 'scan', { kind: 'info', text: `合併失敗，改用程式串接：${stripAnsi(e?.message || e)}` });
      return normalizeMerged(concatScans(ok.map((x) => x.out)));
    }
  }

  // ask 的前置決策（T-007 R9 排序的前兩類）：brief 帶進來的已決定題（D1…Dk，q＝它的 ref、保留原本的 choice／text／by）→ 更正過的目標（GOAL）
  const preDecisions = (run) => [
    ...list(run.input.brief?.open).filter((o) => o.decision).map((o) => ({ q: o.ref, date: o.decision.date, question: o.question, choice: o.decision.choice, text: o.decision.text, by: o.decision.by, basis: o.decision.basis, assumed: false, ...(o.from ? { from: o.from } : {}) })),
    ...(run.goal?.text ? [goalDecision(run.goal.text, { by: run.goal.by || '我', date: String(run.goal.date || '').slice(5), was: run.steps.classify.out?.goalRestated })] : []),
  ];
  // brief 已決定的題目文字：掃描又出了同一題就濾掉（AC9.3）
  const decidedText = (run) => new Set(list(run.input.brief?.open).filter((o) => o.decision).map((o) => String(o.question).trim()));
  // 含新需求的調整（T-010 R9、D20）：題目文字 trim 後和上次某題相同 → { carried: 上次的答案 }；只比文字，不做語意比對
  const carriedOf = (run, q) => {
    const c = run.adjusting?.carry, t = trimQ(q);
    const old = list(c?.questions).find((x) => trimQ(x) === t);
    const d = old && list(c?.decisions).find((x) => x.q === old.id);
    return d ? { carried: { choice: d.choice, text: d.text, id: d.id, by: d.by } } : {};
  };
  const prevAnswer = (q) => (q.carried.choice ? { choice: q.carried.choice } : { choice: 'other', text: q.carried.text });

  // 當下 HEAD 的版號表（T-010 R2）：草案與審查用；寫出規格另外以寫檔 HEAD 取
  const headVersions = async (run) => { const g = await gitInfo(run.input.project); return { versions: g.isRepo ? await versionTable(run.input.project, g.head) : [], head: g.head }; };
  const sizeOf = (run) => run.steps.scan.out?.size || run.steps.classify.out?.sizeGuess || 'M';
  const keepOf = (run) => (run.adjusting && !run.adjusting.full ? run.adjusting.base.decisions.length : 0); // 含新需求的調整：決策從頭重排
  const curAdj = (run) => run.adjusting?.n || 0;
  // 決策排序：orderDecisions 依類別排好後，第 3 步的題（Q、ADJ）照題號順序排——同一輪可以回頭的題先照預設記、必答題回答後才記，不排會亂序
  const sortDecisions = (run, ds) => {
    const qi = new Map(run.questions.map((q, i) => [q.id, i]));
    const out = orderDecisions(ds, { keep: keepOf(run) });
    const slots = out.map((d, i) => (qi.has(d.q) ? i : -1)).filter((i) => i >= keepOf(run));
    const sorted = slots.map((i) => out[i]).sort((a, b) => qi.get(a.q) - qi.get(b.q));
    slots.forEach((i, k) => { out[i] = sorted[k]; });
    return renumber(out);
  };
  // 這一段（調整中＝這次調整）的第 3 步題目
  const askQs = (run) => run.questions.filter((q) => q.step === 'ask' && (q.adj || 0) === curAdj(run));
  // full＝舊格式完整 PLAN（T-016 R8：reviseBase 是舊草案時第 4 步照舊路徑）；否則是企劃大綱
  const setDraft = (run, out, vt, full) => {
    const st = run.steps.plan;
    st.out = out;
    const o = { size: sizeOf(run), decisions: run.decisions, scan: run.steps.scan.out, versions: vt.versions };
    st.lint = full ? lintSpec(out, o) : lintOutline(out, o);
  };
  // 第 4 步給人看的文件：企劃大綱（舊路徑是草案全文）＋最上方的流程缺陷與提前結束提問
  const renderDraft = (run, full) => {
    const st = run.steps.plan;
    const meta = { version: 'v1', draft: true, owner: run.input.owner, head: run.git?.head, dirty: run.git?.dirty, revised: !!st.revised };
    st.markdown = full ? renderSpec(run, st.out, { lint: st.lint, review: st.review || null, meta }) : renderOutline(run, st.out, { meta });
  };

  // 第 3 步的一輪：fresh＝這一輪的新題。依模式決定停不停；不停就照規則記決策。回 true＝停下來等人
  // force：人在場時的補問，auto 也停下來問
  function settleRound(run, fresh, { atLimit = false, force = false } = {}) {
    const mode = run.input.mode;
    const must = fresh.filter(mustAnswer), carried = fresh.filter((q) => q.carried);
    const show = mode === 'step' || atLimit || force ? fresh : [...new Set([...must, ...carried])];
    const stop = (mode !== 'auto' || force) && show.length > 0;
    // 沒有要停的題（auto 全部、gate 的可以回頭題）：沿用題照上次答案，其餘照建議／預設（auto 的必答題標未確認）
    const auto = stop ? fresh.filter((q) => !show.includes(q)) : fresh;
    if (auto.length) {
      run.decisions = sortDecisions(run, [...run.decisions, ...auto.map((q) => (q.carried
        ? decideQ(q, prevAnswer(q), { by: q.carried.by || '我', auto: false, date: md() })
        : decideQ(q, undefined, { by: 'AI', auto: mode === 'auto', date: md() })))]);
    }
    const round = run.askRound;
    if (!stop) {
      if (fresh.length) log(run, 'ask', { kind: 'info', text: `第 ${round} 輪 ${fresh.length} 題，${mode === 'auto' ? '全自動：照建議' : '都可以回頭：照預設'}` });
      return false;
    }
    log(run, 'ask', { kind: 'info', text: `第 ${round} 輪 ${show.length} 題要你回答${atLimit ? `（已追問到上限 ${run.askLimit} 輪）` : ''}` });
    pause(run, 'questions', 'ask');
    run.askStopped = true;
    Object.assign(run.waiting, { qids: show.map((q) => q.id), round, ...(atLimit ? { atLimit: true, limit: run.askLimit } : {}) });
    return true;
  }

  // 追問：依目前的決策再問一輪，回這一輪的新題（和問過的、brief 已決定的同文字的丟掉）。done 且沒有新題＝null
  async function followup(run, signal) {
    const out = await ai(run, 'ask', P.followupPrompt(run, S.FOLLOWUP, { recall: recallOf(store, run.input.project) }), S.FOLLOWUP, { tools: 'none', signal });
    const gaps = gapsOf(run, out);
    if (gaps.length) { run.steps.ask.resume = true; startGapScan(run, 'ask', gaps, '追問'); return GAP; }
    const seen = new Set([...run.questions.map(trimQ), ...decidedText(run)]);
    const raw = list(out?.questions).filter((q) => { const t = trimQ(q); if (!t || seen.has(t)) return false; seen.add(t); return true; });
    if (out?.why) log(run, 'ask', { kind: 'text', text: `追問：${String(out.why).slice(0, 160)}` });
    const all = await crossRound(run, raw, signal, 'followup'); // 交叉審查：主 AI 回 done 也讓第二家補一次（T-014 AC6.2）
    if (all === PAUSE || all === GAP) return all;
    if (!all.length) return null; // done，或沒有新題（只有重問的題）：視為問完，避免繞圈
    return addQuestions(run, all);
  }
  // 交叉審查的第 3 步（T-014 R6、R7）：這一輪主 AI 的題標 primary；第二家沒停用時補題、丟掉和問過的或這一輪重複的題後接在後面。
  // 沒有 cross＝原樣回傳（不帶 by）；cross 停用（off）後仍標主 AI，但不再呼叫第二家
  // phase：'first'（第 1 輪、依調整出題）｜'followup'（追問）；第二家失敗＝存下這一輪主 AI 的題（steps.ask.cross）並暫停，回 PAUSE
  async function crossRound(run, raw, signal, phase) {
    const tag = run.input.cross?.agent ? (run.input.cross.primary || 'main') : null;
    const c = crossOf(run);
    if (!c) return tag ? tagBy(raw, tag) : raw;
    let out;
    try { out = await ai(run, 'ask', P.extraAskPrompt(run, raw, S.EXTRA_ASK), S.EXTRA_ASK, { tools: 'none', signal, agent: c.agent }); }
    catch (e) { if (e?.code === 'ABORTED') throw e; run.steps.ask.cross = { raw, phase }; pauseCross(run, 'ask', e); return PAUSE; }
    const gaps = gapsOf(run, out);
    if (gaps.length) { if (phase === 'followup') run.steps.ask.resume = true; startGapScan(run, 'ask', gaps, `第二家（${c.agent}）補題`); return GAP; }
    const asked = [...run.questions, ...[...decidedText(run)].map((question) => ({ question }))];
    const all = mergeQuestions(raw, list(out?.questions), { asked, byA: c.primary, byB: c.agent });
    if (all.length > raw.length) log(run, 'ask', { kind: 'info', text: `第二家（${c.agent}）補了 ${all.length - raw.length} 題` });
    return all;
  }
  // 題目標了來源（by）時，決策另記 askedBy（decision.by 是回答者，不能蓋掉）
  const decideQ = (q, answer, o) => { const d = decide(q, answer, o); return q.by ? { ...d, askedBy: q.by } : d; };
  const addQuestions = (run, raw) => {
    const adj = run.adjusting && !run.adjusting.full;
    const prefix = adj ? 'ADJ-' : 'Q';
    const start = run.questions.filter((q) => (adj ? /^ADJ-/.test(q.id) : q.step === 'ask' && /^Q\d/.test(q.id))).length;
    let fresh = normalizeQuestions(raw, { step: 'ask', prefix, start, round: run.askRound });
    if (run.adjusting) fresh = fresh.map((q) => ({ ...q, adj: run.adjusting.n, ...(run.adjusting.full ? carriedOf(run, q) : {}) }));
    run.questions = [...run.questions, ...fresh];
    return fresh;
  };
  // CC-54：gate 一路都沒停過（題都可以回頭、不擋）時，問完前仍停一次，讓人確認目標重述與每題的預設
  const confirmStop = (run) => {
    if (run.input.mode !== 'gate' || run.askStopped || run.adjusting) return false; // 調整本身就是事後修正的入口，不再多停
    run.askStopped = true;
    log(run, 'ask', { kind: 'info', text: '問完了，停一次給你確認目標與預設' });
    pause(run, 'questions', 'ask');
    Object.assign(run.waiting, { qids: askQs(run).map((q) => q.id), round: run.askRound, confirm: true });
    return true;
  };
  const finishAsk = (run) => {
    const qs = askQs(run);
    run.steps.ask.out = { message: confirmMessage({ ticketId: run.input.ticketId, title: run.steps.classify.out.title, questions: qs }), total: qs.length, must: qs.filter(mustAnswer).length, rounds: run.askRound || 0 };
  };

  // 補問（退回第 3 步）：第 4、5 步審查找到的漏問、spec 裡信心「低」的假設，轉成必答題；同一件事（key）只問一次。
  // auto 沒有人可以問、補問用完 MAX_BACKFILL 次就不再退回（照舊寫成低信心假設，由第 5 步上限停下）
  // present：人就在場（第 5 步停下後選「再修訂並審查一輪」），auto 也補問
  const backfillQs = (run, escapes, sp, { present = false } = {}) => {
    if ((run.input.mode === 'auto' && !present) || (run.backfills || 0) >= MAX_BACKFILL) return [];
    const asked = new Set(list(run.backfilled)), qs = [];
    const add = (key, q) => { if (asked.has(key)) return; asked.add(key); qs.push({ key, kind: '判斷', askWho: '自己', reversible: false, cost: '寫進 spec 後開發照這個做', default: '', ...q }); };
    for (const e of list(escapes)) {
      const m = String(e?.missing ?? '').trim();
      if (!m) continue;
      const where = String(e.shouldBeAsked ?? '').trim();
      add(`漏問:${m}`, { question: m, background: `自我審查找到的漏問${where ? `（應該在 ${where} 問到）` : ''}`, blocks: [String(e.ac || e.slice || 'spec')],
        options: [{ key: 'A', text: String(e.suggestion ?? '').trim() || '照審查的建議', recommended: true }] });
    }
    for (const a of list(sp?.assumptions)) {
      const t = String(a?.text ?? '').trim();
      if (a?.confidence !== '低' || !t) continue;
      add(`假設:${t}`, { question: `這條假設對嗎？${t}`, background: 'spec 裡信心「低」的假設，帶著它不能定案', blocks: ['spec'],
        options: [{ key: 'A', text: '對，照這條假設寫', recommended: true }, { key: 'B', text: '不對（請選「其他」寫實際要怎麼做）' }] });
    }
    return qs;
  };
  // 把 from 這一步設回 pending、第 3 步帶著補問的題重跑；drive 會先跑第 3 步，答完再接回 from
  const startBackfill = (run, from, qs, why, { present = false } = {}) => {
    run.backfilled = [...list(run.backfilled), ...qs.map((q) => q.key)];
    run.backfills = (run.backfills || 0) + 1;
    run.steps.ask.backfill = { from, qs: qs.map(({ key, ...q }) => q), ...(present ? { present: true } : {}) };
    run.steps.ask.status = 'pending';
    run.steps[from].status = 'pending';
    log(run, from, { kind: 'info', text: `${why}，退回第 3 步補問 ${qs.length} 題，答完接回這一步` });
  };

  // 補掃（CC-94）：第 3、4 步讀不到檔，回傳的 factGaps 退回第 2 步只補掃這幾題，答案併回掃描結果再接回原步驟。
  // 同一題（trim 後）只補掃一次；用完 MAX_GAP_SCANS 次就不再退回（提示詞改要求缺的事實標「待查證」）。auto 也補掃（不用問人）
  const gapsOf = (run, out) => {
    if ((run.gapScans || 0) >= P.MAX_GAP_SCANS) return [];
    const seen = new Set(list(run.gapScanned)), gaps = [];
    for (const g of list(out?.factGaps)) {
      const q = String(g?.q ?? '').trim();
      if (!q || seen.has(q)) continue;
      seen.add(q); gaps.push({ q, why: String(g.why ?? '').trim() });
    }
    return gaps;
  };
  // 第 2 步設回 pending、帶著缺口；drive 先跑補掃，再接回 from（from 也設回 pending）
  const startGapScan = (run, from, gaps, why) => {
    run.gapScanned = [...list(run.gapScanned), ...gaps.map((g) => g.q)];
    run.gapScans = (run.gapScans || 0) + 1;
    run.steps.scan.gaps = { from, gaps };
    run.steps.scan.status = 'pending';
    run.steps[from].status = 'pending';
    log(run, from, { kind: 'info', text: `${why}缺 ${gaps.length} 個事實，退回第 2 步補掃（第 ${run.gapScans} 次），補完接回這一步：${gaps.map((g) => g.q.slice(0, 30)).join('；')}` });
  };
  const omitGaps = (o) => { if (!o || typeof o !== 'object') return o; const { factGaps, ...rest } = o; return rest; };

  // 第 3 步的迴圈：resume＝回答完一輪後接著追問（不重出第 1 輪）
  // pending：交叉審查暫停後接回的那一輪（{ all }：這一輪合併好的題，askRound 已經加過），不再呼叫追問
  async function askLoop(run, signal, pending = null) {
    for (;;) {
      let fresh;
      if (pending) { fresh = pending.all.length ? addQuestions(run, pending.all) : null; pending = null; }
      else {
        if (run.askRound >= run.askLimit) {
          // 到上限還沒問完：step／gate 已在上限那一輪停過（answer 選了結束或再追問）；auto 不停，直接結束
          run.askEndedEarly = true; run.askLimitHit = true;
          log(run, 'ask', { kind: 'info', text: `已追問到上限 ${run.askLimit} 輪，結束提問` });
          finishAsk(run); return;
        }
        run.askRound += 1;
        fresh = await followup(run, signal);
        if (fresh === PAUSE) return;
        if (fresh === GAP) { run.askRound -= 1; return; } // 補掃完由 steps.ask.resume 重問這一輪
      }
      if (!fresh) { run.askRound -= 1; log(run, 'ask', { kind: 'info', text: `問完了（共 ${run.askRound} 輪）` }); finishAsk(run); confirmStop(run); return; }
      if (settleRound(run, fresh, { atLimit: run.askRound >= run.askLimit && run.input.mode !== 'auto' })) { finishAsk(run); return; }
    }
  }

  const HANDLERS = {
    async classify(run, signal) {
      const out = await ai(run, 'classify', P.classifyPrompt(run, S.CLASSIFY), S.CLASSIFY, { tools: 'none', signal });
      out.requirements = list(out.requirements).map((r, i) => ({ ...r, id: `R${i + 1}` }));
      out.title = safeName(out.title) || '未命名需求';
      run.steps.classify.out = out;
    },
    // 詳細掃描（T-015 R1b）：影響分析 → 程式撈路徑歷史 → how／why
    async scan(run, signal) {
      const gs = run.steps.scan.gaps;
      if (gs) {
        // 補掃（CC-94）：只回答第 3、4 步列的缺口，結果接在掃描結果後面；失敗時 gaps 留著，重試只重跑補掃
        const n = gs.from === 'ask' ? 3 : 4;
        log(run, 'scan', { kind: 'info', text: `補掃 ${gs.gaps.length} 個事實（第 ${n} 步讀不到檔時缺的）…` });
        const out = await ai(run, 'scan', P.gapScanPrompt(run, gs.gaps, S.GAPSCAN), S.GAPSCAN, { tools: 'readonly', signal }) || {};
        const so = run.steps.scan.out;
        const facts = list(out.facts).filter((x) => x && typeof x === 'object'), impacts = list(out.impacts).filter((x) => x && typeof x === 'object');
        so.facts = [...list(so.facts), ...facts];
        so.impacts = [...list(so.impacts), ...impacts];
        so.gapScans = [...list(so.gapScans), { from: gs.from, gaps: gs.gaps, facts: facts.length, impacts: impacts.length }];
        delete run.steps.scan.gaps;
        log(run, 'scan', { kind: 'info', text: `補掃完：${facts.length} 個事實${impacts.length ? `、${impacts.length} 個影響` : ''}，接回第 ${n} 步` });
        return;
      }
      const g = await gitInfo(run.input.project);
      run.git = g;
      log(run, 'scan', { kind: 'info', text: g.isRepo ? `git：${g.branch} @ ${g.head}${g.changes?.length ? `（${g.changes.length} 個未 commit 的檔案）` : ''}，已撈近 30 天 log` : '不是 git 專案，略過 git log' });
      // T-033：4 角度＋合併 → singleAngle 項目排前面 → 事實查核 → 拿掉項目上的 singleAngle、位置存進 out.singleAngle（不進 spec 文件）
      let out = orderSingleAngle(await scanAngles(run, signal));
      for (const k of ['impacts', ...SCAN_MUST, 'recentChanges', 'facts', 'docsMismatch', 'questions', 'paths']) out[k] = list(out[k]);
      run.steps.scan.out = out;
      // 事實查核：題目和決策都建立在掃描的事實上，問人之前先重驗一次（T-018：「LT 沒被占用」誤判到第 4 步才抓到）
      if (['facts', 'impacts', 'questions', ...SCAN_MUST].some((k) => out[k].length)) {
        log(run, 'scan', { kind: 'info', text: '事實查核：重新讀檔驗證否定的事實、題目依賴的說法，與測試連帶、結構、管線、測試可行性…' });
        const fc = await ai(run, 'scan', P.factCheckPrompt(run, S.FACTCHECK), S.FACTCHECK, { tools: 'readonly', signal }) || {};
        out.factChecks = applyFactChecks(out, list(fc.checks));
        const wrong = out.factChecks.filter((c) => c.verdict !== '對');
        log(run, 'scan', { kind: 'info', text: `事實查核 ${out.factChecks.length} 條${wrong.length ? `，更正 ${wrong.length} 條：${wrong.map((c) => String(c.claim).slice(0, 30)).join('；')}` : '，都對'}` });
      }
      { const st = stripSingleAngle(out); out = { ...st.out, singleAngle: st.singleAngle }; run.steps.scan.out = out; }
      const paths = [...out.paths, ...out.impacts.map((m) => m.where)].map((p) => String(p || '').trim()).filter((p) => p && !/^推測/.test(p));
      const history = await pathHistory(run.input.project, paths);
      log(run, 'scan', { kind: 'info', text: `已撈 ${new Set(paths.map((p) => p.replace(/:\d.*$/, ''))).size} 個路徑的歷史，寫現在怎麼運作、為什麼長這樣…` });
      const hw = await ai(run, 'scan', P.howWhyPrompt(run, history, S.HOWWHY, { recall: recallOf(store, run.input.project) }), S.HOWWHY, { tools: 'readonly', signal }) || {};
      // T-007 R1：why 的 commit 由程式查（AI 只有 Read／Glob／Grep，跑不了 git）
      out.how = list(hw.how).filter((h) => h && typeof h === 'object').map((h) => ({ area: String(h.area ?? '').trim(), text: String(h.text ?? '').trim() })).filter((h) => h.text);
      out.howItWorks = '';
      const whys = list(hw.whyRecord).filter((w) => w && typeof w === 'object');
      const traces = []; for (const w of whys) traces.push(await traceSource(run.input.project, w.source)); // 一條接一條，不一次開一堆 git
      out.whyRecord = whys.map((w, i) => ({ ...w, claim: String(w.claim ?? ''), source: String(w.source ?? ''), kind: w.kind === 'quote' ? 'quote' : 'inference', trace: traces[i] }));
      out.whyUnknown = list(hw.whyUnknown).map((x) => String(x ?? '').trim()).filter(Boolean);
      out.conflicts = list(hw.conflicts).filter((c) => c && typeof c === 'object');
    },
    // 一次問完（T-015 R2、R3）：第 1 輪＝掃描的題＋衝突題（調整＝依調整出題），之後追問到 done 或上限
    async ask(run, signal) {
      const st = run.steps.ask;
      run.askLimit = run.askLimit || askRoundsOf(run.input.maxAskRounds);
      if (st.backfill) {
        // 補問：題目都是必答，step／gate 停下來問；答完（answer）直接結束第 3 步、接回原步驟，不再追問
        const b = st.backfill; delete st.backfill;
        run.askRound = (run.askRound || 0) + 1;
        if (settleRound(run, addQuestions(run, b.qs), { force: b.present })) run.waiting.backfill = b.from;
        finishAsk(run); return;
      }
      if (st.cross) {
        // 交叉審查暫停後接回（T-014 R8）：用存下的主 AI 題重跑第二家（停用了就只標主 AI），再照原本那一輪接下去
        const sv = st.cross; delete st.cross;
        const all = await crossRound(run, sv.raw, signal, sv.phase);
        if (all === PAUSE) return;
        if (all === GAP) { if (sv.phase === 'followup') run.askRound -= 1; return; }
        if (sv.phase === 'followup') return askLoop(run, signal, { all });
        if (settleRound(run, addQuestions(run, all), { atLimit: run.askLimit <= 1 && run.input.mode !== 'auto' })) { finishAsk(run); return; }
        return askLoop(run, signal);
      }
      if (st.resume) { delete st.resume; return askLoop(run, signal); }
      run.askRound = 1;
      const adj = run.adjusting && !run.adjusting.full;
      if (adj) {
        // 更正目標走的調整（T-007 D20）：GOAL 接在 base 決策後面；取消調整會還原成 base（GOAL 撤回），從 ask 重跑時在這裡補回
        const a = run.adjusting;
        if (a.goal) run.decisions = renumber([...run.decisions.slice(0, a.base.decisions.length), goalDecision(a.goal, { by: a.goalBy || '我', date: md(), was: run.steps.classify.out?.goalRestated })]);
        const out = await ai(run, 'ask', P.adjustAskPrompt(run, S.ADJUST), S.ADJUST, { tools: 'none', signal });
        const gaps = gapsOf(run, out);
        if (gaps.length) { startGapScan(run, 'ask', gaps, '依調整出題'); return; }
        // 只和這次調整問過的比（新的調整可以再問上次調整問過的事）
        const seen = new Set(askQs(run).map(trimQ));
        const all = await crossRound(run, list(out?.questions).filter((q) => { const t = trimQ(q); if (!t || seen.has(t)) return false; seen.add(t); return true; }), signal, 'first');
        if (all === PAUSE || all === GAP) return;
        const fresh = addQuestions(run, all);
        if (!fresh.length) log(run, 'ask', { kind: 'info', text: '這次調整沒有要問的題，接著追問確認' });
        if (settleRound(run, fresh, { atLimit: run.askLimit <= 1 && run.input.mode !== 'auto' })) { finishAsk(run); return; }
        return askLoop(run, signal);
      }
      const done = decidedText(run);
      const scanQs = list(run.steps.scan.out?.questions).filter((q) => !done.has(trimQ(q)));
      const seen = new Set();
      const raw = [...conflictQuestions(run.steps.scan.out?.conflicts), ...scanQs].filter((q) => { const t = trimQ(q); if (!t || seen.has(t)) return false; seen.add(t); return true; });
      run.questions = [];
      // 前置決策：brief 帶進來的已決定題、更正過的目標（GOAL，run.goal 以最後一次為準）
      run.decisions = renumber(preDecisions(run));
      const all = await crossRound(run, raw, signal, 'first');
      if (all === PAUSE || all === GAP) return;
      const fresh = addQuestions(run, all);
      if (settleRound(run, fresh, { atLimit: run.askLimit <= 1 && run.input.mode !== 'auto' })) { finishAsk(run); return; }
      return askLoop(run, signal);
    },
    // 草案與審查（T-016 R1）：企劃大綱（或以目前大綱為底依補充修訂）→ 自我審查一次 → 必要時修訂一次（D14）。
    // 審查找到漏問或低信心假設：先退回第 3 步補問，答完以這份大綱與審查為底修訂（reviseBase）、再審一次
    // reviseBase 是舊格式完整 PLAN（有 acceptance）時照 T-015 的舊路徑（R8、B12）
    async plan(run, signal) {
      const st = run.steps.plan, vt = await headVersions(run);
      const base = st.reviseBase;
      const full = Array.isArray(base?.draft?.acceptance);
      const schema = full ? S.PLAN : S.OUTLINE;
      if (base?.draft) {
        log(run, 'plan', { kind: 'info', text: `以目前的${full ? '草案' : '大綱'}為底，${base.gap ? '照補掃的事實' : '照補充'}修訂…` });
        const o = { size: sizeOf(run), decisions: run.decisions, scan: run.steps.scan.out, versions: vt.versions };
        const lint0 = full ? lintSpec(base.draft, o) : lintOutline(base.draft, o);
        setDraft(run, await ai(run, 'plan', P.revisePrompt(run, base.draft, base.review, lint0, schema, { ...vt, notes: 'plan', outline: !full }), schema, { tools: 'none', signal }), vt, full);
        // T-022 R2、D4：帶補充重跑的修訂可能就是照補充刪掉的，少了只記 log、不補回
        const lost = st.out ? restoreLost(base.draft, st.out).restored : [];
        if (lost.length) log(run, 'plan', { kind: 'info', text: `帶補充修訂少了 ${lost.join('、')}（照補充處理，沒有補回）` });
        snap(run, 'plan', 'revise-notes', st.out);
      } else {
        const prompt = run.adjusting ? P.adjustPlanPrompt(run, S.OUTLINE4, vt) : P.outlinePrompt(run, S.OUTLINE4, vt);
        const out = await ai(run, 'plan', prompt, S.OUTLINE4, { tools: 'none', signal });
        const gaps = gapsOf(run, out);
        if (gaps.length) { startGapScan(run, 'plan', gaps, '寫大綱'); return; } // 補掃完重寫大綱
        setDraft(run, omitGaps(out), vt, full);
        snap(run, 'plan', 'draft', st.out);
      }
      delete st.reviseBase;
      st.revised = false; st.review = null;
      renderDraft(run, full);
      log(run, 'plan', { kind: 'info', text: '自我審查…' });
      const md = stripDigest(st.markdown); // 人讀重點只給人看
      const rp = full ? P.reviewPrompt(run, md, S.REVIEW4, vt) : P.outlineReviewPrompt(run, md, S.REVIEW4, vt);
      const r0 = await ai(run, 'plan', rp, S.REVIEW4, { tools: 'none', signal }) || {};
      const gaps = gapsOf(run, r0), review = omitGaps(r0);
      for (const k of ['checklist', 'fixes', 'escapes']) review[k] = list(review[k]);
      if (gaps.length) {
        // 事實缺口先於補問：補掃完以這份大綱與審查為底修訂、再審一次（漏問留到再審時處理）
        st.reviseBase = { draft: st.out, review, gap: true };
        startGapScan(run, 'plan', gaps, '自我審查');
        return;
      }
      const ask = backfillQs(run, review.escapes, st.out);
      if (ask.length) {
        st.escapes = [...list(st.escapes), ...review.escapes];
        st.reviseBase = { draft: st.out, review };
        startBackfill(run, 'plan', ask, `自我審查找到${review.escapes.length ? ` ${review.escapes.length} 件漏問` : '低信心的假設'}`);
        return;
      }
      const need = review.fixes.length || review.escapes.length || review.canStart === false || review.checklist.some((c) => !c.pass) || st.lint.some((l) => !l.ok);
      if (need) {
        log(run, 'plan', { kind: 'info', text: `依審查修訂（${review.fixes.length} 個修正${review.escapes.length ? `、${review.escapes.length} 件漏問` : ''}）…` });
        // T-022 R2、D4：審查觸發的修訂少了需求、AC、基準線、切片就補回原位（提示詞不變）
        const before = st.out, out = await ai(run, 'plan', P.revisePrompt(run, st.out, review, st.lint, schema, { ...vt, outline: !full }), schema, { tools: 'none', signal });
        const back = out ? restoreLost(before, out) : { spec: out, restored: [] };
        if (back.restored.length) log(run, 'plan', { kind: 'info', text: `修訂少了 ${back.restored.join('、')}，已補回` });
        setDraft(run, back.spec, vt, full);
        snap(run, 'plan', 'revise', st.out);
      } else log(run, 'plan', { kind: 'info', text: '審查全部通過，不需修訂' });
      st.review = review; st.revised = !!need;
      // 漏問＝流程缺陷（R8）：補問過的也算（用 missing 去重）
      const seen = new Set();
      st.out.escapes = [...list(st.escapes), ...review.escapes].filter((e) => { const k = String(e?.missing ?? '').trim(); if (seen.has(k)) return false; seen.add(k); return true; });
      renderDraft(run, full);
      if (review.escapes.length) log(run, 'plan', { kind: 'info', text: `流程缺陷：第 1～3 步漏問了 ${review.escapes.length} 件，已照建議寫進草案` });
      else if (st.out.escapes.length) log(run, 'plan', { kind: 'info', text: `流程缺陷：第 1～3 步漏問了 ${st.out.escapes.length} 件，已退回第 3 步補問` });
    },
    // 寫出規格（T-016 R2～R4）：依大綱細分（舊格式完整草案略過，D11）→「程式檢查＋自我審查 → 沒過就修訂再審」，
    // 細分後補細節一次（T-024 R1）；自我審查最多 MAX_SPEC_REVIEWS 次、最後一次一定是審查；到上限沒過停下等人選（T-024 R5，取代 T-016 D10 的照樣寫檔）
    async spec(run, signal) {
      const st = run.steps.spec, plan = run.steps.plan;
      // T-010 R2：一開始先定基準，lint、修訂與檔頭的基準 commit 都用它（D8）；T-027 R2：基準由 baseFor 決定（一般調整沿用原基準）
      const g = await baseFor(run, run.input.project);
      const versions = g.full ? await versionTable(run.input.project, g.full) : [];
      const heads = { scan: run.git?.head, write: g.head };
      // T-039 R5：基準檔案清單先非同步取一次（取不到＝null，略過查證），lint 不在事件迴圈上逐條 AC 同步開 git
      const known = g.full ? await baseFiles(run.input.project, g.full) : null;
      const lintOf = (sp) => lintSpec(sp, { size: sizeOf(run), decisions: run.decisions, scan: run.steps.scan.out, versions, heads, ...(known ? { baseFiles: known } : {}) });
      const vt = { versions, head: g.head };
      // 交叉審查暫停後接回（T-014 R8）：從存下的那一輪（spec、前面各輪、主 AI 的審查、提示詞）接著做
      const saved = st.cross; delete st.cross;
      // T-024 R5：到上限沒過停下後接回（hold＝spec、各輪；holdChoice＝again 再修訂並審查一輪｜write 照樣寫檔）
      const held = saved ? null : st.hold, choice = st.holdChoice, after = st.afterBackfill; delete st.hold; delete st.holdChoice; delete st.afterBackfill;
      const rounds = saved ? saved.rounds : held ? held.rounds : [];
      // 漏問由程式合併：第 4 步的＋第 5 步各輪審查的（用 missing 文字去重），不採用 AI 回的
      const escapesOf = () => {
        const seen = new Set();
        return [...list(plan.out?.escapes), ...rounds.flatMap((x) => x.review.escapes)].filter((e) => { const k = String(e?.missing ?? '').trim(); if (seen.has(k)) return false; seen.add(k); return true; });
      };
      // 第二家審一次：失敗回 { err }（不是中止就不往外丟，交給暫停）
      // T-020 R3：第 5 步的審查（主 AI、第二家）與修訂不給工具，一回合就回；細分照舊唯讀
      const second = async (rp, agent) => { try { return { ok: await ai(run, 'spec', rp, S.REVIEW5, { tools: 'none', signal, agent }) || {} }; } catch (e) { if (e?.code === 'ABORTED') throw e; return { err: e }; } };
      // T-022 R3、D6：合併後立刻對照編號；對不上就呼叫一次編號修補（不算一輪、每次合併最多一次）；record 是 mergeRevision 的紀錄
      const xref = async (what, label, record) => {
        let bad = xrefSpec(spec);
        if (!bad.length) return;
        log(run, 'spec', { kind: 'info', text: `${what}後編號對照沒過：${bad.join('；')}` });
        const fix = await ai(run, 'spec', P.fixIdsPrompt(run, withTempIds(spec), bad, S.PATCH, vt), S.PATCH, { tools: 'none', signal }) || {};
        const fx = mergeRevision(run, spec, fix, '編號修補');
        spec = fx.spec;
        snap(run, 'spec', `fixids-${label}`, spec, fix);
        for (const k of ['changed', 'removed', 'ignored', 'restored']) record[k].push(...fx.record[k]);
        record.fixids = 1;
        bad = xrefSpec(spec);
        log(run, 'spec', { kind: 'info', text: bad.length ? `編號修補後仍沒過：${bad.join('；')}，交給下一輪` : '編號修補後對照通過' });
      };
      // 修訂一次（T-022 R1：只回改動清單，由程式合併）；T-024 D3：只交 blocker，小建議不修；回傳改到、補回的編號（R4）
      const revise = async (x) => {
        const review = { ...x.review, fixes: x.review.fixes.filter(isBlocker) };
        const patch = await ai(run, 'spec', P.patchPrompt(run, withTempIds(spec), review, x.lint, S.PATCH, { ...vt, size: sizeOf(run) }), S.PATCH, { tools: 'none', signal }) || {};
        const rev = mergeRevision(run, spec, patch, '修訂');
        spec = rev.spec;
        snap(run, 'spec', `revise-${x.n}`, spec, patch);
        await xref('修訂', x.n, rev.record);
        x.revision = rev.record;
        spec.escapes = escapesOf();
        return [...new Set([...rev.record.changed, ...rev.record.restored])];
      };
      let spec, touched = saved?.touched || [];
      if (saved) spec = saved.spec;
      else if (held) spec = held.spec;
      else if (Array.isArray(plan.out?.acceptance)) {
        log(run, 'spec', { kind: 'info', text: '草案已是完整規格（舊格式），略過細分' });
        spec = clone(plan.out);
      } else {
        log(run, 'spec', { kind: 'info', text: '依大綱細分 AC 與切片…' });
        spec = await ai(run, 'spec', P.detailPrompt(run, S.PLAN, vt), S.PLAN, { tools: 'none', signal }) || {}; // CC-63：細分不讀檔，輸入 token 約少九成
        // T-022 R2、D4：細分少了大綱的需求、基準線、切片就照大綱補回（補回的切片還沒有 AC，交給審查與修訂）
        const back = restoreLost(plan.out, spec, [], ['requirements', 'baseline', 'slices']);
        if (back.restored.length) {
          spec = back.spec;
          spec.slices = list(spec.slices).map((x) => ({ acs: [], blockedBy: [], isolation: '', ...x }));
          log(run, 'spec', { kind: 'info', text: `細分少了 ${back.restored.join('、')}，已照大綱補回` });
        }
        snap(run, 'spec', 'detail', spec);
        // T-024 R1、D3：審查前補細節一次（不判定通過、不准刪條目）；接回時不重跑
        log(run, 'spec', { kind: 'info', text: '審查前補細節…' });
        const pp = await ai(run, 'spec', P.polishPrompt(run, withTempIds(spec), S.PATCH, vt), S.PATCH, { tools: 'none', signal }) || {};
        const drop = list(pp.removed).map((r) => r?.id).filter(Boolean);
        if (drop.length) log(run, 'spec', { kind: 'info', text: `補細節不准刪條目，忽略：${drop.join('、')}` });
        const pol = mergeRevision(run, spec, { ...pp, removed: [] }, '補細節');
        spec = pol.spec;
        snap(run, 'spec', 'polish', spec, pp);
        await xref('補細節', 'polish', pol.record);
        st.polish = pol.record;
        // CC-107：程式檢查（缺正向／邊界案例、編號格式；AC 總數只提示不算）沒過就先修一次再進第 1 輪，不佔審查輪數；接回時不重跑
        const bad = lintOf(spec).filter((l) => !l.ok);
        if (bad.length) {
          log(run, 'spec', { kind: 'info', text: `審查前先修程式檢查沒過的 ${bad.length} 項…` });
          const lp = await ai(run, 'spec', P.patchPrompt(run, withTempIds(spec), null, bad, S.PATCH, { ...vt, size: sizeOf(run), lintOnly: true }), S.PATCH, { tools: 'none', signal }) || {};
          const lf = mergeRevision(run, spec, lp, '檢查修補');
          spec = lf.spec;
          snap(run, 'spec', 'lintfix', spec, lp);
          await xref('檢查修補', 'lintfix', lf.record);
          st.lintFix = lf.record;
        }
      }
      spec.escapes = escapesOf();
      // T-024 R5：選「再修訂並審查一輪」＝照最後一輪修訂一次、再審一次；還沒過就再停
      let limit = MAX_SPEC_REVIEWS;
      if (held && choice === 'again') {
        // auto 跑的時候沒人可問，低信心假設只能帶著停在上限；現在人在場，先退回第 3 步補問，否則修訂不會動它、每輪都卡同一條
        const ask = after ? [] : backfillQs(run, rounds[rounds.length - 1]?.review.escapes, spec, { present: true });
        if (ask.length) {
          Object.assign(st, { hold: { spec, rounds }, holdChoice: 'again', afterBackfill: true });
          startBackfill(run, 'spec', ask, '停下後選再修訂，有要人決定的事', { present: true });
          return;
        }
        log(run, 'spec', { kind: 'info', text: after ? '照補問的答案修訂後再審…' : '照你的選擇再修訂並審查一輪…' });
        touched = await revise(rounds[rounds.length - 1]);
        // 修訂沒改任何條目：再審同一份只會得到同樣結果，直接停下等你選（不花審查的錢）
        if (!after && !touched.length) {
          st.hold = { spec, rounds };
          pause(run, 'review', 'spec');
          log(run, 'spec', { kind: 'info', text: '修訂沒有改任何條目，不再審同一份，停下來等你選' });
          return;
        }
        limit = after ? Math.max(MAX_SPEC_REVIEWS, rounds.length + 1) : rounds.length + 1;
      }
      for (let n = saved ? saved.n : rounds.length + 1; !(held && choice === 'write'); n++) {
        const resume = saved && n === saved.n;
        const lint = resume ? saved.lint : lintOf(spec);
        const cross = crossOf(run);
        // T-024 R4：第 2 輪起附上一輪的 blocker 與這次改到的條目，只審這些（CC-107：判定時也照這個範圍，見 scopeLate）
        const lastR = rounds[rounds.length - 1];
        const prior = lastR ? lastR.review.fixes.filter(isBlocker).map((f) => ({ round: lastR.n, severity: 'blocker', target: f.target, problem: f.problem, suggestion: f.suggestion })) : [];
        let primary, b, rp;
        if (resume) {
          // 停用：只用存下的主 AI 結果；重試：主 AI 不重審，只重跑第二家
          ({ primary, rp } = saved);
          if (cross) { log(run, 'spec', { kind: 'info', text: `第 ${n} 輪：重試第二家…` }); b = await second(rp, cross.agent); }
        } else {
          // T-020 R4：送審草稿拿掉追溯鏈、缺口回報等開發用固定段落（forReview）；寫出的 spec 檔不變
          const draftMd = renderSpec(run, spec, { lint, forReview: true, meta: { version: 'v1', draft: true, owner: run.input.owner, head: g.head, dirty: g.dirty } });
          log(run, 'spec', { kind: 'info', text: `第 ${n} 輪自我審查…` });
          rp = P.reviewPrompt(run, draftMd, S.REVIEW5, { ...vt, title: '［步驟 5／自我審查］', notes: 'spec', prior, touched: lastR ? touched : null });
          // 交叉審查（T-014 R3）：主 AI 與第二家平行審同一份提示詞，合併後才判定這一輪
          // CC-66：第 1 輪另外用 haiku 平行跑幾次換角度的邊界審查，blocker 併進主 AI 這一輪；失敗只記一筆不擋（不論有沒有開交叉審查）
          let edges = [];
          if (!lastR) {
            const ep = P.reviewPrompt(run, draftMd, S.REVIEW5, { ...vt, title: '［步驟 5／邊界審查］', notes: 'spec', edge: true });
            const one = () => ai(run, 'spec', ep, S.REVIEW5, { tools: 'none', signal, model: EDGE_MODEL }).catch((e) => { if (e?.code === 'ABORTED') throw e; log(run, 'spec', { kind: 'info', text: `邊界審查失敗，略過：${e?.message || e}` }); return null; });
            edges = Array.from({ length: edgeRunsOf(run) }, one);
          }
          const [a, bb, ...es] = await Promise.all([ai(run, 'spec', rp, S.REVIEW5, { tools: 'none', signal }).then((x) => x || {}), cross ? second(rp, cross.agent) : null, ...edges]);
          if (cross) b = bb;
          const ed = trimEdges(a.fixes, es.flatMap((e) => list(e?.fixes).filter(isBlocker)));
          if (ed.dropped) log(run, 'spec', { kind: 'info', text: `邊界審查 ${ed.kept.length + ed.dropped} 條 blocker 去重後留 ${ed.kept.length} 條` });
          primary = { ...a, fixes: [...list(a.fixes), ...ed.kept.map((f) => ({ ...f, by: '邊界審查' }))] };
        }
        if (cross && b.err) { st.cross = { n, spec, rounds, primary, lint, rp, touched }; pauseCross(run, 'spec', b.err); return; }
        const rv = cross ? mergeReviews(primary, b.ok, { byA: cross.primary, byB: cross.agent }) : primary;
        const review = { checklist: list(rv.checklist), fixes: scopeLate(downgradeScan(rv.fixes), { prior, touched: lastR ? touched : null }), escapes: list(rv.escapes), canStart: rv.canStart };
        const late = review.fixes.filter((f) => f.late).length;
        if (late) log(run, 'spec', { kind: 'info', text: `第 ${n} 輪有 ${late} 件新發現不在上一輪 blocker 與改到的條目裡，降成小建議` });
        const pass = roundPass(review, lint);
        rounds.push({ n, lint, review, pass });
        spec.escapes = escapesOf();
        // 漏問或低信心假設要人決定（這一輪通過但有漏問也算）：退回第 3 步補問，答完照答案修訂這一輪再審（補問後至少還有 MAX_SPEC_REVIEWS 輪的額度）
        const ask = backfillQs(run, review.escapes, spec);
        if (ask.length) {
          Object.assign(st, { hold: { spec, rounds }, holdChoice: 'again', afterBackfill: true });
          startBackfill(run, 'spec', ask, `第 ${n} 輪審查找到要人決定的事`);
          return;
        }
        if (pass) { log(run, 'spec', { kind: 'info', text: `第 ${n} 輪通過` }); break; }
        // T-024 R5、D6、D7：到上限沒過就停在第 5 步（所有模式），等人選再修訂並審查一輪或照樣寫檔
        if (n >= limit) {
          st.hold = { spec, rounds };
          pause(run, 'review', 'spec');
          log(run, 'spec', { kind: 'info', text: `已到上限 ${n} 輪仍未通過，停下來等你選` });
          return;
        }
        const blockers = review.fixes.filter(isBlocker).length, again = review.fixes.filter((f) => String(f?.again ?? '').trim()).length;
        log(run, 'spec', { kind: 'info', text: `第 ${n} 輪沒過（${blockers} 個會做錯的修正${again ? `、重報 ${again} 條` : ''}），修訂後再審…` });
        touched = await revise(rounds[rounds.length - 1]);
      }
      const last = rounds[rounds.length - 1], lint = last.lint, review = last.review, passed = last.pass;
      Object.assign(st, { rounds, review, lint, passed });
      delete st.revised;
      // T-022 R1：修訂明說刪掉的條目列進定案審查（沒有就不帶，輸出和改動前相同）
      const removed = rounds.flatMap((x) => list(x.revision?.removed));
      const meta = { version: 'v1', date: ymd(), owner: run.input.owner, head: g.head, dirty: g.dirty, passed, rounds: rounds.length, ...(removed.length ? { removed } : {}) };
      if (list(spec.escapes).length) store.appendEscapes?.(run, spec.escapes);
      if (run.adjusting) return writeAdjusted(run, spec, { lint, review, meta, need: !passed, base: g });
      const markdown = renderSpec(run, spec, { lint, review, meta });
      const dir = path.join(run.input.project, 'docs', 'specs');
      fs.mkdirSync(dir, { recursive: true });
      const base = `${safeName(run.input.ticketId) || 'T'}_${safeName(spec.title || run.steps.classify.out.title) || '規格'}`;
      let file = path.join(dir, `${base}.md`);
      for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base}-${n}.md`); // 不覆寫既有檔
      fs.writeFileSync(file, markdown);
      log(run, 'spec', { kind: 'info', text: `已寫入 ${path.relative(run.input.project, file)}` });
      Object.assign(st, { out: spec, lint, markdown });
      run.result = { file, version: 'v1', date: meta.date, ...(g.full ? { head: g.full } : {}) }; // T-027 R1：凍結基準存成資料
    },
  };

  // 改動清單合併回 spec（T-022 R1、R2）：applyPatch 合併 → restoreLost 補回 AI 沒明說要刪卻不見的條目 → 記 log；
  // 回傳 { spec, record }，record 記在觸發這次修訂的那一輪（rounds[].revision）
  function mergeRevision(run, before, patch, what) {
    const m = applyPatch(before, patch);
    const back = restoreLost(before, m.spec, m.removed);
    const record = { changed: m.changed, removed: m.removed, ignored: m.ignored, restored: back.restored, fixids: 0 };
    log(run, 'spec', { kind: 'info', text: m.changed.length ? `${what}改了 ${m.changed.length} 條：${m.changed.join('、')}` : `${what}沒有改任何條目` });
    for (const r of m.removed) log(run, 'spec', { kind: 'info', text: `${what}刪掉 ${r.id}（${r.reason}）` });
    for (const x of m.ignored) log(run, 'spec', { kind: 'info', text: `${what}沒照做的刪除：${x}` });
    if (back.restored.length) log(run, 'spec', { kind: 'info', text: `${what}少了 ${back.restored.join('、')}，已補回` });
    return { spec: back.spec, record };
  }

  // 覆寫 spec 檔：先把磁碟上的舊檔複製到 spec/trash；檔案在產出後被手動改過時記 log（調整與寫回待辦回覆共用）
  function overwrite(run, file, markdown, { from, version, written }) {
    if (fs.existsSync(file)) {
      const bak = path.join(store.dataDir, 'trash', `${run.id}-${from || 'v1'}-${Date.now()}.md`);
      fs.mkdirSync(path.dirname(bak), { recursive: true });
      fs.copyFileSync(file, bak);
      log(run, 'spec', { kind: 'info', text: `舊版已備份到 ${bak}` });
      if (fs.readFileSync(file, 'utf8') !== written) log(run, 'spec', { kind: 'info', text: '檔案在產出後被手動改過' });
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      log(run, 'spec', { kind: 'info', text: '原檔不存在，略過備份' });
    }
    fs.writeFileSync(file, markdown);
    log(run, 'spec', { kind: 'info', text: `已寫入 ${path.relative(run.input.project, file)}（${version}）` });
  }

  // 調整完寫檔：覆寫原檔並升版（v1.n），覆寫前把磁碟上的舊檔複製到 spec/trash；result 保留 issue，ISSUES.md 由路由同步版本（T-018）
  function writeAdjusted(run, spec, { lint, review, meta, need, base = {} }) {
    const a = run.adjusting, st = run.steps.spec, old = a.base.result || {};
    const version = nextMinor(run);
    // T-027 R16：紀錄加 kind；重審另記判讀範圍與判讀統計（ratio 原始數值、suggest、items／overturned 筆數），供日後校準門檻
    const rb = a.kind === '重審' ? run.rebase || {} : null;
    const judged = rb ? { from: a.rebase?.from, to: a.rebase?.to, ratio: rb.ratio ?? null, suggest: rb.suggest ?? null, items: list(rb.judge?.items).length, overturned: list(rb.judge?.overturned).length, ...(a.full ? { full: true } : {}) } : {};
    const rec = { kind: rb ? '重審' : '調整', version, date: meta.date, text: a.text, decisions: run.decisions.slice(a.full ? 0 : a.base.decisions.length).map((d) => d.id), ...judged, ...(base.baseLost ? { baseLost: true } : {}) };
    const markdown = renderSpec(run, spec, { lint, review, meta: { ...meta, version, history: { versions: run.versions, adjustments: [...list(run.adjustments), rec] } } });
    const file = old.file;
    overwrite(run, file, markdown, { from: old.version, version, written: a.base.steps.spec?.markdown });
    if (need) log(run, 'spec', { kind: 'info', text: '自我審查到上限仍未通過，定案審查列出沒過的項目' });
    Object.assign(st, { out: spec, lint, markdown });
    run.result = { ...old, file, version, date: meta.date, ...(base.full ? { head: base.full } : {}) };
    run.adjustments = [...list(run.adjustments), rec];
    if (a.goal) run.goal = { text: a.goal, by: a.goalBy || '我', date: meta.date };
    if (rb && run.rebase) run.rebase = { ...run.rebase, status: 'applied', appliedVersion: version }; // R15：同一份判讀不能再套用（judge 保留供查看）
    run.adjusting = null;
  }

  // 做完哪一步要停「繼續」：每步確認＝寫出規格以外每步都停；關鍵題才停＝草案與審查停一次給人看文件（D17）；全自動不停
  const stopAfter = (run, id) => (run.input.mode === 'step' ? id !== 'spec' : run.input.mode === 'gate' && id === 'plan');

  async function drive(run) {
    if (active.has(run.id)) return;
    const ac = new AbortController();
    active.set(run.id, ac);
    try {
      while (run.status === 'running') {
        const step = STEPS.find((s) => run.steps[s.id].status !== 'done');
        if (!step) { run.status = 'done'; break; }
        const st = run.steps[step.id];
        const gapScan = step.id === 'scan' && !!st.gaps; // 補掃做完直接接回原步驟，不停「繼續」
        // 續跑（回答完接著追問）沿用原本的起點；其他重跑把上一次跑過的時間併進 spentMs 再重新起算
        const fresh = st.resume && st.startedAt ? {} : { spentMs: spentMs(st) || undefined, startedAt: new Date().toISOString() };
        Object.assign(st, { status: 'running', ...fresh, endedAt: null, error: null });
        save(run);
        try {
          await HANDLERS[step.id](run, ac.signal);
        } catch (e) {
          const aborted = e && e.code === 'ABORTED';
          if (aborted && run.adjusting) { restoreAdjust(run); break; } // 調整中被中止：回到調整前的 done
          Object.assign(st, { status: aborted ? 'cancelled' : 'error', error: aborted ? '已取消' : stripAnsi(e && e.message || e), endedAt: new Date().toISOString() });
          run.status = aborted ? 'cancelled' : 'error';
          run.error = st.error;
          break;
        }
        if (run.status === 'waiting') break;
        if (st.status === 'pending') { save(run); continue; } // 退回第 3 步補問：先跑第 3 步，答完再接回這一步
        Object.assign(st, { status: 'done', endedAt: new Date().toISOString() });
        if (!gapScan && stopAfter(run, step.id)) { pause(run, 'continue', step.id); st.status = 'done'; break; }
        save(run);
      }
    } finally {
      active.delete(run.id);
      save(run);
    }
  }

  const kick = (run) => { drive(run).catch((e) => console.error('[engine]', e)); };
  const load = (id) => { const r = store.loadRun(id); if (!r) throw httpError(404, '找不到這筆執行紀錄'); return r; };
  const busy = (id) => { if (active.has(id)) throw httpError(409, '這筆還在執行中'); };

  // 取消調整：從快照還原回調整前的 done（這次的 ADJ 題與決策一併拿掉）
  function restoreAdjust(run) {
    const b = run.adjusting.base;
    if (dropVersionsOnCancel(b, run)) delete run.versions; // 調整前沒有 versions＝從沒調整過（D11：頁首不顯示版本）；T-027 R21 改看快照的 hadVersions
    for (const s of run.adjusting.full ? STEPS.map((x) => x.id) : ADJUST_STEPS) run.steps[s] = b.steps[s] || { status: 'done', log: [] };
    if (run.adjusting.full) run.git = b.git; // 含新需求的調整重跑過掃描
    else if (run.steps.scan.gaps || run.steps.scan.status !== 'done') { delete run.steps.scan.gaps; Object.assign(run.steps.scan, { status: 'done', error: null }); } // 補掃到一半取消：補到的事實留著
    Object.assign(run, { questions: b.questions, decisions: b.decisions, reply: b.reply, result: b.result, askRound: b.askRound, askEndedEarly: b.askEndedEarly });
    if (b.rebase !== undefined) { if (b.rebase) run.rebase = b.rebase; else delete run.rebase; } // T-027 R21：還原調整前的判讀狀態（舊快照沒有這欄就不動）
    Object.assign(run, { adjusting: null, status: 'done', waiting: null, error: null });
  }

  const keepNotes = (st) => { const n = P.rerunNotes(st); return { status: 'pending', log: [], ...(n.length ? { rerunNotes: n } : {}), ...carryMs(st) }; };
  // 從某一步開始重來：清掉那一步之後的產出，以及依賴它的題目與決策（第 3 步之後沒有題，從草案重來不動題目與決策）
  function resetFrom(run, stepId) {
    const from = idx(stepId);
    // 每一步重跑過的補充都留著：使用者的修正不因為從前面重來就消失
    for (const s of STEPS.slice(from)) run.steps[s.id] = keepNotes(run.steps[s.id]);
    if (from <= idx('scan')) { delete run.gapScanned; delete run.gapScans; }
    if (from <= idx('ask')) { delete run.backfilled; delete run.backfills; run.askRound = 0; delete run.askStopped; delete run.askEndedEarly; delete run.askLimitHit; delete run.askLimit; }
    if (run.adjusting) {
      // 調整中：原決策留著；從第 3 步重來才回到調整前的題目與決策
      const b = run.adjusting.base;
      if (from <= idx('ask') && run.adjusting.full) Object.assign(run, { questions: [], decisions: [] }); // D23：比照非調整的分支，carry 留著給沿用對照
      else if (from <= idx('ask')) Object.assign(run, { questions: clone(b.questions), decisions: clone(b.decisions), reply: b.reply });
      run.error = null; run.waiting = null;
      return;
    }
    if (from <= idx('ask')) { run.questions = []; run.decisions = []; run.reply = ''; }
    run.result = null; run.error = null; run.waiting = null;
  }

  // 開始調整：存下調整前的快照，保留分類、掃描與原決策，從第 3 步重跑（extra：更正目標時的 { goal, goalBy }）
  function beginAdjust(run, t, extra = {}) {
    // extra.full（T-010 R9）：含新需求，全部重跑；快照多存分類、掃描與 run.git，carry 是上次的題目與決策（沿用對照用）
    const steps = extra.full ? STEPS.map((s) => s.id) : ADJUST_STEPS;
    const base = {
      steps: Object.fromEntries(steps.map((s) => [s, clone(run.steps[s])])),
      questions: clone(run.questions), decisions: clone(run.decisions), reply: run.reply, result: clone(run.result), askRound: run.askRound, askEndedEarly: run.askEndedEarly,
      ...(extra.full ? { git: clone(run.git) } : {}),
      hadVersions: !!run.versions, rebase: run.rebase ? clone(run.rebase) : null, // T-027 R21：取消時依這兩欄還原
    };
    run.adjusting = { n: minorOf(run), text: t, date: ymd(), base, ...extra, ...(extra.full ? { carry: { questions: clone(run.questions), decisions: clone(run.decisions) } } : {}) };
    if (extra.kind !== '重審') delete run.rebase; // T-027 R22：一般調整針對的是新內容，舊判讀失效；取消時由快照還原
    if (!run.versions) run.versions = [{ version: 'v1', date: run.result?.date }];
    for (const s of steps) run.steps[s] = { status: 'pending', log: [], ...carryMs(run.steps[s]) }; // 計時跨調整累加
    run.askRound = 0; delete run.askStopped; delete run.askEndedEarly; delete run.askLimitHit; delete run.askLimit; delete run.backfilled; delete run.backfills;
    delete run.gapScans; if (extra.full) delete run.gapScanned; // 補掃次數每次調整重算；沒重跑掃描時補過的事實還在，不重掃
    run.status = 'running'; run.waiting = null; run.error = null;
    save(run); kick(run);
    return run;
  }

  // ── 重審判讀（T-027 R22）────────────────────────────────────────
  // 判讀不經過 run.status 和步驟機制：run.status 維持 done，進度寫進 run.rebase，佔用 active（AbortController 標 judge）防止重入。
  // 推播一律帶 noSync：判讀不改版本，不觸發 ISSUES.md 同步
  const push = (run) => save(run, { noSync: true });
  const judging = (id) => !!active.get(id)?.judge;
  // 殘留的 running（判讀的行程已經不在，例如伺服器重啟）改成 error 寫回並廣播一次；回傳同一個 run
  function healRebase(run) {
    if (run?.rebase?.status !== 'running' || judging(run.id)) return run;
    run.rebase = { ...run.rebase, status: 'error', error: JUDGE_INTERRUPTED };
    push(run);
    return run;
  }
  // 背景跑判讀：寫回前重讀 run.json 比對 token，對不上或已經不是 running（被取消、被覆蓋）就丟掉結果。
  // 取消或失敗只改 run.rebase，不動 spec 檔、adjustments、run.result
  async function judgeRun(id, ac, prompt, detect, acIds) {
    let patch, r = null;
    try {
      const run0 = store.loadRun(id);
      r = await runClaude({ prompt, schema: S.REBASE_JUDGE, cwd: run0.input.project, model: run0.input.model, tools: 'none', signal: ac.signal, timeoutMs: MINUTES.judge * 60000 });
      patch = judgeOutcome(r?.data, detect, acIds);
    } catch (e) {
      patch = { status: 'error', error: stripAnsi(e?.message || e).slice(0, 500) || '判讀失敗' };
    }
    // 從這裡到釋放 active 之間沒有 await：殘留檢查（healRebase）不會在中間把它當成中斷
    try {
      const cur = store.loadRun(id);
      if (!cur || cur.rebase?.token !== ac.judge || cur.rebase.status !== 'running') return;
      cur.rebase = { ...cur.rebase, ...patch };
      if (r) { addCost(cur, r.cost); addTokens(cur, r.tokens); }
      push(cur);
    } finally { if (active.get(id) === ac) active.delete(id); }
  }
  function rebaseCancel(id) {
    const run = load(id);
    if (run.rebase?.status !== 'running') throw httpError(409, '沒有在判讀');
    const ac = active.get(id);
    if (ac?.judge) { ac.abort(); active.delete(id); }
    run.rebase = { ...run.rebase, status: 'cancelled' };
    push(run);
    return run;
  }

  return {
    active,
    ai, // 內部：測試直接呼叫（T-033 R4）
    // 讀 run 並修掉殘留的判讀中狀態（打開面板時用，R22）；找不到回 null
    loadRun(id) { const r = store.loadRun(id); return r ? healRebase(r) : null; },
    // 開始判讀（R12、R22）：守門與偵測（detect／canRebase）由路由先做；這裡建 run.rebase（token＝時間＋隨機 id）後背景呼叫 AI，立即回 run
    rebaseJudge(id, { detect } = {}) {
      busy(id);
      const run = load(id);
      if (run.status !== 'done' || run.adjusting) throw httpError(409, '只有已完成、沒有在執行或調整的 spec 才能重審');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中');
      if (!detect?.ok || !detect.base || !detect.head) throw httpError(409, detect?.reason || '沒有偵測到基準');
      const at = new Date().toISOString();
      const token = `${at}-${randomUUID().slice(0, 8)}`;
      run.rebase = { status: 'running', token, from: detect.base, to: detect.head, detect, judge: null, ratio: null, suggest: null, error: null, at };
      const acIds = list(run.steps?.spec?.out?.acceptance).map((a) => a?.id).filter(Boolean);
      const prompt = P.rebaseJudgePrompt(run, detect, S.REBASE_JUDGE);
      const ac = Object.assign(new AbortController(), { judge: token });
      active.set(id, ac);
      push(run);
      judgeRun(id, ac, prompt, detect, acIds).catch((e) => console.error('[engine] judge', e));
      return run;
    },
    rebaseCancel,
    // 照判讀修訂（R15）：只收判讀完成（rebase.status==='done'）；canRebase 由路由先重算。沿用調整的第 3 步入口，text 是判讀摘要，
    // adjusting 帶 kind:'重審' 與判讀範圍；新基準由 baseFor 取 rebase.to。寫檔成功 rebase 改 applied，取消調整時快照還原成 done
    rebaseRevise(id) {
      busy(id);
      const run = load(id);
      if (run.status !== 'done' || run.adjusting) throw httpError(409, '只有已完成、沒有在調整的 spec 才能照判讀修訂');
      if (run.rebase?.status !== 'done') throw httpError(409, run.rebase?.status === 'applied' ? '這份判讀已經套用過' : '沒有完成的判讀');
      return beginAdjust(run, judgeSummary(run.rebase), { kind: '重審', rebase: { from: run.rebase.from, to: run.rebase.to } });
    },
    // 整份重跑（R17）：同 rebaseRevise 的守門，接到含新需求調整（full:true，從第 1 步重跑）；text 同一份判讀摘要，
    // 新基準照樣由 baseFor 取 rebase.to（kind 重審優先於 full），紀錄多記 full:true、變更紀錄寫「重審（整份重跑）」
    rebaseRerun(id) {
      busy(id);
      const run = load(id);
      if (run.status !== 'done' || run.adjusting) throw httpError(409, '只有已完成、沒有在調整的 spec 才能整份重跑');
      if (run.rebase?.status !== 'done') throw httpError(409, run.rebase?.status === 'applied' ? '這份判讀已經套用過' : '沒有完成的判讀');
      return beginAdjust(run, judgeSummary(run.rebase), { full: true, kind: '重審', rebase: { from: run.rebase.from, to: run.rebase.to } });
    },
    start(input) {
      const run = newRun(store, input);
      save(run); kick(run);
      return run;
    },
    // 回答第 3 步的一輪。endAsk＝「其餘照建議並結束提問」：沒答的照建議、不再追問；more＝到上限時「再追問 N 輪」（上限加原本的輪數）
    answer(id, { answers = {}, by = '我', reply = '', goal = '', acceptRest = false, acceptPrev = false, endAsk = false, more = false } = {}) {
      busy(id);
      const run = load(id);
      if (run.status !== 'waiting' || run.waiting?.kind !== 'questions') throw httpError(409, '目前沒有在等回答');
      const atLimit = !!run.waiting.atLimit;
      const qs = run.waiting.qids ? list(run.waiting.qids).map((x) => run.questions.find((q) => q.id === x)).filter(Boolean) : askQs(run);
      // 結束提問（含到上限選結束、CC-54 的確認停）：不再追問。沒答的題照建議帶過，記成 AI、必答題標未確認（CC-54），不算回答者確認
      const confirm = !!run.waiting.confirm, back = run.waiting.backfill;
      const ending = endAsk || acceptRest || (atLimit && !more) || confirm;
      // 「其餘全部照上次」（T-010 D20）：只補沿用題（carried），新題照樣要答
      if (acceptPrev || ending) { answers = { ...answers }; for (const q of qs) if (!answers[q.id] && q.carried) answers[q.id] = prevAnswer(q); }
      const missing = ending ? [] : qs.filter((q) => mustAnswer(q) && !(answers[q.id] && (answers[q.id].choice && answers[q.id].choice !== 'other' || String(answers[q.id].text || '').trim())));
      if (missing.length) throw httpError(400, `還有 ${missing.length} 題要你決定：${missing.map((q) => q.id).join('、')}`);
      const who = String(by || '我').trim() || '我';
      const g = String(goal ?? '').trim();
      if (g.length > 2000) throw httpError(400, '更正的目標太長（上限 2000 字）');
      const fresh = qs.map((q) => (answers[q.id] ? decideQ(q, answers[q.id], { by: who, auto: false, date: md() }) : decideQ(q, undefined, { by: 'AI', auto: ending, date: md() })));
      const keep = keepOf(run);
      let rest = run.decisions.filter((d) => !qs.some((q) => q.id === d.q));
      if (g) {
        // 作答時一起更正目標（T-007 R3）：這一段的舊 GOAL 換成新的；調整中只換這次調整的那筆
        if (run.adjusting) Object.assign(run.adjusting, { goal: g, goalBy: who }); else run.goal = { text: g, by: who, date: ymd() };
        rest = [...rest.slice(0, keep), ...rest.slice(keep).filter((d) => d.q !== 'GOAL'), goalDecision(g, { by: who, date: md(), was: run.steps.classify.out?.goalRestated })];
      }
      run.decisions = sortDecisions(run, [...rest, ...fresh]);
      if (String(reply).trim()) run.reply = [run.reply, String(reply).trim()].filter(Boolean).join('\n');
      const st = run.steps.ask;
      if (ending || back) {
        // 補問答完不再追問，直接接回退回前的那一步
        if (!confirm && !back) run.askEndedEarly = true;
        if (atLimit) run.askLimitHit = true;
        finishAsk(run);
        Object.assign(st, { status: 'done', answered: true, endedAt: new Date().toISOString() });
        if (back) st.log.push({ t: Date.now(), kind: 'info', text: `補問已回答，接回第 ${idx(back) + 1} 步` });
      } else {
        if (atLimit && more) run.askLimit = (run.askLimit || askRoundsOf(run.input.maxAskRounds)) + askRoundsOf(run.input.maxAskRounds);
        Object.assign(st, { status: 'pending', answered: true, resume: true });
        st.log.push({ t: Date.now(), kind: 'info', text: `第 ${run.waiting.round || run.askRound} 輪已回答，接著追問` });
      }
      run.status = 'running'; run.waiting = null;
      save(run); kick(run);
      return run;
    },
    // 調整已完成的 spec：存下調整前的快照，保留分類、掃描與原決策，從第 3 步重跑
    adjust(id, { text = '', full = false } = {}) {
      const run = load(id);
      if (run.status !== 'done') throw httpError(409, '只有已完成的 spec 才能調整');
      busy(id);
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中'); // T-027 R22
      const t = String(text ?? '').trim();
      if (!t) throw httpError(400, '請先寫要調整的內容');
      if (t.length > 2000) throw httpError(400, '調整內容太長（上限 2000 字）');
      return beginAdjust(run, t, full ? { full: true } : {});
    },
    // 把待辦裡的缺口回覆寫回 spec（T-018 R3）：回覆寫成決策（依據「待辦回覆」），覆寫 spec 檔升 v1.n、舊檔備份、變更紀錄記一行；不呼叫 AI
    async writeback(id, replies = []) {
      busy(id);
      const run = load(id);
      if (run.status !== 'done' || run.adjusting) throw httpError(409, '只有已完成、沒有在調整的 spec 才能寫回');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中'); // T-027 R22
      if (!list(replies).length) throw httpError(400, '沒有新的缺口回覆');
      delete run.rebase; // T-027 R22：寫回改了內容，舊判讀失效
      const st = run.steps.spec, date = ymd(), version = nextMinor(run);
      const fresh = replies.map((g, k) => ({ id: `D${run.decisions.length + k + 1}`, q: g.gap, question: g.question, choice: g.choice, text: g.text, by: '我', date: md(), basis: '待辦回覆', assumed: false }));
      run.decisions = [...run.decisions, ...fresh];
      const g = await baseFor(run, run.input.project); // T-027 R2、D11：寫回沿用原基準，不取當下 HEAD
      const rec = { kind: '寫回', version, date, text: `寫回待辦回覆：${replies.map((g) => g.gap).join('、')}`, decisions: fresh.map((d) => d.id), ...(g.baseLost ? { baseLost: true } : {}) };
      if (!run.versions) run.versions = [{ version: 'v1', date: run.result?.date }];
      const meta = { version, date, owner: run.input.owner, head: g.head, dirty: g.dirty, passed: st.passed, rounds: list(st.rounds).length || undefined, history: { versions: run.versions, adjustments: [...list(run.adjustments), rec] } };
      const markdown = renderSpec(run, st.out, { lint: st.lint || [], review: st.review || null, meta });
      overwrite(run, run.result.file, markdown, { from: run.result.version, version, written: st.markdown });
      st.markdown = markdown;
      run.result = { ...run.result, version, date, ...(g.full ? { head: g.full } : {}) };
      run.adjustments = [...list(run.adjustments), rec];
      save(run);
      return run;
    },
    // 只換基準（T-027 R10、D6、D10）：不叫 AI、不升版。守門與偵測（detect／canRebase、影響路徑 0）由路由先做，
    // 這裡只讀磁碟上的 spec 檔改兩處檔頭 hash、重產或插入變更紀錄段，記一筆 rebaseOnly，舊檔經 overwrite 進 trash。
    // 推播帶 noSync：不觸發 syncTicket（版本沒變，ISSUES.md 不動）。開始時清掉 run.rebase（R22）；
    // judged＝照「判讀無需改條目」的建議換基準：紀錄多記 judged，判讀改成 applied 留著看（同一份判讀不能再套用）
    rebaseOnly(id, { base, head, head7, judged = false } = {}) {
      busy(id);
      const run = load(id);
      if (run.status !== 'done' || run.adjusting) throw httpError(409, '只有已完成、沒有在調整的 spec 才能只換基準');
      if (run.rebase?.status === 'running') throw httpError(409, '判讀中');
      if (!base || !head) throw httpError(409, '沒有偵測到基準');
      const file = run.result?.file;
      if (!file || !fs.existsSync(file)) throw httpError(409, '找不到 spec 檔，無法改寫');
      const old = fs.readFileSync(file, 'utf8');
      const version = run.result.version || 'v1';
      const rec = { kind: '重審', rebaseOnly: true, ...(judged ? { judged: true } : {}), version, date: ymd(), from: base, to: head, decisions: [] };
      const lines = changelogLines(run, { history: { versions: run.versions ?? [{ version: 'v1', date: run.result.date }], adjustments: [...list(run.adjustments), rec] } });
      const text = rewriteBase(old, head7 || head.slice(0, 7), lines);
      if (text === null) throw httpError(409, '檔頭格式無法改寫');
      if (judged) run.rebase = { ...run.rebase, status: 'applied', appliedVersion: version }; else delete run.rebase;
      const st = run.steps.spec;
      if (!Array.isArray(st.log)) st.log = [];
      overwrite(run, file, text, { from: version, version, written: st.markdown });
      st.markdown = text;
      run.result = { ...run.result, head };
      run.adjustments = [...list(run.adjustments), rec];
      save(run, { noSync: true });
      return run;
    },
    // 更正目標（T-007 R3、D3、D16、D20、D24、D25）：存 run.goal（最後一次為準）並寫成 GOAL 決策；
    // scan 還沒完成 → 從 scan 重跑；沒完成 → 從 ask 重跑；已完成 → 走調整升版；調整中或執行中 → 409
    correctGoal(id, { text = '', by = '我' } = {}) {
      const run = load(id);
      if (active.has(id) || run.status === 'running') throw httpError(409, '這筆還在執行中');
      if (run.adjusting) throw httpError(409, '調整中不能更正目標：先送出或取消這次調整');
      const t = String(text ?? '').trim(), who = String(by || '我').trim() || '我';
      if (!t) throw httpError(400, '請先寫更正後的目標');
      if (t.length > 2000) throw httpError(400, '更正的目標太長（上限 2000 字）');
      if (!run.steps.classify.out) throw httpError(409, '分類還沒完成，還沒有目標重述可以更正');
      if (run.status === 'done') return beginAdjust(run, `更正目標：${t}`, { goal: t, goalBy: who });
      run.goal = { text: t, by: who, date: ymd() };
      resetFrom(run, run.steps.scan.out ? 'ask' : 'scan');
      run.status = 'running';
      save(run); kick(run);
      return run;
    },
    // 第二家失敗暫停後（T-014 R8）：off＝停用第二家，這一步改用主 AI 的結果、之後都不再呼叫第二家；retry＝只重跑第二家
    crossChoice(id, choice) {
      busy(id);
      const run = load(id);
      if (run.status !== 'waiting' || run.waiting?.kind !== 'cross') throw httpError(409, '目前沒有在等第二家的處理方式');
      if (!['off', 'retry'].includes(choice)) throw httpError(400, '只能選停用第二家或重試');
      if (choice === 'off') run.input.cross = { ...run.input.cross, off: true };
      else bumpRetry(run, run.waiting.step);
      run.steps[run.waiting.step].status = 'pending';
      run.status = 'running'; run.waiting = null;
      save(run); kick(run);
      return run;
    },
    // 第 5 步到上限沒過停下後（T-024 R5）：again＝再修訂並審查一輪（補充帶進修訂）；write＝照樣寫檔
    reviewChoice(id, { choice, note = '' } = {}) {
      busy(id);
      const run = load(id);
      if (run.status !== 'waiting' || run.waiting?.kind !== 'review') throw httpError(409, '目前沒有在等審查的選擇');
      if (!['again', 'write'].includes(choice)) throw httpError(400, '只能選再修訂並審查一輪或照樣寫檔');
      if (choice === 'again' && String(note).trim()) run.notes.push(String(note).trim());
      run.steps.spec.holdChoice = choice;
      run.steps.spec.status = 'pending';
      run.status = 'running'; run.waiting = null;
      save(run); kick(run);
      return run;
    },
    cont(id, { note = '' } = {}) {
      busy(id);
      const run = load(id);
      if (run.status !== 'waiting' || run.waiting?.kind !== 'continue') throw httpError(409, '目前沒有在等確認');
      // 補充經 notesBlock 帶進第 5 步的細分、自我審查與修訂（T-016 R5、D5：取代 CC-53 的 withNote）
      if (String(note).trim()) run.notes.push(String(note).trim());
      run.status = 'running'; run.waiting = null;
      save(run); kick(run);
      return run;
    },
    // 重跑：帶補充重跑第 4 步、而且已有草案時，以目前草案為底照補充修訂再審一次（R6、D8），不從頭重寫；
    // 舊紀錄升級成「從草案繼續」時（steps.plan.reviseBase）也照這條走
    rerun(id, { step, note = '' } = {}) {
      busy(id);
      const run = load(id);
      const target = step || run.waiting?.step || STEPS.find((s) => ['error', 'cancelled'].includes(run.steps[s.id].status))?.id;
      if (!target || idx(target) < 0) throw httpError(400, '不知道要重跑哪一步');
      if (run.status === 'running') throw httpError(409, '這筆還在執行中');
      bumpRetry(run, target);
      if (!step && target === 'scan' && run.steps.scan.gaps) {
        // 補掃失敗或被取消後重試（CC-94）：只重跑補掃，不清掉整份掃描
        Object.assign(run.steps.scan, { status: 'pending', error: null });
        Object.assign(run, { status: 'running', error: null, waiting: null });
        save(run); kick(run);
        return run;
      }
      if (run.adjusting && !run.adjusting.full && idx(target) < idx('ask')) throw httpError(409, '調整中不能從分類或掃描重跑');
      const n = String(note).trim();
      const pl = run.steps.plan;
      const reviseBase = target === 'plan' ? (pl.reviseBase || (n && pl.out ? { draft: pl.out, review: pl.review || null } : null)) : null;
      resetFrom(run, target);
      if (n) run.steps[target].rerunNotes = [...list(run.steps[target].rerunNotes), n];
      if (reviseBase) run.steps.plan.reviseBase = reviseBase;
      run.status = 'running';
      save(run); kick(run);
      return run;
    },
    cancel(id) {
      const ac = active.get(id);
      if (ac?.judge) return rebaseCancel(id); // 佔著的是判讀（T-027）：照取消判讀處理，流程狀態不動
      if (ac) { ac.abort(); return load(id); }
      const run = load(id);
      if (run.adjusting && (run.status === 'waiting' || run.status === 'error')) { restoreAdjust(run); save(run); return run; }
      if (run.status === 'waiting' || run.status === 'running') {
        run.status = 'cancelled'; run.waiting = null;
        for (const s of STEPS) if (['running', 'waiting'].includes(run.steps[s.id].status)) run.steps[s.id].status = 'cancelled';
        save(run);
      }
      return run;
    },
    // 伺服器重啟：上次跑到一半的步驟子行程已經死了，標成錯誤讓使用者重試
    recover() {
      for (const run of store.listRuns()) {
        if (run.rebase?.status === 'running') healRebase(run); // T-027 R22：判讀做到一半就重啟 → error「判讀中斷（伺服器重啟）」
        if (run.status !== 'running') continue;
        for (const s of STEPS) if (run.steps[s.id].status === 'running') Object.assign(run.steps[s.id], { status: 'error', error: '伺服器重新啟動，這一步被中斷了，按「重試」再跑一次' });
        run.status = 'error'; run.error = '伺服器重新啟動，流程被中斷';
        save(run, { silent: true });
      }
    },
  };
}

export function httpError(status, message) { return Object.assign(new Error(message), { status }); }

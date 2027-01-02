#!/usr/bin/env node
// v2/test/spec-fake-claude.js — 假的 claude CLI：照提示詞開頭的「［步驟 N／」回固定的 stream-json（內容是教學報告的 T-101 範例）。
// 用法：SP_CLAUDE_BIN=v2/test/spec-fake-claude.js（測試與 --mock 用）
// T-015：同一個步驟號有多支提示詞（「［步驟 2／影響分析］」「［步驟 2／how／why］」「［步驟 3／追問］」「［步驟 4／自我審查］」…），
// 照「步驟號／名稱」對到 DATA 的鍵（KEY）；FAKE_ARGS_LOG／FAKE_PROMPT_LOG 的 step 仍是步驟號，另帶 name。
// 環境變數：FAKE_DELAY（毫秒，預設 250）、FAKE_FAIL=<步驟號>、
//           FAKE_EASY=1（只有一題可回頭的題）、FAKE_ARGS_LOG=<檔案>（把收到的參數逐行附加寫入，給測試檢查旗標）、
//           FAKE_PROMPT_LOG=<檔案>（把 {step, prompt} 逐行附加寫入，給測試檢查提示詞）、
//           FAKE_BRIEF=1（第 2 步多回一題和 brief 已決定題同文字的題，T-007）、FAKE_VIBE_BAD=1（［需求簡報］回非 JSON 文字，T-007）、
//           FAKE_ADJ_NONE=1（調整出題回 0 題）、
//           FAKE_STALE_VER=1（T-010：草案多一條 AC 寫死舊版號 1.0.5，修訂版改成 1.0.6）、
//           FAKE_FOLLOWUP=n（T-015：追問前 n 次各回一題新題，之後 done；FAKE_FOLLOWUP_MUST=1 這些題改成必答、
//             FAKE_FOLLOWUP_DUP=1 另回一題和 Q1 同文字的題、FAKE_FOLLOWUP_NODONE=1 永遠不 done）、
//           FAKE_CONFLICT=1（how／why 回一條和舊決策的衝突）、FAKE_FIX=1（自我審查回一個 fix）、FAKE_ESCAPE=n（自我審查回 n 件漏問）
// T-016：「［步驟 4／大綱］」回企劃大綱（OUTLINE）；「［步驟 4／修訂］」看參數裡的 schema：含 "acceptance" 回完整 PLAN（舊路徑），不含回大綱；
//        第 4 步的自我審查看提示詞裡是大綱清單（OUTLINE_CHECKLIST）還是完整清單（CHECKLIST）回對應的 checklist；
//        「［步驟 5／細分］」回完整 PLAN（FAKE_STALE_VER 掛在這裡）、「［步驟 5／自我審查］」回 review5：
//        FAKE_FIX5=1（第 1 次回一個 fix、之後全過）、FAKE_FIX5=always（每次都回 fix）、
//        FAKE_FIX5=minor（每次只回一條小建議）、FAKE_FIX5=mixed（第 1 次回 blocker＋小建議、之後全過；T-020），次數用暫存計數檔判斷
// T-022：「［步驟 5／修訂］」回改動清單（revise5，FAKE_REVISE5 見該處）；「［步驟 5／編號修補］」見 fixids（FAKE_FIXIDS=bad 回空的改動）；
//        FAKE_DETAIL_DROP、FAKE_REVISE4_DROP 讓細分、第 4 步修訂少幾條（程式要補回）
// T-024：「［步驟 5／補細節］」見 polish（FAKE_POLISH）
// 補問：FAKE_LOW5=1 細分多一條低信心假設，修訂看到補問答案「保存 90 天」才改成信心高（見 detail、revise5）
// 事實查核：「［步驟 2／事實查核］」預設都對；FAKE_FACTFIX=1 更正第 1 條事實與第 1 題的背景和選項（見 factcheck）
// 補掃（CC-94）：「［步驟 2／補掃］」照提示詞列的題回事實（見 gapscan；FAKE_FAIL_GAP=1 回錯誤）；FAKE_GAP3=1 追問每次都多回同一個 factGaps、
//   FAKE_GAP3=new 每次回一個新的缺口（測上限）；FAKE_GAP4=outline｜review 第 4 步大綱或自我審查每次都多回同一個 factGaps（見 withGaps）
// T-033：影響分析改 4 角度（［步驟 2／影響分析・<角度名>］，照步驟 2 的 DATA 回）再合併（［步驟 2／影響分析・合併］，key＝merge）：
//   FAKE_FAIL_ANGLE=<角度名，逗號分隔>（只讓那些角度失敗）、FAKE_FAIL_MERGE=1（合併失敗，測串接備援）、FAKE_MERGE_OUT=<JSON 檔路徑>（合併回這份檔案的內容）、
//   FAKE_DELAY_KEY=2・<角度名>｜2・合併（那個呼叫卡住不回應，測取消）；FAKE_FAIL=2 讓步驟 2 所有呼叫都失敗
// CC-106：FAKE_MAXTURNS=<DATA 鍵，如 factcheck、gapscan> 那一步回 error_max_turns（--max-turns 用完、沒有結構化輸出）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CHECKLIST, OUTLINE_CHECKLIST } from '../core/spec/flow/prompts.js';

const args = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8'); // 多位元組字落在兩個 chunk 交界時不切壞
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', async () => {
  const head = prompt.match(/^［步驟 (\d)／([^］]*)］/) || [];
  const step = prompt.startsWith('［需求簡報］') ? 'vibe' : head[1] || '?';
  const name = head[2] || '';
  const key = KEY[`${step}/${name}`] ?? step;
  if (process.env.FAKE_ARGS_LOG) fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify({ step, name, args, cwd: process.cwd() }) + '\n');
  if (process.env.FAKE_PROMPT_LOG) fs.appendFileSync(process.env.FAKE_PROMPT_LOG, JSON.stringify({ step, name, prompt }) + '\n');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const delay = Number(process.env.FAKE_DELAY ?? 250);
  out({ type: 'system', subtype: 'init', cwd: process.cwd(), tools: [] });
  // FAKE_DELAY_KEY：角度 KEY＝「2・<角度名>」、合併 KEY＝「2・合併」；指定的那個呼叫卡住不回應，直到被取消（子行程被殺）
  if (step === '2' && name.startsWith('影響分析・') && process.env.FAKE_DELAY_KEY === `2・${name.slice('影響分析・'.length)}`) { setInterval(() => {}, 1 << 30); return; }
  if (process.env.FAKE_FAIL === step || (key === 'gapscan' && process.env.FAKE_FAIL_GAP) || (key === 'merge' && process.env.FAKE_FAIL_MERGE) || (process.env.FAKE_FAIL_ANGLE && process.env.FAKE_FAIL_ANGLE.split(',').some((a) => name === `影響分析・${a}`))) {
    await wait(delay);
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' });
    return;
  }
  if (process.env.FAKE_MAXTURNS && process.env.FAKE_MAXTURNS === key) {
    await wait(delay);
    out({ type: 'result', subtype: 'error_max_turns', is_error: true, total_cost_usd: 0.05, usage: { input_tokens: 10, output_tokens: 5 }, num_turns: 41, duration_ms: delay });
    return;
  }
  for (const [name, input] of TOOLS[step] || []) { await wait(delay / 3); out({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } }); }
  out({ type: 'assistant', message: { content: [{ type: 'text', text: '整理結果中。' }] } });
  await wait(delay / 3);
  // FAKE_VIBE_BAD=1：需求簡報回非 JSON 文字、沒有 structured_output（runner 要丟「不是預期的 JSON」）
  if (step === 'vibe' && process.env.FAKE_VIBE_BAD) { out({ type: 'result', subtype: 'success', is_error: false, result: '這不是 JSON，只是一段說明文字。', total_cost_usd: 0.001, num_turns: 1, duration_ms: delay }); return; }
  const data = DATA[key] ? withGaps(key, DATA[key]()) : null;
  if (!data) { out({ type: 'result', is_error: true, result: `假 claude 不認得這個步驟：${step}` }); return; }
  out({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: data, total_cost_usd: 0.0123, usage: { input_tokens: 100, cache_creation_input_tokens: 200, cache_read_input_tokens: 1000, output_tokens: 50 }, num_turns: 3, duration_ms: delay });
});

const KEY = { '2/how／why': 'howwhy', '2/事實查核': 'factcheck', '2/補掃': 'gapscan', '2/影響分析・合併': 'merge','3/追問': 'followup', '4/大綱': 'outline', '4/自我審查': 'review', '4/修訂': 'revise4', '4/依調整修訂': 'revise4','5/細分': 'detail', '3/補題': 'extra','5/自我審查': 'review5', '5/修訂': 'revise5', '5/檢查修補': 'revise5','5/編號修補': 'fixids', '5/補細節': 'polish', '5/邊界審查': 'edge', '6/重審判讀': 'judge' };

// CC-94：第 3、4 步多回 factGaps。new＝缺口編號接在提示詞「已經補掃過」列過的後面（每次都是新的一題）
const GAP_Q = '匯出用的是哪個查詢函式？';
function withGaps(key, data) {
  const g3 = process.env.FAKE_GAP3, g4 = process.env.FAKE_GAP4;
  if (!data || !((g3 && key === 'followup') || (g4 && key === g4))) return data;
  const q = g3 === 'new' && key === 'followup' ? `缺口 ${(prompt.match(/^- 缺口 \d+/gm) || []).length + 1}：${GAP_Q}` : GAP_Q;
  return { ...data, factGaps: [{ q, why: '卡住 R1：不知道要改哪個函式' }] };
}

// FAKE_FIX5（T-016）：第 5 步自我審查的第幾次。計數檔放在 FAKE_ARGS_LOG 旁邊（沒設就系統暫存），以專案路徑＋編號區分 run
const review5Count = () => {
  const t = (prompt.match(/^# SPEC (\S+)/m) || [])[1] || '';
  const f = path.join(path.dirname(process.env.FAKE_ARGS_LOG || path.join(os.tmpdir(), 'x')), `fake-review5-${createHash('sha1').update(`${process.cwd()}|${t}`).digest('hex').slice(0, 12)}.n`);
  const n = (Number(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : 0) || 0) + 1;
  fs.writeFileSync(f, String(n));
  return n;
};

const TOOLS = {
  2: [['Grep', { pattern: 'export' }], ['Read', { file_path: `${process.cwd()}/src/report/export.ts` }], ['Glob', { pattern: '**/*.test.ts' }]],
  4: [['Read', { file_path: `${process.cwd()}/src/report/export.ts` }]],
  5: [['Grep', { pattern: 'notify' }]],
};

const PLAN = () => ({
  title: '匯出報表整年資料與逾時',
  summary: '匯出改成分批查詢＋串流輸出，解決逾時與速度；整年資料走背景處理、完成後寄信通知。單月匯出維持直接下載，不動舊 API。',
  requirements: [{ id: 'R1', text: '匯出偶爾失敗' }, { id: 'R2', text: '匯出太慢' }, { id: 'R3', text: '一次匯出整年資料' }],
  acceptance: [
    { id: 'AC1.1', req: 'R1', kind: '正向', given: '單月 5 萬筆', when: '按下匯出', then: '不會因閘道 30 秒逾時而失敗', test: 'AC1.1 單月五萬筆匯出不逾時' },
    { id: 'AC1.2', req: 'R1', kind: '失敗', given: '資料庫查詢失敗', when: '按下匯出', then: '顯示錯誤訊息，不產出殘缺檔案', test: 'AC1.2 查詢失敗不產出殘缺檔' },
    { id: 'AC2.1', req: 'R2', kind: '正向', given: '單月 5 萬筆', when: '按下匯出', then: '10 秒內開始下載', test: 'AC2.1 單月五萬筆十秒內開始下載' },
    { id: 'AC2.2', req: 'R2', kind: '邊界', given: '0 筆', when: '按下匯出', then: '產出只有表頭的檔案', test: 'AC2.2 零筆只有表頭' },
    { id: 'AC3.1', req: 'R3', kind: '正向', given: '選擇整年', when: '按下匯出', then: '畫面顯示「處理中，完成後寄信通知」', test: 'AC3.1 整年匯出排入背景' },
    { id: 'AC3.2', req: 'R3', kind: '邊界', given: '背景匯出完成', when: '檔案產出', then: '通知信寄出且附下載連結', test: 'AC3.2 完成後寄信' },
  ],
  outOfScope: [{ text: '改成 xlsx 格式', why: 'Q3 決定不做，之後要加也不影響現有功能' }],
  baseline: [{ id: 'B1', text: '既有單月匯出的欄位與順序不變', where: 'src/report/export.ts:42', verify: '新增特性測試：比對改動前後的表頭與前 10 列' }],
  impactMap: [
    { req: 'R1', where: 'src/report/export.ts:42', contact: '單月匯出流程', risk: '中', evidence: 'src/report/export.ts:42（已讀程式）' },
    { req: 'R3', where: 'src/jobs/queue.ts:10', contact: '', risk: '低', evidence: '推測（信心中）' },
  ],
  slices: [
    { id: 'S1', title: '修正逾時', acs: ['AC1.1', 'AC1.2'], blockedBy: [], isolation: '' },
    { id: 'S2', title: '改成串流輸出', acs: ['AC2.1', 'AC2.2'], blockedBy: ['S1'], isolation: '' },
    { id: 'S3', title: '背景處理＋通知', acs: ['AC3.1', 'AC3.2'], blockedBy: ['S2'], isolation: '新行為走新路徑，單月仍走舊 API' },
  ],
  assumptions: [{ text: '整年資料量約為單月的 12 倍', confidence: '中' }],
  commitExample: 'feat: 匯出改成串流輸出 [T-101 AC2.1]',
});

// T-016：企劃大綱（從 PLAN 取欄位；影響範圍只留 where、contact、risk，切片只留 id、title）
const OUTLINE = () => {
  const p = PLAN();
  return {
    title: p.title, summary: p.summary, requirements: p.requirements, outOfScope: p.outOfScope,
    impact: p.impactMap.map(({ where, contact, risk }) => ({ where, contact, risk })),
    risks: ['整年資料量大，背景工作本身也可能逾時'],
    baseline: p.baseline, slices: p.slices.map(({ id, title }) => ({ id, title })), assumptions: p.assumptions,
  };
};

// FAKE_STALE_VER=1（T-010 AC2.5）：多一條 AC 寫死 Claude 端 plugin.json 的版號（測試 commit 的是 1.0.6）
const staleVer = (p, v) => {
  if (!process.env.FAKE_STALE_VER) return p;
  p.acceptance.push({ id: 'AC3.3', req: 'R3', kind: '邊界', given: '升版', when: '看版號', then: `v2/plugins/x/claude/.claude-plugin/plugin.json 版號不是 ${v}`.replace('不是 1.0.6', '是 1.0.6'), test: 'AC3.3 版號' });
  p.slices[2].acs.push('AC3.3');
  return p;
};

// FAKE_BRIEF=1：第 2 步多回一題，題目文字和 brief 已決定題相同（T-007 AC9.3：程式要濾掉）。spec-brief.test.js 的 brief 用同一句
const BRIEF_DUP_Q = '匯出的檔名要不要帶日期？';
const BRIEF_DUP = process.env.FAKE_BRIEF ? [
  { id: 'Q9', kind: '判斷', askWho: '企劃', question: BRIEF_DUP_Q, background: '已在需求問答決定過', blocks: [], reversible: true, options: [{ key: 'A', text: '帶日期', recommended: true }, { key: 'B', text: '不帶', recommended: false }], cost: '檔名不一致', default: '帶日期' },
] : [];

const DATA = {
  1: () => ({
    title: '匯出報表整年資料與逾時', restate: '匯出報表太慢、偶爾失敗，希望能一次匯出整年資料', type: '混合', sizeGuess: 'M',
    requirements: [{ id: 'R1', text: '匯出偶爾失敗', type: 'bug' }, { id: 'R2', text: '匯出太慢', type: '效能' }, { id: 'R3', text: '一次匯出整年資料', type: '新功能' }],
    unclear: ['「很慢」的目標是多久', '整年要即時下載還是背景處理'], scanHints: ['export', 'report', 'timeout'],
    goalRestated: '讓單月匯出不再逾時、變快，並能一次匯出整年資料',
  }),
  2: () => ({
    impacts: [
      { req: 'R1', area: '模組', where: 'src/report/export.ts:42', finding: '一次把資料全部載入記憶體', contact: '單月匯出流程', risk: '中', confidence: '高' },
      { req: 'R1', area: '設定', where: '推測', finding: '閘道 30 秒逾時', contact: '', risk: '中', confidence: '中' },
    ],
    tests: [{ where: 'src/report/export.test.ts', covers: '單月匯出欄位' }],
    recentChanges: [{ commit: 'abc1234', when: '2026-10-30', files: 'src/report/export.ts', note: '上次調整過欄位順序' }],
    facts: [{ q: '匯出功能在哪個檔案？', answer: 'src/report/export.ts 的 exportReport()', evidence: 'src/report/export.ts:12' }],
    docsMismatch: [],
    questions: process.env.FAKE_EASY ? [
      { id: 'Q1', kind: '判斷', askWho: '企劃', question: '要不要順便把格式改成 xlsx？', background: '目前是 csv（src/report/export.ts:30）', blocks: [], reversible: true, options: [{ key: 'A', text: '不做，列入「不做什麼」', recommended: true }, { key: 'B', text: '這次一起做', recommended: false }], cost: '多做會拉長時程', default: '不做，列入「不做什麼」' },
    ].concat(BRIEF_DUP) : [
      { id: 'Q1', kind: '確認', askWho: '技術', question: '失敗是不是集中在資料量大的時候？我推測是 30 秒逾時', background: '推測，信心中：沒看到錯誤 log', blocks: ['R1'], reversible: true, options: [{ key: 'A', text: '對，照逾時處理', recommended: true }, { key: 'B', text: '不對，我提供近一週錯誤 log', recommended: false }], cost: '猜錯會修錯地方', default: '' },
      { id: 'Q2', kind: '判斷', askWho: '企劃', question: '整年匯出要即時下載，還是背景處理完再通知？', background: '即時下載要大改架構（src/report/export.ts:42）', blocks: ['R3'], reversible: false, options: [{ key: 'A', text: '即時下載（要大改架構，規模 L）', recommended: false }, { key: 'B', text: '背景處理＋通知（規模 M、不動舊 API）', recommended: true }, { key: 'C', text: '先限制最多三個月', recommended: false }], cost: '選 A 之後很難回頭', default: '' },
      { id: 'Q3', kind: '判斷', askWho: '企劃', question: '要不要順便把格式改成 xlsx？', background: '目前是 csv', blocks: [], reversible: true, options: [{ key: 'A', text: '不做，列入「不做什麼」', recommended: true }, { key: 'B', text: '這次一起做', recommended: false }], cost: '多做會拉長時程', default: '不做，列入「不做什麼」' },
    ].concat(BRIEF_DUP),
    reversible: { answer: '部分', why: '逾時與串流可以回頭；整年匯出的架構選擇不容易回頭' },
    needsDecision: { answer: true, why: '整年匯出的方式要企劃決定' },
    clarity: '模糊', costOfError: '貴', size: 'M', sizeWhy: '跨匯出與背景工作兩個模組',
    paths: ['src/a.js', 'src/report/export.ts'],
  }),
  // T-033：合併預設回步驟 2 的內容、每個 facts／impacts 項目 singleAngle:false；FAKE_MERGE_OUT 指到 JSON 檔時照檔案回
  merge: () => {
    if (process.env.FAKE_MERGE_OUT) return JSON.parse(fs.readFileSync(process.env.FAKE_MERGE_OUT, 'utf8'));
    const d = DATA[2]();
    return { ...d, impacts: d.impacts.map((x) => ({ ...x, singleAngle: false })), facts: d.facts.map((x) => ({ ...x, singleAngle: false })) };
  },
  factcheck: () => ({
    checks: process.env.FAKE_FACTFIX ? [
      { target: 'fact', index: 0, claim: '匯出功能在 exportReport()', verdict: '錯', correct: '匯出功能在 src/report/exportV2.ts 的 runExport()', evidence: 'src/report/exportV2.ts:8；搜了 export、runExport', options: [] },
      { target: 'question', index: 0, claim: '目前是 csv', verdict: '錯', correct: '目前已經同時支援 csv 與 xlsx（src/report/exportV2.ts:40）', evidence: 'src/report/exportV2.ts:40', options: [{ key: 'A', text: '維持兩種格式', recommended: true }] },
      { target: 'impact', index: 9, claim: '超出範圍', verdict: '錯', correct: '不該套用', evidence: '', options: [] },
    ] : [{ target: 'fact', index: 0, claim: '匯出功能在 exportReport()', verdict: '對', correct: '', evidence: 'src/report/export.ts:12', options: [] }],
  }),
  // CC-94：補掃照提示詞「要補的事實題」的 q 逐題回答
  gapscan: () => {
    const qs = [...prompt.matchAll(/"q": "([^"]+)"/g)].map((m) => m[1]);
    return { facts: qs.map((q) => ({ q, answer: `補掃答案：${q}`, evidence: 'src/report/export.ts:50；搜了 export' })), impacts: [] };
  },
  // T-015 R1b：詳細掃描的第 2 次呼叫（第 3 條 why 故意缺 source，給 lint 的 ⚠）
  howwhy: () => ({
    how: [{ area: '匯出', text: '匯出由 src/report/export.ts 的 exportReport() 處理。它一次把整個月的資料載入記憶體，再組成 csv 回給瀏覽器。整個請求要在閘道的 30 秒內完成。' }],
    whyRecord: [
      { claim: '一次載入全部資料，是最早只有單月匯出時的寫法', source: 'src/report/export.ts:42', kind: 'inference' },
      { claim: '欄位順序是為了對齊會計系統的匯入格式', source: 'src/report/export.ts:30；abc1234', kind: 'quote' },
      { claim: '逾時設 30 秒是閘道的預設值', source: '', kind: 'inference' },
    ],
    whyUnknown: ['當初為什麼選 csv 而不是 xlsx'],
    conflicts: process.env.FAKE_CONFLICT ? [{ decision: '匯出一律即時下載', source: 'docs/specs/T-001_匯出.md D3', req: 'R3', change: '整年匯出改成背景處理', after: '匯出單月即時下載，整年改成背景處理後通知', merge: '單月維持即時下載，只有整年匯出走背景處理', recommend: 'merge', recommendWhy: '單月即時下載的理由還成立，只有整年慢' }] : [],
  }),
  // T-015 R2：追問。已問過的題列在提示詞「已經問過的題」，數其中「追問第」的題就知道是第幾次
  followup: () => {
    const n = Number(process.env.FAKE_FOLLOWUP || 0);
    const asked = new Set(prompt.match(/追問第 \d+ 題/g) || []).size;
    const more = process.env.FAKE_FOLLOWUP_NODONE || asked < n;
    if (!more) return { questions: [], done: true, why: '需求、AC、範圍、開發環境都檢查過，問完了' };
    const must = !!process.env.FAKE_FOLLOWUP_MUST;
    const qs = [{ id: 'Q1', kind: '判斷', askWho: '企劃', question: `追問第 ${asked + 1} 題：通知信要附什麼？`, background: "依答案帶出的後續問題", blocks: must ? ['R3'] : [], reversible: !must, options: [{ key: 'A', text: '附下載連結', recommended: true }, { key: 'B', text: '附檔案', recommended: false }], cost: '附檔太大會被擋信', default: must ? '' : '附下載連結' }];
    if (process.env.FAKE_FOLLOWUP_DUP) qs.push({ id: 'Q2', kind: '確認', askWho: '技術', question: '  失敗是不是集中在資料量大的時候？我推測是 30 秒逾時  ', background: '重問', blocks: [], reversible: true, options: [{ key: 'A', text: '對', recommended: true }, { key: 'B', text: '不對', recommended: false }], cost: '', default: '對' });
    return { questions: qs, done: false, why: '定了背景處理，要問通知內容' };
  },
  // 調整已完成的 spec：依調整內容出題（第 1 題擋 R1＝必答）
  3: () => ({ questions: process.env.FAKE_ADJ_NONE ? [] : [
    { id: 'Q1', kind: '判斷', askWho: '企劃', question: '新的逾時上限也要套用到整年匯出嗎？', background: '整年匯出走背景處理（spec 的 S3）', blocks: ['R1'], reversible: true, options: [{ key: 'A', text: '只套用單月匯出', recommended: true }, { key: 'B', text: '整年也一起套用', recommended: false }], cost: '套錯範圍要再調一次', default: '' },
    { id: 'Q2', kind: '確認', askWho: '技術', question: '錯誤訊息裡寫的秒數要一起改嗎？我推測要', background: '推測，信心中', blocks: [], reversible: true, options: [{ key: 'A', text: '對，一起改', recommended: true }, { key: 'B', text: '不對，訊息不提秒數', recommended: false }], cost: '訊息和實際不符', default: '對，一起改' },
  ] }),
  4: () => staleVer(PLAN(), '1.0.5'),
  outline: () => OUTLINE(),
  // T-014：交叉審查的第二家補題，回一題可以回頭的題（每輪同一題，第 2 輪起會被當成重複丟掉）
  extra: () => ({ questions: [{ id: 'Q1', kind: '判斷', askWho: '企劃', question: '補題：匯出的檔案要不要壓縮？', background: '第二家補的題', blocks: [], reversible: true, options: [{ key: 'A', text: '不壓縮', recommended: true }, { key: 'B', text: '壓成 zip', recommended: false }], cost: '檔案太大會下載很久', default: '不壓縮' }] }),
  // T-022：編號修補把 S3 的 acs 改回細分的樣子（拿掉 FAKE_REVISE5=dangle 加的 AC3.9）；FAKE_FIXIDS=bad 回空的改動清單
  fixids: () => {
    const patch = { title: '', summary: '', commitExample: '', requirements: [], acceptance: [], outOfScope: [], baseline: [], impactMap: [], slices: [], assumptions: [], removed: [] };
    if (!process.env.FAKE_FIXIDS) patch.slices = [staleVer(PLAN(), '1.0.6').slices[2]];
    return patch;
  },
  // T-024：「［步驟 5／補細節］」預設回空的改動；FAKE_POLISH=drop（改 AC1.1 措辭、另要刪 AC1.1，程式要忽略刪除）、
  // dangle（讓 S3 多引用不存在的 AC3.9，程式要立刻編號修補）
  polish: () => {
    const p = staleVer(PLAN(), '1.0.5'), mode = process.env.FAKE_POLISH;
    const patch = { title: '', summary: '', commitExample: '', requirements: [], acceptance: [], outOfScope: [], baseline: [], impactMap: [], slices: [], assumptions: [], removed: [] };
    if (mode === 'drop') { patch.acceptance = [{ ...p.acceptance[0], then: '不會因閘道 30 秒逾時而失敗（補細節）' }]; patch.removed = [{ id: 'AC1.1', reason: '和 AC2.1 重複' }]; }
    if (mode === 'dangle') patch.slices = [{ ...p.slices[2], acs: [...p.slices[2].acs, 'AC3.9'] }];
    return patch;
  },
  // T-022：FAKE_DETAIL_DROP=1 細分少了 R3、B1、S3 和 AC3.x（程式要照大綱補回）
  // FAKE_LOW5=1：細分多一條信心「低」的假設 H2（程式要退回第 3 步補問）；FAKE_VERIFY5=1：多一條「待查證」的推測（不補問、不擋定案）
  detail: () => {
    const p = staleVer(PLAN(), '1.0.5');
    if (process.env.FAKE_LOW5) p.assumptions = [...p.assumptions, { text: '匯出檔案的保存天數由營運決定，先照 30 天寫', confidence: '低' }];
    if (process.env.FAKE_VERIFY5) p.assumptions = [...p.assumptions, { text: '推測佇列入口是 src/jobs/queue.ts 的 enqueue()；開工時讀該檔確認，不成立就找 jobs 底下的入口', confidence: '待查證' }];
    if (!process.env.FAKE_DETAIL_DROP) return p;
    return { ...p, requirements: p.requirements.filter((x) => x.id !== 'R3'), acceptance: p.acceptance.filter((x) => x.req !== 'R3'), baseline: [], slices: p.slices.filter((x) => x.id !== 'S3') };
  },
  // CC-66：「［步驟 5／邊界審查］」一律全過、沒有 fix（不動 FAKE_FIX5 的計數）
  edge: () => ({ checklist: CHECKLIST.map((item) => ({ item, pass: true, note: '' })), fixes: [], escapes: [], canStart: true }),
  review5: () => {
    const f5 = process.env.FAKE_FIX5;
    const BLOCKER = { target: 'AC3.2', problem: '通知信寄給誰沒寫', suggestion: '寄給按下匯出的人' };
    const MINOR = { target: 'AC1.1', problem: '「匯出」可以改叫「下載」', suggestion: '措辭統一成下載', severity: 'minor' };
    // T-020：minor＝每次只回一條小建議；mixed＝第 1 次回 blocker＋minor，之後全過
    const fixes = f5 === 'minor' ? [MINOR]
      : f5 === 'mixed' ? (review5Count() === 1 ? [{ ...BLOCKER, severity: 'blocker' }, MINOR] : [])
      : f5 === 'always' || (f5 === '1' && review5Count() === 1) ? [BLOCKER] : [];
    return { checklist: CHECKLIST.map((item) => ({ item, pass: true, note: '' })), fixes, escapes: [], canStart: true };
  },
  // T-022：FAKE_REVISE4_DROP=1 大綱的修訂少了 B1、S3（審查觸發的要補回，帶補充重跑的只記錄）
  revise4: () => {
    if (args.join(' ').includes('"acceptance"')) return DATA[6]();
    const o = { ...OUTLINE(), summary: `${OUTLINE().summary}（修訂：通知信寄給按下匯出的人）` };
    return process.env.FAKE_REVISE4_DROP ? { ...o, baseline: [], slices: o.slices.filter((x) => x.id !== 'S3') } : o;
  },
  // T-015 R5：自我審查（判準在需求層級；實作層級的問題寫 fixes，漏問寫 escapes）
  review: () => ({
    checklist: (prompt.includes(OUTLINE_CHECKLIST[0]) ? OUTLINE_CHECKLIST : CHECKLIST).map((item) => ({ item, pass: true, note: '' })),
    fixes: process.env.FAKE_FIX ? [{ target: 'AC3.2', problem: '通知信內容沒寫', suggestion: '通知信寄給按下匯出的人，附下載連結' }] : [],
    escapes: Array.from({ length: Number(process.env.FAKE_ESCAPE || 0) }, (_, i) => ({ missing: `漏問第 ${i + 1} 件：整年匯出的檔案要保留多久？`, suggestion: '保留 30 天', shouldBeAsked: '步驟 3 追問／商業規則', slice: 'S3', ac: 'AC3.2' })),
    canStart: true,
  }),
  6: () => { const p = staleVer(PLAN(), '1.0.6'); p.acceptance[5].then = '通知信寄給按下匯出的人，附下載連結'; return p; },
  // T-022：第 5 步修訂回改動清單（PATCH）。預設＝改 AC3.2（FAKE_STALE_VER 時另把 AC3.3 的版號改成 1.0.6）；
  // FAKE_REVISE5=remove（刪 AC3.2、改寫成新的 AC3.3、S3 跟著改）、dangle（另讓 S3 多引用不存在的 AC3.9）
  revise5: () => {
    const p6 = DATA[6](), mode = process.env.FAKE_REVISE5;
    const patch = { title: '', summary: '', commitExample: '', requirements: [], acceptance: [], outOfScope: [], baseline: [], impactMap: [], slices: [], assumptions: [], removed: [] };
    if (mode === 'remove') {
      patch.acceptance = [{ id: 'AC3.3', req: 'R3', kind: '邊界', given: '背景匯出完成', when: '檔案產出', then: '通知信寄給按下匯出的人，附下載連結', test: 'AC3.3 完成後寄信給本人' }];
      patch.slices = [{ ...p6.slices[2], acs: ['AC3.1', 'AC3.3'] }];
      patch.removed = [{ id: 'AC3.2', reason: '改寫成 AC3.3' }];
      return patch;
    }
    patch.acceptance = p6.acceptance.filter((a) => a.id === 'AC3.2' || a.id === 'AC3.3');
    // FAKE_LOW5：決策紀錄裡有補問的答案（保存 90 天）才把 H2 改成照決策寫、信心高
    if (process.env.FAKE_LOW5 && prompt.includes('保存 90 天')) patch.assumptions = [{ id: 'H2', text: '匯出檔案保存 90 天（照補問的決定）', confidence: '高' }];
    if (mode === 'dangle') patch.slices = [{ ...p6.slices[2], acs: [...p6.slices[2].acs, 'AC3.9'] }];
    return patch;
  },
  // T-027：「［步驟 6／重審判讀］」。AC 清單取提示詞「AC 清單（…）：AC1.1、AC1.2」那一行、漂移 commit 取「- <7 碼> 標題」的第一筆：
  // 預設第一條 AC 需改（引用第一筆漂移 commit）、其餘不受影響；FAKE_JUDGE=bad（verdict 不在列舉內）、miss（漏掉最後一條 AC）；
  // FAKE_JUDGE_FILE=<json 檔>：原樣回檔案內容
  judge: () => {
    if (process.env.FAKE_JUDGE_FILE) return JSON.parse(fs.readFileSync(process.env.FAKE_JUDGE_FILE, 'utf8'));
    const acs = ((prompt.match(/^AC 清單[^：\n]*：(.*)$/m) || [])[1] || '').split('、').map((s) => s.trim()).filter((s) => /^AC/.test(s));
    const first = (prompt.match(/^- ([0-9a-f]{7}) /m) || [])[1];
    const ids = process.env.FAKE_JUDGE === 'miss' ? acs.slice(0, -1) : acs;
    const items = ids.map((id, i) => ({ id, verdict: i === 0 ? (process.env.FAKE_JUDGE === 'bad' ? '看不懂' : '需改') : '不受影響', commits: i === 0 && first ? [first] : [], reason: i === 0 ? '漂移 commit 改了這條 AC 依賴的行為' : '漂移 commit 沒碰到' }));
    return { items, overturned: [], conflicts: [] };
  },
  // 需求簡報（T-007）：brief，含完成怎麼證明、2 題讀檔能回答、1 題要人決定
  vibe: () => ({
    schemaVersion: 1, goal: '使用者能一次匯出整年的報表，單月匯出不再逾時', background: '現在只能匯出單月，資料量大時會逾時',
    do: ['匯出加「整年」選項', '單月匯出改成不逾時'], dont: ['不改 csv 欄位格式'], ac: ['單月 5 萬筆匯出不逾時', '整年匯出完成後收到通知'],
    proof: ['單月 5 萬筆的匯出測試輸出', '整年匯出完成通知的截圖'],
    open: [
      { id: 'O1', kind: '確認', askWho: '技術', question: '現在的匯出 API 一次載入全部資料嗎？', background: '推測，信心中', blocks: [], reversible: true, options: [{ key: 'A', text: '是，一次載入', recommended: true }, { key: 'B', text: '不是，已經分批', recommended: false }], cost: '猜錯會修錯地方', default: '是，一次載入', resolveBy: 'lookup' },
      { id: 'O2', kind: '確認', askWho: '技術', question: '閘道逾時是幾秒？', background: '推測 30 秒', blocks: [], reversible: true, options: [{ key: 'A', text: '30 秒', recommended: true }, { key: 'B', text: '60 秒', recommended: false }], cost: '目標時間抓錯', default: '30 秒', resolveBy: 'lookup' },
      { id: 'O3', kind: '判斷', askWho: '企劃', question: '整年匯出要即時下載，還是背景處理完寄信？', background: '即時下載要大改架構', blocks: ['R3'], reversible: false, options: [{ key: 'A', text: '即時下載', recommended: false }, { key: 'B', text: '背景處理＋寄信', recommended: true }], cost: '選錯之後很難回頭', default: '', resolveBy: 'human' },
    ],
  }),
};

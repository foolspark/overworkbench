// node --test v2/test/spec-*.test.js— 純函式：lint、確認訊息、Markdown 輸出
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintSpec, lintOutline, confirmMessage, renderSpec, traceRows, touchedPaths, mustAnswer } from '../core/spec/flow/render.js';
import { extractJson } from '../core/spec/flow/claude.js';
import { mdToHtml } from '../web/js/spec-md.js';

const spec = () => ({
  title: 't', summary: '',
  requirements: [{ id: 'R1', text: 'a' }, { id: 'R2', text: 'b' }],
  acceptance: [
    { id: 'AC1.1', req: 'R1', kind: '正向', given: 'g', when: 'w', then: 't', test: 'AC1.1 x' },
    { id: 'AC1.2', req: 'R1', kind: '邊界', given: 'g', when: 'w', then: 't', test: '' },
    { id: 'AC2.1', req: 'R2', kind: '正向', given: 'g', when: 'w', then: 't', test: '' },
    { id: 'AC2.2', req: 'R2', kind: '失敗', given: 'g', when: 'w', then: 't', test: '' },
  ],
  outOfScope: [{ text: 'x', why: 'y' }],
  baseline: [{ id: 'B1', text: 'old', where: 'src/a.ts:1', verify: 'test' }],
  impactMap: [{ req: 'R1', where: 'src/a.ts:12, src\\b.ts:3', contact: '舊流程', risk: '中', evidence: '' }, { req: 'R2', where: '推測', contact: '', risk: '低', evidence: '' }],
  slices: [{ id: 'S1', title: 's', acs: ['AC1.1', 'AC1.2'], blockedBy: [], isolation: '' }, { id: 'S2', title: 's', acs: ['AC2.1', 'AC2.2'], blockedBy: ['S1'], isolation: '' }],
  assumptions: [], commitExample: 'feat: x [T-1 AC1.1]',
});
const fails = (l) => l.filter((x) => !x.ok).map((x) => x.item);

test('lint：完整的 spec 全部通過', () => { assert.deepEqual(fails(lintSpec(spec())), []); });

test('lint：抓得到缺 AC、沒涵蓋、引用錯、循環、缺邊界、缺基準線', () => {
  const s = spec();
  s.requirements.push({ id: 'R3', text: 'c' });
  s.acceptance.push({ id: 'AC4.1', req: 'R9', kind: '正向', given: '', when: '', then: '' });
  s.slices[0].blockedBy = ['S2'];
  s.slices[1].acs.push('AC7.7');
  s.acceptance = s.acceptance.filter((a) => a.id !== 'AC2.2');
  s.baseline = [];
  const f = fails(lintSpec(s));
  for (const item of ['每條需求都有驗收條件', '每條驗收條件都對得到需求', '每條驗收條件都被切片涵蓋', '切片引用的 AC 與擋住關係都存在、沒有循環', '每條需求都有正向和邊界（或失敗）案例', '有接觸舊行為的地方就有基準線']) assert.ok(f.includes(item), item);
});

test('lint：S 規模只要求正向、可以沒有「不做什麼」；未確認決策是警告不是失敗', () => {
  const s = spec();
  s.acceptance = s.acceptance.filter((a) => a.kind === '正向');
  s.slices = [{ id: 'S1', title: 's', acs: ['AC1.1', 'AC2.1'], blockedBy: [] }];
  s.outOfScope = [];
  const l = lintSpec(s, { size: 'S', decisions: [{ id: 'D1', assumed: true }] });
  assert.deepEqual(fails(l), []);
  assert.ok(l.some((x) => x.warn && /D1/.test(x.note)));
});

test('mustAnswer：不能回頭或會擋住的題一定要回覆', () => {
  assert.equal(mustAnswer({ reversible: true, blocks: [] }), false);
  assert.equal(mustAnswer({ reversible: false, blocks: [] }), true);
  assert.equal(mustAnswer({ reversible: true, blocks: ['R1'] }), true);
});

test('確認訊息：只放要問別人的題，必答題列選項、其他附預設', () => {
  const m = confirmMessage({ ticketId: 'T-1', title: '匯出', questions: [
    { id: 'Q1', askWho: '企劃', question: '要背景處理嗎？', reversible: false, blocks: [], options: [{ key: 'A', text: '要', recommended: true }, { key: 'B', text: '不要' }] },
    { id: 'Q2', askWho: '自己', question: '用哪個函式？', reversible: true, blocks: [], options: [] },
    { id: 'Q3', askWho: '企劃', question: '寄給誰？', reversible: true, blocks: [], default: '申請人', options: [] },
  ] });
  assert.equal(m, '〔T-1 匯出〕我打算這樣做，麻煩看一下：\n1.（要你決定，回覆後才動工）要背景處理嗎？（A 要（建議）／B 不要）\n2.（沒回就照這樣）寄給誰？ → 申請人');
  assert.equal(confirmMessage({ ticketId: 'T-1', title: 'x', questions: [] }), '');
});

test('trace 與路徑', () => {
  assert.deepEqual(traceRows(spec(), 'T-1')[0], { req: 'R1', ac: 'AC1.1', slices: ['S1'], tag: '[T-1 AC1.1]', test: 'AC1.1 x', status: '未開始' });
  assert.deepEqual(touchedPaths(spec()), ['src/a.ts', 'src/b.ts']);
});

test('renderSpec：表格裡的 | 會跳脫、原文逐行引用', () => {
  const s = spec();
  s.impactMap[0].contact = 'a|b';
  const run = { input: { ticketId: 'T-1', raw: '第一行\n第二行', mode: 'gate', model: 'opus', source: {} }, steps: { classify: { out: { title: 't', type: 'bug', sizeGuess: 'S' } }, scan: { out: { size: 'M', clarity: '清楚', costOfError: '貴' } } }, decisions: [] };
  const md = renderSpec(run, s, { meta: { version: 'v1', date: '2026-11-06', head: 'abc1234' } });
  assert.match(md, /a\\\|b/);
  assert.match(md, /  > 第一行\n  > 第二行/);
  assert.match(md, /規模：M（初判 S）/);
  assert.match(md, /git log abc1234\.\.HEAD -- src\/a\.ts src\/b\.ts/);
  assert.match(mdToHtml(md), /<td>a\|b<\/td>/);
});

// T-016 D8：取代「定案審查已修訂時標結論」——結論只看最後一次審查，不因修訂過就標通過
test('AC3.4 定案審查結論只看最後一次審查，不因修訂過就標通過', () => {
  const run = { input: { ticketId: 'T-1', raw: 'x', mode: 'gate', source: {} }, steps: { classify: { out: {} }, scan: { out: { size: 'M' } } }, decisions: [] };
  const review = { checklist: [{ item: '基準線', pass: false, note: '缺 B6' }], fixes: [], escapes: [],
    gaps: [{ slice: 'S1', ac: 'AC1.1', missing: '機身怎麼找？', kind: '事實', suggestion: '依名稱找' }] };
  const md = renderSpec(run, spec(), { review, meta: { passed: false, rounds: 3 } });
  const sec = md.split('## 定案審查\n')[1].split('\n## ')[0];
  assert.match(sec, /\*\*結論：還不能只靠這份 spec 開工\*\*/);
  assert.match(sec, /^- ❌ 基準線｜未通過/m);
  assert.match(sec, /^- ❌ 〔S1／AC1.1〕機身怎麼找？/m);
  assert.ok(!/^- ✅ .*(基準線｜|機身怎麼找)/m.test(sec), '兩項都沒有 ✅');
  assert.ok(!md.includes('已修訂'));
  const ok = { checklist: [{ item: '基準線', pass: true, note: '' }], fixes: [], escapes: [], canStart: true };
  assert.match(renderSpec(run, spec(), { review: ok, meta: { passed: true, rounds: 1 } }), /\*\*結論：可以只靠這份 spec 開工。\*\*/);
  // 結論跟著 meta.passed（最後一輪的判定），不是自己從 review 重算
  assert.match(renderSpec(run, spec(), { review: ok, meta: { passed: false, rounds: 3 } }), /\*\*結論：還不能只靠這份 spec 開工\*\*/);
});

const miniRun = () => ({ input: { ticketId: 'T-1', raw: 'x', mode: 'gate', model: 'opus', source: {} }, steps: { classify: { out: {} }, scan: { out: { size: 'M' } } }, decisions: [] });
const changelog = (md) => md.split('## 變更紀錄\n')[1].split('\n\n')[0].split('\n').filter((l) => l.startsWith('- '));

test('B7 特性：沒有調整歷程時，標題 v1、變更紀錄只有一行初版', () => {
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1', date: '2026-11-06' } });
  assert.match(md, /^# SPEC T-1 v1：t\n/);
  assert.deepEqual(changelog(md), ['- v1 2026-11-06 初版（需求規格；模式：關鍵題才停；模型：opus）']);
});

test('AC3.2 變更紀錄的調整內容壓成單行並截斷', () => {
  const text = '第一行：AC2.1 的逾時改成 60 秒\n  第二行：' + '錯誤訊息也一起改'.repeat(12);
  const flat = text.replace(/\s*\r?\n\s*/g, ' ');
  assert.ok(flat.length > 80);
  const history = { versions: [{ version: 'v1', date: '2026-11-06' }], adjustments: [{ version: 'v1.1', date: '2026-11-19', text, decisions: ['D4'] }] };
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1.1', date: '2026-11-19', history } });
  assert.match(md, /^# SPEC T-1 v1\.1：t\n/);
  assert.deepEqual(changelog(md), ['- v1 2026-11-06 初版（需求規格；模式：關鍵題才停；模型：opus）', `- v1.1 2026-11-19 調整：${flat.slice(0, 80)}…（新決策 D4）`]);
});

test('lintSpec：低信心假設擋下開工', () => {
  const s = spec();
  s.assumptions = [{ text: '原框可以單獨隱藏', confidence: '低' }];
  const r = lintSpec(s, { size: 'M', decisions: [] }).find((x) => x.item === '沒有低信心的假設');
  assert.equal(r.ok, false);
  assert.match(r.note, /原框可以單獨隱藏/);
});

test('lintSpec：假設提到檔案或程式名稱時提醒（不擋）', () => {
  const s = spec();
  s.assumptions = [{ text: 'FBX 材質支援 _BaseColor 覆寫', confidence: '中' }, { text: '大小讀 Line_3V3.prefab 的 BoxCollider', confidence: '中' }, { text: '企劃希望預設開', confidence: '中' }];
  const r = lintSpec(s, { size: 'M', decisions: [] }).find((x) => x.item === '假設裡沒有查得到的事實');
  assert.ok(r.ok && r.warn);
  assert.match(r.note, /^2 條/);
  s.assumptions = [{ text: '企劃希望預設開', confidence: '中' }];
  assert.ok(!lintSpec(s, { size: 'M', decisions: [] }).some((x) => x.item === '假設裡沒有查得到的事實'));
});

test('extractJson：容忍前後雜訊與字串裡的大括號', () => {
  assert.deepEqual(extractJson('好的：\n```json\n{"a":"}{","b":{"c":1}}\n```\n📌 接續 {x}'), { a: '}{', b: { c: 1 } });
  assert.equal(extractJson('沒有'), null);
});

test('md.js：跳脫 HTML、巢狀清單', () => {
  const html = mdToHtml('- a <b>\n  - b\n- c');
  assert.ok(!html.includes('<b>'));
  assert.equal(html, '<ul><li>a &lt;b&gt;<ul><li>b</li></ul></li><li>c</li></ul>');
});

// ── T-004 S1：summary 保留分段 ──
// 頁首兩行引言之後、「## 人讀重點」前的空行之前
const headTail = (md) => { const L = md.split('\n'); return L.slice(4, L.indexOf('## 人讀重點') - 1); };

test('AC4.1 renderSpec 保留 summary 的分段與條列', () => {
  const s = spec();
  s.summary = '第一段\n\n第二段\n- 條列一\n- 條列二';
  const md = renderSpec(miniRun(), s, { meta: { version: 'v1', date: '2026-11-20' } });
  assert.deepEqual(headTail(md), ['', '第一段', '', '第二段', '- 條列一', '- 條列二']);
});

test('AC4.2 summary 行首 # 跳脫，預覽還原且不變成標題', () => {
  const s = spec();
  s.summary = '說明\n   ## 不是標題   \n結尾';
  const md = renderSpec(miniRun(), s, { meta: { version: 'v1', date: '2026-11-20' } });
  assert.deepEqual(headTail(md), ['', '說明', '\\## 不是標題', '結尾']);
  const html = mdToHtml(headTail(md).join('\n'));
  assert.equal(html, '<p>說明<br>## 不是標題<br>結尾</p>');
  assert.ok(!/<h2>/.test(html) && !html.includes('\\'));
});

test('AC4.3 單行或空 summary 輸出與舊版相同（# 開頭照 AC4.2 跳脫）', () => {
  const at = (summary) => { const s = spec(); s.summary = summary; return headTail(renderSpec(miniRun(), s, { meta: { version: 'v1', date: '2026-11-20' } })); };
  assert.deepEqual(at('  單行說明，舊 run  '), ['', '單行說明，舊 run']);
  assert.deepEqual(at('# 單行'), ['', '\\# 單行']);
  assert.deepEqual(at(''), []);
  assert.deepEqual(at('  \n\n  '), []);
});

test('AC4.4 PLAN schema 的 summary 描述要求分段', async () => {
  const { PLAN } = await import('../core/spec/flow/schemas.js');
  const d = PLAN.properties.summary;
  assert.equal(d.type, 'string');
  assert.match(d.description, /2～4 段/);
  assert.match(d.description, /空一行/);
  assert.match(d.description, /「- 」條列/);
  assert.ok(!d.description.includes('一段'));
});

test('AC1.1 renderSpec 追溯鏈帶驗證題硬性分行規則', () => {
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1', date: '2026-11-20' } });
  const trace = md.split('## 追溯鏈（Trace）\n')[1].split('\n## ')[0];
  for (const k of ['一題只放一個 AC', '基準線寫進', '前置：', '步驟 1：', '預期 1：', '驗證預期', '不超過 80 字', '最後一行預期的句尾']) assert.ok(trace.includes(k), k);
  assert.ok(!md.includes('一個 AC 一題，寫清楚操作步驟和預期結果'));
  assert.ok(trace.includes('只算標籤後面的內文，不含句尾的選項括號、「（驗證預期 n）」和「→ 答案」'));
});

test('AC1.3 規則文字寫明 80 字算法，範例題本身通過格式檢查', async () => {
  const { parseIssues } = await import('../core/issues.js');
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1', date: '2026-11-20' } });
  const trace = md.split('## 追溯鏈（Trace）\n')[1].split('\n## ')[0];
  assert.match(trace, /不超過 80 字：只算標籤後面的內文.*用字元數計算/);
  const example = trace.split('```\n')[1];
  const [q] = parseIssues(example)[0].asks;
  assert.ok(q.lines.length >= 2, '範例要帶子行');
  assert.deepEqual(q.bad, []);
});

// ── T-007 S2：why 紀錄（AC1.6、AC2.1、AC2.2）─────────────────────
const whyRun = (whyRecord, extra = {}) => ({ ...miniRun(), steps: { classify: { out: {} }, scan: { out: { size: 'M', howItWorks: '現在這樣運作。', whyRecord, whyUnknown: [], ...extra } } } });

test('AC1.6 推論不設上限只顯示條數', () => {
  const why = Array.from({ length: 12 }, (_, i) => ({ claim: `理由第 ${i + 1} 條`, source: `src/a.js:${i + 1}`, kind: i < 10 ? 'inference' : 'quote', trace: { verified: null, refs: [] } }));
  const md = renderSpec(whyRun(why), spec(), { meta: { version: 'v1', date: '2026-11-24' } });
  const sec = md.split('## 為什麼長這樣\n')[1].split('\n## ')[0];
  for (let i = 1; i <= 12; i++) assert.ok(sec.includes(`理由第 ${i} 條`), `第 ${i} 條被截掉`);
  assert.ok(sec.includes('推論 10 條／共 12 條'));
  assert.ok(md.indexOf('## 現在怎麼運作') < md.indexOf('## 為什麼長這樣'));
  assert.ok(md.indexOf('## 為什麼長這樣') < md.indexOf('## 影響地圖'));
});

test('AC2.1 缺 source 的 whyRecord 被標出', () => {
  const scan = { whyRecord: [{ claim: '一次載入全部資料是為了讓匯出程式寫起來簡單（推論）', source: '', kind: 'inference' }, { claim: 'ok', source: 'a.js:1', kind: 'quote' }] };
  const l = lintSpec(spec(), { size: 'M', decisions: [], scan });
  const it = l.find((x) => x.item === 'why 紀錄每條都有來源');
  assert.ok(it, '有這一項');
  assert.equal(it.ok, true);
  assert.equal(it.warn, true);
  assert.ok(it.note.includes(scan.whyRecord[0].claim.slice(0, 30)));
  const md = renderSpec(whyRun(scan.whyRecord), spec(), { lint: l, meta: { version: 'v1', date: '2026-11-24' } });
  assert.ok(md.includes('- ⚠ （程式檢查）why 紀錄每條都有來源'));
});

test('AC2.2 來源齊全或舊紀錄不誤報', () => {
  const old = lintSpec(spec(), { size: 'M', decisions: [] });
  const full = lintSpec(spec(), { size: 'M', decisions: [], scan: { whyRecord: [{ claim: 'c', source: 'a.js:1', kind: 'quote' }] } });
  const it = full.find((x) => x.item === 'why 紀錄每條都有來源');
  assert.equal(it.warn, false);
  assert.deepEqual(full.filter((x) => x !== it), old, '既有檢查項的數量與結果不變');
  const legacy = lintSpec(spec(), { size: 'M', decisions: [], scan: { size: 'M', impacts: [] } });
  assert.deepEqual(legacy, old, '舊紀錄（沒有 whyRecord）不加這一項');
  assert.deepEqual(lintSpec(spec(), { size: 'M', decisions: [], scan: undefined }), old, '不傳 scan 時和改動前深度相等');
});

// ── T-016 S1：大綱檢查 ───────────────────────────────────────────
const outline = () => ({
  title: 't', summary: 's',
  requirements: [{ id: 'R1', text: 'a' }, { id: 'R2', text: 'b' }],
  outOfScope: [{ text: 'x', why: 'y' }],
  impact: [{ where: 'src/a.ts:12', contact: '舊流程', risk: '中' }],
  risks: ['r'],
  baseline: [{ id: 'B1', text: 'old', where: 'src/a.ts:1', verify: 'test' }],
  slices: [{ id: 'S1', title: '第一片' }, { id: 'S2', title: '第二片' }],
  assumptions: [{ text: '量級', confidence: '中' }],
});

test('AC1.3 lintOutline 不要求 AC，只檢查大綱必要欄位', () => {
  assert.deepEqual(fails(lintOutline(outline(), { size: 'M' })), [], '沒有 AC 也全過');
  const noTitle = outline(); noTitle.slices[1].title = '';
  assert.deepEqual(fails(lintOutline(noTitle, { size: 'M' })), ['每個切片都有標題']);
  const noOos = outline(); noOos.outOfScope = [];
  assert.deepEqual(fails(lintOutline(noOos, { size: 'M' })), ['「不做什麼」有寫']);
  assert.deepEqual(fails(lintOutline(noOos, { size: 'S' })), [], 'S 規模可以沒有不做什麼');
});

// ── T-016 S3：掃描摘要只把相關測試與文件不一致併進正文 ─────────────────
const scanRun = (scan) => ({ input: { ticketId: 'T-1', raw: 'x', mode: 'gate', source: {} }, steps: { classify: { out: {} }, scan: { out: { size: 'M', ...scan } } }, decisions: [] });

test('AC6.2 掃描摘要只把相關測試與文件不一致併進正文', () => {
  const md = renderSpec(scanRun({
    facts: [{ q: '在哪？', answer: 'a.js', evidence: 'a.js:1' }], tests: [{ where: 'a.test.js', covers: '匯出' }],
    recentChanges: [{ commit: 'abc', when: '11-01', files: 'a.js', note: 'x' }], docsMismatch: [{ doc: 'README', mismatch: '舊說法' }],
  }), spec(), { meta: { version: 'v1' } });
  for (const k of ['附錄：掃描摘要', '已查證的事實', '近期改動']) assert.ok(!md.includes(k), k);
  const log = md.indexOf('## 變更紀錄'), t = md.indexOf('## 相關測試'), m = md.indexOf('## 文件和程式不一致');
  assert.ok(t > 0 && m > 0 && t < log && m < log, `段落位置：${t} ${m} ${log}`);
  assert.ok(md.includes('`a.test.js`：匯出') && md.includes('README：舊說法'));
});

test('AC6.3 掃描沒有相關測試與不一致時不出空段', () => {
  const md = renderSpec(scanRun({ facts: [{ q: '在哪？', answer: 'a.js', evidence: '' }], tests: [], docsMismatch: [] }), spec(), { meta: { version: 'v1' } });
  assert.ok(!md.includes('相關測試') && !md.includes('文件和程式不一致'));
});

// ── T-027 S4：變更紀錄依 kind 分流（R16）──────────────────────────
const A40 = 'abc1234' + '0'.repeat(33), B40 = 'def5678' + '1'.repeat(33);
const hist = (adjustments, versions = [{ version: 'v1', date: '2026-11-06' }]) => ({ versions, adjustments });
const V1 = '- v1 2026-11-06 初版（需求規格；模式：關鍵題才停；模型：opus）';

test('B6 特性：沒有 kind 的舊紀錄與寫回紀錄照舊輸出「調整：」', () => {
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1.2', date: '2026-11-20', history: hist([
    { version: 'v1.1', date: '2026-11-19', text: 'AC2.1 的逾時改成 60 秒', decisions: ['D4', 'D5'] },
    { version: 'v1.2', date: '2026-11-20', text: '寫回待辦回覆：GAP-1', decisions: [] },
  ]) } });
  assert.deepEqual(changelog(md), [V1, '- v1.1 2026-11-19 調整：AC2.1 的逾時改成 60 秒（新決策 D4–D5）', '- v1.2 2026-11-20 調整：寫回待辦回覆：GAP-1（無新決策）']);
});

test('AC16.1 重審紀錄的變更紀錄格式', () => {
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1.2', date: '2026-12-14', history: hist([
    { kind: '調整', version: 'v1.1', date: '2026-12-13', text: 'AC2.1 的逾時改成 60 秒', decisions: ['D4'] },
    { kind: '重審', version: 'v1.2', date: '2026-12-14', from: A40, to: B40, decisions: ['D14', 'D15'], ratio: 0.25, suggest: 'revise', items: 3, overturned: 0 },
  ]) } });
  const cl = changelog(md);
  assert.deepEqual(cl, [V1, '- v1.1 2026-12-13 調整：AC2.1 的逾時改成 60 秒（新決策 D4）', '- v1.2 2026-12-14 重審：自 abc1234..def5678（新決策 D14–D15）']);
  const dateOf = (l) => l.split(' ')[2];
  assert.match(dateOf(cl[2]), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(dateOf(cl[2]).length, dateOf(cl[1]).length, '日期格式和同一份變更紀錄裡的調整行相同');
});

test('AC16.2 只換基準紀錄寫無漂移', () => {
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1', date: '2026-12-14', history: hist([
    { kind: '重審', rebaseOnly: true, version: 'v1', date: '2026-12-14', from: A40, to: B40, decisions: [] },
  ]) } });
  assert.deepEqual(changelog(md), [V1, '- v1 2026-12-14 重審：自 abc1234..def5678，無漂移']);
});

test('AC16.3 舊紀錄與寫回照舊輸出調整', () => {
  const md = renderSpec(miniRun(), spec(), { meta: { version: 'v1.2', date: '2026-11-21', history: hist([
    { version: 'v1.1', date: '2026-11-19', text: '舊紀錄沒有 kind', decisions: [] },
    { kind: '寫回', version: 'v1.2', date: '2026-11-21', text: '寫回待辦回覆：GAP-2、GAP-3', decisions: ['D9'] },
  ]) } });
  assert.deepEqual(changelog(md), [V1, '- v1.1 2026-11-19 調整：舊紀錄沒有 kind（無新決策）', '- v1.2 2026-11-21 調整：寫回待辦回覆：GAP-2、GAP-3（新決策 D9）']);
});

// ── T-039 S14（R5）：AC 寫死行號與基準查證 ──
import { detailPrompt } from '../core/spec/flow/prompts.js';
const warnsOf = (l, head) => l.filter((x) => String(x.item).startsWith(head));

test('AC5.1 lintSpec 以 warn 標出 AC 寫死行號', () => {
  // 基準也帶 falsify：main 的 falsify 檢查只在 AC 有這個欄位時才多一項，兩邊要一致才比得出行號 warn 只多一條
  const b = spec();
  b.acceptance[0].falsify = 'bar 也不對';
  const base = lintSpec(b);
  const s = spec();
  s.acceptance[0].then = 'foo.js:123 回傳 1';
  s.acceptance[0].falsify = 'bar.js:9 也不對';
  s.acceptance[0].checks = [{ kind: '邊界', text: 'baz.js:7' }];
  s.impactMap[0].where = 'foo.js:123';
  s.baseline[0].where = 'foo.js:123';
  const w = warnsOf(lintSpec(s), 'AC 寫死行號：');
  assert.equal(w.length, 1, '同一條 AC 多處行號只出一條');
  assert.equal(w[0].item, 'AC 寫死行號：AC1.1');
  assert.equal(w[0].warn, true);
  assert.equal(w[0].level, 'warn');
  assert.equal(w[0].ok, true, '不能是 fail 等級（會多跑一輪自我審查）');
  assert.equal(lintSpec(s).length, base.length + 1, '既有項目數量不變');
  assert.deepEqual(lintSpec(s).filter((x) => !String(x.item).startsWith('AC 寫死行號')), base);
});
test('AC5.1 只寫檔名、沒有 :行號 → 不 warn', () => {
  const s = spec();
  s.acceptance[0].then = 'foo.js 回傳 1';
  assert.equal(warnsOf(lintSpec(s), 'AC 寫死行號：').length, 0);
});

test('AC5.3 第 5 步提示詞要求 AC 範例只引用掃描事實', () => {
  const run = { input: { raw: 'x' }, steps: { classify: { out: { restate: 'r', requirements: [] } }, scan: { out: { size: 'M' } }, plan: { out: {} } }, decisions: [] };
  const p = detailPrompt(run, {}, {});
  assert.ok(p.startsWith('［步驟 5／'));
  assert.ok(p.includes('只能引用掃描結果'));
  assert.ok(p.includes('不寫死行號'));
});

test('renderSpec：表格格子裡的反斜線也跳脫，預覽還原成原文', () => {
  const s = spec();
  s.impactMap[0].contact = 'x\\|y';
  s.impactMap[0].where = 'C:\\a\\';
  const run = { input: { ticketId: 'T-1', raw: 'r', mode: 'gate', model: 'opus', source: {} }, steps: { classify: { out: { title: 't', type: 'bug', sizeGuess: 'S' } }, scan: { out: { size: 'M', clarity: '清楚', costOfError: '貴' } } }, decisions: [] };
  const md = renderSpec(run, s, { meta: { version: 'v1', date: '2026-11-06', head: 'abc1234' } });
  assert.ok(md.includes('x\\\\\\|y'));
  assert.ok(md.includes('C:\\\\a\\\\ |'));
  const html = mdToHtml(md);
  assert.ok(html.includes('<td>x\\|y</td>'));
  assert.ok(html.includes('<td>C:\\a\\</td>'));
});

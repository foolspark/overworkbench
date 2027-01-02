// node --test v2/test/spec-final-ui.test.js — 需求規格畫面：一次問完的等你面板與追問輪數上限欄位（T-015，取代 T-010 的最後一輪面板與審查輪數上限）、含新需求的調整。
// 照 rules.test.js 的作法抽 web/js/ui/spec.js 的原始碼斷言文案與 id（畫面另外截圖、轉人工實測）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roundText } from '../web/js/spec-metrics-map.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = () => fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8').replace(/\r\n/g, '\n');
const between = (s, a, b) => { const i = s.indexOf(a); assert.ok(i >= 0, `找不到 ${a}`); const j = s.indexOf(b, i + a.length); return s.slice(i, j < 0 ? undefined : j); };
const modeDesc = (src) => new Function(`${src.match(/const MODE_DESC = \{[\s\S]*?\n\};\n/)[0]}; return MODE_DESC;`)();

test('T-015 AC6.4 等你面板：一次問完顯示輪次、可結束提問或再追問；草案與審查只看文件不作答', () => {
  const src = SRC();
  const wait = between(src, 'function waitPanel(', 'function updateLeft(');
  assert.ok(!wait.includes('w.final') && !wait.includes('w-accept-rest'), '最後一輪的面板拿掉了');
  assert.ok(wait.includes('第 ${round} 輪'), '說明帶輪次');
  assert.ok(wait.includes('之後寫草案不會再問'), '說明一次問完之後不再問');
  assert.ok(wait.includes('w.atLimit') && wait.includes('可能在繞圈'), '到上限的說明');
  const go = wait.slice(wait.lastIndexOf('<div class="go">'));
  assert.ok(go.includes('id="w-end"') && go.includes('其餘照建議並結束提問'), '平常有結束提問');
  assert.ok(go.includes('id="w-more"') && go.includes('送出並再追問'), '到上限有再追問');
  assert.ok(go.includes('送出並結束提問'), '到上限的主按鈕是結束提問');
  assert.match(src, /\$\('#w-end'\)[\s\S]{0,200}endAsk: true/, '結束提問送 endAsk');
  assert.match(src, /\$\('#w-more'\)[\s\S]{0,200}more: true/, '再追問送 more');
  // 草案與審查停下時只看文件：continue 面板寫明以目前草案為底修訂
  assert.ok(wait.includes("w.step === 'plan'") && wait.includes('以目前的大綱為底照補充修訂'), '草案與審查的繼續面板（T-016：大綱）');
  // 題目篩選照 qids
  const fn = src.match(/function waitQs\(r\) \{[\s\S]*?\n\}\n/)?.[0];
  const waitQs = new Function(`${fn}; return waitQs;`)();
  const qs = [{ id: 'Q1', step: 'ask' }, { id: 'Q2', step: 'ask' }, { id: 'Q3', step: 'ask' }];
  assert.deepEqual(waitQs({ questions: qs, waiting: { kind: 'questions', step: 'ask', qids: ['Q2'] } }).map((q) => q.id), ['Q2']);
  assert.deepEqual(waitQs({ questions: qs, waiting: { kind: 'questions', step: 'ask' } }).map((q) => q.id), ['Q1', 'Q2', 'Q3']);
  // 模式說明照 T-015 的停點
  const M = modeDesc(src);
  assert.ok(M.gate[1].includes('很難回頭') && M.gate[1].includes('企劃大綱寫好會停一次'), M.gate[1]);
  assert.ok(M.auto[1].includes('完全不停') && M.auto[1].includes('⚠'), M.auto[1]); // emoji-ok：斷言畫面文案裡的標記
  assert.ok(M.step[1].includes('每一輪問題都會停下來'), M.step[1]);
  // 步驟卡：草案與審查沒有作答題卡，顯示流程缺陷
  const plan = between(src, '  plan: (r, st) => {', '\n  spec: (r, st) =>');
  assert.ok(plan.includes('流程缺陷') && !plan.includes('qCard('), '草案與審查只看文件');
  assert.match(src, /漏問 \$\{escapeCount\(r\)\} 件/, '標題列標漏問件數');
});

// ── S8：重複開發提示與接續 ───────────────────────────────────────
test('AC5.4 重複開發提示與接續選項', async () => {
  const M = await import('../web/js/specdev-map.js');
  const { parse } = await import('../core/spec/devmark.js');
  const other = { id: 'x', title: '舊的實做分頁', specDev: 'auto:T-010' };
  assert.equal(M.busyText(other), 'T-010 已在分頁「舊的實做分頁」實做中');
  assert.equal(M.STOP_TEXT, '停止，不開這個對話');
  assert.equal(M.TAKEOVER_TEXT, '結束舊分頁，在這個對話接續');
  for (const p of ['請照 docs/specs/T-010_規格.md 開發 T-010：一次做一個切片', '請照 C:\\x y\\docs\\specs\\T-010_規格.md 全自動開發 T-010：不要停下等我']) {
    const q = M.withTakeover(p);
    assert.ok(q.startsWith(p), '原本的第一句不動');
    assert.ok(q.endsWith(M.CONTINUE_NOTE), '結尾多一句接續指示');
    for (const k of ['spec', 'Trace', '回顧', '_報告.html', 'git log', '哪些切片已完成', '未完成的切片']) assert.ok(M.CONTINUE_NOTE.includes(k), `接續句含「${k}」`);
    assert.deepEqual(parse(q), parse(p), 'devmark 仍回同一個 {mode, id}');
  }
  // newconv.js 的 go()：busy 時跳兩顆按鈕的提示；停止＝不開、不跳開啟失敗；接續＝同一組 opts 加 takeover:true、prefill 補接續句
  const src = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/newconv.js'), 'utf8').replace(/\r\n/g, '\n');
  const go = between(src, 'const go = async () => {', '\n  };\n');
  assert.match(go, /\.busy\b/);
  assert.match(go, /busyText\(/);
  assert.match(go, /ok: TAKEOVER_TEXT/); assert.match(go, /cancel: STOP_TEXT/);
  assert.match(go, /\.\.\.opts, prefill: withTakeover\(opts\.prefill\), takeover: true/);
  assert.ok(go.indexOf('return') < go.indexOf("toast('開啟失敗'"), '按停止在跳「開啟失敗」之前就 return');
  // tabs.js：收到 spec-dev-busy 時把 pending resolve 成 {busy:true, other}、不建分頁
  const tabs = fs.readFileSync(path.join(REPO, 'v2/web/js/tabs.js'), 'utf8');
  assert.match(tabs, /bus\.on\('ws:spec-dev-busy', \(m\) => \{ const r = pending\.get\(m\.ref\); if \(r\) \{ pending\.delete\(m\.ref\); r\(\{ busy: true, other: m\.other \}\); \} \}\);/);
});

// ── T-015 R2b：新需求表單的追問輪數上限 ───────────────────────────
test('T-015 AC9.2 新需求表單的追問輪數上限欄位', () => {
  const src = SRC();
  const form = between(src, 'function renderNew() {', '\n  const sync = () => {');
  const i = form.indexOf('6. AI 模型'), j = form.indexOf('id="f-max-rounds"');
  assert.ok(i > 0 && j > i, '#f-max-rounds 在「6. AI 模型」之後');
  assert.ok(form.includes('7. 一次問完追問輪數上限') && !form.includes('審查輪數上限'), '欄位標籤');
  assert.ok(form.includes('建議 5～15'), '提示建議區間');
  assert.match(form, /id="f-max-rounds" type="number" min="1" max="30"/, '範圍 1～30');
  const nf = between(src, 'function newForm() {', '\n}\n');
  assert.match(nf, /maxRounds: p\.maxAskRounds \?\? 8/, '預設＝prefs.maxAskRounds，沒有時 8');
  assert.match(src, /call\('POST', '\/api\/spec\/runs', \{[^\n]*maxAskRounds: Number\(f\.maxRounds\)/, '送出時帶 maxAskRounds');
  assert.ok(!src.includes('maxReviewRounds'), '不再送審查輪數');
});

// ── S12：調整面板的新需求勾選與照上次按鈕 ─────────────────────────
test('AC9.7 調整面板的新需求勾選與照上次按鈕', async () => {
  const src = SRC();
  // 調整欄有 #o-adj-full，送出帶 full
  const adj = between(src, '<div class="field adjust">', '</div></div>');
  assert.match(adj, /<input type="checkbox" id="o-adj-full"/);
  assert.ok(adj.includes('含新需求：從步驟 1 重跑'));
  assert.match(src, /act\('adjust', \{ text: adjText\.value, full: !!\$\('#o-adj-full'\)\?\.checked \}/);
  // 沿用題：題卡標「上次選 X（Dn）」並預先選好
  const Q = await import('../web/js/ui/qcard.js');
  const q = { id: 'Q1', kind: '判斷', question: 'x', background: '', blocks: ['R1'], reversible: true, options: [{ key: 'A', text: '甲', recommended: true }, { key: 'B', text: '乙' }], carried: { choice: 'B', text: '乙', id: 'D2' } };
  const d = { answers: {} };
  const wait = between(src, 'function waitPanel(', 'function updateLeft(');
  assert.match(wait, /q\.carried && !d\.answers\[q\.id\]/, 'waitPanel 把沿用題的上次答案預先放進草稿');
  d.answers.Q1 = { choice: 'B' };
  const html = Q.qCard(q, d);
  assert.ok(html.includes('上次選 B（D2）'), '題卡標上次選');
  assert.match(html, /class="opt sel" data-k="B"/, '預先選好 B');
  assert.ok(!Q.qCard({ ...q, carried: undefined }, { answers: {} }).includes('上次選'), '沒有沿用時不標');
  // 「其餘全部照上次」：有沿用題時才出現，在送出左邊，送 acceptPrev:true
  const go = wait.slice(wait.lastIndexOf('<div class="go">'));
  assert.match(go, /qs\.some\(\(q\) => q\.carried\) \? '<button id="w-accept-prev"[^']*>其餘全部照上次<\/button>' : ''/);
  assert.ok(go.indexOf('w-accept-prev') < go.indexOf('w-send'));
  assert.match(src, /\$\('#w-accept-prev'\)[\s\S]{0,200}acceptPrev: true/);
});

// ── T-016 S5：草案與審查卡片標明以大綱為準、寫出規格卡片顯示各輪審查 ─────────
// 抽 OUT 裡某一步的卡片函式，用最小的替身跑（不碰 DOM）
const card = (src, step, next) => {
  const a = src.indexOf(`  ${step}: (r, st) =>`), b = next ? src.indexOf(`\n  ${next}: (r, st) =>`, a) : src.indexOf('\n};\n', a);
  const body = src.slice(a + `  ${step}: `.length, b).replace(/(\n\s*\/\/[^\n]*)+\s*$/, '').replace(/,\s*$/, ''); // 去掉下一步前面的註解行與結尾逗號
  const stubs = 'const esc = (s) => String(s ?? ""); const list = (a) => (Array.isArray(a) ? a : []); const lintList = (l) => list(l).map((x) => x.item).join("|"); const iconHtml = () => ""; const mark = (ok) => (ok ? "[通過]" : "[沒過]"); const ul = (a) => a.join("|"); const table = (h, rows) => rows.map((r) => r.join(",")).join("|"); const mdToHtml = (m) => m;';
  return new Function('roundText', `${stubs} return (${body});`)(roundText); // T-020：每輪摘要用 spec-metrics-map 的 roundText
};
const planRun = (revised) => ({ askEndedEarly: false, steps: { plan: { status: 'done', revised, review: { checklist: [], fixes: revised ? [{ target: 'R1', problem: 'p', suggestion: 's' }] : [], escapes: [] }, lint: [], markdown: '# 企劃大綱', out: { escapes: [] } } } });

test('AC7.1 草案與審查卡片標明以修訂後的大綱為準', async () => {
  const src = SRC();
  const r = planRun(true);
  const html = card(src, 'plan', 'spec')(r, r.steps.plan);
  assert.ok(html.includes('以下面的「企劃大綱」為準') && html.includes('修訂後未複審'), html);
  assert.match(src, /const COPY_MD = \{ plan: '複製大綱'/, '複製鍵文字是「複製大綱」');
  const wait = between(src, 'function waitPanel(', 'function updateLeft(');
  const cont = wait.slice(0, wait.indexOf('const qs = waitQs(r)'));
  assert.ok(cont.includes('細分') && !cont.includes('修訂一次再寫出規格'), '等你面板說明改成細分');
  const { STEPS } = await import('../core/spec/flow/pipeline.js');
  assert.ok(STEPS.find((s) => s.id === 'plan').sub.includes('大綱'));
  assert.ok(STEPS.find((s) => s.id === 'spec').sub.includes('細分'));
});

test('AC7.2 寫出規格卡片顯示各輪審查與最終結論', () => {
  const spec = card(SRC(), 'spec');
  const rounds = [1, 2, 3].map((n) => ({ n, pass: false, lint: [], review: { checklist: [], fixes: [{ target: 'AC1.1', problem: 'p' }], escapes: [], canStart: true } }));
  const fail = spec({ result: { file: 'x.md' } }, { rounds, passed: false, lint: [] });
  for (const n of [1, 2, 3]) assert.ok(fail.includes(`第 ${n} 輪`), `第 ${n} 輪`);
  assert.ok(fail.includes('已到上限 3 輪仍未通過') && fail.includes('還不能只靠這份 spec 開工'), fail);
  const ok = spec({ result: { file: 'x.md' } }, { rounds: [{ ...rounds[0], pass: true }], passed: true, lint: [] });
  assert.ok(!ok.includes('已到上限') && ok.includes('可以只靠這份 spec 開工'), ok);
});

test('AC7.3 沒修訂時大綱卡片不標修訂後未複審', () => {
  const r = planRun(false);
  const html = card(SRC(), 'plan', 'spec')(r, r.steps.plan);
  assert.ok(html.includes('以下面的「企劃大綱」為準') && !html.includes('修訂後未複審'), html);
});

test('AC8.5 spec 插件升到 1.6.0 並同步文件', () => {
  const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
  // 之後的 spec 可以再升版（T-027 升 1.7.0）：這裡只守「至少 1.6.0」與 1.6.0 的紀錄還在
  const atLeast = (v, min) => { const x = v.split('.').map(Number), y = min.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return true; };
  const ver = JSON.parse(read('features/spec/plugin.json')).version;
  assert.ok(atLeast(ver, '1.6.0'), `基準 b310bf9 是 1.5.0，現在 ${ver} 要至少 1.6.0`);
  assert.equal(JSON.parse(read('v2/plugins/manifest-lock.json')).spec.version, ver);
  assert.match(read('features/spec/CHANGELOG.md'), /^### 1\.6\.0 /m);
  const ai = read('docs/AI/plugins.md');
  assert.ok(ai.includes('大綱') && ai.includes('細分') && ai.includes('3 輪'), 'plugins.md 描述第 4 步大綱、第 5 步細分與上限 3 輪');
  assert.ok(!ai.includes('沒過才修訂一次'));
  const ft = read('docs/AI/features.md');
  for (const k of ['4／大綱', '5／細分', '5／自我審查']) assert.ok(ft.includes(k), `features.md 提到 ${k}`);
});

// ── T-018 S3：結果面板提示待辦裡的缺口回覆 ─────────────────────────
test('AC3.3 結果面板在有新回覆時提示並給按鈕', () => {
  const src = SRC();
  const line = src.match(/^const gapNote = .*$/m)?.[0];
  assert.ok(line, '有 gapNote');
  const gapNote = new Function(`${line}; return gapNote;`)();
  const html = gapNote(1);
  assert.ok(html.includes('待辦裡有 1 題規格缺口的回覆還沒寫回 spec') && html.includes('把待辦回覆寫回 spec') && html.includes('id="o-writeback"'), html);
  assert.equal(gapNote(0), '');
  const panel = between(src, 'function resultPanel(', '\n}\n');
  assert.ok(panel.includes('gapNote(S.gaps[r.id]'), '結果面板放了提示');
  assert.match(src, /\$\('#o-writeback'\)[\s\S]{0,200}act\('writeback'/, '按鈕送 writeback');
});

// ── T-014 S6：交叉審查的畫面（純邏輯與原始碼；畫面另外截圖）─────────────
test('AC5.2 沒有交叉審查時 meta 列不變', () => {
  const src = SRC();
  const line = src.match(/^const crossMeta = .*$/m)?.[0];
  assert.ok(line, '有 crossMeta');
  const crossMeta = new Function(`${line}; return crossMeta;`)();
  const label = (id) => ({ gemini: 'Gemini' }[id] || id);
  assert.equal(crossMeta({ input: {} }, label), '');
  assert.equal(crossMeta({ input: { cross: { agent: 'gemini', primary: 'claude' } } }, label), '｜交叉審查：Gemini');
  assert.equal(crossMeta({ input: { cross: { agent: 'gemini', primary: 'claude', off: true } } }, label), '｜交叉審查：Gemini（已停用）');
  assert.ok(src.includes('crossMeta(r, '), 'meta 列用它');
  // 表單第 8 欄、暫停面板、題目卡來源標籤的原始碼要點（畫面見截圖）
  assert.ok(src.includes('9. 請第二家 AI 一起檢查') && src.includes('id="f-cross"') && src.includes('id="f-cross-agent"'), '表單欄');
  assert.ok(src.includes("w.kind === 'cross'") && src.includes('停用第二家，只用主 AI 繼續') && src.includes('重試第二家'), '暫停面板');
  assert.match(src, /act\('cross', \{ choice: 'off' \}/);
  const qc = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/qcard.js'), 'utf8');
  assert.ok(qc.includes('q.by') && qc.includes(' 問'), '題目卡有來源標籤');
});

// node --test v2/test/upgrade.test.js — T-007 S8：三段逐段升級（需求簡報 → 需求問答 → 需求規格）。
// 前端純邏輯（upgrade-map.js）＋前端原始碼的接線字串＋真的 server（假 agent runner 計數，不 spawn）＋引擎串接。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import * as WS from './web-src.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '..', 'web');
const src = (p) => fs.readFileSync(path.join(WEB, p), 'utf8').replace(/\r\n/g, '\n');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-upgrade-'));
const UH = path.join(ROOT, 'home'), CC = path.join(ROOT, 'cc');
for (const d of [UH, path.join(CC, 'cc-client')]) fs.mkdirSync(d, { recursive: true });
process.env.CC_NO_UPDATE_CHECK = '1';
process.env.CC_NO_FIRST_RUN = '1';
process.env.CC_NO_SHELL_PATH = '1';
process.env.CC_HOME = CC;
process.env.HOME = UH; process.env.USERPROFILE = UH;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
process.env.CC_CLAUDE_BIN = path.join(ROOT, 'no-such-claude.cjs');
process.env.FAKE_DELAY = '0';
fs.writeFileSync(path.join(CC, 'cc-client', 'v2-settings.json'), JSON.stringify({ version: 1, pluginBase: 'full', plugins: { vibe: true, spec: true, grill: true } }));

const U = await import('../web/js/upgrade-map.js');
const agents = await import('../core/agents/index.js');
const { makeVibe } = await import('../core/vibe.js');
const { createGrill } = await import('../../features/grill/lib/grill-run.js');
const { createStore } = await import('../core/spec/store.js');
const { createEngine } = await import('../core/spec/flow/pipeline.js');
const { runClaude } = await import('../core/spec/flow/claude.js');

let srv, base, H;
const post = async (p, body = {}) => { const r = await fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const get = async (p) => (await fetch(base + p, { headers: H })).json();
// 假 agent：做得到一次問完的全部 needs；回覆由各測試給，記下每次呼叫
const calls = [];
let reply = () => ({ done: false, questions: [], brief: {} });
const off = agents.register({ id: 'bggrill', label: '假出題者', caps: {}, launch() { throw new Error('不開分頁'); },
  runner: { supports: { text: true, schema: 'native', readonly: true, stream: true, system: 'prompt' }, run: async (o) => { calls.push(o); return { text: '', data: reply(o), cost: null }; } } });
before(async () => {
  const { start } = await import('../server/index.js');
  srv = await start({ port: 0, ptySpawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) });
  base = srv.url.replace(/\/$/, '');
  H = { 'x-cc-token': srv.token, 'content-type': 'application/json' };
  assert.equal((await post('/api/settings', { agents: { bggrill: { enabled: true } }, backgroundAgent: 'bggrill' })).ok, true);
});
after(async () => { off(); await srv?.shutdown(); fs.rmSync(ROOT, { recursive: true, force: true }); });
const until = async (fn, ms = 5000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('等不到'); await new Promise((r) => setTimeout(r, 20)); } };

const opt = (k, t, rec = false) => ({ key: k, text: t, recommended: rec });
const O = (n, question, resolveBy, extra = {}) => ({ id: `O${n}`, kind: '判斷', askWho: '自己', question, background: '', blocks: [], reversible: true, options: [opt('A', '甲', true), opt('B', '乙')], cost: '', default: '甲', resolveBy, ref: `vibe:O${n}`, from: '', decision: null, ...extra });
const VIBE_BRIEF = { schemaVersion: 1, goal: '一次匯出整年報表', background: '只能匯出單月', do: ['加整年選項'], dont: [], ac: ['不逾時'], proof: ['測試輸出'],
  open: [O(1, '整年要即時下載還是寄信？', 'human'), O(2, '現在的 API 有沒有分頁？', 'lookup'), O(3, '檔名要不要帶日期？', 'human')] };

test('AC8.1 vibe 升級按鈕順序', () => {
  assert.deepEqual(U.vibeButtons({ hasBrief: true, grillOn: true, specOn: true }), ['clear', 'copy', 'toGrill', 'toSpec', 'fill', 'new']);
  const v = src('js/ui/vibe.js');
  assert.match(v, /L\.setFoot\(S\.clearBtn, copyBtn, toGrillBtn, toSpecBtn, fillBtn, newBtn\)|setFoot\(\.\.\.footBtns\(\)\)/);
  for (const s of ["'送去需求問答'", "'轉成需求規格'", "'填入目前對話'", "h('button.primary'"]) assert.ok(v.includes(s), s);
  assert.match(WS.css().replace(/\r\n/g, '\n'), /\.box\.vibe \.box-f\s*\{[^}]*flex-wrap:\s*wrap/, '窄寬時換行');
});

test('AC8.2 目標插件關閉時不顯示升級按鈕', () => {
  assert.deepEqual(U.vibeButtons({ hasBrief: true, grillOn: false, specOn: true }), ['clear', 'copy', 'toSpec', 'fill', 'new']);
  assert.deepEqual(U.vibeButtons({ hasBrief: true, grillOn: true, specOn: false }), ['clear', 'copy', 'toGrill', 'fill', 'new']);
  const v = src('js/ui/vibe.js');
  assert.match(v, /bus\.on\('plugins-changed'/, '插件開關切換時重畫');
  assert.match(v, /plug\.bg\('grill\.vibe-to-grill'\)/); assert.match(v, /plug\.bg\('spec\.vibe-to-spec'\)/); // T-011：bgPlugOn 改成經 registry 的 plug.bg
});

test('AC8.3 送去需求問答 human 題直接成為第一輪', async () => {
  // 前端：用編輯後的 text 當 topic、brief 另外帶，不清空 vibe 內容
  assert.deepEqual(U.grillPrefill('  編輯過的需求  ', VIBE_BRIEF), { topic: '編輯過的需求', brief: VIBE_BRIEF });
  const v = src('js/ui/vibe.js');
  const up = v.slice(v.indexOf('function upgrade('), v.indexOf('}', v.indexOf('function upgrade(')) + 200);
  assert.match(up, /openGrillRuns\(grillPrefill\(/);
  assert.ok(!/reset\(\)/.test(up), '升級不清空 vibe 的內容');
  assert.match(src('js/ui/grillrun.js'), /export async function openGrillRuns\(pre/);
  // 伺服器：第 1 輪就是那 2 題 human，不呼叫 AI；作答後下一輪的提示詞有那題 lookup
  calls.length = 0;
  const r = await post('/api/grill/runs', { topic: '編輯過的需求', brief: VIBE_BRIEF });
  assert.equal(r.ok, true, r.error);
  const run = await until(async () => { const x = (await get('/api/grill/runs/' + r.run.id)).run; return x.status === 'waiting' && x; });
  assert.equal(calls.length, 0, '沒有呼叫 AI');
  assert.equal(run.topic, '編輯過的需求');
  assert.deepEqual(run.rounds[0].questions.map((q) => [q.id, q.from, q.question]), [['Q1', 'vibe:O1', '整年要即時下載還是寄信？'], ['Q2', 'vibe:O3', '檔名要不要帶日期？']]);
  reply = () => ({ done: false, questions: [{ id: 'Q?', kind: '判斷', askWho: '自己', question: '還要問一題', background: '', blocks: [], reversible: true, options: [opt('A', '好', true), opt('B', '不好')], cost: '', default: '好' }], brief: {} });
  assert.equal((await post(`/api/grill/runs/${r.run.id}/answer`, { answers: { Q1: { choice: 'B' } } })).ok, true);
  await until(async () => calls.length === 1);
  assert.ok(calls[0].prompt.includes('vibe:O2 現在的 API 有沒有分頁？'), '下一輪提示詞有那題 lookup');
  assert.ok(!calls[0].prompt.includes('vibe:O1 整年要即時'), '已經問過的 human 題不再列成待查');
});

test('AC8.4 沒有 human 題時照常由 AI 出第一輪', async () => {
  for (const open of [[O(2, '現在的 API 有沒有分頁？', 'lookup')], []]) {
    calls.length = 0;
    reply = () => ({ done: false, questions: [{ id: 'Q?', kind: '判斷', askWho: '自己', question: '第一題', background: '', blocks: [], reversible: true, options: [opt('A', '好', true), opt('B', '不好')], cost: '', default: '好' }], brief: {} });
    const r = await post('/api/grill/runs', { topic: '主題', brief: { ...VIBE_BRIEF, open } });
    assert.equal(r.ok, true, r.error);
    await until(async () => (await get('/api/grill/runs/' + r.run.id)).run.status === 'waiting');
    assert.equal(calls.length, 1, 'start 照常呼叫 AI');
    assert.ok(calls[0].prompt.includes('一次匯出整年報表'), '提示詞有 brief 的目標');
    if (open.length) assert.ok(calls[0].prompt.includes('vibe:O2 現在的 API 有沒有分頁？'), '提示詞有 lookup 題');
  }
  assert.equal((await post('/api/grill/runs', { topic: 't', brief: { ...VIBE_BRIEF, schemaVersion: 9 } })).status, 400, 'brief 無效回 400');
});

test('AC8.5 問答定案轉成需求規格', () => {
  assert.deepEqual(U.grillDoneButtons({ hasBrief: true, specOn: true }), ['more', 'doubt', 'toSpec', 'newConv']);
  assert.deepEqual(U.grillDoneButtons({ hasBrief: false, specOn: true }), ['more', 'doubt', 'newConv'], '舊紀錄不顯示');
  assert.deepEqual(U.grillDoneButtons({ hasBrief: true, specOn: false }), ['more', 'doubt', 'newConv']);
  const run = { topic: '原本的主題', project: 'C:\\proj', brief: { ...VIBE_BRIEF } };
  assert.deepEqual(U.specPrefill(run), { raw: '原本的主題', brief: run.brief, project: 'C:\\proj' }, 'raw＝run.topic，不混入 brief 的 Markdown');
  const g = src('js/ui/grillrun.js');
  assert.match(g, /openSpec\(specPrefill\(r\)\)/);
  assert.ok(g.includes("'轉成需求規格'"));
  const s = WS.js('js/ui/spec.js').replace(/\r\n/g, '\n');
  assert.match(s, /export async function openSpec\(pre/);
  assert.match(s, /\.\.\.\(f\.brief \? \{ brief: f\.brief \} : \{\}\)/, '送出時一起帶上 brief');
});

test('AC8.6 預填不殘留到下一次', () => {
  const pre = { raw: 'x', brief: VIBE_BRIEF, prefill: true };
  assert.equal(U.formAfterClose(pre), null, '預填的表單關掉就清掉');
  const normal = { raw: '自己打到一半', prefill: false };
  assert.equal(U.formAfterClose(normal), normal, 'B21：一般開的表單照舊保留草稿');
  const s = WS.js('js/ui/spec.js').replace(/\r\n/g, '\n');
  assert.match(s, /onClose: \(\) => \{[^}]*S\.form = formAfterClose\(S\.form\)/);
  assert.match(s, /id="f-unprefill"/, '預填時有「取消」');
});

test('AC9.6 vibe 到 spec 決策可追溯', async () => {
  // 需求簡報（O1 要人決定）→ 需求問答回答 vibe:O1 → 轉成需求規格
  const vibe = await makeVibe('我想要一次匯出整年報表', {}, { runner: { supports: { text: true, schema: 'native' }, run: async () => ({ text: '', data: VIBE_BRIEF }) } });
  const gstore = createStore(path.join(ROOT, 'grill'));
  const replies = [{ done: true, questions: [], brief: { goal: '一次匯出整年報表', background: '', do: ['加整年選項'], dont: [], ac: ['不逾時'], proof: ['測試輸出'] } }];
  const g = createGrill({ store: gstore, runClaude: async () => ({ data: replies.shift() }) });
  const gr = g.start({ topic: vibe.text, project: '', model: 'haiku', brief: vibe.brief });
  assert.equal(gr.rounds[0].questions[0].from, 'vibe:O1');
  g.answer(gr.id, { Q1: { choice: 'B' } });
  await until(() => gstore.loadRun(gr.id).status === 'done');
  const brief = gstore.loadRun(gr.id).brief;
  const q1 = brief.open.find((q) => q.ref === 'grill:Q1');
  assert.equal(q1.from, 'vibe:O1');
  const project = path.join(ROOT, 'proj96');
  fs.mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  const sstore = createStore(path.join(ROOT, 'spec'));
  const engine = createEngine({ store: sstore, runClaude });
  process.env.FAKE_EASY = '1';
  const run = engine.start({ raw: gstore.loadRun(gr.id).topic, source: {}, project, ticketId: 'T-906', mode: 'auto', model: 'haiku', brief });
  let r = await until(() => { const x = sstore.loadRun(run.id); return x.status !== 'running' && !engine.active.has(run.id) && x; }, 20000);
  // T-024 R5：這裡的假 runClaude 回的規格是空的，程式檢查一直沒過、到上限會停下；選照樣寫檔（這支只驗決策追溯）
  if (r.waiting?.kind === 'review') {
    engine.reviewChoice(run.id, { choice: 'write' });
    r = await until(() => { const x = sstore.loadRun(run.id); return x.status !== 'running' && !engine.active.has(run.id) && x; }, 20000);
  }
  delete process.env.FAKE_EASY;
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.decisions[0].id, 'D1'); assert.equal(r.decisions[0].q, 'grill:Q1'); assert.equal(r.decisions[0].from, 'vibe:O1');
  assert.ok(fs.readFileSync(r.result.file, 'utf8').includes('**D1** grill:Q1 '), 'spec 檔的決策紀錄看得到 grill:Q1');
});

test('AC10.1 有待確認時先詢問、可直接填入', () => {
  assert.equal(U.fillQuestion(VIBE_BRIEF, true), '還有 3 題待確認，要先需求問答嗎？');
  const v = src('js/ui/vibe.js');
  const fill = v.slice(v.indexOf('async function fill('), v.indexOf('async function fill(') + 900);
  assert.match(fill, /fillQuestion\(S\.brief, plug\.bg\('grill\.vibe-to-grill'\)\)/);
  assert.match(fill, /inject\(t, \{ submit: false \}\)/, '直接填入＝inject、不送出');
  assert.match(fill, /reset\(\)/, '填入後清空');
  assert.ok(v.includes("'直接填入'") && v.includes("'先去需求問答'"));
});

test('AC10.2 選先問答就轉去需求問答', () => {
  const v = src('js/ui/vibe.js');
  const fill = v.slice(v.indexOf('async function fill('), v.indexOf('async function fill(') + 900);
  assert.match(fill, /if \(c === 'grill'\) return upgrade\('grill'\)/, '不 inject、開需求問答並帶 topic 與 brief（同 AC8.3）');
});

test('AC10.3 無待確認或問答關閉時直接填入', () => {
  assert.equal(U.fillQuestion({ ...VIBE_BRIEF, open: [] }, true), null, 'open 是空的');
  assert.equal(U.fillQuestion(VIBE_BRIEF, false), null, '問答插件關著');
  assert.equal(U.fillQuestion(null, true), null, 'brief 是 null');
  assert.equal(U.fillQuestion({ ...VIBE_BRIEF, open: VIBE_BRIEF.open.map((o) => ({ ...o, decision: { choice: 'A', text: '甲' } })) }, true), null, '都已決定');
});

test('AC11.3 只開 vibe 時行為不變', () => {
  for (const o of [{ hasBrief: true, grillOn: false, specOn: false }, { hasBrief: false, grillOn: true, specOn: true }]) assert.deepEqual(U.vibeButtons(o), ['clear', 'copy', 'fill', 'new']);
  assert.equal(U.fillQuestion(VIBE_BRIEF, false), null, '填入不詢問');
  const v = src('js/ui/vibe.js');
  assert.match(v, /const newBtn = h\('button\.primary', \{ on: \{ click: use\(\(t\) => openNewConversation\(\{ prefill: t \}\)\) \} \}, '開新對話帶入'\);/, '開新對話帶入照舊用完就清空');
  assert.match(v, /const copyBtn = h\('button', \{ on: \{ click: \(\) => toast\(copyText\(out\.value\) \? '已複製' : '複製失敗'\) \} \}, '複製'\);/, '複製照舊');
});

test('AC11.4 只開 spec 或 grill 時行為不變', async () => {
  // 不帶 brief：需求問答由 AI 出第 1 輪、紀錄的 input.brief 是 null；需求規格的 input 沒有 brief 欄位（AC11.1、spec-api 的既有測試照舊）
  calls.length = 0;
  reply = () => ({ done: false, questions: [{ id: 'Q?', kind: '判斷', askWho: '自己', question: '第一題', background: '', blocks: [], reversible: true, options: [opt('A', '好', true), opt('B', '不好')], cost: '', default: '好' }], brief: {} });
  const r = await post('/api/grill/runs', { topic: '只開問答' });
  assert.equal(r.ok, true, r.error);
  const run = await until(async () => { const x = (await get('/api/grill/runs/' + r.run.id)).run; return x.status === 'waiting' && x; });
  assert.equal(calls.length, 1); assert.equal(run.input.brief, null);
  // 頂列入口與 Ctrl+K 照舊要 runner 做得到（T-011：bgPlugOn 改成經 registry 的 plug.bg）
  const a = src('js/app.js');
  // 依據 T-042（S4）：頂列三顆收成 #req-btn「需求」選單；原本 4 行逐字比對改成跑 reqMenu：閘控照 reqVisible／reqItems（仍是 plug.bg），
  // 每項先 track 一次再開對應面板（openVibe()、openGrillRuns()、openSpec()、openSpec({mode:'auto'})）
  assert.ok(a.includes("$('#req-btn').classList.toggle('hide', !reqVisible(plug.bg, 'top'));"), '頂列需求鈕仍依 plug.bg 閘控');
  {
    const rs = a.indexOf('function reqMenu(');
    assert.ok(rs >= 0, 'app.js 有 reqMenu');
    const rmSrc = a.slice(rs, a.indexOf('\n}', rs) + 2);
    const { reqItems, reqStatus } = await import('../web/js/req-map.js');
    const log = []; let items = null;
    // 依據 T-042（S6）：reqMenu 多讀 reqStatus／reqByKind／booting 畫各項狀態點（不影響 track 與開面板）
    // eslint-disable-next-line no-new-func
    const reqMenu = new Function('menu', 'track', 'openVibe', 'openGrillRuns', 'openSpec', 'plug', 'reqItems', 'reqStatus', 'reqByKind', 'booting', `${rmSrc}\nreturn reqMenu;`)(
      (_x, _y, it) => { items = it; }, (id) => log.push(['track', id]), (...x) => log.push(['openVibe', x]), (...x) => log.push(['openGrillRuns', x]), (...x) => log.push(['openSpec', x]), { bg: () => true }, reqItems, reqStatus, {}, false);
    reqMenu(0, 0, 'top');
    assert.deepEqual(log, [], '開選單不計數');
    const want = [['vibe.open', 'openVibe', []], ['grill.open', 'openGrillRuns', []], ['spec.open', 'openSpec', []], ['spec.open', 'openSpec', [{ mode: 'auto' }]]];
    assert.equal(items.length, 4);
    items.forEach((it, i) => { log.length = 0; it.fn(); assert.deepEqual(log, [['track', want[i][0]], [want[i][1], want[i][2]]], it.label); });
  }
  // T-034 R8：直接開面板的入口先記使用計數（track）再開，開的仍是同一個面板
  // T-038 S15：Ctrl+K 指令改由 pc() 依 action-registry-map 的 PLUGIN_COMMANDS 產生；閘控仍是 plug.bg、track 仍先記再開同一個面板
  assert.match(a, /const PLUG_BG = new Set\(\[[^\]]*'spec\.spec'[^\]]*'grill\.grill'[^\]]*\]\);/);
  assert.match(a, /when: \(\) => \(PLUG_BG\.has\(c\.when\) \? plug\.bg\(c\.when\) : plug\.on\(c\.when\)\), run: \(\) => \{ if \(!viaRun && c\.track\) track\(c\.track\); return fn\(\); \}/);
  assert.match(a, /pc\('spec\.spec', \(\) => openSpec\(\)\),/);
  assert.match(a, /pc\('grill\.grill', \(\) => openGrillRuns\(\)\),/);
  const m = src('js/action-registry-map.js');
  assert.match(m, /run: 'spec\.spec', track: 'spec\.open', when: 'spec\.spec' \}/);
  assert.match(m, /run: 'grill\.grill', track: 'grill\.open', when: 'grill\.grill' \}/);
});

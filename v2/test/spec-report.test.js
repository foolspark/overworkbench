// node --test v2/test/spec-report.test.js — CC-95 ①：開發報告由程式從切片 JSON 組出（core/spec/report/report.js＋report-cli.js）。
// 假資料照 T-019 的形狀（14 片、40 條 AC、實測題、缺口決策題、證據檔），內容全是假的；專案放拋棄式資料夾、spec 紀錄放拋棄式 CC_HOME。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildReport, loadSlices, assemble, sliceDir } from '../core/spec/report/report.js';
import { MARK_START, MARK_END } from '../core/spec/report/usage.js';
import { DATA_DIR } from '../core/paths.js';
import { createStore } from '../core/spec/store.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'report-cli.js');
const ID = 'T-9';
// T-019 的形狀：每片幾條 AC
const SHAPE = [1, 4, 7, 4, 2, 2, 2, 3, 2, 3, 2, 6, 1, 1];
const plan = {
  title: '假需求',
  slices: SHAPE.map((n, i) => ({ id: `S${i + 1}`, title: `切片 ${i + 1}`, acs: Array.from({ length: n }, (_, j) => `AC${i + 1}.${j + 1}`), blockedBy: i ? [`S${i}`] : [] })),
  acceptance: SHAPE.flatMap((n, i) => Array.from({ length: n }, (_, j) => ({ id: `AC${i + 1}.${j + 1}`, kind: i === 0 ? '原型確認' : j % 2 ? '邊界' : '正向', given: '前提', when: '動作', then: `第 ${i + 1} 片第 ${j + 1} 條的預期`, test: `T${i + 1}_${j + 1}` }))),
  baseline: [{ id: 'B1', text: '舊畫面不變', verify: '整檔比對' }],
};
const sliceJson = (i, over = {}) => ({
  slice: `S${i + 1}`, title: `切片 ${i + 1}`, status: 'done', group: i % 3 ? 'internal' : 'user', summary: `第 ${i + 1} 片一句白話`, model: 'sonnet：照規格改',
  acs: plan.slices[i].acs.map((id) => ({ id, verdict: 'pass', mode: i === 0 ? 'manual' : 'auto', plain: `${id} 通過，數值 {v:42}`, tests: [`T_${id}`], evidence: i === 0 ? [`S1_shot.png`] : [], red: `S${i + 1}_red.txt`, green: `S${i + 1}_green.txt` })),
  handoff: { files: [{ path: `src/f${i + 1}.js`, symbols: ['run'] }], publicMembers: [], notes: [] },
  ...over,
});
const asksText = [
  '1. AC1.1 實機看畫面（符合／不符合／沒測到）',
  '2. GAP-1 預設值要哪個？（A 開／B 關） 預設：A 開｜已自動套用',
  '3. AC12.2 手動切換（符合／不符合／沒測到） → 符合',
].map((s) => `    ${s}`).join('\n');
const issues = `# ISSUES\n\n- [ ] ${ID} 〔我〕〔驗證〕假單｜優先：中｜下一步：實測後回覆下方 3 個待確認\n  - 待確認：\n${asksText}\n`;

let tmp, proj, specs;
const git = (...a) => execFileSync('git', ['-C', proj, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });
const write = (rel, s) => { const f = path.join(specs, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof s === 'string' ? s : JSON.stringify(s)); };
const reportFile = () => path.join(specs, `${ID}_報告.html`);
const runCli = () => spawnSync(process.execPath, [CLI, reportFile()], { encoding: 'utf8', env: process.env });

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-report-'));
  proj = path.join(tmp, 'proj'); specs = path.join(proj, 'docs', 'specs');
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(proj, 'ISSUES.md'), issues);
  for (let i = 0; i < SHAPE.length; i++) { write(`${ID}_evidence/S${i + 1}_red.txt`, 'red'); write(`${ID}_evidence/S${i + 1}_green.txt`, 'green'); }
  write(`${ID}_evidence/S1_shot.png`, 'png');
  git('init', '-q');
  git('add', '-A'); git('commit', '-q', '-m', `feat: S2 [${ID} AC2.1 AC2.2]`);
  git('commit', '-q', '--allow-empty', '-m', `fix: S2 [${ID} AC2.1]`);
  createStore(path.join(DATA_DIR, 'spec')).saveRun({ id: '202612160000-aaaaaa', input: { ticketId: ID, project: proj }, steps: { spec: { out: plan } }, result: { file: path.join(specs, `${ID}_假需求.md`) } });
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('沒有切片 JSON 時每條 AC 都是「開發中」卡片，資料屬性給 Stop hook 讀', () => {
  const { html, stats, problems } = buildReport({ id: ID, plan });
  assert.equal(stats.total, 40); assert.equal(stats.todo, 40); assert.deepEqual(problems, []);
  assert.equal((html.match(/<div class="card ac /g) || []).length, 40);
  assert.match(html, /class="card ac v-todo[^"]*" id="AC12\.6" data-ac="AC12\.6" data-verdict="wait"/);
  assert.ok(!/data-verdict="pass"/.test(html), '開發中不能被 hook 當成通過');
  for (const t of ['id="p-overview"', 'id="p-acs"', 'id="p-todo"', 'id="p-appx"', 'id="cc-report-css"', 'id="cc-report-js"', MARK_START + MARK_END]) assert.ok(html.includes(t), t);
  assert.ok(!/<(link|script)[^>]+(src|href)=["']https?:/i.test(html), '不連外部資源');
});

test('T-019 形狀：14 片 40 條全符合，證據相對路徑、題號、commit、決策題對到 AC', () => {
  const slices = SHAPE.map((_, i) => ({ file: `S${i + 1}.json`, data: sliceJson(i, i === 11 ? { decisions: [{ gap: 'GAP-1', q: 2, ac: 'AC12.1', text: '預設開', why: '照推薦', revert: '改回關' }] } : {}) }));
  const asks = [{ text: 'AC1.1 實機看畫面' }, { text: 'GAP-1 預設值要哪個？', def: 'A 開｜已自動套用', settled: true }, { text: 'AC12.2 手動切換', answer: '符合' }];
  const { html, stats, problems } = buildReport({ id: ID, plan, slices, asks, commits: { 'AC2.1': ['abc1234'] } });
  assert.deepEqual(problems, []);
  assert.equal(stats.pass, 40); assert.equal(stats.decisions, 1);
  assert.match(html, /<div class="card ac v-pass" id="AC1\.1" data-ac="AC1\.1" data-verdict="pass" data-q="1" data-slice="S1" data-kind="manual"/);
  assert.match(html, /data-ac="AC12\.2" data-verdict="pass" data-q="3"/);
  assert.match(html, /<img class="thumb" loading="lazy" src="T-9_evidence\/S1_shot\.png"/);
  assert.match(html, /href="T-9_evidence\/S2_red\.txt"/);
  assert.match(html, /<tr class="gap" data-q="2">.*?<a href="#tab=appx">GAP-1<\/a>／<a href="#ac=AC12\.1">/, '缺口題用決策帶的 AC');
  assert.match(html, /abc1234/);
  assert.match(html, /<span class="hl-n">42<\/span>/);
});

test('資料有問題時記下來：未知 AC、證據檔不存在、非自動測試判定符合卻沒有圖、重複 AC', () => {
  const s1 = sliceJson(0, { acs: [{ id: 'AC1.1', verdict: 'pass', mode: 'manual', plain: '只有文字' }, { id: 'AC99.1', verdict: 'pass', mode: 'auto' }] });
  const s2 = sliceJson(1, { acs: [{ id: 'AC1.1', verdict: 'fail', mode: 'manual', evidence: ['note.txt'] }] });
  const { html, problems, stats } = buildReport({ id: ID, plan, slices: [{ file: 'S1.json', data: s1 }, { file: 'S2.json', data: s2 }], exists: (f) => !f.endsWith('note.txt') });
  const all = problems.join('\n');
  assert.match(all, /AC99\.1 不在 spec 的驗收條件裡/);
  assert.match(all, /證據檔不存在 T-9_evidence\/note\.txt/);
  assert.match(all, /AC1\.1 也寫在 S1，以 S2 為準/);
  assert.equal(stats.fail, 1);
  const s3 = sliceJson(0, { acs: [{ id: 'AC1.1', verdict: 'pass', mode: 'manual', evidence: [] }] });
  const r = buildReport({ id: ID, plan, slices: [{ file: 'S1.json', data: s3 }] });
  assert.match(r.problems.join('\n'), /判定符合就要有證據圖片/);
  assert.match(r.html, /data-ac="AC1\.1" data-verdict="wait"/, '沒圖不能算通過');
  assert.ok(html.includes('缺證據圖'));
});

test('evidence 寫成字串也照收：逗號／頓號分開，圖照樣進卡片（T-031 漏圖）', () => {
  const s = sliceJson(0, { acs: [{ id: 'AC1.1', verdict: 'pass', mode: 'manual', evidence: 'S1_a.jpg、S1_b.jpg, S1_log.txt' }] });
  const { html, problems } = buildReport({ id: ID, plan, slices: [{ file: 'S1.json', data: s }] });
  assert.deepEqual(problems, []);
  for (const f of ['S1_a.jpg', 'S1_b.jpg']) assert.ok(html.includes(`<img class="thumb" loading="lazy" src="T-9_evidence/${f}"`), f);
  assert.match(html, /href="T-9_evidence\/S1_log\.txt"/);
  assert.match(html, /data-ac="AC1\.1" data-verdict="pass"/);
});

test('文字一律跳脫，只有 {v:}／{e:}／{k:} 與 `code` 會變成標記', () => {
  const s = sliceJson(1, { acs: [{ id: 'AC2.1', verdict: 'pass', mode: 'auto', plain: '<script>alert(1)</script> {e:按鈕} `x<y`' }] });
  const { html } = buildReport({ id: ID, plan, slices: [{ file: 'S2.json', data: s }] });
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; <span class="hl-u">按鈕</span> <code>x&lt;y</code>'));
});

test('final.json 的 brief 組成獨立的第一頁「成果摘要」：為什麼要做→改了什麼→結果→接下來，依分類排序、跳脫，沒寫或太長只提醒', () => {
  const slices = [{ file: 'S1.json', data: sliceJson(0) }];
  const brief = { why: '關分頁會把對話一起殺掉', headline: '對話分頁關掉也不會中斷', result: ['全部做完', '啟動快了 {v:2 秒}'], next: '遠端裝置之後再做', items: [{ tag: '底層', text: '伺服器拆檔' }, '沒有分類的一條', { tag: '新功能', text: '<b>終端</b>獨立 {e:按鈕}' }] };
  const r = buildReport({ id: ID, plan, slices, final: { conclusion: '完成', brief } });
  const page = r.html.match(/<section class="page" id="p-brief">([\s\S]*?)<\/section>\n\n<section class="page" id="p-overview">/)?.[1] || '';
  assert.deepEqual([...page.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1]), ['為什麼要做', '這次改了什麼', '結果', '接下來']);
  assert.match(page, /<h2>為什麼要做<\/h2><p class="lead">關分頁會把對話一起殺掉<\/p>/);
  assert.match(page, /<h2>接下來<\/h2><p class="lead">遠端裝置之後再做<\/p>/);
  assert.ok(!buildReport({ id: ID, plan, slices, final: { brief: { ...brief, next: [] } } }).html.includes('<h2>接下來</h2>'), '沒有 next 就不出這段');
  const box = page.match(/<div class="box" id="brief">([\s\S]*?)<\/div>/)?.[1] || '';
  assert.match(r.html, /<nav class="tabs"><button class="tab" data-tab="brief">成果摘要<\/button><button class="tab" data-tab="overview">/, '第一個分頁');
  assert.ok(r.html.indexOf('id="p-brief"') < r.html.indexOf('id="p-overview"'));
  assert.ok(!page.includes('glos') && !page.includes('AC') && !page.includes('切片'), '不談切片與 AC');
  assert.match(box, /<p class="lead">對話分頁關掉也不會中斷<\/p>/);
  assert.match(page, /<h2>結果<\/h2><p class="lead">全部做完<\/p><p class="lead">啟動快了 <span class="hl-n">2 秒<\/span><\/p>/);
  assert.match(buildReport({ id: ID, plan, slices, final: { brief: { ...brief, result: '一句' } } }).html, /<h2>結果<\/h2><p class="lead">一句<\/p>/, 'result 也可寫一句字串');
  assert.deepEqual([...box.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]), [
    '<span class="tag b-new">新功能</span><span class="dv">&lt;b&gt;終端&lt;/b&gt;獨立 <span class="hl-u">按鈕</span></span>',
    '<span class="tag b-base">底層</span><span class="dv">伺服器拆檔</span>',
    '<span class="dv">沒有分類的一條</span>',
  ]);
  assert.ok(!r.notes.some((n) => n.includes('brief')));
  const none = buildReport({ id: ID, plan, slices, final: { conclusion: '完成' } });
  assert.ok(!none.html.includes('id="brief"') && !none.html.includes('data-tab="brief"'), '沒寫就沒有這個分頁，首頁照舊是總覽');
  assert.ok(none.notes.some((n) => n.includes('沒有 brief')), '收尾沒寫 brief 要提醒');
  assert.equal(none.problems.length, buildReport({ id: ID, plan, slices, final: { conclusion: '完成', brief } }).problems.length, '只提醒，不算資料問題');
  assert.ok(buildReport({ id: ID, plan, slices, final: { brief: { ...brief, result: [] } } }).notes.some((n) => n.includes('沒有 result')));
  assert.ok(buildReport({ id: ID, plan, slices, final: { brief: { ...brief, why: '' } } }).notes.some((n) => n.includes('沒有 why')));
  const long = buildReport({ id: ID, plan, slices, final: { brief: { why: 'w', headline: 'x', result: 'y', items: Array.from({ length: 7 }, (_, i) => `第 ${i} 條`) } } });
  assert.ok(long.notes.some((n) => n.includes('超過 6 條')));
  assert.ok(!buildReport({ id: ID, plan, slices }).notes.some((n) => n.includes('brief')), '還沒收尾不提醒');
});

test('report-cli：找到 spec 紀錄、讀 ISSUES 與 git commit、保留用量區塊，有問題時結束碼 1', () => {
  for (let i = 0; i < SHAPE.length; i++) write(`${ID}_evidence/slices/S${i + 1}.json`, sliceJson(i));
  write(`${ID}_evidence/slices/final.json`, { conclusion: '全部完成', fullTest: { cmd: 'npm test', pass: 10, fail: 0, log: 'full.txt' } });
  write(`${ID}_evidence/full.txt`, 'ok');
  fs.writeFileSync(reportFile(), `<html><body>舊的${MARK_START}<table>用量表</table>${MARK_END}</body></html>`);
  let r = runCli();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /40 條 AC（符合 40）/);
  let html = fs.readFileSync(reportFile(), 'utf8');
  assert.ok(html.includes(`${MARK_START}<table>用量表</table>${MARK_END}`), '用量表要原樣保留');
  assert.ok(!html.includes('舊的'));
  assert.match(html, /data-ac="AC1\.1" data-verdict="pass" data-q="1"/, 'ISSUES 第 1 題對到 AC1.1');
  assert.match(html, /<tr data-ac="AC12\.2" data-q="3"><td class="qno">第 3 題<\/td><td><a href="#ac=AC12\.2">AC12\.2<\/a><\/td><td class="qsl"><\/td><td>[^<]*<br><span class="ev">已回覆：符合<\/span><\/td>/);
  assert.match(html, /commit：<code>[0-9a-f]{7,}<\/code>、<code>[0-9a-f]{7,}<\/code>/, 'AC2.1 兩筆 commit');
  assert.equal(loadSlices(specs, ID).slices.length, 14);
  write(`${ID}_evidence/slices/S3.json`, '{壞掉');
  r = runCli();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /S3\.json 不是合法的 JSON/);
  assert.ok(fs.existsSync(reportFile()), '有問題照樣寫出報告');
  html = fs.readFileSync(reportFile(), 'utf8');
  assert.match(html, /class="card ac v-todo[^"]*" id="AC3\.1" data-ac="AC3\.1" data-verdict="wait"/);
  fs.rmSync(path.join(sliceDir(specs, ID), 'S3.json'));
});

test('找不到 spec 紀錄時只用切片 JSON 組', () => {
  const out = assemble(path.join(specs, 'T-77_報告.html'), null);
  assert.equal(out.stats.total, 0);
  const s = { slice: 'S1', acs: [{ id: 'AC1.1', verdict: 'pass', mode: 'auto' }] };
  const { stats, problems } = buildReport({ id: 'T-77', slices: [{ file: 'S1.json', data: s }] });
  assert.equal(stats.total, 1); assert.deepEqual(problems, []);
});

test('自選決策沒有對應缺口題時列提醒、不算問題', () => {
  const s = { slice: 'S1', acs: [{ id: 'AC1.1', verdict: 'pass', mode: 'auto' }], decisions: [
    { text: '沒寫成題的做法', why: 'x' }, { text: '有題', q: 2 }, { text: '有 GAP', gap: 'GAP-1' },
  ] };
  const { problems, notes } = buildReport({ id: 'T-78', slices: [{ file: 'S1.json', data: s }] });
  assert.deepEqual(problems, []);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^S1：決策「沒寫成題的做法」沒有對應缺口題/);
});

// CC-120：收尾的完整測試比對（<編號>_evidence/fulltest-compare.json）列進總覽的自動測試結果，新增失敗逐條點名
test('CC-120 報告附完整測試比對基準線的結果：新增／既有／已修好', () => {
  const compare = { added: ['t/b.test.js › 新壞的'], existing: ['t/a.test.js › 舊壞的'], fixed: [], baseline: { head: 'abc1234', fail: 1 }, log: 'fulltest.txt' };
  const { html, problems } = buildReport({ id: 'T-78', slices: [], compare });
  assert.deepEqual(problems, []);
  assert.match(html, /比對開工前基準線（abc1234）：新增失敗 <b class="c-fail">1<\/b>、既有失敗 1、已修好 0/);
  assert.ok(html.includes('t/b.test.js › 新壞的') && html.includes('t/a.test.js › 舊壞的'));
  assert.match(buildReport({ id: 'T-78', slices: [], compare: { ...compare, added: [], baseline: null } }).html, /沒有開工前基準線.*新增失敗 <b class="c-ok">0<\/b>/);
  assert.match(buildReport({ id: 'T-78', slices: [] }).html, /收尾還沒比對開工前的測試基準線/);
  // assemble 從證據資料夾讀比對結果
  write(`${ID}_evidence/fulltest-compare.json`, compare);
  try { assert.ok(assemble(reportFile(), plan).html.includes('t/b.test.js › 新壞的')); } finally { fs.rmSync(path.join(specs, `${ID}_evidence`, 'fulltest-compare.json')); }
});

test('AC6.3 報告卡片標出守護型與理由', async () => {
  const { themeDrift, readTheme } = await import('../core/spec/report/report-theme.js');
  const p = { title: 'x', slices: [{ id: 'S1', title: 'a', acs: ['AC1.1'], blockedBy: [] }], acceptance: [{ id: 'AC1.1', kind: '正向', given: 'g', when: 'w', then: 't', test: 'T' }], baseline: [] };
  const s = (extra) => [{ file: 'S1.json', data: { slice: 'S1', title: 'a', status: 'done', acs: [{ id: 'AC1.1', verdict: 'pass', mode: 'auto', plain: 'p', green: 'S1_green.txt', ...extra }] } }];
  const plain = buildReport({ id: 'T-80', plan: p, slices: s({}), exists: () => true }).html;
  const g = buildReport({ id: 'T-80', plan: p, slices: s({ guard: 'S1_guard.txt', guardReason: '守的是既有排序' }), exists: () => true });
  assert.deepEqual(g.problems, []);
  assert.match(g.html, /<span class="tag[^"]*">守護型：守的是既有排序<\/span>/);
  assert.ok(g.html.includes('S1_guard.txt'));
  assert.ok(!plain.includes('守護型'), '沒有 guard 的卡片不標');
  const d = themeDrift({ ...readTheme(), html: g.html });
  assert.deepEqual(d.jsIds, themeDrift({ ...readTheme(), html: plain }).jsIds, '守護型卡片沒有讓範本 JS 少找到 id（沒有 brief 的報告本來就缺 p-brief）');
  assert.deepEqual(d.css, themeDrift({ ...readTheme(), html: plain }).css, '守護型卡片沒有多出範本沒有的 class');
});

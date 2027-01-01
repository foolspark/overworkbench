// node --test v2/test/spec-card.test.js — CC-95 ②：全自動開發派工卡（core/spec/toolchain/card.js＋card-cli.js）。
// spec md 由 renderSpec 產生（守住產生器與切卡的格式一致），專案是拋棄式 git repo，內容全是假的。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { noFile } from './history-skip.js';
import { toolPaths, parseSpec, parseWhere, guardList, guardHits, buildCard, parseHunks, mapLine, blockRange, excerptsFor, cardPath, writeCard, modelHint } from '../core/spec/toolchain/card.js';
import { renderSpec } from '../core/spec/flow/render.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'card-cli.js');
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GUARDS = path.join(path.dirname(CLI), 'guards-cli.js');
const ID = 'T-9';
const plan = {
  title: '假需求',
  requirements: [{ id: 'R1', text: '開關一' }, { id: 'R2', text: '開關二' }, { id: 'R3', text: '字串' }],
  acceptance: [
    { id: 'AC1.1', req: 'R1', kind: '正向', given: '在房間', when: '打開', then: '加入一次，B1 照舊', test: 'AC1_1_join' },
    { id: 'AC2.1', req: 'R2', kind: '正向', given: '已加入', when: '關麥', then: '靜音（照 D2）', test: 'AC2_1_mute' },
    { id: 'AC2.2', req: 'R2', kind: '邊界', given: '不在房間', when: '關麥', then: '只存設定', test: 'AC2_2_save' },
    { id: 'AC3.1', req: 'R3', kind: '正向', given: '—', when: '切語言', then: '三語都有', test: 'AC3_1_loc' },
  ],
  outOfScope: [{ text: '按住說話', why: '這次不做' }],
  baseline: [
    { id: 'B1', text: '語音預設關', where: 'src/voice.js:2', verify: '既有測試' },
    { id: 'B2', text: '區網不呼叫語音服務', where: 'src/Svc.cs:5', verify: '以 AC2.2 覆蓋',
      guards: [{ file: 'src\\Svc.cs', object: 'Svc.Mute' }, { file: 'Assets/UI.prefab', object: 'Canvas/LanPanel/Buttons（RectTransform）' }], baseRef: '區網三鈕 342×124、y=90／-50／-190', guardTests: ['test/svc.test.js', 'LanLayout_ThreeButtons'] },
    { id: 'B3', text: '字串都在 CSV', where: 'loc.csv:1', verify: '既有測試' },
  ],
  impactMap: [
    { req: 'R1', where: 'src/voice.js:6-7', contact: '加入流程', risk: '中', evidence: '讀到' },
    { req: 'R2', where: 'Svc.cs:9', contact: '靜音', risk: '高', evidence: '讀到' },
    { req: 'R3', where: 'loc.csv:1、Assets/UI.prefab:10', contact: '字串表', risk: '低', evidence: '讀到' },
  ],
  slices: [
    { id: 'S1', title: '加入', acs: ['AC1.1'], blockedBy: [], isolation: '' },
    { id: 'S2', title: '麥克風', acs: ['AC2.1', 'AC2.2'], blockedBy: ['S1'], isolation: '只新增方法' },
    { id: 'S3', title: '字串', acs: ['AC3.1'], blockedBy: ['S2'], isolation: '' },
  ],
  assumptions: [],
  commitExample: `feat: x [${ID} AC1.1]`,
};
const run = {
  input: { ticketId: ID, raw: '假原文', source: {}, mode: 'auto' },
  steps: { classify: { out: {} }, scan: { out: {
    structure: [{ where: 'Assets/UI.prefab:10', fact: 'R3 的字串列掛在 Row 底下', limits: '不能停用 Row' }, { where: 'Assets/Other.prefab:1', fact: '別的畫面', limits: '' }],
    tests: [{ where: 'test/svc.test.js', covers: 'Svc.cs 的靜音', guards: '呼叫次數', breaksWhen: 'R2 改靜音時會紅' }],
  } } },
  decisions: [{ id: 'D1', q: 'Q1', question: '要不要 A？', choice: 'A', text: '要', by: '我', date: '12-16', basis: '照建議' }, { id: 'D2', q: 'Q2', question: '靜音時機？', choice: 'B', text: '加入後', by: '我', date: '12-16', basis: '照建議' }],
};

const VOICE0 = ['// voice', 'export const KEY = 0;', '', 'export function join(ch) {', '  if (!ch) return;', '  backend.join(ch);', '  backend.mute(false);', '}', '', 'export function other() {', '  return 1;', '}', ''].join('\n');
const SVC = ['class Svc', '{', '    int n;', '', '    public void Mute(bool on)', '    {', '        if (on)', '        {', '            backend.Mute();', '        }', '    }', '}', ''].join('\n');

let tmp, proj, specs, specFile, base;
const git = (...a) => execFileSync('git', ['-C', proj, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
const put = (rel, s) => { const f = path.join(proj, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-card-'));
  proj = path.join(tmp, 'proj'); specs = path.join(proj, 'docs', 'specs');
  put('src/voice.js', VOICE0); put('src/Svc.cs', SVC); put('loc.csv', 'key,zh\n');
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  base = git('rev-parse', '--short', 'HEAD');
  // 基準之後在檔頭加 3 行：影響地圖的 :6-7 要位移到 :9-10
  put('src/voice.js', ['// a', '// b', '// c', VOICE0].join('\n'));
  git('commit', '-qam', 'shift');
  specFile = path.join(specs, `${ID}_假需求.md`);
  put(`docs/specs/${ID}_假需求.md`, renderSpec(run, plan, { meta: { head: base, version: 'v1', date: '2026-12-16' } }));
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('parseSpec 讀回 renderSpec 的各段：AC、需求、基準線、決策、不做什麼、切片、影響地圖、相關事實', () => {
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  assert.equal(s.base, base);
  assert.deepEqual(s.requirements.map((x) => x.id), ['R1', 'R2', 'R3']);
  assert.deepEqual(s.acceptance.map((x) => x.id), ['AC1.1', 'AC2.1', 'AC2.2', 'AC3.1']);
  assert.ok(s.acceptance[1].text.includes('測試：`AC2_1_mute`'), 'AC 的測試子行併進同一條');
  assert.deepEqual(s.baseline.map((x) => x.id), ['B1', 'B2', 'B3']);
  assert.deepEqual(s.decisions.map((x) => x.id), ['D1', 'D2']);
  assert.equal(s.outOfScope.length, 1);
  assert.deepEqual(s.slices.map((x) => [x.id, x.acs, x.blockedBy]), [['S1', ['AC1.1'], []], ['S2', ['AC2.1', 'AC2.2'], ['S1']], ['S3', ['AC3.1'], ['S2']]]);
  assert.deepEqual(s.impact.map((m) => [m.req, m.where]), [['R1', 'src/voice.js:6-7'], ['R2', 'Svc.cs:9'], ['R3', 'loc.csv:1、Assets/UI.prefab:10']]);
  assert.deepEqual(s.facts.map((f) => f.name), ['結構事實', '相關測試']);
});

test('parseWhere 認單行、範圍、逗號多段', () => {
  assert.deepEqual(parseWhere('`a/B.cs:372-454,479` 與 c.js:3'), [{ file: 'a/B.cs', ranges: [[372, 454], [479, 479]] }, { file: 'c.js', ranges: [[3, 3]] }]);
  assert.deepEqual(parseWhere('推測'), []);
});

test('buildCard：該片 AC 全文、相關列、引用的 B／D、全域約束、相關事實，不帶別片', () => {
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const { md } = buildCard(s, 'S2', { meta: { id: ID, specRel: 'docs/specs/x.md' } });
  for (const k of ['**AC2.1**', '**AC2.2**', '測試：`AC2_2_save`', '**R2**', 'Svc.cs:9', '只新增方法', '**D2**', '**B2** 區網不呼叫語音服務', '按住說話 — 理由：這次不做', '- **B1** 語音預設關', '- **B3** 字串都在 CSV', 'R2 改靜音時會紅']) assert.ok(md.includes(k), k);
  for (const k of ['**AC1.1**', '**AC3.1**', 'src/voice.js:6-7', '**D1**', 'R3 的字串列', '別的畫面']) assert.ok(!md.includes(k), `不該有 ${k}`);
  assert.ok(md.includes('不整份讀 spec、不 grep 整份 spec'));
  const s3 = buildCard(s, 'S3', {}).md;
  assert.ok(s3.includes('R3 的字串列掛在 Row 底下'), '結構事實照需求編號帶');
  assert.match(buildCard(s, 'S9', {}).error, /沒有 S9/);
});

test('buildCard：--acs 只派幾條；交接帶遞移的前置切片、同片先做的子切片與接手的 partial', () => {
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const ho = (slice, parent, status, note) => ({ slice, parent, status, summary: `${slice} 摘要`, handoff: { files: [{ path: `src/${slice}.js`, symbols: ['f'] }], publicMembers: [`P${slice}`], notes: [note] } });
  const handoffs = [ho('S1', 'S1', 'done', '一的注意'), ho('S2a', 'S2', 'done', '二a 的注意'), ho('S3', 'S3', 'partial', '三接手'), ho('S2b', 'S2', 'done', '二b')];
  const c = buildCard(s, 'S3', { handoffs });
  for (const k of ['**S1**', '一的注意', '**S2a**', '`PS2a`', '**S3**（partial）', '三接手']) assert.ok(c.md.includes(k), k);
  const b = buildCard(s, 'S2b', { acs: ['AC2.2'], handoffs });
  assert.ok(b.md.includes('這次只派 AC2.2') && !b.md.includes('**AC2.1**'));
  assert.ok(b.md.includes('二a 的注意') && b.md.includes('一的注意') && !b.md.includes('三接手') && !b.md.includes('二b'), 'S2b 帶 S1、S2a，不帶後面的');
});

const section = (md, name) => { const m = md.split(/^## /m).find((x) => x.startsWith(name)); return m || ''; };
const TOOLS = Object.fromEntries(['preflightCli', 'evidenceCli', 'relatedCli', 'askCli', 'commitCli', 'finishCli', 'guardsCli', 'reportCli'].map((k) => [k, `/t/${k}.js`]));

test('AC10.1 派工卡含工具呼叫方式段、清單檢查行只在有 test-manifest 時出現且 card-cli 帶入路徑', () => {
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const meta = { id: ID, specRel: 'docs/specs/x.md', tools: TOOLS };
  const withM = buildCard(s, 'S2', { meta: { ...meta, manifestTest: true } }).md;
  const noM = buildCard(s, 'S2', { meta }).md;
  const sec = section(withM, '工具呼叫方式');
  assert.ok(sec, '有工具呼叫方式段');
  for (const k of ['preflightCli', 'evidenceCli', 'relatedCli', 'askCli', 'commitCli', 'finishCli']) assert.ok(sec.includes(`node "/t/${k}.js"`), k);
  assert.ok(sec.includes('node "/t/preflightCli.js" "docs/specs/x.md"'));
  assert.ok(sec.includes(`${ID} S2`), '編號與切片代號已填');
  assert.ok(/related[^\n]*--diff/.test(sec) && sec.includes('--diff --filter'));
  assert.ok(sec.includes('node --test <related') && sec.includes('--filter-type regex --filter-value'), 'node 與 uloop 兩種寫法');
  assert.ok(sec.includes('S2 --green --label manifest -- node --test v2/test/test-manifest.test.js'));
  assert.ok(!noM.includes('test-manifest.test.js'));
  assert.ok(sec.includes('status "?"') && sec.includes('status " "') && sec.includes('符號要加引號'));
  assert.ok(sec.includes('ISSUES.md 不經 commit-cli、不放進帶標記的 commit'));
  assert.ok(sec.includes(`node "/t/commitCli.js" ${ID} S2 --part code --title "<類型>(<範圍>): <短說明>" --why "<為什麼>"`) && sec.includes(`node "/t/commitCli.js" ${ID} S2 --part docs`) && sec.includes('--part all'), '每片兩筆的 commit 指令');
  assert.ok(sec.includes('node "/t/reportCli.js" docs/specs/T-9_報告.html'), 'CC-116 報告指令');
  // CC-116：子代理規則段在最後，派工 prompt 不再轉寫
  const rules = section(withM, '子代理規則');
  assert.ok(withM.indexOf('## 切片 JSON 骨架') < withM.indexOf('## 子代理規則'), '規則段在骨架之後');
  for (const k of ['TDD', '前景跑', '最多自己修 3 次', '已自動套用', '回報：只回這幾行']) assert.ok(rules.includes(k), k);
  // 段落順序：兩個新段在原有段落（前面切片的交接）之後
  assert.ok(withM.indexOf('## 前面切片的交接') < withM.indexOf('## 工具呼叫方式') && withM.indexOf('## 工具呼叫方式') < withM.indexOf('## 切片 JSON 骨架'));
  // meta 沒有 tools：改用 card.js 所在資料夾
  const dflt = section(buildCard(s, 'S2', { meta: { id: ID, specRel: 'x.md' } }).md, '工具呼叫方式');
  const m = dflt.match(/node "([^"]*preflight-cli\.js)"/);
  assert.ok(m && fs.existsSync(m[1]), m && m[1]);
  // card-cli：repo 有 v2/test/test-manifest.test.js 才帶清單檢查行；--acs 也照常產出
  const proj2 = path.join(tmp, 'proj2');
  fs.mkdirSync(path.join(proj2, 'docs', 'specs'), { recursive: true });
  fs.mkdirSync(path.join(proj2, 'v2', 'test'), { recursive: true });
  fs.writeFileSync(path.join(proj2, 'v2', 'test', 'test-manifest.test.js'), '// x\n');
  const spec2 = path.join(proj2, 'docs', 'specs', `${ID}_假需求.md`);
  fs.copyFileSync(specFile, spec2);
  execFileSync('git', ['-C', proj2, 'init', '-q']);
  const r1 = spawnSync(process.execPath, [CLI, spec2, 'S2'], { cwd: proj2, encoding: 'utf8', env: process.env });
  assert.equal(r1.status, 0, r1.stderr);
  const c1 = fs.readFileSync(cardPath(path.dirname(spec2), ID, 'S2'), 'utf8');
  const pf = section(c1, '工具呼叫方式').match(/node "([^"]*preflight-cli\.js)"/);
  assert.ok(pf && fs.existsSync(pf[1]), '絕對路徑存在');
  assert.ok(c1.includes('S2 --green --label manifest -- node --test v2/test/test-manifest.test.js'));
  const r2 = spawnSync(process.execPath, [CLI, spec2, 'S2', '--acs', 'AC2.2'], { cwd: proj2, encoding: 'utf8', env: process.env });
  assert.equal(r2.status, 0, r2.stderr);
  const c2 = fs.readFileSync(cardPath(path.dirname(spec2), ID, 'S2'), 'utf8');
  assert.ok(c2.includes('這次只派 AC2.2') && c2.includes('## 工具呼叫方式'));
  // 沒有 test-manifest 的 repo（proj）不帶清單檢查行
  const r3 = spawnSync(process.execPath, [CLI, specFile, 'S2'], { cwd: proj, encoding: 'utf8', env: process.env });
  assert.equal(r3.status, 0, r3.stderr);
  assert.ok(!fs.readFileSync(cardPath(specs, ID, 'S2'), 'utf8').includes('test-manifest.test.js'));
});

test('AC10.2 切片 JSON 骨架只帶本片 AC', () => {
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const ids = (md) => [...section(md, '切片 JSON 骨架').matchAll(/"id": "(AC\d+\.\d+)"/g)].map((m) => m[1]);
  const full = buildCard(s, 'S2', { meta: { id: ID } }).md;
  const one = buildCard(s, 'S2', { acs: ['AC2.2'], meta: { id: ID } }).md;
  assert.deepEqual(ids(full), ['AC2.1', 'AC2.2']);
  assert.deepEqual(ids(one), ['AC2.2']);
  const sec = section(full, '切片 JSON 骨架');
  assert.ok(sec.includes('相對 docs/specs/T-9_evidence/') && sec.includes('slices/S2.json'));
  assert.ok(sec.includes('"handoff"') && sec.includes('"files": []') && sec.includes('"tempFiles": []'));
  assert.ok(!sec.includes('**AC'), '骨架不用粗體 AC');
  for (const md of [full, one]) {
    for (const k of ['**AC1.1**', '**AC3.1**', '**D1**', 'src/voice.js:6-7']) assert.ok(!md.includes(k), `不該有 ${k}`);
  }
  const heads = [...full.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(heads.slice(-4), ['前面切片的交接', '工具呼叫方式', '切片 JSON 骨架', '子代理規則（和 spec「自行驗證」段落衝突時以這裡為準）']);
});

test('mapLine 照 git diff hunk 位移；落在改過的段標 changed', () => {
  const h = parseHunks('@@ -0,0 +1,3 @@\n+a\n@@ -10,2 +13,4 @@\n');
  assert.deepEqual(mapLine(h, 5), { line: 8, changed: false });
  assert.deepEqual(mapLine(h, 11), { line: 13, changed: true });
  assert.deepEqual(mapLine(h, 20), { line: 25, changed: false });
  assert.deepEqual(mapLine([], 7), { line: 7, changed: false });
});

test('blockRange 找包住的函式：JS、C# Allman、Python，太長退回前後留白', () => {
  const js = VOICE0.split('\n');
  assert.deepEqual(blockRange(js, 6, 7), [4, 8]);
  assert.deepEqual(blockRange(SVC.split('\n'), 9, 9), [5, 11]);
  const py = ['import x', '', 'def f(a):', '    if a:', '        return 1', '    return 2', '', 'def g():', '    pass'];
  assert.deepEqual(blockRange(py, 5, 5), [3, 6]);
  const long = ['function big() {', ...Array.from({ length: 300 }, () => '  x();'), '}'];
  assert.deepEqual(blockRange(long, 100, 100, { up: 200, block: 150, pad: 8 }), [92, 108]);
});

test('excerptsFor：影響地圖 file:line 位移到現在、只寫檔名也找得到、資產檔不切', () => {
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const ex = excerptsFor(proj, s.impact, { base: s.base });
  const voice = ex.blocks.find((b) => b.file === 'src/voice.js'), svc = ex.blocks.find((b) => b.file === 'src/Svc.cs');
  assert.deepEqual([voice.from, voice.to], [7, 11]);
  assert.equal(voice.lines[0], 'export function join(ch) {');
  assert.match(voice.note, /位移/);
  assert.deepEqual([svc.from, svc.to], [5, 11]);
  assert.ok(!ex.blocks.some((b) => /prefab/.test(b.file)), 'prefab 不切');
  assert.ok(ex.blocks.some((b) => b.file === 'loc.csv'));
  const capped = excerptsFor(proj, s.impact, { base: s.base, lim: { up: 60, block: 150, file: 2, total: 3, pad: 8 } });
  assert.ok(capped.blocks.reduce((n, b) => n + b.lines.length, 0) <= 3 && capped.skipped.some((x) => /上限/.test(x)), '超過上限列進沒切的');
});

test('CLI：卡片寫進 .git/cc-cards、不進 docs/specs，印路徑；交接從切片 JSON 併入；錯的切片結束碼 1', () => {
  fs.mkdirSync(path.join(specs, `${ID}_evidence`, 'slices'), { recursive: true });
  fs.writeFileSync(path.join(specs, `${ID}_evidence`, 'slices', 'S1.json'), JSON.stringify({ slice: 'S1', status: 'done', summary: '加入完成', handoff: { files: [{ path: 'src/voice.js', symbols: ['join'] }], publicMembers: ['join'], notes: ['join 改成先靜音'] } }));
  const r = spawnSync(process.execPath, [CLI, specFile, 'S2'], { cwd: proj, encoding: 'utf8', env: process.env });
  assert.equal(r.status, 0, r.stderr);
  const file = cardPath(specs, ID, 'S2');
  assert.ok(file.replace(/\\/g, '/').includes('/.git/cc-cards/'), file);
  assert.ok(r.stdout.includes(file.replace(/\\/g, '/')));
  assert.match(r.stdout, /建議模型：sonnet（純邏輯切片，照派）/);
  const md = fs.readFileSync(file, 'utf8');
  assert.ok(md.includes('## 建議模型\n- sonnet：純邏輯切片'), 'CC-115 卡上寫建議模型');
  for (const k of ['join 改成先靜音', '`src/voice.js`（join）', '### src/Svc.cs:5-11', `HEAD \`${git('rev-parse', '--short', 'HEAD')}\``, '程式摘錄（摘錄，需要時讀原檔）']) assert.ok(md.includes(k), k);
  assert.equal(git('status', '--porcelain', '--', 'docs/specs').split('\n').filter((l) => l.includes('cc-cards')).length, 0);
  const bad = spawnSync(process.execPath, [CLI, specFile, 'S7'], { cwd: proj, encoding: 'utf8', env: process.env });
  assert.equal(bad.status, 1); assert.match(bad.stderr, /沒有 S7/);
  assert.equal(writeCard(specFile, 'S2', { acs: ['AC2.2'] }).file, file);
});

// CC-115：純邏輯切片（沒碰 UI／畫面／場景／實機）建議 sonnet；碰到的交給主對話。樣本取自 T-020 實際切片的寫法
test('CC-115 modelHint：純邏輯建議 sonnet；否定句、git diff 驗不變、講別片的子句不算；碰到 UI 交主對話', () => {
  const sl = (id, text, acs) => ({ id, acs, text: `- **${id}** ${text} → ${acs.join(', ')}（擋：無）` });
  const ac = (id, text) => ({ id, text: `- **${id}**（正向）${text}\n  - 測試：\`${id.replace('.', '_')}_Panel\`` });
  const spec = {
    slices: [
      sl('S5', '資料模型｜隔離：純邏輯：ReportPayloadBuilder。這片只驗沒有訂閱者時的純邏輯，畫面提示在 S10', ['AC9.1']),
      sl('S6', '送出管道｜隔離：不改任何 .unity（B10）；ReportResponseClassifier 先寫測試', ['AC12.1']),
      sl('S7', '端點覆寫｜隔離：URL 解析抽成純函式；不碰 LoginScene.unity', ['AC13.2']),
      sl('S10', '共用玩家選單與檢舉原因面板', ['AC10.1']),
      sl('S11', '前端｜隔離：改 v2/web/js/ui/triage.js 與 styles.css', ['AC9.1']),
      sl('S12', '實機驗收', ['AC9.1']),
    ],
    acceptance: [
      ac('AC9.1', 'Given ReportReason 列舉 When 列出 Then 剛好 4 個值'),
      ac('AC12.1', 'Given 假 IReportSender When Raise Then 先原子寫檔再送出'),
      ac('AC13.2', 'Given 基準 591972f1 的 APIManager.cs 與 LoginScene.unity When 跑 git diff 591972f1 -- Assets/LoginScene.unity Then LoginScene.unity 沒有 diff'),
      ac('AC10.1', 'Given 原因面板已選好 When 按送出鈕 Then 出現對話框'),
    ],
  };
  for (const s of ['S5', 'S6', 'S7']) assert.deepEqual(modelHint(spec, s), { model: 'sonnet', hits: [] }, s);
  for (const [s, k] of [['S10', '畫面'], ['S11', 'UI 檔'], ['S12', '畫面']]) {
    const h = modelHint(spec, s);
    assert.equal(h.model, '', s); assert.ok(h.hits.some((x) => x.kind === k), `${s}：${JSON.stringify(h.hits)}`);
  }
  assert.equal(modelHint(spec, 'S7', ['AC10.1']).model, '', '--acs 只看派的那幾條');
  assert.deepEqual(modelHint(spec, 'S99'), { model: '', hits: [] });
  assert.equal(modelHint(spec, 'S7').hits.length, 0, '測試名稱行（_Panel）不算');
});

// CC-103：基準線的機械欄位（守護檔與物件、比對基準、守護測試）——渲染成子行、讀回、改到守護檔就列出守護測試
test('CC-103 基準線機械欄位：子行渲染、parseSpec 讀回；舊條目沒有欄位只有主行', () => {
  const md = fs.readFileSync(specFile, 'utf8');
  assert.ok(md.includes('- **B1** 語音預設關（`src/voice.js:2`）｜驗證：既有測試\n- **B2**'), '沒有新欄位的 B 輸出不變');
  for (const k of ['  - 守護：`src/Svc.cs`（Svc.Mute）、`Assets/UI.prefab`（Canvas/LanPanel/Buttons（RectTransform））', '  - 比對基準：區網三鈕 342×124、y=90／-50／-190', '  - 守護測試：`test/svc.test.js`、`LanLayout_ThreeButtons`']) assert.ok(md.includes(k), k);
  const s = parseSpec(md);
  const b2 = s.baseline.find((b) => b.id === 'B2');
  assert.deepEqual(b2.guards, [{ file: 'src/Svc.cs', object: 'Svc.Mute' }, { file: 'Assets/UI.prefab', object: 'Canvas/LanPanel/Buttons（RectTransform）' }]);
  assert.equal(b2.baseRef, '區網三鈕 342×124、y=90／-50／-190');
  assert.deepEqual(b2.guardTests, ['test/svc.test.js', 'LanLayout_ThreeButtons']);
  assert.deepEqual(guardList(s)[0], { id: 'B1', title: '語音預設關', where: 'src/voice.js:2', guards: [], baseRef: '', guardTests: [] });
  assert.ok(buildCard(s, 'S2', {}).md.includes('  - 守護測試：`test/svc.test.js`'), '派工卡引用的 B 帶子行');
  const h = guardHits(guardList(s), ['proj\\src\\Svc.cs', 'src/voice.js']);
  assert.deepEqual(h.hits.map((x) => [x.id, x.files]), [['B2', ['proj/src/Svc.cs']]]);
  assert.deepEqual(h.tests, ['test/svc.test.js', 'LanLayout_ThreeButtons']);
  assert.deepEqual(guardHits([{ id: 'B9', title: 't', guards: [{ file: 'Assets/Scenes/', object: '' }], baseRef: '', guardTests: [] }], ['Assets/Scenes/Lobby.unity']).unguarded, ['B9'], '資料夾守護、沒有守護測試列進 unguarded');
});

test('CC-103 guards-cli：印機器可讀清單；--files／--diff 列出碰到的 B 與要跑的守護測試', () => {
  const cli = (...a) => { const r = spawnSync(process.execPath, [GUARDS, specFile, ...a], { cwd: proj, encoding: 'utf8', env: process.env }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  const all = cli();
  assert.equal(all.base, base);
  assert.deepEqual(all.baseline.map((b) => b.id), ['B1', 'B2', 'B3']);
  assert.ok(!('hits' in all));
  assert.deepEqual(cli('--files', 'loc.csv').hits, []);
  put('src/Svc.cs', `${SVC}// 改\n`);
  try {
    const d = cli('--diff');
    assert.ok(d.changed.includes('src/Svc.cs') && d.changed.includes('src/voice.js'), d.changed.join());
    assert.deepEqual(d.hits.map((x) => x.id), ['B2']);
    assert.deepEqual(d.tests, ['test/svc.test.js', 'LanLayout_ThreeButtons']);
    assert.deepEqual(cli('--diff', 'HEAD').changed.filter((f) => f.startsWith('src/')), ['src/Svc.cs']);
  } finally { git('checkout', '--', 'src/Svc.cs'); }
  assert.equal(spawnSync(process.execPath, [GUARDS], { encoding: 'utf8' }).status, 1);
});

// CC-95 ⑥：切片子代理定義（core/spec/toolchain/agent.js），裝在拋棄式家目錄
test('CC-95 ⑥ 切片子代理：沒裝就寫、相同不重寫、舊版覆寫、使用者同名檔不動', async () => {
  const { ensureSliceAgent, agentMd, SLICE_AGENT } = await import('../core/spec/toolchain/agent.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-agent-'));
  try {
    const f = path.join(home, 'agents', `${SLICE_AGENT}.md`);
    assert.equal(ensureSliceAgent(home), 'cc-slice');
    const md = fs.readFileSync(f, 'utf8');
    assert.equal(md, agentMd());
    assert.match(md, /^tools: Read, Grep, Glob, Bash, PowerShell, Edit, Write$/m, '白名單不含 Skill／Agent');
    assert.ok(!/omitClaudeMd/.test(md), '保留 CLAUDE.md');
    const t0 = fs.statSync(f).mtimeMs;
    assert.equal(ensureSliceAgent(home), 'cc-slice');
    assert.equal(fs.statSync(f).mtimeMs, t0, '內容相同不重寫');
    fs.writeFileSync(f, md.replace('PowerShell, ', ''));
    assert.equal(ensureSliceAgent(home), 'cc-slice');
    assert.equal(fs.readFileSync(f, 'utf8'), agentMd(), '工作台裝的舊版會更新');
    fs.writeFileSync(f, '---\nname: cc-slice\n---\n使用者自己的\n');
    assert.equal(ensureSliceAgent(home), null);
    assert.equal(fs.readFileSync(f, 'utf8'), '---\nname: cc-slice\n---\n使用者自己的\n', '不覆寫使用者的檔');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// T-039 S4（AC2.2）：agent.js 搬進 toolchain/ 後，hook 路徑仍指回根目錄的 slice-guard.js（拋棄式 CC_HOME）
test('AC2.2 toolchain/agent.js 寫入的 slice-guard 路徑不變', async () => {
  const { ensureSliceAgent, SLICE_AGENT } = await import('../core/spec/toolchain/agent.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-agent22-'));
  // 檢查實際傳給 ensureSliceAgent 的 home（全域 CC_HOME 可能是使用者另設的拋棄式目錄，這裡不用它）
  assert.notEqual(path.resolve(home), path.resolve(os.homedir(), '.claude'), '傳入的 home 是拋棄式目錄，不碰真家目錄');
  try {
    assert.equal(ensureSliceAgent(home), 'cc-slice');
    const f = path.join(home, 'agents', `${SLICE_AGENT}.md`);
    const md = fs.readFileSync(f, 'utf8');
    const m = md.match(/command: 'node "([^"]+)"'/);
    assert.ok(m, 'frontmatter 有 hook 指令');
    assert.ok(m[1].endsWith('/v2/core/spec/slice-guard.js'), m[1]);
    assert.ok(!m[1].includes('/toolchain/'), '不含 /toolchain/');
    assert.equal(m[1], path.resolve(REPO_ROOT, 'v2/core/spec/slice-guard.js').replace(/\\/g, '/'), '解析出的絕對路徑逐字守住');
    assert.ok(fs.existsSync(m[1]), 'slice-guard.js 存在');
    const t0 = fs.statSync(f).mtimeMs;
    assert.equal(ensureSliceAgent(home), 'cc-slice');
    assert.equal(fs.statSync(f).mtimeMs, t0, '內容沒變不重寫（mtime 不變）');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// T-039 S4（AC2.1）：card.js 搬進 toolchain/ 後，toolPaths 退路仍指回 v2/core/spec 根目錄的九支 CLI
test('AC2.1 toolchain/card.js 的 toolPaths 退路指回 v2/core/spec 根目錄', () => {
  const names = ['preflight', 'evidence', 'related', 'ask', 'commit', 'finish', 'guards', 'shot-unity', 'report'];
  const keys = ['preflightCli', 'evidenceCli', 'relatedCli', 'askCli', 'commitCli', 'finishCli', 'guardsCli', 'shotUnityCli', 'reportCli'];
  const p = toolPaths(null);
  keys.forEach((k, i) => {
    const want = path.resolve(REPO_ROOT, 'v2/core/spec', `${names[i]}-cli.js`).replace(/\\/g, '/');
    assert.equal(p[k], want, k);
    assert.ok(!p[k].includes('/toolchain/'), `${k} 不該含 /toolchain/`);
    assert.ok(fs.existsSync(p[k]), `${k} 檔案存在`);
  });
  assert.equal(toolPaths({}).preflightCli, p.preflightCli);
  // 邊界：meta.tools 有給就照 meta，不走退路
  const q = toolPaths({ preflightCli: '/x/pre.js', reportCli: '/x/rep.js' });
  assert.equal(q.preflightCli, '/x/pre.js');
  assert.equal(q.reportCli, '/x/rep.js');
  assert.equal(q.evidenceCli, p.evidenceCli, '沒給的 key 仍走退路');
});

// T-033 回顧：派工卡的指令規則被違反（沒帶 timeout 被移到背景→sleep 輪詢、git checkout、拿掉 skip 硬跑），改由 cc-slice 的 PreToolUse hook 機械強制
test('切片守門：frontmatter 掛 PreToolUse hook 指向 slice-guard.js', async () => {
  const { agentMd } = await import('../core/spec/toolchain/agent.js');
  const md = agentMd();
  assert.match(md, /^hooks:\n {2}PreToolUse:\n {4}- matcher: "Bash\|PowerShell"$/m);
  const m = md.match(/command: 'node "([^"]+)"'/);
  assert.ok(m && fs.existsSync(m[1]) && m[1].endsWith('/v2/core/spec/slice-guard.js'), '指向存在的守門腳本、用正斜線');
  assert.ok(md.indexOf('hooks:') < md.lastIndexOf('---'), 'hooks 在 frontmatter 裡');
});

test('切片守門：補 timeout、擋背景／輪詢／git 還原／拿掉 skip，其他放行', async () => {
  const { decide, SLICE_TIMEOUT } = await import('../core/spec/slice-guard.js');
  const bash = (tool_input, tool_name = 'Bash') => decide({ tool_name, tool_input });
  const denied = (o) => o?.hookSpecificOutput?.permissionDecision === 'deny';
  const fixed = bash({ command: 'node --test a.test.js', description: 'x' });
  assert.deepEqual(fixed, { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { command: 'node --test a.test.js', description: 'x', timeout: SLICE_TIMEOUT } } }, '沒帶 timeout 補 600000、其他欄位原樣、不給 permissionDecision');
  assert.equal(bash({ command: 'ls', timeout: 120000 }).hookSpecificOutput.updatedInput.timeout, 600000, '太短也補');
  assert.equal(bash({ command: 'ls', timeout: 600000 }), null, '已經夠長就放行不改');
  assert.equal(bash({ command: 'Get-ChildItem' }, 'PowerShell').hookSpecificOutput.updatedInput.timeout, 600000);
  assert.equal(decide({ tool_name: 'Read', tool_input: { file_path: 'a' } }), null, '只管 Bash／PowerShell');
  assert.equal(decide(null), null, '讀不到輸入就放行');
  for (const command of [
    'for i in $(seq 1 55); do [ -f x ] && break; sleep 10; done',
    'cd repo && sleep 100; cat out.txt',
    'until [ -f done ]; do echo wait; done',
    'Start-Sleep -Seconds 30',
    'git checkout -- v2/core/spec/prompts.js',
    'git -C "C:/a b" stash',
    'git reset --hard HEAD',
    'git restore src/a.js',
    'sed "s/^const SKIP = .*/const SKIP = false;/" a.test.js > zz.test.js',
    'sed "s/^const posix = .*/const posix = { skip: false };/" g.test.js',
    'run.sh x | tail -5; python - 2>/dev/null; node -e 1',
    'python3 -c "print(1)"',
    'cd a && py -3 x.py',
    'x=$(python -c "import sys")',
    '& python.exe a.py',
  ]) assert.ok(denied(bash({ command, timeout: 600000 })), `要擋：${command}`);
  assert.ok(denied(bash({ command: 'npm test', run_in_background: true })), '擋背景執行');
  assert.match(bash({ command: 'sleep 5' }).hookSpecificOutput.permissionDecisionReason, /^［切片守門］/, '原因帶前綴給模型看');
  for (const command of [
    'git status --short && git log --oneline -3',
    'git diff --stat HEAD',
    'grep -n "until" a.js; echo "wait until done"',
    'node v2/core/spec/commit-cli.js T-9 S1 -m "不用 sleep 輪詢"',
    'grep -rn python docs; cat tools/a.py; echo "no python here"',
  ]) assert.equal(denied(bash({ command, timeout: 600000 })), false, `不該擋：${command}`);
});

// CC-130：heredoc／node -e 把反斜線寫進程式檔（26 份 spec 踩過）、碰系統 Temp（13 份），改由守門擋
test('CC-130 切片守門：擋 heredoc／node -e 帶反斜線寫程式檔、擋系統 Temp', async () => {
  const { decide } = await import('../core/spec/slice-guard.js');
  const reason = (command, tool_name = 'Bash') => decide({ tool_name, tool_input: { command, timeout: 600000 } })?.hookSpecificOutput?.permissionDecisionReason || '';
  const bs = String.fromCharCode(92);
  const heredoc = (target, body) => `cat > ${target} <<'EOF'\nconst re = /${bs}d+/;\n${body}\nEOF`;
  for (const command of [
    heredoc('v2/core/a.js', ''),
    heredoc('test/b.test.mjs', ''),
    `cat <<EOF >> cfg.json\n{"p": "C:${bs}${bs}a"}\nEOF`,
    `tee -a src/x.cs <<EOF\nvar s = "${bs}n";\nEOF`,
    `node -e "const fs=require('fs');fs.writeFileSync('v2/a.js', 'x.replace(/${bs}${bs}/g, 1)')"`,
    `node --eval "fs.appendFileSync('t.test.js', '${bs}n')"`,
    `node -p "'/${bs}s/'" > gen.ts`,
    `node - <<'EOF'\nrequire('fs').writeFileSync('a.json', '"${bs}${bs}"')\nEOF`,
  ]) assert.match(reason(command), /Write.*Edit.*CRLF/, `要擋：${command}`);
  assert.match(reason(`@'\nconst re = /${bs}d/;\n'@ | Set-Content -Encoding utf8 a.js`, 'PowerShell'), /heredoc/, 'PowerShell here-string 寫程式檔也擋');
  for (const command of [
    heredoc('notes.md', ''),
    `cat > a.js <<'EOF'\nconst a = 1;\nEOF`,
    `node -e "console.log(require('./package.json').version)"`,
    `node -e "console.log('a${bs}nb')"`,
    `grep -n "${bs}d" v2/a.js > out.txt`,
    `gh issue create --body "$(cat <<'EOF'\nC:${bs}x\nEOF\n)"`,
  ]) assert.equal(reason(command), '', `不該擋：${command}`);
  for (const [command, tool] of [
    ['echo x > /tmp/a.txt'],
    ['cp a.js "/tmp/b.js"'],
    ['d=$(mktemp -d) && cd $d'],
    ['ls $TMPDIR'],
    ['cd ${TEMP}/x'],
    ['type %TEMP%\\a.txt'],
    ['Set-Content -Path "$env:TEMP\\a.txt" -Value 1', 'PowerShell'],
    ['Get-ChildItem C:\\Users\\user\\AppData\\Local\\Temp', 'PowerShell'],
    ['$f = New-TemporaryFile', 'PowerShell'],
    [`node -e "require('fs').writeFileSync(require('path').join(require('os').tmpdir(),'x'),'1')"`],
  ]) assert.match(reason(command, tool), /\.git\/cc-tmp\//, `要擋：${command}`);
  for (const command of [
    'mkdir -p .git/cc-tmp/S1 && echo x > .git/cc-tmp/S1/a.txt',
    'grep -rn "os.tmpdir" v2/core',
    'ls docs/tmp/',
    'node --test v2/test/a.test.js',
  ]) assert.equal(reason(command), '', `不該擋：${command}`);
});

test('切片守門：當 hook 執行時讀 stdin、印 JSON', () => {
  const guard = path.join(path.dirname(CLI), 'slice-guard.js');
  const run = (o) => spawnSync(process.execPath, [guard], { input: JSON.stringify(o), encoding: 'utf8' });
  const r = run({ tool_name: 'Bash', tool_input: { command: 'git stash' } });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'ls', timeout: 600000 } }).stdout, '', '放行時不印東西');
  assert.equal(spawnSync(process.execPath, [guard], { input: 'not json', encoding: 'utf8' }).status, 0, '壞輸入不讓 hook 失敗');
});

test('AC12.4 派工卡含 uloop 常用指令且參數合樣本', { skip: noFile('docs/specs/T-029_evidence/uloop-sample') }, () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'specs', 'T-029_evidence', 'uloop-sample');
  const help = (n) => { const p = path.join(dir, `help_${n}.txt`); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; };
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const sec = section(buildCard(s, 'S2', { meta: { id: ID, specRel: 'docs/specs/x.md', tools: TOOLS } }).md, '工具呼叫方式');
  const line = sec.split('\n').find((l) => l.includes('uloop 常用指令'));
  assert.ok(line, '有 uloop 常用指令行');
  for (const c of ['run-tests', 'compile', 'execute-dynamic-code']) {
    const h = help(c);
    if (h === null) { assert.ok(!line.includes(`uloop ${c}`), `${c} 樣本缺 --help 不寫`); continue; }
    const m = [...line.matchAll(/`(uloop [^`]*)`/g)].map((x) => x[1]).find((x) => x.startsWith(`uloop ${c}`));
    assert.ok(m, `${c} 有寫指令`);
    for (const opt of m.match(/--[a-z][a-z-]*/g) || []) assert.ok(h.includes(opt), `${c} 的 ${opt} 要在 --help 裡`);
  }
  assert.ok(line.includes('--filter-type regex'), 'run-tests 帶篩選');
});

const ULOOP_LINE_AA35023 = '- uloop 常用指令（Unity 專案，參數照 uloop --help；測試要包在上一行的 evidence-cli 裡）：`uloop run-tests --filter-type regex --filter-value "<related --filter 輸出>"`、`uloop compile`、`uloop execute-dynamic-code --code "<C# 陳述式>"`';

test('AC11.1 meta 新增 shotUnityCli 且派工卡寫明拍照清單骨架、呼叫方式與限制', () => {
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const tools = { ...TOOLS, shotUnityCli: '/t/shot-unity-cli.js' };
  const sec = section(buildCard(s, 'S2', { meta: { id: ID, specRel: 'docs/specs/x.md', tools } }).md, '工具呼叫方式');
  const line = sec.split('\n').find((l) => l.includes('node "/t/shot-unity-cli.js"'));
  assert.ok(line, '有拍照清單行');
  assert.ok(!line.includes('uloop 常用指令'), '不是 uloop 常用指令那行');
  assert.ok(line.includes(`node "/t/shot-unity-cli.js" ${ID} <清單路徑>`), '呼叫方式帶編號與清單路徑');
  for (const k of ['scene', 'play', 'gameView', 'shots', 'name', 'steps', 'script', 'codeFile', 'parameters', 'waitLog', 'text', 'regex', 'timeoutSec', 'waitSec', 'captureMode', 'resolutionScale']) assert.ok(sec.includes(`"${k}"`), `骨架有 ${k}`);
  for (const k of ['0 全部成功', '1 有失敗', '2 清單或用法錯誤', `docs/specs/${ID}_evidence/`, 'codeFile 相對清單檔', '輸出以目前目錄為基準', '清單字串不可含 %', 'ProjectSettings/ProjectVersion.txt', 'Bash 逾時設 600000 毫秒', '每份清單預估要在 10 分鐘內跑完，張數多就拆成多份清單分次跑', '被中斷後下次執行會先自動退出 Play', '前景執行', 'Collapse', '每張的 waitLog 字串要不同', '前 5 筆編譯錯誤']) assert.ok(sec.includes(k), k);
});

test('AC11.2 toolPaths 帶出 shotUnityCli 且既有工具段行與 meta key 不變', () => {
  const dir = path.dirname(CLI).replace(/\\/g, '/');
  const p = toolPaths(null);
  assert.equal(p.shotUnityCli, `${dir}/shot-unity-cli.js`);
  assert.ok(fs.existsSync(p.shotUnityCli));
  for (const k of ['preflightCli', 'evidenceCli', 'relatedCli', 'askCli', 'commitCli', 'finishCli', 'guardsCli']) assert.equal(p[k], `${dir}/${path.basename(p[k])}`, k);
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const md = buildCard(s, 'S2', { meta: { id: ID, specRel: 'docs/specs/x.md', tools: TOOLS, manifestTest: true } }).md;
  const sec = section(md, '工具呼叫方式');
  const lines = sec.split('\n');
  assert.ok(lines.includes(ULOOP_LINE_AA35023), 'uloop 常用指令行逐字不變');
  const idx = (re) => lines.findIndex((l) => re.test(l));
  const order = [/^- preflight/, /^- related/, /^- evidence（紅／綠燈證據）node/, /^- evidence uloop/, /^- uloop 常用指令/, /^- 每片 commit 前/, /^- ask/, /^- commit/, /^- finish/, /^ISSUES\.md 不經 commit-cli/].map(idx);
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), `既有行順序不變 ${order}`);
  assert.ok(md.indexOf('## 前面切片的交接') < md.indexOf('## 工具呼叫方式') && md.indexOf('## 工具呼叫方式') < md.indexOf('## 切片 JSON 骨架'));
});

test('AC11.3 原型確認派工卡拍照段可讀性（卡片片段存 docs/specs/T-030_evidence/AC11.3-card.txt）', () => {
  // 待人工確認：這支只守「拍照段取得得到」；片段檔由 card-cli 產出後存證據，確認結果記在 ISSUES.md，不擋 commit
  const s = parseSpec(fs.readFileSync(specFile, 'utf8'));
  const sec = section(buildCard(s, 'S2', { meta: { id: ID, specRel: 'docs/specs/x.md', tools: { ...TOOLS, shotUnityCli: '/t/shot-unity-cli.js' } } }).md, '工具呼叫方式');
  assert.ok(sec.includes('shot-unity-cli.js') && sec.split('\n').length > 10);
});

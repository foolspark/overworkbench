// node --test v2/test/spec-verify.test.js — CC-97：收尾驗收卡（core/spec/verify-cli.js）與報告併入 verify.json。
// 全在拋棄式 git repo 跑，內容全是假的；不碰真 repo。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildVerifyCard, VERIFY_FILE } from '../core/spec/verify-cli.js';
import { buildReport, loadSlices } from '../core/spec/report/report.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'spec', 'verify-cli.js');
const ID = 'T-9';
const EV = `docs/specs/${ID}_evidence`;
const SPEC = `docs/specs/${ID}_x.md`;

const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  [`GIT_CONFIG_KEY_${n}`]: 'commit.gpgsign', [`GIT_CONFIG_VALUE_${n}`]: 'false', GIT_CONFIG_COUNT: String(n + 1),
});

const specMd = (base) => `# 假需求\n\n- 凍結：2026-01-01｜基準 commit：\`${base}\`｜模式：關鍵題才停\n\n## 影響地圖\n| 需求 | 碰到的地方 | 與舊行為的接觸面 | 風險 | 證據／信心 |\n|---|---|---|---|---|\n| R1 | src/ | x | 低 | 讀到 |\n\n## 舊行為基準線（必須不變）\n- **B1** 登入頁三鈕排版不變（\`src/login.js\`）｜驗證：看畫面\n  - 守護：\`src/login.js\`\n  - 比對基準：三鈕 342×124\n  - 守護測試：\`test/login.test.js\`\n- **B2** 匯出格式不變（\`src/export.js\`）｜驗證：跑匯出\n\n## 不做什麼\n- 不改設定頁\n- 不加新依賴\n\n## 任務切片\n- **S1** 假 → AC1.1（擋：無）\n`;

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const mk = (name) => {
  const proj = path.join(tmp, name);
  fs.mkdirSync(proj, { recursive: true });
  const put = (rel, s) => { const f = path.join(proj, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  const git = (...a) => execFileSync('git', ['-C', proj, '-c', 'core.quotePath=false', ...a], { encoding: 'utf8' }).trim();
  put('src/login.js', 'const w = 342;\n');
  put('src/other.js', 'old\n');
  git('init', '-q'); git('config', 'core.autocrlf', 'false'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', '--short', 'HEAD');
  put(SPEC, specMd(base));
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); };
  const run = () => spawnSync(process.execPath, [CLI, path.join(proj, SPEC)], { cwd: proj, encoding: 'utf8', env: process.env });
  return { proj, put, git, commit, run, base };
};

test('CC-97 驗收卡：約束全文＋帶標記 commit 的 diff＋碰到的基準線，排除證據與報告、不含沒標記的 commit', () => {
  const r = mk('card');
  r.put('src/login.js', 'const w = 300;\n');
  r.put(`${EV}/S1_green.txt`, 'green');
  r.put(`docs/specs/${ID}_報告.html`, '<html>');
  r.commit('改登入 [T-9 AC1.1]');
  r.put('src/other.js', 'changed by someone else\n');
  r.commit('別的對話的修改');
  const res = r.run();
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const file = res.stdout.match(/驗收卡：(.+?)（/)?.[1];
  assert.ok(file && fs.existsSync(file), res.stdout);
  assert.ok(file.replace(/\\/g, '/').includes('/.git/cc-cards/'), '卡片放 .git 底下、不 commit');
  const md = fs.readFileSync(file, 'utf8');
  for (const k of ['- **N1** 不改設定頁', '- **N2** 不加新依賴', '**B1** 登入頁三鈕排版不變', '比對基準：三鈕 342×124', '**B2** 匯出格式不變', '-const w = 342;', '+const w = 300;', 'B1：碰到 src/login.js', `${EV}/slices/${VERIFY_FILE}`, '"violations"']) assert.ok(md.includes(k), k);
  assert.ok(!md.includes('diff --git a/docs/specs/'), '證據、報告、spec 不帶進 diff');
  assert.ok(!md.includes('changed by someone else'), '沒標記的 commit 改的檔不帶進 diff');
});

test('CC-97 驗收卡：diff 超過上限的檔不附內文、改列成要自己讀的檔', () => {
  const card = buildVerifyCard({ id: 'T-9', specRel: SPEC, base: 'abc1234', head: 'def5678', constraints: { outOfScope: [], baseline: [] }, mechanical: { lines: ['通過'], hits: [] }, files: ['a.js', 'b.js'], diffs: [{ file: 'a.js', text: 'diff --git a/a.js\n+x\n' }, { file: 'b.js', text: `diff --git a/b.js\n${'+y\n'.repeat(60000)}` }], reportCli: '/t/report-cli.js' });
  assert.ok(card.includes('diff --git a/a.js'));
  assert.ok(!card.includes('diff --git a/b.js'), '超過上限不附');
  assert.ok(/沒附 diff 的檔[\s\S]*b\.js/.test(card), card.slice(-400));
  assert.ok(card.includes('- （無）'), '沒有約束也照樣列段落');
});

test('CC-97 報告：verify.json 不當成切片，違反項進總覽要留意與附錄，缺欄位列成資料問題', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'rep-'));
  const sl = path.join(dir, `${ID}_evidence`, 'slices');
  fs.mkdirSync(sl, { recursive: true });
  fs.writeFileSync(path.join(sl, 'S1.json'), JSON.stringify({ slice: 'S1', acs: [{ id: 'AC1.1', verdict: 'pass', mode: 'auto' }] }));
  fs.writeFileSync(path.join(sl, VERIFY_FILE), JSON.stringify({ model: 'opus', checked: ['B1', 'N1'], violations: [{ clause: 'B1', file: 'src/login.js', line: 1, what: '寬度改成 300', why: '基準是 342', confidence: 'high' }, { what: '沒寫約束' }] }));
  const loaded = loadSlices(dir, ID);
  assert.deepEqual(loaded.slices.map((s) => s.file), ['S1.json'], 'verify.json 不算切片');
  assert.equal(loaded.verify?.model, 'opus');
  const { html, problems } = buildReport({ id: ID, slices: loaded.slices, verify: loaded.verify });
  assert.ok(html.includes('違反約束 2 件'), '總覽標籤');
  assert.ok(html.includes('B1 違反：寬度改成 300'), '要留意列出違反項');
  assert.ok(html.includes('<section class="box ap" data-ap="verify">') && html.includes('基準是 342'), '附錄收尾驗收');
  assert.ok(problems.some((p) => p.includes(VERIFY_FILE) && p.includes('第 2 筆')), problems.join('\n'));
  const none = buildReport({ id: ID, slices: loaded.slices });
  assert.ok(!none.html.includes('違反約束') && !none.html.includes('沒有違反約束'), '沒跑驗收時不顯示');
  const clean = buildReport({ id: ID, slices: loaded.slices, verify: { checked: ['B1'], violations: [] } });
  assert.ok(clean.html.includes('沒有違反約束'));
});

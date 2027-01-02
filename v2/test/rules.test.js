// 專案規則與 spec 提示詞的自動檢查。技術棧不再設限（2026-11-26 拿掉 PTY 套件、零 bundler、依賴白名單三組檢查）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noCommit } from './history-skip.js';
import { renderSpec } from '../core/spec/flow/render.js';
import { sliceRules } from '../core/spec/toolchain/card.js';
import { planPrompt, scanPrompt, adjustPlanPrompt, howWhyPrompt } from '../core/spec/flow/prompts.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// T-005：驗證題硬性分行格式。spec 追溯鏈段落（core/spec/flow/render.js）與開發指示（web/js/ui/spec.js 的 devPrompt）
// 各寫一份規則（web 端不 import core），靠這份關鍵字串清單保持同一套。
const VERIFY_KEYS = ['一題只放一個 AC', '基準線寫進', '前置：', '步驟 1：', '預期 1：', '驗證預期', '不超過 80 字', '最後一行預期的句尾', '→ 符合（AI 自驗：'];
const VERIFY_FILES = ['v2/core/spec/flow/render.js', 'v2/web/js/ui/spec.js'];
const missingKeys = (text, keys = VERIFY_KEYS) => keys.filter((k) => !text.includes(k));
const missingReport = (files, keys = VERIFY_KEYS) => files.flatMap(([f, text]) => missingKeys(text, keys).map((k) => `${f} 少了「${k}」`));

test('AC3.1 規則測試：驗證題規則在 render 與 devPrompt 都要在', () => {
  const files = VERIFY_FILES.map((f) => [f, fs.readFileSync(path.join(REPO, f), 'utf8')]);
  assert.deepEqual(missingReport(files), [], '驗證題規則要在兩處都寫齊關鍵字串');
  // 偵測本身：拿掉任一個關鍵字串就會被抓到，訊息指出檔名與缺的字串
  const [f, text] = files[1];
  for (const k of ['預期 1：', '一題只放一個 AC']) {
    assert.deepEqual(missingReport([[f, text.split(k).join('')]]), [`${f} 少了「${k}」`]);
  }
});

test('AC2.1 devPrompt 與 renderSpec 帶同一套驗證題規則', () => {
  const src = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8');
  const fn = src.match(/function devPrompt\(r, meta\) \{[\s\S]*?\r?\n\}\r?\n/)?.[0];
  assert.ok(fn, '找不到 web/js/ui/spec.js 的 devPrompt');
  const devPrompt = new Function('rel', `${fn}; return devPrompt;`)(() => 'docs/specs/T-9_x.md');
  const base = { input: { ticketId: 'T-9', project: 'C:/p' }, result: { file: 'C:/p/docs/specs/T-9_x.md' } };
  const withRow = devPrompt({ ...base, result: { ...base.result, issue: { id: 'T-9' } } });
  const noRow = devPrompt(base);
  assert.deepEqual(missingKeys(withRow), [], 'ISSUES.md 有那一行時');
  assert.deepEqual(missingKeys(noRow), [], 'ISSUES.md 沒有那一行時');
  // B6：gap 字串（規格缺口寫進待確認）原文不變，沒有那一行時不帶
  const gap = '，同時寫進ISSUES.md 裡 T-9 那一行的「待確認」區塊（方案寫成句尾括號裡的「A …／B …」選項，有推薦就在括號後接「預設：代號｜理由：一句話」）並把狀態改成 [?]，先做不受影響的切片';
  assert.ok(withRow.includes(gap));
  assert.ok(!noRow.includes('「待確認」區塊'));
  assert.ok(withRow.includes('要我自己實測的 AC，寫成ISSUES.md 裡 T-9 那一行的待確認（硬性格式：'));
  assert.ok(noRow.includes('要我自己實測的 AC，在回覆裡逐題列出（硬性格式：'));
});

// T-006 AC1.3：本 repo 的 CLAUDE.md 宣告拿證據的方法（開發指示叫 AI 照專案 CLAUDE.md 的宣告拿證據）
test('AC1.3 本 repo CLAUDE.md 宣告拿證據的方法', () => {
  const md = fs.readFileSync(path.join(REPO, 'CLAUDE.md'), 'utf8').replace(/\r\n/g, '\n');
  const i = md.indexOf('\n## 拿證據的方法\n');
  assert.ok(i >= 0, 'CLAUDE.md 要有「## 拿證據的方法」段落');
  const sec = md.slice(i + 1, (md.indexOf('\n## ', i + 1) + 1 || md.length + 1) - 1);
  for (const k of ['CC_BOOT_SHOT_JPEG', 'CC_BOOT_SHOT_WIDTH', 'jpg', '2 MB', 'node --test', 'docs/specs/<編號>_evidence/', 'CC_BOOT_TEST', 'CC_BOOT_SHOT=', 'tools/shot.mjs']) {
    assert.ok(sec.includes(k), `證據宣告少了「${k}」`);
  }
});

// ── T-006：開發指示的證據、TDD、開工檢查、回顧、自行驗證規則 ──
// renderSpec（core）與 devPrompt／autoDevPrompt（web）各寫一份，靠下面的關鍵字串清單保持同一套。
// 函式抽取照 AC2.1 的作法：正規式抽原始碼、new Function 只注入 rel（函式內不得引用函式外的常數，B1）
function loadPrompt(name) {
  const src = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8');
  const fn = src.match(new RegExp(`function ${name}\\(r(?:, \\w+)?\\) \\{[\\s\\S]*?\\r?\\n\\}\\r?\\n`))?.[0];
  assert.ok(fn, `找不到 web/js/ui/spec.js 的 ${name}`);
  return new Function('rel', `${fn}; return ${name};`)(() => 'docs/specs/T-9_x.md');
}
const promptR = () => {
  const base = { input: { ticketId: 'T-9', project: 'C:/p' }, result: { file: 'C:/p/docs/specs/T-9_x.md' } };
  return { withRow: { ...base, result: { ...base.result, issue: { id: 'T-9' } } }, noRow: base };
};
// 同 spec-render.test.js 的 fixture
const fixtureSpec = () => ({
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
const fixtureRun = () => ({ input: { ticketId: 'T-1', raw: 'x', mode: 'gate', model: 'opus', source: {} }, steps: { classify: { out: {} }, scan: { out: { size: 'M' } } }, decisions: [] });
const renderWith = (head, spec = fixtureSpec()) => renderSpec(fixtureRun(), spec, { meta: { version: 'v1', date: '2026-11-21', ...(head ? { head } : {}) } });
// 6 份輸出：renderSpec 有／沒有 meta.head，devPrompt、autoDevPrompt 各有／沒有 ISSUES.md 那一行
function sixOutputs() {
  const dev = loadPrompt('devPrompt'), auto = loadPrompt('autoDevPrompt'), { withRow, noRow } = promptR();
  return [
    ['v2/core/spec/flow/render.js（有 head）', renderWith('abc1234')], ['v2/core/spec/flow/render.js（沒有 head）', renderWith('')],
    ['devPrompt（有那一行）', dev(withRow)], ['devPrompt（沒有那一行）', dev(noRow)],
    ['autoDevPrompt（有那一行）', auto(withRow)], ['autoDevPrompt（沒有那一行）', auto(noRow)],
  ];
}

const EVIDENCE_KEYS = ['_evidence/', '截圖或影片', '單張截圖＞連續截圖＞影片', '低解析度', '破壞性壓縮', '能看清即可', '測試輸出', 'CLAUDE.md', '證據路徑', '不能只說做完了', '壓縮', '2 MB', '一律要擷取證據圖片', '只有文字紀錄不算有證據'];

test('AC1.1 證據規則在 renderSpec、devPrompt、autoDevPrompt 都要在', () => {
  const outs = sixOutputs();
  for (const [f, text] of outs) assert.deepEqual(missingKeys(text, EVIDENCE_KEYS), [], f);
  // 偵測本身：拿掉一個字串會被抓到
  const [f, text] = outs[2];
  assert.deepEqual(missingReport([[f, text.split('不能只說做完了').join('')]], EVIDENCE_KEYS), [`${f} 少了「不能只說做完了」`]);
});

test('AC1.2 專案沒有宣告拿證據的方法時的退回規則', () => {
  const dev = loadPrompt('devPrompt'), auto = loadPrompt('autoDevPrompt'), { withRow, noRow } = promptR();
  for (const r of [withRow, noRow]) {
    for (const [name, text] of [['devPrompt', dev(r)], ['autoDevPrompt', auto(r)]]) {
      assert.ok(text.includes('專案沒有宣告拿證據的方法'), name);
      assert.ok(text.includes('畫面類用低解析度截圖、非畫面類存測試輸出'), name);
    }
    assert.ok(dev(r).includes('要不要補宣告'));
    assert.ok(auto(r).includes('寫進最終報告'));
  }
});

const TDD_KEYS = ['先寫會失敗的測試', '紅燈', '綠燈', '紅燈的測試輸出存進證據'];

test('AC6.1 TDD 規則在 renderSpec、devPrompt、autoDevPrompt 都要在', () => {
  for (const [f, text] of sixOutputs()) assert.deepEqual(missingKeys(text, TDD_KEYS), [], f);
});

test('AC6.2 四種情況的 Plan 規則都要求 TDD', () => {
  const plan = (clarity, costOfError) => planPrompt({ input: { ticketId: 'T-1', raw: 'x', source: {} }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'M', clarity, costOfError } }, plan: {} }, decisions: [] }, {});
  for (const c of ['清楚', '模糊']) for (const e of ['便宜', '貴']) assert.ok(plan(c, e).includes('先寫會失敗的測試'), `${c}/${e}`);
  const proto = plan('模糊', '便宜');
  assert.ok(proto.includes('原型確認'));
  assert.ok(!proto.includes('再補驗收測試'));
  assert.ok(proto.includes('原型確認類 AC 穩定後再補人工驗收的自動化'));
});

test('AC6.3 拿掉 TDD 關鍵字串會被抓到', () => {
  const f = 'v2/web/js/ui/spec.js', text = loadPrompt('devPrompt')(promptR().withRow);
  assert.deepEqual(missingReport([[f, text]], TDD_KEYS), []);
  assert.deepEqual(missingReport([[f, text.split('先寫會失敗的測試').join('')]], TDD_KEYS), [`${f} 少了「先寫會失敗的測試」`]);
});

// 從「## 開工前檢查（開發時用）」截到下一個「## 」之前（AC2.2 的範圍界定）
const preflightOf = (md) => { const i = md.indexOf('## 開工前檢查（開發時用）'); assert.ok(i >= 0, '缺「## 開工前檢查（開發時用）」段落'); const j = md.indexOf('\n## ', i); return md.slice(i, j < 0 ? undefined : j); };
const PREFLIGHT_KEYS = ['開工前檢查', 'git status', 'git worktree list', 'git -C', '--name-only', '每個切片開工前'];
const PF_FAIL = ['指令跑失敗或路徑看起來不對時，以影響地圖的「碰到的地方」為準重新組路徑再跑', '不能當成檢查通過'];

test('AC2.1 renderSpec 產出開工前檢查段落（git 專案）', () => {
  const sec = preflightOf(renderWith('abc1234'));
  assert.ok(sec.includes('git log abc1234..HEAD -- src/a.ts src/b.ts'));
  assert.match(sec, /^git status --porcelain$/m, '不帶 --untracked-files=no');
  assert.ok(!sec.includes('--untracked-files'));
  assert.match(sec, /^git worktree list$/m);
  assert.ok(sec.includes('git -C <worktree> status --porcelain'));
  assert.ok(sec.includes('git log abc1234..<該分支> --name-only -- src/a.ts src/b.ts'));
  assert.ok(sec.includes('以影響地圖為準'));
});

test('AC2.2 非 git 專案的開工前檢查不帶 git 指令', () => {
  const sec = preflightOf(renderWith(''));
  assert.ok(!sec.includes('git '), sec);
  assert.ok(sec.includes('開工前先向人確認沒有其他人在改影響範圍；全自動模式跳過，最終報告標『沒有做重疊檢查』'));
});

test('AC2.3 開發指示要求每個切片開工前檢查', () => {
  const { withRow, noRow } = promptR();
  for (const name of ['devPrompt', 'autoDevPrompt']) for (const r of [withRow, noRow]) assert.deepEqual(missingKeys(loadPrompt(name)(r), PREFLIGHT_KEYS), [], name);
});

test('AC2.4 影響路徑為空時 git log 不帶殘缺的 --', () => {
  const s = fixtureSpec(); s.impactMap = [{ req: 'R1', where: '推測', contact: '', risk: '低', evidence: '' }];
  const sec = preflightOf(renderWith('abc1234', s));
  assert.ok(sec.includes('git log abc1234..HEAD\n'), sec);
  assert.ok(sec.includes('git log abc1234..<該分支> --name-only\n'), sec);
  assert.deepEqual(sec.split('\n').filter((l) => / -- $|--$/.test(l)), []);
});

test('AC2.5 開工前檢查指令失敗時不能當成通過', () => {
  const s = fixtureSpec(); s.impactMap[0].where = 'CLAUDE.md（本 repo 的證據段）';
  const sec = preflightOf(renderWith('abc1234', s));
  assert.ok(sec.includes('CLAUDE.md（本'), '沿用 touchedPaths 原樣輸出（D8）');
  const { withRow } = promptR();
  for (const [f, text] of [['render', sec], ['devPrompt', loadPrompt('devPrompt')(withRow)], ['autoDevPrompt', loadPrompt('autoDevPrompt')(withRow)]]) {
    for (const k of PF_FAIL) assert.ok(text.includes(k), `${f} 少了「${k}」`);
  }
});

test('AC3.1 一般模式遇到重疊時停下回報三個建議', () => {
  const { withRow, noRow } = promptR();
  for (const r of [withRow, noRow]) {
    const t = loadPrompt('devPrompt')(r);
    for (const k of ['影響範圍有未 commit 的修改', '其他 worktree 的 git -C status 或 git log --name-only 碰到影響路徑', '在改任何檔案之前停下回報重疊的檔案', '等、改到 worktree、先做不重疊的切片', '由我決定']) assert.ok(t.includes(k), k);
  }
});

test('B5 特性：既有段落的標題與表頭照舊，新段落接在「規格缺口回報」之後（「人讀重點」固定在最前面）', () => {
  const md = renderWith('abc1234');
  const heads = md.split('\n').filter((l) => l.startsWith('## '));
  assert.deepEqual(heads, ['## 人讀重點', '## 收件', '## 需求', '## 驗收條件', '## 不做什麼', '## 舊行為基準線（必須不變）', '## 影響地圖', '## 任務切片', '## 決策紀錄', '## 假設與待確認', '## 追溯鏈（Trace）', '## 規格缺口回報（開發時用）', '## 開工前檢查（開發時用）', '## 證據、TDD 與回顧（開發時用）', '## 定案審查', '## 變更紀錄']);
  assert.ok(md.includes('| 需求 | 驗收條件 | 切片 | commit 標記 | 測試 | 狀態 |'));
  assert.ok(md.includes('| 需求 | 碰到的地方 | 與舊行為的接觸面 | 風險 | 證據／信心 |'));
});

const RETRO_KEYS = ['_回顧.md', '困難與解法', '重試過的方法', '踩過的坑', '自行修復紀錄', '流程優化建議', '最後一個切片做完'];

test('AC7.1 回顧文件規則在三處都要在', () => {
  for (const [f, text] of sixOutputs()) assert.deepEqual(missingKeys(text, RETRO_KEYS), [], f);
});

test('AC7.4 拿掉回顧文件關鍵字串會被抓到', () => {
  const f = 'v2/core/spec/flow/render.js', text = renderWith('abc1234');
  assert.deepEqual(missingReport([[f, text]], RETRO_KEYS), []);
  assert.deepEqual(missingReport([[f, text.split('_回顧.md').join('')]], RETRO_KEYS), [`${f} 少了「_回顧.md」`]);
});

const SELFCHECK_KEYS = ['截圖前先照驗證題的步驟自己驗證預期', '截圖後用 Read 看圖，逐條對照預期', '最多自己修 3 次', '每次的假設、改法和結果', 'spec 缺口不修，照缺口規則處理'];

test('AC10.1 自行驗證畫面規則在三處都要在', () => {
  for (const [f, text] of sixOutputs()) assert.deepEqual(missingKeys(text, SELFCHECK_KEYS), [], f);
});

test('AC10.3 一般模式修 3 次仍不符合時停下回報', () => {
  const { withRow, noRow } = promptR();
  for (const r of [withRow, noRow]) {
    const t = loadPrompt('devPrompt')(r);
    assert.ok(t.includes('3 次還不符合就停下回報，附最後一張證據和每次修復的紀錄'));
    assert.ok(!t.includes('繼續做其他切片'));
  }
});

test('AC10.4 拿掉自行驗證關鍵字串會被抓到', () => {
  const f = 'v2/web/js/ui/spec.js', text = loadPrompt('devPrompt')(promptR().withRow);
  assert.deepEqual(missingReport([[f, text.split('最多自己修 3 次').join('')]], SELFCHECK_KEYS), [`${f} 少了「最多自己修 3 次」`]);
});

// ── T-006 S5：全自動開發 ──
const AUTO_KEYS = ['不要停下等我', '全自動模式照樣改成 [?]', '句尾寫「預設：代號｜理由：一句話｜已自動套用」', '缺口照推薦方案自動套用', '在原切片繼續做', '人要推翻時照常接「→ 選了什麼」', '要人實測的 AC 不停，寫進最終報告', 'git worktree add', '不合併', '不 push', '跳過重疊檢查', '沒有做重疊檢查', 'worktree 路徑', '自動套用的決策：無', 'worktree：無', '標「不符合」、附最後一張證據', '繼續做其他切片', '每個切片都派子代理開發', '主對話只派工和驗收', '不在主對話直接改程式', '子代理回報要精簡', '依切片需求選子代理的模型', '估計上下文到約 10 萬 tokens 時', '再用 offset／limit 讀需要的段落', '主對話不自己用 Read 看圖', '超過 8 條 AC', '拆給多個子代理依序做', '連續失敗 2 次就改派 opus', '自己跑一次指令拿圖和量測報告', '開發子代理自己照專案的截圖方式一次拍完', '子代理不能再開子代理', '不回傳圖片本身', '以派工卡的「子代理規則」為準', '用量統計由工作台的指令產生', '<!-- cc-usage:start --><!-- cc-usage:end -->', '指令失敗時在附錄寫明錯誤訊息',
  // CC-89：主對話瘦身——每切片約 10 次呼叫、只用 Grep 抓切片、子代理自己 commit、硬證據驗收、前景跑測試
  '約 10 次工具呼叫內', '不整份讀 spec', '最後照每片兩筆 commit：先程式＋測試，再該切片的證據和報告更新', '--part code', '--part docs', 'git show --numstat', '測試結果檔的結尾幾行', '也不重跑測試', '不另寫進度帳本', '收尾子代理', '不用 run_in_background',
  // 切片子代理只跑相關測試、完整 npm test 收尾跑一次；長指令明寫逾時，避免 120 秒後被丟到背景空等
  '只跑這個切片相關的測試檔', '完整 npm test 整輪只跑一次', 'timeout: 600000', '不用 until／sleep 輪詢', '測試範圍',
  // 選模型預設 sonnet、派工一定明寫 model（實測 8 片沒寫而沿用主對話的 opus，費用九成以上落在 opus）
  '預設用 sonnet', '每次派工都在 Agent 工具明寫 model', '不讓子代理沿用主對話的模型',
  // CC-115：派工卡判成純邏輯的切片一律 sonnet（CC-98 實測 opus 純邏輯片貴 3 倍）
  '印出「建議模型：sonnet」的是純邏輯切片', '不因要設計或牽涉多個模組改派 opus',
  // Windows 的 python3 是商店空殼，叫用會卡到逾時並留下背景 shell
  '不用 python3，處理檔案改用 node'];
const autoOf = (which) => loadPrompt('autoDevPrompt')(promptR()[which]);

test('AC3.2 全自動模式遇到重疊時改到 worktree 並保留', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = autoOf(which);
    for (const k of ['git worktree add', '把 spec 檔複製進 worktree 後 commit', '證據和回顧文件放在 worktree 分支', 'ISSUES.md 的待確認寫回主工作目錄', '不合併', '不 push', '最終報告列出 worktree 路徑、分支名和建議的合併指令']) assert.ok(t.includes(k), `${which}：${k}`);
  }
});

test('AC3.4 全自動模式在非 git 專案跳過重疊檢查', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = autoOf(which);
    for (const k of ['非 git 專案', '跳過重疊檢查', '不停', '沒有做重疊檢查']) assert.ok(t.includes(k), `${which}：${k}`);
    const i = t.indexOf('非 git 專案');
    assert.ok(!t.slice(i, t.indexOf('。', i)).includes('worktree add'), '非 git 專案不要求 git worktree add');
  }
});

test('AC4.1 結果面板有全自動開發按鈕並帶 autoDevPrompt', () => {
  const src = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8').replace(/\r\n/g, '\n');
  const row = src.match(/<div class="row acts-row">.*<\/div>/)?.[0] || '';
  assert.match(row, /<button id="o-prompt">複製開發指示<\/button><button id="o-auto-dev">全自動開發 →<\/button><button id="o-dev"\$\{bad \? '' : ' class="primary"'\}>開新對話照 spec 開發 →<\/button>/);
  const auto = src.match(/const oauto = \$\('#o-auto-dev'\);[\s\S]*?\n  \};/)?.[0] || '';
  assert.ok(auto, '找不到 #o-auto-dev 的 onclick');
  const post = auto.indexOf("call('POST', `/api/spec/runs/${r.id}/dev`)"), open = auto.indexOf('openNewConversation({ cwd: r.input.project, prefill: autoDevPrompt(r, S.meta) })');
  assert.ok(post > 0 && open > post, '先 POST /dev 再開新對話');
  // B3：既有兩顆照舊用 devPrompt，#o-dev 仍是 primary、先 POST /dev 再開新對話
  assert.match(src, /const op = \$\('#o-prompt'\); if \(op\) op\.onclick = \(\) => copy\(devPrompt\(r, S\.meta\), '已複製開發指示'\);/);
  const dev = src.match(/const odev = \$\('#o-dev'\);[\s\S]*?\n  \};/)?.[0] || '';
  assert.ok(dev.indexOf("call('POST', `/api/spec/runs/${r.id}/dev`)") > 0 && dev.indexOf('openNewConversation({ cwd: r.input.project, prefill: devPrompt(r, S.meta) })') > dev.indexOf('call('));
});

test('AC4.2 autoDevPrompt 不停下，缺口改 [?] 並以「預設：…｜已自動套用」標示', () => {
  const t = autoOf('withRow');
  assert.ok(t.includes('不要停下等我'));
  assert.deepEqual(missingKeys(t), [], 'VERIFY_KEYS');
  const gap = '，同時寫進ISSUES.md 裡 T-9 那一行的「待確認」區塊（方案寫成句尾括號裡的「A …／B …」選項，有推薦就在括號後接「預設：代號｜理由：一句話」）並把狀態改成 [?]，先做不受影響的切片';
  const i = t.indexOf(gap);
  assert.ok(i > 0, 'B2 的 gap 字串原文');
  assert.equal(t.split('先做不受影響的切片').length - 1, 1, 'gap 原文只出現一次，不重複');
  const after = t.slice(i + gap.length);
  for (const k of ['全自動模式照樣改成 [?]', '句尾寫「預設：代號｜理由：一句話｜已自動套用」', '缺口照推薦方案自動套用', '在原切片繼續做', '人要推翻時照常接「→ 選了什麼」']) assert.ok(after.includes(k), `gap 之後的覆寫句少了「${k}」`);
  assert.ok(t.includes('要人實測的 AC 不停，寫進最終報告'));
});

test('AC4.3 拿掉 autoDevPrompt 關鍵字串會被抓到', () => {
  const f = 'v2/web/js/ui/spec.js', t = autoOf('withRow');
  assert.deepEqual(missingReport([[f, t]], AUTO_KEYS), []);
  for (const k of AUTO_KEYS) assert.deepEqual(missingReport([[f, t.split(k).join('')]], AUTO_KEYS), [`${f} 少了「${k}」`], k);
  for (const a of AUTO_KEYS) for (const b of AUTO_KEYS) if (a !== b) assert.ok(!a.includes(b), `「${b}」是「${a}」的子字串`);
});

test('AC4.5 整份 autoDevPrompt 不含「停下回報」，也不在句尾預寫「→」', () => {
  for (const which of ['withRow', 'noRow']) for (const k of ['停下回報', '→ 自動套用', '→ 改選']) assert.ok(!autoOf(which).includes(k), `${which}：${k}`);
});

test('AC4.6 沒有 ISSUES.md 那一行時只帶自動套用與繼續做', () => {
  const t = autoOf('noRow');
  for (const k of ['全自動模式照樣改成 [?]', '｜已自動套用', '人要推翻時照常接「→ 選了什麼」']) assert.ok(!t.includes(k), k);
  for (const k of ['缺口照推薦方案自動套用', '在原切片繼續做', '缺口和自動套用的建議寫進最終報告']) assert.ok(t.includes(k), k);
});

// 結案規則：AC 都驗完、實測題都符合就改 [x]，缺口題（含已自動套用）照預設定案、不擋結案
const CLOSE_KEYS = ['檢查能不能結案', '改成 [x]', '｜結論：一句話', '缺口題不擋結案', '沒回覆的（含已自動套用的）照預設定案', '照預設定案的缺口不算在要回覆的題數裡', 'Stop hook 會檢查證據鏈'];
// commit 粒度：一個切片兩筆（程式＋測試、證據與報告），短標題＋內文寫為什麼，不照檔案拆（6 份輸出都要有）
const COMMIT_KEYS = ['commit 以切片為單位', '每個切片兩筆', '證據與報告', '「為什麼」寫在內文', '不照檔案拆', '報告和證據的補修不單獨 commit', '同一輪回饋的修正併成一筆',
  // CC-141：證據只留本機時每片一筆、不在 main 上 commit、收尾產 PR 草稿
  'docs/specs 被 .gitignore 忽略的專案證據只留本機', '每片只有程式那一筆', '開工前檢查在 main 上會自動切到 feat/', '_PR.md', 'push 與開 PR 由人執行'];
test('commit 粒度規則在 renderSpec、devPrompt、autoDevPrompt 都要在', () => {
  for (const [f, text] of sixOutputs()) assert.deepEqual(missingKeys(text, COMMIT_KEYS), [], f);
  const dev = loadPrompt('devPrompt')(promptR().withRow);
  assert.ok(!dev.includes('_報告.html 並 commit'), '每個切片的報告更新跟著切片的 commit，不單獨 commit');
});
test('結案規則在 renderSpec、devPrompt、autoDevPrompt 都要在，沒有那一行時不帶', () => {
  const dev = loadPrompt('devPrompt'), auto = loadPrompt('autoDevPrompt'), { withRow, noRow } = promptR();
  const files = [['v2/core/spec/flow/render.js', renderWith('abc1234')], ['devPrompt', dev(withRow)], ['autoDevPrompt', auto(withRow)]];
  assert.deepEqual(missingReport(files, CLOSE_KEYS), []);
  for (const k of CLOSE_KEYS) assert.deepEqual(missingReport([['devPrompt', dev(withRow).split(k).join('')]], CLOSE_KEYS), [`devPrompt 少了「${k}」`], k);
  for (const t of [dev(noRow), auto(noRow)]) assert.ok(!t.includes('檢查能不能結案'));
});

test('AC5.1 autoDevPrompt 規定最終報告內容', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = autoOf(which), i = t.indexOf('最終報告，');
    assert.ok(i > 0, '找不到最終報告的規定');
    const rep = t.slice(i);
    assert.deepEqual(missingKeys(t), [], 'VERIFY_KEYS');
    for (const k of ['每個 AC 一題完整驗證步驟', '「證據：」', '「自動套用的決策」', '「自行修復紀錄」', 'worktree 路徑', '分支', '沒有做重疊檢查']) assert.ok(rep.includes(k), `${which}：${k}`);
  }
});

test('AC5.3 最終報告的空欄位也要寫「無」', () => {
  for (const which of ['withRow', 'noRow']) for (const k of ['自動套用的決策：無', 'worktree：無']) assert.ok(autoOf(which).includes(k), `${which}：${k}`);
});

test('CC-42 最終報告另外寫成左文右圖的視覺化 html', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = autoOf(which);
    for (const k of ['docs/specs/T-9_報告.html', '單一 html 檔', '左邊文字、右邊證據', '相對路徑', '細讀模式', '點圖放大', '只看待判定', '淺色／深色切換', '不連外部資源', '截圖', '用 Read 看圖']) assert.ok(t.includes(k), `${which}：${k}`);
  }
});

// CC-95 ①：報告由工作台指令從切片 JSON 組出，版面細節由 spec-report.test.js 直接測產生器；兩種開發指示同一套
const REPORT_JSON_KEYS = ['docs/specs/T-9_evidence/slices/S<n>.json', 'v2/core/spec/report-cli.js" docs/specs/T-9_報告.html', '不要手寫或手改報告 html', '改 JSON 再跑一次指令',
  '以結束碼 1 結束', '不用截圖核對', 'verdict（pass 符合／fail 不符合／wait 待實測或待人執行／na 不適用）', 'mode（auto 自動測試／manual', '{v:數值或輸出}、{e:畫面元素}、{k:關鍵條件}',
  'decisions（自動套用的決策', 'selfRepairs（自行修復紀錄', 'handoff（交接：files［path、symbols］、publicMembers、notes 下一片注意事項）', 'slices/final.json', '跟著該切片的 commit 一起提交'];
test('CC-95 報告改寫切片 JSON＋跑報告指令，不手寫 html、不派骨架與截圖核對', () => {
  for (const which of ['withRow', 'noRow']) {
    for (const [name, t] of [['devPrompt', devOf(which)], ['autoDevPrompt', autoOf(which)]]) {
      assert.deepEqual(missingKeys(t, REPORT_JSON_KEYS), [], `${name}／${which}`);
      for (const k of ['四個分頁：總覽、驗收條件、實測題對照、附錄；網址 hash', '報告骨架子代理（sonnet', '做報告截圖核對', '自己照 html 規格建', '寫完用自己拿證據的方法截圖']) assert.ok(!t.includes(k), `${name}／${which}：舊的手寫 html 規則「${k}」要拿掉`);
    }
  }
  const t = loadPrompt('autoDevPrompt')(promptR().withRow, { reportCli: 'X:/wb/report-cli.js', usageCli: 'X:/wb/usage-cli.js' });
  assert.ok(t.includes('node "X:/wb/report-cli.js" docs/specs/T-9_報告.html') && t.includes('node "X:/wb/usage-cli.js" --id T-9'), '指令路徑用伺服器給的');
});

test('CC-95 ② 全自動派工改用派工卡：主對話跑卡片指令、子代理先讀卡不整份讀 spec、交接由指令併入', () => {
  const t = loadPrompt('autoDevPrompt')(promptR().withRow, { cardCli: 'X:/wb/card-cli.js' });
  for (const k of ['node "X:/wb/card-cli.js" docs/specs/', '--acs', '主對話不讀卡片', '派工 prompt 只寫派工卡路徑', '子代理先讀派工卡，不整份讀 spec、不 grep 整份 spec', '改檔前照原檔為準', '不 commit', '下一張派工卡由指令自動併入']) assert.ok(t.includes(k), k);
  for (const k of ['spec 的細節由子代理自己讀', '交接只傳短交接']) assert.ok(!t.includes(k), `舊派工規則「${k}」要拿掉`);
  assert.ok(autoOf('noRow').includes('/v2/core/spec/card-cli.js'), '沒有 meta 時給預留路徑');
});

// CC-116：子代理規則由派工卡帶，主對話不轉寫；驗收、一行回報、派下一片同一則
test('CC-116 派工 prompt 不轉寫規則、派工卡帶子代理規則、每片一行回報', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = autoOf(which);
    for (const k of ['不轉寫規則', '派工卡的「子代理規則」段已經寫好', '以派工卡的「子代理規則」為準', '收尾子代理沒有派工卡', '驗收、回報和派下一片放在同一則回覆', '寫一行回報', '派出去後不再另寫摘要']) assert.ok(t.includes(k), `${which}：${k}`);
    for (const k of ['都要寫進給子代理的派工 prompt', '派工 prompt 只寫派工卡路徑、spec 路徑、切片編號、AC 編號和下面這些規則']) assert.ok(!t.includes(k), `${which}：舊規則「${k}」要拿掉`);
  }
  // 卡上的規則和 autoDevPrompt 給子代理的是同一套
  const rules = sliceRules('T-9', 'S2').join('\n'), t = autoOf('withRow');
  for (const k of ['只跑這個切片相關的測試檔', '完整 npm test 整輪只跑一次', 'timeout: 600000', '不用 run_in_background', '不用 until／sleep 輪詢', '不用 python3', '再用 offset／limit 讀需要的段落', '估計到約 10 萬 tokens 時', '最多自己修 3 次', '標「不符合」、附最後一張證據', '子代理不能再開子代理', '預設：代號｜理由：一句話｜已自動套用', '→ 符合（AI 自驗：證據檔相對路徑）', '{v:數值或輸出}、{e:畫面元素}、{k:關鍵條件}', '不要手寫或手改報告 html', 'ISSUES.md 不進 commit', 'docs/specs/T-9_evidence/', '不准 stash、checkout、reset']) {
    assert.ok(rules.includes(k), `卡片規則少了「${k}」`);
  }
  for (const k of ['timeout: 600000', '不用 run_in_background', '最多自己修 3 次', '已自動套用', '不准 stash、checkout、reset']) assert.ok(t.includes(k), `autoDevPrompt 少了「${k}」`);
});

test('CC-95 ⑥ 有 sliceAgent 時派工指定自訂子代理類型，沒有時不寫', () => {
  const t = loadPrompt('autoDevPrompt')(promptR().withRow, { sliceAgent: 'cc-slice' });
  for (const k of ['subagent_type: "cc-slice"', '含收尾子代理', '找不到這個類型時才改用預設類型']) assert.ok(t.includes(k), k);
  assert.ok(!autoOf('withRow').includes('subagent_type'), '沒有 meta 時不指定類型');
  for (const which of ['withRow', 'noRow']) assert.ok(!autoOf(which).includes('拍照子代理'), `${which}：子代理不能再開拍照子代理`);
});

test('CC-97 收尾前派驗收子代理：主對話跑驗收卡指令不讀卡、只寫 verify.json、違反項不自己修而是加待確認題', () => {
  const t = loadPrompt('autoDevPrompt')(promptR().withRow, { verifyCli: 'X:/wb/verify-cli.js' });
  for (const k of ['node "X:/wb/verify-cli.js" docs/specs/T-9_x.md', '主對話不讀卡；派一個驗收子代理', 'model 用 opus', '只寫 verify.json、不改其他檔、不 commit', '主對話不自己修違反項', '每個違反項用 ask-cli 加一題待確認', '這些題沒回覆前不結案']) assert.ok(t.includes(k), k);
  assert.ok(t.indexOf('先做收尾驗收') < t.indexOf('全部切片做完時派一個收尾子代理'), '驗收在收尾子代理之前');
  assert.ok(autoOf('noRow').includes('/v2/core/spec/verify-cli.js'), '沒有 meta 時給預留路徑');
});

// CC-120：T-021 收尾完整測試 2 個失敗被說成「與本單無關」沒人查——開工前存基準線，收尾由程式比對，新增失敗交回修
test('CC-120 全自動開發開工前存完整測試基準線、收尾用比對指令，有新增失敗不寫報告不結案', () => {
  const t = loadPrompt('autoDevPrompt')(promptR().withRow, { baselineCli: 'X:/wb/baseline-cli.js' });
  for (const k of ['派 S1 之前', 'node "X:/wb/baseline-cli.js" T-9 --save', 'node "X:/wb/baseline-cli.js" T-9 --compare', '新增失敗／既有失敗／已修好', '收尾子代理不寫最終報告、不結案', '直到沒有新增失敗', '只有出現在比對的「既有失敗」清單裡', '「與本單無關」', '把這個比對指令原文寫進派工 prompt']) assert.ok(t.includes(k), k);
  assert.ok(t.indexOf('--save') < t.indexOf('每個切片派工前'), '基準線在派第一片之前存');
  assert.ok(t.indexOf('--compare') > t.indexOf('先做收尾驗收'), '比對在收尾');
  assert.ok(autoOf('noRow').includes('/v2/core/spec/baseline-cli.js'), '沒有 meta 時給預留路徑');
});

test('CC-89 主對話不再更新報告、不派拍照子代理、不替子代理 commit', () => {
  for (const which of ['withRow', 'noRow']) for (const k of ['主對話只派工、驗收、更新報告', '主對話每個切片派一個拍照子代理', '開發子代理改完不 commit', '由主對話把該切片的程式']) assert.ok(!autoOf(which).includes(k), `${which}：舊分工「${k}」要拿掉`);
});

test('AC10.2 全自動模式修 3 次仍不符合時標不符合並繼續', () => {
  for (const which of ['withRow', 'noRow']) for (const k of ['標「不符合」、附最後一張證據', '繼續做其他切片', '寫進回顧文件和最終報告']) assert.ok(autoOf(which).includes(k), `${which}：${k}`);
});

// ── T-006 S6：規劃提示詞的全局觀與歷史 ──
const scanRun = () => ({ input: { ticketId: 'T-1', raw: 'x', source: {} }, notes: [], steps: { classify: { out: { sizeGuess: 'M', restate: 'r', requirements: [] } }, scan: {} }, decisions: [] });

test('AC8.1 scanPrompt 要求讀架構文件並依路徑查歷史', () => {
  const p = scanPrompt(scanRun(), { gitLog: 'abc x', head: 'abc1234' }, {});
  assert.ok(p.startsWith('［步驟 2／'));
  const todo = p.slice(p.indexOf('要做的事：'));
  // T-007 GAP-21（已自動套用）：步驟 2 只有 Read／Glob／Grep，第 2 點改成「commit 由程式查」，不再要 AI 自己跑 git log
  for (const k of ['先讀 CLAUDE.md', 'docs/AI/INDEX.md（有的話）', 'commit 由程式查', 'paths']) assert.ok(todo.includes(k), k);
  // T-015：why 的出處規則在詳細掃描的第 2 次呼叫
  const hw = howWhyPrompt({ ...scanRun(), steps: { classify: { out: { requirements: [] } }, scan: { out: {} } } }, '（歷史）', {});
  for (const k of ['source 寫出處', 'file:line', '不靠記憶或常識推想', 'whyUnknown']) assert.ok(hw.includes(k), k);
  assert.ok(!todo.includes('git log -n 20 -- <path>'), '不再要 AI 自己跑 git log');
});

test('AC8.2 planPrompt 與 adjustPlanPrompt 帶全局觀與歷史規則', () => {
  const run = { ...scanRun(), steps: { classify: { out: {} }, scan: { out: { size: 'M', clarity: '清楚', costOfError: '貴' } }, plan: {} } };
  const plan = planPrompt(run, {});
  const adj = adjustPlanPrompt({ ...run, adjusting: { n: 1, text: '改一下', base: { steps: { spec: { out: {} } } } } }, {});
  assert.ok(plan.startsWith('［步驟 4／草案］'));
  assert.ok(adj.startsWith('［步驟 4／依調整修訂］'));
  for (const [n, p] of [['plan', plan], ['adjust', adj]]) for (const k of ['寫基準線前先對影響路徑跑 git log', '對照整體架構文件']) assert.ok(p.includes(k), `${n}：${k}`);
});

test('AC8.3 非 git 專案跳過歷史檢查且流程照跑', () => {
  const p = scanPrompt(scanRun(), { gitLog: '', head: '' }, {});
  assert.ok(p.includes('非 git 專案就跳過，照實寫在 recentChanges'));
});

// ── T-009 S2：兩種開發指示都要求出報告 ──
const HTML_KEYS = ['單一 html 檔', '左邊文字、右邊證據', '只看待判定', '不連外部資源', '用 Read 看圖', 'data-verdict', 'data-q'];
const devOf = (which) => loadPrompt('devPrompt')(promptR()[which]);
const reportSentences = (t) => t.split('。').filter((s) => s.includes('_報告.html'));

test('AC1.1 devPrompt 要求每個切片更新 _報告.html 並沿用 html 規格', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = devOf(which), i = t.indexOf('每個切片做完');
    const j = t.indexOf('docs/specs/T-9_報告.html', i);
    assert.ok(i >= 0 && j > i, `${which}：「每個切片做完」後要更新 docs/specs/T-9_報告.html`);
    assert.ok(t.slice(i, t.indexOf('。', j)).includes('跟著該切片的 commit 一起提交'), `${which}：要 commit`);
    for (const k of HTML_KEYS) assert.ok(t.includes(k), `${which}：${k}`);
    assert.ok(t.includes('沒寫的欄位顯示「無」'), `${which}：全自動專屬欄位寫「無」`);
  }
});

test('AC1.2 devPrompt 加報告後一般模式的停下語意不變', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = devOf(which);
    assert.ok(t.includes('3 次還不符合就停下回報，附最後一張證據和每次修復的紀錄'), which);
    assert.ok(t.includes('要不要補宣告'), which);
    for (const k of ['不要停下等我', '繼續做其他切片']) assert.ok(!t.includes(k), `${which}：不該有「${k}」`);
  }
});

test('AC1.3 autoDevPrompt 規定中途停下前也要寫報告', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = autoOf(which), i = t.indexOf('中途要停');
    assert.ok(i >= 0, `${which}：少了「中途要停」`);
    const s = t.slice(i, t.indexOf('。', i));
    for (const k of ['最終報告', 'docs/specs/T-9_報告.html', '並 commit']) assert.ok(s.includes(k), `${which}：中途要停那句少了「${k}」`);
    // 沒有 ISSUES.md 那一行時本來就不帶 [?] 相關的三個關鍵字（AC4.6），AUTO_KEYS 全數只在有那一行時檢查
    if (which === 'withRow') assert.deepEqual(missingKeys(t, AUTO_KEYS), [], `${which}：AUTO_KEYS`);
    else assert.deepEqual(missingKeys(t, AUTO_KEYS.filter((k) => !['全自動模式照樣改成 [?]', '句尾寫「預設：代號｜理由：一句話｜已自動套用」', '人要推翻時照常接「→ 選了什麼」'].includes(k))), [], `${which}：AUTO_KEYS`);
    assert.ok(!t.includes('停下回報'), `${which}：不該有「停下回報」`);
  }
});

test('AC2.2 報告要求不叫人去 CLAUDE.md 設定、證據規則原樣', () => {
  for (const which of ['withRow', 'noRow']) {
    for (const [name, t] of [['devPrompt', devOf(which)], ['autoDevPrompt', autoOf(which)]]) {
      const ss = reportSentences(t);
      assert.ok(ss.length >= 1, `${name}／${which}：找不到報告句`);
      for (const s of ss) assert.ok(!s.includes('CLAUDE.md'), `${name}／${which}：報告句不該提 CLAUDE.md：${s.slice(0, 40)}`);
      assert.ok(t.includes('拿證據、壓縮和清理空間的方法照專案 CLAUDE.md 的宣告'), `${name}／${which}：證據句原樣`);
      assert.deepEqual(missingKeys(t, EVIDENCE_KEYS), [], `${name}／${which}：EVIDENCE_KEYS`);
    }
  }
});

test('AC1.16 結果面板與插件說明寫明兩種模式都出報告', () => {
  const src = fs.readFileSync(path.join(REPO, 'v2/web/js/ui/spec.js'), 'utf8').replace(/\r\n/g, '\n');
  const panel = src.match(/function resultPanel\(r\) \{[\s\S]*?\n\}\n/)?.[0] || '';
  const hint = panel.match(/<p class="hint">「開新對話照 spec 開發」[\s\S]*?<\/p>/)?.[0] || '';
  assert.ok(hint, '找不到結果面板的說明文字');
  const desc = JSON.parse(fs.readFileSync(path.join(REPO, 'features/spec/plugin.json'), 'utf8')).desc;
  for (const [name, t] of [['resultPanel hint', hint], ['spec plugin.json desc', desc]]) {
    for (const k of ['_報告.html', '每個切片', '停下前', '接續與待辦']) assert.ok(t.includes(k), `${name} 少了「${k}」`);
  }
  // B4：按鈕列不動（AC4.1 也鎖著）
  assert.match(panel, /<div class="row acts-row"><button id="o-file">開啟檔案<\/button><button id="o-folder">在資料夾中顯示<\/button><button id="o-copy">複製 Markdown<\/button><button id="o-prompt">複製開發指示<\/button><button id="o-auto-dev">全自動開發 →<\/button><button id="o-dev"\$\{bad \? '' : ' class="primary"'\}>開新對話照 spec 開發 →<\/button><\/div>/);
});

// ── T-010 S9：開工前檢查分「來源輸入」和「被改目標」、開 worktree 前估成本（R6、D17、D22、D28）──
// render.js、devPrompt、autoDevPrompt 各寫一份，靠這兩句保持同一套
const OVERLAP_RULE = '只有影響地圖「碰到的地方」路徑底下的未 commit／未追蹤檔才算重疊；其他未追蹤檔（例如要匯入的來源素材）只列出來、不擋';
const WT_COST = '開 worktree 前先跑 git status --porcelain --ignored，估要複製的未追蹤或被忽略資料夾（例如 Unity 的 Library）和要不要開第二個 Editor';

test('AC6.1 開工前檢查分來源輸入與被改目標', () => {
  const sec = preflightOf(renderWith('abc1234'));
  for (const l of ['git log abc1234..HEAD -- src/a.ts src/b.ts', 'git status --porcelain', 'git worktree list', 'git -C <worktree> status --porcelain', 'git log abc1234..<該分支> --name-only -- src/a.ts src/b.ts']) assert.ok(sec.split('\n').includes(l), `原有指令：${l}`);
  assert.ok(sec.split('\n').includes('git status --porcelain -- src/a.ts src/b.ts'), '多一行 git status --porcelain -- <影響路徑>');
  assert.ok(sec.includes(OVERLAP_RULE), '重疊判定句');
  assert.ok(sec.includes(WT_COST), 'worktree 估成本句');
});

test('AC6.2 一般模式回報重疊時附 worktree 成本', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = loadPrompt('devPrompt')(promptR()[which]);
    for (const k of [OVERLAP_RULE, WT_COST, '停下回報時附上估的 worktree 成本', '等、改到 worktree、先做不重疊的切片', '由我決定']) assert.ok(t.includes(k), `${which}：${k}`);
  }
});

test('AC6.3 全自動需要複製未追蹤資料夾時不開 worktree', () => {
  for (const which of ['withRow', 'noRow']) {
    const t = autoOf(which);
    for (const k of [OVERLAP_RULE, WT_COST, '需要複製未追蹤或被忽略的資料夾才能在 worktree 開工時，不開 worktree，改在主工作目錄先做不重疊的切片', '做完不重疊的切片後再跑一次開工前檢查；還重疊的切片不做，列進最終報告', '有重疊時列出重疊的檔案、估的成本和沒做的切片']) assert.ok(t.includes(k), `${which}：${k}`);
    assert.ok(!t.includes('停下回報'), `${which}：整份不含「停下回報」`);
  }
  assert.deepEqual(missingKeys(autoOf('withRow'), AUTO_KEYS), [], 'AUTO_KEYS 都還在（照 AC4.3 用有 ISSUES.md 那一行的版本）');
});

// ── T-010 S10：開發完畢提示移除暫時檔（R7、D18）──
const TEMP_NOTE = '最後一個切片做完時，列出開發過程留下的暫時檔（臨時腳本、暫存資料、未 commit 的實驗檔），提示使用者移除，不要自己刪；AC 測試和 _evidence 保留';

test('AC7.1 開發完畢提示移除暫時檔', () => {
  const { withRow } = promptR();
  const outs = [['render', renderWith('abc1234')], ['devPrompt', loadPrompt('devPrompt')(withRow)], ['autoDevPrompt', loadPrompt('autoDevPrompt')(withRow)]];
  for (const [f, t] of outs) assert.ok(t.includes(TEMP_NOTE), `${f} 少了暫時檔提示`);
  assert.ok(outs[2][1].includes('6. 「暫時檔清單」'), 'autoDevPrompt 的最終報告多第 6 項');
  assert.ok(outs[2][1].includes('沒有就寫「暫時檔：無」'));
});

test('AC7.2 非 git 與沒有 ISSUES.md 時暫時檔提示照樣出現', () => {
  const { noRow } = promptR();
  for (const [f, t] of [['render（非 git）', renderWith('')], ['devPrompt（沒有那一行）', loadPrompt('devPrompt')(noRow)], ['autoDevPrompt（沒有那一行）', loadPrompt('autoDevPrompt')(noRow)]]) {
    assert.ok(t.includes(TEMP_NOTE), `${f} 少了暫時檔提示`);
    for (const bad of ['刪除 AC 測試', '刪除 _evidence', '刪掉 AC 測試', '刪掉 _evidence']) assert.ok(!t.includes(bad), `${f} 不能要 AI 自己刪：${bad}`);
  }
});

// ── CC-51：證據資料夾不列進相關筆記，截圖先存進證據資料夾再用 Read 核對 ──
test('CC-51 開發指示改成截圖存進證據資料夾再看，不再說會出現在相關筆記', () => {
  const { withRow, noRow } = promptR();
  const outs = [['render', renderWith('abc1234')], ['devPrompt', loadPrompt('devPrompt')(withRow)], ['autoDevPrompt', loadPrompt('autoDevPrompt')(noRow)]];
  for (const [f, t] of outs) {
    assert.ok(t.includes('再用 Read 看圖核對；證據資料夾不會列進資訊欄的相關筆記，報告 html 會自動列出'), `${f} 有新句子`);
    assert.ok(!t.includes('才會出現在資訊欄的相關筆記'), `${f} 拿掉舊句子`);
  }
});

// ── T-029 S10：autoDevPrompt 改照派工卡的工具、devPrompt 只多一句 preflight-cli ──
test('AC11.1 autoDevPrompt 改照卡上工具並保留鎖字串', () => {
  const auto = loadPrompt('autoDevPrompt'), { withRow, noRow } = promptR();
  const meta = { preflightCli: 'C:/wb/v2/core/spec/preflight-cli.js', cardCli: 'C:/wb/v2/core/spec/card-cli.js', reportCli: 'C:/wb/v2/core/spec/report-cli.js', sliceAgent: 'cc-slice' };
  for (const r of [withRow, noRow]) {
    const t = auto(r, meta);
    assert.ok(t.startsWith('請照 docs/specs/T-9_x.md 全自動開發 T-9：'), '開頭照舊');
    for (const k of ['照派工卡的工具', 'node "C:/wb/v2/core/spec/preflight-cli.js"', '結束碼 0', '結束碼 2', '其他結束碼', '不准 stash、checkout、reset', '影響地圖的全部路徑', '只算影響地圖路徑底下',
      '路徑底下的未 commit／未追蹤檔才算重疊', '連 spec 都讀不到時不能當成通過', 'handoff.files', '自己跑一次指令拿圖和量測報告', '開發子代理自己照專案的截圖方式一次拍完',
      'subagent_type: "cc-slice"', 'node "C:/wb/v2/core/spec/card-cli.js"']) assert.ok(t.includes(k), `少了「${k}」`);
    assert.deepEqual(missingKeys(t, PREFLIGHT_KEYS), []);
    for (const k of PF_FAIL) assert.ok(t.includes(k), `少了「${k}」`);
    assert.ok(!t.includes('停下回報'), '不得出現「停下回報」');
  }
  assert.deepEqual(missingKeys(auto(withRow, meta), AUTO_KEYS), []);
  assert.ok(auto(withRow, meta).includes('commit-cli') && auto(withRow, meta).includes('evidence-cli') && auto(withRow, meta).includes('ask-cli'));
});

test('AC11.2 autoDevPrompt 無 meta 時用預留路徑且不引用外部', () => {
  const t = loadPrompt('autoDevPrompt')(promptR().withRow);
  assert.ok(t.includes('/v2/core/spec/preflight-cli.js'), '預留路徑');
  assert.ok(t.includes('照派工卡的工具'));
  const d = loadPrompt('devPrompt')(promptR().withRow);
  assert.ok(d.includes('/v2/core/spec/preflight-cli.js'));
});

test('AC11.3 devPrompt 只多一句 preflight-cli', () => {
  const [fixWith, fixNo] = fs.readFileSync(path.join(REPO, 'v2/test/fixtures/devprompt-73f8f0b.txt'), 'utf8').split('\n=====\n');
  const dev = loadPrompt('devPrompt'), { withRow, noRow } = promptR();
  const sentence = /也可以跑[^。]*preflight-cli[^。]*。/;
  for (const [out, fix] of [[dev(withRow), fixWith], [dev(noRow), fixNo]]) {
    assert.equal(out.split('preflight-cli').length - 1, 1, '恰好一句含 preflight-cli');
    assert.ok(sentence.test(out));
    assert.equal(out.replace(sentence, ''), fix, '拿掉那一句後與基準 73f8f0b 逐字相同');
  }
});

// ── T-030 S8：autoDevPrompt 的 self 句前插 Unity 分支、ev 句結尾補一句（基準 aa35023 的原句逐字保留） ──
function baseAutoSentences() {
  const src = execFileSync('git', ['show', 'aa35023:v2/web/js/ui/spec.js'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 26 });
  const body = src.slice(src.indexOf('function autoDevPrompt('));
  const ev = body.match(/const ev = `([^`]*)`;/)[1].split('${id}').join('T-9');
  const self = body.match(/const self = '([^']*)';/)[1];
  return { ev, self };
}
const UNITY_EV = 'Unity 專案的畫面類不照上句，改照拍照句用工作台執行器';

test('AC12.1 self 句插入 Unity 分支、ev 句只補一句，原句逐字保留', { skip: noCommit('aa35023') }, () => {
  const t = loadPrompt('autoDevPrompt')(promptR().withRow, { shotUnityCli: '/t/shot-unity-cli.js' });
  const { ev, self } = baseAutoSentences();
  const selfAt = t.indexOf(self), branchAt = t.indexOf('ProjectSettings/ProjectVersion.txt');
  assert.ok(selfAt >= 0, 'self 原句完整出現');
  assert.ok(branchAt >= 0 && branchAt < selfAt, 'Unity 分支在原 self 句之前');
  const branch = t.slice(branchAt, selfAt);
  for (const k of ['node "/t/shot-unity-cli.js"', '失敗就退回自己拍', '記成缺口', '以下原句只適用非 Unity 專案']) assert.ok(branch.includes(k), `分支少了「${k}」`);
  assert.ok(t.includes(ev + UNITY_EV), 'ev 句結尾有補的那一句');
  assert.equal(t.split(UNITY_EV).length - 1, 1, '補的那句只出現一次');
  const stripped = t.replace(UNITY_EV + '。', '');
  const evAt = stripped.indexOf(ev);
  assert.ok(evAt >= 0, '刪掉那一句後 ev 與基準逐字相同');
  assert.ok(stripped.indexOf(self) > evAt + ev.length, 'ev 之後才是 self');
  assert.ok(t.includes(ev + UNITY_EV + '。'), '補句以句號結尾');
});

test('AC12.2 沒有 meta 時用預留路徑、鎖字串不受影響、devPrompt 不加 Unity 分支', () => {
  const auto = loadPrompt('autoDevPrompt'), dev = loadPrompt('devPrompt'), { withRow, noRow } = promptR();
  for (const [r, meta] of [[withRow, undefined], [withRow, {}], [noRow, undefined]]) {
    const t = auto(r, meta);
    assert.ok(t.includes('node "<工作台安裝目錄>/v2/core/spec/shot-unity-cli.js"'), '預留路徑');
    assert.ok(!t.includes('拍照子代理') && !t.includes('停下回報'));
    assert.ok(t.includes('ProjectSettings/ProjectVersion.txt') && t.includes(UNITY_EV));
  }
  assert.deepEqual(missingKeys(auto(withRow), AUTO_KEYS), []);
  for (const r of [withRow, noRow]) {
    const d = dev(r, { shotUnityCli: '/t/shot-unity-cli.js' });
    assert.ok(!d.includes('shot-unity-cli') && !d.includes('Unity 專案的畫面類'));
  }
});

// ── T-039 S10：子代理 description 命名約定（R3、AC3.8）──
const NAMING_KEYS = ['所有子代理的 description 以 S<n> 開頭', 'S4a、S4b 歸 S4', '以「收尾」或「驗收」開頭'];
test('AC3.8 autoDevPrompt 與派工卡含 description 命名約定', () => {
  const auto = autoOf('withRow'), rules = sliceRules('T-9', 'S2').join('\n');
  assert.deepEqual(missingKeys(auto, NAMING_KEYS), [], 'autoDevPrompt');
  assert.deepEqual(missingKeys(rules, NAMING_KEYS), [], 'sliceRules');
  // 失敗檢查點：只改其中一處會被抓到
  for (const k of NAMING_KEYS) {
    assert.deepEqual(missingKeys(auto.split(k).join(''), NAMING_KEYS), [k]);
    assert.deepEqual(missingKeys(rules.split(k).join(''), NAMING_KEYS), [k]);
  }
  // 邊界：原有關鍵字保留、NAMING_KEYS 互不為子字串
  assert.deepEqual(missingKeys(auto, AUTO_KEYS), []);
  assert.deepEqual(missingKeys(auto, TDD_KEYS), []);
  for (const a of NAMING_KEYS) for (const b of NAMING_KEYS) if (a !== b) assert.ok(!a.includes(b), `「${b}」是「${a}」的子字串`);
  // 第一句仍被 devmark 認得
  assert.match(auto, /^請照 \S+ 全自動開發 \S+?：/);
});

// ── T-039 S16：守護型測試同片規則（R6、AC6.4）──
// 獨立一組，不加進 TDD_KEYS，也不進 devPrompt（devprompt-73f8f0b fixture 逐字比對）
const GUARD_KEYS = ['守護型測試', '和它守的實作放在同一片', '--guard <理由>'];
test('AC6.4 GUARD_KEYS 同片規則出現在 render、autoDevPrompt、sliceRules', () => {
  const render = renderWith(), auto = autoOf('withRow'), rules = sliceRules('T-9', 'S2').join('\n');
  const outs = { renderSpec: render, autoDevPrompt: auto, sliceRules: rules };
  for (const [n, t] of Object.entries(outs)) {
    assert.deepEqual(missingKeys(t, GUARD_KEYS), [], n);
    // 失敗檢查點：任一句拿掉都會被抓到
    for (const k of GUARD_KEYS) assert.deepEqual(missingKeys(t.split(k).join(''), GUARD_KEYS), [k], `${n} 拿掉「${k}」`);
  }
  // SLICE 規則（planPrompt 帶）含同片規則
  const plan = planPrompt({ input: { ticketId: 'T-1', raw: 'x', source: {} }, notes: [], steps: { classify: { out: {} }, scan: { out: { size: 'M', clarity: '清楚', costOfError: '貴' } }, plan: {} }, decisions: [] }, {});
  assert.ok(plan.includes('和它守的實作放在同一片'), 'SLICE 規則');
  assert.ok(render.includes('同一行為的測試、守護型測試和它守的實作放在同一片'));
  // 邊界：互不為子字串；TDD_KEYS 原封不動
  for (const a of GUARD_KEYS) for (const b of GUARD_KEYS) if (a !== b) assert.ok(!a.includes(b), `「${b}」是「${a}」的子字串`);
  assert.deepEqual(TDD_KEYS, ['先寫會失敗的測試', '紅燈', '綠燈', '紅燈的測試輸出存進證據']);
  // 失敗檢查點：devPrompt 不得帶 GUARD_KEYS（AC11.3 fixture 逐字）
  for (const r of [promptR().withRow, promptR().noRow]) {
    const d = loadPrompt('devPrompt')(r);
    for (const k of GUARD_KEYS) assert.ok(!d.includes(k), `devPrompt 不該含「${k}」`);
  }
});

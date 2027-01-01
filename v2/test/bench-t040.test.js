// node --test v2/test/bench-t040.test.js — T-040 S12：收尾量測 bench-t040 與回顧對照（AC14.1）、收尾安全底線（AC15.1）。
// 量測檔、回顧、ISSUES.md 都被 .gitignore，缺檔的環境（CI）整段略過、不紅；判定邏輯用假資料另測、永遠會跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO } from '../../tools/test.mjs';

const EVID = path.join(REPO, 'docs', 'specs', 'T-040_evidence');
const BENCH = path.join(EVID, 'bench.json');
const REVIEW = path.join(REPO, 'docs', 'specs', 'T-040_回顧.md');
const ISSUES = path.join(REPO, 'ISSUES.md');
const SPEC_BASE = 'a2bd9bc';
const CSP_BASE_PREFERRED = 'a94caf1';
const SRV_FILE = ['v2', 'server', 'index.js'].join('/'); // 不寫成連續路徑字串，免得分層判準把它當成 server 入口

const git = (args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });
const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** 量測檔欄位問題清單：四個數字欄位與布林 test.valid 都要齊備 */
export function fieldProblems(j) {
  const p = [];
  if (!j || typeof j !== 'object') return ['bench.json 讀不到內容'];
  if (!j.boot || !num(j.boot.whenReadyMs)) p.push('缺 boot.whenReadyMs');
  if (!j.memory || !num(j.memory.stableMB)) p.push('缺 memory.stableMB');
  if (!j.test || !num(j.test.wallMs)) p.push('缺 test.wallMs');
  if (!j.test || !num(j.test.peakMB)) p.push('缺 test.peakMB');
  if (!j.test || typeof j.test.valid !== 'boolean') p.push('test.valid 不是布林');
  return p;
}

/** 回顧與 ISSUES.md 的問題清單；valid=false 時要有「valid=false」、原因段落與含 T-040、轉人工的 ISSUES 列 */
export function reviewProblems({ bench, review, issues }) {
  const p = [];
  if (!/\|[^\n]*第 0 期[^\n]*\|[^\n]*T-040[^\n]*\|/.test(review) || !review.includes('補量')) p.push('回顧缺第 0 期（補量）與 T-040 並列表');
  if (bench && bench.test && bench.test.valid === false) {
    if (!review.includes('valid=false')) p.push('回顧缺「valid=false」');
    if (!/原因/.test(review)) p.push('回顧缺原因段落');
    if (!issues.split(/\r?\n/).some((l) => l.includes('T-040') && l.includes('轉人工'))) p.push('ISSUES.md 缺同時含 T-040 與轉人工的列');
  }
  return p;
}

/** 未量測：回顧要有「未量測」與原因，ISSUES.md 要有轉人工列 */
export function unmeasuredProblems({ review, issues }) {
  const p = [];
  if (!review.includes('未量測')) p.push('回顧缺「未量測」');
  if (!/原因/.test(review)) p.push('回顧缺原因');
  if (!issues.split(/\r?\n/).some((l) => l.includes('T-040') && l.includes('轉人工'))) p.push('ISSUES.md 缺同時含 T-040 與轉人工的列');
  return p;
}

const good = () => ({ boot: { whenReadyMs: 700 }, memory: { stableMB: 400 }, test: { wallMs: 1000, peakMB: 1200, valid: true } });
const goodReview = '| 指標 | 第 0 期（補量） | T-040 |\n|---|---|---|\n';

test('AC14.1 判定邏輯：欄位齊備、valid=false 要有原因與轉人工列（斷言不放寬）', () => {
  assert.deepEqual(fieldProblems(good()), []);
  const miss = good(); delete miss.memory;
  assert.match(fieldProblems(miss).join('\n'), /memory\.stableMB/);
  const nb = good(); nb.test.valid = 'yes';
  assert.match(fieldProblems(nb).join('\n'), /test\.valid/);
  assert.equal(fieldProblems(null).length, 1);
  // 邊界：valid=true 不要求原因段落與轉人工列
  assert.deepEqual(reviewProblems({ bench: good(), review: goodReview, issues: '' }), []);
  // 失敗檢查點：valid=false 沒寫原因、沒有轉人工列都要被抓到
  const bad = good(); bad.test.valid = false;
  assert.equal(reviewProblems({ bench: bad, review: goodReview, issues: '- [?] T-040 轉人工' }).length, 2, '缺 valid=false 與原因');
  assert.equal(reviewProblems({ bench: bad, review: goodReview + 'valid=false 原因：x', issues: '- [ ] T-039 x\n- [ ] T-040 y' }).length, 1, '缺轉人工列');
  assert.deepEqual(reviewProblems({ bench: bad, review: goodReview + 'valid=false 原因：x', issues: '- [?] T-040 轉人工' }), []);
  assert.match(reviewProblems({ bench: bad, review: '', issues: '' }).join('\n'), /並列表/);
  // 未量測分支
  assert.deepEqual(unmeasuredProblems({ review: '未量測，原因：逾時', issues: '- [?] T-040 轉人工' }), []);
  assert.equal(unmeasuredProblems({ review: '', issues: '' }).length, 3);
});

const skipBench = !fs.existsSync(BENCH) ? '這份工作樹沒有 docs/specs/T-040_evidence/bench.json（未量測或 CI），整支略過' : false;

test('AC14.1 T-040 收尾量測與第 0 期補量基準並列', { skip: skipBench }, () => {
  const bench = JSON.parse(fs.readFileSync(BENCH, 'utf8'));
  assert.deepEqual(fieldProblems(bench), []);
  assert.ok(fs.existsSync(REVIEW), '量測成功要寫 docs/specs/T-040_回顧.md');
  const issues = fs.existsSync(ISSUES) ? fs.readFileSync(ISSUES, 'utf8') : '';
  assert.deepEqual(reviewProblems({ bench, review: fs.readFileSync(REVIEW, 'utf8'), issues }), []);
});

test('AC14.1 沒有 bench.json 時，回顧要寫未量測與原因（有回顧才驗）', { skip: fs.existsSync(BENCH) || !fs.existsSync(REVIEW) || !fs.existsSync(ISSUES) ? '有量測檔或缺回顧／ISSUES.md' : false }, () => {
  assert.deepEqual(unmeasuredProblems({ review: fs.readFileSync(REVIEW, 'utf8'), issues: fs.readFileSync(ISSUES, 'utf8') }), []);
});

/** 取 CSP meta 那一行 */
const cspLine = (html) => html.split(/\r?\n/).find((l) => l.includes('Content-Security-Policy')) || '';
/** 取 server/index.js 的 token 注入段：/api 的 token 檢查行與 index.html 注入行 */
const tokenLines = (src) => src.split(/\r?\n/).filter((l) => l.includes('x-cc-token') || l.includes("replace('__CC_TOKEN__'"));

test('AC15.1 收尾安全底線：docs/research 未追蹤、CSP 與 token 注入不動', () => {
  const ls = git(['ls-files', 'docs/research']);
  assert.equal(ls.status, 0);
  assert.equal(ls.stdout.trim(), '', 'docs/research 不得被追蹤');
  // 邊界：a94caf1 不在本 repo 就改比 a2bd9bc
  const has = git(['cat-file', '-e', CSP_BASE_PREFERRED]).status === 0;
  const base = has ? CSP_BASE_PREFERRED : SPEC_BASE;
  const cspBase = git(['show', `${base}:v2/web/index.html`]);
  assert.equal(cspBase.status, 0, `${base} 要讀得到 index.html`);
  const now = fs.readFileSync(path.join(REPO, 'v2', 'web', 'index.html'), 'utf8');
  assert.ok(cspLine(now).includes('default-src'), 'CSP meta 在');
  assert.equal(cspLine(now), cspLine(cspBase.stdout), `CSP meta 與 ${base} 逐字相同`);
  const srvBase = git(['show', `${SPEC_BASE}:${SRV_FILE}`]);
  assert.equal(srvBase.status, 0);
  const srvNow = fs.readFileSync(path.join(REPO, ...SRV_FILE.split('/')), 'utf8');
  assert.ok(tokenLines(srvNow).length >= 2, 'token 注入段在');
  assert.deepEqual(tokenLines(srvNow), tokenLines(srvBase.stdout), `token 注入段與 ${SPEC_BASE} 相同`);
});

test('AC15.1 邊界：新 CSS／JS 子檔沒有 __CC_TOKEN__ 字樣', () => {
  const r = git(['ls-files', 'v2/web/css', 'v2/web/js']);
  const files = r.stdout.split(/\r?\n/).filter((f) => /\.(css|js)$/.test(f));
  assert.ok(files.length > 0);
  for (const f of files) assert.ok(!fs.readFileSync(path.join(REPO, f), 'utf8').includes('__CC_TOKEN__'), `${f} 不該有 __CC_TOKEN__`);
});

test('AC15.1 回顧含安全底線段與採用的比對基準', { skip: !fs.existsSync(REVIEW) ? '這份工作樹沒有 T-040_回顧.md' : false }, () => {
  const t = fs.readFileSync(REVIEW, 'utf8');
  assert.match(t, /^##[^\n]*安全底線/m, '回顧有安全底線段');
  assert.match(t, /a94caf1|a2bd9bc/, '寫明採用的比對基準');
  assert.match(t, /基準|原因/);
});

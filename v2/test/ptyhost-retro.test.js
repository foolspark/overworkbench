// T-035 S15（R21）：期末基準重量對照第 0 期的回顧文字與待確認。純函式，不跑 npm test、不起 Electron、不碰外部世界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findPhase0Baseline, renderRetro } from '../../tools/bench-lib.mjs';

const baseline = {
  schema: 'bench/1',
  boot: { whenReadyMs: 724, listenMs: 839.3, convlistMs: 1186.1 },
  memory: { na: false, stableMB: 402.2, peakMB: 765.6 },
  test: { wallMs: 400514, peakMB: 1358.1, valid: false },
};
const report = {
  schema: 'bench/1',
  boot: { whenReadyMs: 600, listenMs: 700, convlistMs: 900 },
  memory: { na: false, stableMB: 410.5, peakMB: 640 },
  test: { wallMs: 380000, peakMB: 1400, valid: true },
  hostStableMB: 250.1, hostPeakMB: 255,
  totalStableMB: 660.6,
  inputLatency: { inproc: { medianMs: 0.2, p95Ms: 8.9 }, host: { medianMs: 0.3, p95Ms: 9 } },
  restartSurvival: { runs: 5, survived: 5, idSame: true, pidSame: true, replaySame: true },
};

test('AC21.1 期末基準重量與回顧同定義／含主機對照', () => {
  const r = renderRetro({ report, baseline });
  assert.match(r.text, /同定義/);
  assert.match(r.text, /含主機/);
  assert.doesNotMatch(r.text, /基準缺失/);
  // 同定義：memory.stableMB 對第 0 期逐項對照；含主機：totalStableMB 對第 0 期同定義 stableMB
  assert.match(r.text, /memory\.stableMB.*402\.2.*410\.5.*8\.3/);
  assert.match(r.text, /totalStableMB.*402\.2.*660\.6.*258\.4/);
  assert.match(r.text, /valid=false/, '註明第 0 期 npm test 的 valid=false');
  assert.match(r.text, /test\.wallMs.*baseline-invalid/);
  assert.ok(r.issues.some((l) => /D18/.test(l) && /綁定監看/.test(l)), '待確認含 D18 限制');
  assert.ok(r.issues.some((l) => /10 分鐘/.test(l) && /被略過|沒被挑中/.test(l)), '待確認含被略過主機 10 分鐘後被殺');
  assert.ok(!r.issues.some((l) => /基準缺失/.test(l)), '有基準時不加基準缺失');
  // 找得到基準檔：.git 優先，再找 docs/specs/T-034_evidence
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-retro-'));
  try {
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'docs', 'specs', 'T-034_evidence'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'specs', 'T-034_evidence', 'S4_bench.json'), JSON.stringify(baseline));
    assert.equal(findPhase0Baseline(root), path.join(root, 'docs', 'specs', 'T-034_evidence', 'S4_bench.json'));
    fs.writeFileSync(path.join(root, '.git', 'T-034-bench-baseline.json'), JSON.stringify(baseline));
    assert.equal(findPhase0Baseline(root), path.join(root, '.git', 'T-034-bench-baseline.json'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC21.2 第 0 期基準缺失時不造假數字並列待確認', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-retro-'));
  try {
    fs.mkdirSync(path.join(root, '.git'));
    assert.equal(findPhase0Baseline(root), null, '兩處都沒有基準檔');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const r = renderRetro({ report, baseline: null });
  assert.match(r.text, /第 0 期基準缺失/);
  assert.match(r.text, /660\.6/, '列含主機的絕對值');
  assert.doesNotMatch(r.text, /402\.2|1186\.1|400514|724|delta|差值/, '沒有任何第 0 期數字或差值');
  assert.ok(r.issues.some((l) => /基準缺失，期末對照無效/.test(l)), '待確認有基準缺失');
  assert.ok(r.issues.some((l) => /D18/.test(l)), '仍含 D18 限制');
  assert.ok(r.issues.some((l) => /10 分鐘/.test(l)), '仍含 10 分鐘後被殺');
  // totalStableMB 缺值時不編數字
  const r2 = renderRetro({ report: { ...report, totalStableMB: null }, baseline: null });
  assert.match(r2.text, /totalStableMB: n\/a/);
});

// T-036 S12 AC12.2：指到不存在的基準檔時走基準缺失分支、結束碼 0（CLI）。
test('AC12.2 基準檔不存在時 bench-retro 走基準缺失分支且結束碼 0', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-nobase-'));
  try {
    const f = path.join(dir, 'bench.json');
    fs.writeFileSync(f, JSON.stringify(report));
    const r = spawnSync(process.execPath, ['tools/bench-retro.mjs', f, '--baseline=' + path.join(dir, 'missing.json')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /基準缺失/);
    assert.doesNotMatch(r.stdout, /delta/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// T-037 S14 AC15.4：bench-retro 的達標判定、--before 優先、第 0 期缺檔
test('AC15.4 達標判定在等於與 +10% 邊界、invalid、第 0 期缺檔、--before 優先與無本期前時的結果', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-verdict-'));
  try {
    const w = (name, o) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(o)); return f; };
    const mk = (ms, peak, valid, extra = {}) => ({ ...report, test: { wallMs: ms, peakMB: peak, valid, phaseMs: { unit: 1, main: 2, loadSensitive: 3 } }, ...extra });
    const beforeF = w('before.json', { test: { wallMs: 100000, peakMB: 1000, valid: true } });
    const emptyRoot = path.join(dir, 'root');
    fs.mkdirSync(emptyRoot);
    const run = (f, args, root) => spawnSync(process.execPath, ['tools/bench-retro.mjs', f, ...args, ...(root ? ['--root=' + root] : [])], { encoding: 'utf8' });
    const cases = [
      [mk(100000, 1100, true), /達標（/],
      [mk(100001, 1000, true), /未達標：牆鐘劣於/],
      [mk(90000, 1101, true), /未達標：峰值記憶體超過/],
      [mk(90000, 900, false), /invalid（期末量測無效/],
    ];
    cases.forEach(([rep, re], i) => {
      const r = run(w(`c${i}.json`, rep), ['--before=' + beforeF]);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, re);
    });
    // 第 0 期缺檔：走基準缺失，達標判定照樣輸出
    const miss = run(w('miss.json', mk(100000, 1000, true)), ['--before=' + beforeF], emptyRoot);
    assert.equal(miss.status, 0, miss.stderr);
    assert.match(miss.stdout, /基準缺失/);
    assert.match(miss.stdout, /達標（/);
    // --before 優先於 bench.json 內的 baseline
    const withInner = mk(150000, 1000, true, { baseline: { ms: 200000, peak: 1000, valid: true } });
    const pri = run(w('pri.json', withInner), ['--before=' + beforeF]);
    assert.match(pri.stdout, /未達標：牆鐘劣於本期前（150000 > 100000/);
    const inner = run(w('inner.json', withInner), []);
    assert.match(inner.stdout, /達標（/);
    // 兩者都沒有
    const none = run(w('none.json', mk(150000, 1000, true)), []);
    assert.match(none.stdout, /無本期前基準，不做達標判定/);
    // phaseMs 三欄另列
    assert.match(none.stdout, /phaseMs.*unit=1.*main=2.*loadSensitive=3/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

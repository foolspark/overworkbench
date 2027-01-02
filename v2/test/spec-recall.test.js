// node --test v2/test/spec-recall.test.js — T-019 S2：同專案的回顧建議與漏問紀錄回流到掃描（影響分析）與追問的提示詞
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME、git 不跑全域 hook
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import { runClaude } from '../core/spec/flow/claude.js';
import { scanPrompt, followupPrompt, SCAN_ANGLES } from '../core/spec/flow/prompts.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let tmp, store, engine, promptLog;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-recall-'));
  promptLog = path.join(tmp, 'prompt.log');
  process.env.SP_CLAUDE_BIN = path.join(HERE, 'spec-fake-claude.js');
  process.env.FAKE_DELAY = '5';
  process.env.FAKE_EASY = '1';
  process.env.FAKE_PROMPT_LOG = promptLog;
  store = createStore(path.join(tmp, 'data'));
  engine = createEngine({ store, runClaude });
});
after(() => { for (const k of ['FAKE_EASY', 'FAKE_PROMPT_LOG']) delete process.env[k]; try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } });

const proj = (name, retros = []) => {
  const dir = path.join(tmp, name), specs = path.join(dir, 'docs', 'specs');
  fs.mkdirSync(specs, { recursive: true });
  retros.forEach(([file, advice], i) => {
    const f = path.join(specs, file);
    fs.writeFileSync(f, `# 回顧\n\n## 自行修復紀錄\n- 無\n\n## 流程優化建議\n\n${advice}\n`);
    const t = new Date(Date.UTC(2026, 0, 1 + i)); fs.utimesSync(f, t, t); // 照順序越後面越新
  });
  return dir;
};
// 跑到第一次停（關鍵題才停會停在一次問完），回掃描與追問的提示詞
async function prompts(project) {
  fs.writeFileSync(promptLog, '');
  const id = engine.start({ raw: '匯出報表很慢', source: {}, project, ticketId: 'T-1', mode: 'auto', model: 'haiku', owner: '' }).id;
  for (;;) { const r = store.loadRun(id); if (r.status !== 'running' && !engine.active.has(id)) break; await new Promise((s) => setTimeout(s, 20)); }
  const log = fs.readFileSync(promptLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // T-033：4 個角度的提示詞帶一樣的回流區塊，取第一個角度
  return { scan: log.find((c) => c.name === `影響分析・${SCAN_ANGLES[0].name}`).prompt, ask: log.find((c) => c.name === '追問').prompt };
}
const escape = (project, i) => ({ missing: `漏問第 ${i} 件`, suggestion: 's', shouldBeAsked: `步驟 3 追問／第 ${i} 類` });
const run = (project) => ({ id: 'r', input: { ticketId: 'T-1', project } });

test('AC2.1 最近 3 份回顧建議帶進掃描與追問', async () => {
  const p = proj('p21', [['T-001_回顧.md', '1. 最舊的建議'], ['T-002_回顧.md', '1. 第二份建議'], ['T-003_回顧.md', '1. 第三份建議'], ['T-004_回顧.md', '1. 最新的建議']]);
  const { scan, ask } = await prompts(p);
  for (const t of [scan, ask]) {
    assert.match(t, /前幾份 spec 的流程優化建議/);
    for (const f of ['T-004_回顧.md', 'T-003_回顧.md', 'T-002_回顧.md']) assert.ok(t.includes(f), f);
    assert.ok(t.includes('最新的建議') && !t.includes('最舊的建議') && !t.includes('T-001_回顧.md'), '只取最新 3 份');
  }
});

test('AC2.2 超過上限截斷、沒有紀錄時提示詞不變', async () => {
  const p = proj('p22', [['T-001_回顧.md', '1. ' + '很長的建議。'.repeat(700)]]);
  const { scan } = await prompts(p);
  const block = scan.split('前幾份 spec 的流程優化建議')[1].split('RETRO>>>')[0];
  assert.ok(block.length <= 3000 + 200 && block.includes('…（已截斷）'), String(block.length));
  // 沒有回顧、沒有漏問：和直接呼叫提示詞函式（不帶回流資料）逐字相同
  const empty = proj('p22e');
  const got = await prompts(empty);
  const r = store.listRuns().find((x) => x.input.project === empty);
  assert.equal(got.scan, scanPrompt(r, { gitLog: '', head: undefined }, (await import('../core/spec/flow/schemas.js')).SCAN, SCAN_ANGLES[0]));
  assert.ok(!got.ask.includes('前幾份 spec') && !got.ask.includes('這個專案最近的漏問'));
});

test('AC3.1 同專案最近 10 件漏問帶進掃描與追問', async () => {
  const p = proj('p31'), other = proj('p31-other');
  store.appendEscapes(run(other), [1, 2, 3].map((i) => escape(other, 100 + i)));
  store.appendEscapes(run(p), Array.from({ length: 12 }, (_, i) => escape(p, i + 1)));
  const { scan, ask } = await prompts(p);
  for (const t of [scan, ask]) {
    assert.match(t, /這個專案最近的漏問/);
    const block = t.split('這個專案最近的漏問')[1];
    assert.ok(block.includes('漏問第 12 件') && block.includes('漏問第 3 件') && !block.includes('漏問第 2 件：') && !/漏問第 2 件[（(]/.test(block), '只取最新 10 件');
    assert.ok(!block.includes('漏問第 101 件'), '不混別的專案');
    assert.ok(block.includes('步驟 3 追問／第 12 類'), '帶應該在哪裡問到');
  }
});

test('AC3.2 沒有漏問紀錄時不出空區塊', async () => {
  const p = proj('p32');
  const { scan, ask } = await prompts(p);
  for (const t of [scan, ask]) assert.ok(!t.includes('這個專案最近的漏問'));
  assert.ok(!followupPrompt({ input: { raw: 'x', source: {} }, steps: { classify: { out: { requirements: [] } }, scan: { out: {} }, ask: {} }, questions: [], decisions: [], notes: [] }, {}).includes('這個專案最近的漏問'));
});

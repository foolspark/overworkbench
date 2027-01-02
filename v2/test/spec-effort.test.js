// node --test v2/test/spec-effort.test.js — T-033 R4：ai() 的選填 effort 只在有值時傳給 runClaude，量測記實際值。
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../core/spec/store.js';
import { createEngine } from '../core/spec/flow/pipeline.js';
import * as S from '../core/spec/flow/schemas.js';

function rig() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-effort-'));
  const seen = [];
  const runClaude = async (opts) => { seen.push(opts); return { data: {}, cost: 0, turns: 1, tokens: { in: 1, out: 1 } }; };
  const engine = createEngine({ store: createStore(path.join(tmp, 'data')), runClaude });
  const run = { input: { project: tmp }, steps: { scan: { log: [] } }, calls: [] };
  return { tmp, seen, engine, run };
}

test('AC4.1 ai 帶 effort 時傳給 runClaude 並記進量測', async () => {
  const { tmp, seen, engine, run } = rig();
  try {
    await engine.ai(run, 'scan', '［步驟 2／影響分析］x', S.SCAN, { tools: 'readonly', effort: 'high' }); // public-ok(engine.ai)：方法呼叫，不是網址
    assert.equal(seen[0].effort, 'high');
    assert.equal(run.calls[0].effort, 'high');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('AC4.2 ai 不帶 effort 時 opts 沒有 effort 鍵且量測記 default', async () => {
  const { tmp, seen, engine, run } = rig();
  try {
    await engine.ai(run, 'scan', '［步驟 2／影響分析］x', S.SCAN, { tools: 'readonly' }); // public-ok(engine.ai)：方法呼叫，不是網址
    assert.equal('effort' in seen[0], false);
    assert.equal(run.calls[0].effort, 'default');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

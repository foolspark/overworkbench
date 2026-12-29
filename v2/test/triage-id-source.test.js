// T-037 S4：盤點的 ID 樣式改引用共用片段（issue-line.js），四種前後界的命中結果與 533c7cb 相同
import './fake-env.js'; // 第一個載入：拋棄式 CC_HOME（core/triage.js 會載入 core 模組）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as TM from '../web/js/triage-map.js';
import * as CT from '../../features/handoff/lib/triage.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');

// 533c7cb 的字面
const OLD_ID_G = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]{0,11}-\d{1,4}(?![A-Za-z0-9])/g;
const OLD_TICKET_RE = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]{0,11}-\d{1,4}(?![0-9])/g;
const OLD_ID_RE = /^[A-Za-z][A-Za-z0-9]{0,11}-\d{1,4}$/;
const OLD_WAIT_ID_G = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]{0,11}-\d{1,4}(?![A-Za-z0-9])/g;

test('AC3.1 盤點 ID 樣式引用共用片段且既有 triage 測試全綠', () => {
  for (const rel of ['../web/js/triage-map.js', '../../features/handoff/lib/triage.js']) {
    const src = read(rel);
    assert.match(src, /issue-line\.js'/, `${rel} 要 import issue-line.js`);
    assert.ok(!src.includes('[A-Za-z][A-Za-z0-9]{0,11}'), `${rel} 不得再有 ID 字面`);
  }
  assert.ok(TM.ID_G instanceof RegExp && TM.TICKET_RE instanceof RegExp && TM.ID_RE instanceof RegExp);
  assert.ok(CT.WAIT_ID_G instanceof RegExp);
});

const STRINGS = ['T-1-2', 'AB-12x', 'ab-1', '(CC-12)', 'CC-12-3', 'xCC-1', 'CC-1a', 'CC-12345', 'a-1 b-22 CC-3'];
const all = (re, s) => [...s.matchAll(new RegExp(re.source, re.flags))].map((m) => m[0]);

test('AC3.2 四種 ID 前後界的命中結果與 533c7cb 相同', () => {
  for (const s of STRINGS) {
    assert.deepEqual(all(TM.ID_G, s), all(OLD_ID_G, s), `ID_G ${s}`);
    assert.deepEqual(all(TM.TICKET_RE, s), all(OLD_TICKET_RE, s), `TICKET_RE ${s}`);
    assert.deepEqual(all(CT.WAIT_ID_G, s), all(OLD_WAIT_ID_G, s), `WAIT_ID_G ${s}`);
    assert.equal(TM.ID_RE.test(s), OLD_ID_RE.test(s), `ID_RE ${s}`);
  }
  // 前後界沒被混用：兩條 G 規則與 TICKET_RE 在 CC-1a／T-1-2 上確實不同
  assert.deepEqual(all(TM.ID_G, 'CC-1a'), []);
  assert.deepEqual(all(TM.TICKET_RE, 'CC-1a'), ['CC-1']);
  assert.deepEqual(all(TM.ID_G, 'T-1-2'), ['T-1']);
  assert.deepEqual(all(TM.ID_G, 'AB-12x'), []);
  assert.equal(TM.ID_RE.test('CC-12-3'), false);
});

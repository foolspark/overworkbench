// T-037 AC12.1：不會被 allTests 收集的假測試（檔名不是 *.test.js），給執行器的子行程輸出測試用
import test from 'node:test';
import assert from 'node:assert/strict';

test('fixture 通過', () => { assert.equal(1, 1); });
